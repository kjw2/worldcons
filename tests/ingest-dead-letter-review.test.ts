import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { executeM8TaskNative } from "@/lib/cloudflare/async-pipeline/native-executor";
import { buildM8TaskMessage } from "@/lib/cloudflare/async-pipeline/contracts";
import type { WatchdogEvaluation } from "@/lib/ops/watchdog";
import { runWithRuntimeD1Bindings, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { appendResolution } from "../scripts/audit-ingest-dead-letter";
import { recordRemovalAuthority } from "@/lib/cloudflare/e2e/manual-approval";
import { SqliteD1, articleId, publish } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { recordAutomaticApproval } from "@/lib/cloudflare/e2e/automatic-approval";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { digestText, readTerminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { readSuccessors } from "@/lib/ops/stage-successor";
import { inspectPublication } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { reviewDeadLetter } from "@/lib/cloudflare/ingest-stages/dead-letter-review";
import { readWatchdogStageBacklog } from "@/lib/ops/watchdog-staged";
import { readStageExceptionRegister, readStageFailureReview, readStageFailures } from "@/lib/ops/stage-evidence";
import { redriveIngestStageDeadLetter } from "@/lib/cloudflare/ingest-stages/redrive";
import { completeIngestStageJob, registerIngestStageJob, claimIngestStageJobs, failIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { parseAdminIngestStageRedriveBody } from "@/lib/security/admin-api-validation";
import type { IngestStage } from "@/lib/cloudflare/ingest-stages/contracts";

const fr = "fr-conseil-constitutionnel";
const es = "es-tribunal-constitucional";
const terminal = "2026-10-11T22:00:00.000Z";
const now = "2026-10-12T06:00:00.000Z";
const hash = "b".repeat(64);
const aliasId = "22222222-2222-4222-8222-222222222222";

function databases(t: test.TestContext) {
  const ingest = new SqliteD1("ingest"), core = new SqliteD1(), search = new SqliteD1("search");
  t.after(() => { ingest.close(); core.close(); search.close(); });
  return { ingest, core, search };
}

async function fail(ingest: SqliteD1, stage: IngestStage, code: string, id = articleId, source = fr) {
  const daily = stage === "discovery";
  const contentHash = daily ? await digestText(JSON.stringify({sourceKey: source, limit: 1, rangeDays: null})) : hash;
  const { job } = await registerIngestStageJob(ingest, {
    stage, articleId: daily ? `scheduled-discovery:${source}:1:default` : id, sourceKey: source,
    sourceVersion: daily ? "discovery-request-v1:2026-10-11" : contentHash, contentHash, now: terminal,
    payloadRef: daily ? `stages/ingest-discovery-request/${source}/${contentHash}.json` : null,
  });
  if (daily) ingest.db.prepare("UPDATE ingest_stage_jobs SET attempt_count=7 WHERE id=?").run(job.id);
  const [claimed] = await claimIngestStageJobs(ingest, {stage, workerId: "test", limit: 1, now: terminal, leaseSeconds: 300});
  const result = await failIngestStageJob(ingest, {jobId: job.id, stage, errorCode: code, retry: daily,
    fencingToken: claimed.claimed_fencing_token!, now: terminal});
  assert.equal(result?.status, "dead_letter");
  return job.id;
}

test("NeuRIS reviews every terminal in the inventory and keeps invalid evidence alerting", async t => {
  const db = databases(t);
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) {
    ids.push(await fail(db.ingest, "translate", "neuris.identity_or_source_review_required",
      "native:" + i.toString(16).padStart(32, "0"), "de-bverfg"));
  }
  for (const order of ["OFF", "ON"]) {
    db.ingest.db.exec("PRAGMA reverse_unordered_selects=" + order);
    const report = await readStageExceptionRegister(db, now);
    assert.equal(report.summary.currentSignals?.unknown, 0);
    assert.equal(report.summary.alerting, ids.length);
    assert.deepEqual(report.records.filter(r => r.alert && r.kind === "quality").map(r => r.jobId).sort(), [...ids].sort());
  }
  db.ingest.db.prepare("DELETE FROM ingest_stage_job_events WHERE job_id=? AND event_type='job_dead_lettered'").run(ids[11]);
  const report = await readStageExceptionRegister(db, now);
  assert.equal(report.summary.alerting, ids.length);
  assert.equal(report.summary.currentSignals?.unknown, 1);
  assert.equal(report.records.find(r => r.jobId === ids[11])?.kind, "unknown");
});

async function discovery(t: test.TestContext) {
  const db = databases(t);
  const id = await fail(db.ingest, "discovery", "legifrance.request_deferred");
  const review = (at = now) => reviewDeadLetter(db, "discovery", id, at);
  const initial = await review();
  assert.equal(initial.action, "redrive", initial.reason);
  assert.ok(initial.reviewToken);
  const input = { stage: "discovery" as const, jobId: id, operatorId: "operator", reason: "cooldown cleared",
    expectedFencingToken: "8", reviewToken: initial.reviewToken, now };
  return { ...db, review, input, redrive: () => redriveIngestStageDeadLetter(db.ingest, input) };
}

test("dry-run is read-only, manual admission is exact and concurrent submissions get one monotonic retry", async t => {
  const { ingest, review, input, redrive } = await discovery(t);
  assert.equal(ingest.rows("ingest_stage_redrive_records").length, 0);
  const before = ingest.rows("ingest_stage_job_events");
  assert.equal((await review()).reviewToken, input.reviewToken);
  assert.equal((await review("2026-10-12T21:00:00.000Z")).reviewToken, null);
  const body = { stage: "discovery", jobId: input.jobId, reason: input.reason, confirmation: "redrive", fencingToken: "8" };
  assert.equal(parseAdminIngestStageRedriveBody(body).ok, false);
  assert.equal(parseAdminIngestStageRedriveBody({...body, reviewToken:input.reviewToken}).ok, true);
  assert.equal((await redriveIngestStageDeadLetter(ingest, {...input,reviewToken:hash})).outcome,"denied_fencing_mismatch");
  assert.equal((await redriveIngestStageDeadLetter(ingest, {...input,expectedFencingToken:"7"})).outcome,"denied_fencing_mismatch");
  const outcomes = await Promise.all([redrive(), redrive()]);
  assert.equal(outcomes.filter(r => r.outcome === "redriven").length, 1);
  assert.equal((await redrive()).outcome, "denied_nonterminal");
  const wins = ingest.rows("ingest_stage_redrive_records").filter(r => r.outcome === "redriven");
  assert.equal(wins.length, 1);
  assert.equal(wins[0].previous_fencing_token, "8");
  assert.equal(wins[0].previous_error_code, "legifrance.request_deferred");
  assert.deepEqual(ingest.rows("ingest_stage_job_events"), before);
  assert.equal(ingest.rows("ingest_stage_jobs")[0].next_attempt_at, null);
  const [leased] = await claimIngestStageJobs(ingest,{stage:"discovery",workerId:"test",limit:1,now,leaseSeconds:300});
  assert.equal(leased.claimed_fencing_token, "9");
});

test("admin admission rechecks version, identity, cooldown, retryable flag, lease and terminal outboxes inside the batch", async t => {
  for (const sql of [
    "UPDATE ingest_stage_jobs SET source_version='other'",
    "UPDATE ingest_stage_jobs SET source_key='us-scotus'",
    "UPDATE ingest_stage_jobs SET content_hash='drift'",
    "UPDATE ingest_stage_jobs SET payload_ref='stages/canary/test'",
    "UPDATE ingest_stage_jobs SET claimed_fencing_token='9'",
    "UPDATE ingest_stage_jobs SET last_failure_retryable=0",
    "UPDATE ingest_stage_jobs SET last_failure_retryable=NULL",
    "UPDATE ingest_stage_jobs SET lease_expires_at='2099-01-01'",
    "UPDATE ingest_stage_jobs SET next_attempt_at='2099-01-01'",
    "UPDATE ingest_stage_jobs SET last_error_code='ingest_stage.discovery_failed'",
    "INSERT INTO source_request_governor_states VALUES ('legifrance-constit-api-v1',NULL,'2099-01-01','now')",
    "INSERT INTO ingest_discovery_scans_v1(job_id,source_key,manifest_ref,manifest_hash,observed_count,status,captured_at,updated_at) SELECT id,source_key,'a','b',0,'reserved','now','now' FROM ingest_stage_jobs",
    "INSERT INTO ingest_stage_dispatch_outbox(id,job_id,idempotency_key,stage,queue_name,message_id,payload,status,created_at,updated_at,dead_lettered_at) SELECT 'd',id,idempotency_key,stage,'q','m','{}','failed','now','now','now' FROM ingest_stage_jobs",
    "INSERT INTO ingest_core_bridge_outbox(id,job_id,bridge_key,article_id,operation,status,created_at,updated_at,dead_lettered_at) SELECT 'b',id,'k',article_id,'x','failed','now','now','now' FROM ingest_stage_jobs",
  ]) {
    const {ingest,redrive} = await discovery(t);
    ingest.beforeBatch = () => { ingest.db.exec(sql); };
    assert.notEqual((await redrive()).outcome, "redriven", sql);
    assert.equal(ingest.rows("ingest_stage_jobs")[0].status,"dead_letter");
    assert.equal(ingest.rows("ingest_stage_redrive_records")[0].outcome, "denied_fencing_mismatch");
  }
});

test("failure of the audit transaction rolls back job and receipt", async t => {
  const {ingest,redrive} = await discovery(t);
  ingest.failAtEnd = true;
  await assert.rejects(redrive);
  assert.equal(ingest.rows("ingest_stage_jobs")[0].status,"dead_letter");
  assert.equal(ingest.rows("ingest_stage_redrive_records").length,0);
});

test("local Workerd D1 accepts the nested audit guard and serializes two redrives", async t => {
  // SQLite alone does not enforce D1's expression depth of 100.
  const resolver = createRequire(import.meta.url);
  const { Miniflare, convertV4MiniflareOptions } = createRequire(resolver.resolve("wrangler/package.json"))("miniflare");
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules:true, compatibilityDate:"2026-09-20",
    script:"export default {fetch(){return new Response('fixture')}}", d1Databases:{INGEST:"local-m4"},
    cf:false,unsafeRegisterWorker:false }));
  t.after(async()=>{await runtime.dispose();});
  const db: D1RuntimeDatabase = await runtime.getD1Database("INGEST");
  const {ingest,input} = await discovery(t);
  for (const row of ingest.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all())
    await db.prepare(String(row.sql)).all();
  for (const table of ["ingest_stage_jobs","ingest_stage_job_events"]) {
    for (const row of ingest.rows(table))
      await db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(()=>"?").join(",")})`)
        .bind(...Object.values(row)).all();
  }
  const review = await reviewDeadLetter({ingest:db,core:null,search:null},"discovery",input.jobId,now);
  assert.equal(review.reviewToken,input.reviewToken);
  const results = await Promise.all([redriveIngestStageDeadLetter(db,input),redriveIngestStageDeadLetter(db,input)]);
  assert.equal(results.filter(r=>r.outcome==="redriven").length,1);
  const [next] = await claimIngestStageJobs(db,{stage:"discovery",workerId:"local",limit:1,leaseSeconds:300,now});
  assert.equal(next.claimed_fencing_token,"9");
});

test("unknown failure, missing event, wrong stage, D1 errors and an identity block never authorize redrive", async t => {
  const db = databases(t);
  const id = await fail(db.ingest, "search", "unexpected");
  assert.equal((await reviewDeadLetter(db,"search",id,now)).reason,"unknown_failure");
  db.ingest.db.exec("UPDATE ingest_stage_jobs SET last_error_summary='private credentials'");
  const unknown=await readStageExceptionRegister(db,now);
  assert.equal(unknown.records[0].kind,"unresolved");
  assert.equal(unknown.records[0].alert,true);
  assert.equal(unknown.records[0].action,"quarantine_and_alert");
  assert.doesNotMatch(JSON.stringify(unknown),/private credentials/);
  assert.equal((await reviewDeadLetter(db,"publish",id,now)).reason,"terminal_unconfirmed");
  db.ingest.db.exec("UPDATE ingest_stage_jobs SET last_failure_retryable=1");
  assert.equal((await redriveIngestStageDeadLetter(db.ingest,{stage:"search",jobId:id,operatorId:"reviewer",
    reason:"manual",expectedFencingToken:"1",reviewToken:hash,now})).outcome,"denied_fencing_mismatch");
  db.ingest.db.exec("DELETE FROM ingest_stage_job_events");
  assert.equal((await reviewDeadLetter(db,"search",id,now)).reason,"terminal_unconfirmed");
  const lost=(await readStageExceptionRegister(db,now)).records[0];
  assert.equal(lost.kind,"unknown");
  assert.equal(lost.alert,true);
  db.ingest.beforeStatement=()=>{throw Error("private credentials");};
  const r = await reviewDeadLetter(db,"search",id,now);
  assert.equal(r.reason,"review_unavailable");
  assert.equal(r.resolved,false);
  assert.doesNotMatch(JSON.stringify(r),/private/);
});

async function verified(t: test.TestContext, successor = false) {
  const db = databases(t);
  const { core, search, ingest } = db;
  const id = await fail(ingest,"search","e2e.staged_dead_letter");
  const url = "https://www.conseil-constitutionnel.fr/decision/2026/2026912QPC.htm";
  const title = "Décision n° 2026-912 QPC";
  const candidate = "native:" + (await digestText(fr + "\u001f" + url)).slice(0, 32);
  const currentHash = successor ? "c".repeat(64) : hash;
  core.db.prepare(`UPDATE articles SET original_title=?,canonical_url=?,original_url=?,content_hash=?,summary_json=?,
    korean_title=?,source_metadata=json_set(source_metadata,'$.caseNumber','2026-912 QPC')`)
    .run(title,url,url,currentHash,JSON.stringify(validSummary),validSummary.koreanTitle);
  const approval = await recordAutomaticApproval(core,{articleId,sourceKey:fr,candidateId:candidate,pipelineRunId:"fixture",
    sourceArtifactRef:"stages/ingest-crawl/" + fr + "/" + currentHash + ".json",sourceArtifactHash:currentHash,
    cleanedSourceText:String(core.rows("articles")[0].cleaned_text),
    candidateUrl:url,canonicalUrl:url,candidateTitle:title,now});
  const result = await publish(core,"dead-letter",{e2eApproval:approval});
  const message = {schemaVersion:1,type:"e2e-search-repair",outboxId:result.generation!.searchRepairOutboxId};
  assert.equal((await consumeSearchRepair(core,search,message)).status,"awaiting_verification");
  const review = () => reviewDeadLetter(db,"search",id,new Date().toISOString());
  assert.equal((await review()).resolved,false);
  const apiBaseUrl="https://fixture.example/api";
  const response = await verifySearchRepair(core,search,message,{deploymentRef:"fixture",apiBaseUrl,
    fetch:async input=>handleWorldconsSearchRequest(new Request(String(input)),{
      ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:core,searchBinding:search})});
  assert.equal(response.status,"completed_verified",JSON.stringify(response));
  return {...db,review,id,url,candidate};
}

async function addPath(ingest: SqliteD1, url: string, candidate: string, current: boolean, source = fr) {
  const at = current ? "2026-10-12T03:00:00.000Z" : terminal;
  const contentHash = current ? "c".repeat(64) : hash;
  const payloadRef = "stages/ingest-crawl/" + source + "/" + contentHash + ".json";
  const stages: IngestStage[] = ["crawl", "normalize", "translate"];
  if (!current) stages.push("public-judgment", "publish", "search");
  let previous;
  for (const stage of stages) {
    const { job } = await registerIngestStageJob(ingest, {
      articleId: ["crawl","normalize"].includes(stage) ? candidate : articleId, sourceKey: source,
      stage, contentHash, sourceVersion: contentHash, payloadRef, now: at,
    });
    if (previous) {
      const details = { nextStage: stage, nextKey: job.idempotency_key,
        ...(stage === "translate" ? { fromArticleId: candidate, resolvedArticleId: articleId } : {}) };
      ingest.db.prepare(`INSERT INTO ingest_stage_job_events
        (id,job_id,event_type,stage,fencing_token,safe_details,occurred_at)
        VALUES (?,?,'job_stage_advanced',?,'1',?,?)`).run("job-advanced:" + previous.id + ":1",
          previous.id,previous.stage,JSON.stringify(details),at);
    }
    if (stage !== "search") ingest.db.prepare(`UPDATE ingest_stage_jobs SET status='succeeded',
      attempt_count=1,claimed_fencing_token='1',result_ref=?,completed_at=? WHERE id=?`)
      .run(stage === "crawl" ? url : articleId,at,job.id);
    previous = job;
  }
}

test("후속 버전은 운영 경보에서만 분리하고 과거 실패의 재시도·종결 권한을 주지 않는다", async t => {
  const db = await verified(t, true);
  const read = () => readStageFailureReview(db, new Date().toISOString());
  assert.equal((await read()).summary.alerting, 1);
  await addPath(db.ingest, db.url, db.candidate, true);
  assert.equal((await read()).summary.alerting, 1);
  await addPath(db.ingest, db.url, db.candidate, false);
  const before = [db.ingest, db.core, db.search].map(d => d.db.prepare("SELECT total_changes() n").get());
  const { summary, reviewed } = await read();
  assert.equal(summary.total, 1);
  assert.equal(summary.open, 1);
  assert.equal(summary.alerting, 0);
  assert.equal(summary.currentSignals?.superseded, 1);
  assert.equal(summary.currentSignals?.recovery, 0);
  assert.equal(reviewed[0].id, db.id);
  assert.equal(reviewed[0].reason, "superseded");
  const entry=(await readStageExceptionRegister(db,new Date().toISOString())).records[0];
  assert.equal(entry.kind,"superseded");
  assert.equal(entry.action,"link_successor");
  assert.equal(entry.evidence.ownerId,articleId);
  assert.ok(entry.evidence.versionId && entry.evidence.generationId && entry.evidence.verificationId);
  assert.equal(entry.alert,false);
  assert.ok(!JSON.stringify(summary).includes(articleId));
  const exact = await db.review();
  assert.equal(exact.reason, "stale_source");
  assert.equal(exact.resolved, false);
  assert.equal(exact.reviewToken, null);
  assert.ok(await inspectPublication(db.core, db.search, articleId));
  assert.deepEqual([db.ingest, db.core, db.search].map(d => d.db.prepare("SELECT total_changes() n").get()), before);
  db.search.db.exec("UPDATE search_fts SET title='different'");
  assert.equal(await inspectPublication(db.core, db.search, articleId), null);
});

test("경로·시각·정본·이벤트 또는 검색 펜스가 달라지면 후속 버전 경보를 다시 연다", async t => {
  const db = await verified(t, true);
  await addPath(db.ingest, db.url, db.candidate, false);
  await addPath(db.ingest, db.url, db.candidate, true);
  const read = () => readStageFailures(db, new Date().toISOString());
  assert.equal((await read()).alerting, 0);
  for (const [target, sql] of [
    [db.ingest, "UPDATE ingest_stage_jobs SET result_ref=result_ref||'?x' WHERE stage='crawl'"],
    [db.ingest, "UPDATE ingest_stage_jobs SET created_at='2025-01-01' WHERE stage='crawl'"],
    [db.ingest, "UPDATE ingest_stage_jobs SET result_ref='foreign' WHERE stage='normalize'"],
    [db.ingest, "UPDATE ingest_stage_jobs SET payload_ref='other' WHERE stage='translate'"],
    [db.ingest, "UPDATE ingest_stage_job_events SET fencing_token='9' WHERE stage='normalize'"],
    [db.ingest, "DELETE FROM ingest_stage_job_events WHERE stage='publish'"],
    [db.core, "UPDATE articles SET catalog_ai_stale_v4=1"],
    [db.search, "UPDATE e2e_search_generation_guards_v1 SET fencing_token=fencing_token+1"],
  ] as const) {
    target.db.exec("SAVEPOINT change");
    try {
      target.db.exec(sql);
      const summary = await read();
      assert.equal(summary.alerting, 1, sql);
      assert.equal(summary.currentSignals?.unresolved, 1, sql);
    } finally { target.db.exec("ROLLBACK TO change; RELEASE change"); }
  }
});

test("스페인 HJ 별칭은 과거 경로에만 허용하며 현행 정본과 심사 정책이 모두 일치해야 한다", async t => {
  const { ingest } = databases(t);
  const id = await fail(ingest, "search", "e2e.staged_dead_letter", articleId, es);
  const job = await readTerminal(ingest, id);
  assert.ok(job);
  const url = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/30123";
  const alias = url + "?ACTION=disposiciones-citadas";
  const key = async (address: string) => "native:" + (await digestText(es + "\u001f" + address)).slice(0, 32);
  await addPath(ingest, alias, await key(alias), false, es);
  await addPath(ingest, url, await key(url), true, es);
  const article = { id: articleId, source_key: es, content_hash: "c".repeat(64), state: "published",
    generation_id: "gen", history: 1, eligible: 1, version_hash: hash, canonical_url: url, hj_id: "30123" };
  const receipt = { article_id: articleId, source_key: es, generation_id: "gen", result: "completed_verified",
    approved_at: now, created_at: now, verified_at: now, discovery_candidate_id: "hj-remaining:30123",
    policy_version: "worldcons.spain-p3-3-remaining-review.v1", source_artifact_hash: hash,
    source_evidence_ref: "core:spain-remaining-source:" + hash };
  const matches = async (a = article, r = receipt) =>
    (await readSuccessors(ingest, [{ job, article: a, receipt: r }])).has(id);
  assert.equal(await matches(), true);
  assert.equal(await matches({ ...article, hj_id: "30124" }), false);
  assert.equal(await matches({ ...article, canonical_url: alias }), false);
  assert.equal(await matches(article, { ...receipt, approved_at: terminal }), false);
  assert.equal(await matches(article, { ...receipt, policy_version: "unknown" }), false);
  assert.equal(await matches(article, { ...receipt, source_artifact_hash: "d".repeat(64) }), false);
  assert.equal(await matches(article, { ...receipt, discovery_candidate_id: "hj-remaining:30124" }), false);
  let reads = 0;
  ingest.beforeStatement = sql => {
    if (sql.includes("FROM json_each(?) k") && ++reads === 2)
      ingest.db.exec("DELETE FROM ingest_stage_job_events WHERE stage='normalize'");
  };
  await assert.rejects(matches(), /successor_changed/);
});

test("운영 집계는 현행 영수증과 검색 펜스를 재확인하고 조회 실패나 변경을 종결로 간주하지 않는다", async t => {
  const db = await verified(t);
  const read = () => readStageFailures(db, new Date().toISOString());
  const first = await read();
  assert.equal(first.total, 1);
  assert.equal(first.alerting, 0);
  assert.equal(first.currentSignals?.recovery, 1);
  assert.ok(!JSON.stringify(first).includes(articleId));
  db.search.db.exec("UPDATE e2e_search_generation_guards_v1 SET fencing_token=fencing_token+1");
  assert.equal((await read()).currentSignals?.unresolved, 1);
  assert.equal((await read()).alerting, 1);
  db.search.beforeStatement = () => { throw Error("private"); };
  assert.equal((await read()).currentSignals, null);
  db.search.beforeStatement = () => { db.ingest.db.exec("UPDATE ingest_stage_jobs SET content_hash='changed'"); };
  await assert.rejects(read, /inventory_changed/);
});

test("current verified P3 and live Search fingerprints explain a terminal job without editing it", async t => {
  const {ingest,review,core,search} = await verified(t);
  const before = [ingest,core,search].map(d=>d.db.prepare("SELECT total_changes() n").get());
  const r = await review();
  assert.equal(r.reason,"current_verified");
  assert.equal(r.resolved,true);
  assert.equal(r.action,"none");
  assert.equal(r.reviewToken,null);
  assert.doesNotMatch(JSON.stringify(r),/official decision text|source_metadata|summary_json|payload_ref/);
  assert.deepEqual([ingest,core,search].map(d=>d.db.prepare("SELECT total_changes() n").get()),before);
  assert.equal(ingest.rows("ingest_stage_jobs")[0].status,"dead_letter");
  search.db.exec("UPDATE search_fts SET title='drift'");
  assert.equal((await review()).resolved,false);
});

test("resolution files are append-only, idempotent and cannot close a later unverified observation", async t => {
  const {id,review,core} = await verified(t);
  const directory = mkdtempSync(join(tmpdir(),"worldcons-m4-"));
  const observation = await review();
  const file = await appendResolution(directory,"search",id,observation);
  t.after(()=>{unlinkSync(file); rmdirSync(directory);});
  const saved = readFileSync(file,"utf8");
  assert.equal(await appendResolution(directory,"search",id,await review()),file);
  core.db.exec("DELETE FROM e2e_verification_evidence_v1");
  await assert.rejects(appendResolution(directory,"search",id,await review()),/unresolved/);
  assert.equal(readFileSync(file,"utf8"),saved);
});

test("verified withdrawal stays private and cannot restore an old approval", async t => {
  const {ingest,core,search,review} = await verified(t);
  const version = core.rows("article_content_versions_p3")[0];
  const removal = await recordRemovalAuthority(core,{articleId,snapshot:version,actorType:"system",
    requestId:"remove",targetState:"withdrawn",now});
  const result = await publish(core,"remove",{captureLegacy:false,versionId:String(version.id),
    targetState:"withdrawn",e2eApproval:removal});
  const message = {schemaVersion:1,type:"e2e-search-repair",outboxId:result.generation!.searchRepairOutboxId};
  await consumeSearchRepair(core,search,message);
  const apiBaseUrl="https://fixture.example/api";
  const v = await verifySearchRepair(core,search,message,{deploymentRef:"fixture",apiBaseUrl,
    fetch:async input=>handleWorldconsSearchRequest(new Request(String(input)),{
      ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:core,searchBinding:search})});
  assert.equal(v.status,"withdrawal_verified");
  const held = await review();
  assert.equal(held.disposition,"policy_hold");
  const history = await readStageFailures({ingest,core,search},new Date().toISOString());
  assert.equal(history.currentSignals?.policyHold,1);
  const record=(await readStageExceptionRegister({ingest,core,search},new Date().toISOString())).records[0];
  assert.equal(record.action,"keep_private");
  assert.equal(record.nextCheckAt,null);
  assert.ok(record.evidence.verificationId);
  assert.equal(history.open,1);
  assert.equal(history.alerting,0);
  assert.equal(held.resolved,false);
  assert.equal(held.reviewToken,null);
});

test("approval drift, head race, missing receipts, stale source and terminal Core outbox all fail closed", async t => {
  const {core,search,review} = await verified(t);
  for (const sql of [
    "UPDATE e2e_approval_evidence_v1 SET approval_snapshot_hash='drift'",
    "UPDATE article_content_versions_p3 SET cleaned_text='changed'",
    "UPDATE articles SET content_hash='changed'",
    "UPDATE articles SET source_key='us-scotus'",
    "UPDATE e2e_verification_evidence_v1 SET evidence_document='{}'",
    "UPDATE e2e_search_repair_outbox_v1 SET status='dead_letter'",
    "DELETE FROM e2e_search_apply_receipts_v1",
  ]) {
    core.db.exec("SAVEPOINT review");
    core.db.exec(sql);
    assert.equal((await review()).resolved,false,sql);
    core.db.exec("ROLLBACK TO review; RELEASE review");
  }
  core.db.exec("SAVEPOINT race");
  search.beforeStatement=()=>{core.db.exec("UPDATE e2e_approval_evidence_v1 SET approval_snapshot_hash='changed'");};
  assert.equal((await review()).resolved,false);
  core.db.exec("ROLLBACK TO race; RELEASE race");
  search.beforeStatement=()=>{core.db.exec("UPDATE article_publications_p3 SET revision='999'");};
  assert.equal((await review()).resolved,false);
});

test("an HJ alias requires matching official ID, text, hash, date and an eligible current owner", async t => {
  const db = databases(t);
  const {core,ingest} = db;
  const url="https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32114";
  core.db.prepare(`UPDATE articles SET source_key=?,canonical_url=?,original_published_at='2026-09-19',content_hash=?,
    source_metadata=json_set(source_metadata,'$.hjId','32114')`).run(es,url,hash);
  await publish(core,"owner");
  const row = core.rows("articles")[0];
  const alias = {...row,id:aliasId,slug:"alias",canonical_url:url+"?ACTION=PDF",original_url:url+"?ACTION=PDF"};
  core.db.prepare(`INSERT INTO articles (${Object.keys(alias).join(",")}) VALUES (${Object.keys(alias).map(()=>"?").join(",")})`)
    .run(...Object.values(alias) as never[]);
  const id=await fail(ingest,"public-judgment","e2e.duplicate_official_case",aliasId,es);
  const review=()=>reviewDeadLetter(db,"public-judgment",id,now);
  // A matching owner alone is insufficient without a current search receipt.
  assert.equal((await review()).reason,"owner_search_unconfirmed");
  assert.equal((await readStageFailures(db,now)).currentSignals?.duplicate,0);
  assert.equal((await readStageFailures(db,now)).alerting,1);
  core.db.prepare("UPDATE articles SET cleaned_text='drift' WHERE id=?").run(articleId);
  assert.equal((await readStageFailures(db,now)).currentSignals?.unresolved,1);
  assert.equal((await review()).resolved,false);
});

test("HJ pending body stays on hold without inferring a recovery from translate_skipped", async t => {
  const db = databases(t);
  const id=await fail(db.ingest,"translate","ingest_stage.translate_skipped",articleId,es);
  db.core.db.prepare(`UPDATE articles SET source_key=?,canonical_url='https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32174',
    fetched_at='2026-10-11T22:00:00.000Z',content_hash=?,status='metadata_only',review_state='needs_triage',lifecycle_collection_state='metadata_only',
    lifecycle_processing_state='not_ready',lifecycle_review_state='needs_review',lifecycle_attention_code='collection.metadata_only',
    summary_json=NULL,source_metadata=?`).run(es,hash,JSON.stringify({hjId:"32174",sourceTextStatus:"awaiting_hj_full_text",
    review:{reason:"official_source_body_unavailable"}}));
  const r=await reviewDeadLetter(db,"translate",id,now);
  assert.equal(r.disposition,"external_wait");
  assert.equal((await readStageFailures(db,now)).currentSignals?.externalWait,1);
  assert.equal((await readStageFailures(db,now)).alerting,0);
  const wait=(await readStageExceptionRegister(db,now)).records[0];
  assert.equal(wait.jobId,id);
  const missing = await readStageExceptionRegister(db,now);
  assert.equal(missing.hjWaits.length,1);
  assert.equal(missing.hjWaits[0].action,"quarantine_and_alert");
  assert.equal(missing.hjAlerting,1);
  assert.equal(missing.summary.total,1);
  assert.equal(missing.requiresAttention,true);
  const url="https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32174";
  for (const stage of ["crawl","normalize"] as const) {
    const {job}=await registerIngestStageJob(db.ingest,{stage,sourceKey:es,articleId:"native:body",
      sourceVersion:"snapshot",contentHash:hash,now:terminal});
    const [claimed]=await claimIngestStageJobs(db.ingest,{stage,workerId:"fixture",limit:1,leaseSeconds:300,now:terminal});
    assert.ok(await completeIngestStageJob(db.ingest,{jobId:job.id,stage,now:terminal,
      fencingToken:claimed.claimed_fencing_token!,resultRef:stage==="crawl"?url:articleId}));
    if(stage==="normalize") db.core.db.prepare("UPDATE articles SET source_metadata=json_set(source_metadata,'$.ingestion.runId',?)")
      .run("ingest-stage:"+job.id);
  }
  const checked=await readStageExceptionRegister(db,now);
  assert.equal(checked.requiresAttention,false);
  assert.equal(checked.hjWaits[0].action,"recheck_source");
  assert.equal(checked.hjWaits[0].nextCheckAt,wait.nextCheckAt);
  assert.equal(checked.hjWaits[0].articleId,articleId);
  assert.equal(wait.nextCheckAt,"2026-10-12T21:00:00.000Z");
  const late=await readStageExceptionRegister(db,"2026-10-12T23:00:00.000Z");
  assert.equal(late.records[0].overdue,true);
  assert.equal(late.hjAlerting,1);
  assert.equal(late.hjWaits[0].action,"recheck_overdue");
  assert.equal(late.summary.alerting,1);
  assert.equal(late.records[0].action,"recheck_overdue");
  db.core.db.exec("UPDATE articles SET fetched_at='2026-10-12T21:47:00.000Z'");
  assert.equal((await readStageExceptionRegister(db,"2026-10-12T23:00:00.000Z")).summary.alerting,0);
  assert.equal(r.resolved,false);
  assert.equal(r.reviewToken,null);
});

test("Watchdog keeps historical counts, rechecks the terminal fence and alerts independently for discovery", async t => {
  const db = await verified(t);
  const time = new Date();
  const review = await readStageFailureReview(db,time.toISOString());
  const backlog = () => readWatchdogStageBacklog(db.ingest,fr,time,review.reviewed);
  const [recovered] = await backlog();
  assert.equal(recovered.terminalCount,1);
  assert.equal(recovered.alertCount,0);
  await fail(db.ingest,"discovery","ingest_stage.discovery_failed");
  db.ingest.db.exec("UPDATE ingest_stage_jobs SET claimed_fencing_token='8' WHERE stage='search'");
  assert.deepEqual((await backlog()).map(s=>[s.stage,s.alertCount]),[["discovery",1],["search",1]]);
});

test("native Watchdog uses Search evidence and reverts to a warning when the binding is absent", async t => {
  const { core, ingest, search } = await verified(t);
  const ops = new SqliteD1("ops");
  t.after(() => ops.close());
  const settings = JSON.parse(readFileSync("workers/async-pipeline/wrangler.jsonc","utf8")).vars;
  const message = buildM8TaskMessage("watchdog", Date.now());
  const execute = async (binding?: SqliteD1) => {
    const result = await runWithRuntimeD1Bindings({worldcons_search:search}, () => executeM8TaskNative({
      ...settings, WORLDCONS_CORE:core, WORLDCONS_INGEST:ingest, WORLDCONS_SEARCH:binding, WORLDCONS_OPS:ops,
      WORLDCONS_APP_SERVICE:{} as never,
    },message, {
      async do<T>(_name:string,_opts:unknown,callback:()=>Promise<T>) { return callback(); },
      async sleep() { throw Error("unexpected sleep"); },
    }));
    const { evaluation } = result as { evaluation: WatchdogEvaluation };
    const entry = evaluation.sources.find(s=>s.sourceKey===fr)?.stagedBacklog?.find(s=>s.stage==="search");
    return [entry?.terminalCount, entry?.alertCount,
      evaluation.violations.some(v=>v.key==="staged-review-unavailable"),
      evaluation.violations.some(v=>v.key==="staged-failure:search:"+fr)];
  };
  assert.deepEqual(await execute(search),[1,0,false,false]);
  assert.deepEqual(await execute(),[1,1,true,true]);
});
