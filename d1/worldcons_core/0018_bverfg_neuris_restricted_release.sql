-- A permit is consumed before the Gateway call. An ambiguous outcome remains
-- consumed so a Worker crash or lost response cannot send the body twice.
-- @d1-verify {"type":"table","name":"bverfg_neuris_ai_claims_v1"}
CREATE TABLE IF NOT EXISTS bverfg_neuris_ai_claims_v1 (
  article_id TEXT PRIMARY KEY NOT NULL REFERENCES bverfg_neuris_promotions_v1(article_id),
  normalize_job_id TEXT NOT NULL,
  evidence_hash TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  normalized_ref TEXT NOT NULL,
  approval_hash TEXT NOT NULL UNIQUE,
  approval TEXT NOT NULL CHECK(json_valid(approval)),
  observation TEXT NOT NULL CHECK(json_valid(observation)),
  claimed_at TEXT NOT NULL
);
-- @d1-verify {"type":"table","name":"bverfg_neuris_ai_results_v1"}
CREATE TABLE IF NOT EXISTS bverfg_neuris_ai_results_v1 (
  article_id TEXT PRIMARY KEY NOT NULL REFERENCES bverfg_neuris_ai_claims_v1(article_id),
  approval_hash TEXT NOT NULL REFERENCES bverfg_neuris_ai_claims_v1(approval_hash),
  summary_hash TEXT NOT NULL,
  summary_json TEXT NOT NULL CHECK(json_valid(summary_json)),
  completed_at TEXT NOT NULL
);
-- @d1-verify {"type":"table","name":"bverfg_neuris_releases_v1"}
CREATE TABLE IF NOT EXISTS bverfg_neuris_releases_v1 (
  article_id TEXT PRIMARY KEY NOT NULL REFERENCES bverfg_neuris_ai_results_v1(article_id),
  version_id TEXT NOT NULL UNIQUE,
  version_hash TEXT NOT NULL,
  approval_key TEXT NOT NULL REFERENCES e2e_approval_evidence_v1(approval_key),
  approval_hash TEXT NOT NULL UNIQUE,
  approval TEXT NOT NULL CHECK(json_valid(approval)),
  observation TEXT NOT NULL CHECK(json_valid(observation)),
  article_metadata TEXT NOT NULL CHECK(json_valid(article_metadata)),
  version_metadata TEXT NOT NULL CHECK(json_valid(version_metadata)),
  released_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS bverfg_neuris_claim_guard_v1 BEFORE INSERT ON bverfg_neuris_ai_claims_v1
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_ai_claims_v1 WHERE article_id=NEW.article_id OR approval_hash=NEW.approval_hash)
OR NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_promotions_v1 p JOIN articles a ON a.id=p.article_id
  WHERE p.article_id=NEW.article_id AND p.normalize_job_id=NEW.normalize_job_id
    AND p.evidence_hash=NEW.evidence_hash AND a.content_hash=NEW.body_sha256
    AND json_extract(a.source_metadata,'$.neurisPromotion.normalizedRef')=NEW.normalized_ref
    AND a.status='metadata_only' AND a.review_state='closed_private'
    AND a.collection_publishable=0 AND a.cleaned_text IS NULL AND a.summary_json IS NULL
    AND json_extract(NEW.approval,'$.review.scope')='ai'
    AND json_extract(NEW.approval,'$.review.articleId')=NEW.article_id
    AND json_extract(NEW.approval,'$.review.normalizeJobId')=NEW.normalize_job_id
    AND json_extract(NEW.approval,'$.review.evidenceHash')=NEW.evidence_hash
    AND json_extract(NEW.approval,'$.review.bodySha256')=NEW.body_sha256
    AND json_extract(NEW.approval,'$.review.normalizedRef')=NEW.normalized_ref
    AND julianday(NEW.claimed_at)<julianday(json_extract(NEW.approval,'$.review.expiresAt'))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_result_guard_v1 BEFORE INSERT ON bverfg_neuris_ai_results_v1
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_ai_results_v1 WHERE article_id=NEW.article_id)
OR NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_ai_claims_v1 c WHERE c.article_id=NEW.article_id AND c.approval_hash=NEW.approval_hash
    AND julianday(NEW.completed_at)>=julianday(c.claimed_at)
    AND julianday(NEW.completed_at)<julianday(json_extract(c.approval,'$.review.expiresAt'))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

CREATE VIEW IF NOT EXISTS bverfg_neuris_active_release_v1 AS
SELECT r.* FROM bverfg_neuris_releases_v1 r
JOIN e2e_core_write_authorizations_v1 a ON a.article_id=r.article_id
JOIN e2e_commit_guards_v1 g ON g.token=a.token AND g.assertion=1;

CREATE TRIGGER IF NOT EXISTS bverfg_neuris_release_guard_v1 BEFORE INSERT ON bverfg_neuris_releases_v1
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_releases_v1 WHERE article_id=NEW.article_id OR approval_hash=NEW.approval_hash OR version_id=NEW.version_id)
OR NOT EXISTS (
  SELECT 1 FROM e2e_core_write_authorizations_v1 x JOIN e2e_commit_guards_v1 g ON g.token=x.token AND g.assertion=1
  JOIN articles a ON a.id=x.article_id
  JOIN bverfg_neuris_ai_results_v1 s ON s.article_id=a.id
  JOIN bverfg_neuris_ai_claims_v1 c ON c.article_id=a.id
  JOIN e2e_approval_evidence_v1 e ON e.article_id=a.id AND e.approval_key=NEW.approval_key
  WHERE a.id=NEW.article_id AND a.status='metadata_only' AND a.review_state='closed_private'
    AND a.collection_publishable=0 AND a.cleaned_text IS NULL AND a.summary_json IS NULL
    AND e.policy_version='worldcons.human-reviewed-publication.v1'
    AND json_extract(NEW.approval,'$.review.scope')='publish'
    AND json_extract(NEW.approval,'$.review.articleId')=NEW.article_id
    AND json_extract(e.evidence_document,'$.neurisReviewHash')=NEW.approval_hash
    AND json_extract(e.evidence_document,'$.actorId')=json_extract(NEW.approval,'$.review.reviewerId')
    AND e.approval_snapshot_hash=json_extract(NEW.approval,'$.review.approvalSnapshotHash')
    AND json_extract(NEW.approval,'$.review.summaryHash')=s.summary_hash
    AND json_extract(NEW.approval,'$.review.evidenceHash')=c.evidence_hash
    AND json_extract(NEW.approval,'$.review.bodySha256')=c.body_sha256
    AND json_extract(NEW.approval,'$.review.normalizedRef')=c.normalized_ref
    AND json_extract(NEW.approval,'$.review.normalizeJobId')=c.normalize_job_id
    AND json_extract(NEW.approval,'$.review.reviewerId')<>json_extract(c.approval,'$.review.reviewerId')
    AND julianday(NEW.released_at)<julianday(json_extract(NEW.approval,'$.review.expiresAt'))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

-- Preserve all 0017 identity, audit and Catalog guards. Replace only the two
-- seals needed by the one-time, authorized P3 transaction.
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_sealed_article_v2"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_sealed_article_v2 BEFORE UPDATE ON articles
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=OLD.id)
AND NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_active_release_v1 r
  WHERE r.article_id=OLD.id AND NEW.status='summarized' AND NEW.review_state='approved'
    AND NEW.lifecycle_collection_state='source_text_ready' AND NEW.lifecycle_processing_state='complete'
    AND NEW.lifecycle_review_state='approved' AND NEW.translation_status='translated'
    AND NEW.collection_publishable=1 AND NEW.source_metadata=r.article_metadata
    AND NEW.updated_at=r.released_at
    AND NEW.summarized_at=(SELECT completed_at FROM bverfg_neuris_ai_results_v1 WHERE article_id=OLD.id)
    AND NOT EXISTS (SELECT 1 FROM article_publications_p3 WHERE article_id=OLD.id)
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

-- @d1-verify {"type":"trigger","name":"bverfg_neuris_sealed_publication_v2"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_sealed_publication_v2 BEFORE INSERT ON article_publications_p3
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=NEW.article_id)
AND NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_active_release_v1 r
  JOIN article_content_versions_p3 v ON v.article_id=r.article_id AND v.id=r.version_id
  JOIN e2e_approval_evidence_v1 e ON e.approval_key=r.approval_key
  WHERE r.article_id=NEW.article_id AND NEW.state='published' AND NEW.version_id=r.version_id
    AND NEW.revision='1' AND NEW.decided_by_type='human'
    AND NEW.decided_by_id=json_extract(e.evidence_document,'$.actorId') AND NEW.published_at=r.released_at
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

CREATE TRIGGER IF NOT EXISTS bverfg_neuris_version_insert_v1 BEFORE INSERT ON article_content_versions_p3
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=NEW.article_id)
AND NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_active_release_v1 r
  JOIN articles a ON a.id=r.article_id
  JOIN bverfg_neuris_ai_results_v1 s ON s.article_id=r.article_id
  JOIN e2e_approval_evidence_v1 e ON e.approval_key=r.approval_key
  WHERE r.article_id=NEW.article_id AND NEW.id=r.version_id AND NEW.content_hash=r.version_hash
    AND NEW.revision='1' AND NEW.parent_version_id IS NULL
    AND NEW.source_key=a.source_key AND NEW.slug=a.slug AND NEW.jurisdiction=a.jurisdiction
    AND NEW.institution_name=a.institution_name AND NEW.content_type=a.content_type
    AND NEW.original_url=a.original_url AND NEW.canonical_url=a.canonical_url
    AND NEW.original_language=a.original_language AND NEW.original_title IS a.original_title
    AND NEW.original_published_at IS a.original_published_at AND NEW.case_key IS a.case_key
    AND NEW.source_metadata=r.version_metadata AND NEW.summary_json=s.summary_json
    AND NEW.korean_title=json_extract(s.summary_json,'$.koreanTitle')
    AND NEW.cleaned_text=json_extract(e.evidence_document,'$.sourceArtifact.cleanedText')
    AND NOT EXISTS (SELECT 1 FROM article_publications_p3 WHERE article_id=NEW.article_id)
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

CREATE TRIGGER IF NOT EXISTS bverfg_neuris_version_update_v1 BEFORE UPDATE ON article_content_versions_p3
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id IN (OLD.article_id,NEW.article_id))
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;

CREATE TRIGGER IF NOT EXISTS bverfg_neuris_version_delete_v1 BEFORE DELETE ON article_content_versions_p3
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=OLD.article_id)
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;

CREATE TRIGGER IF NOT EXISTS bverfg_neuris_publication_update_v2 BEFORE UPDATE ON article_publications_p3
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=OLD.article_id)
AND (NEW.article_id IS NOT OLD.article_id OR NEW.version_id IS NOT OLD.version_id
  OR (NEW.state='published' AND OLD.state<>'published'))
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

CREATE TRIGGER IF NOT EXISTS bverfg_neuris_article_columns_v1 BEFORE UPDATE OF
  id, source_id, source_key, jurisdiction, institution_name, content_type, original_url, canonical_url, original_language,
  original_title, korean_title, original_published_at, discovered_at, fetched_at, slug, translation_started_at, translated_at,
  translation_provider, translation_model, translation_attempt_count, translation_error_code, translation_error_summary,
  translation_next_attempt_at, raw_text, cleaned_text, summary_json, content_hash, error_metadata, created_at, error_class,
  error_context, lifecycle_attention_state, lifecycle_attention_code, lifecycle_attention_retryable, lifecycle_attention_severity,
  lifecycle_attention_source, lifecycle_attention_raised_at, lifecycle_attention_cleared_at, lifecycle_revision, lifecycle_changed_at,
  lifecycle_collection_changed_at, lifecycle_processing_changed_at, lifecycle_review_changed_at, lifecycle_attention_changed_at,
  case_key, embedding_provider, embedding_model, embedding_dimensions, embedding_input_hash, embedding_generated_at,
  catalog_ai_stale_v4, raw_text_storage_ref, raw_text_blob_hash, raw_text_blob_size, raw_text_externalized_at,
  raw_text_blob_contract_version
ON articles WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=OLD.id)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_claims_update_v1 BEFORE UPDATE ON bverfg_neuris_ai_claims_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_claims_delete_v1 BEFORE DELETE ON bverfg_neuris_ai_claims_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_results_update_v1 BEFORE UPDATE ON bverfg_neuris_ai_results_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_results_delete_v1 BEFORE DELETE ON bverfg_neuris_ai_results_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_releases_update_v1 BEFORE UPDATE ON bverfg_neuris_releases_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_releases_delete_v1 BEFORE DELETE ON bverfg_neuris_releases_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;

-- Install all replacement seals before removing the old ones. The final
-- verification marker follows these drops so an interrupted apply can replay.
DROP TRIGGER IF EXISTS bverfg_neuris_sealed_article_v1;
DROP TRIGGER IF EXISTS bverfg_neuris_sealed_publication_v1;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_promotion_no_replace_v1"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_promotion_no_replace_v1 BEFORE INSERT ON bverfg_neuris_promotions_v1
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=NEW.article_id OR normalize_job_id=NEW.normalize_job_id
  OR canonical_url=NEW.canonical_url OR ecli=NEW.ecli)
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
