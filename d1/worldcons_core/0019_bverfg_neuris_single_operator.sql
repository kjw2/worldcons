-- Operator policy revision: allow the same authenticated reviewer to authorize
-- two distinct, exact-evidence-bound actions. Preserve all other release seals.
-- Install replacement before removing the earlier trigger.
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_release_guard_v2 BEFORE INSERT ON bverfg_neuris_releases_v1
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
    AND julianday(NEW.released_at)<julianday(json_extract(NEW.approval,'$.review.expiresAt'))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;
DROP TRIGGER IF EXISTS bverfg_neuris_release_guard_v1;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_release_guard_v2"}
