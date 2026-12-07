import { canonicalJson } from "@/lib/backfill/canonical-json";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { APPROVAL_HASH_SCHEMA, approvalIdentity, sha256Canonical, type E2EApprovalContext } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { allPredicates } from "@/lib/cloudflare/e2e/sql-predicates";
import { caseNumberKey } from "@/lib/search/case-number";
import {
  GERMANY_LEGACY_SOURCE, germanCaseMetadata, germanCorrectionApproval, germanCorrectionPolicy, germanEcliIdentifiers,
  germanJoinedIdentifier, germanObject, germanProof, germanProofField,
  germanRawSnapshot, germanRequestKey, germanRowsHash, germanSnapshotTables, germanVersionFields,
  readGermanCompleteBody, verifyGermanArchives, verifyGermanVersion, isGermanSummaryOnly, isGermanEditorial, type GermanRow as Row, type GermanSnapshot, type GermanTarget,
} from "@/lib/ingest/germany-legacy-correction";
import { germanCompleteRaw } from "@/lib/ingest/germany-complete-source";
import type { GermanEcliTag } from "@/lib/ingest/germany-ecli-correction";
import { germanJoinedOwnerConflict } from "./germany-joined-ownership";
import { germanJoinedAnchors } from "@/lib/ingest/germany-joined-dockets";

export interface GermanCorrectionEvidence {
  ingest: D1RuntimeDatabase;
  bucket: { get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null> };
}

export const joinedHistoryTables = {
  progress: ["e2e_generation_progress_v1", "generation_id"],
  outbox: ["e2e_search_repair_outbox_v1", "generation_id"],
  verification: ["e2e_verification_evidence_v1", "generation_id"],
} as const;

function snapshotTables(target: GermanTarget) {
  return target.kind === "joined" || isGermanSummaryOnly(target) || isGermanEditorial(target) ? {
    ...germanSnapshotTables, ...joinedHistoryTables,
    approval: ["e2e_approval_evidence_v1", "article_id"] as const,
    publicationHistory: ["article_publication_history_p3", "article_id"] as const,
  } : germanSnapshotTables;
}

export async function readGermanSnapshot(core: D1RuntimeDatabase, target: GermanTarget): Promise<GermanSnapshot> {
  return Object.fromEntries(await Promise.all(Object.entries(snapshotTables(target)).map(async ([key, [table, column]]) => [
    key, await e2eRows(core, `SELECT * FROM ${table} WHERE ${column}=? LIMIT 64`, snapshotKey(key, target)),
  ])));
}

function snapshotKey(key: string, target: GermanTarget) {
  if (isGermanEditorial(target) && Object.hasOwn(joinedHistoryTables,key)) return target.replacement.editorial.priorGenerationId;
  if ((target.kind === "joined" || isGermanSummaryOnly(target)) && Object.hasOwn(joinedHistoryTables, key)) return target.priorGenerationId;
  return key === "sourcePolicy" ? GERMANY_LEGACY_SOURCE : target.id;
}

const germanTagDefinition = "SELECT 1 FROM tags WHERE id=? AND slug=? AND name=? AND normalized_name=? AND type=?";
const germanTagArgs = (tag: GermanEcliTag) => [tag.tag_id, tag.slug, tag.name, tag.normalized_name, tag.type];

const urlStem = (column: string) =>
  `lower(substr(${column},1,min(instr(${column}||'?','?'),instr(${column}||'#','#'))-1))`;
const docketSql = (column: string) => `lower(replace(replace(replace(trim(${column}),' ',''),'/',''),char(160),''))`;

export function germanOwnerConflictQuery(target: GermanTarget) {
  // No identity claims are added by this summary-only policy. The complete
  // predecessor and identifier/catalog snapshots are pinned transactionally.
  // Do not rerun expensive normalized identity scans for an unchanged owner.
  if (isGermanSummaryOnly(target)) return {
    sql: "SELECT a.id FROM articles a WHERE a.id<>? AND (a.slug=? OR a.canonical_url=? OR a.original_url=?)",
    args: [target.id,target.slug,target.url,target.url],
  };
  if (isGermanEditorial(target)) return germanJoinedOwnerConflict({ ...target, urlCandidateEcli: target.ecli });
  if (target.kind === "joined") return germanJoinedOwnerConflict(target);
  if (target.kind === "complete" && target.dockets.length > 1)
    return germanJoinedOwnerConflict({ ...target, urlCandidateEcli: target.ecli });
  const identity = (target.kind === "ecli" ? target.urlCandidateEcli : target.ecli).toLowerCase();
  const path = new URL(target.url).pathname.toLowerCase();
  const shortPath = path.slice(path.lastIndexOf("/") + 1).replace(/\.html$/u, "");
  const docketKeys = target.dockets.map(docket => caseNumberKey(GERMANY_LEGACY_SOURCE, docket));
  const dockets = docketKeys.map(() => "?").join(",");
  const datedDocket = (metadata: string, caseKey: string) => `(${caseKey} IN (${dockets})
    OR ${docketSql(`json_extract(CASE WHEN json_valid(${metadata}) THEN ${metadata} END,'$.caseNumber')`)} IN (${dockets})
    OR ${docketSql(`json_extract(CASE WHEN json_valid(${metadata}) THEN ${metadata} END,'$.docketNumber')`)} IN (${dockets}))`;
  const url = (column: string) => `(substr(${urlStem(column)},-${path.length})=? OR ${urlStem(column)}=?)`;
  const urlArgs = [path, `https://www.bverfg.de/e/${shortPath}`];
  const identityAt = (column: string, field: string) =>
    `lower(trim(json_extract(CASE WHEN json_valid(${column}) THEN ${column} END,'${field}')))=?`;
  const publishedIdentity = target.kind === "ecli" ? `
          OR ${identityAt("v.source_metadata", "$.sourceInventory.ecli")}
          OR ${identityAt("v.case_metadata_snapshot", "$.ecli")}
          OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(v.case_identifiers_snapshot)
            THEN v.case_identifiers_snapshot ELSE '[]' END) i
            WHERE json_extract(CASE WHEN i.type='object' THEN i.value ELSE '{}' END,'$.identifier_type')='ecli'
              AND ${identityAt("i.value", "$.raw_value")})
          OR (v.source_key=? AND substr(v.original_published_at,1,10)=? AND EXISTS(
            SELECT 1 FROM json_each(CASE WHEN json_valid(v.case_identifiers_snapshot)
              THEN v.case_identifiers_snapshot ELSE '[]' END) i
            WHERE json_extract(CASE WHEN i.type='object' THEN i.value ELSE '{}' END,'$.identifier_type')='docket'
              AND ${docketSql("json_extract(CASE WHEN i.type='object' THEN i.value ELSE '{}' END,'$.raw_value')")} IN (${dockets})))` : "";
  return {
    sql: `SELECT a.id FROM articles a WHERE a.id<>? AND (
      a.slug=? OR ${url("a.canonical_url")} OR ${url("a.original_url")}
      OR lower(json_extract(CASE WHEN json_valid(a.source_metadata) THEN a.source_metadata END,'$.ecli'))=?
      OR EXISTS(SELECT 1 FROM case_identifiers_v1 i WHERE i.article_id=a.id AND i.identifier_type='ecli'
        AND (lower(i.raw_value)=? OR lower(i.normalized_value)=?))
      OR (a.source_key=? AND substr(a.original_published_at,1,10)=? AND (
        ${datedDocket("a.source_metadata", "a.case_key")}
        OR EXISTS(SELECT 1 FROM case_identifiers_v1 i WHERE i.article_id=a.id AND i.source_key=a.source_key
          AND i.identifier_type='docket' AND ${docketSql("i.normalized_value")} IN (${dockets}))))
      OR EXISTS(SELECT 1 FROM article_publications_p3 p JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
        WHERE p.article_id=a.id AND p.state='published' AND (
          ${url("v.canonical_url")} OR ${url("v.original_url")}
          OR lower(json_extract(CASE WHEN json_valid(v.source_metadata) THEN v.source_metadata END,'$.ecli'))=?
          OR (v.source_key=? AND substr(v.original_published_at,1,10)=? AND ${datedDocket("v.source_metadata", "v.case_key")})
          ${publishedIdentity}))
      ${target.kind === "ecli" ? "OR EXISTS(SELECT 1 FROM bverfg_neuris_promotions_v1 n WHERE n.article_id=a.id AND lower(n.ecli)=?)" : ""}
    )`,
    args: [target.id, target.slug, ...urlArgs, ...urlArgs, identity,
      identity, identity.replace(/[^a-z0-9]/gu, ""),
      GERMANY_LEGACY_SOURCE, target.date, ...docketKeys, ...docketKeys, ...docketKeys, ...docketKeys,
      ...urlArgs, ...urlArgs, identity, GERMANY_LEGACY_SOURCE, target.date, ...docketKeys, ...docketKeys, ...docketKeys,
      ...(target.kind === "ecli" ? [identity, identity, identity, GERMANY_LEGACY_SOURCE, target.date, ...docketKeys, identity] : [])],
  };
}

export async function assertGermanOwner(core: D1RuntimeDatabase, target: GermanTarget) {
  const { sql, args } = germanOwnerConflictQuery(target);
  if ((await e2eRows(core, sql + " LIMIT 1", ...args)).length) throw Error("german_legacy.owner_conflict");
}

async function assertSnapshot(snapshot: GermanSnapshot, target: GermanTarget) {
  for (const [key, rows] of Object.entries(snapshot)) {
    if (await germanRowsHash(rows) !== target.snapshots[key]) throw Error("german_legacy.snapshot_changed:" + key);
  }
  const [article] = snapshot.article, [publication] = snapshot.publication, [catalog] = snapshot.catalog;
  const previous = snapshot.version.find(row => row.id === target.versionId);
  const [p3] = snapshot.p3, [v4] = snapshot.v4;
  const metadata = germanObject(article?.source_metadata);
  const collection = germanObject(metadata.collection);
  const joined = target.kind === "joined" ? target : null;
  const dissent = isGermanSummaryOnly(target) ? target : null;
  const editorial = isGermanEditorial(target) ? target.replacement.editorial : null;
  if (!previous || !p3 || !v4 || !publication || !article || previous.version_role !== (joined?.predecessorRole ?? null) ||
      (previous.version_role === null && previous.version_document_schema !== "p3.article.v1") ||
      previous.source_key !== GERMANY_LEGACY_SOURCE ||
      article.source_key !== GERMANY_LEGACY_SOURCE || previous.canonical_url !== target.url ||
      article.canonical_url !== target.url || article.original_title !== target.title || article.content_hash !== target.coreHash ||
      article.status !== "summarized" || article.translation_status !== "translated" ||
      article.lifecycle_collection_state !== "source_text_ready" || article.lifecycle_processing_state !== "complete" ||
      article.lifecycle_review_state !== "unreviewed" || article.lifecycle_attention_state !== "clear" ||
      article.lifecycle_attention_code !== null || article.error_class !== null || Number(article.catalog_ai_stale_v4) !== 0 ||
      collection.publishable !== true || collection.sourceTextAvailable !== true || collection.sourceUrlVerified !== true ||
      collection.robotsDisallowed === true || metadata.sourceTextStatus === "not_available" ||
      (metadata.collectionSafety && germanObject(metadata.collectionSafety).publishable === false) ||
      (!(joined?.priorGenerationId || dissent?.priorGenerationId || editorial?.priorGenerationId) && (snapshot.generation.length || snapshot.generationHead.length)) ||
      snapshot.neuris.length || snapshot.release.length ||
      snapshot.sourcePolicy.length || publication.state !== "published" || publication.id !== target.publicationId ||
      publication.version_id !== previous.id || Number(publication.revision) !== target.publicationRevision ||
      Number(previous.revision) !== target.versionRevision || p3.current_version_id !== previous.id || v4.current_version_id !== previous.id ||
      p3.current_revision !== previous.revision || v4.current_revision !== previous.revision ||
      article.original_published_at !== target.previousDate + "T00:00:00.000Z" ||
      previous.original_published_at !== article.original_published_at) {
    throw Error("german_legacy.ineligible_snapshot");
  }
  if (joined) {
    const anchor = snapshot.version.find(row => row.id === catalog?.source_anchor_version_id);
    const publicMeta = germanObject(previous.source_metadata);
    const safety = publicMeta.collectionSafety ? germanObject(publicMeta.collectionSafety) : {};
    if (article.summary_json !== previous.summary_json || article.cleaned_text !== previous.cleaned_text ||
        await sha256Canonical(germanRawSnapshot(article)) !== target.coreRawHash ||
        await sha256Canonical(germanCaseMetadata(joined, article.source_metadata)) !== joined.revisedCoreMetadataHash ||
        (publicMeta.catalog && germanObject(publicMeta.catalog).sourceOnly === true) ||
        safety.publishable === false || publicMeta.sourceTextStatus === "not_available" ||
        (catalog && (anchor?.version_role !== "authoritative_source" || anchor.cleaned_text !== previous.cleaned_text ||
          (catalog.state === "published" ? previous.version_role !== "enrichment_full" ||
            previous.source_anchor_version_id !== anchor.id || previous.enrichment_source_content_hash !== anchor.source_content_hash :
            catalog.state !== "withdrawn" || previous.version_role !== null))) ||
        (!catalog && previous.version_role !== null)) throw Error("german_joined.catalog_or_source");
    if (joined.priorGenerationId && (
      snapshot.generation.length !== 1 || snapshot.generationHead.length !== 1 ||
      snapshot.generationHead[0].generation_id !== joined.priorGenerationId ||
      snapshot.generation[0].generation_id !== joined.priorGenerationId ||
      snapshot.generation[0].expected_version_id !== previous.id ||
      snapshot.generation[0].policy_version !== "worldcons.bverfg-legacy-source-correction.v1" ||
      snapshot.progress.length !== 1 || snapshot.progress[0].state !== "completed_verified" ||
      snapshot.outbox.length !== 1 || snapshot.outbox[0].status !== "verified" ||
      snapshot.verification.length !== 1 || snapshot.verification[0].result !== "completed_verified" ||
      snapshot.approval.length !== 1 || snapshot.approval[0].approval_key !== snapshot.generation[0].approval_key
    )) throw Error("german_joined.prior_generation");
  } else if (dissent) {
    const anchor = snapshot.version.find(row => row.id === catalog?.source_anchor_version_id);
    if ((catalog ? catalog.state !== "withdrawn" || anchor?.version_role !== "authoritative_source" ||
        anchor.cleaned_text !== previous.cleaned_text :
        target.kind === "dissent-summary" || (metadata.catalog && germanObject(metadata.catalog).sourceOnly === true)) ||
        article.cleaned_text !== previous.cleaned_text ||
        article.summary_json !== previous.summary_json || article.korean_title !== previous.korean_title ||
        target.date !== target.previousDate || article.case_key !== previous.case_key ||
        await sha256Canonical(germanRawSnapshot(article)) !== target.coreRawHash ||
        await sha256Canonical(germanRawSnapshot(previous)) !== target.coreRawHash ||
        await sha256Canonical(metadata) !== dissent.coreMetadataHash)
      throw Error("german_dissent_summary.predecessor");
    if (dissent.priorGenerationId && (
      snapshot.generation.length !== 1 || snapshot.generationHead.length !== 1 ||
      snapshot.generationHead[0].generation_id !== dissent.priorGenerationId ||
      snapshot.generation[0].generation_id !== dissent.priorGenerationId ||
      snapshot.generation[0].expected_version_id !== previous.id ||
      snapshot.generation[0].policy_version !== "worldcons.bverfg-joined-docket-correction.v1" ||
      snapshot.progress.length !== 1 || snapshot.progress[0].state !== "completed_verified" ||
      snapshot.outbox.length !== 1 || snapshot.outbox[0].status !== "verified" ||
      snapshot.verification.length !== 1 || snapshot.verification[0].result !== "completed_verified" ||
      snapshot.approval.length !== 1 || snapshot.approval[0].approval_key !== snapshot.generation[0].approval_key
    )) throw Error("german_dissent_summary.prior_generation");
  } else if (editorial) {
    const anchor=snapshot.version.find(row=>row.id===catalog?.source_anchor_version_id);
    if ((catalog && (catalog.state!=="withdrawn" || anchor?.version_role!=="authoritative_source" ||
        anchor.cleaned_text!==previous.cleaned_text)) ||
        article.cleaned_text!==previous.cleaned_text || article.summary_json!==previous.summary_json ||
        article.case_key!==previous.case_key || target.date!==target.previousDate ||
        await sha256Canonical(germanRawSnapshot(article))!==target.coreRawHash ||
        // Legacy Core and public copies can have different externalization
        // timestamps for the same immutable R2 bytes. Both complete rows
        // are independently pinned by snapshot hashes; payload must match.
        Object.entries(germanRawSnapshot(previous)).some(([key,value])=>
          key!=="raw_text_externalized_at" && article[key]!==value) ||
        await sha256Canonical(germanCaseMetadata(target,article.source_metadata))!==editorial.revisedCoreMetadataHash)
      throw Error("german_editorial.predecessor");
    if(editorial.priorGenerationId && (
      snapshot.generation.length!==1 || snapshot.generationHead.length!==1 ||
      snapshot.generationHead[0].generation_id!==editorial.priorGenerationId ||
      snapshot.generation[0].generation_id!==editorial.priorGenerationId ||
      snapshot.generation[0].expected_version_id!==previous.id ||
      snapshot.generation[0].policy_version!==editorial.priorGenerationPolicy ||
      snapshot.progress.length!==1 || snapshot.progress[0].state!=="completed_verified" ||
      snapshot.outbox.length!==1 || snapshot.outbox[0].status!=="verified" ||
      snapshot.verification.length!==1 || snapshot.verification[0].result!=="completed_verified" ||
      snapshot.approval.length!==1 || snapshot.approval[0].approval_key!==snapshot.generation[0].approval_key))
      throw Error("german_editorial.prior_generation");
  } else if (target.kind === "dissent" || target.kind === "ecli") {
    const anchor = snapshot.version.find(row => row.id === catalog?.source_anchor_version_id);
    if (!catalog || catalog.state !== "withdrawn" || catalog.revision !== "2" || anchor?.version_role !== "authoritative_source" ||
        anchor.cleaned_text !== previous.cleaned_text || article.cleaned_text !== previous.cleaned_text ||
        germanObject(metadata.catalog).sourceOnly !== true) throw Error("german_legacy.catalog_authority");
  } else if (catalog || (metadata.catalog && germanObject(metadata.catalog).sourceOnly)) {
    throw Error("german_legacy.catalog_authority");
  }
  if (target.kind === "ecli" && (article.content_hash !== null || article.case_key !== null || previous.case_key !== null ||
      article.summary_json !== previous.summary_json || previous.case_metadata_snapshot !== null ||
      previous.case_identifiers_snapshot !== null || article.raw_text_storage_ref !== null || previous.raw_text_storage_ref !== null ||
      snapshot.identifiers.length !== 1 || snapshot.identifiers[0].identifier_type !== "source_record_id" ||
      snapshot.identifiers[0].is_primary !== 1)) throw Error("german_ecli.ineligible_predecessor");
  if (target.replacement && (article.cleaned_text !== previous.cleaned_text || article.summary_json !== previous.summary_json ||
      article.raw_text_storage_ref !== previous.raw_text_storage_ref ||
      article.raw_text_blob_hash !== previous.raw_text_blob_hash || article.raw_text_blob_size !== previous.raw_text_blob_size ||
      article.raw_text_blob_contract_version !== previous.raw_text_blob_contract_version)) {
    throw Error("german_complete.divergent_predecessors");
  }
  if (target.kind === "complete" && target.dockets.length > 1 &&
      (snapshot.identifiers.length !== 0 || previous.case_identifiers_snapshot !== null ||
       germanObject(previous.source_metadata).caseNumber !== target.dockets[0]))
    throw Error("german_complete.unexpected_predecessor_dockets");
  return { article, publication, previous };
}

async function verifySource(evidence: GermanCorrectionEvidence, target: GermanTarget, article: Row, previous: Row) {
  if (target.stage) {
    const [job] = await e2eRows(evidence.ingest, "SELECT * FROM ingest_stage_jobs WHERE id=?", target.stage.id);
    if (!job || job.result_ref !== target.id || job.source_key !== GERMANY_LEGACY_SOURCE || job.stage !== "normalize" ||
        job.status !== "succeeded" || await sha256Canonical(job) !== target.stage.rowHash) throw Error("german_legacy.staged_job_changed");
  }
  const reads = new Map<string, Promise<ArrayBuffer | null>>();
  const read = (ref: string) => {
    const existing = reads.get(ref);
    if (existing) return existing;
    const pending = evidence.bucket.get(ref).then(object => object?.arrayBuffer() ?? null);
    reads.set(ref, pending);
    return pending;
  };
  await verifyGermanArchives(target, read, article, previous);
  if (!target.replacement) return undefined;
  const body = await readGermanCompleteBody(target.replacement, read);
  if (target.dockets.length > 1) {
    const anchors = germanJoinedAnchors(body);
    if (!anchors || anchors.date !== target.date ||
        await sha256Canonical(anchors.dockets) !== await sha256Canonical(target.dockets))
      throw Error("german_complete.restored_docket_anchors");
  }
  return body;
}

export async function verifyGermanCommittedContext(core: D1RuntimeDatabase, target: GermanTarget, version: Row, previous: Row) {
  const snapshot = await readGermanSnapshot(core, target);
  const [article] = snapshot.article;
  if (!article || article.content_hash !== (target.replacement?.contentHash ?? target.coreHash) || article.original_published_at !== version.original_published_at ||
      article.cleaned_text !== version.cleaned_text || article.summary_json !== version.summary_json || article.korean_title !== version.korean_title ||
      await sha256Canonical(germanObject(article.source_metadata)[germanProofField(target)]) !== await sha256Canonical(await germanProof(target)) ||
      await sha256Canonical(germanRawSnapshot(article)) !==
        (target.replacement ? await sha256Canonical(germanCompleteRaw(target.replacement)) : target.coreRawHash) ||
      await germanRowsHash(snapshot.catalog) !== target.snapshots.catalog ||
      await germanRowsHash(snapshot.caseMetadata) !== target.snapshots.caseMetadata ||
      await germanRowsHash(snapshot.sourcePolicy) !== target.snapshots.sourcePolicy ||
      snapshot.neuris.length || snapshot.release.length ||
      snapshot.version.length !== Object.keys(target.history).length + 1 ||
      !await verifyGermanVersion(target, version, previous)) return false;
  if (target.replacement && (article.lifecycle_review_state !== "unreviewed" || article.lifecycle_attention_state !== "clear" ||
      article.lifecycle_attention_code !== null || article.case_key !== version.case_key ||
      germanObject(article.source_metadata).ecli !== target.ecli ||
      await germanRowsHash(snapshot.tags) !== target.snapshots.tags)) return false;
  if (target.kind === "joined") {
    const metadata = germanObject(article.source_metadata);
    delete metadata[germanProofField(target)];
    const retained = snapshot.identifiers.filter(row => target.retainedIdentifierIds.includes(String(row.id)));
    const added = snapshot.identifiers.filter(row => !target.retainedIdentifierIds.includes(String(row.id)));
    if (await sha256Canonical(metadata) !== target.revisedCoreMetadataHash || article.case_key !== version.case_key ||
        await germanRowsHash(retained) !== target.snapshots.identifiers || added.length !== target.newIdentifiers.length ||
        target.newIdentifiers.some(docket => {
          const expected = germanJoinedIdentifier(target, docket);
          return !added.some(row => row.source_key === GERMANY_LEGACY_SOURCE && Object.entries(expected).every(
            ([key, value]) => row[key] === (key === "is_primary" ? Number(value) : value)));
        }) || await germanRowsHash(snapshot.tags) !== target.snapshots.tags) return false;
    for (const key of Object.keys(joinedHistoryTables)) {
      if (await germanRowsHash(snapshot[key]) !== target.snapshots[key]) return false;
    }
    const priorGeneration = snapshot.generation.filter(row => row.generation_id === target.priorGenerationId);
    const priorApproval = snapshot.approval.filter(row => priorGeneration.some(g => g.approval_key === row.approval_key));
    const priorPublications = snapshot.publicationHistory.filter(row => Number(row.publication_revision) <= target.publicationRevision);
    if (await germanRowsHash(priorGeneration) !== target.snapshots.generation ||
        await germanRowsHash(priorApproval) !== target.snapshots.approval ||
        await germanRowsHash(priorPublications) !== target.snapshots.publicationHistory) return false;
  } else if (isGermanSummaryOnly(target)) {
    const metadata = germanObject(article.source_metadata);
    delete metadata[germanProofField(target)];
    if (await sha256Canonical(metadata) !== target.coreMetadataHash ||
        article.case_key !== previous.case_key || version.case_key !== previous.case_key ||
        article.korean_title !== previous.korean_title ||
        await germanRowsHash(snapshot.identifiers) !== target.snapshots.identifiers ||
        await germanRowsHash(snapshot.tags) !== target.snapshots.tags) return false;
    for (const key of Object.keys(joinedHistoryTables)) {
      if (await germanRowsHash(snapshot[key]) !== target.snapshots[key]) return false;
    }
    const priorGeneration = snapshot.generation.filter(row => row.generation_id === target.priorGenerationId);
    const priorApproval = snapshot.approval.filter(row => priorGeneration.some(g => g.approval_key === row.approval_key));
    const priorPublications = snapshot.publicationHistory.filter(row => Number(row.publication_revision) <= target.publicationRevision);
    if (await germanRowsHash(priorGeneration) !== target.snapshots.generation ||
        await germanRowsHash(priorApproval) !== target.snapshots.approval ||
        await germanRowsHash(priorPublications) !== target.snapshots.publicationHistory) return false;
  } else if (isGermanEditorial(target)) {
    const editorial=target.replacement.editorial;
    const metadata=germanObject(article.source_metadata);
    delete metadata[germanProofField(target)];
    if(await sha256Canonical(metadata)!==editorial.revisedCoreMetadataHash ||
      article.case_key!==previous.case_key || version.case_key!==previous.case_key ||
      await germanRowsHash(snapshot.identifiers)!==target.snapshots.identifiers ||
      await germanRowsHash(snapshot.tags)!==target.snapshots.tags) return false;
    for(const key of Object.keys(joinedHistoryTables)){
      if(await germanRowsHash(snapshot[key])!==target.snapshots[key])return false;
    }
    const prior=snapshot.generation.filter(row=>row.generation_id===editorial.priorGenerationId);
    const approval=snapshot.approval.filter(row=>prior.some(g=>g.approval_key===row.approval_key));
    const history=snapshot.publicationHistory.filter(row=>Number(row.publication_revision)<=target.publicationRevision);
    if(await germanRowsHash(prior)!==target.snapshots.generation ||
       await germanRowsHash(approval)!==target.snapshots.approval ||
       await germanRowsHash(history)!==target.snapshots.publicationHistory) return false;
  } else if (target.kind === "ecli") {
    const metadata = germanObject(article.source_metadata);
    const expected = germanEcliIdentifiers(target);
    const legacy = snapshot.identifiers.filter(row => row.identifier_type === "source_record_id");
    const additions = snapshot.identifiers.filter(row => row.identifier_type !== "source_record_id");
    const correction = target.tagCorrection;
    const tags = snapshot.tags.map(row => correction && row.tag_id === correction.revised.tag_id ?
      { ...row, tag_id: correction.previous.tag_id } : row);
    if (legacy.length !== 1 || legacy[0].is_primary !== 0 || additions.length !== expected.length ||
        await germanRowsHash(legacy.map(row => ({ ...row, is_primary: 1 }))) !== target.snapshots.identifiers ||
        expected.some(({ is_primary, ...fields }) => !additions.some(row => row.is_primary === Number(is_primary) &&
          row.source_key === GERMANY_LEGACY_SOURCE && row.normalization_version === 1 &&
          Object.entries(fields).every(([key, value]) => row[key] === value))) ||
        article.case_key !== version.case_key || metadata.caseNumber !== target.dockets[0] ||
        metadata.docketNumber !== target.dockets[1] || (metadata.ecli ?? null) !== target.verifiedEcli ||
        await sha256Canonical(metadata.bverfgEcliProvenance) !==
          await sha256Canonical(germanObject(version.source_metadata).bverfgEcliProvenance) ||
        await germanRowsHash(tags) !== target.snapshots.tags ||
        (correction && (!snapshot.tags.some(row => row.tag_id === correction.revised.tag_id) ||
          !(await e2eRows(core, germanTagDefinition, ...germanTagArgs(correction.revised))).length))) return false;
  } else if (target.kind === "docket") {
    const [identifier] = snapshot.identifiers;
    if (snapshot.identifiers.length !== 1 || identifier.identifier_type !== "docket" || identifier.identifier_scope !== "decision" ||
        identifier.source_key !== GERMANY_LEGACY_SOURCE || identifier.raw_value !== target.dockets[0] ||
        identifier.is_primary !== 1 || identifier.normalized_value !== version.case_key || identifier.provenance_url !== target.url ||
        article.case_key !== version.case_key || germanObject(article.source_metadata).caseNumber !== target.dockets[0]) return false;
  } else if (target.kind === "complete" && target.dockets.length > 1) {
    if (snapshot.identifiers.length !== target.dockets.length ||
        target.dockets.some(docket => {
          const expected = germanJoinedIdentifier(target, docket);
          return !snapshot.identifiers.some(row => row.source_key === GERMANY_LEGACY_SOURCE &&
            row.normalization_version === 1 && Object.entries(expected).every(([key, value]) =>
              row[key] === (key === "is_primary" ? Number(value) : value)));
        }) || await sha256Canonical(germanObject(article.source_metadata).bverfgJoinedDockets) !==
          await sha256Canonical(germanObject(version.source_metadata).bverfgJoinedDockets)) return false;
  } else if (await germanRowsHash(snapshot.identifiers) !== target.snapshots.identifiers) return false;
  for (const row of snapshot.version) {
    if (row.id !== version.id && await sha256Canonical(row) !== target.history[String(row.id)]) return false;
  }
  await assertGermanOwner(core, target);
  return true;
}

export async function readGermanReplay(core: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, target: GermanTarget) {
  const [receipt] = await e2eRows(core, `SELECT p.version_id,p.revision,g.generation_id,g.approval_key,g.approval_evidence_ref,
      g.approval_snapshot_hash,g.source_evidence_ref,g.source_content_hash,g.discovery_candidate_id,g.pipeline_run_id,o.outbox_id
    FROM article_publications_p3 p
    JOIN article_version_heads_p3 h ON h.article_id=p.article_id AND h.current_version_id=p.version_id
    JOIN article_revision_heads_v4 h4 ON h4.article_id=p.article_id AND h4.current_version_id=p.version_id AND h4.current_revision=h.current_revision
    JOIN e2e_generation_heads_v1 gh ON gh.article_id=p.article_id
    JOIN e2e_generations_v1 g ON g.generation_id=gh.generation_id AND g.article_id=p.article_id AND g.generation_seq=gh.generation_seq
    JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=g.generation_id AND o.article_id=p.article_id AND o.status<>'superseded'
    JOIN article_publication_requests_p3 r ON r.article_id=p.article_id AND r.version_id=p.version_id AND r.publication_revision=p.revision
    JOIN e2e_generation_requests_v1 gr ON gr.article_id=p.article_id AND gr.idempotency_key=r.idempotency_key AND gr.generation_id=g.generation_id
    WHERE p.article_id=? AND p.id=? AND CAST(p.revision AS INTEGER)=? AND p.state='published'
      AND g.expected_version_id=p.version_id AND g.expected_version_revision=CAST(h.current_revision AS INTEGER)
      AND g.expected_publication_id=p.id AND g.expected_publication_revision=CAST(p.revision AS INTEGER)
      AND g.expected_publication_state='published' AND g.approval_mode='automatic' AND g.policy_version=? AND r.idempotency_key=?`,
    target.id, target.publicationId, target.publicationRevision + 1, germanCorrectionPolicy(target), germanRequestKey(target));
  if (!receipt) return null;
  const [[article], versions, [approval]] = await Promise.all([
    e2eRows(core, "SELECT * FROM articles WHERE id=?", target.id),
    e2eRows(core, "SELECT * FROM article_content_versions_p3 WHERE article_id=? AND id IN (?,?)", target.id, receipt.version_id, target.versionId),
    e2eRows(core, "SELECT * FROM e2e_approval_evidence_v1 WHERE approval_key=?", receipt.approval_key),
  ]);
  const previous = versions.find(row => row.id === target.versionId);
  const version = versions.find(row => row.id === receipt.version_id);
  if (!article || !previous || !version || !approval || approval.evidence_ref !== receipt.approval_evidence_ref ||
      approval.source_artifact_ref !== receipt.source_evidence_ref || approval.source_content_hash !== receipt.source_content_hash ||
      approval.approval_snapshot_hash !== receipt.approval_snapshot_hash || approval.pipeline_run_id !== receipt.pipeline_run_id ||
      approval.discovery_candidate_id !== receipt.discovery_candidate_id ||
      !await verifyGermanApproval(core, target, version, previous, approval, germanObject(approval.evidence_document))) {
    throw Error("german_legacy.replay_changed");
  }
  await verifySource(evidence, target, target.replacement ? previous : article, previous);
  return { articleId: target.id, versionId: String(receipt.version_id), publicationRevision: Number(receipt.revision),
    generationId: String(receipt.generation_id), outboxId: String(receipt.outbox_id), replay: true };
}

export async function verifyGermanApproval(core: D1RuntimeDatabase, target: GermanTarget, version: Row, previous: Row, approval: Row, document: Row) {
  const proofHash = await sha256Canonical(await germanProof(target));
  const policy = germanCorrectionPolicy(target);
  const identity = await approvalIdentity(target.id, version, policy);
  return document.schema === germanCorrectionApproval(target) && document.humanApproval === false && document.legalAccuracyVerified === false &&
    await sha256Canonical(document.checks) === await sha256Canonical(approvalChecks(target)) &&
    document.versionId === version.id && document.versionHash === version.content_hash && document.articleId === target.id &&
    document.policyVersion === policy && document.approvalKey === identity.approvalKey &&
    document.sourceArtifactRef === approval.source_artifact_ref && document.sourceContentHash === identity.sourceContentHash &&
    document.approvalSnapshotHash === identity.approvalSnapshotHash && document.candidateId === approval.discovery_candidate_id &&
    document.pipelineRunId === approval.pipeline_run_id &&
    approval.approval_key === identity.approvalKey && approval.article_id === target.id && approval.policy_version === policy &&
    approval.approval_snapshot_hash === identity.approvalSnapshotHash && approval.source_content_hash === identity.sourceContentHash &&
    approval.source_artifact_hash === proofHash && document.sourceArtifactHash === proofHash &&
    await sha256Canonical(document.sourceArtifact) === proofHash &&
    await verifyGermanCommittedContext(core, target, version, previous);
}

function approvalChecks(target: GermanTarget) {
  if(isGermanEditorial(target)&&target.replacement.editorial.rubrumRecovery)return {
    exactHistoricalSnapshot:true, fixedDraft:true, ownershipChecked:true,
    supportingSourceBytesVerified:true, officialPublicRubrumVerified:true,
    all67PublicPartiesVerified:true, publicCounselRedactionPreserved:true,
    previousOrderReasonsAndFooterPreserved:true, originalVersionPreserved:true,
    independentFullCourtPdfVerified:false, omittedRubrum:false,
  };
  if(isGermanEditorial(target))return {
    exactHistoricalSnapshot:true, fixedDraft:true, ownershipChecked:true,
    supportingSourceBytesVerified:true, editorialEditsPinned:true,
    originalVersionPreserved:true, independentFullCourtPdfVerified:false,
    omittedRubrum:target.replacement.editorial.omittedRubrum,
  };
  if (target.kind === "source-flag-summary" && target.evidence.scope==="official_neuris_reviewed_text_variant") return {
    exactHistoricalSnapshot: true, fixedDraft: true, unchangedOwner: true,
    independentOfficialApiBytesVerified: true, officialOrderMatched: true,
    officialReasonsDifferencesExhaustivelyPinned: true, fullNumberedReasonSequence: true,
    officialHeadnotesChecked: true, independentFullCourtHtmlVerified: false,
    materialDifferenceWarningRetained: target.evidence.variant?.disposition==="material_difference_warning",
  };
  if (target.kind === "source-flag-summary") return {
    exactHistoricalSnapshot: true, fixedDraft: true, unchangedOwner: true,
    independentOfficialApiBytesVerified: true, officialOrderAndReasonsMatched: true,
    officialHeadnotesChecked: true, fullNumberedReasonSequence: true,
  };
  if (target.kind === "dissent-summary") return {
    exactHistoricalSnapshot: true, fixedDraft: true, unchangedOwner: true,
    immutableSignedOpinion: true, officialExcerptEditorialComparison: true,
    independentFullOfficialBytesVerified: false,
  };
  if (target.kind === "joined") return {
    exactHistoricalSnapshot: true, ownershipChecked: true, archivedCourtHeading: true,
    archivedDecisionOrder: target.evidence.scope === "archived_immutable_body",
    independentOfficialOrder: target.evidence.scope === "archived_header_official_order",
    archivesVerified: target.archives.length > 0, stagedCaptureVerified: Boolean(target.stage),
  };
  return { exactHistoricalSnapshot: true, fixedDraft: true, ownershipChecked: true,
    archivesVerified: target.archives.length > 0, stagedCaptureVerified: Boolean(target.stage),
    independentOfficialEvidence: Boolean(target.evidence.independentOfficial),
    ...(target.replacement ? { completeSourceBytesVerified: true } : {}),
    ...(target.kind === "ecli" ? { officialEvidenceBytesVerified: true, officialEcliConfirmed: target.verifiedEcli !== null } : {}) };
}

export async function prepareGermanCorrection(core: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, target: GermanTarget) {
  const snapshot = await readGermanSnapshot(core, target);
  const { article, publication, previous } = await assertSnapshot(snapshot, target);
  const [, completeBody] = await Promise.all([assertGermanOwner(core, target), verifySource(evidence, target, article, previous)]);
  const now = new Date().toISOString();
  const proof = await germanProof(target);
  const candidate = await germanVersionFields(target, previous, article, completeBody);
  const revised = {
    ...article, original_published_at: candidate.original_published_at, case_key: candidate.case_key,
    ...(target.replacement ? { ...germanCompleteRaw(target.replacement), cleaned_text: candidate.cleaned_text,
      content_hash: target.replacement.contentHash } : {}),
    korean_title: candidate.korean_title, summary_json: candidate.summary_json,
    source_metadata: JSON.stringify({ ...germanCaseMetadata(target, article.source_metadata), [germanProofField(target)]: proof }),
    updated_at: now,
  };
  const policy = germanCorrectionPolicy(target);
  const identity = await approvalIdentity(target.id, candidate, policy);
  const sourceArtifactHash = await sha256Canonical(proof);
  const e2eApproval: E2EApprovalContext = {
    policyVersion: policy, mode: "automatic", hashSchema: APPROVAL_HASH_SCHEMA,
    evidenceRef: "core:e2e-approval:" + identity.approvalKey, sourceEvidenceRef: "core:bverfg-legacy-source:" + sourceArtifactHash,
    pipelineRunId: germanRequestKey(target),
    discoveryCandidateId: target.stage?.id ?? target.versionId,
  };
  return {
    article, publication, previous, candidate, revised, now, e2eApproval, sourceArtifactHash,
    priorGenerationId: isGermanEditorial(target) ? target.replacement.editorial.priorGenerationId :
      target.kind === "joined" || isGermanSummaryOnly(target) ? target.priorGenerationId : null,
    async statements(version: Row) {
      if (!await verifyGermanVersion(target, version, previous) ||
          (await approvalIdentity(target.id, version, policy)).approvalKey !== identity.approvalKey) {
        throw Error("german_legacy.version_candidate_changed");
      }
      const token = crypto.randomUUID();
      const guards = [];
      for (const [key, [table, column]] of Object.entries(snapshotTables(target))) {
        const rows = snapshot[key];
        guards.push(core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion)
          VALUES (?,(SELECT count(*) FROM ${table} WHERE ${column}=?)=?)`).bind(token + ":" + key, snapshotKey(key, target), rows.length));
        for (const [index, row] of rows.entries()) {
          const columns = Object.keys(row);
          if (columns.length >= 99 || columns.some(name => !/^[a-z_][a-z0-9_]*$/u.test(name))) throw Error("german_legacy.snapshot_columns");
          guards.push(core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion)
            VALUES (?,EXISTS(SELECT 1 FROM ${table} WHERE ${column}=? AND ${allPredicates(columns.map(name => `"${name}" IS ?`))}))`)
            .bind(`${token}:${key}:${index}`, snapshotKey(key, target), ...columns.map(name => row[name])));
        }
      }
      const { sql, args } = germanOwnerConflictQuery(target);
      guards.push(core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES (?,NOT EXISTS(${sql}))`).bind(token, ...args));
      const document = {
        schema: germanCorrectionApproval(target), ...identity, articleId: target.id, policyVersion: policy,
        sourceArtifact: proof, sourceArtifactHash, sourceArtifactRef: e2eApproval.sourceEvidenceRef,
        candidateId: e2eApproval.discoveryCandidateId, pipelineRunId: e2eApproval.pipelineRunId,
        versionId: version.id, versionHash: version.content_hash, checks: approvalChecks(target),
        humanApproval: false, legalAccuracyVerified: false, observedAt: now,
      };
      const completeFields = target.replacement ? `,cleaned_text=?,content_hash=?,raw_text=NULL,raw_text_storage_ref=?,
        raw_text_blob_hash=?,raw_text_blob_size=?,raw_text_externalized_at=?,raw_text_blob_contract_version=?,
        translation_provider=NULL,translation_model=NULL,embedding_provider=NULL,embedding_model=NULL,
        embedding_dimensions=NULL,embedding_input_hash=NULL,embedding_generated_at=NULL` : "";
      const completeValues = target.replacement ? [revised.cleaned_text, revised.content_hash, revised.raw_text_storage_ref,
        revised.raw_text_blob_hash, revised.raw_text_blob_size, revised.raw_text_externalized_at, revised.raw_text_blob_contract_version] : [];
      const updates = isGermanSummaryOnly(target)
        ? [core.prepare("UPDATE articles SET summary_json=?,source_metadata=?,updated_at=? WHERE id=?")
            .bind(revised.summary_json,revised.source_metadata,now,target.id)]
        : target.kind === "joined"
        ? [core.prepare("UPDATE articles SET case_key=?,source_metadata=?,updated_at=? WHERE id=?")
          .bind(revised.case_key, revised.source_metadata, now, target.id)]
        : [core.prepare(`UPDATE articles SET original_published_at=?,case_key=?,korean_title=?,summary_json=?,source_metadata=?,updated_at=?${completeFields} WHERE id=?`)
          .bind(revised.original_published_at, revised.case_key, revised.korean_title, revised.summary_json, revised.source_metadata,
            now, ...completeValues, target.id)];
      if (target.kind === "docket") updates.push(core.prepare(`INSERT INTO case_identifiers_v1
        (id,article_id,source_key,identifier_type,identifier_scope,raw_value,normalized_value,normalization_version,is_primary,provenance_url,created_at)
        VALUES (?,?,?,'docket','decision',?,?,1,1,?,?)`).bind(crypto.randomUUID(), target.id, GERMANY_LEGACY_SOURCE,
        target.dockets[0], revised.case_key, target.url, now));
      if (target.kind === "joined" || (target.kind === "complete" && target.dockets.length > 1)) {
        for (const docket of target.kind === "joined" ? target.newIdentifiers : target.dockets) {
          const identifier = germanJoinedIdentifier(target, docket);
          updates.push(core.prepare(`INSERT INTO case_identifiers_v1
            (id,article_id,source_key,identifier_type,identifier_scope,raw_value,normalized_value,normalization_version,is_primary,provenance_url,created_at)
            VALUES (?,?,?,'docket','decision',?,?,1,?,?,?)`).bind(crypto.randomUUID(), target.id, GERMANY_LEGACY_SOURCE,
            docket, identifier.normalized_value, Number(identifier.is_primary), target.url, now));
        }
      }
      if (target.kind === "ecli") {
        updates.push(core.prepare("UPDATE case_identifiers_v1 SET is_primary=0 WHERE id=? AND article_id=?")
          .bind(snapshot.identifiers[0].id, target.id));
        for (const identifier of germanEcliIdentifiers(target)) {
          updates.push(core.prepare(`INSERT INTO case_identifiers_v1
            (id,article_id,source_key,identifier_type,identifier_scope,raw_value,normalized_value,normalization_version,is_primary,provenance_url,created_at)
            VALUES (?,?,?,?,?,?,?,1,?,?,?)`).bind(crypto.randomUUID(), target.id, GERMANY_LEGACY_SOURCE,
            identifier.identifier_type, identifier.identifier_scope, identifier.raw_value, identifier.normalized_value,
            Number(identifier.is_primary), identifier.provenance_url, now));
        }
        if (target.tagCorrection) {
          const { previous, revised } = target.tagCorrection;
          for (const definition of [previous, revised]) {
            guards.push(core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES (?,EXISTS(${germanTagDefinition}))`)
              .bind(token + ":tag:" + definition.tag_id, ...germanTagArgs(definition)));
          }
          updates.push(core.prepare("UPDATE article_tags SET tag_id=? WHERE article_id=? AND tag_id=?")
            .bind(revised.tag_id, target.id, previous.tag_id));
        }
      }
      return {
        guards, updates,
        approval: core.prepare(`INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,
          policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(identity.approvalKey, target.id, identity.approvalSnapshotHash, identity.sourceContentHash,
          policy, e2eApproval.evidenceRef, e2eApproval.sourceEvidenceRef, sourceArtifactHash, e2eApproval.discoveryCandidateId,
          e2eApproval.pipelineRunId, canonicalJson(document), now),
        cleanup: core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=? OR token GLOB ?").bind(token, token + ":*"),
      };
    },
  };
}
