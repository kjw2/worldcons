import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { e2eRows } from "../e2e/generation-state";
import { searchFtsRangeThresholdIso } from "../search-fts";
import { buildExactTagNeedle } from "../search-projection";
import { ELIGIBLE_PUBLISHED_PREDICATE } from "../search-projection/d1-sync";
import { rankedError } from "./errors";
import type { RankedSearchPagePayload, RankedSearchResolvedRequest } from "./types";

// Leaves room for all public filters under D1's bound-parameter limit.
const MAX_ECLI_CANDIDATES = 80;

/**
 * Resolve the full identifier from the currently published immutable version.
 * Historical NeuRIS releases predate ECLI retention in that version's metadata;
 * their immutable promotion is usable only through the sealed release for this
 * exact version/hash/URL/evidence. Mutable article metadata is never authority.
 */
const ECLI_CANDIDATES_SQL = `
WITH wanted AS (SELECT ? AS ecli)
SELECT p.article_id
FROM article_publications_p3 p
JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
CROSS JOIN wanted q
WHERE ${ELIGIBLE_PUBLISHED_PREDICATE}
AND (
  lower(trim(json_extract(CASE WHEN json_valid(v.source_metadata) THEN v.source_metadata ELSE '{}' END,'$.ecli')))=q.ecli
  OR lower(trim(json_extract(CASE WHEN json_valid(v.source_metadata) THEN v.source_metadata ELSE '{}' END,'$.sourceInventory.ecli')))=q.ecli
  OR lower(trim(json_extract(CASE WHEN json_valid(v.case_metadata_snapshot) THEN v.case_metadata_snapshot ELSE '{}' END,'$.ecli')))=q.ecli
  OR EXISTS (
    SELECT 1 FROM json_each(CASE WHEN json_valid(v.case_identifiers_snapshot) THEN v.case_identifiers_snapshot ELSE '[]' END) identifier
    WHERE json_extract(CASE WHEN identifier.type='object' THEN identifier.value ELSE '{}' END,'$.identifier_type')='ecli'
      AND lower(trim(json_extract(CASE WHEN identifier.type='object' THEN identifier.value ELSE '{}' END,'$.raw_value')))=q.ecli
  )
  OR EXISTS (
    SELECT 1 FROM bverfg_neuris_promotions_v1 promotion
    JOIN bverfg_neuris_releases_v1 nr ON nr.article_id=promotion.article_id
    WHERE promotion.article_id=p.article_id AND v.source_key='de-bverfg'
      AND lower(promotion.ecli)=q.ecli
      AND nr.version_id=v.id AND nr.version_hash=v.content_hash
      AND promotion.canonical_url=v.canonical_url
      AND promotion.evidence_hash=json_extract(nr.approval,'$.review.evidenceHash')
      AND promotion.normalize_job_id=json_extract(nr.approval,'$.review.normalizeJobId')
  )
)
ORDER BY p.article_id LIMIT ?`;

export async function runEcliRankedSearchPage(input: {
  core: D1RuntimeDatabase;
  search: D1RuntimeDatabase;
  resolved: RankedSearchResolvedRequest;
  ecli: string;
}): Promise<RankedSearchPagePayload> {
  const { core, search, resolved, ecli } = input;
  const candidates = await e2eRows(core, ECLI_CANDIDATES_SQL, ecli, MAX_ECLI_CANDIDATES + 1);
  if (candidates.length > MAX_ECLI_CANDIDATES) {
    throw rankedError("invalid_response", "ECLI identity candidate limit exceeded");
  }
  const ids = candidates.map((row) => {
    if (typeof row.article_id !== "string" || !row.article_id) {
      throw rankedError("invalid_response", "ECLI identity is missing an article id");
    }
    return row.article_id;
  });
  if (ids.length === 0) {
    return { entries: [], retrievalMode: "exact-case", total: 0, hasMore: false, totalIsExact: true };
  }

  // Search presence and all ordinary filters still apply. The caller performs
  // the same Core/Search generation and metadata freshness checks as other modes.
  const predicates = [
    `article_id IN (${ids.map(() => "?").join(",")})`,
    "publication_state='published'",
  ];
  const values: Array<string | number> = [...ids];
  for (const [column, value] of [
    ["source_key", resolved.source],
    ["jurisdiction", resolved.jurisdiction],
    ["content_type", resolved.contentType],
    ["language", resolved.language],
  ] as const) {
    if (value !== null) { predicates.push(`${column}=?`); values.push(value); }
  }
  if (resolved.tag !== null) {
    const needle = buildExactTagNeedle(resolved.tag);
    if (needle === null) throw rankedError("invalid_filter", "tag must be non-empty when provided");
    predicates.push("instr(tags_text,?)>0");
    values.push(needle);
  }
  const threshold = searchFtsRangeThresholdIso(resolved.range, resolved.referenceNow);
  if (threshold !== null) { predicates.push("original_published_at>=?"); values.push(threshold); }
  const rows = await e2eRows(search, `SELECT article_id FROM search_documents
    WHERE ${predicates.join(" AND ")}
    ORDER BY (original_published_at IS NULL),original_published_at DESC,article_id
    LIMIT ?`, ...values, MAX_ECLI_CANDIDATES + 1);
  const entries = rows.slice(resolved.offset, resolved.offset + resolved.limit).map((row) => {
    if (typeof row.article_id !== "string" || !ids.includes(row.article_id)) {
      throw rankedError("invalid_response", "Invalid ECLI Search document identity");
    }
    return { id: row.article_id };
  });
  return {
    entries,
    retrievalMode: "exact-case",
    total: rows.length,
    hasMore: resolved.offset + entries.length < rows.length,
    totalIsExact: true,
  };
}
