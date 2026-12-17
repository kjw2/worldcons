import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { approvalIdentity, NEURIS_OPERATOR_APPROVAL_POLICY, REMOVAL_AUTHORITY_POLICY, sha256Canonical } from "../e2e/contracts";
import { currentGenerations, e2eRows, type GenerationRow } from "../e2e/generation-state";
import { projectionFingerprints } from "../e2e/search-generation-guard";
import { CURRENT_OUTBOX_SQL } from "../e2e/search-repair-dispatcher";
import { ELIGIBLE_PUBLISHED_PREDICATE } from "../search-projection/d1-sync";
import type { SearchProjectionDocument, SearchProjectionFtsDocument } from "../search-projection/types";
import type { Terminal } from "./dead-letter-guard";
import { readPinpointRelease } from "@/lib/ingest/neuris-pinpoint";
import { HISTORY_POLICY, historicalJob, verifyHistoricalSearch } from "../e2e/german-publication-snapshot";

// M1's verified ACTION alias predicate plus an exact HJ identifier, current
// published owner, no competing approval and no publication of the alias.
const owner = `SELECT b.id FROM articles b
  JOIN article_publications_p3 p ON p.article_id=b.id
  JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=b.id
  WHERE b.id<>a.id AND b.source_key=a.source_key AND b.status='summarized' AND b.translation_status='translated'
    AND b.canonical_url='https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/'||json_extract(a.source_metadata,'$.hjId')
    AND b.canonical_url=substr(a.canonical_url,1,instr(a.canonical_url,'?ACTION=')-1)
    AND CAST(json_extract(b.source_metadata,'$.hjId') AS TEXT)=CAST(json_extract(a.source_metadata,'$.hjId') AS TEXT)
    AND b.content_hash=a.content_hash AND b.cleaned_text=a.cleaned_text AND length(a.cleaned_text)>0
    AND b.original_published_at=a.original_published_at AND b.original_language=a.original_language
    AND ${ELIGIBLE_PUBLISHED_PREDICATE}`;

export const articleReviewSql = `SELECT a.id,a.source_key,a.content_hash,a.updated_at,a.fetched_at,
    a.canonical_url,CAST(json_extract(a.source_metadata,'$.hjId') AS TEXT) hj_id,
    p.state,p.version_id,p.revision,p.id publication_id,v.content_hash version_hash,h.generation_id,
    CASE WHEN a.source_key='es-tribunal-constitucional' AND p.id IS NULL AND h.generation_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM e2e_approval_evidence_v1 ae WHERE ae.article_id=a.id)
      AND NOT EXISTS (SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)
      THEN (SELECT CASE WHEN count(*)=1 THEN min(id) END FROM (${owner})) END owner_id,
    a.status='metadata_only' AND a.lifecycle_collection_state='metadata_only' AND a.review_state='needs_triage'
      AND a.lifecycle_processing_state='not_ready' AND a.lifecycle_review_state='needs_review'
      AND a.lifecycle_attention_code='collection.metadata_only' AND a.summary_json IS NULL
      AND json_extract(a.source_metadata,'$.sourceTextStatus')='awaiting_hj_full_text'
      AND json_extract(a.source_metadata,'$.review.reason') IN ('official_source_body_unavailable','official_source_body_and_date_mismatch')
      AND COALESCE(json_extract(a.source_metadata,'$.collectionSafety.contenidoIrrelevanteParaInternet'),0)<>1
      AND a.canonical_url='https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/'||json_extract(a.source_metadata,'$.hjId')
      AND p.id IS NULL AND h.generation_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM article_content_versions_p3 x WHERE x.article_id=a.id)
      AND NOT EXISTS (SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id) awaiting,
    (${ELIGIBLE_PUBLISHED_PREDICATE}) AND a.status='summarized' AND a.translation_status='translated'
      AND a.lifecycle_collection_state='source_text_ready' AND a.lifecycle_processing_state='complete'
      AND a.lifecycle_review_state IN ('unreviewed','approved') AND a.lifecycle_attention_state='clear'
      AND json_extract(a.source_metadata,'$.collection.publishable')=1 AND a.catalog_ai_stale_v4=0
      AND v.cleaned_text=a.cleaned_text AND length(a.cleaned_text)>0 AND a.summary_json=v.summary_json
      AND v.canonical_url=a.canonical_url AND v.original_published_at IS a.original_published_at AS eligible,
    EXISTS (SELECT 1 FROM article_publication_history_p3 ph WHERE ph.article_id=a.id AND ph.publication_id=p.id
      AND ph.publication_revision=p.revision AND ph.to_state=p.state AND ph.to_version_id=p.version_id) history
    FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id
    LEFT JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id AND v.source_key=a.source_key
    LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=a.id`;

async function article(core: D1RuntimeDatabase, id: string) {
  const rows = await e2eRows(core, articleReviewSql + " WHERE a.id=?", id);
  return rows.length === 1 ? rows[0] : null;
}

// Pin the generation as the outer lookup. Without this, SQLite can start
// a batch at every historical verification receipt and scan the outbox.
export const receiptReviewJoins = `FROM e2e_generations_v1 g
    CROSS JOIN e2e_approval_evidence_v1 b ON b.approval_key=g.approval_key AND b.article_id=g.article_id
      AND b.policy_version=g.policy_version AND b.approval_snapshot_hash=g.approval_snapshot_hash
      AND b.source_content_hash=g.source_content_hash AND b.evidence_ref=g.approval_evidence_ref
      AND b.source_artifact_ref=g.source_evidence_ref AND b.pipeline_run_id=g.pipeline_run_id
      AND b.discovery_candidate_id=g.discovery_candidate_id
      AND json_extract(b.evidence_document,'$.articleId')=g.article_id
      AND json_extract(b.evidence_document,'$.approvalKey')=g.approval_key
      AND json_extract(b.evidence_document,'$.approvalSnapshotHash')=g.approval_snapshot_hash
      AND json_extract(b.evidence_document,'$.sourceContentHash')=g.source_content_hash
      AND json_extract(b.evidence_document,'$.policyVersion')=g.policy_version
      AND json_extract(b.evidence_document,'$.sourceArtifactRef')=g.source_evidence_ref
      AND json_extract(b.evidence_document,'$.pipelineRunId')=g.pipeline_run_id
      AND json_extract(b.evidence_document,'$.candidateId')=g.discovery_candidate_id
      AND json_extract(b.evidence_document,'$.sourceArtifactHash')=b.source_artifact_hash
    CROSS JOIN e2e_verification_evidence_v1 e ON e.generation_id=g.generation_id
    CROSS JOIN e2e_generation_progress_v1 t ON t.generation_id=g.generation_id AND t.verified_at=e.verified_at
      AND t.verification_evidence_ref='core:e2e-verification:'||e.evidence_id
      AND t.state=CASE WHEN e.result='withdrawal_verified' THEN 'blocked' ELSE 'completed_verified' END
    CROSS JOIN e2e_verification_jobs_v1 j ON j.generation_id=g.generation_id AND j.status='verified'
      AND j.verification_fence=e.verification_fence AND j.applied_fence=e.applied_fence
    CROSS JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=g.generation_id AND o.status='verified'
      AND o.fencing_token=e.applied_fence AND o.evidence_ref=t.verification_evidence_ref
    CROSS JOIN e2e_search_apply_receipts_v1 s ON s.generation_id=g.generation_id AND s.outbox_id=o.outbox_id
      AND s.fencing_token=e.applied_fence AND s.document_fingerprint=e.document_fingerprint
      AND s.fts_fingerprint=e.fts_fingerprint`;

// Reuse the existing final verifier's durable result. This never invokes a
// verifier, creates an approval, probes an API or treats Queue ACK as success.
async function verified(core: D1RuntimeDatabase, search: D1RuntimeDatabase, a: GenerationRow, job?: Terminal) {
  const removed = a.state === "withdrawn";
  const historical = job && historicalJob(job) && a.state === "published";
  if (!a.generation_id || !a.version_hash || !a.history || (!removed && !a.eligible && !historical)) return null;
  const receipt = () => e2eRows(core, `SELECT g.*,b.created_at approved_at,e.evidence_id,e.verified_at,e.evidence_document,e.result,
      e.applied_fence,e.verification_fence,e.document_fingerprint,e.fts_fingerprint
    ${receiptReviewJoins}
    WHERE g.generation_id=? AND ${CURRENT_OUTBOX_SQL}`, a.generation_id);
  const [r] = await receipt();
  if (!r || r.article_id !== a.id || r.source_key !== a.source_key || r.expected_version_id !== a.version_id
      || r.expected_publication_id !== a.publication_id || r.expected_publication_state !== a.state
      || r.result !== (removed ? "withdrawal_verified" : "completed_verified")
      || (removed && r.policy_version !== REMOVAL_AUTHORITY_POLICY)
      || (job && !removed && job.stage === "public-judgment" && !(Date.parse(String(r.approved_at)) > Date.parse(job.completed_at!)))
      || (job && !removed && job.stage === "publish" && !(Date.parse(String(r.created_at)) > Date.parse(job.completed_at!)))
      || (job && !(Date.parse(String(r.verified_at)) > Date.parse(job.completed_at!)))) return null;

  // Different summaries cannot satisfy ordinary publication eligibility.
  // Only the exact prior publication may qualify as a duplicate, with a live proof.
  if (historical) {
    const [evidence] = await e2eRows(core, "SELECT * FROM e2e_approval_evidence_v1 WHERE approval_key=?", r.approval_key);
    if (!evidence || !await verifyHistoricalSearch(core, r, evidence)) return null;
  }
  const proof = JSON.parse(String(r.evidence_document));
  if (proof.schema !== "worldcons.verification.v1" || await sha256Canonical(proof) !== r.evidence_id
      || proof.generationId !== r.generation_id || proof.articleId !== a.id || proof.versionId !== a.version_id
      || proof.versionRevision !== r.expected_version_revision || proof.publicationRevision !== r.expected_publication_revision
      || proof.policyVersion !== r.policy_version || proof.generationSeq !== r.generation_seq
      || proof.publicationId !== a.publication_id || proof.approvalKey !== r.approval_key
      || proof.result !== r.result || proof.verifiedAt !== r.verified_at || proof.appliedFence !== r.applied_fence
      || proof.verificationFence !== r.verification_fence || proof.documentFingerprint !== r.document_fingerprint
      || proof.ftsFingerprint !== r.fts_fingerprint || proof.projectionInputHash !== r.projection_input_hash) return null;

  const [version] = await e2eRows(core, "SELECT * FROM article_content_versions_p3 WHERE id=?", a.version_id);
  if (!version || version.article_id !== a.id || version.content_hash !== a.version_hash
      || Number(version.revision) !== r.expected_version_revision) return null;
  const identity = await approvalIdentity(String(a.id), version, String(r.policy_version), String(r.approval_hash_schema));
  if (identity.approvalKey !== r.approval_key || identity.approvalSnapshotHash !== r.approval_snapshot_hash
      || identity.sourceContentHash !== r.source_content_hash) return null;

  const [guard] = await e2eRows(search, "SELECT * FROM e2e_search_generation_guards_v1 WHERE article_id=?", a.id);
  if (!guard || guard.generation_id !== r.generation_id || guard.generation_seq !== r.generation_seq
      || guard.version_id !== a.version_id || guard.version_revision !== r.expected_version_revision
      || guard.publication_id !== a.publication_id || guard.publication_revision !== r.expected_publication_revision
      || guard.publication_state !== a.state || guard.policy_version !== r.policy_version
      || guard.projection_input_hash !== r.projection_input_hash || guard.fencing_token !== r.applied_fence
      || guard.tombstone !== Number(removed) || guard.document_fingerprint !== r.document_fingerprint
      || guard.fts_fingerprint !== r.fts_fingerprint) return null;
  const docs = await e2eRows(search, "SELECT * FROM search_documents WHERE article_id=? LIMIT 2", a.id);
  const fts = await e2eRows(search, "SELECT * FROM search_fts WHERE article_id=? LIMIT 2", a.id);
  if (docs.length !== Number(!removed) || fts.length !== docs.length) return null;
  const actual = await projectionFingerprints(removed ? null : docs[0] as unknown as SearchProjectionDocument,
    removed ? null : fts[0] as unknown as SearchProjectionFtsDocument);
  if (actual.documentFingerprint !== r.document_fingerprint || actual.ftsFingerprint !== r.fts_fingerprint) return null;

  const latest = (await currentGenerations(core, [String(a.id)])).get(String(a.id));
  if (!latest?.input_current || latest.generation_id !== r.generation_id
      || await sha256Canonical(await receipt()) !== await sha256Canonical([r])) return null;
  return { evidenceId: r.evidence_id, verifiedAt: r.verified_at, approvalKey: r.approval_key, policy: r.policy_version };
}

// The operator-approved NeuRIS release stores text and summary in P3 only.
// Keep the generic dead-letter and health checks on their own Core predicate.
async function operatorArticle(core: D1RuntimeDatabase, id: string): Promise<GenerationRow | null> {
  const base = await article(core, id);
  if (!base || base.state !== "published" || base.source_key !== "de-bverfg" || base.eligible) return base;
  const rows = await e2eRows(core, `SELECT a.id,a.source_key,a.content_hash,a.updated_at,a.canonical_url,
      p.state,p.version_id,p.revision,p.id publication_id,v.content_hash version_hash,h.generation_id,
      m.normalize_job_id,m.evidence_hash,r.approval_key release_approval,
      EXISTS (SELECT 1 FROM article_publication_history_p3 ph WHERE ph.article_id=a.id AND ph.publication_id=p.id
        AND ph.publication_revision=p.revision AND ph.to_state=p.state AND ph.to_version_id=p.version_id) history,
      (${ELIGIBLE_PUBLISHED_PREDICATE}) eligible
    FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published'
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id AND v.source_key=a.source_key
    JOIN bverfg_neuris_promotions_v1 m ON m.article_id=a.id AND m.canonical_url=a.canonical_url
      AND m.normalize_job_id=json_extract(a.source_metadata,'$.neurisPromotion.normalizeJobId')
    JOIN bverfg_neuris_releases_v1 r ON r.article_id=a.id AND r.version_id=v.id AND r.version_hash=v.content_hash
    JOIN e2e_generation_heads_v1 h ON h.article_id=a.id
    JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.article_id=a.id
      AND g.approval_key=r.approval_key AND g.policy_version=?
    WHERE a.id=? AND a.source_key='de-bverfg' AND a.status='summarized' AND a.translation_status='translated'
      AND a.lifecycle_collection_state='source_text_ready' AND a.lifecycle_processing_state='complete'
      AND a.lifecycle_review_state='approved' AND a.lifecycle_attention_state='clear'
      AND json_extract(a.source_metadata,'$.collection.publishable')=1 AND a.catalog_ai_stale_v4=0
      AND a.cleaned_text IS NULL AND a.summary_json IS NULL AND length(v.cleaned_text)>0 AND length(v.summary_json)>0
      AND v.canonical_url=a.canonical_url AND v.original_published_at=a.original_published_at`,
    NEURIS_OPERATOR_APPROVAL_POLICY, id);
  return rows.length === 1 && rows[0].version_id === base.version_id &&
    rows[0].generation_id === base.generation_id ? rows[0] : null;
}

// Operator-only check of the current publication. Independent of historical
// job resolution. The health endpoint never reads full versions or FTS text.
export async function inspectPublication(core: D1RuntimeDatabase, search: D1RuntimeDatabase, id: string) {
  const a = await operatorArticle(core, id);
  if (!a || a.state !== "published") return null;
  const proof = await verified(core, search, a);
  if (!proof || await sha256Canonical(a) !== await sha256Canonical(await operatorArticle(core, id))) return null;
  return { articleId: id, source: a.source_key, contentHash: a.content_hash,
    versionId: a.version_id, generationId: a.generation_id, ...proof };
}

// Only this operator check can follow a verified correction from the original
// private NeuRIS owner. Keep general eligibility and alert rules unchanged.
export async function inspectCorrectedPublication(core: D1RuntimeDatabase, search: D1RuntimeDatabase,
  id: string, promotionHash: string) {
  const release = await readPinpointRelease(core, id);
  if (!release) return null;
  const snapshot = () => e2eRows(core, `SELECT a.id,a.source_key,a.content_hash,a.updated_at,
      p.state,p.version_id,p.revision,p.id publication_id,v.content_hash version_hash,h.generation_id,
      EXISTS (SELECT 1 FROM article_publication_history_p3 ph WHERE ph.article_id=a.id AND ph.publication_id=p.id
        AND ph.publication_revision=p.revision AND ph.to_state=p.state AND ph.to_version_id=p.version_id) history,
      (${ELIGIBLE_PUBLISHED_PREDICATE}) eligible
    FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published'
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id AND v.source_key=a.source_key
    JOIN bverfg_neuris_promotions_v1 m ON m.article_id=a.id AND m.evidence_hash=? AND m.canonical_url=a.canonical_url
      AND m.normalize_job_id=json_extract(a.source_metadata,'$.neurisPromotion.normalizeJobId')
    JOIN e2e_generation_heads_v1 h ON h.article_id=a.id AND h.generation_id=?
    JOIN article_embedding_artifacts em ON em.article_id=a.id AND em.article_version_id=v.id AND em.content_hash=v.content_hash
    JOIN published_embedding_repairs_v1 ep ON ep.article_id=a.id AND ep.version_id=v.id AND ep.verified_at IS NOT NULL
    WHERE a.id=? AND v.id=? AND v.content_hash=? AND a.source_key='de-bverfg'
      AND a.status='summarized' AND a.translation_status='translated' AND a.review_state='approved'
      AND a.lifecycle_collection_state='source_text_ready' AND a.lifecycle_processing_state='complete'
      AND a.lifecycle_review_state='approved' AND a.lifecycle_attention_state='clear'
      AND json_extract(a.source_metadata,'$.collection.publishable')=1 AND a.catalog_ai_stale_v4=0
      AND a.cleaned_text IS NULL AND a.summary_json IS NULL AND length(v.cleaned_text)>0 AND length(v.summary_json)>0
      AND v.canonical_url=a.canonical_url AND v.original_published_at=a.original_published_at`,
    promotionHash, release.generationId, id, release.versionId, release.hash);
  const rows = await snapshot();
  if (rows.length !== 1) return null;
  const check = await verified(core, search, rows[0]);
  if (!check || await sha256Canonical(rows) !== await sha256Canonical(await snapshot())) return null;
  return { ...release, ...check };
}

export async function reviewArticle(core: D1RuntimeDatabase, search: D1RuntimeDatabase, job: Terminal) {
  const a = await article(core, job.article_id);
  if (!a || a.source_key !== job.source_key) return { reason: "identity_unconfirmed" };
  const anchor = { contentHash: a.content_hash, publicationState: a.state, versionId: a.version_id,
    publicationRevision: a.revision, generationId: a.generation_id };
  if (job.source_version !== job.content_hash || a.content_hash !== job.content_hash) return { reason: "stale_source", anchor };
  if (a.owner_id && ["public-judgment","translate"].includes(job.stage)) {
    const owner=await inspectPublication(core,search,String(a.owner_id));
    if(!owner || owner.source!==job.source_key || owner.contentHash!==job.content_hash ||
      (await e2eRows(search,"SELECT 1 FROM search_documents WHERE article_id=? LIMIT 1",job.article_id)).length ||
      await sha256Canonical(a)!==await sha256Canonical(await article(core,job.article_id)))
      return {reason:"owner_search_unconfirmed",anchor};
    return {reason:"verified_alias",anchor:{...anchor,ownerId:owner.articleId,versionId:owner.versionId,
      generationId:owner.generationId,evidenceId:owner.evidenceId}};
  }
  if (a.awaiting === 1 && job.stage === "translate" && job.source_key === "es-tribunal-constitucional")
    return { reason: "awaiting_hj_full_text", anchor };
  const proof = await verified(core, search, a, job);
  if (!proof) return { reason: "authority_unconfirmed", anchor };
  // Search and Core reads are separate observations. Discard a changed review.
  if (await sha256Canonical(a) !== await sha256Canonical(await article(core, job.article_id)))
    return { reason: "authority_changed" };
  if (proof.policy === HISTORY_POLICY && historicalJob(job))
    return { reason: "verified_existing_publication", anchor: { ...anchor, ...proof, candidatePublished: false } };
  return { reason: a.state === "withdrawn" ? "withdrawal_verified" : "current_verified", anchor: { ...anchor, ...proof } };
}
