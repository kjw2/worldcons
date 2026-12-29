import assert from "node:assert/strict";
import test from "node:test";
import { paginationControls } from "../lib/navigation/pagination";
import { ARCHIVE_PAGE_SIZE, ARCHIVE_WINDOW_SIZE, archiveWindows, publicListPaginationMetadata } from "../lib/seo/list-pagination";

test("archive entry links cover every page without duplicate or empty targets", () => {
  const base = "https://worldcons.cclib.workers.dev";
  for (const total of [0, 1, 10, 11, 99, 100, 101, 2500, 2518, 2520, 2521]) {
    const pages = Math.ceil(total / ARCHIVE_PAGE_SIZE);
    const seen: number[] = [];
    for (const { first, last, href } of archiveWindows(total)) {
      const params = first === 1 ? {} : { page: String(first) };
      assert.deepEqual(publicListPaginationMetadata(params, base), { alternates: { canonical: base + href } });
      const links = paginationControls(first, pages, ARCHIVE_WINDOW_SIZE).pages;
      assert.equal(links.at(-1), last);
      seen.push(...links);
    }
    assert.deepEqual(seen, Array.from({ length: pages }, (_, i) => i + 1));
  }
});

test("partial final window, absent counts and the public route cap", () => {
  assert.deepEqual(archiveWindows(2518).at(-1), { first: 251, last: 252, href: "/list?page=251" });
  assert.deepEqual(archiveWindows(-1), []);
  assert.deepEqual(archiveWindows(NaN), []);
  assert.equal(archiveWindows(100001).at(-1)?.last, 10000);
});
