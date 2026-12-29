import { archiveWindows } from "@/lib/seo/list-pagination";

export function ArchivePageLinks({ total }: { total: number }) {
  const windows = archiveWindows(total);
  if (windows.length < 2) return null;

  return (
    <details className="mt-4 border-t border-archive-line pt-3 text-sm">
      <summary className="cursor-pointer font-semibold text-archive-heading">
        전체 판례 페이지 바로가기
      </summary>
      <nav aria-label="전체 판례 페이지 구간" className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-7">
        {windows.map(({ first, last, href }) => (
          <a key={first} href={href} className="focus-ring rounded-sm border border-archive-line py-2 text-center tabular-nums text-archive-accent hover:bg-archive-surface">
            {first === last ? first : `${first}–${last}`}쪽
          </a>
        ))}
      </nav>
    </details>
  );
}
