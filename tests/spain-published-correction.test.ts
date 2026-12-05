import assert from "node:assert/strict";
import test from "node:test";
import {execFileSync} from "node:child_process";
import {sha256Canonical} from "@/lib/cloudflare/e2e/contracts";
import {SPAIN_PUBLISHED_CORRECTION_POLICY,spainCorrectionTarget,spainCoverage,spainArchivedSections,
  compactSpanish,spainCorrectionSha,correctedSpainSummary,verifySpainCorrectionSnapshot} from "@/lib/ingest/spain-published-correction";
import {approvalSourceMetadata} from "@/lib/cloudflare/core-write/authority";
import {repairPublishedSpainSummary} from "../workers/async-pipeline/src/spain-published-correction";
import sourceChecks from "../docs/operations/worldcons-spain-five-source-recheck-20261204.json";
import batch1SourceChecks from "../docs/operations/worldcons-spain-p3-3-batch1-source-recheck-20261204.json";
import batch2SourceChecks from "../docs/operations/worldcons-spain-p3-3-batch2-source-recheck-20261205.json";

test("only the 52 exact audited published Spain records are eligible",async()=>{
  assert.equal(spainCorrectionTarget("unrelated"),null);
  assert.equal(sourceChecks.records.length,5);
  assert.equal(batch1SourceChecks.records.length,12);
  assert.equal(batch2SourceChecks.records.length,35);
  const all=[...sourceChecks.records,...batch1SourceChecks.records,...batch2SourceChecks.records];
  assert.equal(new Set(all.map(x=>x.id)).size,52);
  for(const source of all)assert.equal(spainCorrectionTarget(source.id)?.draft.hj,source.hj);
  await assert.rejects(repairPublishedSpainSummary({} as never,"unrelated","test"),/target_not_allowed/);
});
test("coverage spans handle over 1.34M characters without silently truncating",async()=>{
  const body="Sentencia jurídica.\n".repeat(70742)+"FALLO\nDesestimar.";
  const result=await spainCoverage(body);
  assert.equal(result.chars,body.length);
  assert.ok(result.chunks>16);
  assert.notEqual(result.manifestHash,(await spainCoverage(body.slice(0,40000))).manifestHash);
});
test("order, majority and dissent sections are not confused",()=>{
  const s=spainArchivedSections("Cabecera\n---\nFundamentos jurídicos\nargumentos\n---\nFallo/Dictamen\n\nFALLO\nDesestimar el recurso.\n---\nVotos particulares\nEstimar el recurso.\n---\nPie");
  assert.equal(s.order,"Desestimar el recurso.");
  assert.ok(s.reasons.includes("argumentos"));
  assert.ok(s.opinions.includes("Estimar el recurso."));
  assert.equal(compactSpanish("1º  \"sí\""),compactSpanish("1o “sí”"));
  const auto=spainArchivedSections("Cabecera\n---\nFundamentos jurídicos\nrazón\n---\nFallo/Dictamen\n\nLevantar la suspensión.\nPublíquese este auto en el “Boletín Oficial del Estado”.\n---\nVotos particulares\nMantener la suspensión.",true);
  assert.equal(auto.order,"Levantar la suspensión.");
  assert.ok(auto.opinions.includes("Mantener la suspensión."));
  assert.throws(()=>spainArchivedSections("Fundamentos jurídicos\nx\n---\nFallo/Dictamen\norden\n---\nFallo/Dictamen\notra",true),/section_boundaries/);
});
test("published correction approval metadata preserves only its bound correction proof",()=>{
  const p={policy:SPAIN_PUBLISHED_CORRECTION_POLICY,hj:31575,previousVersionId:"fixture",humanApproval:false};
  const m=approvalSourceMetadata({hjId:"31575",spainSummaryCorrection:p,irrelevant:"discard",collection:{publishable:true}},true);
  assert.deepEqual(m.spainSummaryCorrection,p);
  assert.equal(m.hjId,"31575");
  assert.equal("irrelevant" in m,false);
});
test("invalid source identity cannot use the correction policy",async()=>{
  assert.equal(await verifySpainCorrectionSnapshot({id:"other",source_key:"es-tribunal-constitucional"}),null);
  await assert.rejects(correctedSpainSummary("other",{},"text","title"),/target_invalid/);
});
// Explicit remote mode verifies the current immutable production corpus in
// memory. It never fetches external provider text or writes to production.
test("all 52 actual immutable versions pass replacement schema, anchor and full-body integrity tests",{skip:!process.env.WORLDCONS_TEST_SPANISH_REPAIR_REMOTE},async()=>{
  for(const source of [...sourceChecks.records,...batch1SourceChecks.records,...batch2SourceChecks.records]){
    const sql="SELECT v.* FROM article_content_versions_p3 v WHERE id='"+source.versionId+"'";
    const stdout=execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","worldcons_core","--remote","--yes","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql],{encoding:"utf8",maxBuffer:16*1024*1024,windowsHide:true});
    const [old]=JSON.parse(stdout)[0].results;
    assert.equal(await spainCorrectionSha(old.cleaned_text),source.archivedBodyHash);
    assert.equal(await spainCorrectionSha(old.summary_json),source.oldSummaryHash);
    const summary=await correctedSpainSummary(source.id,old.summary_json,old.cleaned_text,source.title);
    const t=spainCorrectionTarget(source.id)!;
    const proof={policy:SPAIN_PUBLISHED_CORRECTION_POLICY,hj:source.hj,previousVersionId:source.versionId,previousSummaryHash:source.oldSummaryHash,
      archivedBodyHash:source.archivedBodyHash,officialBodyHash:source.officialBodyHash,orderHash:source.orderHash,officialOrderMatched:true,
      correctedSummaryHash:await sha256Canonical(summary),archivedCoverage:await spainCoverage(old.cleaned_text),
      officialCoverage:t.source.officialCoverage??{chars:source.officialChars,manifestHash:"a".repeat(64)},anchorsHash:await sha256Canonical({reasons:t.draft.reasonAnchors,opinions:t.draft.opinionAnchors}),
      ...(t.source.structuredOrder?{officialReasonsHash:t.source.officialReasonsHash,officialOpinionsHash:t.source.officialOpinionsHash}:{}),
      humanApproval:false,legalAccuracyVerified:false,coverageScope:"complete_hash_coverage_targeted_legal_review"};
    const row={...old,korean_title:summary.koreanTitle,summary_json:JSON.stringify(summary),source_metadata:JSON.stringify({...JSON.parse(old.source_metadata),spainSummaryCorrection:proof})};
    assert.ok(await verifySpainCorrectionSnapshot(row),source.title);
    assert.equal(await verifySpainCorrectionSnapshot({...row,cleaned_text:old.cleaned_text+"altered"}),null);
    assert.equal(await verifySpainCorrectionSnapshot({...row,korean_title:"임의 제목"}),null);
  }
});
