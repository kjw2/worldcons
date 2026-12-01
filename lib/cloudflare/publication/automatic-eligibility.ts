import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { hasE2ETable } from "@/lib/cloudflare/e2e/generation-state";

// The automatic legacy lane is narrower than the publication authority. In
// particular it requires an explicit translation status and top-level collection
// evidence, which is the evidence captured by the authority's legacy snapshot.
const whitespace = "char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279)";
const trimmed = (value: string) => `trim(COALESCE(${value},''),${whitespace})`;
const metadata = "CASE WHEN json_valid(a.source_metadata) THEN a.source_metadata ELSE '{}' END";
const jsonType = (path: string) => `json_type(${metadata},'$.${path}')`;
const jsonValue = (path: string) => `json_extract(${metadata},'$.${path}')`;

export const AUTOMATIC_PUBLICATION_ELIGIBILITY = `
  a.status='summarized'
    AND json_valid(a.summary_json)
    AND json_type(CASE WHEN json_valid(a.summary_json) THEN a.summary_json END)='object'
    AND (a.translation_status='translated'
      OR (lower(${trimmed("a.original_language")})='ko' AND a.translation_status='not_required'))
    AND a.lifecycle_collection_state='source_text_ready'
    AND a.lifecycle_processing_state='complete'
    AND a.lifecycle_review_state IN ('unreviewed','approved')
    AND a.lifecycle_attention_state='clear'
    AND lower(${trimmed("a.review_state")}) NOT IN ('needs_review','needs_triage','closed_private','rejected','blocked')
    AND ${["slug", "source_key", "jurisdiction", "institution_name", "original_url", "canonical_url", "original_language"]
      .map((column) => `${trimmed(`a.${column}`)}<>''`).join("\n    AND ")}
    AND ${trimmed("COALESCE(a.korean_title,a.original_title)")}<>''
    AND length(${trimmed("a.cleaned_text")})>=500
    AND ${jsonType("collection.publishable")}='true'
    AND ${jsonType("collection.sourceTextAvailable")}='true'
    AND ${jsonType("collection.sourceUrlVerified")}='true'
    AND ${jsonType("collection.robotsDisallowed")} IS NOT 'true'
    AND ${jsonValue("collection.strategy")} IS NOT 'seed'
    AND ${jsonType("collectionSafety.publishable")} IS NOT 'false'
    AND ${jsonValue("sourceTextStatus")} IS NOT 'not_available'
    AND COALESCE(${jsonValue("catalog.sourceOnly")},0) NOT IN (1,'1')`;

export async function automaticPublicationOwnership(db: D1RuntimeDatabase) {
  const [sourcePolicies, generationHeads] = await Promise.all([
    hasE2ETable(db, "e2e_source_policies_v1"),
    hasE2ETable(db, "e2e_generation_heads_v1"),
  ]);
  return `a.source_key <> 'us-scotus'
    ${sourcePolicies ? "AND NOT EXISTS (SELECT 1 FROM e2e_source_policies_v1 owner WHERE owner.source_key=a.source_key AND owner.required=1)" : ""}
    ${generationHeads ? "AND NOT EXISTS (SELECT 1 FROM e2e_generation_heads_v1 owner WHERE owner.article_id=a.id)" : ""}`;
}

export const AUTOMATIC_PUBLICATION_PENDING = "(p.state IS NULL OR p.state IN ('draft','in_review','withdrawn'))";

export async function automaticPublicationCandidates(db: D1RuntimeDatabase) {
  const ownership = await automaticPublicationOwnership(db);
  return `FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id
    WHERE (${AUTOMATIC_PUBLICATION_ELIGIBILITY}) AND (${ownership}) AND ${AUTOMATIC_PUBLICATION_PENDING}`;
}

export async function hasPendingP3Publication(db: D1RuntimeDatabase): Promise<boolean> {
  try {
    const from = await automaticPublicationCandidates(db);
    const result = await db.prepare(`SELECT a.id ${from} LIMIT 1`).all<{ id: string }>();
    if (result.success === false || result.error || !Array.isArray(result.results)) throw new Error("publication_d1.query_failed");
    return result.results.length > 0;
  } catch (error) {
    throw new Error("m8.pending_publication_probe_failed", { cause: error });
  }
}
