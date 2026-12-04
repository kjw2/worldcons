import assert from "node:assert/strict";
import test from "node:test";
import { buildSummaryUserPrompt } from "@/lib/ai/prompts";
import { summarizeArticle } from "@/lib/ai/summarize";
import type { NormalizedArticle } from "@/lib/sources/types";
import { validSummary } from "./helpers/e2e-m4-summary";

const source = (length: number, sourceKey = "es-tribunal-constitucional"): NormalizedArticle => ({
  sourceKey, jurisdiction: "Spain", institutionName: "Tribunal Constitucional",
  contentType: "decision", originalUrl: "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32154",
  canonicalUrl: "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32154",
  originalLanguage: "es", originalTitle: "SENTENCIA 71/2026",
  cleanedText: "Antecedentes. ".padEnd(length - "\nFundamentos. FALLO. Voto separado.".length, "á") + "\nFundamentos. FALLO. Voto separado.",
});

test("Spain sends every source character for the actual five incomplete-summary lengths", () => {
  for (const size of [44986, 77747, 79540, 113289, 131412]) {
    const article = source(size);
    assert.equal(article.cleanedText!.length,size);
    const prompt = buildSummaryUserPrompt(article);
    assert.ok(prompt.includes("Cleaned source text:\n" + article.cleanedText + "\n\nRequired output:"));
    assert.match(prompt, /do not use doctrinal novelty/i);
    assert.match(prompt, /Retain appropriate risk flags/);
  }
});

test("other sources keep their existing excerpt contract", () => {
  const article = source(131412, "fr-conseil-constitutionnel");
  const prompt = buildSummaryUserPrompt(article);
  assert.ok(prompt.includes("Cleaned source text:\n" + article.cleanedText!.slice(0, 40000) + "\n\nRequired output:"));
  assert.ok(!prompt.includes("Voto separado"));
  assert.ok(!prompt.includes("Spain HJ:"));
});

test("Gateway call contains the full Spanish source and preserves real model risk flags", async () => {
  const article = source(131412);
  let calls = 0;
  const summary = await summarizeArticle(article, { gateway: {
    gatewayId: "default", route: "gemini-flash-fallback",
    ai: { async run(model, input, options) {
      calls++;
      assert.equal(model, "dynamic/gemini-flash-fallback");
      assert.ok(input.messages[1].content.includes(article.cleanedText!));
      assert.equal(options.extraHeaders?.["cf-aig-collect-log-payload"], "false");
      return { model: "fixture", choices: [{ message: { content: JSON.stringify({
        ...validSummary, originalTitle: article.originalTitle, riskFlags: ["source_text_incomplete"],
      }) } }] };
    } },
  }, allowProviderFallback: false });
  assert.equal(calls, 1);
  assert.deepEqual(summary.riskFlags, ["source_text_incomplete"]);
  assert.equal(summary.originalTitle, article.originalTitle);
});
