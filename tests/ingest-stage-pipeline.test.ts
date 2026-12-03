import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  INGEST_STAGE_NEXT,
  INGEST_STAGE_QUEUES,
  buildIngestStageIdempotencyKey,
  buildIngestStageQueueMessage,
  ingestStageQueueMessageId,
  isIngestStageQueueMessage,
  parseIngestStageIdempotencyKey,
  type IngestStage,
  type IngestStageQueueMessage,
} from "../lib/cloudflare/ingest-stages/contracts";
import {
  ingestStageFlagErrors,
  ingestStageGateFromEnvironment,
  isIngestStageEnabled,
  parseIngestStageAllowlist,
  resolveIngestStageRolloutGate,
  resolveIngestBootstrapSources,
} from "../lib/cloudflare/ingest-stages/flags";
import {
  claimIngestStageJobs,
  completeIngestStageJob,
  failIngestStageJob,
  getIngestStageJobById,
  getIngestStageJobByIdempotencyKey,
  registerIngestStageJob,
} from "../lib/cloudflare/ingest-stages/repository";
import {
  applyIngestCoreBridgeOnCore,
  buildIngestCoreBridgeKey,
  getIngestStageDispatchOutboxByMessageId,
  countIngestStageDispatchDeadLetters,
  listPendingIngestCoreBridge,
  listPendingIngestStageDispatch,
  markIngestStageDispatchDispatched,
  markIngestStageDispatchFailed,
  redriveIngestStageDispatchOutbox,
  registerIngestCoreBridgeOutbox,
  registerIngestStageDispatchOutbox,
} from "../lib/cloudflare/ingest-stages/outbox";
import {
  completeStageAndRegisterNext,
  dispatchIngestStagePass,
  reconcileIngestStageDispatch,
  type IngestStageQueueSender,
} from "../lib/cloudflare/ingest-stages/dispatcher";
import {
  consumeIngestStageBatch,
  planIngestStageBatch,
  type IngestStageHandlerOutcome,
} from "../workers/async-pipeline/src/ingest-stage-consumer";
import type { D1RuntimeDatabase, D1RuntimePreparedStatement } from "../lib/cloudflare/d1/runtime-binding";
import {
  buildD1RemoteMigrations,
  parseD1MigrationVerifyDirectives,
  type D1MigrationSourceFile,
} from "../lib/cloudflare/d1/remote";
import type { D1Database } from "../lib/cloudflare/d1/types";
import fs from "node:fs";
import path from "node:path";

const NOW = "2026-10-08T00:00:00.000Z";
const INGEST_SCHEMA = fs.readFileSync(path.join(process.cwd(), "d1", "worldcons_ingest", "0003_ingest_stage_jobs.sql"), "utf8");
const INGEST_RETRY_SCHEMA = fs.readFileSync(path.join(process.cwd(), "d1", "worldcons_ingest", "0007_ingest_retry_and_outbox_terminal.sql"), "utf8");
const CORE_SCHEMA = fs.readFileSync(path.join(process.cwd(), "d1", "worldcons_core", "0003_ingest_core_bridge_ledger.sql"), "utf8");

function binding(database: DatabaseSync, afterRead?: (sql: string) => void): D1RuntimeDatabase {
  return {
    prepare(sql: string): D1RuntimePreparedStatement {
      let values: unknown[] = [];
      const prepared: D1RuntimePreparedStatement = {
        bind(...next: unknown[]) {
          values = next;
          return prepared;
        },
        async all<T>() {
          try {
            const rows = database.prepare(sql).all(...(values as SQLInputValue[])) as T[];
            afterRead?.(sql);
            return { success: true, results: rows };
          } catch (error) {
            return { success: false, results: [], error: error instanceof Error ? error.message : String(error) };
          }
        },
        async run() {
          try {
            const result = database.prepare(sql).run(...(values as SQLInputValue[]));
            return { success: true, results: [], meta: { changes: Number(result.changes) } };
          } catch (error) {
            return { success: false, results: [], error: error instanceof Error ? error.message : String(error) };
          }
        },
      };
      return prepared;
    },
    async batch(statements: D1RuntimePreparedStatement[]) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const results = [];
        for (const statement of statements) {
          if (!statement.run) throw new Error("test.batch_statement_not_runnable");
          const result = await statement.run();
          if (result.success === false || result.error) {
            throw new Error(result.error ?? "test.batch_statement_failed");
          }
          results.push(result);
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

function createDatabases() {
  const ingest = new DatabaseSync(":memory:");
  const core = new DatabaseSync(":memory:");
  ingest.exec(INGEST_SCHEMA);
  ingest.exec(INGEST_RETRY_SCHEMA);
  core.exec(CORE_SCHEMA);
  return { ingest, core };
}

function queueSender(fail = false): { sender: IngestStageQueueSender; sent: IngestStageQueueMessage[] } {
  const sent: IngestStageQueueMessage[] = [];
  const sender: IngestStageQueueSender = {
    async send(body) {
      if (fail) throw new Error("queue.down");
      sent.push(body);
      return { ok: true };
    },
  };
  return { sender, sent };
}

test("idempotency key is stable, round-trips, and rejects forgery", () => {
  const input = { articleId: "article-1", stage: "crawl" as IngestStage, sourceVersion: "2026-10-08", contentHash: "abc123" };
  const key = buildIngestStageIdempotencyKey(input);
  assert.deepEqual(parseIngestStageIdempotencyKey(key), input);
  assert.equal(buildIngestStageIdempotencyKey(JSON.parse(JSON.stringify(input))), key);
  // colon/pipe in fields cannot collide because the separator is a unit separator
  const tricky = buildIngestStageIdempotencyKey({ articleId: "a:b|c", stage: "crawl", sourceVersion: "s", contentHash: "h" });
  assert.deepEqual(parseIngestStageIdempotencyKey(tricky), { articleId: "a:b|c", stage: "crawl", sourceVersion: "s", contentHash: "h" });
  assert.equal(parseIngestStageIdempotencyKey("not-a-key"), null);
  assert.equal(parseIngestStageIdempotencyKey(key.replace("crawl", "bogus")), null);
});

test("queue message validation accepts built messages and rejects forged keys", async () => {
  const message = buildIngestStageQueueMessage({
    stage: "normalize",
    jobId: "job-1",
    articleId: "article-1",
    sourceVersion: "v1",
    contentHash: "hash1",
    fencingToken: "1",
    enqueuedAt: NOW,
  });
  assert.ok(isIngestStageQueueMessage(message));
  assert.ok(isIngestStageQueueMessage(JSON.parse(JSON.stringify(message))));
  assert.equal(isIngestStageQueueMessage({ ...message, idempotencyKey: "forged" }), false);
  assert.equal(isIngestStageQueueMessage({ ...message, schemaVersion: 2 }), false);
  assert.equal(isIngestStageQueueMessage({ ...message, fencingToken: "" }), false);
  assert.equal(isIngestStageQueueMessage({ ...message, stage: "bogus" }), false);
  assert.equal(isIngestStageQueueMessage({ ...message, articleId: "" }), false);
  assert.equal(isIngestStageQueueMessage({ ...message, enqueuedAt: "not-a-time" }), false);
  assert.equal(isIngestStageQueueMessage(null), false);
  assert.ok((await ingestStageQueueMessageId(message)).length <= 100);
  assert.ok(/^[a-zA-Z0-9_-]+$/.test(await ingestStageQueueMessageId(message)));
  // The content hash and revision are at the *end* of the long canonical key:
  // a truncate-first implementation once merged both messages into one outbox.
  const tomorrow = buildIngestStageQueueMessage({
    stage: "discovery",
    jobId: "j2",
    articleId: "native-discovery:fr-conseil-constitutionnel:20:default",
    sourceVersion: "discovery-request-v1:2026-10-09",
    contentHash: "abc".repeat(24),
    fencingToken: "1",
    enqueuedAt: NOW,
  });
  const yesterday = { ...tomorrow, idempotencyKey: buildIngestStageIdempotencyKey({
    articleId: tomorrow.articleId, stage: "discovery",
    sourceVersion: "discovery-request-v1:2026-10-08", contentHash: tomorrow.contentHash,
  }) };
  assert.notEqual(await ingestStageQueueMessageId(yesterday), await ingestStageQueueMessageId(tomorrow));
});

test("stage map: every stage has a queue and a well-formed next-stage transition", () => {
  const stages = Object.keys(INGEST_STAGE_NEXT) as IngestStage[];
  for (const stage of stages) {
    assert.ok(INGEST_STAGE_QUEUES[stage].startsWith("worldcons-stage-"), `${stage} has a queue`);
  }
  assert.equal(INGEST_STAGE_NEXT.search, null);
  assert.equal(INGEST_STAGE_NEXT.discovery, "crawl");
  assert.equal(INGEST_STAGE_NEXT.translate, "public-judgment");
  assert.equal(INGEST_STAGE_NEXT.publish, "search");
});

test("feature flags default OFF and fail closed", () => {
  assert.equal(ingestStageGateFromEnvironment({}).masterEnabled, false);
  assert.equal(isIngestStageEnabled(ingestStageGateFromEnvironment({}), "crawl"), false);

  // master on, production, valid allowlist => enabled
  const on = resolveIngestStageRolloutGate(true, "production", "crawl,normalize");
  assert.equal(isIngestStageEnabled(on, "crawl"), true);
  assert.equal(isIngestStageEnabled(on, "translation" as unknown as IngestStage), false);
  assert.equal(isIngestStageEnabled(on, "translate"), false);

  // not production => denied even with master on
  assert.equal(isIngestStageEnabled(resolveIngestStageRolloutGate(true, "staging", "*"), "crawl"), false);
  assert.equal(isIngestStageEnabled(resolveIngestStageRolloutGate(true, undefined, "*"), "crawl"), false);

  // empty/invalid allowlist => denied
  assert.equal(isIngestStageEnabled(resolveIngestStageRolloutGate(true, "production", ""), "crawl"), false);
  assert.equal(isIngestStageEnabled(resolveIngestStageRolloutGate(true, "production", "bogus"), "crawl"), false);

  // wildcard alone => all stages
  const any = resolveIngestStageRolloutGate(true, "production", "*");
  assert.equal(isIngestStageEnabled(any, "search"), true);

  // wildcard mixed with a stage => invalid
  assert.equal(parseIngestStageAllowlist("*,crawl").valid, false);

  // errors surface misconfiguration
  assert.equal(ingestStageFlagErrors({ WORLDCONS_INGEST_STAGES_ENABLED: "true" }).length, 2);
  assert.equal(
    ingestStageFlagErrors({
      WORLDCONS_INGEST_STAGES_ENABLED: "true",
      WORLDCONS_INGEST_STAGE_ENVIRONMENT: "production",
      WORLDCONS_INGEST_STAGE_ALLOWLIST: "crawl",
    }).length,
    0,
  );
});

test("production stage bootstrap is restricted to explicit verified canary sources", () => {
  const sources = ["us-scotus", "fr-conseil-constitutionnel"];
  assert.deepEqual(resolveIngestBootstrapSources(undefined, sources), []);
  assert.deepEqual(resolveIngestBootstrapSources("", sources), []);
  assert.deepEqual(resolveIngestBootstrapSources("invalid-source", sources), []);
  assert.deepEqual(resolveIngestBootstrapSources("fr-conseil-constitutionnel,invalid-source", sources), []);
  assert.deepEqual(resolveIngestBootstrapSources("fr-conseil-constitutionnel,fr-conseil-constitutionnel", sources), ["fr-conseil-constitutionnel"]);
});

test("register is idempotent by idempotency key", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const first = await registerIngestStageJob(ingestDb, {
      stage: "crawl", articleId: "a1", sourceKey: "de-bverfg", sourceVersion: "v1", contentHash: "h1", now: NOW,
    });
    assert.equal(first.created, true);
    const second = await registerIngestStageJob(ingestDb, {
      stage: "crawl", articleId: "a1", sourceKey: "de-bverfg", sourceVersion: "v1", contentHash: "h1", now: "2026-10-08T01:00:00.000Z",
    });
    assert.equal(second.created, false);
    assert.equal(second.job.id, first.job.id);
    const key = buildIngestStageIdempotencyKey({ articleId: "a1", stage: "crawl", sourceVersion: "v1", contentHash: "h1" });
    const byKey = await getIngestStageJobByIdempotencyKey(ingestDb, key);
    assert.equal(byKey?.id, first.job.id);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("claim is bounded, fenced, and rejects a stale fencing token", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    for (let i = 0; i < 3; i += 1) {
      await registerIngestStageJob(ingestDb, { stage: "crawl", articleId: `a${i}`, sourceVersion: "v1", contentHash: `h${i}`, now: NOW });
    }
    const claimed = await claimIngestStageJobs(ingestDb, { stage: "crawl", workerId: "w1", limit: 2, leaseSeconds: 300, now: NOW });
    assert.equal(claimed.length, 2);
    assert.ok(claimed.every((job) => job.status === "leased" && job.claimed_fencing_token === "1"));

    // A second dispatcher cannot steal the still-leased rows.
    const second = await claimIngestStageJobs(ingestDb, { stage: "crawl", workerId: "w2", limit: 5, leaseSeconds: 300, now: NOW });
    assert.equal(second.length, 1);

    // Wrong fence cannot complete.
    const wrong = await completeIngestStageJob(ingestDb, { jobId: claimed[0].id, fencingToken: "999", stage: "crawl", now: NOW });
    assert.equal(wrong, false);
    const right = await completeIngestStageJob(ingestDb, { jobId: claimed[0].id, fencingToken: claimed[0].claimed_fencing_token as string, stage: "crawl", now: NOW });
    assert.equal(right, true);
    const row = await getIngestStageJobById(ingestDb, claimed[0].id);
    assert.equal(row?.status, "succeeded");
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("an expired lease is reclaimable with a bumped fencing token", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    await registerIngestStageJob(ingestDb, { stage: "normalize", articleId: "a1", sourceVersion: "v1", contentHash: "h1", now: NOW });
    const [claimed] = await claimIngestStageJobs(ingestDb, { stage: "normalize", workerId: "w1", limit: 1, leaseSeconds: 1, now: NOW });
    assert.equal(claimed.claimed_fencing_token, "1");
    const later = "2026-10-08T01:00:00.000Z";
    const [reclaimed] = await claimIngestStageJobs(ingestDb, { stage: "normalize", workerId: "w2", limit: 1, leaseSeconds: 300, now: later });
    assert.equal(reclaimed.id, claimed.id);
    assert.equal(reclaimed.claimed_fencing_token, "2");
    // The stale token can no longer complete the job.
    assert.equal(
      await completeIngestStageJob(ingestDb, { jobId: claimed.id, fencingToken: "1", stage: "normalize", now: later }),
      false,
    );
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("a repeatedly crashing consumer is dead-lettered at the attempt budget, not re-leased forever", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const { job } = await registerIngestStageJob(ingestDb, {
      stage: "translate", articleId: "crash-loop", sourceVersion: "v1", contentHash: "h1", now: NOW,
    });
    db.ingest.prepare("UPDATE ingest_stage_jobs SET max_attempts=1 WHERE id=?").run(job.id);
    const [first] = await claimIngestStageJobs(ingestDb, {
      stage: "translate", workerId: "worker-crashes", limit: 1, leaseSeconds: 1, now: NOW,
    });
    assert.equal(first.attempt_count, 1);
    const later = new Date(Date.parse(NOW) + 60_000).toISOString();
    const reclaimed = await claimIngestStageJobs(ingestDb, {
      stage: "translate", workerId: "other-worker", limit: 1, leaseSeconds: 1, now: later,
    });
    assert.equal(reclaimed.length, 0, "attempt-exhausted jobs must never be re-leased");
    const terminal = await getIngestStageJobById(ingestDb, job.id);
    assert.equal(terminal?.status, "dead_letter");
    assert.equal(terminal?.last_error_code, "ingest_stage.lease_attempts_exhausted");
    assert.equal(terminal?.attempt_count, 1);
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_job_events WHERE job_id=? AND event_type='job_dead_lettered'").get(job.id)?.n, 1);
    assert.equal((await claimIngestStageJobs(ingestDb, {
      stage: "translate", workerId: "third-worker", limit: 1, leaseSeconds: 1, now: later,
    })).length, 0, "dead-lettered jobs must stay terminal without operator intervention");
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("failIngestStageJob retries within budget and dead-letters when exhausted", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    await registerIngestStageJob(ingestDb, { stage: "translate", articleId: "a1", sourceVersion: "v1", contentHash: "h1", now: NOW });
    const [claimed] = await claimIngestStageJobs(ingestDb, { stage: "translate", workerId: "w1", limit: 1, leaseSeconds: 300, now: NOW });
    const retry = await failIngestStageJob(ingestDb, {
      jobId: claimed.id, fencingToken: claimed.claimed_fencing_token as string, stage: "translate",
      errorCode: "llm.timeout", retry: true, backoffSeconds: 60, now: NOW,
    });
    assert.deepEqual(retry, { status: "pending", attemptCount: 1 });
    const row = await getIngestStageJobById(ingestDb, claimed.id);
    assert.equal(row?.status, "pending");
    assert.equal(row?.next_attempt_at, "2026-10-08T00:01:00.000Z");

    // Terminal failure dead-letters immediately.
    const [again] = await claimIngestStageJobs(ingestDb, { stage: "translate", workerId: "w1", limit: 1, leaseSeconds: 300, now: "2026-10-08T00:02:00.000Z" });
    const dead = await failIngestStageJob(ingestDb, {
      jobId: again.id, fencingToken: again.claimed_fencing_token as string, stage: "translate",
      errorCode: "llm.hard", retry: false, now: "2026-10-08T00:02:00.000Z",
    });
    assert.equal(dead?.status, "dead_letter");
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("dispatch outbox registration is idempotent by deterministic message id", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const message = buildIngestStageQueueMessage({ stage: "crawl", jobId: "j1", articleId: "a1", sourceVersion: "v1", contentHash: "h1", fencingToken: "1", enqueuedAt: NOW });
    const first = await registerIngestStageDispatchOutbox(ingestDb, { jobId: "j1", queueName: INGEST_STAGE_QUEUES.crawl, message, now: NOW });
    const second = await registerIngestStageDispatchOutbox(ingestDb, { jobId: "j1", queueName: INGEST_STAGE_QUEUES.crawl, message, now: NOW });
    assert.equal(second.id, first.id);
    assert.equal((await listPendingIngestStageDispatch(ingestDb, { limit: 10, now: NOW })).length, 1);
    assert.equal(await markIngestStageDispatchDispatched(ingestDb, { messageId: first.message_id, now: NOW }), true);
    assert.equal((await getIngestStageDispatchOutboxByMessageId(ingestDb, first.message_id))?.status, "dispatched");
    assert.equal((await listPendingIngestStageDispatch(ingestDb, { limit: 10, now: NOW })).length, 0);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("ingest -> core bridge applies exactly once and is replay-safe", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  const coreDb = binding(db.core);
  try {
    const bridgeKey = buildIngestCoreBridgeKey({ articleId: "a1", operation: "article.upsert", sourceVersion: "v1", contentHash: "h1" });
    await registerIngestCoreBridgeOutbox(ingestDb, { bridgeKey, jobId: "j1", articleId: "a1", operation: "article.upsert", now: NOW });
    assert.equal((await listPendingIngestCoreBridge(ingestDb, { limit: 10, now: NOW })).length, 1);

    let effects = 0;
    const first = await applyIngestCoreBridgeOnCore(coreDb, {
      bridgeKey, jobId: "j1", articleId: "a1", operation: "article.upsert", payloadHash: "ph1", now: NOW,
      effect: () => { effects += 1; return { resultRef: "article-row-1" }; },
    });
    assert.deepEqual(first, { applied: true, alreadyApplied: false, resultRef: "article-row-1" });
    // Replay: the core ledger row already exists, so the effect never runs again.
    const replay = await applyIngestCoreBridgeOnCore(coreDb, {
      bridgeKey, jobId: "j1", articleId: "a1", operation: "article.upsert", payloadHash: "ph1", now: "2026-10-08T02:00:00.000Z",
      effect: () => { effects += 1; return { resultRef: "should-not-run" }; },
    });
    assert.deepEqual(replay, { applied: false, alreadyApplied: true, resultRef: "article-row-1" });
    assert.equal(effects, 1);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("dispatcher claims, enqueues once, and records the dispatch outbox", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    for (let i = 0; i < 2; i += 1) {
      await registerIngestStageJob(ingestDb, { stage: "discovery", articleId: `a${i}`, sourceVersion: "v1", contentHash: `h${i}`, now: NOW });
    }
    const { sender, sent } = queueSender();
    const result = await dispatchIngestStagePass({ ingestDb, queue: sender, stage: "discovery", workerId: "w1", limit: 10, leaseSeconds: 300, now: NOW });
    assert.equal(result.claimed, 2);
    assert.equal(result.enqueued, 2);
    assert.equal(sent.length, 2);
    assert.ok(sent.every((message) => message.stage === "discovery"));

    // Re-running the pass has nothing claimable.
    const again = await dispatchIngestStagePass({ ingestDb, queue: sender, stage: "discovery", workerId: "w1", limit: 10, leaseSeconds: 300, now: NOW });
    assert.equal(again.claimed, 0);
    assert.equal(sent.length, 2);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("dispatcher releases the job and marks the outbox failed when the queue is down", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const { job } = await registerIngestStageJob(ingestDb, { stage: "publish", articleId: "a1", sourceVersion: "v1", contentHash: "h1", now: NOW });
    const { sender } = queueSender(true);
    const result = await dispatchIngestStagePass({ ingestDb, queue: sender, stage: "publish", workerId: "w1", limit: 1, leaseSeconds: 300, now: NOW });
    assert.equal(result.failed, 1);
    const row = await getIngestStageJobById(ingestDb, job.id);
    assert.equal(row?.status, "pending");
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("dispatch reconciliation replays a durable pending outbox entry", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const message = buildIngestStageQueueMessage({ stage: "search", jobId: "j1", articleId: "a1", sourceVersion: "v1", contentHash: "h1", fencingToken: "1", enqueuedAt: NOW });
    await registerIngestStageDispatchOutbox(ingestDb, { jobId: "j1", queueName: INGEST_STAGE_QUEUES.search, message, now: NOW });
    const { sender, sent } = queueSender();
    const result = await reconcileIngestStageDispatch({ ingestDb, queueFor: () => sender, limit: 10, now: NOW });
    assert.deepEqual(result, { scanned: 1, resent: 1, failed: 0, deadLettered: 0 });
    assert.equal(sent.length, 1);
    assert.equal((await listPendingIngestStageDispatch(ingestDb, { limit: 10, now: NOW })).length, 0);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("completeStageAndRegisterNext advances through the pipeline by idempotent next-jobs", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const { job } = await registerIngestStageJob(ingestDb, { stage: "crawl", articleId: "a1", sourceVersion: "v1", contentHash: "h1", now: NOW });
    const [claimed] = await claimIngestStageJobs(ingestDb, { stage: "crawl", workerId: "w1", limit: 1, leaseSeconds: 300, now: NOW });
    const advanced = await completeStageAndRegisterNext({
      ingestDb, jobId: claimed.id, fencingToken: claimed.claimed_fencing_token as string, now: NOW,
    });
    assert.equal(advanced.completed, true);
    assert.equal(advanced.nextStage, "normalize");
    assert.ok(advanced.nextJobId);
    const nextRow = await getIngestStageJobById(ingestDb, advanced.nextJobId as string);
    assert.equal(nextRow?.stage, "normalize");
    // Replay is a no-op because the completed job is no longer leased.
    const replay = await completeStageAndRegisterNext({ ingestDb, jobId: job.id, fencingToken: "1", now: NOW });
    assert.equal(replay.completed, false);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("atomic stage handoff rolls back parent success when child registration fails", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const { job } = await registerIngestStageJob(ingestDb, {
      stage: "crawl", articleId: "crash-case", sourceVersion: "v1", contentHash: "h1", now: NOW,
    });
    const [claimed] = await claimIngestStageJobs(ingestDb, {
      stage: "crawl", workerId: "crash-test", limit: 1, leaseSeconds: 300, now: NOW,
    });
    const failSecondStatement: D1RuntimeDatabase = {
      prepare: (sql) => ingestDb.prepare(sql),
      async batch(statements) {
        const injected = statements.map((statement, index) => index === 1
          ? { ...statement, run: async () => ({ success: false, error: "fault.injected_child_insert" }) }
          : statement);
        if (!ingestDb.batch) throw new Error("test.batch_unavailable");
        return ingestDb.batch(injected);
      },
    };
    await assert.rejects(
      completeStageAndRegisterNext({
        ingestDb: failSecondStatement, jobId: claimed.id,
        fencingToken: claimed.claimed_fencing_token as string, now: NOW,
      }),
      /fault.injected_child_insert/,
    );
    const parent = await getIngestStageJobById(ingestDb, job.id);
    assert.equal(parent?.status, "leased", "failed child insert must roll back the parent success");
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_jobs WHERE stage='normalize'").get()?.n, 0);
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_job_events WHERE event_type='job_succeeded'").get()?.n, 0);

    const recovered = await completeStageAndRegisterNext({
      ingestDb, jobId: claimed.id, fencingToken: claimed.claimed_fencing_token as string, now: NOW,
    });
    assert.equal(recovered.completed, true);
    assert.ok(recovered.nextJobId);
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_jobs WHERE stage='normalize'").get()?.n, 1);
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_job_events WHERE event_type='job_succeeded'").get()?.n, 1);
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_job_events WHERE event_type='job_stage_advanced'").get()?.n, 1);
    const replay = await completeStageAndRegisterNext({
      ingestDb, jobId: claimed.id, fencingToken: claimed.claimed_fencing_token as string, now: NOW,
    });
    assert.equal(replay.completed, false);
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_jobs WHERE stage='normalize'").get()?.n, 1);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("stage completion requires an atomic D1 batch and an unexpired lease", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  try {
    const { job } = await registerIngestStageJob(ingestDb, {
      stage: "publish", articleId: "lease-case", sourceVersion: "v1", contentHash: "h1", now: NOW,
    });
    const [claimed] = await claimIngestStageJobs(ingestDb, {
      stage: "publish", workerId: "lease-test", limit: 1, leaseSeconds: 60, now: NOW,
    });
    const noBatch: D1RuntimeDatabase = { prepare: (sql) => ingestDb.prepare(sql) };
    await assert.rejects(completeStageAndRegisterNext({
      ingestDb: noBatch, jobId: claimed.id, fencingToken: claimed.claimed_fencing_token as string, now: NOW,
    }), /ingest_stage.atomic_batch_required/);
    assert.equal((await getIngestStageJobById(ingestDb, job.id))?.status, "leased");

    const expiredAt = new Date(Date.parse(NOW) + 61_000).toISOString();
    const expired = await completeStageAndRegisterNext({
      ingestDb, jobId: claimed.id, fencingToken: claimed.claimed_fencing_token as string, now: expiredAt,
    });
    assert.equal(expired.completed, false);
    assert.equal((await getIngestStageJobById(ingestDb, job.id))?.status, "leased");
    assert.equal(db.ingest.prepare("SELECT COUNT(*) AS n FROM ingest_stage_jobs WHERE stage='search'").get()?.n, 0);
  } finally {
    db.ingest.close(); db.core.close();
  }
});

test("the minute cron wires discovery reservation recovery and the redrive ledger is a verified additive migration", () => {
  const worker = fs.readFileSync(path.join(process.cwd(), "workers", "async-pipeline", "src", "index.ts"), "utf8");
  const minute = worker.slice(worker.indexOf('if (controller.cron === "* * * * *")'), worker.indexOf('if (controller.cron === "*/15 * * * *")'));
  assert.match(minute, /runDiscoveryCoverageScheduled/, "the minute tick must run reservation recovery");
  assert.match(minute, /runE2ESearchRepairScheduled/, "the existing minute work is preserved");
  const scheduled = fs.readFileSync(path.join(process.cwd(), "workers", "async-pipeline", "src", "discovery-coverage-scheduled.ts"), "utf8");
  assert.match(scheduled, /owner:"discovery-minute"/);
  assert.match(scheduled, /limit:20/);
  assert.match(scheduled, /ingest_discovery_reservations/);
  const redriveMigration = fs.readFileSync(path.join(process.cwd(), "d1", "worldcons_ingest", "0004_ingest_stage_redrive.sql"), "utf8");
  assert.match(redriveMigration, /create table if not exists ingest_stage_redrive_records/);
  const retryMigration = fs.readFileSync(path.join(process.cwd(), "d1", "worldcons_ingest", "0007_ingest_retry_and_outbox_terminal.sql"), "utf8");
  assert.match(retryMigration, /@d1-verify[^\n]*last_failure_retryable/);
  assert.match(retryMigration, /@d1-verify[^\n]*dead_lettered_at/);
});

test("a dispatch outbox entry is dead-lettered at its bounded attempt budget and can be operator-redriven", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  const job = await registerIngestStageJob(ingestDb, {
    stage: "discovery", articleId: "native-discovery:fr:1", sourceKey: "fr-conseil-constitutionnel",
    sourceVersion: "v1", contentHash: "h1", now: NOW,
  });
  const [claimed] = await claimIngestStageJobs(ingestDb, { stage: "discovery", workerId: "w1", limit: 1, leaseSeconds: 300, now: NOW });
  assert.ok(claimed);
  const message = buildIngestStageQueueMessage({
    stage: "discovery", jobId: job.job.id, articleId: job.job.article_id, sourceVersion: job.job.source_version,
    contentHash: job.job.content_hash, fencingToken: claimed.claimed_fencing_token!, enqueuedAt: NOW,
  });
  const outbox = await registerIngestStageDispatchOutbox(ingestDb, { jobId: job.job.id, queueName: INGEST_STAGE_QUEUES.discovery, message, now: NOW });
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const result = await markIngestStageDispatchFailed(ingestDb, { messageId: outbox.message_id, errorCode: "queue_unavailable", now: NOW, backoffSeconds: 0 });
    assert.equal(result.changed, true);
    assert.equal(result.deadLettered, attempt === 8);
  }
  assert.equal(await countIngestStageDispatchDeadLetters(ingestDb), 1);
  assert.equal((await listPendingIngestStageDispatch(ingestDb, { limit: 10, now: NOW })).length, 0, "a terminal outbox entry is never re-scanned");
  assert.deepEqual(await reconcileIngestStageDispatch({ ingestDb, queueFor: () => ({ send: async () => undefined }), limit: 10, now: NOW }), { scanned: 0, resent: 0, failed: 0, deadLettered: 0 });
  assert.equal(await redriveIngestStageDispatchOutbox(ingestDb, { messageId: outbox.message_id, now: NOW }), true);
  assert.equal((await listPendingIngestStageDispatch(ingestDb, { limit: 10, now: NOW })).length, 1, "the operator redrive makes it replayable again");
});

test("stage migrations are additive, verified, and have no destructive statements", () => {
  const migrations: D1MigrationSourceFile[] = [
    { database: "worldcons_ingest" as D1Database, file: "0003_ingest_stage_jobs.sql", sql: INGEST_SCHEMA },
    { database: "worldcons_core" as D1Database, file: "0003_ingest_core_bridge_ledger.sql", sql: CORE_SCHEMA },
  ];
  const discovered = buildD1RemoteMigrations(migrations);
  assert.deepEqual(
    discovered.map((migration) => `${migration.database}/${migration.id}`),
    ["worldcons_core/0003", "worldcons_ingest/0003"],
  );
  for (const migration of discovered) {
    assert.ok(parseD1MigrationVerifyDirectives(migration.sql).length > 0, `${migration.file} has verify directives`);
    const executable = migration.sql.replace(/--.*$/gm, "");
    for (const forbidden of ["drop table", "delete from", "truncate", "alter table", "pragma"]) {
      assert.ok(!executable.toLowerCase().includes(forbidden), `${migration.file} must not contain ${forbidden}`);
    }
  }
  // The ingest migration declares every stage job/outbox/bridge table.
  for (const table of [
    "ingest_stage_jobs",
    "ingest_stage_job_events",
    "ingest_stage_dispatch_outbox",
    "ingest_core_bridge_outbox",
  ]) {
    assert.match(INGEST_SCHEMA, new RegExp(`create table if not exists ${table}\\b`));
  }
  assert.match(CORE_SCHEMA, /create table if not exists ingest_core_bridge_ledger\b/);
});

test("production canary config bounds three validated sources to one item per dispatch", () => {
  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), "workers", "async-pipeline", "wrangler.jsonc"), "utf8"));
  assert.equal(config.vars.WORLDCONS_INGEST_STAGES_ENABLED, "true");
  assert.equal(config.vars.WORLDCONS_INGEST_STAGE_ENVIRONMENT, "production");
  assert.equal(config.vars.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST, "fr-conseil-constitutionnel,es-tribunal-constitucional,de-bverfg");
  assert.equal(config.vars.WORLDCONS_INGEST_STAGE_BOOTSTRAP_LIMIT, "1");
  assert.equal(config.vars.WORLDCONS_INGEST_STAGE_DISPATCH_LIMIT, "1");
  assert.ok(parseIngestStageAllowlist(config.vars.WORLDCONS_INGEST_STAGE_ALLOWLIST).valid);
  const stageQueues = config.queues.producers.map((producer: { queue: string }) => producer.queue).filter((queue: string) => queue.startsWith("worldcons-stage-"));
  assert.equal(stageQueues.length, 7);
  const consumers = config.queues.consumers.map((consumer: { queue: string }) => consumer.queue);
  for (const queue of stageQueues) assert.ok(consumers.includes(queue), `${queue} has a consumer`);
  assert.equal(consumers[0], "worldcons-async-v1", "the existing M8 consumer is preserved first");
});

test("the Worker exposes a stage-queue consumer entrypoint without touching the M8 path", () => {
  const worker = fs.readFileSync(path.join(process.cwd(), "workers", "async-pipeline", "src", "index.ts"), "utf8");
  assert.match(worker, /stageForQueue\(batch\.queue\)/);
  assert.match(worker, /consumeIngestStageBatch/);
  assert.match(worker, /ingestStageHandlersFor/);
  assert.match(worker, /createIngestStageHandlers/);
  assert.match(worker, /runIngestStageScheduled/);
  assert.match(worker, /reconcileIngestStageDispatch/);
  // The M8 decision path is still intact.
  assert.match(worker, /planM8QueueBatch/);
  assert.match(worker, /createBatch\(plan\.creates\)/);
  const consumer = fs.readFileSync(path.join(process.cwd(), "workers", "async-pipeline", "src", "ingest-stage-consumer.ts"), "utf8");
  assert.match(consumer, /planIngestStageBatch/);
  assert.match(consumer, /isIngestStageQueueMessage/);
});

test("planIngestStageBatch routes invalid/blocked/eligible and consume handles ack/retry/no-op", async () => {
  const db = createDatabases();
  const ingestDb = binding(db.ingest);
  const coreDb = binding(db.core);
  try {
    const openGate = resolveIngestStageRolloutGate(true, "production", "crawl");
    const { job } = await registerIngestStageJob(ingestDb, { stage: "crawl", articleId: "a1", sourceVersion: "v1", contentHash: "h1", now: NOW });
    const [claimed] = await claimIngestStageJobs(ingestDb, { stage: "crawl", workerId: "w1", limit: 1, leaseSeconds: 300, now: NOW });
    const message = buildIngestStageQueueMessage({ stage: "crawl", jobId: job.id, articleId: "a1", sourceVersion: "v1", contentHash: "h1", fencingToken: claimed.claimed_fencing_token as string, enqueuedAt: NOW });
    const forged = { ...message, idempotencyKey: "forged" };

    const closedGate = resolveIngestStageRolloutGate(false, "production", "crawl");
    const closed = planIngestStageBatch(closedGate, [{ body: message }, { body: forged }], (m) => m.body);
    assert.equal(closed.eligible.length, 0);
    assert.equal(closed.blocked.length, 1);
    assert.equal(closed.invalid.length, 1);

    const acked: string[] = [];
    const retried: Array<{ id: string; delay?: number }> = [];
    const batch = {
      queue: INGEST_STAGE_QUEUES.crawl,
      messages: [
        { id: "ok", body: message, ack: () => acked.push("ok"), retry: () => undefined },
        { id: "bad", body: forged, ack: () => undefined, retry: (o?: { delaySeconds?: number }) => retried.push({ id: "bad", delay: o?.delaySeconds }) },
      ],
    };
    const result = await consumeIngestStageBatch(batch, {
      gate: openGate, ingestDb, coreDb, now: NOW,
      handlers: {
        crawl: async () => ({ status: "succeeded", resultRef: "ref-1" }),
      },
      env: {},
      invalidRetryDelaySeconds: 300,
    });
    assert.equal(result.invalid, 1);
    assert.equal(result.processed, 1);
    assert.equal(result.completed, 1);
    assert.deepEqual(acked, ["ok"]);
    assert.deepEqual(retried, [{ id: "bad", delay: 300 }]);
    // Completion is durable and requires the exact lease token.
    const row = await getIngestStageJobById(ingestDb, job.id);
    assert.equal(row?.status, "succeeded");
  } finally {
    db.ingest.close(); db.core.close();
  }
});

function afterStart(milliseconds: number): string {
  return new Date(Date.parse(NOW) + milliseconds).toISOString();
}

/** Run the actual consumer and repository SQL with a clock advanced by the
 * handler. The optional read delay advances time only after the final helper's
 * real durable reread, without reclaiming the lease or replacing SQL results. */
async function timedConsumer(t: TestContext, input: {
  elapsedMs: number;
  outcome: IngestStageHandlerOutcome;
  leaseSeconds?: number;
  finalReadElapsedMs?: number;
}) {
  const db = createDatabases();
  t.after(() => { db.ingest.close(); db.core.close(); });
  let currentTime = NOW;
  let handlerFinished = false;
  let finalReadAdvanced = false;
  const ingestDb = binding(db.ingest, sql => {
    if (handlerFinished && !finalReadAdvanced && input.finalReadElapsedMs !== undefined
      && /from ingest_stage_jobs\b/iu.test(sql)) {
      currentTime = afterStart(input.finalReadElapsedMs);
      finalReadAdvanced = true;
    }
  });
  const registered = await registerIngestStageJob(ingestDb, {
    articleId: "clock-case", stage: "translate", sourceKey: "de-bverfg",
    sourceVersion: "clock-fixture-v1", contentHash: "clock-source-hash", now: NOW,
  });
  const [claimed] = await claimIngestStageJobs(ingestDb, {
    stage: "translate", workerId: "clock-worker", limit: 1, leaseSeconds: input.leaseSeconds ?? 300, now: NOW,
  });
  assert.ok(claimed);
  const body = buildIngestStageQueueMessage({
    jobId: registered.job.id, articleId: "clock-case", stage: "translate", sourceVersion: "clock-fixture-v1",
    contentHash: "clock-source-hash", fencingToken: claimed.claimed_fencing_token!, enqueuedAt: NOW,
  });
  let acknowledgements = 0;
  let physicalRetries = 0;
  const result = await consumeIngestStageBatch({
    queue: INGEST_STAGE_QUEUES.translate,
    messages: [{ body, ack() { acknowledgements += 1; }, retry() { physicalRetries += 1; } }],
  }, {
    gate: resolveIngestStageRolloutGate(true, "production", "translate,public-judgment"),
    ingestDb, coreDb: binding(db.core), env: {}, now: NOW, clock: () => currentTime,
    invalidRetryDelaySeconds: 300,
    handlers: {
      translate: async context => {
        assert.equal(context.now, NOW, "handler context retains the attempt start time");
        currentTime = afterStart(input.elapsedMs);
        handlerFinished = true;
        return input.outcome;
      },
      "public-judgment": async () => { throw new Error("the successor must only be registered, not run inline"); },
    },
  });
  return { db, ingestDb, claimed, jobId: registered.job.id, result, acknowledgements, physicalRetries,
    finalReadAdvanced, currentTime };
}

test("consumer records slow success and its successor at finalization time, after the durable reread", async t => {
  const f = await timedConsumer(t, {
    elapsedMs: 30_000, finalReadElapsedMs: 40_000,
    outcome: { status: "succeeded", resultRef: "fixture:completed-ai", nextArticleId: "canonical-clock-case",
      nextSourceVersion: "clock-next-v1", nextContentHash: "clock-result-hash", nextPayloadRef: "fixture:next-input" },
  });
  assert.equal(f.finalReadAdvanced, true);
  assert.equal(f.result.completed, 1);
  assert.equal(f.acknowledgements, 1);
  assert.equal(f.physicalRetries, 0);
  const parent = await getIngestStageJobById(f.ingestDb, f.jobId);
  assert.equal(parent?.completed_at, afterStart(40_000));
  assert.equal(parent?.updated_at, afterStart(40_000));
  const children = f.db.ingest.prepare("SELECT * FROM ingest_stage_jobs WHERE stage='public-judgment'").all();
  assert.equal(children.length, 1);
  assert.equal(children[0].article_id, "canonical-clock-case");
  assert.equal(children[0].created_at, afterStart(40_000));
  assert.equal(children[0].updated_at, afterStart(40_000));
  assert.equal(children[0].payload_ref, "fixture:next-input");
  const events = f.db.ingest.prepare("SELECT event_type,occurred_at FROM ingest_stage_job_events WHERE job_id=? AND event_type IN ('job_succeeded','job_stage_advanced')").all(f.jobId);
  assert.equal(events.length, 2);
  assert.ok(events.every(event => event.occurred_at === afterStart(40_000)));
});

test("consumer cannot complete or register a successor after its lease expires without any reclaim", async t => {
  for (const elapsedMs of [60_000, 61_000]) {
    await t.test(`handler finishes at +${elapsedMs}ms`, async child => {
      const f = await timedConsumer(child, { elapsedMs, leaseSeconds: 60,
        outcome: { status: "succeeded", resultRef: "fixture:late-result" } });
      const parent = await getIngestStageJobById(f.ingestDb, f.jobId);
      assert.deepEqual({ ...parent }, { ...f.claimed }, "an expired attempt must not mutate any field of its still-unreclaimed durable row");
      assert.equal(f.result.completed, 0);
      assert.equal(f.result.stale, 1);
      assert.equal(f.acknowledgements, 0, "no durable continuation exists yet, so do not acknowledge away the delivery");
      assert.equal(f.physicalRetries, 1);
      assert.equal(f.db.ingest.prepare("SELECT count(*) AS count FROM ingest_stage_jobs WHERE stage='public-judgment'").get()!.count, 0);
      assert.equal(f.db.ingest.prepare("SELECT count(*) AS count FROM ingest_stage_job_events WHERE event_type IN ('job_succeeded','job_stage_advanced')").get()!.count, 0);
    });
  }
});

test("consumer retry and terminal failure timestamps use the current finalization clock", async t => {
  for (const status of ["retry", "blocked"] as const) {
    await t.test(status, async child => {
      const f = await timedConsumer(child, {
        elapsedMs: 30_000, finalReadElapsedMs: 40_000,
        outcome: { status, errorCode: "fixture.slow_failure", retryNotBefore: Date.parse(afterStart(45_000)) },
      });
      const parent = await getIngestStageJobById(f.ingestDb, f.jobId);
      assert.equal(parent?.updated_at, afterStart(40_000));
      assert.equal(parent?.status, status === "retry" ? "pending" : "dead_letter");
      assert.equal(parent?.completed_at, status === "retry" ? null : afterStart(40_000));
      assert.equal(parent?.next_attempt_at, status === "retry" ? afterStart(100_000) : null,
        "a retry gets the existing minimum 60-second delay from finalization, not the stale attempt start");
      assert.equal(parent?.lease_expires_at, null);
      assert.equal(f.acknowledgements, 1);
      assert.equal(f.physicalRetries, 0);
      const event = f.db.ingest.prepare("SELECT occurred_at FROM ingest_stage_job_events WHERE job_id=? AND event_type=?").get(
        f.jobId, status === "retry" ? "job_retry_scheduled" : "job_dead_lettered");
      assert.equal(event?.occurred_at, afterStart(40_000));
    });
  }
});

test("consumer expired retry and blocked outcomes stay fenced and are not falsely acknowledged", async t => {
  for (const status of ["retry", "blocked"] as const) {
    await t.test(status, async child => {
      const f = await timedConsumer(child, { elapsedMs: 61_000, leaseSeconds: 60,
        outcome: { status, errorCode: "fixture.expired_failure" } });
      assert.deepEqual({ ...(await getIngestStageJobById(f.ingestDb, f.jobId)) }, { ...f.claimed });
      assert.equal(f.acknowledgements, 0);
      assert.equal(f.physicalRetries, 1);
      assert.equal(f.result.blockedJobs, 0);
      assert.equal(f.result.stale, 1);
      assert.equal(f.db.ingest.prepare("SELECT count(*) AS count FROM ingest_stage_job_events WHERE event_type IN ('job_retry_scheduled','job_dead_lettered')").get()!.count, 0);
    });
  }
});

test("consumer final helpers reject a lease that expires during their durable reread", async t => {
  for (const status of ["succeeded", "retry"] as const) {
    await t.test(status, async child => {
      const f = await timedConsumer(child, {
        elapsedMs: 30_000, finalReadElapsedMs: 60_000, leaseSeconds: 60,
        outcome: { status, resultRef: "fixture:reread-expired", errorCode: "fixture.reread_expired" },
      });
      assert.equal(f.finalReadAdvanced, true);
      assert.deepEqual({ ...(await getIngestStageJobById(f.ingestDb, f.jobId)) }, { ...f.claimed });
      assert.equal(f.acknowledgements, 0);
      assert.equal(f.physicalRetries, 1);
      assert.equal(f.result.completed, 0);
      assert.equal(f.db.ingest.prepare("SELECT count(*) AS count FROM ingest_stage_jobs WHERE stage='public-judgment'").get()!.count, 0);
    });
  }
});
