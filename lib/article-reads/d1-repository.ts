import { overlayPublicGenerationRows } from "@/lib/cloudflare/e2e/public-freshness";
import { e2eRows, generationInputCurrent, GENERATION_TAG_SNAPSHOT_SQL } from "@/lib/cloudflare/e2e/generation-state";
import { JOINED_CURRENT_GENERATION_SQL } from "@/lib/cloudflare/e2e/search-repair-dispatcher";
import { D1_SHADOW_DEFAULT_MAX_ROWS } from "@/lib/cloudflare/d1/shadow/config";
import {
  buildD1RuntimeReadStatement,
  runD1AuthoredRead,
  runD1RuntimeRead,
  type D1RuntimeReadOrder,
  type D1RuntimeReadPredicate,
} from "@/lib/cloudflare/d1/runtime-read";
import { getRuntimeD1Binding, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { memoizeRequestLocalTagCandidates } from "@/lib/cloudflare/d1/request-local-tag-cache";
import { d1Schema } from "@/lib/cloudflare/d1/schema";
import type { D1TableDefinition } from "@/lib/cloudflare/d1/types";
import {
  articleMappingOptions,
  articleRowToItem,
  normalizePagination,
  type SupabaseArticleRow,
  type SupabaseArticleTagRow,
} from "@/lib/article-reads/shared";
import { isPublishableListItem } from "@/lib/ingest/publishability";
import { canonicalArticleCaseNumber } from "@/lib/search/case-number";
import { D1ShadowTruncatedError } from "@/lib/reference-reads/d1-repository";
import type { SupabaseTagRow } from "@/lib/reference-reads/shared";
import { rangeStartIso } from "@/lib/utils/dates";
import type { ArticleDetail, ArticleListItem, ArticleListFilters, ArticleListResult } from "@/lib/db/types";
import type {
  ArticleReadOptions,
  ArticleReadRepository,
  ArticleReadSelect,
  ArticleSourceTextRecord,
  RelatedArticleIdsOptions,
  SitemapArticleEntry,
  TopViewedArticleFilters,
} from "@/lib/article-reads/types";

/**
 * M6.3 D1-backed article reads.
 *
 * This is the shadow adapter for the six-method `lib/article-reads` seam. It is
 * only ever invoked from the background shadow wrapper against the base
 * `articles` relation (and the migrated `article_tags`/`tags`/
 * `article_view_counts` tables); the publication projection and the case-catalog
 * V4 detail relation are NOT migrated to D1 and are skipped by the wrapper
 * before any D1 call. The shared article row mapping and publishability
 * semantics are reused from the authoritative adapter so the only difference
 * between the two results is the storage engine.
 *
 * Every read is read-only and bounded; an overflow past `maxRows` raises the
 * typed `D1ShadowTruncatedError` so the wrapper emits a skip instead of
 * comparing a partial result.
 */
export class D1ArticleShadowSkipError extends Error {
  readonly code = "d1_article_shadow.skip";
  readonly reason: string;
  readonly method: string;
  constructor(reason: string, method: string) {
    super(`D1 article shadow skipped ${method}: ${reason}`);
    this.name = "D1ArticleShadowSkipError";
    this.reason = reason;
    this.method = method;
  }
}

export interface D1ArticleReadDependencies {
  /** The `worldcons_core` binding. Resolved from the runtime slot when omitted. */
  binding?: D1RuntimeDatabase | null;
  /** Bounded shadow read limit. */
  maxRows?: number;
  /**
   * Environment used for the source-only Case Catalog visibility flags. Defaults
   * to `process.env`, matching every other flag reader in the runtime.
   */
  environment?: Record<string, string | undefined>;
  /**
   * Enables the bounded SQL fast path for the common public list shapes
   * (unfiltered, source/jurisdiction/type/language/range, first pages, no q/tag/
   * ids). It is opt-in because the fast path issues authored JOIN SQL that the
   * unit-test fake D1 cannot evaluate; the runtime and integration tests opt in.
   * Anything unsupported, unsafe or failing falls through to the bounded legacy
   * composition, so correctness never depends on it.
   */
  fastList?: boolean;
  /**
   * Enables the set-based public sitemap candidate read. It is opt-in for the
   * same reason as `fastList`: the authored JOIN SQL needs a real D1/SQLite
   * engine, so the simple fake D1 keeps exercising the legacy batched path.
   * It never applies textual publishability or generation metadata itself; the
   * unchanged `overlayPublicGenerationRows` guard and post-overlay filter still
   * decide the public URL set.
   */
  fastSitemap?: boolean;
  /**
   * Sitemap-only JSON1 guard optimization. Unlike the global switch it does
   * not affect search, details, or other public repository read methods.
   * Explicit false forces legacy guard reads even if the global switch is on.
   */
  sitemapJsonGuard?: boolean;
}

const LIST_COLUMNS = [
  "id",
  "slug",
  "source_key",
  "jurisdiction",
  "institution_name",
  "content_type",
  "original_url",
  "canonical_url",
  "original_language",
  "original_title",
  "korean_title",
  "original_published_at",
  "discovered_at",
  "fetched_at",
  "summarized_at",
  "status",
  "summary_json",
  "source_metadata",
  "catalog_ai_stale_v4",
] as const;

const PAGE_COLUMNS = [...LIST_COLUMNS, "content_hash", "error_metadata"] as const;

const DETAIL_COLUMNS = [
  ...PAGE_COLUMNS,
  "cleaned_text",
  "raw_text_storage_ref",
  "raw_text_blob_hash",
  "raw_text_blob_size",
  "raw_text_externalized_at",
  "raw_text_blob_contract_version",
] as const;

const SOURCE_TEXT_COLUMNS = [
  "id",
  "slug",
  "status",
  "source_key",
  "source_metadata",
  "original_url",
  "cleaned_text",
  "content_hash",
  "catalog_ai_stale_v4",
] as const;

const TAG_COLUMNS = [
  "id",
  "slug",
  "name",
  "normalized_name",
  "type",
  "description",
  "article_count",
  "latest_article_at",
] as const;

const LIST_ORDER: D1RuntimeReadOrder[] = [
  { column: "original_published_at", direction: "desc", nulls: "last" },
  { column: "id", direction: "asc" },
];

// Cloudflare D1 rejects statements with too many bound parameters. Public
// article hydration can easily exceed that boundary because a single page of
// cases may reference hundreds of distinct tags. Keep IN lists deliberately
// below the platform ceiling; the query limit itself is also a bound parameter.
const D1_IN_BATCH_SIZE = 80;

/**
 * Bounded public list fast path. The authored SQL is given a page window
 * (`limit` + a small lookbehind/lookahead around the requested offset), so the
 * rows materialized and hydrated in JS stay O(pageSize) at any page depth. It
 * never loads the corpus and refuses (falls back to the bounded legacy read)
 * beyond `FAST_LIST_MAX_OFFSET`, matching the 10k deep-page ceiling used by the
 * ranked search path.
 */
const FAST_LIST_MAX_OFFSET = 10_000;
// One spare candidate plus the hasMore sentinel. Expand only if publication
// fencing actually withholds enough rows to exhaust this window.
const FAST_LIST_LOOKAHEAD = 1;
const FAST_LIST_RECOVERY_LOOKAHEAD = 60;
const FAST_LIST_LOOKBEHIND = 60;

function batches<T>(values: readonly T[], size = D1_IN_BATCH_SIZE): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function tableByName(schema = d1Schema): Map<string, D1TableDefinition> {
  return new Map(schema.tables.map((table) => [table.name, table]));
}

function requireCore(dependencies: D1ArticleReadDependencies): D1RuntimeDatabase {
  const binding = dependencies.binding ?? getRuntimeD1Binding("worldcons_core");
  if (!binding) throw new Error("worldcons_core D1 binding is not available");
  return binding;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function uniqueStrings(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function compareListRows(left: Record<string, unknown>, right: Record<string, unknown>): number {
  const leftPublished = typeof left.original_published_at === "string" ? left.original_published_at : null;
  const rightPublished = typeof right.original_published_at === "string" ? right.original_published_at : null;
  if (leftPublished !== rightPublished) {
    if (leftPublished === null) return 1;
    if (rightPublished === null) return -1;
    return rightPublished.localeCompare(leftPublished);
  }
  return String(left.id ?? "").localeCompare(String(right.id ?? ""));
}

/**
 * Mirrors the PostgREST `source_metadata->collection->>publishable = 'true'`
 * predicate: the canonical JSON text of `publishable` is compared as text, so a
 * JSON boolean `true` and the string `"true"` both count.
 */
function isTextuallyPublishable(row: { source_metadata?: unknown }): boolean {
  const metadata = asRecord(row.source_metadata);
  if (!metadata) return false;
  const collection = asRecord(metadata.collection);
  if (!collection) return false;
  const publishable = collection.publishable;
  return publishable === true || publishable === "true";
}

/**
 * Reproduces the PostgREST projection aliases (`one_line_summary`,
 * `resolution_type`, `case_number`) and drops the columns the authoritative list
 * projection does not select, so the shared `articleRowToItem` mapper produces
 * the exact same shape from a D1 row.
 */
export function articleRowForSelect(row: Record<string, unknown>, select: ArticleReadSelect): SupabaseArticleRow {
  const summary = asRecord(row.summary_json);
  const coreSummary = summary ? asRecord(summary.summary)?.coreSummary : null;
  const oneLine = Array.isArray(coreSummary) && coreSummary.length > 0 ? coreSummary[0] : null;
  const metadata = asRecord(row.source_metadata);
  const caseNumber =
    canonicalArticleCaseNumber({
      sourceKey: typeof row.source_key === "string" ? row.source_key : null,
      originalTitle: typeof row.original_title === "string" ? row.original_title : null,
      metadata: row.source_metadata,
    }) ?? null;
  const projected: Record<string, unknown> = {
    ...row,
    one_line_summary: oneLine ?? null,
    resolution_type: metadata?.resolutionType ?? null,
    case_number: caseNumber,
  };
  if (select === "list") {
    // Preserve any explicit V4/Catalog state on the row (for example the
    // source-only Catalog `summary_available=false`/`summary_status=pending`),
    // then derive the public summary state from a real non-null row summary
    // BEFORE hiding `summary_json` from the projection. The authoritative list
    // select never exposes `summary_json`/`source_metadata`; D1 reproduces that
    // shape while keeping the derived fields the API contract depends on.
    const hasSummary = summary !== null;
    projected.enrichment_status = row.enrichment_status ?? (hasSummary ? "full" : "source_only");
    projected.summary_status = row.summary_status ?? (hasSummary ? "available" : "pending");
    projected.summary_available = row.summary_available ?? hasSummary;
    projected.summary_json = undefined;
    projected.source_metadata = undefined;
  } else if (select === "detail") {
    // `raw_text` is relocated to R2 in D1, so the inline text is always absent;
    // the authoritative column would be null for an externalized row.
    projected.raw_text = row.raw_text ?? null;
  }
  return projected as unknown as SupabaseArticleRow;
}

function confidenceValue(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function createD1ArticleReadRepository(
  dependencies: D1ArticleReadDependencies = {},
): ArticleReadRepository {
  const maxRows = dependencies.maxRows ?? D1_SHADOW_DEFAULT_MAX_ROWS;
  const tables = tableByName();
  /**
   * Source-only Case Catalog visibility. Requires both the P3 V4 read switch
   * and the public Catalog switch; when either is off the legacy `articles`
   * behavior is preserved exactly.
   */
  function catalogSourceOnlyEnabled() {
    return false;
  }

  async function p3PublishedArticleIds(binding: D1RuntimeDatabase, candidateIds?: readonly string[]) {
    const ids = candidateIds ? uniqueStrings(candidateIds) : null;
    const rows = ids
      ? await readByInBatches(binding, "article_publications_p3", "article_id", ids, {
          select: ["article_id", "version_id"],
          where: [{ column: "state", value: "published" }],
          limit: maxRows + 1,
        })
      : await read(binding, "article_publications_p3", {
          select: ["article_id", "version_id"],
          where: [{ column: "state", value: "published" }],
          orderBy: [],
          limit: maxRows + 1,
        });
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("p3PublishedArticleIds");
    const publicIds = uniqueStrings(rows.map((row) => row.article_id));
    if (publicIds.length === 0) return publicIds;
    // A Catalog correction supersedes the legacy translation. A published P3
    // row is public again ONLY when its enrichment_full snapshot points to the
    // current Catalog anchor and matches the authoritative source hash.
    // Do not fallback to a stale translated summary when source-only Catalog
    // reads are disabled. The private includeUnpublished path remains unchanged.
    const catalog = await readByInBatches(binding, "case_catalog_publications_v1", "article_id", publicIds, {
      select: ["article_id", "source_anchor_version_id"],
      where: [{ column: "state", value: "published" }],
      limit: maxRows + 1,
    });
    if (catalog.length > maxRows) throw new D1ShadowTruncatedError("p3PublishedArticleIds");
    if (catalog.length === 0) return publicIds;
    const catalogByArticle = new Map(catalog.map((row) => [String(row.article_id), String(row.source_anchor_version_id)]));
    const catalogP3Versions = uniqueStrings(rows
      .filter((row) => catalogByArticle.has(String(row.article_id)))
      .map((row) => row.version_id));
    const versions = await readByInBatches(binding, "article_content_versions_p3", "id", catalogP3Versions, {
      select: ["id", "version_role", "source_anchor_version_id", "enrichment_source_content_hash"],
      limit: maxRows + 1,
    });
    const anchors = await readByInBatches(binding, "article_content_versions_p3", "id", uniqueStrings(catalog.map((row) => row.source_anchor_version_id)), {
      select: ["id", "version_role", "source_content_hash"],
      limit: maxRows + 1,
    });
    if (versions.length > maxRows || anchors.length > maxRows) throw new D1ShadowTruncatedError("p3PublishedArticleIds");
    const versionById = new Map(versions.map((row) => [String(row.id), row]));
    const anchorById = new Map(anchors.map((row) => [String(row.id), row]));
    return uniqueStrings(rows.filter((row) => {
      const currentAnchorId = catalogByArticle.get(String(row.article_id));
      if (!currentAnchorId) return true;
      const version = versionById.get(String(row.version_id));
      const anchor = anchorById.get(currentAnchorId);
      return version?.version_role === "enrichment_full"
        && version.source_anchor_version_id === currentAnchorId
        && anchor?.version_role === "authoritative_source"
        && typeof anchor.source_content_hash === "string"
        && anchor.source_content_hash.length > 0
        && version.enrichment_source_content_hash === anchor.source_content_hash;
    }).map((row) => row.article_id));
  }

  function requireTable(name: string): D1TableDefinition {
    const table = tables.get(name);
    if (!table) throw new Error(`D1 schema has no table ${name}`);
    return table;
  }

  async function read(
    binding: D1RuntimeDatabase,
    table: string,
    request: {
      select?: readonly string[];
      where?: readonly D1RuntimeReadPredicate[];
      orderBy?: readonly (string | D1RuntimeReadOrder)[];
      limit: number;
      offset?: number;
    },
  ): Promise<Record<string, unknown>[]> {
    return runD1RuntimeRead({
      binding,
      table: requireTable(table),
      select: request.select,
      where: request.where,
      orderBy: request.orderBy,
      limit: request.limit,
      offset: request.offset,
    });
  }

  async function readByInBatches(
    binding: D1RuntimeDatabase,
    table: string,
    column: string,
    values: readonly string[],
    request: {
      select?: readonly string[];
      where?: readonly D1RuntimeReadPredicate[];
      orderBy?: readonly (string | D1RuntimeReadOrder)[];
      limit: number;
    },
  ): Promise<Record<string, unknown>[]> {
    if (values.length === 0) return [];
    const rows: Record<string, unknown>[] = [];
    for (const batch of batches(values)) {
      const batchRequest = {
        ...request,
        where: [...(request.where ?? []), { column, op: "in" as const, value: batch }],
      };
      if (dependencies.fastList && table === "articles" && column === "id") {
        // ORDER BY can otherwise make SQLite scan the entire public-list
        // index for every 60-ID batch. The immutable identity index bounds
        // hydration by the requested IDs, without changing filters/order.
        const definition = requireTable(table);
        const statement = buildD1RuntimeReadStatement({ binding, table: definition, ...batchRequest });
        rows.push(...await runD1AuthoredRead({
          binding, table: definition, select: request.select,
          sql: statement.sql.replace("from articles where", "from articles indexed by articles_id_source_key_v4_key where"),
          params: statement.params,
        }));
      } else {
        rows.push(...await read(binding, table, batchRequest));
      }
      if (rows.length > maxRows) break;
    }
    return rows;
  }

  /**
   * Reads the published Catalog publication anchors keyed by article id. The
   * Catalog schema permits at most one publication head per article, so the
   * first published row wins; an overflow is a fail-closed skip, never a
   * partial result.
   */
  async function publishedCatalogAnchors(
    binding: D1RuntimeDatabase,
  ): Promise<Map<string, Record<string, unknown>>> {
    const rows = await read(binding, "case_catalog_publications_v1", {
      select: ["article_id", "source_anchor_version_id"],
      where: [{ column: "state", value: "published" }],
      limit: maxRows + 1,
    });
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("publishedCatalogAnchors");
    const anchors = new Map<string, Record<string, unknown>>();
    for (const row of rows) {
      const articleId = typeof row.article_id === "string" ? row.article_id : null;
      if (articleId && !anchors.has(articleId)) anchors.set(articleId, row);
    }
    return anchors;
  }

  /**
   * Derives the fail-closed V4 state for a published source-only Catalog row
   * from its `case_metadata_v1` policy and its authoritative anchor snapshot.
   * It never invents a summary, never claims `summarized`, and never exposes
   * text the policy does not allow.
   */
  async function annotateCatalogRows(
    binding: D1RuntimeDatabase,
    rows: Record<string, unknown>[],
    anchors: Map<string, Record<string, unknown>>,
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0) return [];
    const articleIds = uniqueStrings(rows.map((row) => row.id));

    const metadataRows = await readByInBatches(binding, "case_metadata_v1", "article_id", articleIds, {
      select: ["article_id", "text_access_policy", "enrichment_status", "enrichment_freshness"],
      limit: maxRows + 1,
    });
    if (metadataRows.length > maxRows) throw new D1ShadowTruncatedError("annotateCatalogRows");
    const metadataByArticle = new Map(metadataRows.map((row) => [String(row.article_id), row]));

    const anchorIds = uniqueStrings(
      articleIds.map((articleId) => {
        const anchor = anchors.get(articleId);
        return anchor?.source_anchor_version_id;
      }),
    );
    const versionRows = await readByInBatches(binding, "article_content_versions_p3", "id", anchorIds, {
      select: ["id", "case_metadata_snapshot"],
      limit: maxRows + 1,
    });
    if (versionRows.length > maxRows) throw new D1ShadowTruncatedError("annotateCatalogRows");
    const snapshotById = new Map(versionRows.map((row) => [String(row.id), asRecord(row.case_metadata_snapshot)]));

    const reprocessingRows = await readByInBatches(binding, "article_publications_p3", "article_id", articleIds, {
      select: ["article_id"],
      where: [{ column: "state", value: "published" }],
      limit: maxRows + 1,
    });
    if (reprocessingRows.length > maxRows) throw new D1ShadowTruncatedError("annotateCatalogRows");
    const reprocessing = new Set(
      reprocessingRows.filter((row) => typeof row.article_id === "string").map((row) => String(row.article_id)),
    );

    return rows.map((row) => {
      const articleId = typeof row.id === "string" ? row.id : "";
      const metadata = metadataByArticle.get(articleId);
      const anchorId = String(anchors.get(articleId)?.source_anchor_version_id ?? "");
      const snapshot = snapshotById.get(anchorId) ?? null;

      const policy = typeof metadata?.text_access_policy === "string" ? metadata.text_access_policy : "metadata_only";
      const cleaned = typeof row.cleaned_text === "string" ? row.cleaned_text : "";
      const exposesText = policy === "full" || policy === "excerpt";
      const cleanedText =
        policy === "full" ? (cleaned || null) : policy === "excerpt" ? (cleaned ? cleaned.slice(0, 2000) : null) : null;

      const snapshotSource = asRecord(snapshot?.sourceMetadata);
      const baseMetadata = asRecord(row.source_metadata) ?? {};
      const sourceMetadata = {
        ...(snapshotSource ?? baseMetadata),
        collection: {
          publishable: true,
          sourceTextAvailable: exposesText && cleaned.length > 0,
          sourceUrlVerified: true,
          robotsDisallowed: false,
          strategy: "catalog",
        },
        catalog: { sourceOnly: true, authorityVerified: true, sourceAnchorVersionId: anchorId || null },
      };

      const stale = row.catalog_ai_stale_v4 === true || row.catalog_ai_stale_v4 === 1 || row.catalog_ai_stale_v4 === "1";

      return {
        ...row,
        status: exposesText && cleaned.length > 0 ? "cleaned" : "metadata_only",
        korean_title: null,
        summarized_at: null,
        summary_json: null,
        raw_text: null,
        cleaned_text: cleanedText,
        source_metadata: sourceMetadata,
        enrichment_status: typeof metadata?.enrichment_status === "string" ? metadata.enrichment_status : "source_only",
        enrichment_freshness:
          typeof metadata?.enrichment_freshness === "string" ? metadata.enrichment_freshness : null,
        summary_status: stale || reprocessing.has(articleId) ? "reprocessing" : "pending",
        summary_available: false,
      };
    });
  }

  async function hydrateArticleTags(
    binding: D1RuntimeDatabase,
    rows: Record<string, unknown>[],
  ): Promise<Record<string, unknown>[]> {
    const articleIds = uniqueStrings(rows.map((row) => row.id));
    if (articleIds.length === 0) return rows.map((row) => ({ ...row, article_tags: [] }));

    const links = await readByInBatches(binding, "article_tags", "article_id", articleIds, {
      select: ["article_id", "tag_id", "confidence"],
      orderBy: [
        { column: "article_id", direction: "asc" },
        { column: "tag_id", direction: "asc" },
      ],
      limit: maxRows + 1,
    });
    if (links.length > maxRows) throw new D1ShadowTruncatedError("hydrateArticleTags");

    const tagIds = uniqueStrings(links.map((link) => link.tag_id));
    const tagRows =
      tagIds.length === 0
        ? []
        : await readByInBatches(binding, "tags", "id", tagIds, {
            select: [...TAG_COLUMNS],
            orderBy: ["id"],
            limit: maxRows + 1,
          });
    if (tagRows.length > maxRows) throw new D1ShadowTruncatedError("hydrateArticleTags");

    const tagById = new Map(tagRows.map((tag) => [String(tag.id), tag]));
    const linksByArticle = new Map<string, Record<string, unknown>[]>();
    for (const link of links) {
      const articleId = typeof link.article_id === "string" ? link.article_id : null;
      if (!articleId) continue;
      const list = linksByArticle.get(articleId) ?? [];
      list.push(link);
      linksByArticle.set(articleId, list);
    }

    return rows.map((row) => {
      const articleId = typeof row.id === "string" ? row.id : null;
      const articleTags: SupabaseArticleTagRow[] = (articleId ? linksByArticle.get(articleId) ?? [] : []).flatMap(
        (link) => {
          const tag = typeof link.tag_id === "string" ? tagById.get(link.tag_id) : undefined;
          if (!tag) return [];
          const confidence = confidenceValue(link.confidence);
          return [{ confidence, tags: tag as unknown as SupabaseTagRow }];
        },
      );
      return { ...row, article_tags: articleTags };
    });
  }

  async function attachViewCounts<T extends ArticleListItem>(binding: D1RuntimeDatabase, items: T[]): Promise<T[]> {
    if (items.length === 0) return items;
    const slugs = uniqueStrings(items.map((item) => item.slug));
    if (slugs.length === 0) return items;
    const rows = await readByInBatches(binding, "article_view_counts", "article_slug", slugs, {
      select: ["article_slug", "view_count"],
      limit: maxRows + 1,
    });
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("attachViewCounts");
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (typeof row.article_slug !== "string") continue;
      counts.set(row.article_slug, Number(row.view_count ?? 0));
    }
    return items.map((item) => ({ ...item, viewCount: counts.get(item.slug) ?? 0 }));
  }

  async function tagIdsForTag(binding: D1RuntimeDatabase, tag: string): Promise<string[]> {
    // Slug and name used to be two sequential lookups. One bounded OR query
    // resolves both aliases in a single round trip (the tags(name, id) index
    // covers the name arm) and keeps the same union semantics.
    const rows = await runD1AuthoredRead({
      binding,
      table: requireTable("tags"),
      select: ["id"],
      sql: "select id from tags where slug = ? or name = ? order by id limit ?",
      params: [tag, tag, maxRows + 1],
    });
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("tagIdsForTag");
    return uniqueStrings(rows.map((row) => row.id));
  }

  async function articleIdsForTagIds(binding: D1RuntimeDatabase, tagIds: string[]): Promise<string[]> {
    const rows = await readByInBatches(binding, "article_tags", "tag_id", tagIds, {
      select: ["article_id"],
      limit: maxRows + 1,
    });
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("articleIdsForTagIds");
    return uniqueStrings(rows.map((row) => row.article_id));
  }

  /**
   * Pure tag membership (slug/name alias plus its article ids) for one request
   * scope. The result is independent of publishability, pagination and filters,
   * so a same-request list + popular-list pair shares one lookup without
   * changing visibility semantics.
   */
  async function tagCandidateArticleIds(binding: D1RuntimeDatabase, tag: string): Promise<string[]> {
    return memoizeRequestLocalTagCandidates(binding, tag, async () => {
      const tagIds = await tagIdsForTag(binding, tag);
      if (tagIds.length === 0) return [];
      return articleIdsForTagIds(binding, tagIds);
    });
  }

  /**
   * Cheap upper-bound probe for crawlable tag pagination. Raw `article_tags`
   * membership (including unpublished cases) can only over-count the public
   * total, so `false` proves the requested offset is past every possible row
   * and the caller can return a real 404 without the expensive publishability
   * overlay, counts or popular articles. `true` never asserts that the offset is
   * publicly visible; the normal list read still decides that.
   *
   * The common offset range reuses the request-local candidate memo so a valid
   * page's later list/popular reads share the same membership lookup. Deeper
   * offsets use one indexed `limit 1 offset ?` probe instead of materializing
   * the full member id list.
   */
  async function tagHasMembershipAtOffset(
    binding: D1RuntimeDatabase,
    tag: string,
    offset: number,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(offset) || offset < 0) return true;
    if (offset < maxRows) {
      try {
        const ids = await tagCandidateArticleIds(binding, tag);
        return offset < ids.length;
      } catch (error) {
        // An overflow proves the candidate set is larger than maxRows, so a
        // smaller offset is necessarily in range.
        if (error instanceof D1ShadowTruncatedError) return true;
        throw error;
      }
    }

    const tagIds = await tagIdsForTag(binding, tag);
    if (tagIds.length === 0) return false;
    if (tagIds.length > D1_IN_BATCH_SIZE) return true;
    const placeholders = tagIds.map(() => "?").join(", ");
    const rows = await runD1AuthoredRead({
      binding,
      table: requireTable("article_tags"),
      select: ["article_id"],
      sql: `select article_id from article_tags where tag_id in (${placeholders}) order by article_id limit 1 offset ?`,
      params: [...tagIds, offset],
    });
    return rows.length > 0;
  }

  /**
   * Whether the bounded SQL fast path may serve this request. It only handles the
   * common public shapes - unfiltered or source/jurisdiction/type/language/range
   * - for the first (bounded) pages, and only when no tag/ids/includeUnpublished
   * complexity or catalog V4 relation is involved. Anything else falls back to the
   * full in-JS composition so semantics are never approximated.
   *
   * A query-only `q` is deliberately not a candidate predicate on this D1 list
   * reader: search is the separate `/search` surface, and the crawlable list
   * never ran a text filter here. It therefore must not force the full-corpus
   * composition either. The bounded window reads exactly the same unfiltered
   * rows (same eligibility, order, overlay and approximate count policy) while
   * an explicit exact count still falls back to the legacy composition.
   */
  function fastListEligible(filters: ArticleListFilters, countMode: string): boolean {
    if (!dependencies.fastList) return false;
    if (filters.includeUnpublished) return false;
    if (filters.tag) return false;
    if (filters.ids) return false;
    if (countMode !== "none") return false;
    if (catalogSourceOnlyEnabled()) return false;
    return true;
  }

  /**
   * The public eligibility predicate, authored from the same P3 anchor checks as
   * `p3PublishedArticleIds`: a published P3 row is public when no published
   * catalog correction exists, or when its `enrichment_full` snapshot points at
   * the current catalog anchor and matches the authoritative source hash. The
   * article must also be summarized, not catalog-stale, and textually
   * publishable. The textual predicate is read from the materialized
   * `articles.collection_publishable` column (migration 0013/0014) instead of
   * re-parsing `source_metadata` JSON for every scanned row.
   */
  const FAST_FROM = `from articles a indexed by articles_public_list_idx`;
  const FAST_WHERE = `a.status = 'summarized'
      and a.catalog_ai_stale_v4 = 0
      and a.collection_publishable = 1
      and exists (
        select 1 from article_publications_p3 p
        where p.article_id = a.id and p.state = 'published'
      )
      and not exists (
        select 1
        from case_catalog_publications_v1 c
        join article_publications_p3 p2 on p2.article_id = c.article_id and p2.state = 'published'
        join article_content_versions_p3 v on v.id = p2.version_id and v.article_id = c.article_id
        left join article_content_versions_p3 anchor on anchor.id = c.source_anchor_version_id
        where c.article_id = a.id and c.state = 'published'
          and not (
            coalesce(v.version_role, '') = 'enrichment_full'
            and coalesce(v.source_anchor_version_id, '') = c.source_anchor_version_id
            and coalesce(anchor.version_role, '') = 'authoritative_source'
            and coalesce(anchor.source_content_hash, '') != ''
            and anchor.source_content_hash = v.enrichment_source_content_hash
          )
      )`;

  /**
   * Set-based public sitemap candidate projection. It mirrors the exact catalog
   * correction used by `p3PublishedArticleIds` (a published P3 head is eligible
   * when no published catalog correction exists, or when its `enrichment_full`
   * snapshot points at the current catalog anchor and matches the authoritative
   * source hash) and the article predicates this method has always applied.
   *
   * Textual `publishable` is deliberately not pushed into this SQL: the immutable
   * generation overlay can replace `source_metadata`, and the caller keeps
   * filtering after that overlay exactly as before. The version lookup is lazy:
   * rows without a catalog correction never probe `article_content_versions_p3`,
   * and corrected rows must prove an anchored `enrichment_full` snapshot through
   * a correlated EXISTS instead of unconditional LEFT JOINs. A missing/foreign
   * version without a catalog correction stays visible exactly like the legacy
   * id-only composition.
   */
  const SITEMAP_FROM = `from article_publications_p3 p
      join articles a on a.id = p.article_id
      left join case_catalog_publications_v1 c on c.article_id = p.article_id and c.state = 'published'`;
  const SITEMAP_WHERE = `p.state = 'published'
      and a.status = 'summarized'
      and a.catalog_ai_stale_v4 = 0
      and (
        c.article_id is null
        or exists (
          select 1
          from article_content_versions_p3 v
          join article_content_versions_p3 anchor on anchor.id = c.source_anchor_version_id
          where v.id = p.version_id
            and v.article_id = p.article_id
            and v.version_role = 'enrichment_full'
            and v.source_anchor_version_id = c.source_anchor_version_id
            and anchor.version_role = 'authoritative_source'
            and anchor.source_content_hash is not null and anchor.source_content_hash != ''
            and v.enrichment_source_content_hash = anchor.source_content_hash
        )
      )`;
  /**
   * The guide needs counts only. One SQLite snapshot covers publication,
   * revision, metadata and tag inputs. Group legacy rows by source, keeping
   * one row per managed generation to verify its projection hash in JS.
   * No second read is needed to fence a separate version hydration step.
   */
  async function countGuideSources(sourceKeys: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map(sourceKeys.map(key => [key, 0]));
    if (!counts.size) return counts;
    const rows = await e2eRows(requireCore(dependencies), `
    SELECT a.source_key, COUNT(*) AS candidates,
    SUM(CASE WHEN m.article_id IS NOT NULL AND
      (m.status IS NOT 'verified' OR m.revision IS NOT m.applied_revision)
      THEN 1 ELSE 0 END) AS pending,
    -- SITEMAP_WHERE already proved enrichment_full and the anchor for
    -- catalog publications. Only non-catalog legacy freshness remains.
    SUM(CASE WHEN c.article_id IS NOT NULL OR (g.generation_id IS NULL AND m.article_id IS NULL) THEN 1
      WHEN EXISTS (SELECT 1 FROM article_content_versions_p3 v
        JOIN legacy_version_freshness_classifications_v4 f ON f.version_id=v.id
        WHERE v.id=p.version_id AND v.article_id=a.id AND v.version_role IS NULL AND f.freshness='current')
      THEN 1 ELSE 0 END) AS approved,
    g.generation_id, g.article_id, g.expected_version_id, g.expected_version_revision,
    g.expected_publication_id, g.expected_publication_revision, g.expected_publication_state,
    g.approval_snapshot_hash, g.policy_version, g.projection_input_hash, a.review_state,
    CASE WHEN g.generation_id IS NOT NULL AND ${JOINED_CURRENT_GENERATION_SQL}
      THEN 1 ELSE 0 END AS identity_current,
    CASE WHEN g.generation_id IS NOT NULL THEN ${GENERATION_TAG_SNAPSHOT_SQL} END AS tag_snapshot
    ${SITEMAP_FROM}
    LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=a.id
    LEFT JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.article_id=a.id
    LEFT JOIN search_metadata_repairs_v1 m ON g.generation_id IS NULL AND m.article_id=a.id
      AND (SELECT public_read_required FROM search_metadata_policy_v1 WHERE id=1)=1
    WHERE ${SITEMAP_WHERE} AND a.collection_publishable=1
      AND a.source_key IN (SELECT value FROM json_each(?))
      AND (json_type(a.source_metadata,'$.collection.publishable')='true'
        OR json_extract(a.source_metadata,'$.collection.publishable')='true')
    GROUP BY a.source_key, g.generation_id`, JSON.stringify([...counts.keys()]));
    const candidates = new Map<string, number>();
    for (const row of rows) {
      const key = String(row.source_key);
      const total = (candidates.get(key) ?? 0) + Number(row.candidates);
      if (total > maxRows) throw new D1ShadowTruncatedError("listArticles");
      candidates.set(key, total);
      if (Number(row.pending)) throw new Error("e2e.public_metadata_pending");
      if (row.generation_id != null &&
          (row.expected_publication_state !== "published" || !await generationInputCurrent(row))) continue;
      counts.set(key, (counts.get(key) ?? 0) + Number(row.approved));
    }
    return counts;
  }

  const SITEMAP_COLUMNS = [
    "id",
    "slug",
    "summarized_at",
    "fetched_at",
    "discovered_at",
    "status",
    "catalog_ai_stale_v4",
    "source_metadata",
  ] as const;

  function fastBasePredicates(filters: ArticleListFilters): { sql: string[]; params: unknown[] } {
    const sql: string[] = [];
    const params: unknown[] = [];
    if (filters.source) {
      sql.push("a.source_key = ?");
      params.push(filters.source);
    }
    if (filters.jurisdiction) {
      sql.push("a.jurisdiction = ?");
      params.push(filters.jurisdiction);
    }
    if (filters.type) {
      sql.push("a.content_type = ?");
      params.push(filters.type);
    }
    if (filters.language) {
      sql.push("a.original_language = ?");
      params.push(filters.language);
    }
    const startIso = rangeStartIso(filters.range);
    if (startIso) {
      sql.push("a.original_published_at >= ?");
      params.push(startIso);
    }
    return { sql, params };
  }

  /**
   * Bounded, low-row public list read. The authored SQL returns only a
   * page-sized window around the requested offset (with a small lookbehind and
   * lookahead), so the rows materialized and hydrated in JS stay O(pageSize)
   * even for deep pages. The overlay then trims the window; if it is exhausted
   * before a full page can be proven, the request falls back to the bounded
   * legacy composition. Returns null to signal a safe fallback.
   */
  async function tryListArticlesFast(
    binding: D1RuntimeDatabase,
    filters: ArticleListFilters,
    page: number,
    pageSize: number,
    lookahead = FAST_LIST_LOOKAHEAD,
  ): Promise<ArticleListResult | null> {
    const from = (page - 1) * pageSize;
    if (from > FAST_LIST_MAX_OFFSET) return null;

    const windowStart = Math.max(0, from - FAST_LIST_LOOKBEHIND);
    const relativeFrom = from - windowStart;
    const windowSize = relativeFrom + pageSize + lookahead + 1;
    const base = fastBasePredicates(filters);
    const whereParts = [FAST_WHERE, ...base.sql];
    const columns = LIST_COLUMNS.map((column) => `a.${column}`).join(", ");
    // Candidate selection orders by the article's published timestamp (nulls
    // last). Published versions copy that timestamp (verified: zero mismatches in
    // production), and `overlayPublicGenerationRows` restores the approved
    // version's fields before `compareListRows` sorts the bounded window.
    const order = "a.original_published_at desc nulls last, a.id asc";
    const sql = `select ${columns} ${FAST_FROM} where ${whereParts.join(" and ")} order by ${order} limit ? offset ?`;

    let rows: Record<string, unknown>[];
    try {
      rows = await runD1AuthoredRead({
        binding,
        table: requireTable("articles"),
        select: [...LIST_COLUMNS],
        sql,
        params: [...base.params, windowSize, windowStart],
      });
    } catch {
      return null;
    }
    if (rows.length > maxRows) return null;

    const approved = await overlayPublicGenerationRows(binding, rows, {
      jsonBatching: filters.jsonGuardBatching,
      versionProjection: "list",
    });
    approved.sort(compareListRows);

    if (lookahead === FAST_LIST_LOOKAHEAD && rows.length === windowSize &&
        approved.length <= relativeFrom + pageSize) {
      return tryListArticlesFast(binding, filters, page, pageSize, FAST_LIST_RECOVERY_LOOKAHEAD);
    }
    if (approved.length < relativeFrom + pageSize && rows.length >= windowSize) return null;

    const hasMore = approved.length > relativeFrom + pageSize;
    const pageRows = approved.slice(relativeFrom, relativeFrom + pageSize);
    const hydrated = await hydrateArticleTags(binding, pageRows);
    let items = hydrated.map((row) =>
      articleRowToItem(articleRowForSelect(row, "list"), { includeSummaryJson: false, includeDetailFields: false }),
    );
    if (filters.includeViewCounts !== false) items = await attachViewCounts(binding, items);

    // An empty window proves no rows at this offset, not that the corpus has
    // `from` rows. Never turn the requested offset into a lower-bound total.
    const minimumTotal = items.length === 0 ? 0 : from + items.length + (hasMore ? 1 : 0);
    return {
      items,
      pageInfo: { page, pageSize, total: minimumTotal, hasMore, totalIsExact: false },
    };
  }

  async function listArticles(filters: ArticleListFilters = {}): Promise<ArticleListResult> {
    const { page, pageSize } = normalizePagination(filters.page, filters.pageSize);
    const countMode = filters.count ?? "exact";
    const empty = (): ArticleListResult => ({
      items: [],
      pageInfo: { page, pageSize, total: 0, hasMore: false, totalIsExact: true },
    });

    if (filters.ids && filters.ids.length === 0) return empty();
    if (countMode === "planned" || countMode === "estimated") {
      throw new D1ArticleShadowSkipError("unsupported_count_mode", "listArticles");
    }
    if (filters.ids && filters.ids.length > maxRows) {
      throw new D1ArticleShadowSkipError("unbounded", "listArticles");
    }

    const binding = requireCore(dependencies);

    if (fastListEligible(filters, countMode)) {
      const fast = await tryListArticlesFast(binding, filters, page, pageSize);
      if (fast) return fast;
    }

    let taggedArticleIds: string[] | null = null;
    if (filters.tag) {
      taggedArticleIds = await tagCandidateArticleIds(binding, filters.tag);
      if (taggedArticleIds.length === 0) return empty();
    }

    const baseWhere: D1RuntimeReadPredicate[] = [];
    if (filters.source) baseWhere.push({ column: "source_key", value: filters.source });
    if (filters.jurisdiction) baseWhere.push({ column: "jurisdiction", value: filters.jurisdiction });
    if (filters.type) baseWhere.push({ column: "content_type", value: filters.type });
    if (filters.language) baseWhere.push({ column: "original_language", value: filters.language });
    const startIso = rangeStartIso(filters.range);
    if (startIso) baseWhere.push({ column: "original_published_at", op: "gte", value: startIso });
    const where: D1RuntimeReadPredicate[] = filters.includeUnpublished
      ? [...baseWhere]
      : [
          { column: "status", value: "summarized" },
          { column: "catalog_ai_stale_v4", value: 0 },
          // Materialized textual publishability (migration 0013/0014) replaces
          // the per-row `json_extract(source_metadata, ...)` filter that used to
          // run in JS over the bounded (maxRows) legacy read.
          { column: "collection_publishable", value: 1 },
          ...baseWhere,
        ];

    let constrainedArticleIds: string[] | null = null;
    if (taggedArticleIds) {
      const requested = filters.ids ? new Set(filters.ids) : null;
      constrainedArticleIds = taggedArticleIds.filter((id) => !requested || requested.has(id));
    } else if (filters.ids) {
      constrainedArticleIds = uniqueStrings(filters.ids);
    }
    if (constrainedArticleIds && constrainedArticleIds.length === 0) return empty();

    // A source-filtered exact/fallback read does not need to enumerate every
    // published head across all countries and then hydrate that corpus in
    // batches. Use the same exact publication/catalog eligibility relation as
    // the sitemap. The normal generation overlay and final count remain below.
    const sourceScoped = dependencies.fastList && !filters.includeUnpublished &&
      !catalogSourceOnlyEnabled() && Boolean(filters.source) && constrainedArticleIds === null;

    // Stable tag totals are defined before generation withholding. Keep only
    // the candidate sort keys, then load full list fields for this page.
    // Reuse the exact catalog and publication relation, including anchor checks.
    let scopedTotal: number | null = null;
    if (dependencies.fastList && !filters.includeUnpublished && !catalogSourceOnlyEnabled()
        && filters.stablePageBoundaries && filters.withholdUnverifiedMetadata
        && filters.tag && !filters.ids && countMode === "exact" && constrainedArticleIds) {
      const base = fastBasePredicates(filters);
      const keys = await runD1AuthoredRead({
        binding, table: requireTable("articles"), select: ["id", "original_published_at"],
        sql: `select a.id, a.original_published_at ${SITEMAP_FROM}
          where ${SITEMAP_WHERE} and a.collection_publishable = 1
          and a.id in (select value from json_each(?))
          ${base.sql.map(part => " and " + part).join("")} limit ?`,
        params: [JSON.stringify(constrainedArticleIds), ...base.params, maxRows + 1],
      }).catch(() => null);
      if (keys) {
        if (keys.length > maxRows) throw new D1ShadowTruncatedError("listArticles");
        scopedTotal = keys.length;
        const offset = (page - 1) * pageSize;
        constrainedArticleIds = keys.sort(compareListRows).slice(offset, offset + pageSize).map(row => String(row.id));
      }
    }

    // Keep all candidate IDs through the generation overlay. Fold catalog
    // and publication checks into a single indexed recommendation lookup.
    const relatedCards = Boolean(filters.relatedCardsOnly && filters.ids?.length &&
      !filters.includeUnpublished && !filters.tag && !baseWhere.length && countMode === "none");
    const cardRows = relatedCards && dependencies.fastList && constrainedArticleIds?.length &&
      constrainedArticleIds.length <= D1_IN_BATCH_SIZE
      ? await runD1AuthoredRead({
          binding, table: requireTable("articles"), select: [...LIST_COLUMNS],
          sql: `select ${LIST_COLUMNS.map(column => "a." + column).join(", ")}
            ${SITEMAP_FROM.replace("join articles a on", "join articles a indexed by articles_id_source_key_v4_key on")}
            where ${SITEMAP_WHERE} and a.collection_publishable=1
            and a.id in (${constrainedArticleIds.map(() => "?").join(",")}) limit ?`,
          params: [...constrainedArticleIds, maxRows + 1],
        }).catch(() => null)
      : null;
    if (!cardRows && !filters.includeUnpublished && !sourceScoped && scopedTotal === null) {
      const publishedIds = await p3PublishedArticleIds(binding, constrainedArticleIds ?? undefined);
      if (publishedIds.length === 0) return empty();
      constrainedArticleIds = publishedIds;
    }

    const sourceBase = sourceScoped ? fastBasePredicates(filters) : null;
    const rows = cardRows ?? (sourceBase
      ? await runD1AuthoredRead({
          binding, table: requireTable("articles"), select: [...LIST_COLUMNS],
          sql: `select ${LIST_COLUMNS.map(column => `a.${column}`).join(", ")} ${SITEMAP_FROM}
            where ${SITEMAP_WHERE} and a.collection_publishable = 1 and ${sourceBase.sql.join(" and ")}
            order by a.original_published_at desc nulls last, a.id asc limit ?`,
          params: [...sourceBase.params, maxRows + 1],
        })
      : constrainedArticleIds
      ? await readByInBatches(binding, "articles", "id", constrainedArticleIds, {
          select: [...LIST_COLUMNS],
          where,
          orderBy: LIST_ORDER,
          limit: maxRows + 1,
        })
      : await read(binding, "articles", {
          select: [...LIST_COLUMNS],
          where,
          orderBy: LIST_ORDER,
          limit: maxRows + 1,
        }));
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("listArticles");

    // Source-only Case Catalog rows are base `articles` rows that are not
    // summarized but are published through `case_catalog_publications_v1`. They
    // are only visible when both the P3 V4 read and the public Catalog switches
    // are on, and they never replace a legacy summarized row for the same id.
    let catalogRows: Record<string, unknown>[] = [];
    if (!filters.includeUnpublished && catalogSourceOnlyEnabled()) {
      const anchors = await publishedCatalogAnchors(binding);
      if (anchors.size > 0) {
        let candidateIds = [...anchors.keys()];
        if (constrainedArticleIds) {
          const allowed = new Set(constrainedArticleIds);
          candidateIds = candidateIds.filter((id) => allowed.has(id));
        }
        if (candidateIds.length > 0) {
          const rawCatalog = await readByInBatches(binding, "articles", "id", candidateIds, {
            select: [...LIST_COLUMNS, "cleaned_text"],
            where: baseWhere,
            orderBy: LIST_ORDER,
            limit: maxRows + 1,
          });
          if (rawCatalog.length > maxRows) throw new D1ShadowTruncatedError("listArticles");
          catalogRows = await annotateCatalogRows(binding, rawCatalog, anchors);
        }
      }
    }

    const legacyMatched = filters.includeUnpublished ? rows : rows.filter((row) => isTextuallyPublishable(row));
    const legacyIds = new Set(legacyMatched.map((row) => (typeof row.id === "string" ? row.id : "")));
    let matched = filters.includeUnpublished
      ? rows
      : [...legacyMatched, ...catalogRows.filter((row) => !legacyIds.has(typeof row.id === "string" ? row.id : ""))];
    const from = (page - 1) * pageSize;
    // Tag pages use a stable candidate boundary even when one published case
    // has a transient, unverified search-metadata repair. Withholding before
    // slicing shifts every later offset and can duplicate a neighboring case
    // across page links during concurrent incremental ingestion. Only page-
    // scoped, approved P3 immutable rows are hydrated below. Ordinary public
    // list, search and detail reads retain their original strict contract.
    const stableTagPage = !filters.includeUnpublished
      && filters.stablePageBoundaries === true
      && filters.withholdUnverifiedMetadata === true
      && Boolean(filters.tag)
      && countMode === "exact";
    const stableCandidateTotal = stableTagPage ? (scopedTotal ?? matched.length) : null;
    if (stableTagPage) {
      matched.sort(compareListRows);
      matched = await overlayPublicGenerationRows(
        binding,
        scopedTotal === null ? matched.slice(from, from + pageSize) : matched,
        { metadataPolicy: "omit-unverified", jsonBatching: filters.jsonGuardBatching, versionProjection: "list" },
      );
    } else if (!filters.includeUnpublished) {
      matched = await overlayPublicGenerationRows(
        binding,
        matched,
        {
          ...(filters.withholdUnverifiedMetadata ? { metadataPolicy: "omit-unverified" as const } : {}),
          versionProjection: "list",
          // Undefined keeps the existing global policy for every non-/list
          // caller; only the crawlable list explicitly opts in.
          jsonBatching: filters.jsonGuardBatching,
        },
      );
    }
    matched.sort(compareListRows);
    const pageRows = stableTagPage ? matched : matched.slice(from, from + pageSize);
    // These cards never render tag pills. Generation checks above still
    // read and authenticate the full ordered tag snapshot.
    const hydrated = relatedCards ? pageRows : await hydrateArticleTags(binding, pageRows);
    let items = hydrated.map((row) =>
      articleRowToItem(articleRowForSelect(row, "list"), { includeSummaryJson: false, includeDetailFields: false }),
    );
    if (filters.includeViewCounts !== false) items = await attachViewCounts(binding, items);

    const hasMore = from + pageSize < (stableCandidateTotal ?? matched.length);
    // See the fast path above: an empty page must not report its requested
    // offset as the lower-bound total, or pagination generates phantom links.
    const minimumTotal = items.length === 0 ? 0 : from + items.length + (hasMore ? 1 : 0);
    const total = stableCandidateTotal ?? (countMode === "exact" ? Math.max(matched.length, minimumTotal) : minimumTotal);
    return {
      items,
      pageInfo: { page, pageSize, total, hasMore, totalIsExact: countMode === "exact" },
    };
  }

  async function hydratePageTags(binding: D1RuntimeDatabase, row: Record<string, unknown>) {
    const links = await e2eRows(binding, `select l.confidence, ${TAG_COLUMNS.map(column => "t." + column).join(", ")}
      from article_tags l left join tags t on t.id = l.tag_id
      where l.article_id = ? order by l.tag_id asc limit ?`, row.id, maxRows + 1);
    if (links.length > maxRows) throw new D1ShadowTruncatedError("hydrateArticleTags");
    const article_tags = links.flatMap(({ confidence, ...tag }) =>
      typeof tag.id === "string" ? [{ confidence: confidenceValue(confidence), tags: tag }] : []);
    return { ...row, article_tags };
  }

  async function getArticleBySelect(
    slug: string,
    select: ArticleReadSelect,
    options: ArticleReadOptions = {},
  ): Promise<ArticleDetail | null> {
    const binding = requireCore(dependencies);
    const columns = select === "detail" ? DETAIL_COLUMNS : select === "page" ? PAGE_COLUMNS : LIST_COLUMNS;
    const publicWhere: D1RuntimeReadPredicate[] = options.includeUnpublished
      ? []
      : [
          { column: "status", value: "summarized" },
          { column: "catalog_ai_stale_v4", value: 0 },
        ];
    // Reuse the public sitemap's publication, anchor and source-hash checks
    // in the slug lookup. Generation freshness is still fenced below.
    const joinedPage = select === "page" && dependencies.fastList && !options.includeUnpublished && !catalogSourceOnlyEnabled();
    const rows = joinedPage
      ? await runD1AuthoredRead({
          binding, table: requireTable("articles"), select: [...columns],
          sql: `select ${columns.map(column => "a." + column).join(", ")} ${SITEMAP_FROM}
            where ${SITEMAP_WHERE} and a.slug = ? limit 1`,
          params: [slug],
        })
      : await read(binding, "articles", {
          select: [...columns],
          where: [{ column: "slug", value: slug }, ...publicWhere],
          limit: 1,
        });
    let row = rows[0];
    let catalogDerived = false;
    if (!row && !options.includeUnpublished && catalogSourceOnlyEnabled()) {
      const candidateRows = await read(binding, "articles", {
        select: [...columns, "cleaned_text"],
        where: [{ column: "slug", value: slug }],
        limit: 1,
      });
      const candidate = candidateRows[0];
      if (candidate && typeof candidate.id === "string") {
        const anchors = await publishedCatalogAnchors(binding);
        if (anchors.has(candidate.id)) {
          const annotated = await annotateCatalogRows(binding, [candidate], anchors);
          row = annotated[0];
          catalogDerived = true;
        }
      }
    }
    if (!row) return null;
    if (!options.includeUnpublished && !catalogDerived) {
      if (typeof row.id !== "string") return null;
      if (!joinedPage && (await p3PublishedArticleIds(binding, [row.id])).length === 0) return null;
      if (!isTextuallyPublishable(row)) return null;
      if (row.source_metadata !== undefined && !isPublishableListItem(row as unknown as SupabaseArticleRow)) return null;
    }
    const hydrated: Record<string, unknown>[] = joinedPage
      ? [await hydratePageTags(binding, row)]
      : await hydrateArticleTags(binding, [row]);
    if (!options.includeUnpublished) {
      const approved=await overlayPublicGenerationRows(binding,hydrated,
        select === "page" && !catalogDerived ? { versionProjection: "page" } : {});
      if (!approved.length) return null;
      hydrated[0]=approved[0];
    }
    return articleRowToItem(articleRowForSelect(hydrated[0], select), articleMappingOptions(select));
  }

  async function getArticleSourceTextBySlug(
    slug: string,
    options: ArticleReadOptions = {},
  ): Promise<ArticleSourceTextRecord | null> {
    const binding = requireCore(dependencies);
    const publicWhere: D1RuntimeReadPredicate[] = options.includeUnpublished
      ? []
      : [
          { column: "status", value: "summarized" },
          { column: "catalog_ai_stale_v4", value: 0 },
        ];
    const rows = await read(binding, "articles", {
      select: [...SOURCE_TEXT_COLUMNS],
      where: [{ column: "slug", value: slug }, ...publicWhere],
      limit: 1,
    });
    let row = rows[0];
    let catalogDerived = false;
    if (!row && !options.includeUnpublished && catalogSourceOnlyEnabled()) {
      const candidateRows = await read(binding, "articles", {
        select: ["id", ...SOURCE_TEXT_COLUMNS],
        where: [{ column: "slug", value: slug }],
        limit: 1,
      });
      const candidate = candidateRows[0];
      if (candidate && typeof candidate.id === "string") {
        const anchors = await publishedCatalogAnchors(binding);
        if (anchors.has(candidate.id)) {
          const annotated = await annotateCatalogRows(binding, [candidate], anchors);
          row = annotated[0];
          catalogDerived = true;
        }
      }
    }
    if (!row) return null;
    if (!options.includeUnpublished && !catalogDerived) {
      if (typeof row.id !== "string" || (await p3PublishedArticleIds(binding, [row.id])).length === 0) return null;
      if (!isTextuallyPublishable(row)) return null;
      if (row.source_metadata !== undefined && !isPublishableListItem(row as unknown as SupabaseArticleRow)) return null;
    }
    if (!options.includeUnpublished) {
      const approved=await overlayPublicGenerationRows(binding,[row]);
      if (!approved.length) return null;
      row=approved[0];
    }
    return {
      slug: typeof row.slug === "string" ? row.slug : slug,
      sourceKey: (row.source_key as string | null | undefined) ?? null,
      sourceMetadata: (asRecord(row.source_metadata) as unknown as Record<string, unknown> | null) ?? null,
      officialUrl: (row.original_url as string | null | undefined) ?? null,
      cleanedText: (row.cleaned_text as string | null | undefined) ?? null,
      contentHash: (row.content_hash as string | null | undefined) ?? null,
    };
  }

  /**
   * One bounded candidate read for the public sitemap. The published-head read
   * preserves the legacy `maxRows` overflow failure before any article row is
   * considered; the authored JOIN then returns the same article projection the
   * per-80-id loop used to hydrate. An overflow past `maxRows` is still a typed
   * fail-closed error, never a truncated sitemap.
   */
  async function readPublicSitemapCandidatesFast(binding: D1RuntimeDatabase) {
    const publishedHeads = await read(binding, "article_publications_p3", {
      select: ["article_id"],
      where: [{ column: "state", value: "published" }],
      limit: maxRows + 1,
    });
    if (publishedHeads.length > maxRows) throw new D1ShadowTruncatedError("listPublicSitemapArticles");
    if (publishedHeads.length === 0) return [];
    const columns = SITEMAP_COLUMNS.map((column) => `a.${column}`).join(", ");
    const sql = `select ${columns} ${SITEMAP_FROM} where ${SITEMAP_WHERE} order by a.original_published_at desc nulls last, a.id asc limit ?`;
    const rows = await runD1AuthoredRead({
      binding,
      table: requireTable("articles"),
      select: [...SITEMAP_COLUMNS],
      sql,
      params: [maxRows + 1],
    });
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("listPublicSitemapArticles");
    return rows;
  }

  async function listPublicSitemapArticles(): Promise<SitemapArticleEntry[]> {
    const binding = requireCore(dependencies);
    let rows: Record<string, unknown>[];
    if (dependencies.fastSitemap) {
      rows = await readPublicSitemapCandidatesFast(binding);
    } else {
      const publishedIds = await p3PublishedArticleIds(binding);
      if (publishedIds.length === 0) return [];
      rows = await readByInBatches(binding, "articles", "id", publishedIds, {
        select: ["id", "slug", "summarized_at", "fetched_at", "discovered_at", "status", "catalog_ai_stale_v4", "source_metadata"],
        where: [
          { column: "status", value: "summarized" },
          { column: "catalog_ai_stale_v4", value: 0 },
        ],
        orderBy: LIST_ORDER,
        limit: maxRows + 1,
      });
    }
    if (rows.length === 0) return [];
    if (rows.length > maxRows) throw new D1ShadowTruncatedError("listPublicSitemapArticles");
    // The sitemap-specific overlay omits rows with unverified or concurrently
    // changing metadata while preserving the strict behavior for other readers.
    return (await overlayPublicGenerationRows(binding,rows,{ jsonBatching: dependencies.sitemapJsonGuard, versionProjection: "sitemap" })).filter((row) => isTextuallyPublishable(row)).flatMap((row) => {
      if (typeof row.slug !== "string" || row.slug.length === 0) return [];
      const lastModified =
        (row.summarized_at as string | null | undefined) ||
        (row.fetched_at as string | null | undefined) ||
        (row.discovered_at as string | null | undefined) ||
        null;
      return [{ slug: row.slug, lastModified }];
    });
  }

  async function listTopViewedArticles(
    limit = 5,
    filters: TopViewedArticleFilters = {},
  ): Promise<ArticleListItem[]> {
    const binding = requireCore(dependencies);
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 20) : 5;
    const fallback = async () => (await listArticles({ ...filters, pageSize: safeLimit, count: "none" })).items;

    if (filters.tag) return fallback();

    const viewLimit = Math.max(safeLimit * 4, safeLimit);
    const readLimit = maxRows + 1;
    let viewRows: Record<string, unknown>[];
    try {
      // `view_count` is decimal TEXT in D1, so ordering is done numerically in
      // JS over the bounded full scan rather than lexicographically in SQL.
      viewRows = await read(binding, "article_view_counts", {
        select: ["article_slug", "view_count"],
        orderBy: [],
        limit: readLimit,
      });
    } catch (error) {
      if (error instanceof D1ShadowTruncatedError) throw error;
      return fallback();
    }
    if (viewRows.length > maxRows) throw new D1ShadowTruncatedError("listTopViewedArticles");

    const ranked = viewRows
      .filter((row) => typeof row.article_slug === "string" && row.article_slug.length > 0)
      .map((row) => ({ slug: String(row.article_slug), viewCount: Number(row.view_count ?? 0) }))
      .sort((left, right) => right.viewCount - left.viewCount);
    if (ranked.length === 0) return fallback();

    if (ranked.length > safeLimit && ranked[safeLimit].viewCount === ranked[safeLimit - 1].viewCount) {
      throw new D1ArticleShadowSkipError("ambiguous_ranking", "listTopViewedArticles");
    }

    const probe = ranked.slice(0, viewLimit);
    const slugs = uniqueStrings(probe.map((entry) => entry.slug));
    const viewCountBySlug = new Map(probe.map((entry) => [entry.slug, entry.viewCount]));

    const where: D1RuntimeReadPredicate[] = [
      { column: "status", value: "summarized" },
      { column: "catalog_ai_stale_v4", value: 0 },
      { column: "slug", op: "in", value: slugs },
    ];
    if (filters.source) where.push({ column: "source_key", value: filters.source });
    if (filters.jurisdiction) where.push({ column: "jurisdiction", value: filters.jurisdiction });
    if (filters.type) where.push({ column: "content_type", value: filters.type });
    if (filters.language) where.push({ column: "original_language", value: filters.language });
    const startIso = rangeStartIso(filters.range);
    if (startIso) where.push({ column: "original_published_at", op: "gte", value: startIso });

    const articleRows = await read(binding, "articles", {
      select: [...LIST_COLUMNS],
      where,
      limit: Math.min(slugs.length + 1, maxRows + 1),
    });
    if (articleRows.length > slugs.length || articleRows.length > maxRows) {
      throw new D1ShadowTruncatedError("listTopViewedArticles");
    }
    const p3Published = new Set(await p3PublishedArticleIds(binding, uniqueStrings(articleRows.map((row) => row.id))));
    const publishable = articleRows.filter((row) => typeof row.id === "string" && p3Published.has(row.id) && isTextuallyPublishable(row));
    if (publishable.length === 0) return fallback();

    const hydrated = await overlayPublicGenerationRows(binding,await hydrateArticleTags(binding, publishable));
    const order = new Map(slugs.map((slug, index) => [slug, index]));
    return hydrated
      .map((row) => ({
        ...articleRowToItem(articleRowForSelect(row, "list"), { includeSummaryJson: false, includeDetailFields: false }),
        viewCount: viewCountBySlug.get(String(row.slug)) ?? 0,
      }))
      .sort((left, right) => (order.get(left.slug) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.slug) ?? Number.MAX_SAFE_INTEGER))
      .slice(0, safeLimit);
  }

  async function listRelatedArticleIds(tagId: string, options: RelatedArticleIdsOptions): Promise<string[]> {
    const binding = requireCore(dependencies);
    const limit = options?.limit;
    if (!Number.isInteger(limit) || (limit as number) <= 0) {
      throw new D1ArticleShadowSkipError("unbounded", "listRelatedArticleIds");
    }
    if ((limit as number) > maxRows) {
      throw new D1ArticleShadowSkipError("limit_exceeds_max_rows", "listRelatedArticleIds");
    }
    const rows = await read(binding, "article_tags", {
      select: ["article_id"],
      where: [
        { column: "tag_id", value: tagId },
        { column: "article_id", op: "neq", value: options.excludeArticleId ?? "" },
      ],
      orderBy: ["article_id", "tag_id"],
      limit: limit as number,
    });
    return uniqueStrings(rows.map((row) => row.article_id));
  }

  return {
    listArticles,
    countGuideSources,
    listPublicSitemapArticles,
    listTopViewedArticles,
    listRelatedArticleIds,
    tagHasMembershipAtOffset: (tag: string, offset: number) =>
      tagHasMembershipAtOffset(requireCore(dependencies), tag, offset),
    getArticleBySelect,
    getArticleSourceTextBySlug,
  };
}
