-- A verified terminal operator attempt may receive one explicit recovery
-- attempt. Preserve the original claim; never permit silent redelivery.
-- @d1-verify {"type":"table","name":"bverfg_neuris_ai_retries_v1"}
CREATE TABLE IF NOT EXISTS bverfg_neuris_ai_retries_v1 (
  article_id TEXT PRIMARY KEY NOT NULL REFERENCES bverfg_neuris_ai_claims_v1(article_id),
  prior_approval_hash TEXT NOT NULL REFERENCES bverfg_neuris_ai_claims_v1(approval_hash),
  prior_workflow_instance_id TEXT NOT NULL,
  gateway_log_id TEXT NOT NULL UNIQUE,
  retry_workflow_instance_id TEXT NOT NULL UNIQUE,
  retry_approval TEXT NOT NULL CHECK(json_valid(retry_approval)),
  claimed_at TEXT NOT NULL
);
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_ai_retry_guard_v1"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_retry_guard_v1 BEFORE INSERT ON bverfg_neuris_ai_retries_v1
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_ai_retries_v1 WHERE article_id=NEW.article_id OR gateway_log_id=NEW.gateway_log_id OR retry_workflow_instance_id=NEW.retry_workflow_instance_id)
OR EXISTS (SELECT 1 FROM bverfg_neuris_ai_results_v1 WHERE article_id=NEW.article_id)
OR NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_ai_claims_v1 c JOIN articles a ON a.id=c.article_id
  WHERE c.article_id=NEW.article_id AND c.approval_hash=NEW.prior_approval_hash
    AND json_extract(c.approval,'$.review.authorizationKind')='iam_workflow'
    AND json_extract(c.approval,'$.review.workflowInstanceId')=NEW.prior_workflow_instance_id
    AND NEW.retry_workflow_instance_id<>NEW.prior_workflow_instance_id
    AND json_extract(NEW.retry_approval,'$.review.workflowInstanceId')=NEW.retry_workflow_instance_id
    AND json_extract(NEW.retry_approval,'$.review.authorizationKind')='iam_workflow'
    AND json_extract(NEW.retry_approval,'$.review.scope')='ai'
    AND json_extract(NEW.retry_approval,'$.review.articleId')=c.article_id
    AND json_extract(NEW.retry_approval,'$.review.normalizeJobId')=c.normalize_job_id
    AND json_extract(NEW.retry_approval,'$.review.evidenceHash')=c.evidence_hash
    AND json_extract(NEW.retry_approval,'$.review.bodySha256')=c.body_sha256
    AND json_extract(NEW.retry_approval,'$.review.normalizedRef')=c.normalized_ref
    AND json_extract(NEW.retry_approval,'$.review.humanApproval')=0
    AND json_extract(NEW.retry_approval,'$.review.publicationAuthorized')=0
    AND a.status='metadata_only' AND a.review_state='closed_private'
    AND a.collection_publishable=0 AND a.cleaned_text IS NULL AND a.summary_json IS NULL
    AND julianday(NEW.claimed_at)>=julianday(c.claimed_at)
    AND julianday(NEW.claimed_at)<julianday(json_extract(c.approval,'$.review.expiresAt'))
    AND julianday(NEW.claimed_at)<julianday(json_extract(NEW.retry_approval,'$.review.expiresAt'))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_retry_denied'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_retry_update_v1 BEFORE UPDATE ON bverfg_neuris_ai_retries_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_retry_delete_v1 BEFORE DELETE ON bverfg_neuris_ai_retries_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
