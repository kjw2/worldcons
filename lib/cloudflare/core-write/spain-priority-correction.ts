import { canonicalJson } from "@/lib/backfill/canonical-json";
import type { D1RuntimeDatabase, D1RuntimePreparedStatement } from "@/lib/cloudflare/d1/runtime-binding";
import {
  APPROVAL_HASH_SCHEMA, approvalIdentity, OFFICIAL_DATE_ONLY_POLICY, REMOVAL_AUTHORITY_POLICY,
  sha256Canonical, type E2EApprovalContext,
} from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { allPredicates } from "@/lib/cloudflare/e2e/sql-predicates";
import {
  checkSpainPrioritySource, SPAIN_PRIORITY_APPROVAL_SCHEMA, SPAIN_PRIORITY_CORRECTION_POLICY,
  spainPriorityMetadataMatches, spainPriorityProof, spainPrioritySummary, verifySpainPriorityVersion,
  type SpainPriorityOfficial, type SpainPriorityTarget,
} from "@/lib/ingest/spain-priority-correction";
import { SPAIN_CORRECTION_SOURCE, spainCorrectionObject, spainCorrectionSha } from "@/lib/ingest/spain-published-correction";

type Row = Record<string, unknown>;
const POLICY = SPAIN_PRIORITY_CORRECTION_POLICY;
// Include language/prefix aliases and links carrying a query or fragment.
const hjPath = (column: "canonical_url" | "original_url") =>
  `replace(lower(rtrim(substr(${column},1,min(instr(${column}||'?','?'),instr(${column}||'#','#'))-1),'/')),
    'https://hj.tribunalconstitucional.es:443/','https://hj.tribunalconstitucional.es/')`;
const officialAlias = (column: "canonical_url" | "original_url") =>
  `(instr(${hjPath(column)},'https://hj.tribunalconstitucional.es/')=1 AND ${hjPath(column)} LIKE ?)`;
const OWNER_FILTER = `source_key=? AND (
  ${officialAlias("canonical_url")} OR ${officialAlias("original_url")}
  OR CAST(json_extract(source_metadata,'$.hjId') AS TEXT)=?)`;

const table = {
  article: "articles", version: "article_content_versions_p3", publication: "article_publications_p3",
  p3: "article_version_heads_p3", v4: "article_revision_heads_v4", head: "e2e_generation_heads_v1",
  generation: "e2e_generations_v1", progress: "e2e_generation_progress_v1",
  approval: "e2e_approval_evidence_v1", outbox: "e2e_search_repair_outbox_v1",
  catalog: "case_catalog_publications_v1",
} as const;
type Table = typeof table[keyof typeof table];

const read = async (db: D1RuntimeDatabase, tableName: Table, key: string, value: unknown): Promise<Row | null> =>
  (await e2eRows(db, `SELECT * FROM ${tableName} WHERE ${key}=?`, value))[0] ?? null;

async function matches(row: Row | null, hash: string) {
  return row !== null && await sha256Canonical(row) === hash;
}

export type SpainPriorityCorrectionPlan = Awaited<ReturnType<typeof prepareSpainPriorityCorrection>>;

/** Build one CAS per snapshot to keep each D1 statement within its bind limit. */
function snapshotGuard(db: D1RuntimeDatabase, token: string, tableName: Table, row: Row) {
  const columns = Object.keys(row);
  if (columns.length >= 100 || columns.some(column => !/^[a-z_][a-z0-9_]*$/u.test(column))) {
    throw Error("spain_priority.snapshot_columns");
  }
  return db.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion)
    VALUES (?, EXISTS(SELECT 1 FROM ${tableName} WHERE ${allPredicates(columns.map(column => `"${column}" IS ?`))}))`)
    .bind(token, ...columns.map(column => row[column] ?? null));
}

export function spainPriorityRequestKey(target: SpainPriorityTarget) {
  return `${POLICY}:${target.source.id}:${target.source.archivedVersionId}`;
}

export async function readSpainPriorityReplay(db: D1RuntimeDatabase, target: SpainPriorityTarget, official: SpainPriorityOfficial) {
  const { source } = target;
  const [receipt] = await e2eRows(db, `SELECT p.version_id,p.revision,g.generation_id,g.approval_key,o.outbox_id
    FROM article_publications_p3 p
    JOIN article_version_heads_p3 h ON h.article_id=p.article_id AND h.current_version_id=p.version_id
    JOIN article_revision_heads_v4 h4 ON h4.article_id=p.article_id AND h4.current_version_id=p.version_id
    JOIN e2e_generation_heads_v1 gh ON gh.article_id=p.article_id
    JOIN e2e_generations_v1 g ON g.generation_id=gh.generation_id AND g.article_id=p.article_id
    JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=g.generation_id AND o.status<>'superseded'
    JOIN article_publication_requests_p3 r ON r.article_id=p.article_id AND r.version_id=p.version_id AND r.publication_revision=p.revision
    JOIN e2e_generation_requests_v1 gr ON gr.article_id=p.article_id AND gr.idempotency_key=r.idempotency_key AND gr.generation_id=g.generation_id
    WHERE p.article_id=? AND p.id=? AND CAST(p.revision AS INTEGER)=? AND p.state='published'
      AND g.expected_version_id=p.version_id AND g.expected_publication_id=p.id
      AND g.expected_publication_revision=CAST(p.revision AS INTEGER) AND g.expected_publication_state='published'
      AND g.policy_version=? AND r.idempotency_key=?`, source.id, source.publicationId, source.publicationRevision + 1,
    POLICY, spainPriorityRequestKey(target));
  if (!receipt) return null;
  const [version, old, approval] = await Promise.all([
    read(db, table.version, "id", receipt.version_id), read(db, table.version, "id", source.archivedVersionId),
    read(db, table.approval, "approval_key", receipt.approval_key),
  ]);
  const proof = version && old && await verifySpainPriorityVersion(target, version, old);
  if (!version || !old || !proof || !approval || approval.source_artifact_hash !== await sha256Canonical(proof)) {
    throw Error("spain_priority.replay_evidence_changed");
  }
  await checkSpainPrioritySource(target, String(version.cleaned_text), String(old.cleaned_text), official);
  return {
    articleId: source.id, versionId: String(receipt.version_id), publicationRevision: Number(receipt.revision),
    generationId: String(receipt.generation_id), outboxId: String(receipt.outbox_id), replay: true,
  };
}

export async function prepareSpainPriorityCorrection(
  db: D1RuntimeDatabase, search: D1RuntimeDatabase, target: SpainPriorityTarget,
  official: SpainPriorityOfficial, approvalMetadata: (metadata: unknown) => Row,
) {
  const { source } = target;
  const id = source.id;
  const [article, archived, publication, p3, v4, head] = await Promise.all([
    read(db, table.article, "id", id), read(db, table.version, "id", source.archivedVersionId),
    read(db, table.publication, "article_id", id), read(db, table.p3, "article_id", id),
    read(db, table.v4, "article_id", id), read(db, table.head, "article_id", id),
  ]);
  if (!article || !await matches(article, source.coreSnapshotHash) || !spainPriorityMetadataMatches(article, target)
    || article.content_hash !== source.coreContentHash || article.status !== "summarized"
    || article.translation_status !== "translated" || article.lifecycle_collection_state !== "source_text_ready"
    || article.lifecycle_processing_state !== "complete" || article.lifecycle_review_state !== "unreviewed"
    || article.lifecycle_attention_state !== "clear" || ![null, "summarized"].includes(article.review_state as never)
    || spainCorrectionObject(spainCorrectionObject(article.source_metadata).collectionSafety).contenidoIrrelevanteParaInternet !== false
    || typeof article.cleaned_text !== "string" || typeof article.summary_json !== "string"
    || await spainCorrectionSha(article.summary_json) !== source.coreSummaryHash) {
    throw Error("spain_priority.core_snapshot_changed");
  }
  if (!archived || !await matches(archived, source.archivedSnapshotHash) || archived.article_id !== id
    || archived.version_role != null || archived.content_hash !== source.archivedVersionHash
    || archived.source_key !== SPAIN_CORRECTION_SOURCE || archived.canonical_url !== source.url
    || archived.original_title !== source.archivedTitle || archived.original_published_at !== source.date
    || Number(archived.revision) !== source.archivedVersionRevision
    || typeof archived.cleaned_text !== "string" || typeof archived.summary_json !== "string"
    || await spainCorrectionSha(archived.summary_json) !== source.archivedSummaryHash) {
    throw Error("spain_priority.archived_snapshot_changed");
  }
  if (!publication || !p3 || !v4 || !await matches(publication, source.publicationSnapshotHash)
    || !await matches(p3, source.p3HeadHash) || !await matches(v4, source.v4HeadHash)
    || publication.id !== source.publicationId || publication.state !== "published" || !publication.published_at
    || Number(publication.revision) !== source.publicationRevision
    || [publication.version_id, p3.current_version_id, v4.current_version_id].some(value => value !== archived.id)) {
    throw Error("spain_priority.publication_or_head_changed");
  }

  const guarded: [Table, Row][] = [
    [table.article, article], [table.version, archived], [table.publication, publication], [table.p3, p3], [table.v4, v4],
  ];
  const prior = source.priorGeneration;
  const expectedAlias = source.duplicate;
  if (prior) {
    const [generation, progress, previousApproval, previousOutbox] = await Promise.all([
      read(db, table.generation, "generation_id", prior.id), read(db, table.progress, "generation_id", prior.id),
      read(db, table.approval, "approval_key", prior.approvalKey), read(db, table.outbox, "outbox_id", prior.outboxId),
    ]);
    if (!head || !generation || !progress || !previousApproval || !previousOutbox
      || !await matches(head, prior.headHash) || !await matches(generation, prior.generationHash)
      || !await matches(progress, prior.progressHash) || !await matches(previousApproval, prior.approvalHash)
      || !await matches(previousOutbox, prior.outboxHash)
      || head.generation_id !== prior.id || generation.policy_version !== OFFICIAL_DATE_ONLY_POLICY
      || generation.expected_version_id !== archived.id || generation.expected_publication_id !== publication.id
      || Number(generation.expected_publication_revision) !== Number(publication.revision)
      || generation.expected_publication_state !== "published" || progress.state !== "completed_verified"
      || previousOutbox.status !== "verified" || generation.approval_hash_schema !== APPROVAL_HASH_SCHEMA) {
      throw Error("spain_priority.prior_date_generation_changed");
    }
    const identity = await approvalIdentity(id, archived, OFFICIAL_DATE_ONLY_POLICY);
    if (identity.approvalKey !== prior.approvalKey || identity.approvalSnapshotHash !== prior.approvalSnapshotHash
      || identity.sourceContentHash !== prior.sourceContentHash) throw Error("spain_priority.prior_approval_changed");
    guarded.push([table.head, head], [table.generation, generation], [table.progress, progress],
      [table.approval, previousApproval], [table.outbox, previousOutbox]);
  } else if (head) {
    throw Error("spain_priority.unexpected_generation_head");
  }

  const officialPath = `%/resolucion/show/${source.hj}`;
  const ownerArgs = [SPAIN_CORRECTION_SOURCE, officialPath, officialPath, String(source.hj)];
  const ownerIds = [id, ...(expectedAlias ? [expectedAlias.id] : [])].sort();
  const owners = await e2eRows(db, `SELECT id FROM articles WHERE ${OWNER_FILTER} ORDER BY id LIMIT 3`, ...ownerArgs);
  if (JSON.stringify(owners.map(row => row.id)) !== JSON.stringify(ownerIds)) throw Error("spain_priority.duplicate_owner_changed");

  if (expectedAlias) {
    const aliasId = expectedAlias.id;
    const [alias, aliasVersion, aliasPublication, aliasP3, aliasV4, aliasHead, aliasGeneration, aliasProgress] = await Promise.all([
      read(db, table.article, "id", aliasId), read(db, table.version, "id", expectedAlias.publication.version_id),
      read(db, table.publication, "article_id", aliasId), read(db, table.p3, "article_id", aliasId),
      read(db, table.v4, "article_id", aliasId), read(db, table.head, "article_id", aliasId),
      read(db, table.generation, "generation_id", expectedAlias.generationId),
      read(db, table.progress, "generation_id", expectedAlias.generationId),
    ]);
    const hashes = expectedAlias.snapshotHashes;
    if (!alias || !aliasVersion || !aliasPublication || !aliasP3 || !aliasV4 || !aliasHead || !aliasGeneration || !aliasProgress
      || !await matches(alias, hashes.a) || !await matches(aliasVersion, hashes.v)
      || !await matches(aliasPublication, hashes.p) || !await matches(aliasP3, hashes.h) || !await matches(aliasV4, hashes.h4)
      || !await matches(aliasHead, hashes.gh) || !await matches(aliasGeneration, hashes.g)
      || aliasPublication.state !== "withdrawn" || aliasVersion.original_published_at !== null
      || aliasHead.generation_id !== expectedAlias.generationId || aliasGeneration.policy_version !== REMOVAL_AUTHORITY_POLICY
      || aliasGeneration.expected_publication_state !== "withdrawn" || aliasProgress.state !== "blocked") {
      throw Error("spain_priority.known_alias_changed");
    }
    const searchRows = await e2eRows(search, `SELECT ids.article_id,
      (SELECT COUNT(*) FROM search_documents d WHERE d.article_id=ids.article_id) AS docs,
      (SELECT COUNT(*) FROM search_fts f WHERE f.article_id=ids.article_id) AS fts
      FROM (SELECT ? AS article_id UNION ALL SELECT ?) ids ORDER BY ids.article_id`, id, aliasId);
    const expectedSearch = [...expectedAlias.search].sort((a, b) => a.article_id.localeCompare(b.article_id));
    if (await sha256Canonical(searchRows) !== await sha256Canonical(expectedSearch)) throw Error("spain_priority.known_alias_search_changed");
    guarded.push([table.article, alias], [table.version, aliasVersion], [table.publication, aliasPublication],
      [table.p3, aliasP3], [table.v4, aliasV4], [table.head, aliasHead], [table.generation, aliasGeneration], [table.progress, aliasProgress]);
  }

  const catalog = await Promise.all(ownerIds.map(ownerId => read(db, table.catalog, "article_id", ownerId)));
  if (catalog.some(Boolean)) throw Error("spain_priority.catalog_protected");
  await checkSpainPrioritySource(target, article.cleaned_text, archived.cleaned_text, official);
  const summary = await spainPrioritySummary(target, article, archived);
  const proof = await spainPriorityProof(target);
  const now = new Date().toISOString();
  const revised = {
    ...article, korean_title: summary.koreanTitle, summary_json: JSON.stringify(summary),
    source_metadata: JSON.stringify({ ...spainCorrectionObject(article.source_metadata), spainPriorityCorrection: proof }),
    summarized_at: now, translated_at: now, updated_at: now,
  };
  const candidate = { ...revised, source_metadata: approvalMetadata(revised.source_metadata) };
  const identity = await approvalIdentity(id, candidate, POLICY);
  const sourceArtifactHash = await sha256Canonical(proof);
  const e2eApproval: E2EApprovalContext = {
    policyVersion: POLICY, mode: "automatic", hashSchema: APPROVAL_HASH_SCHEMA,
    evidenceRef: "core:e2e-approval:" + identity.approvalKey,
    sourceEvidenceRef: "core:spain-priority-source:" + sourceArtifactHash,
    pipelineRunId: `spain-priority:${source.hj}:${source.archivedVersionId}`,
    discoveryCandidateId: "hj-priority:" + source.hj,
  };
  return {
    revised, archived, e2eApproval, sourceArtifactHash, now,
    async statements(version: Row) {
      if (!await verifySpainPriorityVersion(target, version, archived)
        || (await approvalIdentity(id, version, POLICY)).approvalKey !== identity.approvalKey) {
        throw Error("spain_priority.version_candidate_changed");
      }
      const token = crypto.randomUUID();
      const guards: D1RuntimePreparedStatement[] = guarded.map(([tableName, row], i) => snapshotGuard(db, token + ":" + i, tableName, row));
      guards.push(db.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES (?, CASE WHEN
        COALESCE((SELECT json_group_array(id) FROM (SELECT id FROM articles WHERE ${OWNER_FILTER} ORDER BY id)), '[]')=?
        AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 WHERE article_id IN (?,?))
        AND (?=1 OR NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 WHERE article_id=?))
        THEN 1 ELSE 0 END)`).bind(token, ...ownerArgs, JSON.stringify(ownerIds), id, expectedAlias?.id ?? id, Number(Boolean(prior)), id));
      const document = {
        schema: SPAIN_PRIORITY_APPROVAL_SCHEMA, ...identity, articleId: id, policyVersion: POLICY,
        sourceArtifact: proof, sourceArtifactHash, sourceArtifactRef: e2eApproval.sourceEvidenceRef,
        candidateId: e2eApproval.discoveryCandidateId, pipelineRunId: e2eApproval.pipelineRunId,
        checks: { officialDetailIdentity: true, currentCoreSourceMatches: true, archivedOrderMatches: true,
          officialAndArchivedAnchors: true, reviewedSnapshotMatches: true, summarySchema: true, noRiskFlags: true },
        humanApproval: false, legalAccuracyVerified: false, observedAt: now,
      };
      return {
        guards,
        approval: db.prepare(`INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,
          policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(identity.approvalKey, id, identity.approvalSnapshotHash, identity.sourceContentHash,
          POLICY, e2eApproval.evidenceRef, e2eApproval.sourceEvidenceRef, sourceArtifactHash, e2eApproval.discoveryCandidateId,
          e2eApproval.pipelineRunId, canonicalJson(document), now),
        update: db.prepare(`UPDATE articles SET summary_json=?,korean_title=?,source_metadata=?,summarized_at=?,translated_at=?,updated_at=?,
          translation_provider=NULL,translation_model=NULL,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,
          embedding_input_hash=NULL,embedding_generated_at=NULL WHERE id=?`)
          .bind(revised.summary_json, revised.korean_title, revised.source_metadata, now, now, now, id),
        cleanup: db.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=? OR token GLOB ?").bind(token, token + ":*"),
      };
    },
  };
}
