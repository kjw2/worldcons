import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { INGEST_STAGE_NAMES, INGEST_STAGE_QUEUES, type IngestStage, type IngestStageQueueMessage } from "@/lib/cloudflare/ingest-stages/contracts";
import { dispatchIngestStagePass, reconcileIngestStageDispatch } from "@/lib/cloudflare/ingest-stages/dispatcher";
import { ingestStageGateFromEnvironment } from "@/lib/cloudflare/ingest-stages/flags";
import { claimIngestStageJobs, completeIngestStageJob, getIngestStageJobById, registerIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { FETCH_STAGE_PREFIX, TRANSLATE_STAGE_GOVERNOR } from "@/lib/cloudflare/ingest-stages/scheduled-claim";
import { consumeIngestStageBatch, type IngestStageHandlerRegistry } from "../workers/async-pipeline/src/ingest-stage-consumer";
import { createIngestStageHandlers } from "../workers/async-pipeline/src/ingest-stage-handlers";
import { runPacedStage } from "../workers/async-pipeline/src/ingest-stage-pacing";
import { dispatchScheduledStages } from "../workers/async-pipeline/src/ingest-stage-scheduled";
import { NEURIS_POLICY } from "../workers/async-pipeline/src/neuris-bverfg";
import { FRANCE_API_GOVERNOR_KEY, franceApiFailure, franceResponseError } from "../workers/async-pipeline/src/france-legifrance-governor";
import { hasDiscoveryRecoveryBudget } from "@/lib/cloudflare/ingest-stages/discovery-coverage";
import { SqliteD1, articleId } from "./helpers/e2e-core-fixture";

const config = JSON.parse(readFileSync("workers/async-pipeline/wrangler.jsonc","utf8"));
const es = "es-tribunal-constitucional", fr = "fr-conseil-constitutionnel", de = "de-bverfg";
const at = (minutes: number) => new Date(Date.parse("2026-12-13T21:00:00Z") + minutes * 60_000).toISOString();
const fast = "* * * * *", quarter = "*/15 * * * *";

function fixture(t: TestContext) {
  const db = new SqliteD1("ingest"), core = new SqliteD1(), search = new SqliteD1("search");
  t.after(() => { db.close(); core.close(); search.close(); });
  const env = { ...config.vars, WORLDCONS_INGEST: db, WORLDCONS_SEARCH: search };
  const sent: IngestStageQueueMessage[] = [];
  let down = false;
  const queueFor = (stage: IngestStage) => ({ async send(body: IngestStageQueueMessage) {
    assert.equal(body.stage, stage);
    if (down) throw Error("queue_unavailable");
    sent.push(body);
  } });
  const tick = (min: number, cron = min % 15 ? fast : quarter) =>
    dispatchScheduledStages(env, { cron, scheduledTime: Date.parse(at(min)) }, queueFor, 300, () => at(min));
  const add = async (stage: IngestStage, sourceKey: string, id: string, priority = 0, payloadRef?: string) =>
    (await registerIngestStageJob(db, { stage, sourceKey, articleId: id, priority,
      sourceVersion: "v1", contentHash: "hash", payloadRef, now: at(0) })).job;
  const cooldown = (key: string, min: number) => db.db.prepare(`INSERT INTO source_request_governor_states
    (source_key,next_request_not_before,updated_at) VALUES (?,?,?)`).run(key, at(min), at(0));
  const consume = (body: IngestStageQueueMessage, min: number, handlers: IngestStageHandlerRegistry) =>
    consumeIngestStageBatch({ queue: INGEST_STAGE_QUEUES[body.stage], messages: [{ body, ack() {}, retry() {} }] },
      { env, gate: ingestStageGateFromEnvironment(env), ingestDb: db, coreDb: core, handlers,
        now: at(min), invalidRetryDelaySeconds: 60 });
  return { db, core, search, env, sent, tick, add, cooldown, consume, queueFor, outage(value: boolean) { down = value; } };
}

test("crashed delivery does not strand a healthy sibling or acknowledge the failed lease", async t => {
  const f = fixture(t);
  const fault = await f.add("normalize", es, "fault", 10);
  const healthy = await f.add("normalize", es, "healthy");
  await dispatchIngestStagePass({ ingestDb:f.db, stage:"normalize", queue:f.queueFor("normalize"),
    workerId:"batch", leaseSeconds:300, limit:2, now:at(1) });
  assert.deepEqual(f.sent.map(m => m.jobId), [fault.id, healthy.id]);
  const acked: string[] = [];
  await assert.rejects(consumeIngestStageBatch({
    queue:INGEST_STAGE_QUEUES.normalize, messages:f.sent.map(body => ({ body,
      ack() { acked.push(body.jobId); }, retry() { assert.fail("unexpected retry"); } })),
  }, { gate:ingestStageGateFromEnvironment(f.env), env:f.env, ingestDb:f.db, coreDb:f.core,
    now:at(1), invalidRetryDelaySeconds:60, handlers:{ normalize:async ({job}) => {
      if (job.id === fault.id) throw Error("fault in first handler");
      return { status:"succeeded", registerNext:false };
    }} }), /fault in first handler/);
  assert.deepEqual(acked, [healthy.id]);
  assert.equal((await getIngestStageJobById(f.db, healthy.id))?.status, "succeeded");
  assert.equal((await getIngestStageJobById(f.db, fault.id))?.status, "leased");
});

test("scheduled retries back off, obey a longer provider hold and stop at the time budget",async t=>{
  const f=fixture(t);
  const work=await f.add("normalize",es,"budget");
  const failure=(minutes?:number)=>({normalize:async()=>({status:"retry" as const,errorCode:"crawler.transient",
    ...(minutes?{retryNotBefore:Date.parse(at(minutes))}:{})})});
  for(const [m,due] of [[1,2],[15,17],[30,80]]) {
    await f.tick(m);
    assert.equal((await f.consume(f.sent.shift()!,m,failure(m===30?80:undefined))).retried,1);
    assert.equal((await getIngestStageJobById(f.db,work.id))?.next_attempt_at,at(due));
  }
  await f.tick(75);
  assert.equal(f.sent.length,0);
  await f.tick(90);
  const stopped=await f.consume(f.sent.shift()!,90,failure(1500));
  assert.equal(stopped.blockedJobs,1);
  const final=await getIngestStageJobById(f.db,work.id);
  assert.equal(final?.status,"dead_letter");
  assert.equal(final?.last_error_code,"ingest_stage.retry_window_exhausted");
  assert.match(final?.last_error_summary??"",/crawler.transient/);
  assert.equal(final?.last_failure_retryable,0);
  await f.tick(1515);
  assert.equal(f.sent.length,0);
});

test("a repeated priority-50 website failure cannot starve an older NeuRIS retry in the same source",async t=>{
  const f=fixture(t);
  const site=await f.add("crawl",de,"website",50);
  const api=await f.add("crawl",de,"neuris",0);
  const fail={crawl:async({job}:Parameters<NonNullable<IngestStageHandlerRegistry["crawl"]>>[0])=>({
    status:"retry" as const,errorCode:job.id===site.id?"crawler.http_525":"neuris.transport",
  })};
  for(const [min,want] of [[5,site],[8,api],[15,site],[30,api]] as const){
    await f.tick(min);
    const body=f.sent.shift()!;
    assert.equal(body.jobId,want.id,"wrong owner at minute "+min);
    await f.consume(body,min,fail);
  }
  assert.equal((await getIngestStageJobById(f.db,site.id))?.attempt_count,2);
  assert.equal((await getIngestStageJobById(f.db,api.id))?.attempt_count,2);
});

test("an expired lease after the search recovery window never sends a late queue message",async t=>{
  const f=fixture(t);
  const work=await f.add("search",de,"lost");
  await f.tick(1);
  assert.equal(f.sent.length,1);
  await f.tick(135);
  assert.equal(f.sent.length,1);
  const final=await getIngestStageJobById(f.db,work.id);
  assert.equal(final?.status,"dead_letter");
  assert.equal(final?.last_error_code,"ingest_stage.retry_window_exhausted");
  assert.equal(final?.attempt_count,1);
  assert.equal(f.db.rows("ingest_stage_job_events").filter(r=>r.event_type==="job_dead_lettered").length,1);
});

test("a scheduled summary cannot advance a newer text written during the RPC, even on a lost response",async t=>{
  for (const lost of [false,true]) {
    const f=fixture(t);
    f.core.db.exec("UPDATE articles SET status='cleaned',content_hash='hash',translation_status='pending'");
    await f.add("translate",fr,articleId);
    const handlers=createIngestStageHandlers({
      now:()=>at(1),crawlerBindings:f.env,rawBucket:{async get(){return null;},async put(){}},
      translation:{async summarize(){
        f.core.db.exec("UPDATE articles SET content_hash='changed',status='summarized',translation_status='translated'");
        if(lost)throw Error("RPC timeout");
        return {status:"summarized"};
      }},
    });
    await f.tick(1);
    const result=await f.consume(f.sent.shift()!,1,handlers);
    assert.equal(result.blockedJobs,1);
    assert.equal(f.db.rows("ingest_stage_jobs")[0].last_error_code,"ingest_stage.translate_summary_write_stale");
    assert.equal(f.db.rows("ingest_stage_jobs").length,1);
  }
});

test("minute preflight is one covering-index statement with future work, no writes or legacy fanout", async t => {
  const f = fixture(t);
  f.db.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO ingest_stage_jobs(id,idempotency_key,stage,article_id,source_version,content_hash,
      source_key,status,next_attempt_at,created_at,updated_at)
    SELECT i,i,'crawl',i,'v','h','${es}',CASE WHEN i%2 THEN 'succeeded' ELSE 'pending' END,
      '${at(300)}','${at(0)}','${at(0)}' FROM n`);
  assert.deepEqual(await f.tick(1), []);
  assert.equal(f.db.queries.length, 1);
  const plan = f.db.db.prepare("EXPLAIN QUERY PLAN " + f.db.queries[0]).all(...INGEST_STAGE_NAMES, at(1));
  const details = plan.map(row => row.detail).join("\n");
  assert.match(details, /SEARCH ingest_stage_jobs (?:EXISTS )?USING COVERING INDEX ingest_stage_jobs_claim_idx .*stage=\? AND status=\? AND next_attempt_at</);
  assert.doesNotMatch(details, /SCAN ingest_stage_jobs|TEMP B-TREE/);
  assert.deepEqual(await f.tick(15, fast), []);
  assert.deepEqual(await f.tick(1, "0 21 * * *"), []);
  f.env.WORLDCONS_INGEST_STAGES_ENABLED = "false";
  assert.deepEqual(await f.tick(2), []);
  assert.equal(f.db.queries.length, 1);
  assert.equal(f.db.batches + f.core.queries.length + f.search.queries.length + f.sent.length, 0);
  f.env.WORLDCONS_INGEST_STAGES_ENABLED = "true";
  let claimPlans=0;
  f.db.beforeStatement=(sql,values)=>{
    if (!sql.includes("SELECT * FROM ingest_stage_jobs") || !sql.includes("WHERE stage = ? AND status IN")) return;
    const plan=f.db.db.prepare("EXPLAIN QUERY PLAN "+sql).all(...values as never[]);
    assert.match(String(plan[0].detail), /ingest_stage_jobs_claim_idx \(stage=\? AND status=\?/);
    claimPlans++;
  };
  await f.tick(15);
  assert.equal(claimPlans,0);
  assert.equal(f.db.queries.length,2);
  const recovery=f.db.db.prepare("EXPLAIN QUERY PLAN "+f.db.queries[1])
    .all(...INGEST_STAGE_NAMES,at(15),at(15),at(15)).map(row=>row.detail).join("\n");
  assert.doesNotMatch(recovery,/SCAN ingest_stage_jobs|TEMP B-TREE/);
  assert.match(recovery,/ingest_stage_jobs_claim_idx .*next_attempt_at</);
  // Still inspect all seven authoritative claim plans when each stage has
  // due work. The source allowlist must reject the unapproved candidates.
  for (const stage of INGEST_STAGE_NAMES) await f.add(stage, "unapproved-source", "probe-"+stage);
  await f.tick(30);
  assert.equal(claimPlans,7);
  assert.equal(f.sent.length,0);
  const worker = readFileSync("workers/async-pipeline/src/index.ts","utf8");
  const minute = worker.slice(worker.lastIndexOf('if (controller.cron === "* * * * *")'),worker.indexOf('if (controller.cron === "*/15 * * * *")'));
  assert.match(minute,/runE2ESearchRepairScheduled[\s\S]*runDiscoveryCoverageScheduled[\s\S]*drainSearchMetadataRepairs[\s\S]*runIngestStageScheduled[\s\S]*return;/);
  assert.doesNotMatch(minute,/ASYNC_QUEUE|messagesForM8Cron|DiscoveryBootstrap/);
  for (const queue of Object.values(INGEST_STAGE_QUEUES)) {
    assert.equal(config.queues.consumers.find((c: { queue: string }) => c.queue === queue).max_concurrency, 1);
  }
});

test("86 ES + 6 FR + 1 DE ready jobs rotate through six serial queues without duplicate leases", async t => {
  const f = fixture(t);
  for (const [source, count] of [[es,86],[fr,6],[de,1]] as const) {
    for (let i=0; i<count; i++) await f.add("crawl", source, source+"#"+i, source === es ? 50 : 0);
  }
  const handlers: IngestStageHandlerRegistry = Object.fromEntries(INGEST_STAGE_NAMES.map(stage =>
    [stage, async () => ({ status: "succeeded" })]));
  const order: string[] = [];
  for (let min=1; min<=98; min++) {
    await f.tick(min);
    assert.equal(new Set(f.sent.map(m=>m.stage)).size, f.sent.length);
    for (const body of f.sent.splice(0)) {
      assert.equal(body.fencingToken, "1");
      if (body.stage==="crawl") order.push(body.articleId.split("#")[0]);
      assert.equal((await f.consume(body, min+0.6, handlers)).completed, 1);
    }
  }
  assert.deepEqual(order.slice(0,3).sort(), [de,fr,es].sort());
  assert.equal(order.length, 93);
  assert.equal(f.db.rows("ingest_stage_jobs").filter(j=>j.status==="succeeded").length, 93*6);
  assert.equal(f.db.rows("ingest_stage_dispatch_outbox").length, 93*6);
  assert.equal(f.core.queries.length, 0);
});

test("source ownership, provider cooldowns, retries and gates are checked before spending attempts", async t => {
  const f = fixture(t);
  await f.add("crawl", "us-scotus", "legacy", 999);
  await f.add("crawl", de, "canary", 999, "stages/canary/de/fixture");
  const delayed = await f.add("crawl", es, "future", 500);
  f.db.db.prepare("UPDATE ingest_stage_jobs SET next_attempt_at=? WHERE id=?").run(at(31), delayed.id);
  await f.add("crawl", fr, "fr", 100);
  await f.add("crawl", de, "de", 100);
  await f.add("crawl", es, "es");
  await f.add("normalize", fr, "local");
  f.cooldown(FRANCE_API_GOVERNOR_KEY, 60);
  f.cooldown(NEURIS_POLICY, 45);
  f.cooldown(FETCH_STAGE_PREFIX+es, 10);
  await f.tick(2);
  assert.deepEqual(f.sent.map(m=>m.articleId), ["local"]);
  f.env.WORLDCONS_INGEST_STAGE_ALLOWLIST = "publish";
  await f.tick(10);
  f.env.WORLDCONS_INGEST_STAGE_ALLOWLIST = "crawl";
  f.env.WORLDCONS_E2E_STAGED_APPROVAL_ENABLED = "false";
  await f.tick(11);
  f.env.WORLDCONS_E2E_STAGED_APPROVAL_ENABLED = "true";
  await f.tick(15);
  assert.deepEqual(f.sent.map(m=>m.articleId), ["local","es"]);
  assert.ok(f.db.rows("ingest_stage_jobs").filter(row=>row.status==="pending").every(row=>row.attempt_count===0));
  f.env.M8_CRAWLER_SOURCE_EXCLUDE = es;
  await assert.rejects(f.tick(16), /ownership_mismatch/);
});

test("daily requests compete with crawl only for the same source, and a large legacy check defers France safely", async t => {
  const f = fixture(t);
  await f.add("discovery",es,"scheduled-discovery:"+es+":1:default");
  await f.add("crawl",es,"same-source",100);
  await f.add("crawl",de,"other-source",10);
  await f.add("crawl",fr,"fr");
  await f.tick(1);
  assert.deepEqual(f.sent.map(m=>m.articleId),["scheduled-discovery:"+es+":1:default","other-source"]);
  const done = async () => ({status:"succeeded" as const, registerNext:false});
  for (const m of f.sent.splice(0)) await f.consume(m,1.5,{discovery:done,crawl:done});
  f.cooldown(FETCH_STAGE_PREFIX+es,60);
  f.db.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<513)
    INSERT INTO ingest_stage_jobs(id,idempotency_key,stage,article_id,source_version,content_hash,
      source_key,status,next_attempt_at,created_at,updated_at)
    SELECT i,i,'crawl',i,'v','h','${es}','pending','${at(300)}','${at(0)}','${at(0)}' FROM n`);
  await f.tick(2);
  assert.equal(f.sent.length,0);
  await f.tick(15);
  assert.deepEqual(f.sent.map(m=>m.articleId),["fr"]);
});

test("a new source hold between selection and the lease write and between dispatch and delivery stops fetch", async t => {
  const f = fixture(t);
  const job = await f.add("crawl",es,"held");
  f.db.beforeBatch = () => { f.db.beforeBatch=undefined; f.cooldown(es,5); };
  await f.tick(1);
  assert.equal((await getIngestStageJobById(f.db,job.id))?.attempt_count,0);
  await f.tick(5);
  assert.equal(f.sent.length,1);
  f.db.db.prepare("UPDATE source_request_governor_states SET next_request_not_before=? WHERE source_key=?").run(at(30),es);
  const handlers=createIngestStageHandlers({ now:()=>at(5.1),crawlerBindings:f.env,
    rawBucket:{ async get(){assert.fail("no artifact read");}, async put(){} },
    fetch:async()=>assert.fail("no HTTP call") });
  assert.equal((await f.consume(f.sent[0],5.1,handlers)).retried,1);
  assert.equal((await getIngestStageJobById(f.db,job.id))?.last_error_code,"ingest_stage.provider_deferred");
});

test("live slot and retry time are checked in CAS even when two schedulers choose different rows", async t => {
  const f = fixture(t);
  const a = await f.add("crawl", es, "a", 50), b = await f.add("crawl", fr, "b");
  f.db.beforeBatch = async () => {
    f.db.beforeBatch = undefined;
    const claimed = await claimIngestStageJobs(f.db, { stage:"crawl", jobId:b.id, now:at(1), limit:1, workerId:"other",
      leaseSeconds:300, scheduled:{ sources:[es,fr], freshOnly:true } });
    assert.equal(claimed[0].id,b.id);
  };
  await f.tick(1);
  await f.tick(5);
  assert.equal(f.sent.length,0);
  f.db.beforeBatch = () => {
    f.db.beforeBatch = undefined;
    f.db.db.prepare("UPDATE ingest_stage_jobs SET next_attempt_at=? WHERE id=?").run(at(32),a.id);
  };
  await f.tick(6);
  assert.equal(f.sent.length,0);
  await f.tick(15);
  assert.equal(f.sent[0].jobId,b.id);
  assert.equal(f.sent[0].fencingToken,"2");
  assert.equal(await completeIngestStageJob(f.db,{stage:"crawl",jobId:b.id,fencingToken:"1",now:at(15)}),false);
  assert.equal((await getIngestStageJobById(f.db,a.id))?.attempt_count,0);
});

test("Queue outage recovers once under a higher fence and never reopens terminal outboxes", async t => {
  const f = fixture(t);
  await f.add("normalize", es, "retry");
  f.outage(true);
  assert.equal((await f.tick(1))[0].failed, 1);
  const [failed] = f.db.rows("ingest_stage_dispatch_outbox");
  const stale = JSON.parse(String(failed.payload));
  assert.equal(failed.status, "failed");
  f.outage(false);
  await f.tick(2);
  const replay = await reconcileIngestStageDispatch({ ingestDb:f.db, queueFor:f.queueFor, liveStages:INGEST_STAGE_NAMES, now:at(15), limit:4 });
  assert.equal(replay.scanned, 0);
  await f.tick(15);
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].fencingToken,"2");
  assert.deepEqual(f.db.rows("ingest_stage_dispatch_outbox").map(r=>r.id), [failed.id]);
  let runs = 0;
  const handlers = { normalize: async () => { runs++; return { status: "succeeded" as const }; } };
  for (const message of [stale, f.sent[0], f.sent[0]]) await f.consume(message,15.1,handlers);
  assert.equal(runs,1);
  const terminal = await f.add("normalize",fr,"terminal");
  f.outage(true);
  await f.tick(16);
  f.db.db.prepare("UPDATE ingest_stage_dispatch_outbox SET dead_lettered_at=?,next_attempt_at=NULL WHERE job_id=?")
    .run(at(17),terminal.id);
  f.outage(false);
  await f.tick(30);
  assert.equal((await getIngestStageJobById(f.db,terminal.id))?.attempt_count,1);
  assert.equal(f.db.rows("ingest_stage_dispatch_outbox")[1].dead_lettered_at,at(17));
  // Even an inconsistent, apparently fresh job cannot reset its terminal
  // outbox. The minute path looks up its deterministic message id only.
  f.db.db.prepare("UPDATE ingest_stage_jobs SET attempt_count=0,claimed_fencing_token=NULL WHERE id=?").run(terminal.id);
  const before=f.db.queries.length;
  await f.tick(31);
  const queries=f.db.queries.slice(before).join("\n");
  assert.doesNotMatch(queries,/SELECT job_id FROM ingest_stage_dispatch_outbox/);
  assert.match(queries,/ingest_stage_dispatch_outbox WHERE message_id=\?/);
  assert.equal((await getIngestStageJobById(f.db,terminal.id))?.attempt_count,0);
  assert.equal(f.sent.length,1);
});

test("accepted send with lost D1 receipt keeps its live lease and replays the same identity", async t => {
  const f = fixture(t);
  const job = await f.add("search",es,"receipt");
  f.db.beforeStatement = sql => {
    if (sql.includes("SET status = 'dispatched'")) throw Error("lost receipt");
  };
  await assert.rejects(f.tick(1), /lost receipt/);
  f.db.beforeStatement = undefined;
  assert.equal((await getIngestStageJobById(f.db,job.id))?.status,"leased");
  const replay = await reconcileIngestStageDispatch({ ingestDb:f.db, queueFor:f.queueFor, liveStages:["search"], now:at(2), limit:4 });
  assert.equal(replay.resent,1);
  assert.deepEqual(f.sent[0], f.sent[1]);
  assert.equal(f.db.rows("ingest_stage_dispatch_outbox").length,1);
});

test("a German court Retry-After prevents another court request but leaves Spain dispatchable",async t=>{
  const f=fixture(t);
  await f.add("crawl",de,"limited",50);
  await f.tick(1);
  const message=f.sent.shift()!,job=(await getIngestStageJobById(f.db,message.jobId))!;
  const context={job,message,ingestDb:f.db,coreDb:f.core,now:at(1),env:f.env};
  const target="https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/fixture";
  let calls=0;
  const result=await runPacedStage(context,{fetch:async()=>{
    calls++;
    return new Response("slow down",{status:429,headers:{"Retry-After":"7200"}});
  }},async wrapped=>{
    for(const url of [target,target+".html"])try{await wrapped.fetch!(url);}catch{/* a crawler can try a fallback */}
    return {status:"succeeded"};
  },()=>Date.parse(at(1)));
  assert.equal(calls,1);
  assert.equal(result.status,"retry");
  assert.equal(result.errorCode,"crawler.http_429");
  assert.equal(result.retryNotBefore,Date.parse(at(121)));
  await f.consume(message,1,{crawl:async()=>result});
  await f.add("crawl",de,"sibling",51);
  await f.add("crawl",es,"other");
  await f.tick(2);
  assert.deepEqual(f.sent.map(x=>x.articleId),["other"]);
});

test("a scheduled timeout retries while an unexpected implementation failure still surfaces",async t=>{
  const f=fixture(t);
  await f.add("crawl",de,"transport");
  await f.tick(1);
  const job=f.sent.shift()!;
  const result=await f.consume(job,1,{crawl:async()=>{throw new DOMException("timeout","TimeoutError");}});
  assert.equal(result.retried,1);
  assert.equal((await getIngestStageJobById(f.db,job.jobId))?.last_error_code,"ingest_stage.transport_timeout");
  await f.tick(15);
  await assert.rejects(f.consume(f.sent.shift()!,15,{crawl:async()=>{throw Error("invariant");}}),/invariant/);
});

test("scheduled retries stop after eight attempts even if a provider keeps returning 503",async t=>{
  const f=fixture(t);
  const job=await f.add("crawl",es,"at-cap");
  const tried:number[]=[];
  for(const min of [1,15,30,45,60,75,90,105,120,135,150,165,180,195]){
    await f.tick(min);
    if(!f.sent.length)continue;
    tried.push(min);
    await f.consume(f.sent.shift()!,min,{crawl:async()=>({status:"retry",errorCode:"crawler.http_503"})});
  }
  assert.deepEqual(tried,[1,15,30,45,60,90,120,150]);
  const failed=(await getIngestStageJobById(f.db,job.id))!;
  assert.equal(failed.status,"dead_letter");
  assert.equal(failed.attempt_count,8);
  assert.equal(failed.last_error_code,"crawler.http_503");
  assert.equal(failed.last_failure_retryable,1,"the cause remains transient for review");
  assert.equal(failed.next_attempt_at,null);
  assert.equal(await hasDiscoveryRecoveryBudget(f.db,failed),false);
});

test("a French 429 respects provider time then resumes on the first eligible quarter while Spain advances",async t=>{
  const f=fixture(t);
  const first=await f.add("discovery",fr,"scheduled-discovery:"+fr+":1:default");
  await f.tick(1);
  const now=Date.parse(at(1));
  const limited=franceApiFailure(franceResponseError(429,"search","10465",now),"discovery",1,now)!;
  await f.consume(f.sent.shift()!,1,{discovery:async()=>limited});
  assert.equal((await getIngestStageJobById(f.db,first.id))?.next_attempt_at,new Date(now+10465_000).toISOString());
  const other=await f.add("discovery",es,"scheduled-discovery:"+es+":1:default");
  const ok={discovery:async()=>({status:"succeeded" as const,registerNext:false})};
  await f.tick(2);
  assert.equal(f.sent[0]?.jobId,other.id);
  await f.consume(f.sent.shift()!,2,ok);
  for(let i=15;i<180;i+=15)await f.tick(i);
  assert.equal(f.sent.length,0);
  await f.tick(180);
  assert.equal(f.sent[0]?.jobId,first.id);
  await f.consume(f.sent.shift()!,180,ok);
  assert.equal((await getIngestStageJobById(f.db,first.id))?.status,"succeeded");
});

test("Spain paces robots, direct and browser paths and a 429 stops fallback across isolates", async t => {
  const f = fixture(t);
  await f.add("crawl",es,"one");
  await f.add("crawl",es,"two");
  await f.tick(1);
  const message = f.sent[0], job = (await getIngestStageJobById(f.db,message.jobId))!;
  const context = { job, message, ingestDb:f.db, coreDb:f.core, now:at(1), env:f.env };
  let time = Date.parse(at(1));
  const calls: number[] = [];
  const transport = {
    fetch: async () => {
      calls.push(time);
      return new Response(calls.length === 1 ? "User-agent: *\nCrawl-delay: 4" : "unavailable");
    },
    browserNavigate: async () => {
      calls.push(time);
      return { status:429, headers:{"Retry-After":"7200"}, finalUrl:"", html:"" };
    },
  };
  const result = await runPacedStage(context,transport,async p => {
    await p.fetch!("https://fixture.example/robots.txt");
    await p.fetch!("https://fixture.example/document");
    await assert.rejects(p.browserNavigate!({url:"https://fixture.example/document",waitUntil:"domcontentloaded",timeoutMs:500,userAgent:"fixture"}));
    await assert.rejects(p.fetch!("https://fixture.example/alternate"));
    return {status:"succeeded"};
  },()=>time,async ms=>{time+=ms;});
  assert.deepEqual(calls.map(t=>t-calls[0]),[0,4000,8000]);
  assert.equal(result.status,"retry");
  assert.equal(result.retryNotBefore,time+7200_000);
  assert.equal(f.db.rows("source_request_governor_states").find(r=>r.source_key===FETCH_STAGE_PREFIX+es)?.next_request_not_before,
    new Date(time+7200_000).toISOString());
  await f.tick(15);
  assert.equal(f.sent.length,1,"even the expired job and its sibling wait for the source");
});

test("a delayed summary cannot burst, replay durable AI work or publish without the approval artifact", async t => {
  const f = fixture(t);
  f.core.db.prepare("UPDATE articles SET content_hash='hash' WHERE id=?").run(articleId);
  await f.add("translate",fr,articleId);
  await f.add("translate",es,"another");
  let calls=0;
  const handlers = createIngestStageHandlers({
    now:()=>at(1.7), crawlerBindings:f.env,
    rawBucket:{ async get(){return null;}, async put(){assert.fail("no fabricated evidence");} },
    translation:{ async summarize(){calls++; return {status:"failed"};} },
    e2e:{sources:[fr,es],search:f.search,verification:{apiBaseUrl:"https://fixture.example/api",deploymentRef:"fixture"}},
  });
  await f.tick(1);
  const first=f.sent.shift()!;
  assert.equal((await f.consume(first,1.7,handlers)).completed,1);
  assert.equal((await f.consume(first,1.8,handlers)).ignored,1);
  await f.tick(2);
  assert.deepEqual(f.sent.map(m=>m.stage),["public-judgment"]);
  const judgment=f.sent.shift()!;
  assert.equal((await f.consume(judgment,2.1,handlers)).blockedJobs,1);
  assert.equal((await getIngestStageJobById(f.db,judgment.jobId))?.last_error_code,"e2e.source_artifact_missing");
  assert.equal(f.db.rows("ingest_stage_jobs").some(j=>j.stage==="publish"),false);
  assert.equal(f.core.rows("article_publications_p3").length,0);
  assert.equal(calls,0);
});

test("Core summary retry date, exhausted budget and provider quota are respected", async t => {
  const f=fixture(t);
  f.core.db.prepare("UPDATE articles SET status='cleaned',content_hash='hash',translation_status='pending',summary_json=NULL,translation_next_attempt_at=?").run(at(44));
  await f.add("translate",fr,articleId);
  let minute=1, calls=0;
  const handlers=createIngestStageHandlers({
    now:()=>at(minute),crawlerBindings:f.env,rawBucket:{ async get(){return null;}, async put(){} },
    translation:{ async summarize(){calls++; throw Error("429 quota");} },
  });
  await f.tick(minute);
  const first=f.sent.shift()!;
  assert.equal((await f.consume(first,minute,handlers)).retried,1);
  assert.equal((await getIngestStageJobById(f.db,first.jobId))?.next_attempt_at,at(44));
  await f.tick(30);
  assert.equal(calls+f.sent.length,0);
  minute=45;
  await f.tick(minute);
  assert.equal((await f.consume(f.sent.shift()!,minute,handlers)).retried,1);
  assert.equal(calls,1);
  assert.equal(f.db.rows("source_request_governor_states").find(r=>r.source_key===TRANSLATE_STAGE_GOVERNOR)?.next_request_not_before,at(60));
  f.core.db.exec("UPDATE articles SET error_class='summary.retry_exhausted'");
  minute=60;
  await f.tick(minute);
  assert.equal((await f.consume(f.sent.shift()!,minute,handlers)).blockedJobs,1);
  assert.equal(calls,1);
});

test("scheduled stale content is blocked before calling the summary service", async t => {
  const f=fixture(t);
  f.core.db.exec("UPDATE articles SET status='cleaned', content_hash='later',summary_json=NULL");
  const job=await f.add("translate",fr,articleId);
  const handlers=createIngestStageHandlers({ now:()=>at(2),crawlerBindings:f.env,
    rawBucket:{ async get(){return null;}, async put(){} },
    translation:{ async summarize(){assert.fail("unintended summary");} } });
  await f.tick(2);
  await f.consume(f.sent[0],2,handlers);
  assert.equal((await getIngestStageJobById(f.db,job.id))?.last_error_code,"ingest_stage.translate_summary_write_stale");
});
