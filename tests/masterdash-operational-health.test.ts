import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { GET } from "../app/api/masterdash/health/route";
import { latestM8ScheduledSlot } from "@/lib/cloudflare/async-pipeline/contracts";
import { runWithRuntimeD1Bindings, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { completeStageAndRegisterNext } from "@/lib/cloudflare/ingest-stages/dispatcher";
import { claimIngestStageJobs, failIngestStageJob, registerIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { readOperationalHealth } from "@/lib/masterdash/operational-health";
import { readStageFailures } from "@/lib/ops/stage-evidence";
import { readStageCohort } from "@/lib/ops/stage-cohort";
import { readWatchdogDiscovery } from "@/lib/ops/watchdog-staged";
import { enqueueIngestStageDiscovery } from "../workers/async-pipeline/src/ingest-stage-handlers";
import { digestText } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { articleId, publish, SqliteD1 } from "./helpers/e2e-core-fixture";

const de = "de-bverfg", fr = "fr-conseil-constitutionnel", es = "es-tribunal-constitucional";
const env = JSON.parse(readFileSync("wrangler.jsonc","utf8")).vars;
const slot = "2026-12-13T21:00:00.000Z";
const at = (minute: number) => new Date(Date.parse(slot) + minute * 60000).toISOString();
const now = at(166);
const hash = "b".repeat(64);
const secret = "PRIVATE_URL?session=SECRET_TOKEN";
const raw = { put: async () => null, get: async () => null };

async function fixture(t: TestContext, keepOwner = false) {
  const ingest = new SqliteD1("ingest"), core = new SqliteD1(), ops = new SqliteD1("ops"), search = new SqliteD1("search");
  t.after(() => { for (const db of [ingest,core,ops,search]) db.close(); });
  for (const file of ["0008_e2e_core_writer_guards", "0009_e2e_source_ownership", "0028_published_embedding_repair"])
    core.db.exec(readFileSync(`d1/worldcons_core/${file}.sql`,"utf8"));
  if (!keepOwner) core.db.exec("DELETE FROM articles");
  const bindings = { worldcons_ingest: ingest, worldcons_core: core, worldcons_ops: ops, worldcons_search: search };
  const db = { ingest, core, search };
  const insert = ingest.db.prepare(`INSERT INTO ingestion_runs(id,source_key,status,started_at,finished_at,metadata,error_message)
    VALUES (?,?,'completed',?,?,?,?)`);
  const metadata = JSON.stringify({ crawler: "worldcons-ingest-native-v1", idempotencyKey: "m8:crawler-daily:" + slot,
    outcome: "success", insertedCount: 2, errors: [secret], checkpoint: secret, lastVerifiedPublishedAt: secret });
  insert.run(secret,"us-scotus",at(1),at(2),metadata,secret);
  insert.run("non-owner",fr,at(10),at(11),metadata,secret);
  const ids = new Map<string,string>();
  for (const sourceKey of [de,fr,es] as const) {
    const { jobId } = await enqueueIngestStageDiscovery(ingest, raw, {sourceKey, now:slot, limit:1, trigger:"cron"});
    ids.set(sourceKey,jobId);
    const ref = sourceKey === de ? "neuris:api-window:stages/private-neuris/bverfg-neuris-private-v1/manifest/" + hash + ".json"
      : "discovery-snapshot:" + jobId + ":0";
    ingest.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=?,result_ref=? WHERE id=?").run(at(3),ref,jobId);
    ingest.db.prepare(`INSERT INTO ingest_discovery_scans_v1(job_id,source_key,manifest_ref,manifest_hash,observed_count,status,captured_at,updated_at)
      VALUES (?,?,?,?,0,'reserved',?,?)`).run(jobId,sourceKey,`stages/ingest-discovery-snapshot/${sourceKey}/${hash}.json`,hash,at(2),at(4));
  }
  const run = async (time = now, config = env, paused = false) => {
    const result = await runWithRuntimeD1Bindings(bindings, () => readOperationalHealth(new Date(time), paused, config));
    assert.ok(result);
    const source = (key: string) => result.bySource.find(s => s.sourceKey === key)!;
    return { ...result, source };
  };
  async function chain(stop?: { source: typeof fr | typeof es; url: string }) {
    const source = stop?.source ?? fr;
    const id = ids.get(source)!;
    const candidate = "native:" + (stop ? await digestText(source + "\u001f" + stop.url) : hash).slice(0,32);
    const {job} = await registerIngestStageJob(ingest, { articleId: candidate, stage: "crawl", sourceKey: source,
      sourceVersion: hash, contentHash: hash, now: at(4) });
    ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref=? WHERE id=?").run("discovery-snapshot:" + id + ":2", id);
    ingest.db.prepare("UPDATE ingest_discovery_scans_v1 SET observed_count=2 WHERE job_id=?").run(id);
    const item = ingest.db.prepare(`INSERT INTO ingest_discovery_items_v1(job_id,candidate_id,snapshot_hash,canonical_url,
      artifact_ref,source_version,priority,status,existing_article_id,crawl_job_id,updated_at) VALUES (?,?,?,?,?,?,0,?,?,?,?)`);
    item.run(id,candidate,hash,stop?.url ?? secret,secret,hash,"reserved",null,job.id,at(4));
    item.run(id,"other",hash,secret,secret,hash,"covered_existing",articleId,null,at(4));
    let minute = 5;
    for (const stage of ["crawl","normalize","translate","public-judgment","publish","search"] as const) {
      const [row] = await claimIngestStageJobs(ingest,{stage,workerId:"fixture",limit:1,now:at(minute),leaseSeconds:300});
      const result = await completeStageAndRegisterNext({ingestDb:ingest, jobId:row.id, fencingToken:row.claimed_fencing_token!,
        nextArticleId:stage==="normalize"?articleId:undefined, resultRef:stage==="search"?"generation:"+hash:articleId,
        registerNext: !(stop && stage === "normalize"), now:at(++minute)});
      assert.ok(result.completed);
      if (stop && stage === "normalize") break;
    }
  }
  return { ingest, core, ops, db, bindings, ids, run, chain };
}

test("실제 소유자 네 곳과 빈 정기 스냅숏을 구분하고 수동 실행 및 과거 소유자를 제외한다", async t => {
  const f = await fixture(t);
  await enqueueIngestStageDiscovery(f.ingest,raw,{sourceKey:fr,now:at(50)});
  const r = await f.run();
  assert.equal(r.bySource.length,4);
  assert.equal(r.degraded,false);
  assert.equal(r.source(fr).scheduledAt,slot);
  assert.equal(r.source(fr).discoveredCount,0);
  assert.equal(r.source(fr).freshnessSeconds,9960);
  assert.equal(r.source("us-scotus").recordsAdded,2);
  assert.equal(r.source(es).cohort?.status,"complete");
  assert.ok(!JSON.stringify(r.bySource).includes(secret));
});

test("현재 예약 실패를 이전 성공이나 다른 출처의 최근 상태로 대체하지 않는다", async t => {
  const f = await fixture(t);
  const {jobId} = await enqueueIngestStageDiscovery(f.ingest,raw,{sourceKey:fr,now:at(1440),trigger:"cron"});
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET status='dead_letter',completed_at=?,last_error_summary=? WHERE id=?")
    .run(at(1450),secret,jobId);
  const r = await f.run(at(1455));
  assert.equal(r.source(fr).lastRunStatus,"failed");
  assert.equal(r.source(fr).lastSuccessfulCollectionAt,at(3));
  assert.equal(r.source(fr).cohort,null);
  assert.equal(r.deadLetters?.total,1);
  assert.equal(r.deadLetters?.currentSignals?.unknown,1);
  assert.equal(r.degraded,true);
  assert.ok(!JSON.stringify(r).includes(secret));
});

test("기한 전 재시도 대기와 2시간 초과 지연을 구분한다", async t => {
  const f = await fixture(t);
  f.ingest.db.prepare(`UPDATE ingest_stage_jobs SET status='pending',attempt_count=1,completed_at=NULL,
    next_attempt_at=?,last_error_summary=? WHERE id=?`).run(at(180),secret,f.ids.get(fr)!);
  const r = await f.run(at(78));
  assert.equal(r.source(fr).state,"retrying");
  assert.equal(r.source(fr).nextAttemptAt,at(180));
  assert.equal(r.source(fr).freshnessSeconds,null);
  assert.equal(r.stageQueue?.overdue,0);
  assert.equal((await f.run()).source(fr).state,"delayed");
  assert.equal((await f.run(at(301))).stageQueue?.overdue,1);
});

test("비어 있거나 중복된 소유권, 무응답, 오래된 주기는 정상으로 표시하지 않는다", async t => {
  const f = await fixture(t);
  assert.equal((await f.run(now,{...env,M8_CRAWLER_SOURCE_EXCLUDE:de})).source(fr).collectionPath,"unassigned");
  assert.equal((await f.run(now,{...env,WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST:de})).source(fr).healthy,false);
  assert.equal((await f.run(at(1640))).source(fr).state,"missing");
  assert.equal((await f.run(at(1640),env,true)).source(fr).healthy,true);
  assert.equal((await f.run(at(1640))).degraded,true);
});

test("NeuRIS 대체 경로, 미래 시각, 누락된 관측 항목은 모두 불확실성을 남긴다",async t=>{
  const f=await fixture(t);
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref=replace(result_ref,'api-window','website-fallback') WHERE id=?").run(f.ids.get(de)!);
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET completed_at=? WHERE id=?").run(at(200),f.ids.get(fr)!);
  f.ingest.db.prepare("UPDATE ingest_discovery_scans_v1 SET observed_count=1 WHERE job_id=?").run(f.ids.get(es)!);
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref='discovery-snapshot:'||id||':1' WHERE id=?").run(f.ids.get(es)!);
  const r=await f.run();
  assert.equal(r.source(de).freshnessSeconds,null);
  assert.equal(r.source(fr).lastRunStatus,"degraded");
  assert.equal(r.source(es).cohort,null);
  assert.ok(r.bySource.filter(s=>s.collectionPath==="staged").every(s=>!s.healthy));
});

test("예약과 다음 작업 키를 따라 후보에서 기사로 전환하며 검색 작업 성공과 현행 검증을 구분한다",async t=>{
  const f=await fixture(t);
  await f.chain();
  const r=await f.run(), cohort=r.source(fr).cohort!;
  assert.equal(cohort.covered,1);
  assert.equal(cohort.reserved,1);
  assert.deepEqual(cohort.stages.map(s=>s.succeeded),[1,1,1,1,1,1]);
  assert.equal(cohort.maxSearchSeconds,660);
  assert.equal(cohort.currentSearch,0);
  assert.equal(cohort.status,"unknown");
  assert.equal(r.degraded,true);
  assert.ok(!JSON.stringify(r).includes(secret));
});

test("이전 수집 재사용과 정규화 종료를 새 번역 또는 공개로 계산하지 않는다",async t=>{
  const f=await fixture(t);
  await f.chain();
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET created_at=? WHERE stage='crawl'").run(at(-60));
  f.ingest.db.exec("DELETE FROM ingest_stage_job_events WHERE stage='normalize' AND event_type='job_stage_advanced'");
  const cohort=(await f.run()).source(fr).cohort!;
  assert.equal(cohort.stages[0].reused,1);
  assert.equal(cohort.stages[0].succeeded,0);
  assert.equal(cohort.stopped,1);
  assert.equal(cohort.unexplainedStops,1);
  assert.equal(cohort.status,"stopped");
  assert.equal(cohort.stages[2].succeeded,0);
  assert.equal(cohort.stages[4].succeeded,0);
});

test("타 출처, 펜스 불일치, 바뀐 해시, 단절된 다음 키는 후속 성공으로 인정하지 않는다",async t=>{
  const f=await fixture(t);
  await f.chain();
  for(const sql of [
    "UPDATE ingest_stage_jobs SET source_key='us-scotus' WHERE stage='normalize'",
    "UPDATE ingest_stage_job_events SET fencing_token='9' WHERE event_type='job_stage_advanced' AND stage='normalize'",
    "UPDATE ingest_discovery_items_v1 SET snapshot_hash='changed'",
    "UPDATE ingest_stage_job_events SET safe_details='{}' WHERE event_type='job_stage_advanced' AND stage='crawl'",
  ]) {
    f.ingest.db.exec("SAVEPOINT old; "+sql);
    const cohort=(await f.run()).source(fr).cohort!;
    assert.equal(cohort.status,"unknown",sql);
    assert.equal(cohort.stages[5].succeeded,0);
    f.ingest.db.exec("ROLLBACK TO old; RELEASE old");
  }
});

test("새 발견에 속하지 않은 발송함과 브리지 종료도 누적 작업 수와 별개로 경고한다",async t=>{
  const f = await fixture(t);
  f.ingest.db.prepare(`INSERT INTO ingest_stage_dispatch_outbox
    (id,job_id,idempotency_key,stage,queue_name,message_id,payload,status,created_at,updated_at,dead_lettered_at)
    VALUES ('d','old','old','publish','q','x',?,'failed',?,?,?)`).run(secret,slot,slot,slot);
  f.ingest.db.prepare(`INSERT INTO ingest_core_bridge_outbox
    (id,bridge_key,job_id,article_id,operation,status,created_at,updated_at,dead_lettered_at)
    VALUES ('b','b','old','article','write','failed',?,?,?)`).run(slot,slot,slot);
  const r=await f.run();
  assert.equal(r.deadLetters?.total,0);
  assert.equal(r.stageQueue?.dispatchFailures,1);
  assert.equal(r.stageQueue?.bridgeFailures,1);
  assert.deepEqual(r.issues,["stage_queue.blocked"]);
});

test("벗어난 코호트 범위와 일부 D1 장애를 출처별로 격리한다",async t=>{
  const f=await fixture(t);
  f.ingest.db.prepare("UPDATE ingest_discovery_scans_v1 SET observed_count=129 WHERE job_id=?").run(f.ids.get(fr)!);
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref='discovery-snapshot:'||id||':129' WHERE id=?").run(f.ids.get(fr)!);
  f.ingest.beforeStatement=(sql,args)=>{if(sql.includes("WITH RECURSIVE items") && args[0]===f.ids.get(es))throw Error(secret);};
  const r=await f.run();
  assert.equal(r.source(fr).cohort,null);
  assert.equal(r.source(fr).discoveredCount,129);
  assert.equal(r.source(es).cohort,null);
  assert.equal(r.source(de).healthy,true);
  assert.deepEqual(r.issues,["source."+fr,"source."+es]);
});

test("후속 단계의 재시도와 임대 만료가 2시간 경계를 지나면 지연으로 집계한다",async t=>{
  const f=await fixture(t);
  await f.chain();
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET status='pending',completed_at=NULL,next_attempt_at=? WHERE stage='search'").run(at(80));
  const early=(await f.run(at(90))).source(fr).cohort!;
  assert.equal(early.retrying,1);
  assert.equal(early.delayed,false);
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET status='leased',lease_expires_at=? WHERE stage='search'").run(at(35));
  const late=(await f.run()).source(fr).cohort!;
  assert.equal(late.stages[5].leased,1);
  assert.equal(late.overdue,1);
  assert.equal(late.status,"delayed");
});

test("조회 오류나 초과분은 0이나 과거 집계로 바꾸지 않는다",async t=>{
  const f=await fixture(t);
  f.ingest.db.exec(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<97)
    INSERT INTO ingest_stage_jobs(id,idempotency_key,stage,article_id,source_key,source_version,content_hash,status,created_at,updated_at)
    SELECT x,x,'search',x,'de-bverfg','v','h','dead_letter','a','a' FROM n`);
  const r=await f.run();
  assert.equal(r.deadLetters?.total,null);
  assert.equal(r.deadLetters?.open,null);
  assert.equal(r.deadLetters?.atLeast,97);
  assert.equal(r.deadLetters?.currentSignals,null);
  f.ingest.beforeStatement=()=>{throw Error(secret);};
  const outage=await f.run();
  assert.equal(outage.deadLetters,null);
  assert.equal(outage.stageQueue,null);
  assert.ok(outage.bySource.every(s=>s.state==="unknown"));
  assert.equal(outage.degraded,true);
});

test("실제 종료 이벤트가 있는 발견 실패는 이후 정기 성공에도 미해결로 남는다",async t=>{
  const f=await fixture(t);
  await enqueueIngestStageDiscovery(f.ingest,raw,{sourceKey:fr,now:at(-1440),trigger:"cron"});
  const [job]=await claimIngestStageJobs(f.ingest,{stage:"discovery",workerId:"fixture",limit:1,now:at(-1430),leaseSeconds:300});
  await failIngestStageJob(f.ingest,{jobId:job.id,stage:"discovery",fencingToken:job.claimed_fencing_token!,
    errorCode:"legifrance.invalid_decision_identity",retry:false,now:at(-1429)});
  const r=await f.run();
  assert.equal(r.source(fr).healthy,true);
  assert.equal(r.deadLetters?.currentSignals?.unresolved,1);
  assert.equal(r.deadLetters?.open,1);
  assert.equal(r.degraded,true);
});

test("공개 v1 응답에서 증분 선별과 정기 heartbeat를 분리하고 원시 메타데이터를 숨긴다",async t=>{
  t.mock.timers.enable({apis:["Date"],now:Date.parse(now)});
  const f=await fixture(t);
  const keys = Object.keys(env).filter(k => k.startsWith("M8_") || k.startsWith("WORLDCONS_INGEST_STAGE"));
  for (const k of keys) {
    const prior=process.env[k];
    t.after(()=>{if(prior===undefined)delete process.env[k];else process.env[k]=prior;});
    process.env[k]=env[k];
  }
  for(const kind of ["crawler-daily","watchdog","admin-health","embedding-backfill","translation-drain"] as const){
    const time=new Date(latestM8ScheduledSlot(kind,Date.parse(now)-5*60_000)!).toISOString();
    f.ops.db.prepare("INSERT INTO ops_native_workflow_runs_v1 VALUES (?,?,?,?,?,'success')").run(kind,time,kind,time,time);
  }
  const request=async()=>runWithRuntimeD1Bindings(f.bindings,async()=>{
    const response=await GET();
    assert.equal(response.status,200);
    assert.equal(response.headers.get("cache-control"),"no-store");
    const body=await response.json();
    assert.equal(body.schemaVersion,1);
    assert.ok(!JSON.stringify(body).includes(secret));
    return body;
  });
  const first=await request();
  assert.equal(first.metrics.bySource.length,4);
  assert.equal(first.metrics.incrementalEmbedding.lastRunAt,null);
  assert.equal(first.status,"healthy",first.message);
  f.ops.db.exec("DELETE FROM ops_native_workflow_runs_v1 WHERE kind='embedding-backfill'");
  const result=await request();
  assert.equal(result.metrics.embeddingWorkflowLastRunAt,null);
  assert.deepEqual(result.metrics.stalledWorkflows,["embedding"]);
  assert.equal(result.status,"degraded");
  f.ops.beforeStatement=()=>{throw Error(secret);};
  const outage=await request();
  assert.equal(outage.metrics.pendingItems,null);
  assert.equal(outage.status,"degraded");
});

test("Workerd D1에서 과거 5000건과 무관하게 지정한 예약만 읽고 쓰기는 하지 않는다",async t=>{
  const resolver=createRequire(import.meta.url);
  const {Miniflare,convertV4MiniflareOptions}=createRequire(resolver.resolve("wrangler/package.json"))("miniflare");
  const runtime=new Miniflare(convertV4MiniflareOptions({modules:true,compatibilityDate:"2026-09-20",
    script:"export default {fetch(){return new Response('fixture')}}",d1Databases:{INGEST:"local-m6"},cf:false,unsafeRegisterWorker:false}));
  t.after(()=>runtime.dispose());
  const f=await fixture(t);
  await f.chain();
  const local:D1RuntimeDatabase=await runtime.getD1Database("INGEST");
  for(const row of f.ingest.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all())
    await local.prepare(String(row.sql)).all();
  for(const table of ["ingest_stage_jobs","ingest_stage_job_events","ingest_discovery_scans_v1","ingest_discovery_items_v1"])
    for(const row of f.ingest.rows(table))
      await local.prepare(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(()=>"?").join(",")})`)
        .bind(...Object.values(row)).all();
  await local.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<5000)
    INSERT INTO ingest_stage_jobs(id,idempotency_key,stage,article_id,source_key,source_version,content_hash,status,created_at,updated_at)
    SELECT x,x,'discovery',x,'de-bverfg','v','h','succeeded','a','a' FROM n`).all();
  let reads=0,writes=0,queries=0;
  const ingest:D1RuntimeDatabase={prepare(sql){
    assert.match(sql.trim(),/^(SELECT|WITH)\s/);
    let stmt=local.prepare(sql);
    return {bind(...values){stmt=stmt.bind(...values);return this;},async all<T>(){
      const result=await stmt.all<T>();
      queries++;reads+=Number(result.meta?.rows_read);writes+=Number(result.meta?.rows_written);
      return result;
    }};
  }};
  const [latest]=await readWatchdogDiscovery(ingest,fr,slot,now);
  const cohort=await readStageCohort({...f.db,ingest},latest,now);
  assert.equal(cohort.stages[5].succeeded,1);
  assert.equal((await readStageFailures({...f.db,ingest},now)).total,0);
  t.diagnostic(JSON.stringify({queries,reads,writes}));
  assert.equal(queries,3);
  assert.equal(writes,0);
  assert.ok(reads<500);
});

test("공식 HJ 원문 대기는 정상 종료하되 완료 증거나 원문 대기 사유가 사라지면 경고한다",async t=>{
  const f = await fixture(t,true);
  const url = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32174";
  f.core.db.prepare(`UPDATE articles SET source_key=?,canonical_url=?,status='metadata_only',review_state='needs_triage',
    lifecycle_collection_state='metadata_only',lifecycle_processing_state='not_ready',lifecycle_review_state='needs_review',
    lifecycle_attention_code='collection.metadata_only',summary_json=NULL,source_metadata=?`).run(es,url,
    JSON.stringify({hjId:"32174",sourceTextStatus:"awaiting_hj_full_text",review:{reason:"official_source_body_unavailable"}}));
  await f.chain({source:es,url});
  const result = await f.run(), cohort = result.source(es).cohort!;
  assert.equal(cohort.awaitingSource,1);
  assert.equal(cohort.stopped,1);
  assert.equal(cohort.currentSearch,0);
  assert.equal(result.degraded,false);
  assert.ok(!JSON.stringify(result).includes(url));
  f.ingest.db.exec("SAVEPOINT proof; UPDATE ingest_stage_job_events SET fencing_token='9' WHERE stage='normalize' AND event_type='job_succeeded'");
  assert.equal((await f.run()).source(es).healthy,false);
  f.ingest.db.exec("ROLLBACK TO proof; RELEASE proof");
  f.core.db.exec("UPDATE articles SET source_metadata='{}'");
  assert.equal((await f.run()).source(es).cohort?.unexplainedStops,1);
});

test("기존 공개 판례는 동일 출처와 현행 공개·검색 근거가 있어야 정상 종료로 인정한다",async t=>{
  const f = await fixture(t,true);
  const url = String(f.core.rows("articles")[0].canonical_url);
  t.mock.timers.enable({apis:["Date"],now:Date.parse(at(-1))});
  await publish(f.core,"owner",{e2eApproval:undefined});
  f.db.search.db.prepare("INSERT INTO search_documents(article_id,source_key,publication_state,updated_at) VALUES (?,?,'published',?)")
    .run(articleId,fr,at(-1));
  await f.chain({source:fr,url});
  const result = await f.run(), cohort = result.source(fr).cohort!;
  assert.equal(cohort.existingOwner,1);
  assert.equal(cohort.stages[2].succeeded,0);
  assert.equal(cohort.currentSearch,0);
  assert.equal(result.degraded,false);
  f.db.search.db.prepare("UPDATE search_documents SET source_key=?").run(es);
  assert.equal((await f.run()).source(fr).healthy,false);
});

test("원문 재확인 지연과 근거 누락은 경보로 남고 정상 대기는 건수만 표시한다",async t=>{
  const f = await fixture(t,true);
  f.core.db.prepare(`UPDATE articles SET source_key=?,canonical_url='https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32174',
    content_hash=?,status='metadata_only',review_state='needs_triage',lifecycle_collection_state='metadata_only',
    lifecycle_processing_state='not_ready',lifecycle_review_state='needs_review',lifecycle_attention_code='collection.metadata_only',
    summary_json=NULL,source_metadata=?`).run(es,hash,JSON.stringify({hjId:"32174",sourceTextStatus:"awaiting_hj_full_text",
    review:{reason:"official_source_body_unavailable"}}));
  await registerIngestStageJob(f.ingest,{stage:"translate",articleId,sourceKey:es,sourceVersion:hash,contentHash:hash,now:at(-15)});
  const [job] = await claimIngestStageJobs(f.ingest,{stage:"translate",workerId:"fixture",limit:1,now:at(-14),leaseSeconds:300});
  await failIngestStageJob(f.ingest,{jobId:job.id,stage:"translate",fencingToken:job.claimed_fencing_token!,
    errorCode:"ingest_stage.translate_skipped",retry:false,now:at(-13)});
  const overdue=await f.run();
  assert.equal(overdue.deadLetters?.alerting,1);
  assert.equal(overdue.degraded,true);
  f.core.db.prepare("UPDATE articles SET fetched_at=?").run(at(15));
  const r = await f.run();
  assert.equal(r.deadLetters?.total,1);
  assert.equal(r.deadLetters?.open,1);
  assert.equal(r.deadLetters?.alerting,0);
  assert.equal(r.degraded,false);
  assert.ok(!JSON.stringify(r).includes(job.id));
  f.ingest.db.exec("DELETE FROM ingest_stage_job_events WHERE event_type='job_dead_lettered'");
  const changed = await f.run();
  assert.equal(changed.deadLetters?.alerting,1);
  assert.equal(changed.deadLetters?.currentSignals?.unknown,1);
  assert.equal(changed.degraded,true);
});
