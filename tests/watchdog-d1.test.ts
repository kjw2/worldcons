import assert from "node:assert/strict";
import test from "node:test";
import { evaluateWatchdog, recordWatchdogEventsToD1, type WatchdogEvaluation } from "@/lib/ops/watchdog";
import { clearRuntimeD1Bindings, runWithRuntimeD1Bindings, setRuntimeD1Binding, type D1RuntimePreparedStatement, type D1RuntimeResult } from "@/lib/cloudflare/d1/runtime-binding";
import { enqueueIngestStageDiscovery } from "@/workers/async-pipeline/src/ingest-stage-handlers";
import { SqliteD1 } from "./helpers/e2e-core-fixture";

function evaluation(): WatchdogEvaluation {
  return {
    ok: false,
    generatedAt: "2026-09-29T12:00:00.000Z",
    paused: false,
    controlAvailable: true,
    violations: [{ key: "source-silent:de-bverfg", severity: "critical", sourceKey: "de-bverfg", summary: "missing run" }],
    sources: [],
    lastCompletedRunAt: null,
    pendingCandidateCount: 0,
    oldestOpenCandidateAt: null,
    freshnessWarningSeconds: 129600,
    freshnessCriticalSeconds: 259200,
  };
}

test("native watchdog records and deduplicates events using D1 only", async () => {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const binding = {
    prepare(sql: string) {
      const call = { sql, values: [] as unknown[] };
      calls.push(call);
      const statement: D1RuntimePreparedStatement = {
        bind(...values) { call.values = values; return statement; },
        async all<T = Record<string, unknown>>(): Promise<D1RuntimeResult<T>> {
          return { success: true, results: [] };
        },
        async run() { return { success: true, meta: { changes: 1 } }; },
      };
      return statement;
    },
  };
  setRuntimeD1Binding("worldcons_ops", binding);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("unexpected_network_call"); };
  try {
    await recordWatchdogEventsToD1(evaluation(), new Date("2026-09-29T12:00:00.000Z"));
    assert.equal(calls.length, 3);
    assert.match(calls[0].sql, /SELECT detail FROM admin_ops_events/u);
    assert.match(calls[1].sql, /INSERT INTO admin_ops_events/u);
    assert.match(calls[2].sql, /DELETE FROM admin_ops_events/u);
    assert.equal(calls.some((call) => call.sql.includes("github") || call.sql.includes("supabase")), false);
  } finally {
    globalThis.fetch = originalFetch;
    clearRuntimeD1Bindings();
  }
});

test("native watchdog dedupe prunes without appending another event", async () => {
  const calls: string[] = [];
  const signature = "source-silent:de-bverfg";
  const binding = {
    prepare(sql: string) {
      calls.push(sql);
      const statement: D1RuntimePreparedStatement = {
        bind() { return statement; },
        async all<T = Record<string, unknown>>(): Promise<D1RuntimeResult<T>> {
          return { success: true, results: [{ detail: JSON.stringify({ signature }) }] as T[] };
        },
        async run() { return { success: true, meta: { changes: 0 } }; },
      };
      return statement;
    },
  };
  setRuntimeD1Binding("worldcons_ops", binding);
  try {
    await recordWatchdogEventsToD1(evaluation(), new Date("2026-09-29T12:00:00.000Z"));
    assert.equal(calls.length, 2);
    assert.doesNotMatch(calls.join(" "), /INSERT/u);
  } finally {
    clearRuntimeD1Bindings();
  }
});

test("Watchdog evaluates native US and staged DE/FR/ES separately, preserving operational warnings", async (t) => {
  const core = new SqliteD1();
  const ingest = new SqliteD1("ingest");
  const ops = new SqliteD1("ops");
  t.after(() => { core.close(); ingest.close(); ops.close(); });
  const staged = "de-bverfg,fr-conseil-constitutionnel,es-tribunal-constitucional";
  const environment = {
    M8_SCHEDULER_ENABLED: "true", M8_ENABLED_KINDS: "crawler-daily,watchdog",
    M8_CRAWLER_SOURCE_EXCLUDE: staged,
    WORLDCONS_INGEST_STAGES_ENABLED: "true", WORLDCONS_INGEST_STAGE_ENVIRONMENT: "production",
    WORLDCONS_INGEST_STAGE_ALLOWLIST: "*", WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST: staged,
  };
  const slot = "2026-11-30T21:00:00.000Z";
  const finished = "2026-11-30T21:18:00.000Z";
  const now = new Date("2026-11-30T23:40:00.000Z");
  const raw = { put: async () => null, get: async () => null };
  const legacyDe = await enqueueIngestStageDiscovery(ingest, raw, { sourceKey: "de-bverfg", now: "2026-11-30T21:00:39.000Z" });
  const fr = await enqueueIngestStageDiscovery(ingest, raw, { sourceKey: "fr-conseil-constitutionnel", now: slot, trigger: "cron" });
  const legacyFr = await enqueueIngestStageDiscovery(ingest, raw, { sourceKey: "fr-conseil-constitutionnel", now: "2026-11-30T21:00:39.000Z" });
  const frReplay = await enqueueIngestStageDiscovery(ingest, raw, { sourceKey: "fr-conseil-constitutionnel", now: slot, trigger: "cron" });
  const manualEs = await enqueueIngestStageDiscovery(ingest, raw, { sourceKey: "es-tribunal-constitucional", now: "2026-11-30T20:00:00.000Z" });
  assert.equal(frReplay.created, false);
  assert.equal(frReplay.jobId, fr.jobId);
  ingest.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=?,result_ref='fanout:de-bverfg:0' WHERE id=?").run(finished, legacyDe.jobId);
  ingest.db.prepare("UPDATE ingest_stage_jobs SET status='dead_letter',completed_at=? WHERE id=?").run(finished, fr.jobId);
  ingest.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=?,result_ref='fanout:fr-conseil-constitutionnel:0' WHERE id=?").run(finished, legacyFr.jobId);
  ingest.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=?,result_ref='fanout:es-tribunal-constitucional:0' WHERE id=?").run(finished, manualEs.jobId);
  ingest.db.prepare("INSERT INTO ingestion_runs (id,source_key,started_at,finished_at,status,metadata) VALUES (?,?,?,?,?,?)").run(
    "us-scheduled", "us-scotus", slot, finished, "completed", JSON.stringify({ crawler: "worldcons-ingest-native-v1", idempotencyKey: `m8:crawler-daily:${slot}`, outcome: "success" }));
  ingest.db.prepare("INSERT INTO ingestion_runs (id,source_key,started_at,finished_at,status,metadata) VALUES (?,?,?,?,?,?)").run(
    "old-owner-fr", "fr-conseil-constitutionnel", slot, finished, "completed", JSON.stringify({ crawler: "worldcons-ingest-native-v1", idempotencyKey: `m8:crawler-daily:${slot}`, outcome: "success" }));
  const downstream = ingest.db.prepare(`INSERT INTO ingest_stage_jobs
    (id,idempotency_key,stage,article_id,source_key,source_version,content_hash,status,next_attempt_at,created_at,updated_at)
    VALUES (?,? ,?,?,'de-bverfg','v1','hash',?,?,?,?)`);
  downstream.run("dead", "dead", "publish", "article-a", "dead_letter", null, slot, slot);
  downstream.run("stuck", "stuck", "normalize", "article-b", "pending", finished, slot, finished);
  downstream.run("future", "future", "translate", "article-c", "pending", "2026-12-01T07:00:00.000Z", slot, finished);
  const old = "2026-11-10T21:00:00.000Z";
  ingest.db.prepare(`INSERT INTO source_url_candidates (id,source_key,url,candidate_type,discovered_by,status,created_at,updated_at)
    VALUES ('old','de-bverfg','https://example.test','decision','fixture','retrying',?,?)`).run(old, old);
  core.db.prepare("UPDATE articles SET lifecycle_review_state='needs_review',lifecycle_review_changed_at=?").run(old);

  await runWithRuntimeD1Bindings({ worldcons_core: core, worldcons_ingest: ingest, worldcons_ops: ops }, async () => {
    const evaluate = () => evaluateWatchdog(now, environment);
    const result = await evaluate();
    const statuses = Object.fromEntries(result.sources.map((s) => [s.sourceKey, [s.collectionPath, s.collectionState, s.discoveredCount]]));
    assert.deepEqual(statuses, {
      "us-scotus": ["native", "completed", 0], "de-bverfg": ["staged", "completed", 0],
      "fr-conseil-constitutionnel": ["staged", "failed", null], "es-tribunal-constitucional": ["staged", "missing", null],
    });
    const keys = result.violations.map((v) => v.key);
    for (const key of ["staged-failure:publish:de-bverfg", "staged-backlog:normalize:de-bverfg", "source-silent:es-tribunal-constitucional",
      "source-outcome:fr-conseil-constitutionnel", "candidate-backlog", "p5:publication.parity", "p5:lifecycle.review"]) {
      assert.ok(keys.includes(key), `${key} missing from ${keys.join(", ")}`);
    }
    assert.ok(!keys.includes("staged-backlog:translate:de-bverfg"));
    assert.ok(!keys.some((key) => key.includes("catalog_backfill")));

    ops.db.prepare("INSERT INTO masterdash_collection_control (system_id,paused,updated_at) VALUES ('worldcons',1,?)").run(now.toISOString());
    const paused = await evaluate();
    assert.equal(paused.sources.find((s) => s.sourceKey === "es-tribunal-constitucional")?.collectionState, "paused");
    assert.ok(!paused.violations.some((v) => v.key.startsWith("source-silent:") || v.key === "missed-window"));
    assert.ok(paused.violations.some((v) => v.key === "staged-failure:publish:de-bverfg"));

    ingest.beforeStatement = (sql) => { if (sql.includes("SELECT j.status,j.created_at")) throw new Error("local D1 read failure"); };
    const unavailable = await evaluate();
    assert.equal(unavailable.sources.find((s) => s.sourceKey === "de-bverfg")?.collectionState, "unavailable");
    assert.ok(unavailable.violations.some((v) => v.key === "source-evidence-unavailable:de-bverfg"));
  });
});
