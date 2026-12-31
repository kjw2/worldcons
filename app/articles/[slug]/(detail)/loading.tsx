import { PageShell } from "@/components/ui/page-shell";

// Vinext serializes the loading boundary for both metadata and page data.
// Paint the placeholder lines with CSS instead of streaming a tree per line.
export default function ArticleLoading() {
  return (
    <PageShell className="max-w-7xl">
      <div role="status" aria-busy="true" aria-live="polite">
        <span className="sr-only">자료를 불러오는 중입니다.</span>
        <div aria-hidden="true" className="motion-safe:animate-pulse">
          <div className="mb-8 h-4 w-52 rounded-sm bg-archive-skeleton" />
          <div className="h-10 w-10/12 max-w-4xl rounded-sm bg-archive-skeleton" />
          <div className="mb-8 mt-5 h-5 w-8/12 max-w-2xl rounded-sm bg-archive-skeleton" />
          <div className="grid gap-6 border-t border-archive-line-strong pt-7 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="h-72 text-archive-skeleton bg-[repeating-linear-gradient(to_bottom,currentColor_0_1rem,transparent_1rem_2rem)]" />
            <div className="hidden h-60 rounded-sm border border-archive-line p-5 text-archive-skeleton bg-[repeating-linear-gradient(to_bottom,currentColor_0_1rem,transparent_1rem_2.5rem)] bg-clip-content lg:block" />
          </div>
        </div>
      </div>
    </PageShell>
  );
}
