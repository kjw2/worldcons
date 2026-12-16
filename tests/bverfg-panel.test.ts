import { strict as assert } from "node:assert";
import test from "node:test";
import { matchingBverfgDocket, germanPanel } from "@/lib/ingest/bverfg-docket";
import { buildSummaryUserPrompt } from "@/lib/ai/prompts";
import type { NormalizedArticle } from "@/lib/sources/types";

const url = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/rk20261021_1bvr054826.html?nn=68112";
const header = "hat die 3. Kammer des Ersten Senats des Bundesverfassungsgerichts durch\ndie Richter";

test("official docket is selected by ECLI stem, independent of listing order", () => {
  const adjacent = "1 BvQ 68/26";
  for (const text of [adjacent + " 1 BvR 548/26", "1 BvR 548/26 " + adjacent, "- 1 BvR 0548/2026 -"])
    assert.equal(matchingBverfgDocket(text, url), "1 BvR 548/26");
  for (const other of [adjacent, "2 BvR 548/26", "1 BvR 548/25", "1 BvR 54/26", "1 BvQ 548/26"])
    assert.equal(matchingBverfgDocket(other, url), undefined);
  assert.equal(matchingBverfgDocket("1 BvR 548/26", "not a URL"), undefined);
});

test("separate court panel and chamber numerals, preserve the source verbatim", () => {
  assert.equal(germanPanel(header), "제1재판부 제3지정재판부");
  assert.equal(germanPanel(header.replace("Ersten", "Zweiten").replace("3.", "1.")), "제2재판부 제1지정재판부");
  assert.equal(germanPanel("Beschluss der 3. Kammer des Ersten Senats"), undefined);
  const input = { sourceKey:"de-bverfg", cleanedText:header } as NormalizedArticle;
  const prompt = buildSummaryUserPrompt(input);
  assert.match(prompt, /제1재판부 제3지정재판부/);
  assert.ok(prompt.includes(header));
  assert.doesNotMatch(buildSummaryUserPrompt({...input,sourceKey:"us-scotus"}),/제1재판부/);
});
