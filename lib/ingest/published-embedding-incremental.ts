import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { CURRENT_GENERATION_SQL } from "@/lib/cloudflare/e2e/search-repair-dispatcher";
import { ELIGIBLE_PUBLISHED_PREDICATE } from "@/lib/cloudflare/search-projection/d1-sync";

export const eligiblePublishedEmbedding = `a.status='summarized'
  AND (a.review_state IS NULL OR a.review_state NOT IN ('needs_review','needs_triage','closed_private','rejected','blocked'))
  AND (a.lifecycle_review_state IS NULL OR a.lifecycle_review_state NOT IN ('needs_review','closed_private'))
  AND (a.lifecycle_attention_state IS NULL OR a.lifecycle_attention_state='clear')
  AND (${ELIGIBLE_PUBLISHED_PREDICATE})`;
export const missingPublishedEmbedding = `(e.article_version_id IS NULL OR e.article_id IS NOT v.article_id OR e.content_hash IS NOT v.content_hash
  OR e.provider IS NOT 'gemini' OR e.model IS NOT 'gemini-embedding-001' OR e.dimensions IS NOT 1536
  OR length(coalesce(e.input_hash,''))<>64 OR e.input_hash GLOB '*[^0-9a-f]*' OR julianday(e.generated_at) IS NULL)`;

// An embedding is derived from an already authorized publication. Never create
// a generation, approve an article or advance search/verification state here.
export const ownerJoins = `
  LEFT JOIN e2e_source_policies_v1 s ON s.source_key=a.source_key
  LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=a.id
  LEFT JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.article_id=a.id
  LEFT JOIN e2e_approval_evidence_v1 ev ON ev.approval_key=g.approval_key AND ev.article_id=a.id`;
export const ownerSnapshot = `json_array(a.source_key,s.required,s.updated_at,h.generation_id,g.approval_key,
  g.approval_mode,g.policy_version,g.approval_snapshot_hash,ev.source_artifact_hash,
  a.review_state,a.lifecycle_review_state,a.lifecycle_attention_state)`;
export const authorizedPublication = `a.source_key=v.source_key AND (
  (h.article_id IS NULL AND coalesce(s.required,0)=0) OR
  (g.source_key=v.source_key AND g.expected_publication_state='published'
    AND g.expected_version_revision=CAST(v.revision AS INTEGER) AND ${CURRENT_GENERATION_SQL}
    AND ev.approval_snapshot_hash=g.approval_snapshot_hash AND ev.source_content_hash=g.source_content_hash
    AND ev.policy_version=g.policy_version AND ev.evidence_ref=g.approval_evidence_ref
    AND ev.source_artifact_ref=g.source_evidence_ref AND ev.pipeline_run_id=g.pipeline_run_id
    AND ev.discovery_candidate_id=g.discovery_candidate_id
    AND json_extract(ev.evidence_document,'$.articleId')=g.article_id
    AND json_extract(ev.evidence_document,'$.approvalKey')=g.approval_key
    AND json_extract(ev.evidence_document,'$.approvalSnapshotHash')=g.approval_snapshot_hash
    AND json_extract(ev.evidence_document,'$.sourceContentHash')=g.source_content_hash
    AND json_extract(ev.evidence_document,'$.policyVersion')=g.policy_version
    AND json_extract(ev.evidence_document,'$.sourceArtifactHash')=ev.source_artifact_hash))`;

export const incrementalLimits = { missing: 6, pending: 8 } as const;
export interface EmbeddingTarget {
  articleId: string;
  versionId: string;
  contentHash: string;
  publicationId: string;
  revision: string;
  owner: string;
}
export interface IncrementalEmbeddingRequest {
  selection: keyof typeof incrementalLimits;
  targets: EmbeddingTarget[];
}

// LIMIT each index range *before* testing absence. A LIMIT after the anti-join
// alone would walk the entire healthy corpus. Cache delivery and retries own
// the outbox. Even a delivered event is useful and is never claimed here.
export async function readEmbeddingAdmission(core: D1RuntimeDatabase, now: number, catchUp: boolean) {
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const rows = await e2eRows(core, `WITH recent AS MATERIALIZED (
      SELECT article_id,version_id,publication_id,publication_revision,publication_state
      FROM article_cache_outbox_p3 INDEXED BY article_cache_outbox_p3_claim_idx
      WHERE available_at>=? ORDER BY available_at DESC,created_at DESC,id DESC LIMIT 64
    ), due AS MATERIALIZED (
      SELECT article_id,version_id FROM published_embedding_repairs_v1 INDEXED BY published_embedding_repairs_v1_due_idx
      WHERE next_attempt_at IS NOT NULL AND next_attempt_at<=?
      ORDER BY next_attempt_at DESC,article_id DESC LIMIT 64
    ), candidates AS MATERIALIZED (
      SELECT x.article_id,x.version_id FROM recent x CROSS JOIN article_publications_p3 p ON p.article_id=x.article_id
      WHERE x.publication_state='published' AND x.publication_id=p.id AND x.publication_revision=p.revision
      UNION SELECT article_id,version_id FROM due
    )
    SELECT a.id AS articleId,v.id AS versionId,v.content_hash AS contentHash,p.id AS publicationId,
      p.revision AS revision,${ownerSnapshot} AS owner,
      CASE WHEN r.version_id=v.id AND r.last_error='embedding.vector_pending' THEN 'pending' ELSE 'missing' END AS selection
    FROM candidates x CROSS JOIN article_publications_p3 p ON p.article_id=x.article_id AND p.version_id=x.version_id
    CROSS JOIN article_content_versions_p3 v ON v.id=x.version_id AND v.article_id=x.article_id
    LEFT JOIN article_embedding_artifacts e ON e.article_version_id=v.id
    LEFT JOIN published_embedding_repairs_v1 r ON r.article_id=x.article_id
    CROSS JOIN articles a ON a.id=x.article_id
    ${ownerJoins}
    WHERE (r.lease_token IS NULL OR r.lease_until<=?) AND (
      (r.version_id=v.id AND r.last_error='embedding.vector_pending'
        AND (r.next_attempt_at>? OR r.updated_at<r.next_attempt_at OR r.updated_at<=?))
      OR (${missingPublishedEmbedding} AND (r.version_id IS NOT v.id OR
        (r.last_error IS NOT 'embedding.vector_pending' AND r.attempt_count<5 AND (r.next_attempt_at IS NULL OR r.next_attempt_at<=?)))))
      AND length(v.content_hash)=64 AND v.content_hash NOT GLOB '*[^0-9a-f]*'
      AND ${eligiblePublishedEmbedding} AND ${authorizedPublication}
    ORDER BY coalesce(r.updated_at,''),p.updated_at,a.id`,
    at(catchUp ? -72 * 60 : -30), at(15), at(0), at(0), at(-15), at(0));
  const result: Record<IncrementalEmbeddingRequest["selection"], EmbeddingTarget[]> = { pending: [], missing: [] };
  for (const { selection, ...target } of rows) {
    if (selection !== "pending" && selection !== "missing") throw Error("embedding.invalid_admission");
    if (result[selection].length < incrementalLimits[selection]) result[selection].push(target as unknown as EmbeddingTarget);
  }
  return result;
}
