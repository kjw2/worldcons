import assert from "node:assert/strict";
import test from "node:test";
import {neubauerSubstantiveText,neubauerCorrectedSummary,recoverNeubauerCatalogEnrichment} from "../workers/async-pipeline/src/german-catalog-enrichment-recovery";
import {validSummary} from "./helpers/e2e-m4-summary";
import {auditSpainPublicSummary} from "../scripts/audit-spain-long-summaries";

test("Neubauer recovery equivalence ignores only rendering and paragraph numbering, not operative changes",()=>{
 const a="Navigation\nLeitsätze\nDas Gericht hat beschlossen.\n\nHarbarth Paulus Baer Britz Ott Christ Radtke Härtel\nCitation";
 const b="Leitsätze\n1\nDas Gericht hat beschlossen.\n\nHarbarth Paulus Baer Britz Ott Christ Radtke Härtel";
 assert.equal(neubauerSubstantiveText(a),neubauerSubstantiveText(b));
 assert.notEqual(neubauerSubstantiveText(a),neubauerSubstantiveText(b.replace("beschlossen","abgelehnt")));
 assert.equal(neubauerSubstantiveText("unrelated"),null);
});
test("Neubauer corrected summary includes order and provenance is not invented",()=>{
 const summary=neubauerCorrectedSummary(JSON.stringify(validSummary),"Beschluss vom 24. März 2021");
 assert.equal(summary.originalTitle,"Beschluss vom 24. März 2021");
 assert.equal(summary.aiMetadata,undefined);
 assert.match(summary.summary.coreSummary[0],/계속 적용/);
 assert.match(summary.summary.coreSummary[0],/2022년 12월 31일/);
 assert.match(summary.summary.coreSummary[3],/1 BvR 78\/20/);
 assert.doesNotMatch(summary.summary.coreSummary.join(" "),/제1세트/);
});
test("German exact-case recovery refuses unrelated IDs before any D1 call",async()=>{
 await assert.rejects(recoverNeubauerCatalogEnrichment({} as never,"other"),/target_not_allowed/);
});
test("Spain public long-source audit distinguishes late order and explicit pending assertion from a correctness certificate",()=>{
 const result=auditSpainPublicSummary({original_title:"SENTENCIA 1/2025",cleaned_text:"x".repeat(40001)+"\nFALLO\nDesestimar el recurso.\nVotos particulares\n",summary_json:JSON.stringify({...validSummary,originalTitle:"SENTENCIA 1/2025",summary:{...validSummary.summary,coreSummary:["현재 심리 중"]}})});
 assert.equal(result.headingAfterLegacyLimit,true);
 assert.equal(result.pendingAssertion,true);
 assert.equal(result.priority,"high");
 assert.ok(result.missingKinds.includes("dismiss"));
 assert.ok(result.signals.includes("separate_opinion_not_explicit"));
});
