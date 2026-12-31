import assert from "node:assert/strict";
import test from "node:test";
import { buildIndexerDocument } from "../scripts/indexer-bundle";

test("static detail uses the shared view, escapes user content and requires no browser runtime", async () => {
  const code = await buildIndexerDocument();
  assert.doesNotMatch(code, /new MessageChannel\(/);
  const { renderDocument } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  const article = {
    id: "case-1", slug: "fr-123", sourceKey: "fr-conseil-constitutionnel",
    jurisdiction: "France", originalLanguage: "fr", institutionName: "Conseil constitutionnel",
    originalUrl: "https://example.org/decision", koreanTitle: "선거 사건 <script>bad()</script>",
    originalTitle: "Décision", originalPublishedAt: "2026-03-01T00:00:00Z",
    oneLineSummary: "재판 요지", sourceMetadata: {}, tags: [],
  };
  const html = renderDocument({ article, related: [{ ...article, id: "related", slug: "fr-456" }] });
  assert.match(html, /<link rel="canonical" href="[^"]+\/articles\/fr-123"/);
  assert.match(html, /<h1[^>]*>선거 사건 &lt;script&gt;/);
  assert.match(html, /href="https:\/\/example.org\/decision"/);
  assert.match(html, /href="\/articles\/fr-456/);
  assert.equal((html.match(/<script type="application\/ld\+json"/g) || []).length, 2);
  assert.doesNotMatch(html, /<script>|<script src=|vinext\.navigationRuntime|__next_f/);
});
