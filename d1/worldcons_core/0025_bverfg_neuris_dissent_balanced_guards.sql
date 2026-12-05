-- D1 expression tree depth is capped at 100. Preserve every 0024 predicate;
-- parenthesize the supplemental EXISTS conjunctions as balanced binary trees.
-- The first release branch and all immutable-update/delete guards are unchanged.
-- Narrow immutable supplement for the verified 2 BvE 15/25 archival incident.
-- Existing first-release conditions remain unchanged. No UPDATE to articles,
-- original versions, promotion, AI result or release ledger is permitted.
-- Require exact old generation + active E2E commit authorization and a
-- source-bound supplement evidence receipt for BOTH new-version and publish.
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
AND NOT EXISTS (
  SELECT 1 FROM e2e_core_write_authorizations_v1 x
  JOIN e2e_commit_guards_v1 z ON z.token=x.token AND z.assertion=1
  JOIN e2e_approval_evidence_v1 e ON e.article_id=x.article_id AND e.policy_version='worldcons.neuris-dissent-supplement.v1'
  JOIN articles a ON a.id=x.article_id
  JOIN bverfg_neuris_releases_v1 r ON r.article_id=a.id AND r.version_id='4ebf133a-4bba-5a3e-ab91-c8f97dcf75df'
  JOIN article_content_versions_p3 prev ON prev.id=r.version_id AND prev.article_id=a.id
  JOIN e2e_generation_heads_v1 gh ON gh.article_id=a.id AND gh.generation_id='8c85e5958b52c708c5d3d01aa3c58e6d1b39c3a6644ef555790a45f2a4a5ae46'
  JOIN e2e_generation_progress_v1 gp ON gp.generation_id=gh.generation_id AND gp.state='completed_verified'
  JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published' AND p.version_id=prev.id AND p.revision='1'
  WHERE ((((((a.id='efc69a14-641f-4475-8a64-89eb16ea16d4' AND a.source_key='de-bverfg' AND a.status='summarized')
      AND (a.review_state='approved' AND a.lifecycle_review_state='approved' AND a.lifecycle_attention_state='clear'))
      AND ((a.content_hash='797822c89770fd1f9eb910627a8473c2d17cab87185b08d27d67764b571a6646' AND a.cleaned_text IS NULL AND a.summary_json IS NULL)
      AND ((prev.id='4ebf133a-4bba-5a3e-ab91-c8f97dcf75df' AND prev.content_hash='ca249adab3701a4199ec3e8c6c3c18234560313f86403218d415ef37f83b31bf' AND prev.revision='1')
      AND (json_extract(e.evidence_document,'$.schema')='worldcons.neuris-dissent-supplement-approval.v1'))))
      AND (((json_extract(e.evidence_document,'$.articleId')=a.id)
      AND ((json_extract(e.evidence_document,'$.approvalKey')=e.approval_key)
      AND (json_extract(e.evidence_document,'$.approvalSnapshotHash')=e.approval_snapshot_hash)))
      AND ((json_extract(e.evidence_document,'$.sourceContentHash')=e.source_content_hash)
      AND ((json_extract(e.evidence_document,'$.sourceArtifactHash')=e.source_artifact_hash)
      AND (json_extract(e.evidence_document,'$.actorId')='worldcons-neuris-official-dissent-repair')))))
      AND ((((json_extract(e.evidence_document,'$.humanApproval')=0)
      AND (json_extract(e.evidence_document,'$.legalAccuracyVerified')=0))
      AND ((json_extract(e.evidence_document,'$.sourceArtifact.proof.previousVersionId')=prev.id)
      AND ((json_extract(e.evidence_document,'$.sourceArtifact.proof.previousVersionHash')=prev.content_hash)
      AND (json_extract(e.evidence_document,'$.sourceArtifact.proof.previousGenerationId')=gh.generation_id))))
      AND (((json_extract(e.evidence_document,'$.sourceArtifact.proof.apiBodyHash')=a.content_hash)
      AND ((json_extract(e.evidence_document,'$.sourceArtifact.proof.officialBodyHash')='a8264a2febcf47a20d6a61a6b858ec845978252ade419e2c3e4d0344801e1fc5')
      AND (json_extract(e.evidence_document,'$.sourceArtifact.proof.dissentHash')='85bcd0fe92183117617371570b2d069c6eb762219c560b3f01e598fcbd98c6ce')))
      AND ((json_extract(e.evidence_document,'$.sourceArtifact.proof.dissentParagraphs')=17)
      AND ((json_extract(e.evidence_document,'$.sourceArtifact.proof.dissentChars')=13162)
      AND (length(json_extract(e.evidence_document,'$.sourceArtifact.appendix'))=13162))))))
      AND (((((json_extract(e.evidence_document,'$.checks.officialIdentity')=1)
      AND (json_extract(e.evidence_document,'$.checks.officialOrder')=1))
      AND ((json_extract(e.evidence_document,'$.checks.archivedApiIntegrity')=1)
      AND ((json_extract(e.evidence_document,'$.checks.fullDissent')=1)
      AND (json_extract(e.evidence_document,'$.checks.previousReleasePreserved')=1))))
      AND (((json_extract(e.evidence_document,'$.checks.summarySchema')=1)
      AND ((json_extract(e.evidence_document,'$.checks.automatedLegalAuditPassed')=1)
      AND (json_extract(e.evidence_document,'$.checks.directIdentifierScreenPassed')=1)))
      AND ((NEW.article_id=a.id AND NEW.id=json_extract(e.evidence_document,'$.versionId'))
      AND ((NEW.content_hash=json_extract(e.evidence_document,'$.versionHash'))
      AND (NEW.parent_version_id=prev.id AND NEW.revision='2')))))
      AND ((((NEW.source_key=prev.source_key AND NEW.slug=prev.slug AND NEW.jurisdiction=prev.jurisdiction)
      AND (NEW.institution_name=prev.institution_name AND NEW.content_type=prev.content_type))
      AND ((NEW.original_url=prev.original_url AND NEW.canonical_url=prev.canonical_url)
      AND ((NEW.original_language=prev.original_language AND NEW.original_title IS prev.original_title)
      AND (NEW.original_published_at IS prev.original_published_at AND NEW.case_key IS prev.case_key))))
      AND (((NEW.version_role IS NULL AND NEW.version_document_schema='p3.article.v1')
      AND ((NEW.provenance_actor_type='import' AND NEW.provenance_actor_id='worldcons-neuris-official-dissent-repair' AND NEW.prompt_ref='worldcons.neuris-dissent-supplement.v1')
      AND (NEW.source_metadata=json_extract(e.evidence_document,'$.sourceArtifact.versionMetadata'))))
      AND ((NEW.summary_json=json_extract(e.evidence_document,'$.sourceArtifact.summaryJson'))
      AND ((NEW.korean_title=json_extract(NEW.summary_json,'$.koreanTitle') AND NEW.korean_title=prev.korean_title)
      AND (NEW.cleaned_text=prev.cleaned_text||char(10)||char(10)||json_extract(e.evidence_document,'$.sourceArtifact.appendix'))))))))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;

DROP TRIGGER IF EXISTS bverfg_neuris_publication_update_v2;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_publication_update_v2"}
CREATE TRIGGER bverfg_neuris_publication_update_v2 BEFORE UPDATE ON article_publications_p3
WHEN EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1 WHERE article_id=OLD.article_id)
AND (NEW.article_id IS NOT OLD.article_id OR NEW.version_id IS NOT OLD.version_id
  OR (NEW.state='published' AND OLD.state<>'published'))
AND NOT EXISTS (
  SELECT 1 FROM e2e_core_write_authorizations_v1 x
  JOIN e2e_commit_guards_v1 z ON z.token=x.token AND z.assertion=1
  JOIN e2e_approval_evidence_v1 e ON e.article_id=x.article_id AND e.policy_version='worldcons.neuris-dissent-supplement.v1'
  JOIN articles a ON a.id=x.article_id
  JOIN bverfg_neuris_releases_v1 r ON r.article_id=a.id AND r.version_id='4ebf133a-4bba-5a3e-ab91-c8f97dcf75df'
  JOIN article_content_versions_p3 prev ON prev.id=r.version_id AND prev.article_id=a.id
  JOIN e2e_generation_heads_v1 gh ON gh.article_id=a.id AND gh.generation_id='8c85e5958b52c708c5d3d01aa3c58e6d1b39c3a6644ef555790a45f2a4a5ae46'
  JOIN e2e_generation_progress_v1 gp ON gp.generation_id=gh.generation_id AND gp.state='completed_verified'
  JOIN article_content_versions_p3 next ON next.article_id=a.id AND next.parent_version_id=prev.id
    AND next.id=json_extract(e.evidence_document,'$.versionId') AND next.content_hash=json_extract(e.evidence_document,'$.versionHash')
  WHERE ((((((a.id='efc69a14-641f-4475-8a64-89eb16ea16d4' AND a.source_key='de-bverfg' AND a.status='summarized')
      AND (a.review_state='approved' AND a.lifecycle_review_state='approved' AND a.lifecycle_attention_state='clear'))
      AND ((a.content_hash='797822c89770fd1f9eb910627a8473c2d17cab87185b08d27d67764b571a6646' AND a.cleaned_text IS NULL AND a.summary_json IS NULL)
      AND (prev.id='4ebf133a-4bba-5a3e-ab91-c8f97dcf75df' AND prev.content_hash='ca249adab3701a4199ec3e8c6c3c18234560313f86403218d415ef37f83b31bf' AND prev.revision='1')))
      AND (((json_extract(e.evidence_document,'$.schema')='worldcons.neuris-dissent-supplement-approval.v1')
      AND (json_extract(e.evidence_document,'$.articleId')=a.id))
      AND ((json_extract(e.evidence_document,'$.approvalKey')=e.approval_key)
      AND ((json_extract(e.evidence_document,'$.approvalSnapshotHash')=e.approval_snapshot_hash)
      AND (json_extract(e.evidence_document,'$.sourceContentHash')=e.source_content_hash)))))
      AND ((((json_extract(e.evidence_document,'$.sourceArtifactHash')=e.source_artifact_hash)
      AND (json_extract(e.evidence_document,'$.actorId')='worldcons-neuris-official-dissent-repair'))
      AND ((json_extract(e.evidence_document,'$.humanApproval')=0)
      AND ((json_extract(e.evidence_document,'$.legalAccuracyVerified')=0)
      AND (json_extract(e.evidence_document,'$.sourceArtifact.proof.previousVersionId')=prev.id))))
      AND (((json_extract(e.evidence_document,'$.sourceArtifact.proof.previousVersionHash')=prev.content_hash)
      AND (json_extract(e.evidence_document,'$.sourceArtifact.proof.previousGenerationId')=gh.generation_id))
      AND ((json_extract(e.evidence_document,'$.sourceArtifact.proof.apiBodyHash')=a.content_hash)
      AND ((json_extract(e.evidence_document,'$.sourceArtifact.proof.officialBodyHash')='a8264a2febcf47a20d6a61a6b858ec845978252ade419e2c3e4d0344801e1fc5')
      AND (json_extract(e.evidence_document,'$.sourceArtifact.proof.dissentHash')='85bcd0fe92183117617371570b2d069c6eb762219c560b3f01e598fcbd98c6ce'))))))
      AND (((((json_extract(e.evidence_document,'$.sourceArtifact.proof.dissentParagraphs')=17)
      AND (json_extract(e.evidence_document,'$.sourceArtifact.proof.dissentChars')=13162))
      AND ((length(json_extract(e.evidence_document,'$.sourceArtifact.appendix'))=13162)
      AND (json_extract(e.evidence_document,'$.checks.officialIdentity')=1)))
      AND (((json_extract(e.evidence_document,'$.checks.officialOrder')=1)
      AND (json_extract(e.evidence_document,'$.checks.archivedApiIntegrity')=1))
      AND ((json_extract(e.evidence_document,'$.checks.fullDissent')=1)
      AND ((json_extract(e.evidence_document,'$.checks.previousReleasePreserved')=1)
      AND (json_extract(e.evidence_document,'$.checks.summarySchema')=1)))))
      AND ((((json_extract(e.evidence_document,'$.checks.automatedLegalAuditPassed')=1)
      AND (json_extract(e.evidence_document,'$.checks.directIdentifierScreenPassed')=1))
      AND ((OLD.article_id=a.id AND NEW.article_id=OLD.article_id AND OLD.state='published' AND NEW.state='published')
      AND ((OLD.version_id=prev.id AND OLD.revision='1' AND NEW.version_id=next.id AND NEW.revision='2')
      AND (NEW.decided_by_type='system' AND NEW.decided_by_id='worldcons-neuris-official-dissent-repair'))))
      AND (((next.cleaned_text=prev.cleaned_text||char(10)||char(10)||json_extract(e.evidence_document,'$.sourceArtifact.appendix'))
      AND (next.summary_json=json_extract(e.evidence_document,'$.sourceArtifact.summaryJson')))
      AND ((next.source_metadata=json_extract(e.evidence_document,'$.sourceArtifact.versionMetadata'))
      AND ((EXISTS (SELECT 1 FROM article_version_heads_p3 hh WHERE hh.article_id=a.id AND hh.current_version_id=next.id AND hh.current_revision='2'))
      AND (EXISTS (SELECT 1 FROM article_revision_heads_v4 hh WHERE hh.article_id=a.id AND hh.current_version_id=next.id AND hh.current_revision='2'))))))))
)
BEGIN SELECT raise(ABORT,'bverfg_neuris_private_hold'); END;
