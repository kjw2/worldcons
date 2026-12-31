import type { Metadata } from "next";
import { unstable_cache } from "next/cache";
import { headers } from "next/headers";
import { after } from "next/server";
import Link from "next/link";
import { FilterBar } from "@/components/filter-bar";
import { InfiniteArticleFeed } from "@/components/infinite-article-feed";
import { chipClassName } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/empty-state";
import { PageShell } from "@/components/ui/page-shell";
import { recordSearchEvent, recordSiteEvent } from "@/lib/analytics/events";
import { PUBLIC_TAGS_CACHE_TAG } from "@/lib/public-content-cache";
import { listArticles, listGlossaryTerms, listSources, listTags } from "@/lib/db/queries";
import { glossarySourceLanguageLabel } from "@/lib/glossary/languages";
import { hybridSearch, semanticSearch } from "@/lib/search/vector";
import { displayContentTypeLabel } from "@/lib/ui/content-type-labels";
import { displayJurisdictionLabel, displaySourceLabel } from "@/lib/ui/source-labels";
import { articleFiltersFromSearchParams, getSearchParam, resolveSearchParams, type SearchParams } from "@/lib/utils/search-params";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "검색",
  description: "세계 헌법재판 뉴스와 판례를 검색합니다.",
  robots: { index: false, follow: true },
};

const modeOptions = [
  { value: "hybrid", label: "혼합 검색" },
  { value: "fulltext", label: "정확히 찾기" },
  { value: "semantic", label: "의미로 찾기" },
] as const;

const recommendedQueries = ["표현의 자유", "선거", "평등권", "QPC", "First Amendment", "비례원칙"];

// FilterBar renders at most the first 30 tags. Loading the entire tag table on
// each uncached search render amplified D1 reads without changing the UI.
// Cache ONLY public reference metadata, never protected article/generation rows.
const getSearchFilterTags = unstable_cache(
  async () => listTags({ sort: "count", limit: 30 }),
  ["search-public-filter-tags-v1"],
  { revalidate: 300, tags: [PUBLIC_TAGS_CACHE_TAG] },
);

function matchingGlossaryTerms(terms: Awaited<ReturnType<typeof listGlossaryTerms>>, q?: string) {
  if (!q) return [];
  const needles = q.toLowerCase().split(/\s+/).map((item) => item.trim()).filter(Boolean);
  if (needles.length === 0) return [];
  return terms
    .filter((term) => {
      const haystack = [term.term, term.koreanTerm, term.definition, term.jurisdiction, ...term.relatedTags].filter(Boolean).join(" ").toLowerCase();
      return needles.every((needle) => haystack.includes(needle));
    })
    .slice(0, 6);
}

function hrefWithParam(params: URLSearchParams, key: string, value?: string) {
  const next = new URLSearchParams(params);
  if (value) next.set(key, value);
  else next.delete(key);
  next.delete("page");
  const query = next.toString();
  return query ? `/search?${query}` : "/search";
}

function hrefWithoutParam(params: URLSearchParams, key: string) {
  return hrefWithParam(params, key);
}

export default async function SearchPage({ searchParams }: { searchParams?: Promise<SearchParams> }) {
  const paramsObject = await resolveSearchParams(searchParams);
  const q = getSearchParam(paramsObject, "q");
  const modeParam = getSearchParam(paramsObject, "mode");
  const mode = modeParam === "fulltext" || modeParam === "semantic" || modeParam === "hybrid" ? modeParam : "hybrid";
  // The common no-query landing page is served by the bounded public list read,
  // whose exact count is intentionally approximate (`totalIsExact:false`) exactly
  // like `/list`; requesting an exact count would force a full-corpus D1 scan for
  // no user-visible benefit. A real query keeps its exact/ranked semantics.
  const filters = {
    ...articleFiltersFromSearchParams(paramsObject),
    page: 1,
    pageSize: 9,
    count: q ? undefined : ("none" as const),
  };
  const params = new URLSearchParams();
  Object.entries(paramsObject).forEach(([key, value]) => {
    if (typeof value === "string" && value) params.set(key, value);
  });
  params.delete("page");
  params.delete("pageSize");
  // The glossary only feeds the related-term panel, which is empty for a blank
  // query. Skip the whole-table glossary read entirely on the common no-query
  // search landing page.
  const [articles, sources, tags, glossaryTerms] = await Promise.all([
    mode === "semantic" ? semanticSearch(filters) : mode === "hybrid" ? hybridSearch(filters) : listArticles(filters),
    listSources(),
    getSearchFilterTags(),
    q ? listGlossaryTerms() : Promise.resolve([]),
  ]);
  const relatedTerms = matchingGlossaryTerms(glossaryTerms, q);
  // Keep pagination in the same lexical mode if this initial page degraded.
  const feedParams=new URLSearchParams(params);
  if(articles.degradationReason)feedParams.set("mode","fulltext");
  const headerStore = await headers();
  // Analytics are non-critical D1 writes. Schedule them after the response is
  // sent so a slow ops-database write cannot inflate SEO page TTFB. The server
  // path still performs exactly one page_view and, only for a real query, one
  // search event, and it keeps the existing bot/prefetch suppression in
  // `recordSiteEvent`.
  after(async () => {
    await recordSiteEvent(
      {
        eventType: "page_view",
        path: "/search",
        resultCount: articles.pageInfo.total,
        metadata: {
          q,
          mode,
          source: filters.source,
          jurisdiction: filters.jurisdiction,
          tag: filters.tag,
          language: filters.language,
          type: filters.type,
        },
      },
      headerStore,
    );
    await recordSearchEvent({
      query: q,
      mode,
      resultCount: articles.pageInfo.total,
      headers: headerStore,
      metadata: {
        source: filters.source,
        jurisdiction: filters.jurisdiction,
        tag: filters.tag,
        language: filters.language,
        type: filters.type,
      },
    });
  });
  const sourceMap = new Map(sources.map((source) => [source.sourceKey, displaySourceLabel(source)]));
  const tagMap = new Map(tags.map((tag) => [tag.slug, tag.name]));
  const activeFilterChips = [
    q ? { key: "q", label: `검색어: ${q}` } : null,
    filters.jurisdiction ? { key: "jurisdiction", label: `국가: ${displayJurisdictionLabel(filters.jurisdiction)}` } : null,
    filters.source ? { key: "source", label: `기관: ${sourceMap.get(filters.source) ?? filters.source}` } : null,
    filters.type ? { key: "type", label: `유형: ${displayContentTypeLabel(filters.type)}` } : null,
    filters.tag ? { key: "tag", label: `태그: ${tagMap.get(filters.tag) ?? filters.tag}` } : null,
    filters.language ? { key: "language", label: `언어: ${filters.language}` } : null,
    mode !== "hybrid" ? { key: "mode", label: `검색 방식: ${modeOptions.find((option) => option.value === mode)?.label ?? mode}` } : null,
  ].filter(Boolean) as Array<{ key: string; label: string }>;

  return (
    <PageShell className="max-w-[1248px] py-6 sm:py-8">
      <header className="mb-7 border-b border-archive-line-strong pb-6">
        <h1 className="text-3xl font-semibold text-archive-ink">판례와 헌법 쟁점 검색</h1>
        <p className="mt-3 max-w-[72ch] text-[15px] leading-7 text-archive-text">판례명, 사건번호, 요약, 원문, 기관과 헌법 쟁점을 한 번에 검색할 수 있습니다.</p>
      </header>
      <div className="mb-5">
        <FilterBar activeRange={filters.range ?? "latest"} sources={sources} tags={tags} paramsString={params.toString()} basePath="/search" />
      </div>

      <section className="mb-5 space-y-4 border-y border-archive-line-strong bg-white px-1 py-4 sm:px-3" aria-label="검색 방식과 현재 조건">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-sm font-semibold text-ink-muted">검색 방식</span>
          {modeOptions.map((option) => (
            <Link prefetch={false}
              key={option.value}
              href={hrefWithParam(params, "mode", option.value)}
              className={chipClassName(mode === option.value ? "selected" : "default")}
            >
              {option.label}
            </Link>
          ))}
        </div>
        {!q ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <span className="mr-1 text-sm font-semibold text-ink-muted">추천 검색어</span>
            {recommendedQueries.map((query) => (
              <Link prefetch={false} key={query} href={hrefWithParam(params, "q", query)} className={chipClassName("muted")}>
                {query}
              </Link>
            ))}
          </div>
        ) : null}
        {activeFilterChips.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <span className="mr-1 text-sm font-semibold text-ink-muted">현재 조건</span>
            {activeFilterChips.map((chip) => (
              <Link prefetch={false} key={chip.key} href={hrefWithoutParam(params, chip.key)} className={chipClassName("muted")}>
                {chip.label} ×
              </Link>
            ))}
          </div>
        ) : null}
      </section>

      {articles.degradationReason ? (
        <p role="status" className="mb-5 text-sm text-archive-muted">의미 검색을 일시적으로 사용할 수 없어 전문검색 결과를 표시합니다.</p>
      ) : null}
      {relatedTerms.length > 0 ? (
        <section className="mb-6 border-y border-archive-line-strong py-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-ink">관련 용어</h2>
            <Link prefetch={false} href={`/glossary?q=${encodeURIComponent(q ?? "")}`} className="focus-ring rounded-md text-sm font-semibold text-primary hover:text-court">
              용어사전에서 보기
            </Link>
          </div>
          <div className="grid border-t border-archive-line md:grid-cols-2 lg:grid-cols-3">
            {relatedTerms.map((term) => (
              <Link prefetch={false} key={term.slug} href={`/glossary/${term.slug}`} className="focus-ring border-b border-archive-line px-2 py-3 hover:bg-archive-surface-soft">
                <span className="line-clamp-1 text-sm font-semibold text-archive-heading">{term.koreanTerm || term.term}</span>
                <span className="mt-1 block text-xs text-archive-muted">출처 언어: {glossarySourceLanguageLabel(term)}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {articles.pageInfo.total === 0 ? (
        <EmptyState
          title="검색 결과가 없습니다"
          description="검색어를 조금 넓히거나 필터를 초기화하면 더 많은 공식 자료와 용어를 찾을 수 있습니다."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link prefetch={false} href="/search" className={chipClassName("selected")}>
                필터 초기화
              </Link>
              {q ? (
                <Link prefetch={false} href={`/glossary?q=${encodeURIComponent(q)}`} className={chipClassName("default")}>
                  용어사전 검색
                </Link>
              ) : null}
              {recommendedQueries.slice(0, 4).map((query) => (
                <Link prefetch={false} key={query} href={hrefWithParam(params, "q", query)} className={chipClassName("default")}>
                  {query}
                </Link>
              ))}
            </div>
          }
        />
      ) : (
        <InfiniteArticleFeed initialResult={articles} endpoint="/api/search" queryString={feedParams.toString()} pageSize={9} />
      )}
    </PageShell>
  );
}
