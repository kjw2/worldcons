/**
 * Bounded operator-only repair. No scheduler or automatic approval path calls
 * this statement. The alias and canonical owner must still match the inspected
 * evidence at write time. Preserve all summary, review, lifecycle and P3 history.
 */
export const DUPLICATE_TRANSLATION_GUARD = `
  a.id=? AND a.updated_at=?
  AND a.source_key='es-tribunal-constitucional'
  AND a.status='failed_summary' AND a.translation_status='pending'
  AND a.review_state='needs_triage' AND a.error_class='job.stale_running'
  AND a.translation_error_code='job.stale_running'
  AND a.lifecycle_review_state='unreviewed' AND a.lifecycle_processing_state='complete'
  AND a.summarized_at IS NOT NULL AND a.translated_at IS NOT NULL
  AND json_valid(a.summary_json) AND json_type(a.summary_json)='object'
  AND json_valid(a.source_metadata)
  AND json_extract(a.source_metadata,'$.collection.publishable')=1
  AND json_extract(a.source_metadata,'$.collection.sourceUrlVerified')=1
  AND json_extract(a.source_metadata,'$.collection.sourceTextAvailable')=1
  AND json_type(a.source_metadata,'$.duplicateTranslationDisposition') IS NULL
  AND instr(a.canonical_url,'?ACTION=')>0
  AND length(substr(a.canonical_url,instr(a.canonical_url,'?ACTION=')+8))>0
  AND NOT EXISTS (SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id)
  AND NOT EXISTS (SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id)
  AND NOT EXISTS (SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)
  AND NOT EXISTS (SELECT 1 FROM e2e_generation_heads_v1 gh WHERE gh.article_id=a.id)
  AND NOT EXISTS (SELECT 1 FROM e2e_approval_evidence_v1 ae WHERE ae.article_id=a.id)
  AND EXISTS (
    SELECT 1 FROM articles o
    JOIN article_publications_p3 p ON p.article_id=o.id AND p.state='published'
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=o.id
    JOIN legacy_version_freshness_classifications_v4 f ON f.version_id=v.id AND f.freshness='current'
    WHERE o.id=? AND o.updated_at=? AND p.version_id=?
      AND o.id<>a.id AND o.source_key=a.source_key
      AND o.status='summarized' AND o.translation_status='translated'
      AND o.summarized_at IS NOT NULL AND o.translated_at IS NOT NULL
      AND json_valid(o.summary_json) AND json_type(o.summary_json)='object'
      AND json_valid(v.summary_json) AND json_type(v.summary_json)='object'
      AND v.version_role IS NULL
      AND NOT EXISTS (SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=o.id AND c.state='published')
      AND o.canonical_url=substr(a.canonical_url,1,instr(a.canonical_url,'?')-1)
      AND a.canonical_url=o.canonical_url||'?ACTION='||substr(a.canonical_url,instr(a.canonical_url,'?ACTION=')+8)
      AND o.content_hash=a.content_hash AND length(a.content_hash)=64
      AND o.cleaned_text=a.cleaned_text AND length(a.cleaned_text)>0
      AND o.original_title=a.original_title AND o.original_language=a.original_language
      AND o.original_published_at=a.original_published_at
      AND json_valid(o.source_metadata)
      AND json_extract(o.source_metadata,'$.collection.publishable')=1
      AND json_extract(o.source_metadata,'$.collection.sourceUrlVerified')=1
      AND json_extract(o.source_metadata,'$.collection.sourceTextAvailable')=1
      AND CAST(json_extract(o.source_metadata,'$.hjId') AS TEXT)=CAST(json_extract(a.source_metadata,'$.hjId') AS TEXT)
      AND o.canonical_url='https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/'||json_extract(a.source_metadata,'$.hjId')
  )
`;

/** Bind owner ID, owner publication version ID, timestamp twice, then the five
 * guard parameters: alias ID, alias updated_at, owner ID, owner updated_at,
 * owner publication version ID. No published document is changed. */
export const DUPLICATE_TRANSLATION_DISPOSITION_SQL = `
UPDATE articles AS a SET
  source_metadata=json_set(a.source_metadata,
    '$.duplicateTranslationDisposition',json_object(
      'schemaVersion',1,'reason','e2e.duplicate_official_case',
      'actor','system-maintenance','canonicalArticleId',?,
      'canonicalPublicationVersionId',?,'observedAt',?,
      'verifiedContentHash',a.content_hash,
      'previousTranslationStatus',a.translation_status,
      'previousErrorCode',a.translation_error_code,
      'previousErrorSummary',a.translation_error_summary,
      'previousNextAttemptAt',a.translation_next_attempt_at,
      'previousUpdatedAt',a.updated_at,
      'previousPublishable',json_extract(a.source_metadata,'$.collection.publishable')),
    '$.collection.publishable',json('false')),
  translation_status='not_required', translation_next_attempt_at=NULL,
  translation_error_code='e2e.duplicate_official_case',
  translation_error_summary='Verified duplicate official HJ identity and current canonical source text; translation not required for alias.',
  updated_at=?
WHERE ${DUPLICATE_TRANSLATION_GUARD}
RETURNING id,translation_status,translation_error_code,updated_at
`;
