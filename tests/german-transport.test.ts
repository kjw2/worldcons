import assert from "node:assert/strict";
import test from "node:test";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { ingestStageQueueMessageId } from "@/lib/cloudflare/ingest-stages/contracts";
import { claimIngestStageJobs, failIngestStageJob, getIngestStageJobById, registerIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { captureDiscoverySnapshot, reserveDiscoveryCandidates } from "@/lib/cloudflare/ingest-stages/discovery-coverage";
import { germanTransportChecks, transportSuccessor } from "@/lib/cloudflare/ingest-stages/german-transport";
import type { NativeStageCandidate } from "../workers/async-pipeline/src/native-crawler";

const sourceKey="de-bverfg", first="2026-12-17T21:05:00.000Z", next="2026-12-18T21:05:00.000Z";
const api:NativeStageCandidate={sourceKey,url:"https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE123456789",
  contentType:"decision",title:"Test",metadata:{}};
const web={...api,url:"https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/rk20261119_1bvr000123.html?nn=68112"};

function fixture(t:test.TestContext) {
  const db=new SqliteD1("ingest"), core=new SqliteD1(false), objects=new Map<string,Uint8Array>();
  t.after(()=>{db.close();core.close();});
  const bucket={
    async put(key:string,value:Uint8Array){objects.set(key,value);},
    async get(key:string){const item=objects.get(key);return item?{async arrayBuffer(){return Uint8Array.from(item).buffer;}}:null;}
  };
  async function scan(now:string,candidates:NativeStageCandidate[],limit=1) {
    const jobId=crypto.randomUUID();
    db.db.prepare(`INSERT INTO ingest_stage_jobs(id,idempotency_key,stage,article_id,source_key,source_version,content_hash,
      status,claimed_fencing_token,lease_expires_at,created_at,updated_at) VALUES (?,?,'discovery','daily',?,'day','hash',
      'leased','1','2027-01-01',?,?)`).run(jobId,jobId,sourceKey,now,now);
    const snapshot=await captureDiscoverySnapshot(db,core,bucket,{jobId,now,fencingToken:"1"},
      {sourceKey,candidates,rangeDays:60,recheckLimit:limit,coverage:"api-window"});
    await reserveDiscoveryCandidates(db,bucket,{sources:[sourceKey],owner:"fixture",now});
    return snapshot;
  }
  async function exhaust(now:string,code:string) {
    db.db.exec("UPDATE ingest_stage_jobs SET attempt_count=7 WHERE stage='crawl' AND status='pending'");
    const [job]=await claimIngestStageJobs(db,{stage:"crawl",workerId:"worldcons-ingest:fixture",limit:1,now,leaseSeconds:300});
    const message=await ingestStageQueueMessageId({stage:"crawl",idempotencyKey:job.idempotency_key});
    db.db.prepare(`INSERT INTO ingest_stage_dispatch_outbox(id,job_id,idempotency_key,stage,queue_name,message_id,payload,
      status,created_at,updated_at,dispatched_at) VALUES (?,?,?,'crawl','crawl',?,'{}','dispatched',?,?,?)`)
      .run(crypto.randomUUID(),job.id,job.idempotency_key,message,now,now,now);
    const failure=await failIngestStageJob(db,{jobId:job.id,fencingToken:job.claimed_fencing_token!,stage:"crawl",errorCode:code,retry:true,now});
    assert.equal(failure?.status,"dead_letter");
    return (await getIngestStageJobById(db,job.id))!;
  }
  return {db,bucket,objects,scan,exhaust,crawls:()=>db.rows("ingest_stage_jobs").filter(j=>j.stage==="crawl")};
}

test("German 525 uses one later slot, keeps the terminal immutable and never chains another 525 budget",async t=>{
  const f=fixture(t);
  await f.scan(first,[api]);
  const parent=await f.exhaust(first,"neuris.http_525");
  await f.scan("2026-12-18T20:59:59.000Z",[api]);
  assert.equal(f.crawls().length,1);
  const check=await f.scan(next,[api]);
  assert.ok(check.items[0].sourceVersion.endsWith(":tls-525:"+parent.id));
  const replay=await f.scan(next,[api]);
  assert.equal(replay.items[0].sourceVersion,check.items[0].sourceVersion);
  assert.equal(f.crawls().length,2);
  assert.deepEqual(await getIngestStageJobById(f.db,parent.id),parent);
  await f.exhaust(next,"neuris.http_525");
  await f.scan("2026-12-19T21:05:00.000Z",[api]);
  assert.equal(f.crawls().length,2);
  assert.ok(f.crawls().every(j=>j.status==="dead_letter" && j.max_attempts===8));
  assert.equal(f.db.rows("ingest_stage_redrive_records").length,0);
});

test("missing court listing needs the original hash, exact dispatch and intact terminal event",async t=>{
  const f=fixture(t);
  await f.scan(first,[web]);
  const parent=await f.exhaust(first,"crawler.http_525");
  const check=()=>germanTransportChecks(f.db,f.bucket,next,[],1);
  assert.equal((await check()).size,1);
  for(const sql of ["DELETE FROM ingest_stage_dispatch_outbox","DELETE FROM ingest_stage_job_events",
    "UPDATE ingest_stage_dispatch_outbox SET message_id='other'","UPDATE ingest_stage_jobs SET last_failure_retryable=0",
    "UPDATE ingest_stage_jobs SET max_attempts=16","UPDATE ingest_discovery_items_v1 SET canonical_url='https://example.org/'"]){
    f.db.db.exec("SAVEPOINT bad;"+sql);
    assert.equal((await check()).size,0,sql);
    f.db.db.exec("ROLLBACK TO bad; RELEASE bad");
  }
  const key=parent.payload_ref!, bytes=f.objects.get(key)!;
  f.objects.set(key,new TextEncoder().encode("{}"));
  assert.equal((await check()).size,0);
  f.objects.set(key,bytes);
  assert.equal((await germanTransportChecks(f.db,f.bucket,next,[{...web,title:"changed"}],1)).size,0);
  const snapshot=await f.scan(next,[]);
  assert.equal(snapshot.items[0].url,web.url);
  assert.equal(f.crawls().length,2);
  const probe=f.crawls()[1];
  const succeeded=f.db.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',claimed_by='worldcons-ingest:test',attempt_count=1,claimed_fencing_token='1',completed_at=?,result_ref='body' WHERE id=?");
  succeeded.run(next,probe.id);
  assert.equal(await transportSuccessor(f.db,parent,next),undefined);
  const {job:n}=await registerIngestStageJob(f.db,{stage:"normalize",sourceKey,articleId:parent.article_id,
    sourceVersion:"normalize",contentHash:"c".repeat(64),now:next});
  succeeded.run(next,n.id);
  const event=f.db.db.prepare("INSERT INTO ingest_stage_job_events(id,job_id,event_type,stage,fencing_token,safe_details,occurred_at) VALUES (?,?,?,?,'1',?,?)");
  for(const j of [probe,n])event.run("job-succeeded:"+j.id+":1",j.id,"job_succeeded",j.stage,"{}",next);
  assert.equal(await transportSuccessor(f.db,parent,next),undefined);
  event.run("job-advanced:"+probe.id+":1",probe.id,"job_stage_advanced","crawl",JSON.stringify({nextKey:n.idempotency_key,nextStage:"normalize"}),next);
  const proof=await transportSuccessor(f.db,parent,next);
  assert.equal(proof?.crawlId,probe.id);
  assert.equal(proof?.normalizeId,n.id);
  f.db.db.exec("UPDATE ingest_stage_jobs SET claimed_fencing_token='2' WHERE stage='normalize'");
  assert.equal(await transportSuccessor(f.db,parent,next),undefined);
});

test("one slot checks the oldest failure while fresh candidates still progress",async t=>{
  const f=fixture(t);
  await f.scan(first,[web]);
  await f.exhaust(first,"crawler.http_525");
  const later="2026-12-17T23:15:00.000Z";
  await f.scan(later,[api]);
  const parent=await f.exhaust(later,"neuris.http_525");
  const fresh={...api,url:api.url+"1"};
  const listing=await f.scan(next,[api,fresh]);
  assert.deepEqual(listing.items.filter(x=>x.sourceVersion.includes(":tls-525:")).map(x=>x.url),[web.url]);
  assert.equal(f.crawls().filter(x=>x.status==="pending").length,2);
  const check=await f.scan("2026-12-19T21:05:00.000Z",[api]);
  assert.ok(check.items[0].sourceVersion.endsWith(":tls-525:"+parent.id));
});
