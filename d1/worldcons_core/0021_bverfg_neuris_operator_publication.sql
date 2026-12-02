-- Explicit operator-directed public release of an exact editorial snapshot.
-- Preserve the immutable private AI result and the signed-human release path.
-- The earlier verification-marker trigger names are retained on upgrade.
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_operator_release_guard_v1"}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_operator_release_guard_v1 BEFORE INSERT ON bverfg_neuris_releases_v1
WHEN json_extract(NEW.approval,'$.review.authorizationKind')='iam_workflow'
AND NOT EXISTS (
  SELECT 1 FROM e2e_approval_evidence_v1 e JOIN bverfg_neuris_ai_results_v1 s ON s.article_id=e.article_id
  WHERE e.approval_key=NEW.approval_key AND e.article_id=NEW.article_id
    AND e.policy_version='worldcons.neuris-operator-publication.v1'
    AND json_extract(e.evidence_document,'$.schema')='worldcons.neuris-operator-approval.v1'
    AND json_extract(e.evidence_document,'$.authorizationKind')='iam_workflow'
    AND json_extract(e.evidence_document,'$.humanApproval')=0
    AND json_extract(NEW.approval,'$.review.humanApproval')=0
    AND json_extract(NEW.approval,'$.review.publicationAuthorized')=1
    AND json_extract(e.evidence_document,'$.operatorWorkflowInstanceId')=json_extract(NEW.approval,'$.review.workflowInstanceId')
    AND json_extract(e.evidence_document,'$.privateSummaryHash')=s.summary_hash
    AND json_extract(e.evidence_document,'$.publicSummaryHash')=json_extract(NEW.approval,'$.review.publicSummaryHash')
    AND json_valid(json_extract(NEW.approval,'$.review.publicSummaryJson'))
    AND json_extract(e.evidence_document,'$.checks.operatorAuthorized')=1
    AND json_extract(e.evidence_document,'$.checks.sourceIntegrity')=1
    AND json_extract(e.evidence_document,'$.checks.officialHost')=1
    AND json_extract(e.evidence_document,'$.checks.summarySchema')=1
    AND json_extract(e.evidence_document,'$.checks.automatedLegalAuditPassed')=1
    AND json_extract(e.evidence_document,'$.checks.directIdentifierScreenPassed')=1
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_operator_release_denied'); END;

DROP TRIGGER IF EXISTS bverfg_neuris_release_guard_v2;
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
    AND ((e.policy_version='worldcons.human-reviewed-publication.v1'
      AND COALESCE(json_extract(NEW.approval,'$.review.authorizationKind'),'signed_human')<>'iam_workflow')
      OR (e.policy_version='worldcons.neuris-operator-publication.v1'
        AND json_extract(NEW.approval,'$.review.authorizationKind')='iam_workflow'))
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

DROP TRIGGER IF EXISTS bverfg_neuris_sealed_publication_v2;
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_sealed_publication_v2 BEFORE INSERT ON article_publications_p3
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=NEW.article_id)
AND NOT EXISTS (
  SELECT 1 FROM bverfg_neuris_active_release_v1 r
  JOIN article_content_versions_p3 v ON v.article_id=r.article_id AND v.id=r.version_id
  JOIN e2e_approval_evidence_v1 e ON e.approval_key=r.approval_key
  WHERE r.article_id=NEW.article_id AND NEW.state='published' AND NEW.version_id=r.version_id
    AND NEW.revision='1'
    AND ((e.policy_version='worldcons.human-reviewed-publication.v1' AND NEW.decided_by_type='human')
      OR (e.policy_version='worldcons.neuris-operator-publication.v1' AND NEW.decided_by_type='system'))
    AND NEW.decided_by_id=json_extract(e.evidence_document,'$.actorId') AND NEW.published_at=r.released_at
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

DROP TRIGGER IF EXISTS bverfg_neuris_version_insert_v1;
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
    AND NEW.source_metadata=r.version_metadata
    AND ((e.policy_version='worldcons.human-reviewed-publication.v1' AND NEW.summary_json=s.summary_json)
      OR (e.policy_version='worldcons.neuris-operator-publication.v1'
        AND NEW.summary_json=json_extract(r.approval,'$.review.publicSummaryJson')))
    AND NEW.korean_title=json_extract(NEW.summary_json,'$.koreanTitle')
    AND NEW.cleaned_text=json_extract(e.evidence_document,'$.sourceArtifact.cleanedText')
    AND NOT EXISTS (SELECT 1 FROM article_publications_p3 WHERE article_id=NEW.article_id)
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;
