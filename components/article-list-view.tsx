import type { ReactNode } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Eye } from "lucide-react";
import { ArticleListReturnState } from "@/components/article-list-return-state";
import { IntentPrefetchLink } from "@/components/intent-prefetch-link";
import { RecentDecisionMark } from "@/components/recent-decision-mark";
import type { ArticleListItem, ArticleListResult } from "@/lib/db/types";
import { articleHrefWithReturnTo } from "@/lib/navigation/article-return";
import { paginationControls } from "@/lib/navigation/pagination";
import { ARCHIVE_WINDOW_SIZE } from "@/lib/seo/list-pagination";
import { formattedArticleDate } from "@/lib/ui/article-date-label";
import { articleCaseNumber } from "@/lib/ui/article-case-number";
import { articleTitleForDisplay } from "@/lib/ui/article-title";
import { displayJurisdictionFlag, displayJurisdictionLabel } from "@/lib/ui/source-labels";
import { cn } from "@/lib/utils/classnames";

const COUNTRY_FILTERS: Array<{ label: string; jurisdiction?: string }> = [
  { label: "전체" },
  { label: "미국", jurisdiction: "United States" },
  { label: "독일", jurisdiction: "Germany" },
  { label: "프랑스", jurisdiction: "France" },
  { label: "스페인", jurisdiction: "Spain" },
];

function formatNumber(value?: number) {
  return new Intl.NumberFormat("ko-KR").format(Math.max(0, Math.floor(value ?? 0)));
}

function baseParams(paramsString: string) {
  const params = new URLSearchParams(paramsString);
  params.delete("page");
  params.delete("pageSize");
  params.delete("view");
  return params;
}

function hrefWithParams(params: URLSearchParams) {
  const query = params.toString();
  return query ? `/list?${query}` : "/list";
}

function hrefForJurisdiction(paramsString: string, jurisdiction?: string) {
  const params = baseParams(paramsString);
  if (jurisdiction) params.set("jurisdiction", jurisdiction);
  else params.delete("jurisdiction");
  return hrefWithParams(params);
}

function hrefForPage(paramsString: string, page: number) {
  const params = baseParams(paramsString);
  if (page > 1) params.set("page", String(page));
  return hrefWithParams(params);
}

function currentListReturnPath(paramsString: string) {
  return paramsString ? `/list?${paramsString}` : "/list";
}

function hrefForArticle(slug: string, paramsString: string) {
  return articleHrefWithReturnTo(slug, currentListReturnPath(paramsString));
}

function totalForCountries(counts: Record<string, number>) {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

function ListArticleRow({ article, paramsString }: { article: ArticleListItem; paramsString: string }) {
  const title = articleTitleForDisplay(article);
  const summary = article.oneLineSummary || article.summaryJson?.summary.coreSummary[0] || "요약 준비 중입니다.";
  const caseNumber = articleCaseNumber(article);

  return (
    <article data-article-slug={article.slug} className="border-b border-archive-line last:border-b-0 hover:bg-archive-surface-soft">
      <div className="px-4 py-4 xl:hidden">
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-archive-muted"><span>{displayJurisdictionFlag(article.jurisdiction)} {displayJurisdictionLabel(article.jurisdiction)}</span></div>
        <h2 className="archive-serif text-[18px] font-semibold leading-7 text-archive-heading"><IntentPrefetchLink href={hrefForArticle(article.slug, paramsString)} data-list-article-slug={article.slug} className="focus-ring rounded-sm hover:text-archive-accent-hover">{title}{caseNumber ? <span className="ml-1 font-sans text-[0.62em] font-medium tracking-normal text-archive-muted align-baseline">({caseNumber})</span> : null}<RecentDecisionMark publishedAt={article.originalPublishedAt} /></IntentPrefetchLink></h2>
        <p className="mt-1 text-[15px] leading-6 text-archive-text">{summary}</p>
        <div className="mt-2 flex items-center gap-3 text-[13px] text-archive-subtle"><span className="inline-flex items-center gap-1"><CalendarDays className="size-3.5" aria-hidden="true" />{formattedArticleDate(article)}</span><span className="inline-flex items-center gap-1"><Eye className="size-3.5" aria-hidden="true" />{formatNumber(article.viewCount)}</span></div>
      </div>
      <div className="hidden min-h-[74px] grid-cols-[94px_100px_minmax(0,1fr)] items-start gap-3 px-4 py-4 xl:grid">
        <span className="pt-1 text-[13px] tabular-nums text-archive-muted">{formattedArticleDate(article)}</span>
        <span className="pt-1 text-[13px] font-semibold text-archive-heading">{displayJurisdictionFlag(article.jurisdiction)} {displayJurisdictionLabel(article.jurisdiction)}</span>
        <div className="min-w-0">
          <IntentPrefetchLink href={hrefForArticle(article.slug, paramsString)} data-list-article-slug={article.slug} className="focus-ring archive-serif rounded-sm text-[15px] font-semibold leading-6 text-archive-heading hover:text-archive-accent-hover">{title}{caseNumber ? <span className="ml-1 font-sans text-[0.62em] font-medium tracking-normal text-archive-muted align-baseline">({caseNumber})</span> : null}<RecentDecisionMark publishedAt={article.originalPublishedAt} /></IntentPrefetchLink>
          <p className="mt-1 text-[13px] leading-5 text-archive-muted">{summary}</p>
          <span className="mt-1.5 flex items-center gap-1 text-[13px] text-archive-subtle"><Eye className="size-3" aria-hidden="true" />{formatNumber(article.viewCount)}</span>
        </div>
      </div>
    </article>
  );
}

function CountryMenu({
  currentJurisdiction,
  counts,
  paramsString,
}: {
  currentJurisdiction?: string;
  counts: Record<string, number>;
  paramsString: string;
}) {
  return (
    <section className="border-t border-archive-line-strong pt-3">
      <h2 className="border-b border-archive-line-strong pb-3 text-sm font-bold text-archive-heading">국가별 판례</h2>
      <nav className="mt-2 grid gap-1" aria-label="국가 필터">
        {COUNTRY_FILTERS.map((item) => {
          const isActive = item.jurisdiction ? currentJurisdiction === item.jurisdiction : !currentJurisdiction;
          const count = item.jurisdiction ? counts[item.jurisdiction] ?? 0 : totalForCountries(counts);

          return (
            <IntentPrefetchLink
              key={item.jurisdiction ?? "all"}
              href={hrefForJurisdiction(paramsString, item.jurisdiction)}
              className={cn(
                "focus-ring flex min-h-10 items-center justify-between gap-3 rounded-sm border-b border-archive-line px-2 text-sm font-semibold transition last:border-b-0",
                isActive ? "bg-archive-tint text-archive-accent" : "text-archive-text hover:bg-archive-surface hover:text-archive-accent",
              )}
            >
              <span>{item.label}</span>
              <span className="text-xs tabular-nums text-archive-subtle">
                {formatNumber(count)}
              </span>
            </IntentPrefetchLink>
          );
        })}
      </nav>
    </section>
  );
}

function PaginationControl({ href, children }: { href: string | null; children: ReactNode }) {
  const isDisabled = href === null;
  const className = cn(
    "focus-ring inline-flex min-h-9 items-center gap-1 rounded-sm border border-archive-line px-3 text-[15px] font-semibold",
    isDisabled ? "bg-archive-surface text-archive-subtle" : "bg-white text-archive-text hover:border-archive-accent hover:text-archive-accent",
  );
  if (!href) return <span aria-disabled="true" className={className}>{children}</span>;
  return <IntentPrefetchLink href={href} className={className}>{children}</IntentPrefetchLink>;
}

function ListPagination({ result, paramsString }: { result: ArticleListResult; paramsString: string }) {
  const { page, pageSize, total } = result.pageInfo;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (totalPages <= 1) return null;

  const controls = paginationControls(page, totalPages, ARCHIVE_WINDOW_SIZE);
  const previousHref = controls.previousPage === null ? null : hrefForPage(paramsString, controls.previousPage);
  const nextHref = controls.nextPage === null ? null : hrefForPage(paramsString, controls.nextPage);

  return (
    <nav className="flex flex-wrap items-center justify-center gap-1 border-t border-archive-line px-4 py-5" aria-label="페이지">
      <PaginationControl href={previousHref}>
        <ChevronLeft className="size-4" aria-hidden="true" />
        이전
      </PaginationControl>
      {controls.pages.map((item) => (
        <IntentPrefetchLink
          key={item}
          href={hrefForPage(paramsString, item)}
          aria-current={item === page ? "page" : undefined}
          className={cn(
            "focus-ring inline-flex size-9 items-center justify-center rounded-sm border text-[15px] font-semibold tabular-nums",
            item === page ? "border-archive-accent bg-archive-accent text-white" : "border-archive-line bg-white text-archive-text hover:border-archive-accent hover:text-archive-accent",
          )}
        >
          {item}
        </IntentPrefetchLink>
      ))}
      <PaginationControl href={nextHref}>
        다음
        <ChevronRight className="size-4" aria-hidden="true" />
      </PaginationControl>
    </nav>
  );
}

function TopViewedList({ articles, paramsString }: { articles: ArticleListItem[]; paramsString: string }) {
  return (
    <section className="border-t border-archive-line-strong pt-3">
      <h2 className="border-b border-archive-line-strong pb-3 text-sm font-bold text-archive-heading">조회수 상위 자료</h2>
      <ol className="mt-3 space-y-3">
        {articles.length === 0 ? (
          <li className="text-sm leading-6 text-ink-muted">조회수 데이터가 아직 없습니다.</li>
        ) : (
          articles.slice(0, 5).map((article, index) => {
            const caseNumber = articleCaseNumber(article);
            return (
            <li key={article.slug} className="flex gap-2">
              <span className="archive-serif mt-0.5 inline-flex size-5 shrink-0 items-center justify-center text-sm font-semibold text-archive-accent">
                {index + 1}
              </span>
              <div className="min-w-0">
                <IntentPrefetchLink href={hrefForArticle(article.slug, paramsString)} data-list-article-slug={article.slug} className="focus-ring archive-serif line-clamp-2 rounded-sm text-sm font-semibold leading-5 text-archive-heading hover:text-archive-accent">
                  {articleTitleForDisplay(article)}
                  {caseNumber ? <span className="ml-1 font-sans text-[0.62em] font-medium tracking-normal text-archive-muted align-baseline">({caseNumber})</span> : null}
                  <RecentDecisionMark publishedAt={article.originalPublishedAt} />
                </IntentPrefetchLink>
                <p className="mt-1 inline-flex items-center gap-1 text-xs text-ink-subtle">
                  <Eye className="size-3.5" aria-hidden="true" />
                  {formatNumber(article.viewCount)}
                </p>
              </div>
            </li>
            );
          })
        )}
      </ol>
    </section>
  );
}

export function ArticleListView({
  result,
  paramsString,
  jurisdictionArticleCounts,
  topViewedArticles,
}: {
  result: ArticleListResult;
  paramsString: string;
  jurisdictionArticleCounts: Record<string, number>;
  topViewedArticles: ArticleListItem[];
}) {
  const currentJurisdiction = new URLSearchParams(paramsString).get("jurisdiction") ?? undefined;
  const { page, pageSize, total } = result.pageInfo;
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, (page - 1) * pageSize + result.items.length);

  return (
    <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]" aria-label="리스트형 자료 목록">
      <ArticleListReturnState />
      <div className="min-w-0 overflow-hidden border-y border-archive-line-strong bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-archive-line-strong px-4 py-3 sm:px-5">
          <h2 className="text-[17px] font-semibold text-archive-heading">판례 목록</h2>
          <p className="text-[15px] text-archive-muted">
            총 {formatNumber(total)}건 · {formatNumber(from)}-{formatNumber(to)} 표시
          </p>
        </div>

        <div className="hidden grid-cols-[94px_100px_minmax(0,1fr)] gap-3 border-b border-archive-line bg-archive-surface px-4 py-2.5 text-[13px] font-semibold text-archive-text xl:grid"><span>날짜</span><span>국가</span><span>제목 · 설명</span></div>

        {result.items.length === 0 ? (
          <div className="px-4 py-12 text-center text-[15px] text-ink-muted">조건에 맞는 자료가 없습니다.</div>
        ) : (
          result.items.map((article) => <ListArticleRow key={article.slug} article={article} paramsString={paramsString} />)
        )}

        <ListPagination result={result} paramsString={paramsString} />
      </div>

      <aside className="space-y-8 lg:sticky lg:top-[calc(var(--chrome-header-height)+1rem)] lg:self-start"><CountryMenu currentJurisdiction={currentJurisdiction} counts={jurisdictionArticleCounts} paramsString={paramsString} /><TopViewedList articles={topViewedArticles} paramsString={paramsString} /></aside>
    </section>
  );
}
