"use client";

import { ExternalLink, FileText, Languages, Scale } from "lucide-react";
import { IntentPrefetchLink } from "@/components/intent-prefetch-link";
import { ReferencedProvisionList } from "@/components/referenced-provision-list";
import { SummarySection } from "@/components/summary-section";
import { TagPill } from "@/components/tag-pill";
import type { ReferencedProvision, SummaryJson, TagSummary } from "@/lib/db/types";

// Both sections render in the initial HTML. Send only the display values
// over the RSC stream, instead of repeating each icon, style and link tree.
export function DecisionSummary({ summary, riskFlags }: {
  summary: Omit<SummaryJson["summary"], "referencedProvisions">;
  riskFlags: SummaryJson["riskFlags"];
}) {
  return (
    <>
      <SummarySection title="핵심 요약" variant="primary">
        <ul className="list-disc space-y-3 pl-5">
          {summary.coreSummary.map((item, index) => (
            <li key={`${index}-${item}`}>{item}</li>
          ))}
        </ul>
      </SummarySection>
      <SummarySection title="배경" variant="body">{summary.background}</SummarySection>
      <SummarySection title="사건 구조" variant="body">{summary.caseStructure}</SummarySection>
      <div className="grid gap-2 md:grid-cols-2">
        <SummarySection title="시사점" variant="insight">{summary.implications}</SummarySection>
        <SummarySection title="실무상 참고" variant="insight">{summary.practicalNotes}</SummarySection>
      </div>
      {riskFlags.length > 0 ? (
        <SummarySection title="검수 신호" variant="disclosure">
          <div className="flex flex-wrap gap-2">
            {riskFlags.map((flag) => (
              <span key={flag} className="rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-ink-muted">
                {flag}
              </span>
            ))}
          </div>
        </SummarySection>
      ) : null}
    </>
  );
}

type Info = {
  sourceKey: string;
  sourceLabel: string;
  dateLabel: string;
  published: string;
  typeLabel: string;
  originalLanguage: string | null;
  originalHref: string | null;
  boeDate: string | null;
  jurisdiction: string | null;
  tags: Pick<TagSummary,"slug"|"name"|"type"|"articleCount">[];
  provisions?: ReferencedProvision[];
};

export function DecisionInfo({
  sourceKey, sourceLabel, dateLabel, published, typeLabel, originalLanguage,
  originalHref, boeDate, jurisdiction, tags, provisions,
}: Info) {
  return (
    <aside className="divide-y divide-archive-line border-y border-archive-line-strong bg-white lg:sticky lg:top-[calc(var(--chrome-header-height)+1rem)]">
      <section className="px-1 py-5 sm:px-4">
        <h2 className="archive-rule-title text-base font-semibold text-archive-heading">사건 정보</h2>
        <dl className="mt-4 space-y-3 text-sm">
          <div className="flex items-start gap-3">
            <Scale className="mt-0.5 size-4 text-[color:var(--country-text)]" aria-hidden="true" />
            <div>
              <dt className="font-semibold text-ink">기관</dt>
              <dd className="mt-1 text-ink-muted"><IntentPrefetchLink href={`/sources/${sourceKey}`} className="focus-ring rounded-sm hover:text-archive-accent">{sourceLabel}</IntentPrefetchLink></dd>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <FileText className="mt-0.5 size-4 text-[color:var(--country-text)]" aria-hidden="true" />
            <div>
              <dt className="font-semibold text-ink">{dateLabel}</dt>
              <dd className="mt-1 text-ink-muted">{published}</dd>
            </div>
          </div>
          <div className="flex items-start gap-3">
            <Scale className="mt-0.5 size-4 text-[color:var(--country-text)]" aria-hidden="true" />
            <div><dt className="font-semibold text-ink">유형</dt><dd className="mt-1 text-ink-muted">{typeLabel}</dd></div>
          </div>
          {boeDate ? (
            <div className="flex items-start gap-3">
              <FileText className="mt-0.5 size-4 text-[color:var(--country-text)]" aria-hidden="true" />
              <div>
                <dt className="font-semibold text-ink">BOE 공고일</dt>
                <dd className="mt-1 text-ink-muted">
                  {boeDate}

                </dd>
              </div>
            </div>
          ) : null}
          <div className="flex items-start gap-3">
            <Languages className="mt-0.5 size-4 text-[color:var(--country-text)]" aria-hidden="true" />
            <div>
              <dt className="font-semibold text-ink">언어</dt>
              <dd className="mt-1 text-ink-muted">{originalLanguage}</dd>
            </div>
          </div>
        </dl>
        {originalHref ? (
          <a href={originalHref} target="_blank" rel="noreferrer" className="focus-ring mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-sm border border-archive-line-strong bg-archive-tint px-4 text-sm font-semibold text-archive-accent transition hover:bg-archive-surface">
            공식 원문 확인
            <ExternalLink className="size-4" aria-hidden="true" />
          </a>
        ) : null}
      </section>

      {provisions ? (
        <section className="px-1 py-5 sm:px-4">
          <h2 className="mb-4 text-base font-semibold text-ink">참조 조문</h2>
          <ReferencedProvisionList provisions={provisions} />
        </section>
      ) : null}

      {tags.length > 0 ? (
        <section className="px-1 py-5 sm:px-4">
          <h2 className="mb-4 text-base font-semibold text-ink">태그</h2>
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => (
              <TagPill key={tag.slug} tag={tag} jurisdiction={jurisdiction} />
            ))}
          </div>
        </section>
      ) : null}

    </aside>
  );
}
