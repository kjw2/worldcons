import { getRuntimeD1Binding } from "@/lib/cloudflare/d1/runtime-binding";
import { assertPublicSearchFreshness } from "@/lib/cloudflare/e2e/public-freshness";
import { createTextEmbedding } from "@/lib/ai/embeddings";
import { guardedQueryEmbedding, type QueryEmbeddingDegradationReason } from "@/lib/ai/embedding-query-gate";
import { isCloudflareWorkerRuntime } from "@/lib/runtime/platform";
import { listArticles } from "@/lib/db/queries";
import type { ArticleListFilters, ArticleListResult } from "@/lib/db/types";
import { observeArticlePublicationReadDecision } from "@/lib/article-publication/read-compatibility";
import { publicProjectionReadsEnabled } from "@/lib/article-publication/public-read-authority";
import { exactCaseSearch } from "@/lib/search/exact-case";
import { normalizeEcliQuery } from "@/lib/search/ecli";
import { rankedSearchPage, type RankedSearchPage } from "@/lib/search/ranked-page";
import { caseCatalogSearchEnabled } from "@/lib/case-catalog/flags";
import { catalogCaseSearch } from "@/lib/search/case-catalog";
import { legalSearchRelevanceScore } from "@/lib/search/legal-relevance";
import { searchRepository } from "@/lib/search/repository";

interface MatchArticleRow {
  article_id: string;
  similarity?: number;
}

interface VectorArticleRow {
  id: string;
  embedding: number[] | string | null;
}

interface FullTextRankRow {
  article_id?: string;
  relevance_score?: number;
}

const MAX_RANKED_LOOKUP_BATCH_SIZE = 100;
const D1_RANKED_MATERIALIZE_BATCH_SIZE = 80;
const RECIPROCAL_RANK_FUSION_K = 60;

export function rankedSearchWindow(filters: Pick<ArticleListFilters, "page" | "pageSize">, minimum = 0) {
  const page = Number.isFinite(filters.page) && (filters.page ?? 0) > 0 ? Math.floor(filters.page ?? 1) : 1;
  const pageSize = Number.isFinite(filters.pageSize) && (filters.pageSize ?? 0) > 0
    ? Math.min(Math.floor(filters.pageSize ?? 20), MAX_RANKED_LOOKUP_BATCH_SIZE)
    : 20;
  return Math.min(Math.max((page + 1) * pageSize, minimum, pageSize), MAX_RANKED_LOOKUP_BATCH_SIZE);
}

export function rankedLookupFilters(filters: ArticleListFilters, ids: string[]): ArticleListFilters {
  return {
    ...filters,
    ids,
    q: undefined,
    page: 1,
    pageSize: Math.min(Math.max(ids.length, 1), MAX_RANKED_LOOKUP_BATCH_SIZE),
    count: "none",
  };
}

export function paginateRankedArticleItems(
  items: ArticleListResult["items"],
  filters: Pick<ArticleListFilters, "page" | "pageSize">,
): ArticleListResult {
  const page = Number.isFinite(filters.page) && (filters.page ?? 0) > 0 ? Math.floor(filters.page ?? 1) : 1;
  const pageSize = Number.isFinite(filters.pageSize) && (filters.pageSize ?? 0) > 0
    ? Math.min(Math.floor(filters.pageSize ?? 20), MAX_RANKED_LOOKUP_BATCH_SIZE)
    : 20;
  const start = (page - 1) * pageSize;
  const end = start + pageSize;

  return {
    items: items.slice(start, end),
    pageInfo: {
      page,
      pageSize,
      total: items.length,
      hasMore: end < items.length,
      totalIsExact: false,
    },
  };
}

function reorderByIds(result: ArticleListResult, ids: string[]) {
  const order = new Map(ids.map((id, index) => [id, index]));
  return {
    ...result,
    items: [...result.items].sort((a, b) => (order.get(a.id ?? "") ?? 9999) - (order.get(b.id ?? "") ?? 9999)),
  };
}

function parseVector(value: VectorArticleRow["embedding"]) {
  if (Array.isArray(value)) return value;
  if (!value) return null;

  return value
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isFinite(item));
}

function cosineSimilarity(a: number[], b: number[]) {
  let dot = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;
  const length = Math.min(a.length, b.length);

  for (let index = 0; index < length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    dot += left * right;
    magnitudeA += left * left;
    magnitudeB += right * right;
  }

  if (!magnitudeA || !magnitudeB) return 0;
  return dot / (Math.sqrt(magnitudeA) * Math.sqrt(magnitudeB));
}

async function rankedItemsByIds(filters: ArticleListFilters, ids: string[]) {
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const batches: string[][] = [];
  for (let index = 0; index < uniqueIds.length; index += D1_RANKED_MATERIALIZE_BATCH_SIZE) {
    batches.push(uniqueIds.slice(index, index + D1_RANKED_MATERIALIZE_BATCH_SIZE));
  }

  const results = await Promise.all(
    batches.map((batch) => listArticles(rankedLookupFilters(filters, batch))),
  );
  const combined: ArticleListResult = {
    items: results.flatMap((result) => result.items),
    pageInfo: { page: 1, pageSize: uniqueIds.length, total: uniqueIds.length },
  };
  if (!filters.includeUnpublished) {
    const core = getRuntimeD1Binding("worldcons_core"), search = getRuntimeD1Binding("worldcons_search");
    if (!core || !search) throw new Error("e2e.public_search_unavailable");
    await assertPublicSearchFreshness(core, search, combined.items.map(item => item.id).filter((id): id is string => Boolean(id)));
  }
  return reorderByIds(combined, uniqueIds).items;
}

async function reorderAndPage(filters: ArticleListFilters, ids: string[]) {
  const ordered = await rankedItemsByIds(filters, ids);
  return paginateRankedArticleItems(ordered, filters);
}

async function materializeRankedPage(filters: ArticleListFilters, page: RankedSearchPage): Promise<ArticleListResult> {
  if (page.ids.length === 0) return { items: [], pageInfo: page.pageInfo, retrievalMode: page.retrievalMode };
  const items = await rankedItemsByIds(
    { ...filters, page: 1, pageSize: Math.min(page.ids.length, MAX_RANKED_LOOKUP_BATCH_SIZE) },
    page.ids,
  );
  return { items, pageInfo: page.pageInfo, retrievalMode: page.retrievalMode };
}

async function rankedFullTextCandidates(filters: ArticleListFilters): Promise<ArticleListResult> {
  const page = filters.page ?? 1;
  const pageSize = Math.min(Math.max(filters.pageSize ?? 20, 1), MAX_RANKED_LOOKUP_BATCH_SIZE);
  if (!filters.q || filters.includeUnpublished || filters.ids) {
    return listArticles(filters);
  }

  const databasePage = await rankedSearchPage(filters, "fulltext", null);
  if (databasePage) return materializeRankedPage(filters, databasePage);
  if (normalizeEcliQuery(filters.q)) throw new Error("e2e.public_search_unavailable");

  if (filters.tag || !publicProjectionReadsEnabled()) return listArticles(filters);

  const data = await searchRepository().fullTextRankedIdsRpc({
    query: filters.q,
    limit: pageSize,
    source: filters.source ?? null,
    jurisdiction: filters.jurisdiction ?? null,
    contentType: filters.type ?? null,
    language: filters.language ?? null,
    range: filters.range ?? "latest",
  });
  if (!data) return listArticles(filters);

  const ids = (data as FullTextRankRow[])
    .map((row) => row.article_id)
    .filter((id): id is string => Boolean(id));
  if (ids.length === 0) {
    return {
      items: [],
      pageInfo: { page, pageSize, total: 0, hasMore: false, totalIsExact: false },
    };
  }

  const items = await rankedItemsByIds(filters, ids);
  return {
    items,
    pageInfo: {
      page,
      pageSize,
      total: items.length,
      hasMore: items.length >= pageSize,
      totalIsExact: false,
    },
  };
}

export async function fullTextSearch(filters: ArticleListFilters): Promise<ArticleListResult> {
  if (caseCatalogSearchEnabled()) {
    return catalogCaseSearch(filters);
  }
  return rankedFullTextCandidates(filters);
}

function queryEmbedding(query:string) {
  return guardedQueryEmbedding({core:getRuntimeD1Binding("worldcons_core"),requireGate:isCloudflareWorkerRuntime(),generate:()=>createTextEmbedding(query)});
}

async function vectorFallback(filters:ArticleListFilters,reason:QueryEmbeddingDegradationReason):Promise<ArticleListResult> {
  // A missing query vector is an availability issue, not a valid semantic
  // result. Use the authoritative ranked lexical path and label it explicitly.
  const page=await rankedSearchPage(filters,"fulltext",null);
  if(page)return {...await materializeRankedPage(filters,page),degradationReason:reason};
  if(isCloudflareWorkerRuntime())throw new Error("e2e.public_search_unavailable");
  return {...await rankedFullTextCandidates(filters),degradationReason:reason};
}

async function localSemanticSearch(filters: ArticleListFilters, embedding: number[], matchCount: number) {
  if (filters.tag) {
    return listArticles(filters);
  }

  const data = await searchRepository().findSemanticEmbeddingRows({
    matchCount,
    source: filters.source ?? null,
    jurisdiction: filters.jurisdiction ?? null,
    contentType: filters.type ?? null,
    language: filters.language ?? null,
    range: filters.range,
  });
  if (!data) {
    return listArticles(filters);
  }

  const ids = (data as VectorArticleRow[])
    .map((row) => {
      const vector = parseVector(row.embedding);
      return vector && vector.length ? { id: row.id, score: cosineSimilarity(embedding, vector) } : null;
    })
    .filter((row): row is { id: string; score: number } => Boolean(row))
    .sort((a, b) => b.score - a.score)
    .slice(0, matchCount)
    .map((row) => row.id);

  if (ids.length === 0) {
    return { items: [], pageInfo: { page: filters.page ?? 1, pageSize: filters.pageSize ?? 20, total: 0 } };
  }

  return reorderAndPage(filters, ids);
}

export async function semanticSearch(filters: ArticleListFilters): Promise<ArticleListResult> {
  observeArticlePublicationReadDecision("vector_search");
  if (!filters.q) {
    return listArticles(filters);
  }
  if (normalizeEcliQuery(filters.q)) return rankedFullTextCandidates(filters);

  const exact = await exactCaseSearch(filters);
  if (exact.items.length > 0) return {...exact,retrievalMode:"exact-case"};

  const repository = searchRepository();
  if (!repository.isConfigured()) {
    if(isCloudflareWorkerRuntime())throw new Error("e2e.public_search_unavailable");
    return listArticles(filters);
  }

  const result=await queryEmbedding(filters.q);
  if(!result.embedding)return vectorFallback(filters,result.reason);
  return semanticSearchWithEmbedding(filters,result.embedding);
}

async function semanticSearchWithEmbedding(filters:ArticleListFilters,embedding:number[]):Promise<ArticleListResult>{
  const repository=searchRepository();
  const databasePage = await rankedSearchPage(filters, "semantic", embedding);
  if (databasePage) return materializeRankedPage(filters, databasePage);
  if(isCloudflareWorkerRuntime())throw new Error("e2e.public_search_unavailable");

  const page = filters.page ?? 1;
  const pageSize = filters.pageSize ?? 20;
  const matchCount = Math.min(Math.max(page * pageSize * 3, 20), 200);
  const data = await repository.vectorMatchRpc({
    embedding,
    matchCount,
    source: filters.source ?? null,
    jurisdiction: filters.jurisdiction ?? null,
    contentType: filters.type ?? null,
    language: filters.language ?? null,
  });

  if (!data) {
    return localSemanticSearch(filters, embedding, matchCount);
  }

  const ids = (data as MatchArticleRow[]).map((row) => row.article_id).filter(Boolean);
  if (ids.length === 0) {
    return { items: [], pageInfo: { page: filters.page ?? 1, pageSize, total: 0 } };
  }

  return reorderAndPage(filters, ids);
}

export async function hybridSearch(
  filters: ArticleListFilters,
  options: { useCatalog?: boolean } = {},
): Promise<ArticleListResult> {
  if (options.useCatalog !== false && caseCatalogSearchEnabled()) {
    return catalogCaseSearch(filters);
  }
  if (!filters.q) {
    return listArticles(filters);
  }
  if (normalizeEcliQuery(filters.q)) return rankedFullTextCandidates(filters);

  const exact = await exactCaseSearch(filters);
  if (exact.items.length > 0) {
    return {...exact,retrievalMode:"exact-case"};
  }

  const result=await queryEmbedding(filters.q);
  if(!result.embedding)return vectorFallback(filters,result.reason);
  const embedding=result.embedding;
  const databasePage = await rankedSearchPage(filters, "hybrid", embedding);
  if (databasePage) return materializeRankedPage(filters, databasePage);
  if(isCloudflareWorkerRuntime())throw new Error("e2e.public_search_unavailable");

  const windowSize = rankedSearchWindow(filters, 50);
  const candidateFilters = { ...filters, page: 1, pageSize: windowSize };
  const [fulltext, semantic] = await Promise.all([
    rankedFullTextCandidates(candidateFilters),
    semanticSearchWithEmbedding(candidateFilters,embedding),
  ]);
  const fused = fuseHybridArticleItems(filters.q, fulltext.items, semantic.items);
  return paginateRankedArticleItems(fused, filters);
}

function normalizeTitleForExactMatch(value?: string | null) {
  return value?.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("ko-KR") ?? "";
}

function isExactTitleMatch(query: string, item: ArticleListResult["items"][number]) {
  const normalizedQuery = normalizeTitleForExactMatch(query);
  if (!normalizedQuery) return false;
  return [item.koreanTitle, item.originalTitle]
    .map((value) => normalizeTitleForExactMatch(value))
    .some((value) => value === normalizedQuery);
}

function publishedTimestamp(item: ArticleListResult["items"][number]) {
  const value = Date.parse(item.originalPublishedAt ?? "");
  return Number.isFinite(value) ? value : 0;
}

export function fuseHybridArticleItems(
  query: string,
  fulltext: ArticleListResult["items"],
  semantic: ArticleListResult["items"],
): ArticleListResult["items"] {
  const entries = new Map<string, {
    item: ArticleListResult["items"][number];
    score: number;
    exactTitle: boolean;
    legalRelevance: number;
  }>();

  for (const group of [fulltext, semantic]) {
    const seenInGroup = new Set<string>();
    group.forEach((item, index) => {
      const key = item.id ?? item.slug;
      if (seenInGroup.has(key)) return;
      seenInGroup.add(key);
      const current = entries.get(key) ?? {
        item,
        score: 0,
        exactTitle: isExactTitleMatch(query, item),
        legalRelevance: legalSearchRelevanceScore(query, item),
      };
      current.score += 1 / (RECIPROCAL_RANK_FUSION_K + index + 1);
      current.exactTitle = current.exactTitle || isExactTitleMatch(query, item);
      entries.set(key, current);
    });
  }

  return [...entries.values()]
    .sort((left, right) => {
      if (left.exactTitle !== right.exactTitle) return left.exactTitle ? -1 : 1;
      const scoreDelta = right.score - left.score;
      if (Math.abs(scoreDelta) > Number.EPSILON) return scoreDelta;
      const relevanceDelta = right.legalRelevance - left.legalRelevance;
      if (relevanceDelta !== 0) return relevanceDelta;
      const dateDelta = publishedTimestamp(right.item) - publishedTimestamp(left.item);
      if (dateDelta !== 0) return dateDelta;
      return (left.item.id ?? left.item.slug).localeCompare(right.item.id ?? right.item.slug);
    })
    .map((entry) => entry.item);
}

export function mergeRankedArticleItems(
  ...groups: ArticleListResult["items"][]
): ArticleListResult["items"] {
  const seen = new Set<string>();
  return groups.flat().filter((item) => {
    const key = item.id ?? item.slug;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
