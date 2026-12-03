-- Durable single-send journal for new scheduled NeuRIS AI claims.
-- Existing signed/IAM claims, retry permits and immutable results are unchanged.
-- @d1-verify {"type":"table","name":"bverfg_neuris_ai_attempts_v1"}
CREATE TABLE IF NOT EXISTS bverfg_neuris_ai_attempts_v1 (
  article_id TEXT PRIMARY KEY NOT NULL REFERENCES bverfg_neuris_ai_claims_v1(article_id),
  approval_hash TEXT NOT NULL UNIQUE REFERENCES bverfg_neuris_ai_claims_v1(approval_hash),
  request_hash TEXT NOT NULL,
  evidence_hash TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  normalized_ref TEXT NOT NULL,
  stage_job_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','request_started','response_archived','result_committed','response_rejected','outcome_unknown')),
  -- Private per-attempt response-authentication nonce; never copy it to R2 or inspection output.
  request_token TEXT UNIQUE,
  request_started_at TEXT,
  request_fence TEXT,
  request_lease_expires_at TEXT,
  response_ref TEXT,
  receipt_hash TEXT,
  response_received_at TEXT,
  response_request_id TEXT,
  summary_hash TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((state='prepared' AND request_token IS NULL AND request_started_at IS NULL
    AND request_fence IS NULL AND request_lease_expires_at IS NULL AND response_ref IS NULL)
    OR (state<>'prepared' AND request_token IS NOT NULL AND request_started_at IS NOT NULL
      AND request_fence IS NOT NULL AND request_lease_expires_at IS NOT NULL
      AND length(request_token)>0 AND length(request_started_at)>0
      AND length(request_fence)>0 AND length(request_lease_expires_at)>0
      AND request_started_at<request_lease_expires_at)),
  CHECK ((response_ref IS NULL AND receipt_hash IS NULL AND response_received_at IS NULL
      AND response_request_id IS NULL AND summary_hash IS NULL)
    OR (response_ref IS NOT NULL AND receipt_hash IS NOT NULL AND response_received_at IS NOT NULL)),
  CHECK (state NOT IN ('response_archived','result_committed') OR response_ref IS NOT NULL),
  CHECK (state<>'result_committed' OR summary_hash IS NOT NULL)
);
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_ai_attempt_insert_guard_v1"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_attempt_insert_guard_v1 BEFORE INSERT ON bverfg_neuris_ai_attempts_v1
WHEN NEW.state<>'prepared' OR NEW.request_token IS NOT NULL OR NEW.request_started_at IS NOT NULL
OR NEW.request_fence IS NOT NULL OR NEW.request_lease_expires_at IS NOT NULL
OR NEW.response_ref IS NOT NULL OR NEW.receipt_hash IS NOT NULL OR NEW.summary_hash IS NOT NULL
OR NEW.response_received_at IS NOT NULL OR NEW.response_request_id IS NOT NULL OR NEW.error_code IS NOT NULL
OR NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_ai_claims_v1 c JOIN articles a ON a.id=c.article_id
  WHERE c.article_id=NEW.article_id AND c.approval_hash=NEW.approval_hash
    AND c.evidence_hash=NEW.evidence_hash AND c.body_sha256=NEW.body_sha256 AND c.normalized_ref=NEW.normalized_ref
    AND json_extract(c.approval,'$.review.authorizationKind')='scheduled_pipeline'
    AND json_extract(c.approval,'$.review.recoveryPolicy')='bverfg-neuris-ai-recovery-v1'
    AND json_extract(c.approval,'$.review.requestHash')=NEW.request_hash
    AND json_extract(c.approval,'$.review.stageJobId')=NEW.stage_job_id
    AND a.content_hash=c.body_sha256 AND a.status='metadata_only' AND a.review_state='closed_private'
    AND a.collection_publishable=0 AND a.cleaned_text IS NULL AND a.summary_json IS NULL
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_ai_recovery_denied'); END;
-- Never erase the evidence that a provider request may already have been sent.
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_ai_attempt_delete_guard_v1"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_attempt_delete_guard_v1 BEFORE DELETE ON bverfg_neuris_ai_attempts_v1
BEGIN SELECT raise(ABORT,'bverfg_neuris_immutable_audit'); END;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_ai_attempt_update_guard_v1"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_attempt_update_guard_v1 BEFORE UPDATE ON bverfg_neuris_ai_attempts_v1
WHEN NEW.article_id IS NOT OLD.article_id OR NEW.approval_hash IS NOT OLD.approval_hash
OR NEW.request_hash IS NOT OLD.request_hash OR NEW.evidence_hash IS NOT OLD.evidence_hash
OR NEW.body_sha256 IS NOT OLD.body_sha256 OR NEW.normalized_ref IS NOT OLD.normalized_ref
OR NEW.stage_job_id IS NOT OLD.stage_job_id OR NEW.created_at IS NOT OLD.created_at
OR (OLD.request_token IS NOT NULL AND (NEW.request_token IS NOT OLD.request_token
  OR NEW.request_started_at IS NOT OLD.request_started_at OR NEW.request_fence IS NOT OLD.request_fence
  OR NEW.request_lease_expires_at IS NOT OLD.request_lease_expires_at))
OR (OLD.request_token IS NULL AND NEW.request_token IS NOT NULL AND NOT
  (OLD.state='prepared' AND NEW.state='request_started' AND NEW.request_started_at IS NOT NULL
    AND NEW.request_fence IS NOT NULL AND NEW.request_lease_expires_at IS NOT NULL))
OR (OLD.response_ref IS NOT NULL AND (NEW.response_ref IS NOT OLD.response_ref OR NEW.receipt_hash IS NOT OLD.receipt_hash
  OR NEW.response_received_at IS NOT OLD.response_received_at OR NEW.response_request_id IS NOT OLD.response_request_id))
OR (OLD.summary_hash IS NOT NULL AND NEW.summary_hash IS NOT OLD.summary_hash)
OR (NEW.state='result_committed' AND NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_results_v1 s
  WHERE s.article_id=NEW.article_id AND s.approval_hash=NEW.approval_hash
    AND s.summary_hash=NEW.summary_hash AND s.completed_at=NEW.response_received_at))
OR NOT (
  NEW.state=OLD.state
  OR (OLD.state='prepared' AND NEW.state='request_started')
  OR (OLD.state='request_started' AND NEW.state IN ('response_archived','response_rejected','outcome_unknown'))
  OR (OLD.state IN ('response_rejected','outcome_unknown') AND NEW.state='response_archived')
  OR (OLD.state='response_archived' AND NEW.state IN ('result_committed','response_rejected'))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_ai_recovery_denied'); END;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_ai_recovered_result_guard_v1"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_ai_recovered_result_guard_v1 BEFORE INSERT ON bverfg_neuris_ai_results_v1
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_ai_claims_v1 c WHERE c.article_id=NEW.article_id
  AND json_extract(c.approval,'$.review.recoveryPolicy')='bverfg-neuris-ai-recovery-v1')
AND NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_ai_attempts_v1 t JOIN bverfg_neuris_ai_claims_v1 c ON c.article_id=t.article_id
  JOIN articles a ON a.id=c.article_id
  WHERE t.article_id=NEW.article_id AND t.approval_hash=NEW.approval_hash AND c.approval_hash=t.approval_hash
    AND t.state='response_archived' AND t.response_ref IS NOT NULL AND t.receipt_hash IS NOT NULL
    AND t.request_token IS NOT NULL AND t.summary_hash=NEW.summary_hash AND t.response_received_at=NEW.completed_at
    AND t.evidence_hash=c.evidence_hash AND t.body_sha256=c.body_sha256 AND t.normalized_ref=c.normalized_ref
    AND a.content_hash=c.body_sha256 AND a.status='metadata_only' AND a.review_state='closed_private'
    AND a.collection_publishable=0 AND a.cleaned_text IS NULL AND a.summary_json IS NULL
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_ai_recovery_denied'); END;
