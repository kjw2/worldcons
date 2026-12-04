import assert from "node:assert/strict";
import test from "node:test";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { readSpainOfficialAdvisorySnapshot, type NativeCrawlerBindings } from "../workers/async-pipeline/src/native-crawler";
import { applySpainFullSourceResummary, isPreparedSpainResummary, parseSpainResummaryCommand, prepareSpainFullSourceResummary } from "../workers/async-pipeline/src/spain-full-source-resummary";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HJ = 32154;
const URL = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/"+HJ;
const DATE = "2026-10-20T00:00:00.000Z";
const TITLE = "SENTENCIA 71/2026, 2026-10-20";
const NOW = "2026-12-04T03:00:00.000Z";
const JOB = "fixture-job";
const payload = {
  ID: HJ,TIPO_RESOLUCION:"SENTENCIA",NUMERO_RESOLUCION:71,ANNO_RESOLUCION:2026,FECHA_REGISTRO:"20/10/2026 0:00:00",
  CONTENIDO_IRRELEVANTE_PARA_INTERNET:false,
  RESOLUCIONES_ANTECEDENTES:[{TEXTO:"Antecedentes del caso. ".repeat(1000)}],
  RESOLUCIONES_FUNDAMENTOS:[{TEXTO:"Fundamentos juridicos de la sentencia. ".repeat(1000)}],
  RESOLUCIONES_DICTAMEN:[{TEXTO:"Se resuelve el recurso."}],
};
const bindings = {} as NativeCrawlerBindings;
const fetcher = (p:Record<string,unknown>): typeof fetch => async input => {
  const url = String(input);
  if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\nCrawl-delay: 0");
  if (url.endsWith("/Resolucion/Api/json/"+HJ)) return new Response(JSON.stringify(p));
  throw Error("unexpected_request");
};
async function fixture(t:{after(fn:()=>void):void}, unreviewed=false) {
  const core = new SqliteD1(), ingest = new SqliteD1("ingest");
  t.after(()=>{core.close();ingest.close();});
  const official = await readSpainOfficialAdvisorySnapshot(HJ,bindings,{fetch:fetcher(payload)});
  const metadata = {hjId:String(HJ),sourceTextStatus:"available",
    collection:{publishable:true,sourceTextAvailable:true,sourceUrlVerified:true,strategy:"fetch"},
    collectionSafety:{publishable:true,contenidoIrrelevanteParaInternet:false},
    ...(unreviewed?{}:{review:{required:true,reason:"summary_risk_flags",riskFlags:["source_text_incomplete"]}})};
  const old = {...validSummary,originalTitle:TITLE,riskFlags:["source_text_incomplete"]};
  core.db.prepare(`INSERT INTO articles (id,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,
    original_title,original_published_at,discovered_at,fetched_at,status,slug,translation_status,cleaned_text,content_hash,summary_json,source_metadata,created_at,updated_at,
    review_state,lifecycle_revision,lifecycle_collection_state,lifecycle_processing_state,lifecycle_review_state,lifecycle_attention_state)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(ID,"es-tribunal-constitucional","Spain","Tribunal Constitucional","decision",URL,URL,"es",TITLE,DATE,NOW,NOW,"summarized","fixture-spain","translated",official.text,official.contentHash,JSON.stringify(old),JSON.stringify(metadata),NOW,NOW,"summarized",4,"source_text_ready","complete",unreviewed?"unreviewed":"needs_review","clear");
  ingest.db.prepare(`INSERT INTO ingest_stage_jobs (id,idempotency_key,stage,article_id,source_key,source_version,content_hash,status,attempt_count,claimed_fencing_token,last_error_code,payload_ref,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(JOB,"fixture-key","public-judgment",ID,"es-tribunal-constitucional",official.contentHash,official.contentHash,"dead_letter",1,"1","e2e.automatic_approval_review_required","stages/ingest-crawl/fixture",NOW,NOW);
  const ctx={coreDb:core,ingestDb:ingest,bindings,fetch:fetcher(payload)};
  const current=()=>core.db.prepare("SELECT * FROM articles WHERE id=?").get(ID)!;
  const job=()=>ingest.db.prepare("SELECT * FROM ingest_stage_jobs WHERE id=?").get(JOB)!;
  const prepare=async()=>{const p=await prepareSpainFullSourceResummary(ctx,ID);assert.ok(isPreparedSpainResummary(p),JSON.stringify(p));return p;};
  const summarize=(flags:string[]=[])=>{
    const now=new Date().toISOString();
    const summary={...validSummary,originalTitle:TITLE,riskFlags:flags,aiMetadata:{provider:"cloudflare-ai-gateway",model:"fixture",generatedAt:now}};
    core.db.prepare("UPDATE articles SET summary_json=?,korean_title=?,translation_provider='cloudflare-ai-gateway',updated_at=? WHERE id=?")
      .run(JSON.stringify(summary),summary.koreanTitle,now,ID);
  };
  return {core,ingest,official,metadata,old,ctx,current,job,prepare,summarize};
}

test("explicit IAM command only: no duplicate or arbitrary targets",()=>{
  const good={schemaVersion:1,mode:"resummarize-incomplete-source",action:"apply",articleIds:[ID]};
  assert.ok(parseSpainResummaryCommand(good));
  for(const v of [{...good,articleIds:[ID,ID]},{...good,articleIds:["x"]},{...good,articleIds:[]},{...good,force:true},{...good,action:"publish"}])
    assert.equal(parseSpainResummaryCommand(v),null);
});

test("preview verifies exact official complete source without changing core or job",async t=>{
  const f=await fixture(t), before=f.current(), oldJob=f.job();
  const p=await f.prepare();
  assert.ok(p.sourceChars>40000);
  assert.deepEqual(f.current(),before);
  assert.deepEqual(f.job(),oldJob);
  assert.equal((await prepareSpainFullSourceResummary({...f.ctx,fetch:fetcher({...payload,CONTENIDO_IRRELEVANTE_PARA_INTERNET:true})},ID)).state,"official_snapshot_mismatch");
  assert.equal((await prepareSpainFullSourceResummary({...f.ctx,fetch:fetcher({...payload,RESOLUCIONES_DICTAMEN:[{TEXTO:"Texto diferente."}]})},ID)).state,"official_snapshot_mismatch");
});

test("fresh verified summary clears only the old machine flag and uses fenced redrive",async t=>{
  const f=await fixture(t), prepared=await f.prepare(), before=f.current();
  let calls=0;
  const result=await applySpainFullSourceResummary(f.ctx,prepared,async guard=>{
    calls++;assert.deepEqual(guard,prepared.guard);f.summarize();
  });
  assert.equal(calls,1);
  assert.equal(result.state,"summary_verified",JSON.stringify(result));
  assert.equal(result.redrive,"redriven");
  assert.equal(f.current().lifecycle_review_state,"unreviewed");
  assert.equal(f.current().cleaned_text,before.cleaned_text);
  assert.equal(f.current().content_hash,before.content_hash);
  const m=JSON.parse(String(f.current().source_metadata));
  assert.equal(m.review,undefined);
  assert.equal(m.summaryRiskRecheck.humanApproval,false);
  assert.equal(f.job().status,"pending");
  assert.equal(f.ingest.rows("ingest_stage_redrive_records").length,1);
  assert.equal(f.core.rows("article_publications_p3").length,0);
});

test("new risk flags remain held and no stage is requeued",async t=>{
  const f=await fixture(t), prepared=await f.prepare();
  const result=await applySpainFullSourceResummary(f.ctx,prepared,async()=>f.summarize(["translation_uncertain"]));
  assert.equal(result.state,"summary_risk_retained");
  assert.equal(f.current().lifecycle_review_state,"needs_review");
  assert.equal(f.job().status,"dead_letter");
  assert.equal(f.ingest.rows("ingest_stage_redrive_records").length,0);
});

test("lost response after durable replacement is checked, never repeated",async t=>{
  const f=await fixture(t,true), prepared=await f.prepare();let calls=0;
  const result=await applySpainFullSourceResummary(f.ctx,prepared,async()=>{calls++;f.summarize();throw Error("response_lost");});
  assert.equal(result.redrive,"redriven",JSON.stringify(result));
  assert.equal(calls,1);
  assert.deepEqual(JSON.parse(String(f.current().source_metadata)),f.metadata);
});

test("stale source or unrelated review is never overwritten",async t=>{
  const f=await fixture(t), prepared=await f.prepare();
  f.core.db.prepare("UPDATE articles SET source_metadata=? WHERE id=?").run(JSON.stringify({...f.metadata,review:{required:true,reason:"manual_hold"}}),ID);
  assert.equal((await applySpainFullSourceResummary(f.ctx,prepared,async()=>{throw Error("must_not_call");})).state,"snapshot_changed");
  assert.equal((await prepareSpainFullSourceResummary(f.ctx,ID)).state,"protected_other_state");
  assert.equal(f.job().status,"dead_letter");
});
