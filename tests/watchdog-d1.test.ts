import assert from "node:assert/strict";
import test from "node:test";
import { evaluateWatchdog, recordWatchdogEventsToD1, type WatchdogEvaluation } from "@/lib/ops/watchdog";
import { getP5HealthEvidenceFromD1 } from "@/lib/admin/p5/d1-health-repository";
import { discoveryObservedCount, readWatchdogDiscovery } from "@/lib/ops/watchdog-staged";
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

test("verified NeuRIS recovery supplies its original UTC slot and P5 uses the owning path", async t => {
  const core = new SqliteD1();
  const ingest = new SqliteD1("ingest");
  const ops = new SqliteD1("ops");
  t.after(() => { core.close(); ingest.close(); ops.close(); });
  const de = "de-bverfg", fr = "fr-conseil-constitutionnel", es = "es-tribunal-constitucional", us = "us-scotus";
  const staged = [de, fr, es].join(",");
  const environment = {
    M8_SCHEDULER_ENABLED: "true", M8_ENABLED_KINDS: "crawler-daily,watchdog",
    M8_CRAWLER_SOURCE_EXCLUDE: staged, WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST: staged,
    WORLDCONS_INGEST_STAGES_ENABLED: "true", WORLDCONS_INGEST_STAGE_ENVIRONMENT: "production",
    WORLDCONS_INGEST_STAGE_ALLOWLIST: "*",
  };
  const slot = "2026-12-01T21:00:00.000Z";
  const start = "2026-11-30T23:40:00.000Z";
  const end = "2026-12-01T23:40:00.000Z";
  const failedId = "a93abb37-282b-44d8-ba2d-c61562542a46";
  const recoveryId = "cb785015-1d0f-49a0-958d-d14dd859d47e";
  const requestHash = "b6913fac036ba0e246584b60df01b64b9f276c5ab1fbc3511f536675a9119adb";
  const payload = `stages/ingest-discovery-request/de-bverfg/${requestHash}.json`;
  const manifestPrefix = "stages/private-neuris/bverfg-neuris-private-v1/manifest/";
  const failedRef = manifestPrefix + "a".repeat(64) + ".json";
  const recoveredRef = manifestPrefix + "5ff6eca8ff22251d937cca375afe42a315811e4ee1524b7e34283f87007c9d4f.json";
  const insertJob = ingest.db.prepare(`INSERT INTO ingest_stage_jobs
    (id,idempotency_key,stage,article_id,source_key,source_version,content_hash,payload_ref,status,created_at,updated_at,completed_at,result_ref)
    VALUES (?,?,'discovery',?,?,?,?,?,'succeeded',?,?,?,?)`);
  for (const [id, version, started, finished, ref] of [
    [failedId, "discovery-request-v1:2026-12-01", slot, "2026-12-01T21:45:00.000Z", failedRef],
    [recoveryId, "operator-neuris-transport-recovery-v1:2026-12-01", "2026-12-01T22:10:00.000Z", "2026-12-01T22:15:00.000Z", recoveredRef],
  ]) insertJob.run(id, id, "scheduled-discovery:de-bverfg:1:default", de, version, requestHash, payload, started, finished, finished, ref);
  const insertScan = ingest.db.prepare(`INSERT INTO ingest_discovery_scans_v1
    (job_id,source_key,manifest_ref,manifest_hash,observed_count,status,captured_at,updated_at) VALUES (?,?,?,?,?,'reserved',?,?)`);
  const scanHash = "b".repeat(64);
  const scanRef = (source: string) => `stages/ingest-discovery-snapshot/${source}/${scanHash}.json`;
  insertScan.run(failedId, de, scanRef(de), scanHash, 0, slot, slot);
  insertScan.run(recoveryId, de, scanRef(de), scanHash, 22, "2026-12-01T22:14:00.000Z", "2026-12-01T22:18:00.000Z");
  const raw = { put: async () => null, get: async () => null };
  for (const [source, day, count] of [[fr, slot, 8], [es, "2026-11-29T21:00:00.000Z", 71]] as const) {
    const job = await enqueueIngestStageDiscovery(ingest, raw, { sourceKey: source, now: day, trigger: "cron" });
    const finished = day.replace("21:00", "21:20");
    ingest.db.prepare("UPDATE ingest_stage_jobs SET status='succeeded',completed_at=?,result_ref=? WHERE id=?")
      .run(finished, `discovery-snapshot:${job.jobId}:${count}`, job.jobId);
    insertScan.run(job.jobId, source, scanRef(source), scanHash, count, day, finished);
  }
  const native = ingest.db.prepare("INSERT INTO ingestion_runs (id,source_key,started_at,finished_at,status,metadata) VALUES (?,?,?,?,?,?)");
  native.run("native-us", us, slot, end, "completed", JSON.stringify({ crawler: "worldcons-ingest-native-v1", idempotencyKey: `m8:crawler-daily:${slot}`, outcome: "success" }));
  native.run("wrong-owner-es", es, end, end, "completed", JSON.stringify({ outcome: "success" }));
  core.db.exec("DELETE FROM sources");
  for (const source of [de, fr, es, us]) {
    core.db.prepare("INSERT INTO sources (id,source_key,name,jurisdiction,base_url,language,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(source, source, source, "XX", "https://example.test", "en", slot, slot);
  }

  await runWithRuntimeD1Bindings({ worldcons_core: core, worldcons_ingest: ingest, worldcons_ops: ops }, async () => {
    const now = new Date(end);
    const evidence = () => getP5HealthEvidenceFromD1({ observationStart: start, observationEnd: end, now, scope: "operational", environment });
    const [deRow] = await readWatchdogDiscovery(ingest, de, start, end);
    assert.equal(deRow.created_at, slot);
    assert.equal(deRow.completed_at, "2026-12-01T22:15:00.000Z");
    assert.equal(discoveryObservedCount(deRow), 22);
    assert.equal((await evaluateWatchdog(now, environment)).sources.find(source => source.sourceKey === de)?.discoveredCount, 22);
    const report = await evidence();
    assert.equal(report.available, true);
    assert.deepEqual(Object.fromEntries(report.sources.map(source => [source.sourceKey, source.latestRunAt])),
      { [de]: slot, [fr]: slot, [es]: "2026-11-29T21:00:00.000Z", [us]: slot });
    for (const [column, prior, wrong] of [
      ["source_version", "operator-neuris-transport-recovery-v1:2026-12-01", "operator-neuris-transport-recovery-v1:2026-11-30"],
      ["source_key", de, fr], ["content_hash", requestHash, "bad-hash"],
      ["payload_ref", payload, "unrelated-payload"], ["status", "succeeded", "dead_letter"],
    ]) {
      const mutate = ingest.db.prepare(`UPDATE ingest_stage_jobs SET ${column}=? WHERE id=?`);
      mutate.run(wrong, recoveryId);
      const [row] = await readWatchdogDiscovery(ingest, de, start, end);
      assert.equal(discoveryObservedCount(row), null, column);
      assert.equal(row.coverage, "unverified");
      assert.equal((await evidence()).sources.find(source => source.sourceKey === de)?.latestRunAt, null);
      mutate.run(prior, recoveryId);
    }
    ingest.db.prepare("UPDATE ingest_stage_jobs SET status='dead_letter' WHERE source_key=?").run(fr);
    ingest.db.prepare("DELETE FROM ingest_discovery_scans_v1 WHERE source_key=?").run(es);
    const unhealthy = await evidence();
    assert.equal(unhealthy.sources.find(source => source.sourceKey === fr)?.latestRunAt, null);
    assert.equal(unhealthy.sources.find(source => source.sourceKey === es)?.latestRunAt, null);
    assert.equal(ingest.db.prepare("SELECT result_ref FROM ingest_stage_jobs WHERE id=?").get(failedId)?.result_ref, failedRef);
    ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref=? WHERE id=?").run(`neuris:website-fallback:${failedRef}`, failedId);
    ingest.db.prepare("UPDATE ingest_discovery_scans_v1 SET observed_count=2 WHERE job_id=?").run(failedId);
    const degraded = (await evaluateWatchdog(now, environment)).sources.find(source => source.sourceKey === de);
    assert.equal(degraded?.collectionState, "failed");
    assert.equal(degraded?.lastRunOutcome, "degraded");
    assert.equal(degraded?.discoveredCount, 2);
    assert.equal((await evidence()).sources.find(source => source.sourceKey === de)?.latestRunAt, null);
  });
});
