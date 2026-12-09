/** Raw legacy-vs-P3 parity remains the retirement evidence. The operational
 * classification explains only evidence-backed legacy-only exclusions. It
 * never authorizes publication or discounts explicit-only mismatches. */
export const PUBLICATION_PARITY_CTE = `WITH legacy_public AS MATERIALIZED (
        SELECT id AS article_id FROM articles
        WHERE status = 'summarized' AND COALESCE(catalog_ai_stale_v4,0)=0
          AND json_extract(source_metadata, '$.collection.publishable') = 1
          AND NOT EXISTS (
            SELECT 1 FROM case_catalog_publications_v1 c
            JOIN article_publications_p3 p ON p.article_id=articles.id AND p.state='published'
            JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
            LEFT JOIN article_content_versions_p3 anchor ON anchor.id=c.source_anchor_version_id
            WHERE c.article_id=articles.id AND c.state='published'
              AND NOT (COALESCE(v.version_role,'')='enrichment_full'
                AND COALESCE(v.source_anchor_version_id,'')=c.source_anchor_version_id
                AND COALESCE(anchor.source_content_hash,'')<>''
                AND anchor.source_content_hash=v.enrichment_source_content_hash)
          )
      ), explicit_public AS MATERIALIZED (
        SELECT p.article_id FROM article_publications_p3 p
        JOIN article_content_versions_p3 v ON v.id = p.version_id AND v.article_id = p.article_id
        WHERE p.state = 'published' AND (
          (v.version_role IS NULL
            AND EXISTS (SELECT 1 FROM legacy_version_freshness_classifications_v4 f WHERE f.version_id = v.id AND f.freshness = 'current')
            AND NOT EXISTS (SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id = v.article_id AND c.state = 'published'))
          OR (v.version_role = 'enrichment_full'
            AND EXISTS (SELECT 1 FROM case_catalog_publications_v1 c
              JOIN article_content_versions_p3 anchor ON anchor.id = c.source_anchor_version_id
              WHERE c.article_id = v.article_id AND c.state = 'published'
                AND c.source_anchor_version_id = v.source_anchor_version_id
                AND anchor.source_content_hash = v.enrichment_source_content_hash))
        )
      ), mismatch AS MATERIALIZED (
        SELECT article_id, MAX(legacy_only) AS legacy_only
        FROM (
          SELECT article_id, 1 AS legacy_only FROM legacy_public
          UNION ALL
          SELECT article_id, 0 AS legacy_only FROM explicit_public
        )
        GROUP BY article_id
        HAVING MIN(legacy_only)=MAX(legacy_only)
      )`;

export const CLASSIFIED_LEGACY_ONLY_CTE = `classified_legacy_only AS MATERIALIZED (
  SELECT m.article_id, CASE
    WHEN p.article_id IS NULL AND gh.article_id IS NULL
      AND a.lifecycle_review_state='needs_review'
      AND json_extract(a.source_metadata,'$.catalog.sourceOnly') IN (1,'1')
    THEN 'source_only_review'
    WHEN sp.required=1 AND p.article_id IS NULL AND gh.article_id IS NULL
      AND a.lifecycle_review_state='needs_review'
      AND NOT EXISTS (SELECT 1 FROM e2e_approval_evidence_v1 ae WHERE ae.article_id=a.id)
    THEN 'protected_review'
    WHEN sp.required=1 AND p.state='draft' AND gh.article_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM e2e_approval_evidence_v1 ae WHERE ae.article_id=a.id)
      AND EXISTS (SELECT 1 FROM article_publication_history_p3 ph WHERE ph.article_id=a.id
        AND ph.publication_id=p.id AND ph.publication_revision=p.revision AND ph.to_state='draft' AND ph.to_version_id=p.version_id)
    THEN 'protected_draft'
    WHEN sp.required=1 AND p.state='withdrawn' AND g.article_id=a.id
      AND g.expected_publication_state='withdrawn' AND g.expected_publication_id=p.id
      AND g.expected_version_id=p.version_id AND CAST(g.expected_publication_revision AS INTEGER)=CAST(p.revision AS INTEGER)
      AND EXISTS (SELECT 1 FROM article_publication_history_p3 ph WHERE ph.article_id=a.id
        AND ph.publication_id=p.id AND ph.publication_revision=p.revision AND ph.to_state='withdrawn' AND ph.to_version_id=p.version_id)
    THEN 'protected_withdrawn'
    WHEN sp.required=1 AND a.source_key='es-tribunal-constitucional'
      AND p.article_id IS NULL AND gh.article_id IS NULL
      AND instr(a.canonical_url,'?ACTION=')>0
      AND substr(a.canonical_url,1,length('https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/'))='https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/'
      AND EXISTS (SELECT 1 FROM articles o WHERE o.source_key=a.source_key AND o.id<>a.id
        AND o.canonical_url=substr(a.canonical_url,1,instr(a.canonical_url,'?')-1)
        AND o.content_hash=a.content_hash AND length(a.content_hash)=64
        AND o.cleaned_text=a.cleaned_text AND length(a.cleaned_text)>0
        AND o.original_published_at IS a.original_published_at
        AND o.id IN (SELECT article_id FROM explicit_public))
    THEN 'verified_alias'
    ELSE NULL END AS reason
  FROM mismatch m CROSS JOIN articles a ON a.id=m.article_id
  LEFT JOIN article_publications_p3 p ON p.article_id=a.id
  LEFT JOIN e2e_source_policies_v1 sp ON sp.source_key=a.source_key
  LEFT JOIN e2e_generation_heads_v1 gh ON gh.article_id=a.id
  LEFT JOIN e2e_generations_v1 g ON g.generation_id=gh.generation_id
  WHERE m.legacy_only=1
)`;

export const PUBLICATION_EXCLUSION_REASONS = ["source_only_review", "protected_review", "protected_draft", "protected_withdrawn", "verified_alias"] as const;
export type PublicationExclusionReason = typeof PUBLICATION_EXCLUSION_REASONS[number];

export function publicationParitySql(full: boolean, classify: boolean) {
  return `${PUBLICATION_PARITY_CTE}${classify ? ", " + CLASSIFIED_LEGACY_ONLY_CTE : ""}
    SELECT
      (SELECT COUNT(*) FROM legacy_public) AS legacy_public_count,
      (SELECT COUNT(*) FROM explicit_public) AS explicit_public_count,
      (SELECT COUNT(*) FROM mismatch) AS parity_mismatch_count,
      (SELECT COUNT(*) FROM article_publication_quarantine_p3 q
        WHERE NOT EXISTS (
          SELECT 1 FROM article_publication_quarantine_resolutions_p3 r
          WHERE r.article_id = q.article_id AND r.anomaly_code = q.anomaly_code
        )) AS quarantine_count${classify ? `,
      (SELECT COUNT(*) FROM classified_legacy_only WHERE reason IS NOT NULL) AS explained_legacy_only_count,
      (SELECT COALESCE(json_group_object(reason,n),'{}') FROM
        (SELECT reason,COUNT(*) n FROM classified_legacy_only WHERE reason IS NOT NULL GROUP BY reason)) AS exclusion_reasons` : ""}
      ${full ? `,
      (SELECT COUNT(*) || ':' || COALESCE((SELECT group_concat(article_id, ',') FROM (SELECT article_id FROM legacy_public ORDER BY article_id)), '') FROM legacy_public) AS legacy_digest,
      (SELECT COUNT(*) || ':' || COALESCE((SELECT group_concat(article_id, ',') FROM (SELECT article_id FROM explicit_public ORDER BY article_id)), '') FROM explicit_public) AS explicit_digest` : ""}`;
}

export function parsePublicationExclusions(raw: unknown, count: unknown, mismatch: number) {
  if (typeof raw !== "string" || count === null || count === undefined) return undefined;
  try {
    const n = Number(count);
    const parsed: unknown = JSON.parse(raw);
    if (!Number.isSafeInteger(n) || n < 0 || n > mismatch || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const reasons: Partial<Record<PublicationExclusionReason, number>> = {};
    let sum = 0;
    for (const [key, value] of Object.entries(parsed)) {
      if (!PUBLICATION_EXCLUSION_REASONS.includes(key as PublicationExclusionReason) || typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return undefined;
      reasons[key as PublicationExclusionReason] = value;
      sum += value;
    }
    if (sum !== n) return undefined;
    return { explainedLegacyOnlyCount: n, unexplainedParityMismatchCount: mismatch - n, exclusionReasons: reasons };
  } catch { return undefined; }
}
