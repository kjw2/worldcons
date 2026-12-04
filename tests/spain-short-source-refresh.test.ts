import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { SqliteD1, articleId as fixtureArticleId } from "./helpers/e2e-core-fixture";
import { sha256Canonical } from "../lib/cloudflare/e2e/contracts";
import type { D1RuntimeDatabase, D1RuntimePreparedStatement } from "../lib/cloudflare/d1/runtime-binding";
import { completeStageAndRegisterNext, dispatchIngestStagePass } from "../lib/cloudflare/ingest-stages/dispatcher";
import { claimIngestStageJobs, getIngestStageJobById, registerIngestStageJob } from "../lib/cloudflare/ingest-stages/repository";
import { nativeStageCandidateId, nativeStageCrawlArtifactKey, parseNativeStageCandidate } from "../workers/async-pipeline/src/native-crawler";
import type { IngestStageRawBucket } from "../workers/async-pipeline/src/ingest-stage-handlers";
import {
  dispatchSpainShortSourceRefreshContinuation,
  parseSpainShortSourceRefreshCommand,
  seedSpainShortSourceRefresh,
  SpainShortSourceRefreshRejected,
  type SpainShortSourceRefreshCommand,
} from "../workers/async-pipeline/src/spain-short-source-refresh";

const NOW = "2026-12-03T10:00:00.000Z";
const SOURCE = "es-tribunal-constitucional";
const ARTICLE_ID = "c8982dbe-f7e8-4dae-934b-047d7378c8ba";
const OTHER_ID = "30a9a968-4103-4f86-8a3d-4f71d366e9e8";
const URL = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32148";
const OLD_HASH = "158a598f3e29a12aa3b97d58e95b775d44c3518256007786dd71f1142d172d12";
const COMMAND: SpainShortSourceRefreshCommand = {
  mode: "refresh-short-source", sourceKey: SOURCE, articleId: ARTICLE_ID, hjId: "32148",
  expectedContentHash: OLD_HASH, operatorId: "cloudflare-iam:worldcons-ops", requestId: "es-hj32148-refresh-20261203-1",
};
const META = { hjId: "32148", review: { required: true, reason: "strict_source_text_gate_failed" } };
const INGEST_SCHEMA = fs.readFileSync(path.join(process.cwd(), "d1/worldcons_ingest/0003_ingest_stage_jobs.sql"), "utf8");
const RETRY_SCHEMA = fs.readFileSync(path.join(process.cwd(), "d1/worldcons_ingest/0007_ingest_retry_and_outbox_terminal.sql"), "utf8");

function binding(database: DatabaseSync, options: { failWrites?: () => boolean } = {}): D1RuntimeDatabase {
  return {
    prepare(sql: string): D1RuntimePreparedStatement {
      let values: unknown[] = [];
      const prepared: D1RuntimePreparedStatement = {
        bind(...next: unknown[]) { values = next; return prepared; },
        async all<T>() {
          return { success: true, results: database.prepare(sql).all(...values as SQLInputValue[]) as T[] };
        },
        async run() {
          if (options.failWrites?.()) throw new Error("test.ingest_unavailable");
          const result = database.prepare(sql).run(...values as SQLInputValue[]);
          return { success: true, results: [], meta: { changes: Number(result.changes) } };
        },
      };
      return prepared;
    },
    async batch(statements: D1RuntimePreparedStatement[]) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const results = [];
        for (const statement of statements) {
          if (!statement.run) throw new Error("test.not_runnable");
          results.push(await statement.run());
        }
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

class ConditionalRawBucket implements IngestStageRawBucket {
  readonly objects = new Map<string, Uint8Array>();
  puts = 0;
  failWrites = false;
  async get(key: string) {
    const bytes = this.objects.get(key);
    return bytes ? { async arrayBuffer() { return new Uint8Array(bytes).buffer; } } : null;
  }
  async put(key: string, value: Uint8Array, options?: Parameters<IngestStageRawBucket["put"]>[2]) {
    this.puts += 1;
    assert.equal(options?.onlyIf?.etagDoesNotMatch, "*");
    if (this.failWrites) throw new Error("test.r2_unavailable");
    if (this.objects.has(key)) return null;
    this.objects.set(key, new Uint8Array(value));
    return { key };
  }
  payload() {
    assert.equal(this.objects.size, 1);
    return JSON.parse(new TextDecoder().decode([...this.objects.values()][0]));
  }
  replacePayload(value: unknown) {
    this.objects.set([...this.objects.keys()][0], new TextEncoder().encode(JSON.stringify(value)));
  }
}

function addVersion(core: DatabaseSync) {
  core.prepare(
    "INSERT INTO article_content_versions_p3 (id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,created_at) "
      + "SELECT ?,id,?,?,?,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,created_at FROM articles WHERE id=?",
  ).run("protected-version", "1", "b".repeat(64), "import", ARTICLE_ID);
}

function addPublication(core: DatabaseSync) {
  core.prepare(
    "INSERT INTO article_publications_p3 (id,article_id,state,version_id,revision,decided_by_type,reason,published_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run("protected-publication", ARTICLE_ID, "published", "protected-version", "1", "human",
    "Existing editorial publication fixture", NOW, NOW, NOW);
}

function addGeneration(core: DatabaseSync) {
  core.prepare(`INSERT INTO e2e_generations_v1 (
    generation_id,article_id,generation_seq,source_key,source_content_hash,
    approval_key,approval_snapshot_hash,approval_hash_schema,projection_input_hash,projection_input_schema,
    expected_version_id,expected_version_revision,expected_publication_id,expected_publication_revision,expected_publication_state,
    approval_mode,policy_version,approval_evidence_ref,source_evidence_ref,created_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    "protected-generation", ARTICLE_ID, 1, SOURCE, OLD_HASH,
    "fixture-approval-key", "a".repeat(64), "fr-es-approval-v1", "b".repeat(64), "fixture-projection-v1",
    "protected-version", 1, "protected-publication", 1, "published",
    "automatic", "fr-es-approval-v1", "fixture:approval", "fixture:official-source", NOW,
  );
  core.prepare("INSERT INTO e2e_generation_heads_v1 (article_id,generation_id,generation_seq,updated_at) VALUES (?,?,?,?)")
    .run(ARTICLE_ID, "protected-generation", 1, NOW);
}

function addOwner(core: DatabaseSync, canonicalUrl: string) {
  core.prepare(`INSERT INTO articles (
    id,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,
    original_language,original_title,discovered_at,status,slug,source_metadata,created_at,updated_at
  ) SELECT ?,source_key,jurisdiction,institution_name,content_type,?,?,
    original_language,original_title,discovered_at,status,?,source_metadata,created_at,updated_at
    FROM articles WHERE id=?`).run(OTHER_ID, canonicalUrl, canonicalUrl, "es-hj32148-other-owner", ARTICLE_ID);
}

function fixture(t: TestContext) {
  // The shared fixture loads the actual Core migrations, indexes and foreign
  // keys. A misspelled production table must fail here before any seed succeeds.
  const coreDb = new SqliteD1();
  const core = coreDb.db;
  const ingest = new DatabaseSync(":memory:");
  t.after(() => { coreDb.close(); ingest.close(); });
  ingest.exec(INGEST_SCHEMA);
  ingest.exec(RETRY_SCHEMA);
  core.prepare(`UPDATE articles SET
    id=?,source_key=?,jurisdiction='Spain',institution_name='Tribunal Constitucional de España',
    content_type='order',original_url=?,canonical_url=?,original_language='es',original_title='AUTO 55/2026',
    original_published_at='2026-09-22T00:00:00.000Z',discovered_at=?,fetched_at=?,created_at=?,updated_at=?,
    status='metadata_only',slug='es-hj32148-refresh-fixture',cleaned_text=NULL,content_hash=?,source_metadata=?,
    korean_title=NULL,summary_json=NULL,summarized_at=NULL,translation_status='not_required',review_state='needs_triage',
    lifecycle_collection_state='metadata_only',lifecycle_processing_state='not_ready',lifecycle_review_state='needs_review',
    lifecycle_attention_state='active',lifecycle_attention_code='collection.metadata_only',
    lifecycle_attention_retryable=1,lifecycle_attention_severity='low',lifecycle_attention_source='collection'
    WHERE id=?`).run(ARTICLE_ID, SOURCE, URL, URL, NOW, NOW, NOW, NOW, OLD_HASH, JSON.stringify(META), fixtureArticleId);
  const raw = new ConditionalRawBucket();
  let failIngestWrites = false;
  coreDb.beforeStatement = sql => {
    if (!/^\s*SELECT\b/i.test(sql)) throw new Error("test.core_write_forbidden");
  };
  coreDb.beforeBatch = () => { throw new Error("test.core_write_forbidden"); };
  const ingestDb = binding(ingest, { failWrites: () => failIngestWrites });
  const seed = (command = COMMAND, now = NOW) => seedSpainShortSourceRefresh({ coreDb, ingestDb, rawBucket: raw, command, now });
  const count = () => Number((ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_jobs").get() as { n: number }).n);
  return { core, ingest, raw, coreDb, ingestDb, seed, count, failIngest(value: boolean) { failIngestWrites = value; } };
}

test("targeted existing refresh admits the exact reclassified missing-body machine reasons", async t=>{
  const f=fixture(t);
  for (const reason of ["official_source_body_unavailable","official_source_body_and_date_mismatch"]) {
    await t.test(reason,async sub=>{
      const s=fixture(sub);
      s.core.prepare("UPDATE articles SET source_metadata=? WHERE id=?").run(JSON.stringify({...META,sourceTextStatus:"awaiting_hj_full_text",review:{required:true,reason}}),ARTICLE_ID);
      const result=await s.seed();
      assert.equal(result.created,true);
      assert.equal(s.raw.payload().metadata.review.reason,reason);
    });
  }
  assert.equal(f.count(),0);
});

test("refresh fixture uses real Core tables and enforces required publication fields and generation ownership", t => {
  const f = fixture(t);
  assert.ok(f.core.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='article_content_versions_p3'").get());
  assert.equal(f.core.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='content_versions'").get(), undefined);
  assert.equal(f.core.prepare("PRAGMA foreign_keys").get()?.foreign_keys, 1);
  assert.throws(() => f.core.prepare("INSERT INTO article_publications_p3 (article_id) VALUES (?)").run(ARTICLE_ID), /NOT NULL constraint failed/);
  assert.throws(() => f.core.prepare(
    "INSERT INTO e2e_generation_heads_v1 (article_id,generation_id,generation_seq,updated_at) VALUES (?,?,?,?)",
  ).run(ARTICLE_ID, "missing-generation", 1, NOW), /FOREIGN KEY constraint failed/);
  assert.throws(() => addOwner(f.core, URL), /UNIQUE constraint failed: articles.canonical_url/);
});

test("strict IAM payload validates one ES identity and rejects controls or overrides", () => {
  assert.deepEqual(parseSpainShortSourceRefreshCommand(COMMAND), { ok: true, value: COMMAND });
  const upper = parseSpainShortSourceRefreshCommand({ ...COMMAND, articleId: ARTICLE_ID.toUpperCase(), expectedContentHash: OLD_HASH.toUpperCase() });
  assert.deepEqual(upper, { ok: true, value: COMMAND });
  for (const input of [
    null, [], {}, { ...COMMAND, mode: "bootstrap-once" }, { ...COMMAND, sourceKey: "de-bverfg" },
    { ...COMMAND, articleId: "*" }, { ...COMMAND, hjId: "032148" }, { ...COMMAND, hjId: 32148 },
    { ...COMMAND, hjId: "32148?other=1" }, { ...COMMAND, expectedContentHash: "abc" },
    { ...COMMAND, operatorId: "" }, { ...COMMAND, operatorId: "operator\nadmin" },
    { ...COMMAND, requestId: "../../another" }, { ...COMMAND, requestId: "x".repeat(101) },
    { ...COMMAND, url: "https://example.org" }, { ...COMMAND, publish: true },
    { ...COMMAND, approval: { approved: true } }, { ...COMMAND, limit: 2 },
  ]) assert.equal(parseSpainShortSourceRefreshCommand(input).ok, false);
});

test("one safe request creates an ordinary crawl without changing Core or old successful jobs", async t => {
  const f = fixture(t);
  const candidateId = await nativeStageCandidateId(SOURCE, URL);
  const old = await registerIngestStageJob(f.ingestDb, {
    stage: "crawl", sourceKey: SOURCE, articleId: candidateId, sourceVersion: "old-discovery", contentHash: "old-hash", now: NOW,
  });
  f.ingest.prepare("UPDATE ingest_stage_jobs SET status='succeeded',attempt_count=1 WHERE id=?").run(old.job.id);
  const beforeCore = f.core.prepare("SELECT * FROM articles").all();
  const result = await f.seed();
  assert.equal(result.created, true);
  assert.equal(result.candidateId, candidateId);
  assert.equal(result.articleId, ARTICLE_ID);
  assert.equal(f.count(), 2);
  assert.deepEqual(f.core.prepare("SELECT * FROM articles").all(), beforeCore);
  const job = f.ingest.prepare("SELECT stage,article_id,source_key,status,attempt_count,payload_ref FROM ingest_stage_jobs WHERE id=?").get(result.jobId);
  assert.deepEqual({ ...job }, { stage: "crawl", article_id: candidateId, source_key: SOURCE, status: "pending", attempt_count: 0, payload_ref: [...f.raw.objects.keys()][0] });
  assert.deepEqual({ ...f.ingest.prepare("SELECT status,attempt_count FROM ingest_stage_jobs WHERE id=?").get(old.job.id) }, { status: "succeeded", attempt_count: 1 });
  const payload = f.raw.payload();
  assert.ok(parseNativeStageCandidate(payload));
  assert.equal(payload.url, URL);
  assert.deepEqual(Object.keys(payload.metadata).sort(), ["hjId", "review", "sourceRefresh"]);
  assert.deepEqual(payload.metadata.sourceRefresh.command, COMMAND);
  assert.deepEqual(payload.metadata.review, META.review);
});

test("completed replay keeps the original job after Core hash, summary, generation and publication change", async t => {
  const f = fixture(t);
  const first = await f.seed();
  const sent: unknown[] = [];
  const queue = { async send(body: unknown) { sent.push(body); } };
  const dispatch = () => dispatchIngestStagePass({
    ingestDb: f.ingestDb, queue, stage: "crawl", workerId: "test-iam-refresh", limit: 1, leaseSeconds: 300, now: NOW, jobId: first.jobId,
  });
  assert.equal((await dispatch()).enqueued, 1);
  f.ingest.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=? WHERE id=?").run(NOW, first.jobId);
  f.core.prepare("UPDATE articles SET content_hash=?,status='summarized',summary_json='{}',review_state='approved',lifecycle_review_state='approved',lifecycle_collection_state='source_text_ready',lifecycle_processing_state='complete' WHERE id=?").run("a".repeat(64), ARTICLE_ID);
  addPublication(f.core);
  addGeneration(f.core);
  addVersion(f.core);
  assert.deepEqual(await f.seed(COMMAND, "2026-12-04T10:00:00.000Z"), { ...first, created: false });
  assert.equal((await dispatch()).enqueued, 0);
  assert.equal(sent.length, 1);
  assert.equal(f.count(), 1);
  assert.equal(f.raw.puts, 1);
  assert.equal(f.raw.payload().metadata.sourceRefresh.requestedAt, NOW);
});

test("a requestId cannot be rebound to another article, HJ ID, hash or operator", async t => {
  const f = fixture(t);
  await f.seed();
  for (const change of [
    { articleId: OTHER_ID }, { hjId: "32149" }, { expectedContentHash: "a".repeat(64) }, { operatorId: "another-operator" },
  ]) await assert.rejects(f.seed({ ...COMMAND, ...change }), SpainShortSourceRefreshRejected);
  assert.equal(f.count(), 1);
  assert.equal(f.raw.puts, 1);
  // The durable request slot still rejects a changed payload without R2.
  f.raw.objects.clear();
  await assert.rejects(f.seed({ ...COMMAND, operatorId: "another-operator" }), /job_binding_conflict/);
  await assert.rejects(f.seed(), /registered_artifact_missing/);
  assert.equal(f.count(), 1);
});

test("new seeds reject stale identity and protected manual, summary or publication state", async t => {
  const cases: Array<[string, (f: ReturnType<typeof fixture>) => void]> = [
    ["missing", f => { f.core.exec("DELETE FROM articles"); }],
    ["source", f => { f.core.exec("UPDATE articles SET source_key='de-bverfg'"); }],
    ["official URL", f => { f.core.exec("UPDATE articles SET canonical_url='https://example.org/32148'"); }],
    ["HJ identity", f => { f.core.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify({ ...META, hjId: "32149" })); }],
    ["stale hash", f => { f.core.prepare("UPDATE articles SET content_hash=?").run("a".repeat(64)); }],
    ["cleaned state", f => { f.core.exec("UPDATE articles SET status='cleaned'"); }],
    ["source ready", f => { f.core.exec("UPDATE articles SET lifecycle_collection_state='source_text_ready'"); }],
    ["processing running", f => { f.core.exec("UPDATE articles SET lifecycle_processing_state='running'"); }],
    ["closed private", f => { f.core.exec("UPDATE articles SET review_state='closed_private'"); }],
    ["approved", f => { f.core.exec("UPDATE articles SET lifecycle_review_state='approved'"); }],
    ["other attention", f => { f.core.exec("UPDATE articles SET lifecycle_attention_code='review.manual'"); }],
    ["other reason", f => { f.core.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify({ ...META, review: { required: true, reason: "manual_hold" } })); }],
    ["manual addition", f => { f.core.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify({ ...META, review: { ...META.review, reviewer: "human" } })); }],
    ["missing review", f => { f.core.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify({ hjId: "32148" })); }],
    ["summary", f => { f.core.exec("UPDATE articles SET summary_json='{}'"); }],
    ["content version", f => { addVersion(f.core); }],
    ["publication", f => { addPublication(f.core); }],
    ["generation", f => { addGeneration(f.core); }],
    ["legacy canonical owner", f => { addOwner(f.core, URL.replace("/HJ/es/", "/es/")); }],
    ["duplicate HJ owner", f => { addOwner(f.core, URL + "?duplicate=1"); }],
  ];
  for (const [name, change] of cases) await t.test(name, async child => {
    const f = fixture(child);
    change(f);
    await assert.rejects(f.seed(), SpainShortSourceRefreshRejected);
    assert.equal(f.count(), 0);
    assert.equal(f.raw.objects.size, 0);
    assert.equal(f.raw.puts, 0);
  });
});

test("concurrent equal requests share one job and conditional R2 artifact", async t => {
  const f = fixture(t);
  const results = await Promise.all([f.seed(), f.seed()]);
  assert.equal(results[0].jobId, results[1].jobId);
  assert.equal(results.filter(result => result.created).length, 1);
  assert.equal(f.count(), 1);
  assert.equal(f.raw.objects.size, 1);
});

test("concurrent requestId conflict has exactly one winner and cannot overwrite its payload", async t => {
  const f = fixture(t);
  const results = await Promise.allSettled([f.seed(), f.seed({ ...COMMAND, operatorId: "other-operator" })]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const rejected = results.find(result => result.status === "rejected") as PromiseRejectedResult;
  assert.ok(rejected.reason instanceof SpainShortSourceRefreshRejected);
  assert.equal(f.count(), 1);
  assert.equal(f.raw.objects.size, 1);
  const storedOperator = f.raw.payload().metadata.sourceRefresh.command.operatorId;
  const replay = await f.seed({ ...COMMAND, operatorId: storedOperator });
  assert.equal(replay.created, false);
});

test("an R2-only partial seed resumes, while an orphan with changed Core stays blocked", async t => {
  for (const stale of [false, true]) await t.test(stale ? "stale orphan" : "retry orphan", async child => {
    const f = fixture(child);
    f.failIngest(true);
    await assert.rejects(f.seed(), /test.ingest_unavailable/);
    assert.equal(f.raw.objects.size, 1);
    assert.equal(f.count(), 0);
    f.failIngest(false);
    if (stale) {
      f.core.prepare("UPDATE articles SET content_hash=?").run("a".repeat(64));
      await assert.rejects(f.seed(), /stale_content_hash/);
      assert.equal(f.count(), 0);
    } else {
      assert.equal((await f.seed()).created, true);
      assert.equal(f.count(), 1);
    }
    assert.equal(f.raw.puts, 1);
  });
});

test("failed R2 storage creates no job and stays a retryable storage failure", async t => {
  const f = fixture(t);
  f.raw.failWrites = true;
  await assert.rejects(f.seed(), error => error instanceof Error
    && !(error instanceof SpainShortSourceRefreshRejected) && error.message === "test.r2_unavailable");
  assert.equal(f.count(), 0);
  assert.equal(f.raw.objects.size, 0);
  f.raw.failWrites = false;
  assert.equal((await f.seed()).created, true);
});

test("registered jobs with mismatched payload refs or modified approval artifacts fail closed", async t => {
  for (const kind of ["payload-ref", "approval", "binding-hash", "url", "invalid-json"]) await t.test(kind, async child => {
    const f = fixture(child);
    const seeded = await f.seed();
    const payload = f.raw.payload();
    if (kind === "payload-ref") f.ingest.prepare("UPDATE ingest_stage_jobs SET payload_ref=? WHERE id=?").run("different.json", seeded.jobId);
    if (kind === "approval") { payload.metadata.approval = { approved: true }; f.raw.replacePayload(payload); }
    if (kind === "binding-hash") { payload.metadata.sourceRefresh.requestHash = "f".repeat(64); f.raw.replacePayload(payload); }
    if (kind === "url") { payload.url = URL + "?override=1"; f.raw.replacePayload(payload); }
    if (kind === "invalid-json") f.raw.objects.set([...f.raw.objects.keys()][0], new TextEncoder().encode("{"));
    await assert.rejects(f.seed(), SpainShortSourceRefreshRejected);
    assert.equal(f.count(), 1);
    assert.equal(f.raw.puts, 1);
  });
});

function continuation(f: ReturnType<typeof fixture>) {
  const sent: Array<{ stage: string; jobId: string }> = [];
  const run = (options: { command?: SpainShortSourceRefreshCommand; now?: string; enabled?: boolean } = {}) =>
    dispatchSpainShortSourceRefreshContinuation({
      ingestDb: f.ingestDb, rawBucket: f.raw, command: options.command ?? COMMAND,
      queueFor: stage => ({ async send(body) { assert.equal(body.stage, stage); sent.push({ stage, jobId: body.jobId }); } }),
      stageEnabled: () => options.enabled ?? true, workerId: "test-refresh-continuation", now: options.now ?? NOW,
    });
  return { sent, run };
}

async function finishStage(f: ReturnType<typeof fixture>, jobId: string, extra: {
  nextArticleId?: string; nextSourceVersion?: string; nextContentHash?: string; nextPayloadRef?: string; registerNext?: boolean;
} = {}) {
  let job = await getIngestStageJobById(f.ingestDb, jobId);
  assert.ok(job);
  if (job.status === "pending") {
    const claimed = await claimIngestStageJobs(f.ingestDb, { stage: job.stage, workerId: "test-consumer", jobId, limit: 1, leaseSeconds: 300, now: NOW });
    assert.equal(claimed.length, 1);
    job = claimed[0];
  }
  assert.ok(job.claimed_fencing_token);
  const completed = await completeStageAndRegisterNext({
    ingestDb: f.ingestDb, jobId, fencingToken: job.claimed_fencing_token, now: NOW, ...extra,
  });
  assert.equal(completed.completed, true);
  return completed;
}

test("bounded continuation dispatches only the first unfinished job across all six ordinary stages", async t => {
  const f = fixture(t);
  const root = await f.seed();
  const frozenRoot = await getIngestStageJobById(f.ingestDb, root.jobId);
  assert.ok(frozenRoot);
  const c = continuation(f);
  let currentId = root.jobId;
  const stages = ["crawl", "normalize", "translate", "public-judgment", "publish", "search"];
  for (let i = 0; i < stages.length; i += 1) {
    const dispatched = await c.run();
    assert.equal(dispatched.targetJobId, currentId);
    assert.equal(dispatched.targetStage, stages[i]);
    assert.equal(dispatched.followedEdges, i);
    assert.equal(dispatched.enqueued, 1);
    const again = await c.run();
    assert.equal(again.enqueued, 0);
    assert.equal(again.outcome, "waiting");
    const completed = await finishStage(f, currentId, stages[i] === "crawl"
      ? { nextSourceVersion: frozenRoot.source_version, nextContentHash: "b".repeat(64) }
      : stages[i] === "normalize" ? { nextArticleId: ARTICLE_ID, nextSourceVersion: "c".repeat(64), nextContentHash: "c".repeat(64) } : {});
    if (completed.nextJobId && (stages[i] === "crawl" || stages[i] === "normalize")) {
      const child = await getIngestStageJobById(f.ingestDb, completed.nextJobId);
      assert.ok(child);
      assert.equal(child.source_version, stages[i] === "crawl" ? frozenRoot.source_version : "c".repeat(64));
    }
    if (completed.nextJobId) currentId = completed.nextJobId;
  }
  const terminal = await c.run();
  assert.equal(terminal.outcome, "terminal");
  assert.equal(terminal.targetStage, "search");
  assert.equal(terminal.enqueued, 0);
  assert.deepEqual(c.sent.map(message => message.stage), stages);
  assert.equal(f.count(), 6);
  assert.equal((await f.seed()).jobId, root.jobId);
  assert.equal(f.raw.puts, 1);
});

test("continuation honors durable registerNext=false without fabricating a child", async t => {
  const f = fixture(t);
  const root = await f.seed();
  await finishStage(f, root.jobId, { registerNext: false });
  const c = continuation(f);
  const result = await c.run();
  assert.equal(result.outcome, "stopped_without_child");
  assert.equal(result.enqueued, 0);
  assert.equal(f.count(), 1);
  assert.equal(c.sent.length, 0);
});

test("continuation preserves due time, attempt budget, flags and terminal failures", async t => {
  for (const scenario of ["not-due", "budget", "disabled", "failed", "dead_letter", "cancelled"]) await t.test(scenario, async child => {
    const f = fixture(child);
    const root = await f.seed();
    if (scenario === "not-due") f.ingest.prepare("UPDATE ingest_stage_jobs SET next_attempt_at=? WHERE id=?").run("2026-12-03T10:01:00.000Z", root.jobId);
    if (scenario === "budget") f.ingest.prepare("UPDATE ingest_stage_jobs SET attempt_count=max_attempts WHERE id=?").run(root.jobId);
    if (["failed", "dead_letter", "cancelled"].includes(scenario)) f.ingest.prepare("UPDATE ingest_stage_jobs SET status=? WHERE id=?").run(scenario, root.jobId);
    const before = f.ingest.prepare("SELECT * FROM ingest_stage_jobs").all();
    const c = continuation(f);
    const result = await c.run({ enabled: scenario !== "disabled" });
    assert.equal(result.enqueued, 0);
    assert.equal(c.sent.length, 0);
    assert.deepEqual(f.ingest.prepare("SELECT * FROM ingest_stage_jobs").all(), before);
    if (scenario === "not-due") {
      assert.equal((await c.run({ now: "2026-12-03T10:01:00.000Z" })).enqueued, 1);
      assert.equal(c.sent.length, 1);
    }
  });
});

test("continuation rejects request rebinding before any descendant dispatch", async t => {
  const f = fixture(t);
  const root = await f.seed();
  await finishStage(f, root.jobId);
  const c = continuation(f);
  await assert.rejects(c.run({ command: { ...COMMAND, operatorId: "different-operator" } }), SpainShortSourceRefreshRejected);
  assert.equal(c.sent.length, 0);
});

test("continuation rejects mismatched completion evidence and foreign descendants", async t => {
  for (const scenario of ["stage", "fence", "attempt", "duplicate", "missing-proof", "next-stage", "next-article", "missing-child", "source", "key", "extra-field"]) await t.test(scenario, async child => {
    const f = fixture(child);
    const root = await f.seed();
    const completed = await finishStage(f, root.jobId, { nextContentHash: "body-hash" });
    assert.ok(completed.nextJobId);
    if (scenario === "stage") f.ingest.exec("UPDATE ingest_stage_job_events SET stage='publish' WHERE event_type='job_stage_advanced'");
    if (scenario === "fence") f.ingest.exec("UPDATE ingest_stage_job_events SET fencing_token='other' WHERE event_type='job_stage_advanced'");
    if (scenario === "attempt") f.ingest.exec("UPDATE ingest_stage_job_events SET attempt_id='other' WHERE event_type='job_stage_advanced'");
    if (scenario === "duplicate") f.ingest.exec("INSERT INTO ingest_stage_job_events SELECT 'duplicate',job_id,attempt_id,event_type,stage,fencing_token,safe_details,occurred_at FROM ingest_stage_job_events WHERE event_type='job_stage_advanced'");
    if (scenario === "missing-proof") f.ingest.exec("DELETE FROM ingest_stage_job_events WHERE event_type='job_succeeded'");
    if (scenario === "next-stage") f.ingest.exec("UPDATE ingest_stage_job_events SET safe_details=json_set(safe_details,'$.nextStage','publish') WHERE event_type='job_stage_advanced'");
    if (scenario === "extra-field") f.ingest.exec("UPDATE ingest_stage_job_events SET safe_details=json_set(safe_details,'$.approval',1) WHERE event_type='job_stage_advanced'");
    if (scenario === "next-article") f.ingest.prepare("UPDATE ingest_stage_jobs SET article_id=? WHERE id=?").run(OTHER_ID, completed.nextJobId);
    if (scenario === "missing-child") f.ingest.prepare("DELETE FROM ingest_stage_jobs WHERE id=?").run(completed.nextJobId);
    if (scenario === "source") f.ingest.prepare("UPDATE ingest_stage_jobs SET source_key='de-bverfg' WHERE id=?").run(completed.nextJobId);
    if (scenario === "key") f.ingest.prepare("UPDATE ingest_stage_jobs SET content_hash='different' WHERE id=?").run(completed.nextJobId);
    const c = continuation(f);
    await assert.rejects(c.run(), SpainShortSourceRefreshRejected);
    assert.equal(c.sent.length, 0);
  });
});

test("normalize may adopt only the request's exact Core owner", async t => {
  const f = fixture(t);
  const root = await f.seed();
  const normalize = await finishStage(f, root.jobId, { nextContentHash: "body-hash" });
  assert.ok(normalize.nextJobId);
  await finishStage(f, normalize.nextJobId, { nextArticleId: OTHER_ID });
  const c = continuation(f);
  await assert.rejects(c.run(), /lineage_advance_invalid/);
  assert.equal(c.sent.length, 0);
});

test("same-body refresh requests keep distinct normalize payloads and cannot cross request lineages", async t => {
  const f = fixture(t);
  const secondCommand = { ...COMMAND, requestId: `${COMMAND.requestId}-second` };
  const seeded = [await f.seed(), await f.seed(secondCommand)];
  const roots = await Promise.all(seeded.map(result => getIngestStageJobById(f.ingestDb, result.jobId)));
  assert.ok(roots[0]);
  assert.ok(roots[1]);
  assert.notEqual(roots[0].source_version, roots[1].source_version);
  const body = "The same complete official source text in both request fixtures.";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const bodyHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const children: Array<NonNullable<(typeof roots)[number]>> = [];
  for (let i = 0; i < roots.length; i += 1) {
    const root = roots[i];
    assert.ok(root?.payload_ref);
    const candidateObject = await f.raw.get(root.payload_ref);
    assert.ok(candidateObject);
    const candidate = parseNativeStageCandidate(JSON.parse(new TextDecoder().decode(await candidateObject.arrayBuffer())));
    assert.ok(candidate);
    const artifact = { candidate, text: body, canonicalUrl: URL, fetchedAt: NOW };
    const artifactKey = nativeStageCrawlArtifactKey(SOURCE, await sha256Canonical(artifact));
    // Ordinary crawl owns this artifact; the fixture installs exactly its
    // result shape and lets the real atomic stage completion register normalize.
    f.raw.objects.set(artifactKey, new TextEncoder().encode(JSON.stringify(artifact)));
    const completed = await finishStage(f, root.id, {
      nextSourceVersion: root.source_version, nextContentHash: bodyHash, nextPayloadRef: artifactKey,
    });
    assert.ok(completed.nextJobId);
    const child = await getIngestStageJobById(f.ingestDb, completed.nextJobId);
    assert.ok(child);
    assert.equal(child.source_version, root.source_version);
    assert.equal(child.content_hash, bodyHash);
    assert.equal(child.payload_ref, artifactKey);
    const marker = candidate.metadata.sourceRefresh as { command: { requestId: string } };
    assert.equal(marker.command.requestId, i === 0 ? COMMAND.requestId : secondCommand.requestId);
    children.push(child);
  }
  assert.notEqual(children[0].id, children[1].id);
  assert.notEqual(children[0].payload_ref, children[1].payload_ref);
  assert.equal(children[0].article_id, children[1].article_id);
  const c = continuation(f);
  assert.equal((await c.run()).targetJobId, children[0].id);
  // Both child rows and idempotency keys are valid, and both belong to the
  // same article/body. Only the frozen request version distinguishes them.
  f.ingest.prepare(`UPDATE ingest_stage_job_events SET safe_details=?
    WHERE job_id=? AND event_type='job_stage_advanced'`).run(
    JSON.stringify({ nextStage: "normalize", nextKey: children[1].idempotency_key }), seeded[0].jobId,
  );
  await assert.rejects(c.run(), /lineage_job_mismatch/);
  assert.equal(c.sent.length, 1);
  assert.equal((await c.run({ command: secondCommand })).targetJobId, children[1].id);
  assert.deepEqual(c.sent.map(message => message.jobId), [children[0].id, children[1].id]);
  assert.equal(f.count(), 4);
});
