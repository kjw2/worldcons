import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import {createHash} from "node:crypto";
import {SqliteD1,articleId} from "./helpers/e2e-core-fixture";
import {sha256Canonical} from "../lib/cloudflare/e2e/contracts";
import {buildIngestStageQueueMessage,INGEST_STAGE_NAMES,INGEST_STAGE_QUEUES,type IngestStage} from "../lib/cloudflare/ingest-stages/contracts";
import {claimIngestStageJobs,registerIngestStageJob} from "../lib/cloudflare/ingest-stages/repository";
import {completeStageAndRegisterNext} from "../lib/cloudflare/ingest-stages/dispatcher";
import {resolveIngestStageRolloutGate} from "../lib/cloudflare/ingest-stages/flags";
import {createIngestStageHandlers,type IngestStageRawBucket} from "../workers/async-pipeline/src/ingest-stage-handlers";
import {consumeIngestStageBatch} from "../workers/async-pipeline/src/ingest-stage-consumer";
import {crawlNativeStageCandidate,nativeStageCandidateId,type NativeCrawlerBindings,type NativeStageCandidate} from "../workers/async-pipeline/src/native-crawler";
import {seedSpainBodyArchiveRecovery,spainBodyArchiveTarget} from "../workers/async-pipeline/src/spain-body-archive-recovery";
import {P5_OPERATIONAL_LIFECYCLE_SQL,classifyP5Lifecycle} from "../lib/admin/p5/lifecycle-evidence";
import {evaluateP5Slas} from "../lib/admin/p5/evaluator";
import {unavailableP5HealthEvidenceFromD1} from "../lib/admin/p5/d1-health-repository";
import {resolveP5OperationalPolicy} from "../lib/admin/p5/policy";

const SOURCE="es-tribunal-constitucional",HJ="32171";
const url="https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/"+HJ;
const oldTime="2026-11-16T22:00:00.000Z",now="2026-12-07T21:45:00.000Z",fetchedAt="2026-12-07T21:45:14.840Z",done="2026-12-07T21:45:18.770Z",later="2026-12-07T23:50:00.000Z";
const title="SENTENCIA 75/2026, 2026-11-16",date="2026-11-16T00:00:00.000Z";
const text=title+"\n"+url,hash=(v:string)=>createHash("sha256").update(v).digest("hex");
const review={required:true,reason:"official_source_body_unavailable"};
const candidate:NativeStageCandidate={sourceKey:SOURCE,url,title,publishedAt:date,contentType:"decision",
 metadata:{caseNumber:"75/2026",collection:{},discoveryIndex:"tracked-pending-body",hjId:HJ,resolutionType:"SENTENCIA",review}};
function fixture(t:TestContext){
 const core=new SqliteD1(),ingest=new SqliteD1("ingest"),search=new SqliteD1("search");
 t.after(()=>{core.close();ingest.close();search.close();});
 const values=new Map<string,Uint8Array>();
 const bucket:IngestStageRawBucket={async put(k,v){values.set(k,v.slice());},async get(k){const v=values.get(k);return v?{arrayBuffer:async()=>new Uint8Array(v).buffer}:null;}};
 const bindings={WORLDCONS_CORE:core,WORLDCONS_INGEST:ingest,WORLDCONS_RAW:bucket} as unknown as NativeCrawlerBindings;
 const metadata={...candidate.metadata,sourceTextStatus:"awaiting_hj_full_text",collection:{publishable:false,sourceTextAvailable:false,sourceUrlVerified:true,strictSourceTextAvailable:true}};
 core.db.prepare(`UPDATE articles SET source_key=?,jurisdiction='Spain',content_type='decision',canonical_url=?,original_url=?,
 original_title=?,original_published_at=?,status='metadata_only',review_state='needs_triage',summary_json=NULL,korean_title=NULL,
 cleaned_text=?,content_hash=?,source_metadata=?,fetched_at=?,updated_at=?,translation_status='not_required',
 lifecycle_collection_state='metadata_only',lifecycle_processing_state='not_ready',lifecycle_review_state='needs_review',
 lifecycle_attention_state='active',lifecycle_attention_source='collection',lifecycle_attention_severity='low',lifecycle_attention_retryable=1,
 lifecycle_attention_code='collection.metadata_only',lifecycle_review_changed_at=?,lifecycle_attention_raised_at=? WHERE id=?`).run(
 SOURCE,url,url,title,date,text,hash(text.replace(/\s+/g," ").trim()),JSON.stringify(metadata),oldTime,oldTime,oldTime,oldTime,articleId);
 let requests=0;
 const fetcher:typeof fetch=async(input)=>{
  if(String(input).endsWith("/robots.txt"))return new Response("User-agent: *\nAllow: /\nCrawl-delay: 0");
  assert.match(String(input),/\/Resolucion\/Api\/json\/32171$/);
  requests++;
  return Response.json({TIPO_RESOLUCION:"SENTENCIA",NUMERO_RESOLUCION:75,ANNO_RESOLUCION:2026,FECHA_REGISTRO:"16/11/2026 0:00:00",CONTENIDO_IRRELEVANTE_PARA_INTERNET:false,AVISO:"Este auto no incorpora doctrina constitucional."});
 };
 const handlers=createIngestStageHandlers({crawlerBindings:bindings,rawBucket:bucket,fetch:fetcher,
  e2e:{sources:[SOURCE],search,verification:{apiBaseUrl:"https://fixture.example/api",deploymentRef:"fixture:body-recheck"}}});
 const put=async(prefix:string,x:unknown)=>{const digest=await sha256Canonical(x),ref=prefix+digest+".json";await bucket.put(ref,new TextEncoder().encode(JSON.stringify(x)));return {digest,ref};};
 const claim=async(stage:IngestStage,at:string,jobId:string)=>{const rows=await claimIngestStageJobs(ingest,{stage,workerId:"test",now:at,jobId,limit:1,leaseSeconds:300});assert.equal(rows.length,1);return rows[0];};
 const consume=async(stage:IngestStage,at:string,jobId:string)=>{
  const job=await claim(stage,at,jobId);
  const msg=buildIngestStageQueueMessage({stage,jobId,articleId:job.article_id,sourceVersion:job.source_version,contentHash:job.content_hash,fencingToken:job.claimed_fencing_token!,enqueuedAt:at});
  const result=await consumeIngestStageBatch({queue:INGEST_STAGE_QUEUES[stage],messages:[{body:msg,ack(){},retry(){throw Error("unexpected queue retry");}}]},
   {gate:resolveIngestStageRolloutGate(true,"production",INGEST_STAGE_NAMES.join(",")),ingestDb:ingest,coreDb:core,handlers,env:{},now:at,invalidRetryDelaySeconds:60});
  assert.equal(result.completed,1,JSON.stringify(result));return job;
 };
 const row=()=>core.rows("articles")[0];
 const setup=async()=>{
  const nativeId=await nativeStageCandidateId(SOURCE,url);
  const d=await put("stages/ingest-discovery/"+SOURCE+"/",candidate);
  const old=(await registerIngestStageJob(ingest,{stage:"normalize",sourceKey:SOURCE,articleId:nativeId,sourceVersion:date,contentHash:hash(text),payloadRef:"old.json",now:oldTime})).job;
  ingest.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=?,result_ref=? WHERE id=?").run(oldTime,articleId,old.id);
  const crawl=(await registerIngestStageJob(ingest,{stage:"crawl",sourceKey:SOURCE,articleId:nativeId,sourceVersion:"discovery-snapshot-v1:"+d.digest+":body-recheck:2026-12-07",contentHash:d.digest,payloadRef:d.ref,now})).job;
  return {nativeId,old,crawl};
 };
 return {core,ingest,search,values,bucket,bindings,fetcher,put,claim,consume,setup,row,requests:()=>requests};
}

test("daily Spanish pending-body crawl keeps observation identity across normalize while old equal-body child is immutable",async t=>{
 const f=fixture(t),{old,crawl}=await f.setup();
 await f.consume("crawl",now,crawl.id);
 const child=f.ingest.rows("ingest_stage_jobs").find(j=>j.stage==="normalize"&&j.id!==old.id);
 assert.ok(child);assert.equal(child.source_version,crawl.source_version);assert.equal(child.content_hash,old.content_hash);assert.equal(child.status,"pending");
 await f.consume("normalize",done,String(child.id));
 assert.equal(f.row().fetched_at,now);
 assert.equal(f.row().status,"metadata_only");assert.equal(f.row().summary_json,null);
 assert.equal(JSON.parse(String(f.row().source_metadata)).officialHjBodySnapshot.bodyAvailable,false);
 assert.equal(f.ingest.rows("ingest_stage_jobs").find(j=>j.id===old.id)?.completed_at,oldTime);
 assert.equal(f.ingest.rows("ingest_stage_jobs").length,3);assert.equal(f.requests(),1);
 assert.equal(f.core.rows("article_publications_p3").length,0);
});

async function archived(t:TestContext){
 const f=fixture(t),{old,crawl,nativeId}=await f.setup();
 const fresh=await crawlNativeStageCandidate(structuredClone(candidate),f.bindings,{fetch:f.fetcher});
 assert.equal(fresh.text,text);
 const a=await f.put("stages/ingest-crawl/"+SOURCE+"/",{candidate:fresh.candidate,text:fresh.text,canonicalUrl:fresh.canonicalUrl,fetchedAt});
 const leased=await f.claim("crawl",now,crawl.id);
 const complete=await completeStageAndRegisterNext({ingestDb:f.ingest,jobId:crawl.id,fencingToken:leased.claimed_fencing_token!,
  resultRef:url,nextSourceVersion:date,nextContentHash:hash(text),nextPayloadRef:a.ref,now:done});
 assert.equal(complete.nextJobId,old.id);
 const target={hjId:HJ,articleId,crawlId:crawl.id,oldNormalizeId:old.id,artifactHash:a.digest,fetchedAt};
 const seed=()=>seedSpainBodyArchiveRecovery({core:f.core,ingest:f.ingest,bucket:f.bucket,target,now:later});
 return {...f,old,crawl,target,seed,nativeId,artifact:a};
}
test("exact archived observation replays ordinary normalization without another source fetch or publication",async t=>{
 const f=await archived(t);
 assert.equal(spainBodyArchiveTarget("99999"),undefined);
 const before=f.row(),seed=await f.seed();
 assert.equal(seed.created,true);
 assert.deepEqual(f.row(),before);
 assert.equal((await f.seed()).jobId,seed.jobId);
 await f.consume("normalize",later,seed.jobId);
 assert.equal(f.row().fetched_at,fetchedAt);
 assert.equal(f.row().content_hash,before.content_hash);
 assert.equal(f.row().lifecycle_review_state,"needs_review");
 assert.equal(f.row().lifecycle_attention_state,"active");
 assert.equal(f.row().status,"metadata_only");assert.equal(f.row().summary_json,null);
 assert.equal(f.requests(),1,"recovery and normalize do not fetch HJ");
 assert.equal(f.core.rows("article_publications_p3").length,0);
 assert.equal(f.ingest.rows("ingest_stage_jobs").length,3);
 assert.equal((await f.seed()).status,"succeeded");
});
test("archived body recheck fails closed on corrupted artifact or changed protected core",async t=>{
 const f=await archived(t);
 const bytes=f.values.get(f.artifact.ref)!;
 f.values.set(f.artifact.ref,new TextEncoder().encode("{}"));
 await assert.rejects(f.seed(),/artifact_hash/);
 f.values.set(f.artifact.ref,bytes);
 f.core.db.prepare("UPDATE articles SET review_state='closed_private' WHERE id=?").run(articleId);
 await assert.rejects(f.seed(),/core_snapshot/);
 assert.equal(f.ingest.rows("ingest_stage_jobs").length,2);
});

test("operational lifecycle separates verified external source wait but detects stale checks, missing proof, human holds and full retirement",async t=>{
 const f=await archived(t),seed=await f.seed();await f.consume("normalize",later,seed.jobId);
 const ageAt=new Date("2026-12-07T23:55:00.000Z"),policy=resolveP5OperationalPolicy({});
 const calc=async(at:Date)=>{
  const [r]=(await f.core.prepare(P5_OPERATIONAL_LIFECYCLE_SQL).bind(at.toISOString()).all<Record<string,unknown>>()).results!;
  return classifyP5Lifecycle(r,at);
 };
 const raw=await calc(ageAt);assert.ok(raw?.sourceWaiting);assert.equal(raw.backlogCount,1);assert.equal(raw.sourceWaiting.count,1);assert.equal(raw.sourceWaiting.actionableCount,0);
 assert.ok(raw.oldestReviewAgeSeconds!>3*86400);
 const ev=unavailableP5HealthEvidenceFromD1(oldTime,ageAt.toISOString(),"operational");ev.available=true;ev.lifecycle=raw;
 const result=()=>evaluateP5Slas(ev,policy);
 assert.equal(result().find(x=>x.key==="lifecycle.review")?.status,"healthy");
 assert.equal(result().find(x=>x.key==="lifecycle.source_recheck")?.status,"healthy");
 ev.scope="full";assert.equal(result().find(x=>x.key==="lifecycle.review")?.status,"critical");assert.equal(result().find(x=>x.key==="lifecycle.source_recheck"),undefined);
 ev.scope="operational";ev.lifecycle=(await calc(new Date("2026-12-12T00:00:00.000Z")))!;
 assert.equal(result().find(x=>x.key==="lifecycle.source_recheck")?.status,"critical");
 const metadata=String(f.row().source_metadata),m=JSON.parse(metadata);delete m.officialHjBodySnapshot;
 f.core.db.prepare("UPDATE articles SET source_metadata=? WHERE id=?").run(JSON.stringify(m),articleId);
 ev.lifecycle=(await calc(ageAt))!;assert.equal(ev.lifecycle.sourceWaiting?.count,0);assert.equal(result().find(x=>x.key==="lifecycle.review")?.status,"critical");
 f.core.db.prepare("UPDATE articles SET source_metadata=?,review_state='closed_private' WHERE id=?").run(metadata,articleId);
 ev.lifecycle=(await calc(ageAt))!;assert.equal(ev.lifecycle.sourceWaiting?.count,0);
 assert.equal(await classifyP5Lifecycle({backlog_count:101,unresolved_anomaly_count:0,backlog_details:"[]"},ageAt),null);
});
