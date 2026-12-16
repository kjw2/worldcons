import { canonicalJson } from "@/lib/backfill/canonical-json";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { APPROVAL_HASH_SCHEMA, approvalIdentity, sha256Canonical, type E2EApprovalContext } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { spainCorrectionObject as object } from "@/lib/ingest/spain-published-correction";
import type { SpainPriorityOfficial } from "@/lib/ingest/spain-priority-correction";
import {
  buildSpainRemainingSummary, juneSummaryReview, inspectSpainRemainingSource, SPAIN_REMAINING_APPROVAL_SCHEMA, SPAIN_REMAINING_CHECKS,
  SPAIN_REMAINING_POLICY, validateSpainRemainingAlias, validateSpainRemainingCore,
} from "@/lib/ingest/spain-remaining-review";
import { spainRemainingProof, verifySpainRemainingVersion, type SpainRemainingTarget } from "@/lib/ingest/spain-remaining-manifest";
import {
  assertSpainAliasSearchAbsent, assertSpainSnapshotHashes, assertSpainUnpublishedAliasHistoryAbsent, readSpainSnapshot, spainRemainingOwnerArgs,
  spainRemainingOwnerFilter, spainRemainingSnapshotGuards, type SpainSnapshotRow as Row,
} from "./spain-remaining-snapshots";

const POLICY = SPAIN_REMAINING_POLICY;
const read = (db: D1RuntimeDatabase) => (sql: string, ...values: string[]) => e2eRows(db, sql, ...values);
const ownersFor = (target: SpainRemainingTarget) =>
  [target.evidence.id, ...(target.evidence.alias ? [target.evidence.alias.id] : [])].sort();

export function spainRemainingRequestKey(target: SpainRemainingTarget) {
  return `${POLICY}:${target.evidence.id}:${target.evidence.versionId}`;
}

export async function checkSpainRemainingOwners(core: D1RuntimeDatabase, search: D1RuntimeDatabase, target: SpainRemainingTarget) {
  const { hj, alias } = target.evidence;
  const owners = await e2eRows(core, `SELECT id FROM articles WHERE ${spainRemainingOwnerFilter} ORDER BY id LIMIT 3`, ...spainRemainingOwnerArgs(hj));
  if (JSON.stringify(owners.map(row => row.id)) !== JSON.stringify(ownersFor(target))) throw Error("spain_remaining.owner_set_changed");
  if (!alias) return null;
  const snapshot = await readSpainSnapshot(read(core), alias.id);
  await assertSpainSnapshotHashes(snapshot, alias.snapshots, "alias");
  validateSpainRemainingAlias(snapshot, alias.id, hj);
  await Promise.all([
    assertSpainAliasSearchAbsent(read(search), alias.id),
    snapshot.p ? null : assertSpainUnpublishedAliasHistoryAbsent(read(core), alias.id),
  ]);
  return snapshot;
}

async function checkSource(target: SpainRemainingTarget, article: Row, archive: Row, official: SpainPriorityOfficial) {
  const observed = await inspectSpainRemainingSource(target.evidence.hj, article, archive, official, target.draft);
  if (await sha256Canonical(observed) !== await sha256Canonical(target.evidence.source)) {
    throw Error("spain_remaining.source_snapshot_changed");
  }
}

export async function readSpainRemainingReplay(
  db: D1RuntimeDatabase, search: D1RuntimeDatabase, target: SpainRemainingTarget, official: SpainPriorityOfficial,
) {
  const e = target.evidence;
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
      AND g.policy_version=? AND r.idempotency_key=?`, e.id, e.publicationId, e.publicationRevision + 1, POLICY, spainRemainingRequestKey(target));
  if (!receipt) return null;
  const [current, [archive], [approval]] = await Promise.all([
    readSpainSnapshot(read(db), e.id),
    e2eRows(db, "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?", e.versionId, e.id),
    e2eRows(db, "SELECT * FROM e2e_approval_evidence_v1 WHERE approval_key=?", receipt.approval_key),
  ]);
  const { a, v } = current;
  const proof = v && v.id === receipt.version_id && archive && await verifySpainRemainingVersion(target, v, archive);
  const expectedProof = proof && await sha256Canonical(proof);
  const approvalDoc = object(approval?.evidence_document);
  if (!a || !v || !archive || !proof || !approval || current.catalog || a.cleaned_text !== v.cleaned_text
    || a.summary_json !== v.summary_json || current.gh?.generation_id !== receipt.generation_id
    || current.out?.outbox_id !== receipt.outbox_id || current.ev?.approval_key !== receipt.approval_key
    || approval.policy_version !== POLICY || approval.article_id !== e.id
    || approval.source_artifact_hash !== expectedProof || approvalDoc.schema !== SPAIN_REMAINING_APPROVAL_SCHEMA
    || await sha256Canonical(approvalDoc.sourceArtifact) !== expectedProof) throw Error("spain_remaining.replay_evidence_changed");
  const { spainRemainingCorrection, ...metadata } = object(a.source_metadata);
  if (await sha256Canonical(spainRemainingCorrection) !== expectedProof) throw Error("spain_remaining.replay_core_proof_changed");
  await checkSource(target, { ...a, source_metadata: metadata }, archive, official);
  await checkSpainRemainingOwners(db, search, target);
  return {
    articleId: e.id, versionId: String(receipt.version_id), publicationRevision: Number(receipt.revision),
    generationId: String(receipt.generation_id), outboxId: String(receipt.outbox_id), replay: true,
  };
}

export async function prepareSpainRemainingCorrection(
  db: D1RuntimeDatabase, search: D1RuntimeDatabase, target: SpainRemainingTarget, official: SpainPriorityOfficial,
  approvalMetadata: (value: unknown) => Row,
) {
  const e = target.evidence;
  const snapshot = await readSpainSnapshot(read(db), e.id);
  await assertSpainSnapshotHashes(snapshot, e.snapshots, "core");
  const { a: article, p: publication, v: archived, priorPolicy } = await validateSpainRemainingCore(snapshot, e.id, e.hj, e.versionId);
  if (publication.id !== e.publicationId || Number(publication.revision) !== e.publicationRevision
    || Number(archived.revision) !== e.versionRevision || priorPolicy !== e.priorPolicy
    || (snapshot.gh?.generation_id ?? null) !== e.priorGenerationId) throw Error("spain_remaining.manifest_snapshot_mismatch");
  const alias = await checkSpainRemainingOwners(db, search, target);
  await checkSource(target, article, archived, official);
  const summary = await buildSpainRemainingSummary(article, archived, target.draft);
  if (await sha256Canonical(summary) !== e.correctedSummaryHash) throw Error("spain_remaining.draft_summary_changed");
  const proof = spainRemainingProof(target);
  const now = new Date().toISOString();
  const recordReview = juneSummaryReview(article, e.hj, e.versionId);
  const revised = {
    ...article, korean_title: summary.koreanTitle, summary_json: JSON.stringify(summary),
    ...(recordReview ? { lifecycle_review_state: "approved", lifecycle_revision: "5",
      lifecycle_changed_at: now, lifecycle_review_changed_at: now } : {}),
    source_metadata: JSON.stringify({ ...object(article.source_metadata), spainRemainingCorrection: proof }),
    summarized_at: now, translated_at: now, updated_at: now,
  };
  const identity = await approvalIdentity(e.id, { ...revised, source_metadata: approvalMetadata(revised.source_metadata) }, POLICY);
  const sourceArtifactHash = await sha256Canonical(proof);
  const e2eApproval: E2EApprovalContext = {
    policyVersion: POLICY, mode: "automatic", hashSchema: APPROVAL_HASH_SCHEMA,
    evidenceRef: "core:e2e-approval:" + identity.approvalKey,
    sourceEvidenceRef: "core:spain-remaining-source:" + sourceArtifactHash,
    pipelineRunId: `spain-remaining:${e.hj}:${e.versionId}`,
    discoveryCandidateId: "hj-remaining:" + e.hj,
  };
  return {
    revised, archived, e2eApproval, sourceArtifactHash, now,
    async statements(version: Row) {
      if (!await verifySpainRemainingVersion(target, version, archived)
        || (await approvalIdentity(e.id, version, POLICY)).approvalKey !== identity.approvalKey) {
        throw Error("spain_remaining.version_candidate_changed");
      }
      // Search lives in a separate database. Core owner/alias changes that
      // race this read are still fenced by the Core transaction.
      if (e.alias) await assertSpainAliasSearchAbsent(read(search), e.alias.id);
      const token = crypto.randomUUID();
      const guards = spainRemainingSnapshotGuards(db, token, snapshot);
      if (alias) guards.push(...spainRemainingSnapshotGuards(db, token + ":alias", alias));
      const aliasId = e.alias?.id ?? e.id;
      guards.push(db.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES (?, CASE WHEN
        (SELECT json_group_array(id) FROM (SELECT id FROM articles WHERE ${spainRemainingOwnerFilter} ORDER BY id))=?
        AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 WHERE article_id IN (?,?))
        AND (?=1 OR NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 WHERE article_id=?))
        AND (?=0 OR (
          NOT EXISTS(SELECT 1 FROM article_publications_p3 WHERE article_id=?)
          AND NOT EXISTS(SELECT 1 FROM article_content_versions_p3 WHERE article_id=?)
          AND NOT EXISTS(SELECT 1 FROM article_version_heads_p3 WHERE article_id=?)
          AND NOT EXISTS(SELECT 1 FROM article_revision_heads_v4 WHERE article_id=?)
          AND NOT EXISTS(SELECT 1 FROM e2e_generations_v1 WHERE article_id=?)
          AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 WHERE article_id=?)))
        THEN 1 ELSE 0 END)`)
        .bind(token, ...spainRemainingOwnerArgs(e.hj), JSON.stringify(ownersFor(target)), e.id, aliasId,
          Number(Boolean(snapshot.gh)), e.id, Number(Boolean(alias && !alias.p)), aliasId, aliasId, aliasId, aliasId, aliasId, aliasId));
      // Both the prior review and the private ACTION alias were just
      // snapshot-checked. Persist the new review in the P3 transaction.
      if (recordReview) {
        if (!alias || alias.p || e.hj !== 32109 || snapshot.gh) throw Error("spain_remaining.june_review");
        guards.push(db.prepare(`INSERT INTO article_lifecycle_events_p2
          (id,article_id,idempotency_key,from_revision,to_revision,actor_type,actor_id,transition_source,
           reason_code,applied,collection_state,processing_state,review_state,attention_state,occurred_at)
          VALUES (?,?,?,'4','5','system',?,'publication.review','spain.hj_order_review',1,
          'source_text_ready','complete','approved','clear',?)`)
          .bind(crypto.randomUUID(),e.id,"hj-review:" + identity.approvalKey,POLICY,now));
      }
      const document = {
        schema: SPAIN_REMAINING_APPROVAL_SCHEMA, ...identity, articleId: e.id, policyVersion: POLICY,
        sourceArtifact: proof, sourceArtifactHash, sourceArtifactRef: e2eApproval.sourceEvidenceRef,
        candidateId: e2eApproval.discoveryCandidateId, pipelineRunId: e2eApproval.pipelineRunId,
        checks: Object.fromEntries(SPAIN_REMAINING_CHECKS.map(check => [check, true])),
        humanApproval: false, legalAccuracyVerified: false, observedAt: now,
      };
      return {
        guards,
        approval: db.prepare(`INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,
          policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(identity.approvalKey, e.id, identity.approvalSnapshotHash, identity.sourceContentHash,
          POLICY, e2eApproval.evidenceRef, e2eApproval.sourceEvidenceRef, sourceArtifactHash, e2eApproval.discoveryCandidateId,
          e2eApproval.pipelineRunId, canonicalJson(document), now),
        update: db.prepare(`UPDATE articles SET ${recordReview
          ? "lifecycle_review_state='approved',lifecycle_revision='5',lifecycle_changed_at=?,lifecycle_review_changed_at=?,"
          : ""}summary_json=?,korean_title=?,source_metadata=?,summarized_at=?,translated_at=?,updated_at=?,
          translation_provider=NULL,translation_model=NULL,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,
          embedding_input_hash=NULL,embedding_generated_at=NULL WHERE id=?`)
          .bind(...(recordReview ? [now, now] : []), revised.summary_json, revised.korean_title, revised.source_metadata, now, now, now, e.id),
        cleanup: db.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=? OR token GLOB ?").bind(token, token + ":*"),
      };
    },
  };
}
