import assert from "node:assert/strict";
import test from "node:test";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { FR_WINDOW_ACTOR, FR_WINDOW_ANCHOR, FR_WINDOW_HASH, FR_WINDOW_SOURCE as source,
  franceReplayGuard, franceReplayWindow } from "@/lib/cloudflare/ingest-stages/france-window-guard";
import { claimIngestStageJobs, failIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { buildIngestStageIdempotencyKey } from "@/lib/cloudflare/ingest-stages/contracts";
import { digestText, discoveryRedriveGuard, readTerminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { redriveIngestStageDeadLetter } from "@/lib/cloudflare/ingest-stages/redrive";
import { captureDiscoverySnapshot } from "@/lib/cloudflare/ingest-stages/discovery-coverage";
import { inventoryKeys, parseFranceWindow } from "../workers/async-pipeline/src/france-window-replay";
import { franceApiCandidate } from "../workers/async-pipeline/src/france-legifrance";

const id = "a5c2ea16-8c90-4c66-8236-9bc128367e2e";
const other = "9e63a041-6d6e-44fc-b6a3-075923d3139b";
const now = "2026-12-16T05:00:00.000Z";
const mode = "inspect-france-window", retry = "retry-france-window", seal = "c".repeat(64);

test("only the original two jobs and exact sealed commands can replay", () => {
  assert.deepEqual(franceReplayWindow(id),{from:"2026-06-14",to:"2026-12-11"});
  assert.deepEqual(franceReplayWindow(other),{from:"2026-06-15",to:"2026-12-12"});
  assert.deepEqual(parseFranceWindow({mode,jobId:id}),{jobId:id,seal:null});
  assert.deepEqual(parseFranceWindow({mode:retry,jobId:other,seal}),{jobId:other,seal});
  assert.equal(parseFranceWindow({mode:"inspect-neuris-transport"}),null);
  for (const v of [{mode,jobId:FR_WINDOW_ANCHOR},{mode,jobId:id,seal},{mode:retry,jobId:id},
    {mode:retry,jobId:id,seal,from:"2026-01-01"},{mode:retry,jobId:id,seal:"x"}])
    assert.throws(()=>parseFranceWindow(v),/window_command/);
});

function make(n:number) {
  return franceApiCandidate({ id:"CONSTEXT"+String(n).padStart(12,"0"), title:"Décision n° 2026-"+n+" L du 3 décembre 2026",
    date:"2026-12-03",referenceStem:"2026"+n+"l",caseNumber:"2026-"+n+" L" },null);
}

test("permutations preserve evidence but changed items, duplicate IDs and out-of-range dates do not",async()=>{
  const w=franceReplayWindow(id)!, a=make(101), b=make(102);
  const keys=await inventoryKeys([a,b],w);
  assert.deepEqual(await inventoryKeys([b,a],w),keys);
  assert.notDeepEqual(await inventoryKeys([a,make(103)],w),keys);
  await assert.rejects(inventoryKeys([a,a],w),/window_inventory/);
  await assert.rejects(inventoryKeys([a],{...w,to:"2026-12-02"}),/window_inventory/);
  await assert.rejects(inventoryKeys([{...a,url:b.url}],w),/url_mismatch/);
});

async function fixture(t:test.TestContext) {
  const db=new SqliteD1("ingest"),core=new SqliteD1();
  t.after(()=>{db.close();core.close();});
  const articleId="scheduled-discovery:"+source+":1:default";
  const contentHash=await digestText(JSON.stringify({sourceKey:source,limit:1,rangeDays:null}));
  const insert=(jobId:string,day:string)=>{
    const sourceVersion="discovery-request-v1:"+day;
    const key=buildIngestStageIdempotencyKey({stage:"discovery",articleId,sourceVersion,contentHash});
    const created=day+"T21:00:00.000Z";
    db.db.prepare(`INSERT INTO ingest_stage_jobs
      (id,idempotency_key,stage,article_id,source_key,source_version,content_hash,payload_ref,
       status,priority,attempt_count,max_attempts,created_at,updated_at)
      VALUES (?,?,'discovery',?,?,?,?,?,'pending',0,7,8,?,?)`)
      .run(jobId,key,articleId,source,sourceVersion,contentHash,
        "stages/ingest-discovery-request/"+source+"/"+contentHash+".json",created,created);
  };
  insert(id,"2026-12-11");
  const claim=(at:string)=>claimIngestStageJobs(db,{stage:"discovery",workerId:"fixture",limit:1,now:at,leaseSeconds:300});
  const [job]=await claim("2026-12-11T23:30:04.000Z");
  await failIngestStageJob(db,{jobId:id,stage:"discovery",errorCode:"ingest_stage.discovery_failed",
    errorSummary:"legifrance.invalid_decision_identity",retry:true,fencingToken:job.claimed_fencing_token!,now:"2026-12-11T23:30:20.269Z"});
  insert(FR_WINDOW_ANCHOR,"2026-12-13");
  db.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=updated_at WHERE id=?").run(FR_WINDOW_ANCHOR);
  db.db.prepare(`INSERT INTO ingest_discovery_scans_v1
    (job_id,source_key,manifest_ref,manifest_hash,observed_count,status,captured_at,updated_at)
    VALUES (?,?,?, ?,74,'reserved',?,?)`).run(FR_WINDOW_ANCHOR,source,"snapshot",FR_WINDOW_HASH,now,now);
  const dead=await readTerminal(db,id);
  assert.ok(dead);
  assert.equal(await discoveryRedriveGuard(dead,now),null);
  const guard=await franceReplayGuard(dead,now);
  assert.ok(guard);
  const input={jobId:id,stage:"discovery" as const,operatorId:FR_WINDOW_ACTOR,reason:"fr-window-v1 "+seal,
    expectedFencingToken:"8",reviewToken:guard.token,franceWindowReplay:true as const,now};
  return {db,core,claim,dead,input};
}

test("a changed anchor, other operator or shifted attempt cannot extend the job",async t=>{
  const {db,dead,input}=await fixture(t);
  assert.equal(await franceReplayGuard({...dead,max_attempts:16},now),null);
  assert.equal(await franceReplayGuard({...dead,last_error_summary:"different"},now),null);
  assert.equal((await redriveIngestStageDeadLetter(db,{...input,operatorId:"other"})).outcome,"denied_fencing_mismatch");
  db.db.prepare("UPDATE ingest_discovery_scans_v1 SET observed_count=73").run();
  assert.equal((await redriveIngestStageDeadLetter(db,input)).outcome,"denied_fencing_mismatch");
  assert.ok(await readTerminal(db,id));
});

test("one audited transition keeps the old event and stops before capture if an owner vanished",async t=>{
  const {db,core,claim,input}=await fixture(t);
  const events=db.rows("ingest_stage_job_events");
  const results=await Promise.all([redriveIngestStageDeadLetter(db,input),redriveIngestStageDeadLetter(db,input)]);
  assert.equal(results.filter(r=>r.outcome==="redriven").length,1);
  assert.deepEqual(db.rows("ingest_stage_job_events"),events);
  assert.equal(db.rows("ingest_stage_redrive_records").filter(r=>r.outcome==="redriven").length,1);
  const [j]=await claim(now);
  assert.equal(j.claimed_fencing_token,"9");
  const bucket={get:async()=>null,put:async()=>assert.fail("unexpected archive")};
  await assert.rejects(captureDiscoverySnapshot(db,core,bucket,{jobId:id,fencingToken:"9",now},
    {sourceKey:source,candidates:[make(101)],rangeDays:180,recheckLimit:0,coveredOnly:new Map([[seal,"missing"]])}),
    /discovery.coverage_changed/);
  assert.equal(db.rows("ingest_discovery_items_v1").length,0);
});
