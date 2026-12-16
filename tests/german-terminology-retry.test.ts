import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { correctHeldGermanDraft } from "../workers/async-pipeline/src/german-548-disposition";
import { buildSummaryUserPrompt } from "@/lib/ai/prompts";
import type { NormalizedArticle } from "@/lib/sources/types";
import { buildIngestStageIdempotencyKey } from "@/lib/cloudflare/ingest-stages/contracts";
import { germanJob, germanRetryCommand, recoverGermanTerminology } from "../workers/async-pipeline/src/german-terminology-retry";

function migrate(db:SqliteD1){
  const applied=new Set([1,2,3,4,5,6,7,12,13,14]);
  for(const file of readdirSync(new URL("../d1/worldcons_core",import.meta.url)).filter(x=>/^\d{4}_.+\.sql$/.test(x)).sort())
    if(!applied.has(Number(file.slice(0,4))))db.db.exec(readFileSync(new URL("../d1/worldcons_core/"+file,import.meta.url),"utf8"));
}
const id = "c89f38a4-9e43-4981-8657-68c3661d2428";
const hash = "9b72e11f68940fc9810a59b1f7f05a63e7b350b65c7bf92d2aaa07e11dd10c76";
const url = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/rk20261021_1bvr054826.html?nn=68112";
const ecli = "ECLI:DE:BVerfG:2026:rk20261021.1bvr054826";
const code = "summary_gateway.legal_evidence_review_required";
const error = code + ":unreliable_legal_terminology";
const now = "2026-12-15T21:08:45.769Z";
const text = "- 1 BvR 548/26 -\nIn dem Verfahren hat die 3. Kammer des Ersten Senats des Bundesverfassungsgerichts durch\n" + ecli;
const metadata = { bverfgOfficialSupplement:true, caseNumber:"1 BvQ 68/26", ecli, discoveryIndex:"official-listing",
  collection:{sourceTextAvailable:true,sourceUrlVerified:true,publishable:true}, officialIdentityVerification:"bverfg-ecli-exact-v1" };
function fixture() {
  const coreDb = new SqliteD1(), ingestDb = new SqliteD1("ingest");
  migrate(coreDb);
  coreDb.db.prepare(`UPDATE articles SET id=?,source_key='de-bverfg',canonical_url=?,original_url=?,original_title='Beschluss',
    original_published_at='2026-10-21T00:00:00.000Z',cleaned_text=?,content_hash=?,source_metadata=?,status='failed_summary',
    translation_status='failed',review_state='needs_triage',summary_json=NULL,lifecycle_revision='3',lifecycle_processing_state='ready',
    lifecycle_review_state='needs_review',lifecycle_attention_state='active',lifecycle_attention_source='processing',
    lifecycle_attention_severity='high',lifecycle_attention_retryable=0,lifecycle_attention_code=?,error_class=?,error_context=?`)
    .run(id,url,url,text,hash,JSON.stringify(metadata),code,code,JSON.stringify({message:error}));
  function event(n:number,reason:string) {
    coreDb.db.prepare(`INSERT INTO article_lifecycle_events_p2 (id,article_id,idempotency_key,from_revision,to_revision,
      actor_type,actor_id,transition_source,reason_code,applied,review_state,attention_code,occurred_at)
      VALUES (?,?,?,?,?,'summary_worker','m8-summary-drain','summary.generate',?,1,?,?,?)`)
      .run("event"+n,id,"key"+n,String(n-1),String(n),"legacy.summary."+reason,n===2?"unreviewed":"needs_review",n===2?null:code,now);
  }
  event(2,"started"); event(3,"failed");
  ingestDb.db.prepare(`INSERT INTO ingest_stage_jobs (id,idempotency_key,stage,article_id,source_key,source_version,content_hash,
    status,attempt_count,claimed_fencing_token,last_error_code,last_error_summary,payload_ref,created_at,updated_at,completed_at,last_failure_retryable)
    VALUES (?,?,'translate',?,'de-bverfg',?,?,'dead_letter',1,'1','ingest_stage.translate_call_failed',?,
    'stages/ingest-crawl/de-bverfg/fixture.json',?,?,?,0)`).run(germanJob,buildIngestStageIdempotencyKey({
      stage:"translate",articleId:id,sourceVersion:hash,contentHash:hash}),id,hash,hash,error,now,now,now);
  ingestDb.db.prepare(`INSERT INTO ingest_stage_job_events(id,job_id,event_type,stage,fencing_token,safe_details,occurred_at)
    VALUES ('terminal',?,'job_dead_lettered','translate','1','{"errorCode":"ingest_stage.translate_call_failed","attemptCount":1}',?)`)
    .run(germanJob,now);
  async function generate(label = "제1재판부 제3지정재판부") {
    event(4,"started"); event(5,"completed");
    const summary = {koreanTitle:"헌법소원",originalTitle:"Beschluss",summary:{coreSummary:[label],referencedProvisions:[],
      background:"혼인계약",caseStructure:"헌법소원",implications:"",practicalNotes:""},entities:[],tags:[],categories:[],riskFlags:[],
      aiMetadata:{provider:"cloudflare-ai-gateway",model:"test",generatedAt:"2026-12-16T01:00:00.000Z"}};
    coreDb.db.prepare(`UPDATE articles SET summary_json=?,status='summarized',review_state='summarized',lifecycle_revision='5',
      lifecycle_processing_state='complete',translation_status='translated',translation_provider='cloudflare-ai-gateway',error_class=NULL`)
      .run(JSON.stringify(summary));
  }
  return {coreDb,ingestDb,generate,close:()=>{coreDb.close();ingestDb.close();}};
}
test("separate the non-acceptance order from both the grounds and lower-court outcomes", async t=>{
  const ctx=fixture(); t.after(ctx.close);
  await ctx.generate("독일 연방헌법재판소는 헌법소원에 대해 이를 기각 및 각하 결정함.");
  const draft=JSON.parse(String(ctx.coreDb.rows("articles")[0].summary_json));
  const body=text+" beschlossen:\nDie Verfassungsbeschwerde wird nicht zur Entscheidung angenommen.\nG r ü n d e :\n"+
    "Sie ist teilweise unzulässig (1) und im Übrigen offensichtlich unbegründet (2). "+
    "Willkürlich ist die gegenteilige Annahme des Oberlandesgerichts aber nicht.";
  const source={sourceKey:"de-bverfg",cleanedText:body,originalTitle:"Beschluss"};
  assert.match(buildSummaryUserPrompt(source as NormalizedArticle),/불수리/);
  assert.equal(auditLegalEvidence(source,draft).findings[0].code,"german_nonacceptance_misstated");
  assert.equal(auditLegalEvidence({...source,cleanedText:"Gründe: "+body},draft).status,"pass");
  assert.equal(auditLegalEvidence({...source,sourceKey:"us-scotus"},draft).status,"pass");
  const edited=correctHeldGermanDraft(draft,body);
  assert.equal(auditLegalEvidence(source,edited).status,"pass");
  assert.match(edited.koreanTitle,/불수리/);
  assert.throws(()=>correctHeldGermanDraft(draft,body.replace("Willkürlich","")),/grounds_changed/);
  for(const value of ["1심은 청구를 기각했다.", "헌법소원을 기각한 것이 아니다.", "헌법소원 중 일부는 부적법하다."]) {
    draft.summary.coreSummary=[value];
    assert.equal(auditLegalEvidence(source,draft).status,"pass");
  }
});
const inspect = germanRetryCommand({mode:"inspect-de-terminology",jobId:germanJob})!;
const unexpected = async () => {throw Error("unexpected RPC");};
test("reject tampered operator commands and changed source or intervention before generation",async t=>{
  const ctx=fixture(); t.after(ctx.close);
  for(const change of [{jobId:"*"},{summary:"override"},{seal:"abc"}])
    assert.throws(()=>germanRetryCommand({jobId:germanJob,mode:"retry-de-terminology",seal:"0".repeat(64),...change}),/invalid_command/);
  const {seal}=await recoverGermanTerminology(ctx,inspect,unexpected);
  ctx.coreDb.db.prepare("UPDATE articles SET cleaned_text=?").run(text+" changed");
  await assert.rejects(recoverGermanTerminology(ctx,{mode:"retry-de-terminology",seal:seal!},unexpected),/stale_seal/);
  ctx.coreDb.db.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify({...metadata,review:{}}));
  await assert.rejects(recoverGermanTerminology(ctx,inspect,unexpected),/evidence_changed/);
});
test("a bad panel translation or adjacent docket keeps the job held", async t=>{
  for(const bad of ["제1센트", "다른 사건 1 BvQ 68/26"]) {
    const ctx=fixture(); t.after(ctx.close);
    await ctx.generate(bad);
    await assert.rejects(recoverGermanTerminology(ctx,inspect,unexpected),/audit_failed/);
    assert.equal(ctx.ingestDb.rows("ingest_stage_jobs")[0].status,"dead_letter");
  }
});
test("a separate seal gates release and normal redrive without publishing or human approval",async t=>{
  const ctx=fixture(); t.after(ctx.close);
  const {seal}=await recoverGermanTerminology(ctx,inspect,unexpected);
  await assert.rejects(recoverGermanTerminology(ctx,{mode:"resume-de-terminology",seal:seal!},unexpected),/no_summary/);
  let calls=0;
  const fresh=await recoverGermanTerminology(ctx,{mode:"retry-de-terminology",seal:seal!},async ()=>{
    calls++; await ctx.generate(); throw Error("lost RPC response");
  });
  assert.equal(calls,1);
  assert.equal(fresh.state,"held");
  assert.equal(ctx.coreDb.rows("articles")[0].lifecycle_review_state,"needs_review");
  await assert.rejects(recoverGermanTerminology(ctx,{mode:"resume-de-terminology",seal:seal!},unexpected),/stale_seal/);
  await recoverGermanTerminology(ctx,{mode:"resume-de-terminology",seal:fresh.seal!},unexpected);
  assert.equal(ctx.ingestDb.rows("ingest_stage_jobs")[0].status,"pending");
  assert.equal(ctx.coreDb.rows("article_publications_p3").length,0);
  const a=ctx.coreDb.rows("articles")[0];
  assert.equal(a.lifecycle_review_state,"unreviewed");
  assert.equal(JSON.parse(String(a.source_metadata)).caseNumber,"1 BvR 548/26");
  await assert.rejects(recoverGermanTerminology(ctx,inspect,unexpected),/job_changed/);
});
