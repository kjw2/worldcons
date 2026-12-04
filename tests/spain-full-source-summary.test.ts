import assert from "node:assert/strict";
import test from "node:test";
import { buildSummaryUserPrompt, buildSummarySystemPrompt, buildRepairPrompt } from "@/lib/ai/prompts";
import { SummarySchema, normalizeSummaryCandidate } from "@/lib/ai/schema";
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

test("Dedicated constitutional institutions are in scope by source, not an AI risk criterion", () => {
  const dedicated = ["es-tribunal-constitucional","de-bverfg","fr-conseil-constitutionnel"];
  const risks = ["constitutional_relevance_uncertain","translation_uncertain","source_text_incomplete","provision_reference_uncertain"];
  const value = {...validSummary,riskFlags:risks};
  for (const sourceKey of dedicated) assert.deepEqual(SummarySchema.parse(normalizeSummaryCandidate(value,sourceKey)).riskFlags,risks.slice(1));
  for (const other of ["us-scotus","unknown",undefined]) {
    assert.deepEqual(SummarySchema.parse(normalizeSummaryCandidate(value,other)).riskFlags,risks);
  }
  const localized = {...validSummary,riskFlags:["헌법적 관련성 불확실"]};
  for (const sourceKey of dedicated) assert.deepEqual(SummarySchema.parse(normalizeSummaryCandidate(localized,sourceKey)).riskFlags,[]);
  assert.deepEqual(SummarySchema.parse(normalizeSummaryCandidate(localized,"us-scotus")).riskFlags,["constitutional_relevance_uncertain"]);
  for (const sourceKey of dedicated) for (const prompt of [buildSummarySystemPrompt(sourceKey),buildSummaryUserPrompt(source(600,sourceKey)),buildRepairPrompt("{}",sourceKey)]) {
    assert.match(prompt,/constitutional_relevance_uncertain is not applicable/);
    assert.match(prompt,/riskFlags must be an array using only: translation_uncertain, source_text_incomplete, provision_reference_uncertain\./);
  }
  assert.match(buildSummarySystemPrompt("us-scotus"),/riskFlags must be an array using only: .*constitutional_relevance_uncertain\./);
});

test("Gateway result discards only the inapplicable institutional scope flag including after JSON repair", async () => {
  for (const sourceKey of ["es-tribunal-constitucional","de-bverfg","fr-conseil-constitutionnel","us-scotus"]) {
    for (const repair of [false,true]) {
      const article=source(600,sourceKey);
      let calls=0;
      const summary=await summarizeArticle(article,{gateway:{gatewayId:"default",route:"gemini-flash-fallback",ai:{
        async run(_model,input) {
          calls++;
          if(sourceKey!=="us-scotus")assert.match(input.messages[0].content,/constitutional_relevance_uncertain is not applicable/);
          return {model:"fixture",choices:[{message:{content:repair&&calls===1?"{invalid":JSON.stringify({...validSummary,originalTitle:article.originalTitle,riskFlags:["constitutional_relevance_uncertain","translation_uncertain"]})}}]};
        }
      }},allowProviderFallback:false});
      assert.equal(calls,repair?2:1);
      assert.deepEqual(summary.riskFlags,sourceKey!=="us-scotus"?["translation_uncertain"]:["constitutional_relevance_uncertain","translation_uncertain"]);
    }
  }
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
