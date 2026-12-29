import type { Metadata } from "next";
import { unstable_cache as plainUnstableCache } from "next/cache";
import { freshnessAwarePublicCache as unstable_cache } from "@/lib/public-freshness-cache";
import { Suspense } from "react";
import { ArrowRight } from "lucide-react";
import { ArchivePageLinks } from "@/components/archive-page-links";
import { IntentPrefetchLink } from "@/components/intent-prefetch-link";
import { PageViewTracker } from "@/components/page-view-tracker";
import { RecentDecisionMark } from "@/components/recent-decision-mark";
import { SearchBox } from "@/components/search-box";
import { PageShell } from "@/components/ui/page-shell";
import { PUBLIC_ARTICLES_CACHE_TAG, PUBLIC_ARTICLE_COUNTS_CACHE_TAG, PUBLIC_TAGS_CACHE_TAG } from "@/lib/public-content-cache";
import { listArticles, listJurisdictionArticleCounts, listSources, listTags } from "@/lib/db/queries";
import type { ArticleListItem, TagType } from "@/lib/db/types";
import { articleHrefWithReturnTo } from "@/lib/navigation/article-return";
import { formattedArticleDate } from "@/lib/ui/article-date-label";
import { displayArticleTypeLabel } from "@/lib/ui/content-type-labels";
import { compareHomeCountries } from "@/lib/ui/home-country-order";
import { displayJurisdictionFlag, displayJurisdictionLabel, displaySourceLabel } from "@/lib/ui/source-labels";
import { JUDICIAL_COMPLAINT_TAG_SLUG } from "@/lib/tags/judicial-complaint";
import { getAppBaseUrl } from "@/lib/seo/metadata";
import { jsonLdScriptValue, websiteJsonLd } from "@/lib/seo/jsonld";
import { articleCaseNumber } from "@/lib/ui/article-case-number";
import { articleTitleForDisplay } from "@/lib/ui/article-title";

// force-dynamic keeps the homepage shell out of the build-time prerender so a database
// outage cannot fail the build; see the homepage regression test. Because that also
// disables the route-level cache, freshness is owned by the unstable_cache below rather
// than by a route-level revalidate value.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "세계 헌법판례 데이터베이스",
  description: "독일·미국·프랑스·스페인 헌법재판기관의 판례를 사건번호, 헌법 쟁점, 국가와 기관별로 검색하고 한국어 요약과 공식 원문을 확인합니다.",
  alternates: { canonical: `${getAppBaseUrl()}/` },
};

const CONSTITUTIONAL_ISSUE_TYPES = new Set<TagType>(["right", "topic", "doctrine", "procedure"]);

// Jurisdiction counts are public filter metadata with no article/approval
// state. Cache them on the same plain policy as the /list filter panel so the
// full jurisdiction aggregate is not rerun on every uncached portal render.
const getHomeJurisdictionArticleCounts = plainUnstableCache(
  async () => listJurisdictionArticleCounts([]),
  ["home-jurisdiction-article-counts-v1"],
  { revalidate: 60, tags: [PUBLIC_ARTICLE_COUNTS_CACHE_TAG] },
);

const getHomePortalData = unstable_cache(
  async () => {
    const [sources, tags] = await Promise.all([
      listSources(),
      listTags({ sort: "count", limit: 120 }),
    ]);
    const jurisdictions = Array.from(
      new Set(sources.filter((source) => source.isActive).map((source) => source.jurisdiction)),
    ).sort(compareHomeCountries);
    const [countryResults, jurisdictionArticleCounts] = await Promise.all([
      Promise.all(
        jurisdictions.map((jurisdiction) =>
          listArticles({ jurisdiction, page: 1, pageSize: 1, count: "none", includeViewCounts: false }),
        ),
      ),
      getHomeJurisdictionArticleCounts(),
    ]);
    const countries = jurisdictions.map((jurisdiction) => {
      const source = sources.find((candidate) => candidate.isActive && candidate.jurisdiction === jurisdiction);
      return {
        jurisdiction,
        sourceLabel: source ? displaySourceLabel(source) : "",
        articleCount: jurisdictionArticleCounts[jurisdiction] ?? 0,
      };
    });
    const latestArticles = countryResults.flatMap((result) => result.items.slice(0, 1));

    const issueCandidates = tags.filter(
      (tag) => CONSTITUTIONAL_ISSUE_TYPES.has(tag.type) && (tag.articleCount ?? 0) > 0 && tag.latestArticleAt,
    );
    const maxCount = Math.max(1, ...issueCandidates.map((tag) => tag.articleCount ?? 0));
    const newestUpdate = Math.max(0, ...issueCandidates.map((tag) => Date.parse(tag.latestArticleAt ?? "") || 0));
    const oneYear = 365 * 24 * 60 * 60 * 1_000;
    const seenNames = new Set<string>();
    const rankedIssueTags = issueCandidates
      .sort((left, right) => {
        const score = (tag: (typeof issueCandidates)[number]) => {
          const popularity = Math.log1p(tag.articleCount ?? 0) / Math.log1p(maxCount);
          const updatedAt = Date.parse(tag.latestArticleAt ?? "") || 0;
          const recency = Math.max(0, 1 - (newestUpdate - updatedAt) / oneYear);
          return popularity * 0.7 + recency * 0.3;
        };
        return score(right) - score(left);
      })
      .filter((tag) => {
        const key = (tag.normalizedName || tag.name).trim().toLocaleLowerCase("ko-KR");
        if (seenNames.has(key)) return false;
        seenNames.add(key);
        return true;
      });
    const judicialComplaintTag = rankedIssueTags.find((tag) => tag.slug === JUDICIAL_COMPLAINT_TAG_SLUG);
    const issueTags = judicialComplaintTag
      ? [judicialComplaintTag, ...rankedIssueTags.filter((tag) => tag.slug !== JUDICIAL_COMPLAINT_TAG_SLUG)].slice(0, 12)
      : rankedIssueTags.slice(0, 12);

    return {
      countries,
      issueTags,
      latestArticles,
    };
  },
  ["home-country-portal-v5"],
  { revalidate: 60, tags: [PUBLIC_ARTICLES_CACHE_TAG, PUBLIC_ARTICLE_COUNTS_CACHE_TAG, PUBLIC_TAGS_CACHE_TAG] },
);

function SkeletonBlock({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-sm bg-archive-skeleton ${className}`} />;
}

function HomeSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">홈페이지 정보를 불러오는 중입니다.</span>
      <div className="border-b border-archive-line-strong pb-6">
        <SkeletonBlock className="h-9 w-72 max-w-full" />
        <SkeletonBlock className="mt-4 h-14 w-[52rem] max-w-full" />
      </div>
      <div className="mt-8 space-y-12">
        <div>
          <SkeletonBlock className="h-8 w-44" />
          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => <SkeletonBlock key={index} className="h-24" />)}
          </div>
        </div>
        <SkeletonBlock className="h-64" />
        <SkeletonBlock className="h-56" />
      </div>
    </div>
  );
}

function articleHref(article: ArticleListItem) {
  return articleHrefWithReturnTo(article.slug, "/");
}

function CountryShortcuts({ countries }: { countries: Awaited<ReturnType<typeof getHomePortalData>>["countries"] }) {
  if (countries.length === 0) return null;

  return (
    <section aria-labelledby="country-shortcuts" className="border-t border-archive-line-strong">
      <div className="flex items-center justify-between gap-4 border-b border-archive-line-strong py-4">
        <h2 id="country-shortcuts" className="text-xl font-bold text-archive-ink">국가별 바로가기</h2>
        <IntentPrefetchLink href="/sources" className="focus-ring inline-flex items-center gap-1 text-sm font-semibold text-archive-accent hover:text-archive-accent-hover">
          수록 기관 <ArrowRight className="size-4" aria-hidden="true" />
        </IntentPrefetchLink>
      </div>
      <div className="grid grid-cols-2 border-b border-archive-line lg:grid-cols-4">
        {countries.map((country) => (
          <IntentPrefetchLink
            key={country.jurisdiction}
            href={`/list?jurisdiction=${encodeURIComponent(country.jurisdiction)}`}
            className="focus-ring flex min-h-20 items-center justify-between gap-4 border-r border-archive-line px-3 py-4 last:border-r-0 hover:bg-archive-surface-soft sm:px-4"
          >
            <span className="min-w-0">
              <span className="block font-bold text-archive-heading"><span className="mr-2 text-base" aria-hidden="true">{displayJurisdictionFlag(country.jurisdiction)}</span>{displayJurisdictionLabel(country.jurisdiction)}</span>
              <span className="mt-1 block truncate text-xs leading-5 text-archive-muted">{country.sourceLabel}</span>
            </span>
            <span className="shrink-0 text-xs font-semibold tabular-nums text-archive-muted">{country.articleCount.toLocaleString("ko-KR")}건</span>
          </IntentPrefetchLink>
        ))}
      </div>
    </section>
  );
}

function LatestDecisionList({ articles }: { articles: ArticleListItem[] }) {
  const sorted = [...articles].sort((left, right) => (right.originalPublishedAt || "").localeCompare(left.originalPublishedAt || ""));

  return (
    <section aria-labelledby="latest-decisions" className="border-t border-archive-line-strong">
      <div className="flex items-center justify-between gap-4 border-b border-archive-line-strong py-4">
        <h2 id="latest-decisions" className="text-xl font-bold text-archive-ink">국가별 최신 판례</h2>
        <IntentPrefetchLink href="/list" className="focus-ring inline-flex items-center gap-1 text-sm font-semibold text-archive-accent hover:text-archive-accent-hover">
          전체 판례 <ArrowRight className="size-4" aria-hidden="true" />
        </IntentPrefetchLink>
      </div>

      <div>
        {sorted.length === 0 ? (
          <p className="py-12 text-center text-sm text-archive-muted">공개된 최신 판례가 없습니다.</p>
        ) : sorted.map((article) => {
          const title = articleTitleForDisplay(article);
          const caseNumber = articleCaseNumber(article);
          return (
            <IntentPrefetchLink key={article.slug} href={articleHref(article)} className="focus-ring grid gap-2 border-b border-archive-line py-5 hover:bg-archive-surface-soft sm:grid-cols-[108px_150px_minmax(0,1fr)] sm:gap-4 sm:px-2">
              <span className="text-sm tabular-nums text-archive-muted">{formattedArticleDate(article)}</span>
              <span className="text-sm font-semibold text-archive-heading">{displayJurisdictionLabel(article.jurisdiction)}</span>
              <span className="min-w-0">
                <span className="block text-[17px] font-semibold leading-6 text-archive-heading">{title}{caseNumber ? <span className="ml-1 text-[0.72em] font-medium text-archive-muted">({caseNumber})</span> : null}<RecentDecisionMark publishedAt={article.originalPublishedAt} /></span>
                <span className="mt-1 block text-sm text-archive-muted">{displaySourceLabel(article.sourceKey)} · {displayArticleTypeLabel(article)}</span>
                {article.oneLineSummary ? <span className="mt-1 block line-clamp-1 text-sm leading-6 text-archive-text">{article.oneLineSummary}</span> : null}
              </span>
            </IntentPrefetchLink>
          );
        })}
      </div>
    </section>
  );
}

function IssueIndex({ tags }: { tags: Awaited<ReturnType<typeof getHomePortalData>>["issueTags"] }) {
  if (tags.length === 0) return null;

  return (
    <section aria-labelledby="issue-index" className="border-t border-archive-line-strong">
      <div className="flex items-center justify-between gap-4 border-b border-archive-line-strong py-4">
        <h2 id="issue-index" className="text-xl font-bold text-archive-ink">주요 헌법 쟁점</h2>
        <IntentPrefetchLink href="/tags" className="focus-ring inline-flex items-center gap-1 text-sm font-semibold text-archive-accent hover:text-archive-accent-hover">전체 주제 <ArrowRight className="size-4" aria-hidden="true" /></IntentPrefetchLink>
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3">
        {tags.map((tag) => (
          <IntentPrefetchLink key={tag.slug} href={`/list?tag=${encodeURIComponent(tag.slug)}`} className="focus-ring flex min-h-12 items-center justify-between gap-4 border-b border-archive-line px-1 py-3 text-sm hover:bg-archive-surface-soft sm:px-3">
            <span className="font-semibold text-archive-heading">{tag.name}</span>
            <span className="shrink-0 tabular-nums text-archive-muted">{(tag.articleCount ?? 0).toLocaleString("ko-KR")}</span>
          </IntentPrefetchLink>
        ))}
      </div>
    </section>
  );
}

function ChatGptPluginGuide() {
  return (
    <section aria-labelledby="chatgpt-plugin-guide" className="border-y border-archive-line-strong bg-archive-surface-soft">
      <div className="grid gap-5 px-1 py-6 sm:px-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
        <div>
          <h2 id="chatgpt-plugin-guide" className="text-xl font-bold text-archive-ink">ChatGPT에서 헌법판례를 바로 검색하세요</h2>
          <p className="mt-2 max-w-3xl text-sm leading-7 text-archive-text">
            {"헌법판례요약시스템의 공개 판례를 ChatGPT에서 찾고, 한국어 AI 요약과 법원 공식 원문 링크를 함께 확인할 수 있습니다. 계정이나 API 키는 필요하지 않습니다."}
          </p>
        </div>
        <IntentPrefetchLink
          href="/guide/chatgpt-plugin"
          className="focus-ring inline-flex min-h-11 items-center justify-center gap-2 border border-archive-accent px-4 text-sm font-bold text-archive-accent hover:bg-white"
        >
          소개와 연결 방법 <ArrowRight className="size-4" aria-hidden="true" />
        </IntentPrefetchLink>
      </div>
    </section>
  );
}

async function loadHomePortalData() {
  try {
    return await getHomePortalData();
  } catch {
    console.error(JSON.stringify({ event: "home_portal_data_unavailable" }));
    return { countries: [], issueTags: [], latestArticles: [] };
  }
}

async function HomeContent() {
  const { countries, issueTags, latestArticles } = await loadHomePortalData();

  return (
    <>
      <PageViewTracker event={{ eventType: "page_view", path: "/", resultCount: latestArticles.length, metadata: { surface: "public_information_portal" } }} />

      <section aria-labelledby="home-title" className="border-b border-archive-line-strong pb-6">
        <h1 id="home-title" className="text-2xl font-bold text-archive-ink sm:text-3xl">세계 헌법판례 데이터베이스</h1>
        <div className="mt-4 max-w-4xl">
          <SearchBox variant="hero" placeholder="판례명, 사건번호, 헌법 쟁점을 검색하세요" />
        </div>
      </section>

      <div className="mt-8 space-y-12">
        <CountryShortcuts countries={countries} />
        <div>
          <LatestDecisionList articles={latestArticles} />
          <ArchivePageLinks total={countries.reduce((sum, country) => sum + country.articleCount, 0)} />
        </div>
        <IssueIndex tags={issueTags} />
        <ChatGptPluginGuide />
      </div>
    </>
  );
}

export default function HomePage() {
  return (
    <PageShell className="public-archive-page max-w-[1248px] py-6 sm:py-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdScriptValue(websiteJsonLd()) }} />
      <Suspense fallback={<HomeSkeleton />}><HomeContent /></Suspense>
    </PageShell>
  );
}
