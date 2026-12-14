import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { embeddingText, type EmbeddingArtifact } from "@/lib/ai/embeddings";
import { EmbeddingProviderFailure } from "@/lib/ai/embedding-provider-diagnostic";
import { transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { runWithRuntimeD1Bindings, type D1RuntimeDatabase, type D1RuntimePreparedStatement, type D1RuntimeResult } from "@/lib/cloudflare/d1/runtime-binding";
import { recordAutomaticApproval } from "@/lib/cloudflare/e2e/automatic-approval";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import type { VectorizeIndexBinding } from "@/lib/cloudflare/search-vector/types";
import { runD1SummarizeArticle } from "@/lib/cloudflare/summary/d1-summary-drain";
import type { SummaryJson } from "@/lib/db/types";
import { readEmbeddingAdmission, type IncrementalEmbeddingRequest } from "@/lib/ingest/published-embedding-incremental";
import { repairIncrementalEmbeddings, repairPublishedEmbeddings, type PublishedEmbeddingBucket } from "@/lib/ingest/published-embedding-repair";
import { runPublishedEmbeddingScheduled } from "../workers/async-pipeline/src/published-embedding-scheduled";
import { SqliteD1, articleId, input, publish } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";

const source = "fr-conseil-constitutionnel", url = "https://www.conseil-constitutionnel.fr/decision/2026/2026912QPC.htm";
const title = "Décision n° 2026-912 QPC", body = "official constitutional decision text ".repeat(100);
const summary = validSummary as unknown as SummaryJson;
const hash = (s: SummaryJson) => createHash("sha256").update(embeddingText(s)).digest("hex");
const at = (minute: number) => Date.parse("2026-12-14T12:00:00Z") + minute * 60_000;
const iso = (minute: number) => new Date(at(minute)).toISOString();
const config = JSON.parse(readFileSync("workers/async-pipeline/wrangler.jsonc", "utf8"));

function seed(t: TestContext) {
  const core = new SqliteD1();
  t.after(() => core.close());
  for (const file of ["0008_e2e_core_writer_guards", "0009_e2e_source_ownership", "0028_published_embedding_repair"]) {
    core.db.exec(readFileSync(`d1/worldcons_core/${file}.sql`, "utf8"));
  }
  core.db.prepare(`UPDATE articles SET original_url=?,canonical_url=?,original_title=?,korean_title=?,
    original_published_at=?,cleaned_text=?,summary_json=?,content_hash=?`).run(
    url, url, title, summary.koreanTitle, iso(-100), body, JSON.stringify(summary), "a".repeat(64));
  return core;
}

async function approveAndPublish(db: D1RuntimeDatabase, fixture: SqliteD1, key = "publish") {
  await e2eRows(db, `INSERT INTO e2e_source_policies_v1 VALUES (?,1,?)
    ON CONFLICT(source_key) DO UPDATE SET required=1`, source, iso(0));
  const approval = await recordAutomaticApproval(db, { articleId, sourceKey: source, candidateId: "native:incremental",
    pipelineRunId: "ingest-stage:incremental", candidateUrl: url, canonicalUrl: url, candidateTitle: title,
    cleanedSourceText: body, sourceArtifactRef: "stages/ingest-crawl/incremental.json",
    sourceArtifactHash: await sha256Canonical({ fixture: "incremental" }), now: iso(0) });
  const result = await transitionArticlePublicationInD1(db, input(fixture, key, { e2eApproval: approval }));
  assert.ok(result.ok, JSON.stringify(result));
  await e2eRows(db, "UPDATE article_cache_outbox_p3 SET available_at=?,created_at=?,status='delivered' WHERE article_id=?", iso(0), iso(0), articleId);
  return result.data;
}

function harness(core: D1RuntimeDatabase) {
  let minute = 1;
  const state = { calls: 0, reads: 0, writes: 0, visible: false, rpc: 0 };
  const objects = new Map<string, Uint8Array>();
  const vectors = new Map<string, Parameters<NonNullable<VectorizeIndexBinding["upsert"]>>[0][number]>();
  const bucket: PublishedEmbeddingBucket = {
    async get(key) {
      const data = objects.get(key);
      return data ? { size: data.length, arrayBuffer: async () => new Uint8Array(data).buffer } : null;
    },
    async put(key, value, options) {
      assert.equal(options?.onlyIf?.etagDoesNotMatch, "*");
      if (!objects.has(key)) objects.set(key, value.slice());
    },
  };
  const vector: VectorizeIndexBinding = {
    async query() { throw Error("unexpected search"); },
    async getByIds([id]) {
      state.reads++;
      return state.visible && vectors.has(id) ? [structuredClone(vectors.get(id)!)] : [];
    },
    async upsert([v]) { state.writes++; vectors.set(v.id, structuredClone(v)); },
  };
  const generate = async (s: SummaryJson): Promise<EmbeddingArtifact> => {
    state.calls++;
    return { provider: "gemini", model: "gemini-embedding-001", dimensions: 1536, inputHash: hash(s),
      generatedAt: iso(minute), vector: [1, ...Array<number>(1535).fill(0)] };
  };
  const options = { core, vector, bucket, generate, clock: () => at(minute) };
  const app = { async runIncrementalPublishedEmbeddings(request: IncrementalEmbeddingRequest) {
    state.rpc++;
    return repairIncrementalEmbeddings(options, request);
  } };
  const env = { ...config.vars as Record<string, string>, WORLDCONS_CORE: core, WORLDCONS_APP_SERVICE: app };
  const tick = (m: number, cron = "* * * * *", vars: Record<string,string | undefined> = {}) => {
    minute = m;
    return runPublishedEmbeddingScheduled({ ...env, ...vars }, { cron, scheduledTime: at(m) }, options.clock);
  };
  return { state, options, objects, vectors, tick, app };
}

async function fixture(t: TestContext) {
  const core = seed(t);
  const publication = await approveAndPublish(core, core);
  return { ...harness(core), core, publication };
}

test("actual summary CAS → approved P3 transaction → delivered outbox → private cache → later visibility costs zero extra AI", async t => {
  const core = seed(t), f = harness(core);
  core.db.exec("UPDATE articles SET status='cleaned',summary_json=NULL,summarized_at=NULL,translation_status='pending',lifecycle_processing_state='ready'");
  await runWithRuntimeD1Bindings({ worldcons_core: core }, async () => {
    const result = await runD1SummarizeArticle({ articleId, source: "ingest", apiKeys: ["synthetic"], embeddingBucket: f.options.bucket,
      summarize: async () => summary, createEmbedding: f.options.generate });
    assert.equal(result.result.status, "summarized");
  });
  assert.equal(core.rows("articles")[0].embedding_input_hash, hash(summary));
  assert.equal(core.rows("article_publications_p3").length, 0);
  assert.equal(f.objects.size, 1);
  assert.deepEqual(await f.tick(1), []);
  const p = await approveAndPublish(core, core);
  const preserved = ["article_cache_outbox_p3","e2e_search_repair_outbox_v1","e2e_approval_evidence_v1",
    "article_publications_p3","article_content_versions_p3","e2e_generation_heads_v1","e2e_generation_progress_v1"];
  const before = preserved.map(name => core.rows(name));
  const [admitted] = await f.tick(4);
  assert.equal(admitted.cached, 1);
  assert.equal(admitted.newCalls, 0);
  assert.equal(admitted.submitted, 1);
  assert.equal(f.state.reads, 1);
  assert.equal(core.rows("article_embedding_artifacts").length, 0);
  const pending = core.rows("published_embedding_repairs_v1")[0];
  assert.equal(pending.next_attempt_at, iso(19));
  assert.equal((await f.tick(7))[0].awaitingVisibility, 1);
  assert.equal(core.rows("published_embedding_repairs_v1")[0].next_attempt_at, pending.next_attempt_at);
  f.state.visible = true;
  const [receipt] = await f.tick(10);
  assert.equal(receipt.verified, 1);
  assert.equal(receipt.selection, "pending");
  assert.equal(receipt.newCalls + receipt.submitted, 0);
  assert.equal(core.rows("article_embedding_artifacts")[0].article_version_id, p.versionId);
  assert.equal(core.rows("published_embedding_repairs_v1")[0].verified_at, iso(10));
  assert.deepEqual(await f.tick(13), []);
  assert.deepEqual(f.state, { calls: 1, writes: 1, reads: 3, visible: true, rpc: 3 });
  assert.deepEqual(preserved.map(name => core.rows(name)), before);
});

test("ordinary catch-up recovers older published gaps even with Core hash only and no pre-existing ledger", async t => {
  const f = await fixture(t);
  f.core.db.prepare("UPDATE article_cache_outbox_p3 SET available_at=?").run(iso(-700));
  f.core.db.prepare("UPDATE articles SET embedding_provider='gemini',embedding_model='gemini-embedding-001',embedding_dimensions=1536,embedding_input_hash=?,embedding_generated_at=?").run(hash(summary),iso(-701));
  assert.deepEqual(await f.tick(4), []);
  assert.equal((await f.tick(16))[0].newCalls, 1);
  f.state.visible = true;
  assert.equal((await f.tick(19))[0].verified, 1);
  assert.equal(f.core.rows("article_embedding_artifacts")[0].content_hash, f.core.rows("article_content_versions_p3")[0].content_hash);
  assert.deepEqual(await f.tick(31), []);
});

test("disabled or invalid gate, nonproduction, daily, quarter and intervening minutes do no work", async t => {
  const f = await fixture(t);
  f.core.queries.length = 0;
  for (const vars of [{ M8_SCHEDULER_ENABLED: "false" }, { M8_ENABLED_KINDS: "watchdog" },
    { M8_ENABLED_KINDS: "embedding-backfill,unknown" }, { WORLDCONS_INGEST_STAGE_ENVIRONMENT: "test" }]) {
    assert.deepEqual(await f.tick(1, undefined, vars), []);
  }
  for (const cron of config.triggers.crons.filter((c: string) => c !== "* * * * *")) assert.deepEqual(await f.tick(1, cron), []);
  for (const minute of [0,2,3,15,30,45]) assert.deepEqual(await f.tick(minute), []);
  assert.equal(f.core.queries.length + f.state.rpc, 0);
  const worker = readFileSync("workers/async-pipeline/src/index.ts", "utf8");
  assert.match(worker, /await runIngestStageScheduled\(controller, env\);\s+try \{\s+const receipts = await runPublishedEmbeddingScheduled/);
});

test("overlapping ticks and stale response replay cannot repeat generation, submission or verified work", async t => {
  const f = await fixture(t);
  const { missing } = await readEmbeddingAdmission(f.core, at(1), true);
  const run = () => f.app.runIncrementalPublishedEmbeddings({ selection: "missing", targets: missing });
  const winners = await Promise.all([run(), run(), f.tick(1)]);
  assert.equal(winners[0].submitted + winners[1].submitted + (winners[2][0]?.submitted ?? 0), 1);
  assert.equal((await run()).newCalls, 0);
  f.state.visible = true;
  const results = await Promise.all([f.tick(4), f.tick(4)]);
  assert.equal(results.flat().reduce((n, r) => n + r.verified, 0), 1);
  assert.equal((await run()).scanned, 0);
  assert.equal(f.state.calls, 1);
  assert.equal(f.state.writes, 1);
  assert.equal(f.core.rows("article_embedding_artifacts").length, 1);
  assert.equal(f.core.rows("published_embedding_repairs_v1")[0].lease_token, null);
});

test("exact current vector restores malformed evidence and same input on a new approved version only rebinds metadata", async t => {
  const f = await fixture(t);
  await f.tick(1);
  f.state.visible = true;
  await f.tick(4);
  f.core.db.exec("UPDATE article_embedding_artifacts SET input_hash='malformed'");
  const [fixed] = await f.tick(7);
  assert.equal(fixed.reused, 1);
  assert.equal(fixed.submitted + fixed.newCalls, 0);
  f.objects.clear();
  f.core.db.exec("UPDATE articles SET korean_title='평등권 심판 판결 정정'");
  const next = await approveAndPublish(f.core, f.core, "updated");
  assert.notEqual(next.versionId, f.publication.versionId);
  const [rebound] = await f.tick(10);
  assert.equal(rebound.reused, 1);
  assert.equal(rebound.newCalls, 0);
  assert.equal(rebound.submitted, 1);
  assert.equal((await f.tick(13))[0].verified, 1);
  assert.equal(f.core.rows("article_embedding_artifacts")[1].article_version_id, next.versionId);
  assert.equal(f.state.calls, 1);
  assert.deepEqual(await f.tick(16), []);
});

test("old selection cannot overwrite new pending ledger and changed input cannot reuse old bytes", async t => {
  const f = await fixture(t);
  const old = await readEmbeddingAdmission(f.core, at(1), true);
  await f.tick(1);
  f.state.visible = true;
  const nextSummary = { ...summary, koreanTitle: "개정된 헌법 판결" };
  f.core.db.prepare("UPDATE articles SET summary_json=?,korean_title=?").run(JSON.stringify(nextSummary),nextSummary.koreanTitle);
  const next = await approveAndPublish(f.core, f.core, "other-input");
  const [fresh] = await f.tick(4);
  assert.equal(fresh.newCalls, 1);
  const before = f.core.rows("published_embedding_repairs_v1");
  assert.equal(before[0].version_id, next.versionId);
  assert.equal((await f.app.runIncrementalPublishedEmbeddings({ selection: "missing", targets: old.missing })).scanned, 0);
  assert.deepEqual(f.core.rows("published_embedding_repairs_v1"), before);
  await f.tick(7);
  const [only] = f.core.rows("article_embedding_artifacts");
  assert.equal(only.article_version_id, next.versionId);
  assert.equal(only.input_hash, hash(nextSummary));
  assert.equal(f.state.calls, 2);
});

test("withdrawal after admission or while pending never produces an artifact, including at the retry deadline", async t => {
  const f = await fixture(t);
  const { missing } = await readEmbeddingAdmission(f.core, at(1), true);
  await f.tick(1);
  const { pending } = await readEmbeddingAdmission(f.core, at(4), true);
  await publish(f.core, "withdraw", { e2eApproval: undefined, actorType: "human", targetState: "withdrawn",
    versionId: f.publication.versionId, captureLegacy: false });
  f.state.visible = true;
  for (const selection of ["missing", "pending"] as const) {
    const result = await f.app.runIncrementalPublishedEmbeddings({ selection, targets: { missing, pending }[selection] });
    assert.equal(result.scanned, 0);
  }
  assert.deepEqual(await f.tick(31), []);
  assert.equal(f.core.rows("article_embedding_artifacts").length, 0);
  assert.equal(f.state.calls + f.state.writes, 2);
});

test("generation and readback recheck review, ownership, live approval and publication at external boundaries", async t => {
  for (const sql of ["UPDATE articles SET review_state='blocked'",
    "UPDATE e2e_source_policies_v1 SET required=0", "DELETE FROM e2e_approval_evidence_v1",
    "UPDATE e2e_generations_v1 SET expected_publication_revision=42"]) {
    const f = await fixture(t);
    f.options.bucket.get = async () => { f.core.db.exec(sql); return null; };
    assert.equal((await f.tick(1))[0].failed, 1);
    assert.equal(f.state.calls + f.state.writes, 0);
    assert.equal(f.core.rows("article_embedding_artifacts").length, 0);
    assert.equal(f.core.rows("published_embedding_provider_state_v1")[0].lease_token, null);
  }
  const f = await fixture(t);
  await f.tick(1);
  f.state.visible = true;
  f.core.beforeBatch = () => { f.core.db.exec("UPDATE e2e_approval_evidence_v1 SET evidence_document='{}'"); };
  assert.equal((await f.tick(4))[0].failed, 1);
  assert.equal(f.core.rows("articles")[0].embedding_provider, null);
  assert.equal(f.core.rows("article_embedding_artifacts").length, 0);
  assert.equal(f.core.rows("published_embedding_repairs_v1")[0].verified_at, null);
  assert.equal(f.core.rows("e2e_commit_guards_v1").length, 0);
});

test("lease replacement or a competing valid proof before claim cannot be clobbered", async t => {
  const f = await fixture(t);
  f.core.beforeStatement = sql => {
    if (sql.startsWith("INSERT INTO published_embedding_repairs_v1")) f.core.db.prepare(`
      INSERT INTO article_embedding_artifacts SELECT id,article_id,content_hash,'gemini','gemini-embedding-001',
      1536,?,?,? FROM article_content_versions_p3`).run(hash(summary),iso(0),iso(0));
  };
  assert.equal((await f.tick(1))[0].skipped, 1);
  assert.equal(f.state.calls + f.state.writes + f.state.reads, 0);
  const g = await fixture(t);
  g.options.bucket.get = async () => {
    g.core.db.exec("UPDATE published_embedding_repairs_v1 SET lease_token='new-owner'");
    return null;
  };
  await assert.rejects(g.tick(1), /lease_release_failed/);
  assert.equal(g.core.rows("published_embedding_repairs_v1")[0].lease_token, "new-owner");
  assert.equal(g.state.calls + g.state.writes, 0);
});

test("provider lease, Retry-After cooldown, attempts and article backoff survive repeated incremental ticks", async t => {
  const f = await fixture(t);
  f.core.db.prepare("INSERT INTO published_embedding_provider_state_v1 VALUES('gemini-embedding-001','other',?,NULL,?)").run(iso(2),iso(0));
  assert.equal((await f.tick(1))[0].stoppedReason,"embedding.provider_wait");
  assert.equal(f.state.calls, 0);
  assert.equal(f.core.rows("published_embedding_provider_state_v1")[0].lease_token, "other");
  const generate = f.options.generate;
  f.options.generate = async () => { throw new EmbeddingProviderFailure("private", { kind: "provider_http",
    attemptedRoutes: 1, httpStatuses: [429], localLimits: [], retryAfterSeconds: 7200 }); };
  const [failed] = await f.tick(4);
  assert.equal(failed.stoppedReason, "embedding.provider_deferred");
  assert.equal(f.core.rows("published_embedding_provider_state_v1")[0].next_attempt_at,iso(124));
  assert.equal(f.core.rows("published_embedding_repairs_v1")[0].next_attempt_at,iso(124));
  f.options.generate = generate;
  assert.deepEqual(await f.tick(121), []);
  assert.equal((await f.tick(124))[0].newCalls, 1);
  f.state.visible = true;
  assert.equal((await f.tick(127))[0].verified, 1);
  f.core.db.exec("DELETE FROM article_embedding_artifacts; UPDATE published_embedding_repairs_v1 SET attempt_count=5");
  assert.deepEqual(await f.tick(136), []);
});

test("ambiguous submission and delayed readback beyond the retry fence stay confirmation-only", async t => {
  const f = await fixture(t);
  const upsert = f.options.vector.upsert!;
  f.options.vector.upsert = async v => { await upsert(v); throw Error("lost response"); };
  assert.equal((await f.tick(1))[0].failed, 1);
  const [delayed] = await f.tick(19);
  assert.equal(delayed.selection,"pending");
  assert.equal(delayed.awaitingVisibility, 1);
  assert.equal(delayed.submitted + delayed.newCalls, 0);
  assert.equal(f.core.rows("published_embedding_repairs_v1")[0].next_attempt_at, iso(16));
  f.state.visible = true;
  assert.equal((await f.tick(34))[0].verified, 1);
  assert.equal(f.state.calls, 1);
  assert.equal(f.state.writes, 1);
});

test("fast admission ignores healthy receipts even after seven days while the regular 160 pass re-verifies", async t => {
  const f = await fixture(t);
  await f.tick(1);
  f.state.visible = true;
  await f.tick(4);
  f.core.db.prepare("UPDATE published_embedding_repairs_v1 SET verified_at=?").run(iso(-8*1440));
  const before = { ...f.state };
  assert.deepEqual(await f.tick(16), []);
  assert.deepEqual(f.state, before);
  const daily = await repairPublishedEmbeddings({ ...f.options, limit: 160, maxNew: 160 });
  assert.equal(daily.verified, 1);
  assert.equal(daily.submitted + daily.newCalls, 0);
  assert.equal(f.core.rows("published_embedding_repairs_v1")[0].verified_at, iso(16));
});

test("unmanaged publication needs no invented approval but cannot cross a new source ownership boundary", async t => {
  const core = seed(t), f = harness(core);
  await publish(core, "legacy", { e2eApproval: undefined });
  core.db.prepare("UPDATE article_cache_outbox_p3 SET available_at=?").run(iso(0));
  const { missing } = await readEmbeddingAdmission(core, at(1), true);
  assert.equal(missing.length, 1);
  core.db.exec("UPDATE e2e_source_policies_v1 SET required=1");
  const result = await f.app.runIncrementalPublishedEmbeddings({ selection: "missing", targets: missing });
  assert.equal(result.scanned, 0);
  assert.deepEqual(await f.tick(4), []);
  assert.equal(f.state.calls + f.state.reads + f.state.writes, 0);
});

test("strict RPC bounds, stale hashes and lost acknowledgements never fall back to unscoped maintenance", async t => {
  const f = await fixture(t);
  const { missing } = await readEmbeddingAdmission(f.core, at(1), true);
  for (const targets of [[], [...missing, ...missing], Array(7).fill(missing[0])]) {
    await assert.rejects(f.app.runIncrementalPublishedEmbeddings({ selection: "missing", targets }), /invalid_incremental_scope/);
  }
  const stale = await f.app.runIncrementalPublishedEmbeddings({ selection: "missing",
    targets: [{ ...missing[0], contentHash: "e".repeat(64) }] });
  assert.equal(stale.scanned, 0);
  assert.equal(f.state.calls + f.state.reads + f.state.writes, 0);
  const run = f.app.runIncrementalPublishedEmbeddings;
  f.app.runIncrementalPublishedEmbeddings = async request => { await run(request); throw Error("lost RPC response"); };
  await assert.rejects(f.tick(1), /lost RPC response/);
  f.app.runIncrementalPublishedEmbeddings = run;
  f.state.visible = true;
  assert.equal((await f.tick(4))[0].verified, 1);
  assert.equal(f.state.calls, 1);
  assert.equal(f.state.writes, 1);
});

test("cold provider does not block cache or pending readback, mismatched readback never gains proof", async t => {
  const f = await fixture(t);
  await f.tick(1);
  f.core.db.prepare("UPDATE published_embedding_provider_state_v1 SET next_attempt_at=?").run(iso(100));
  f.state.visible = true;
  const v = f.vectors.get(articleId)!;
  [v.values[0],v.values[1]] = [0,1];
  assert.equal((await f.tick(4))[0].awaitingVisibility,1);
  assert.equal(f.core.rows("article_embedding_artifacts").length,0);
  [v.values[0],v.values[1]] = [1,0];
  assert.equal((await f.tick(7))[0].verified,1);
  f.core.db.exec("UPDATE articles SET korean_title='입력 동일 제목 정정'");
  await approveAndPublish(f.core, f.core, "same-input");
  f.vectors.clear();
  assert.equal((await f.tick(10))[0].cached,1);
  assert.equal((await f.tick(13))[0].verified,1);
  assert.equal(f.state.calls,1);
  assert.equal(f.core.rows("published_embedding_provider_state_v1")[0].next_attempt_at,iso(100));
});

test("ownership change during provider call prevents submission and a new steady owner can reuse the archive", async t => {
  const f = await fixture(t);
  const generate = f.options.generate;
  f.options.generate = async s => {
    f.core.db.prepare("UPDATE e2e_source_policies_v1 SET updated_at=?").run(iso(1));
    return generate(s);
  };
  assert.equal((await f.tick(1))[0].failed, 1);
  assert.equal(f.state.writes,0);
  assert.deepEqual(await f.tick(13), []);
  assert.equal((await f.tick(16))[0].cached, 1);
  f.state.visible = true;
  assert.equal((await f.tick(19))[0].verified, 1);
  assert.equal(f.state.calls,1);
});

test("empty tick uses both bounded index ranges, no full table scans, RPC or writes", async t => {
  const core = seed(t), f = harness(core);
  let details = "";
  core.beforeStatement = (sql, values) => {
    const plan = core.db.prepare("EXPLAIN QUERY PLAN " + sql).all(...values as never[]);
    details = plan.map(row => row.detail).join("\n");
  };
  assert.deepEqual(await f.tick(1), []);
  assert.match(details, /SEARCH article_cache_outbox_p3 USING INDEX article_cache_outbox_p3_claim_idx \(available_at>\?\)/);
  assert.match(details, /SEARCH published_embedding_repairs_v1 USING INDEX published_embedding_repairs_v1_due_idx \(next_attempt_at>\? AND next_attempt_at<\?\)/);
  assert.doesNotMatch(details, /SCAN (?:a|p|v|e|r|s|h|g|ev|article_\w+|published_embedding_\w+)\b/);
  assert.equal(core.queries.length, 1);
  assert.equal(f.state.rpc + core.batches, 0);
});

function metered(db: D1RuntimeDatabase) {
  const cost = { statements: 0, reads: 0, writes: 0 };
  const record = <T>(r: D1RuntimeResult<T>) => {
    cost.statements++;
    cost.reads += Number(r.meta?.rows_read);
    cost.writes += Number(r.meta?.rows_written);
    return r;
  };
  const raw = new Map<D1RuntimePreparedStatement, D1RuntimePreparedStatement>();
  const wrap = (statement: D1RuntimePreparedStatement) => {
    const proxy: D1RuntimePreparedStatement = {
      bind: (...values) => wrap(statement.bind(...values)),
      async all<T>() { return record(await statement.all<T>()); },
      async run() { return record(await statement.run!()); },
    };
    raw.set(proxy,statement);
    return proxy;
  };
  const core: D1RuntimeDatabase = {
    prepare: sql => wrap(db.prepare(sql)),
    async batch(statements) { return (await db.batch!(statements.map(s => raw.get(s)!))).map(record); },
  };
  return { core, take() {
    const result = { ...cost };
    cost.statements = cost.reads = cost.writes = 0;
    return result;
  } };
}

test("local workerd D1 with Core guards, 5000 historical rows, concurrent claims and a delayed vector", async t => {
  const require = createRequire(import.meta.url);
  const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve("wrangler/package.json"))("miniflare");
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true,
    script: 'export default {fetch(){return new Response("local")}}', compatibilityDate: "2026-09-20",
    d1Databases: { CORE: "incremental-embedding-local" }, cf: false, unsafeRegisterWorker: false }));
  t.after(async () => runtime.dispose());
  const db: D1RuntimeDatabase = await runtime.getD1Database("CORE");
  const fixture = seed(t);
  for (const row of fixture.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()) {
    await db.prepare(String(row.sql)).all();
  }
  const article = fixture.rows("articles")[0], columns = Object.keys(article);
  await e2eRows(db, `INSERT INTO articles (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")})`, ...Object.values(article));
  const meter = metered(db), f = harness(meter.core);
  assert.deepEqual(await f.tick(1), []);
  const empty = meter.take();
  const historical = iso(-10000);
  const series = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5000)";
  for (const sql of [
    `INSERT INTO articles(id,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,
       original_language,discovered_at,status,slug,created_at,updated_at)
      SELECT i,'sample','FR','test','decision',i,i,'fr','${historical}','summarized',i,'${historical}','${historical}' FROM n`,
    `INSERT INTO article_content_versions_p3(id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,
       jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,created_at)
      SELECT i,i,'1','${"b".repeat(64)}','import',i,'sample','FR','test','decision',i,i,'fr','${historical}' FROM n`,
    `INSERT INTO article_embedding_artifacts
      SELECT i,i,'${"b".repeat(64)}','gemini','gemini-embedding-001',1536,'${hash(summary)}','${historical}','${historical}' FROM n`,
    `INSERT INTO article_publications_p3(id,article_id,state,version_id,revision,decided_by_type,reason,created_at,updated_at)
      SELECT i,i,'published',i,'1','system','fixture','${historical}','${historical}' FROM n`,
    `INSERT INTO article_cache_outbox_p3(id,event_key,event_type,article_id,publication_id,publication_revision,version_id,
       publication_state,article_slug,status,available_at,created_at,updated_at)
      SELECT i,i,'publication.changed',i,i,'1',i,'published',i,'delivered','${historical}','${historical}','${historical}' FROM n`,
    `INSERT INTO published_embedding_repairs_v1(article_id,version_id,verified_at,updated_at)
      SELECT i,i,'${historical}','${historical}' FROM n`,
  ]) await db.prepare(series + " " + sql).all();
  assert.deepEqual(await f.tick(1), []);
  const coldIdle = meter.take();
  assert.deepEqual(await f.tick(1), []);
  const idle = meter.take();
  for (const sample of [empty, coldIdle, idle]) {
    assert.equal(sample.statements, 1);
    assert.equal(sample.writes, 0);
    assert.ok(sample.reads <= 10, JSON.stringify(sample));
  }
  assert.equal(f.state.rpc,0);
  const publication = await approveAndPublish(db, fixture);
  const [first] = await f.tick(1);
  assert.equal(first.submitted, 1);
  const generated = meter.take();
  assert.equal((await f.tick(4))[0].awaitingVisibility, 1);
  const pending = meter.take();
  f.state.visible = true;
  assert.equal((await f.tick(7))[0].verified, 1);
  const verified = meter.take();
  assert.deepEqual(await f.tick(10), []);
  const healthy = meter.take();
  assert.equal(healthy.writes, 0);
  for (const measurement of [generated,pending,verified,healthy]) assert.ok(measurement.reads < 500,JSON.stringify(measurement));
  await e2eRows(db,"DELETE FROM article_embedding_artifacts WHERE article_id=?",articleId);
  const overlap = await Promise.all([f.tick(13),f.tick(13)]);
  assert.equal(overlap.flat().reduce((n,r)=>n+r.verified,0),1);
  assert.equal(f.state.calls,1);
  assert.equal(f.state.writes,1);
  assert.equal((await e2eRows(db,"SELECT * FROM e2e_commit_guards_v1")).length,0);
  await e2eRows(db,"UPDATE article_cache_outbox_p3 SET available_at=? WHERE article_id<>?",iso(14),articleId);
  meter.take();
  assert.deepEqual(await f.tick(16), []);
  const burst = meter.take();
  assert.ok(burst.reads < 1500 && burst.writes === 0, JSON.stringify(burst));
  await e2eRows(db,"UPDATE published_embedding_repairs_v1 SET verified_at=? WHERE article_id=?",iso(-12000),articleId);
  const daily = await repairPublishedEmbeddings({ ...f.options,limit:160,maxNew:160 });
  assert.equal(daily.verified,1);
  assert.equal(daily.newCalls + daily.submitted,0);
  await e2eRows(db,"UPDATE article_cache_outbox_p3 SET available_at=? WHERE article_id=?",iso(19),articleId);
  await e2eRows(db,"DELETE FROM article_embedding_artifacts WHERE article_id=?",articleId);
  await e2eRows(db,"UPDATE published_embedding_provider_state_v1 SET next_attempt_at=?",iso(25));
  f.state.visible = false;
  const archived = [...f.objects.entries()];
  f.objects.clear();
  assert.equal((await f.tick(19))[0].stoppedReason, "embedding.provider_wait");
  assert.deepEqual(await f.tick(22),[]);
  for (const [key,bytes] of archived) f.objects.set(key,bytes);
  assert.equal((await f.tick(25))[0].cached,1);
  f.state.visible = true;
  const read = f.options.vector.getByIds!;
  f.options.vector.getByIds = async ids => {
    const visible = await read(ids);
    const withdrawn = await transitionArticlePublicationInD1(db, {
      ...input(fixture,"withdraw-workerd",{ e2eApproval:undefined,actorType:"human",targetState:"withdrawn",
        versionId:publication.versionId,captureLegacy:false }),
      expectedPublicationRevision:publication.publicationRevision,expectedVersionRevision:publication.versionRevision,
    });
    assert.ok(withdrawn.ok,JSON.stringify(withdrawn));
    return visible;
  };
  assert.equal((await f.tick(28))[0].failed,1);
  assert.deepEqual(await f.tick(31),[]);
  assert.equal((await e2eRows(db,"SELECT state FROM article_publications_p3 WHERE article_id=?",articleId))[0].state,"withdrawn");
  assert.equal((await e2eRows(db,"SELECT article_id FROM article_embedding_artifacts WHERE article_id=?",articleId)).length,0);
  assert.equal((await e2eRows(db,"SELECT * FROM e2e_commit_guards_v1")).length,0);
  assert.equal(f.state.calls,1);
  console.log(JSON.stringify({ event: "local_embedding_d1", empty, coldIdle, idle, generated, pending, verified, healthy, burst }));
});
