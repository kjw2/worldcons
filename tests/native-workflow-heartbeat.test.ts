import assert from "node:assert/strict";
import test from "node:test";
import { buildM8TaskMessage, messagesForM8Cron, latestM8ScheduledSlot, workflowInstanceId, type M8TaskMessage } from "@/lib/cloudflare/async-pipeline/contracts";
import { nativeWorkflowOutcome, readNativeWorkflowIssues, withNativeWorkflowHeartbeat } from "@/lib/cloudflare/ops-write/native-workflow-runs";
import { SqliteD1 } from "./helpers/e2e-core-fixture";

const cron = (at: string) => messagesForM8Cron("*/15 * * * *", Date.parse(at)).find((message) => message.kind === "watchdog")!;
const checkpoint = async (_name: string, run: () => Promise<void>) => run();

function track<T>(ops: SqliteD1, message: M8TaskMessage, operation: () => Promise<T>, instanceId = workflowInstanceId(message)) {
  return withNativeWorkflowHeartbeat(ops, message, instanceId, checkpoint, operation, (result) => nativeWorkflowOutcome(message.kind, result));
}

test("native Workflow start, failure and retry are recorded against the actual instance", async (t) => {
  const ops = new SqliteD1("ops");
  t.after(() => ops.close());
  const message = cron("2026-12-01T00:15:00Z");
  const rows = () => ops.rows("ops_native_workflow_runs_v1");
  await assert.rejects(track(ops, message, async () => {
    assert.equal(rows()[0].instance_id, workflowInstanceId(message));
    assert.equal(rows()[0].status, "running");
    assert.equal(rows()[0].completed_at, null);
    throw new Error("workflow exhausted its retries");
  }), /workflow exhausted/);
  const failed = rows()[0];
  assert.ok(failed.completed_at);
  assert.equal(failed.status, "failed");
  const now = new Date("2026-12-01T00:21:00Z");
  assert.deepEqual(await readNativeWorkflowIssues(ops, ["watchdog"], now), [
    { kind: "watchdog", reason: "failed", scheduledAt: message.scheduledFor },
  ]);
  await track(ops, message, async () => ({ evaluation: { ok: false } }));
  const finished = rows()[0];
  assert.equal(finished.started_at, failed.started_at);
  assert.equal(finished.status, "success");
  await assert.rejects(track(ops, message, async () => { throw new Error("late failed replay"); }), /late failed replay/);
  assert.deepEqual(rows(), [finished]);
  assert.deepEqual(await readNativeWorkflowIssues(ops, ["watchdog"], now), []);
});

test("a late completion cannot cover a later failure or a missing slot", async (t) => {
  const ops = new SqliteD1("ops");
  t.after(() => ops.close());
  const older = cron("2026-12-01T00:00:00Z");
  const newer = cron("2026-12-01T00:15:00Z");
  let finish!: () => void;
  let notifyStarted!: () => void;
  const released = new Promise<void>((resolve) => { finish = resolve; });
  const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
  const running = track(ops, older, async () => { notifyStarted(); await released; });
  await started;
  await assert.rejects(track(ops, newer, async () => { throw new Error("newer failed"); }), /newer failed/);
  finish();
  await running;
  assert.equal((await readNativeWorkflowIssues(ops, ["watchdog"], new Date("2026-12-01T00:29:00Z")))[0].reason, "failed");
  assert.deepEqual(await readNativeWorkflowIssues(ops, ["watchdog"], new Date("2026-12-01T00:35:00Z")), [
    { kind: "watchdog", reason: "missing", scheduledAt: "2026-12-01T00:30:00.000Z" },
  ]);
});

test("cadence comes from UTC cron, and legacy and on-demand work do not satisfy a native slot", async (t) => {
  const ops = new SqliteD1("ops");
  t.after(() => ops.close());
  const now = new Date("2026-12-01T03:47:00Z");
  const slot = (kind: M8TaskMessage["kind"]) => new Date(latestM8ScheduledSlot(kind, now.getTime())!).toISOString();
  assert.equal(slot("crawler-daily"), "2026-11-30T21:00:00.000Z");
  assert.equal(slot("embedding-backfill"), "2026-12-01T01:30:00.000Z");
  assert.equal(slot("translation-drain"), "2026-12-01T03:30:00.000Z");
  assert.equal(slot("publication-drain"), "2026-11-30T21:50:00.000Z");
  assert.equal(slot("watchdog"), "2026-12-01T03:45:00.000Z");
  assert.equal(latestM8ScheduledSlot("search-projection-sync", now.getTime()), null);
  const legacy = ops.db.prepare("INSERT INTO ops_workflow_heartbeats (workflow_key,last_started_at,last_completed_at,last_status,run_id,updated_at) VALUES (?,?,?,'success','old-github',?)");
  legacy.run("catalog_backfill", now.toISOString(), now.toISOString(), now.toISOString());
  legacy.run("watchdog", now.toISOString(), now.toISOString(), now.toISOString());
  await track(ops, buildM8TaskMessage("watchdog", Date.parse(slot("watchdog"))), async () => ({}));
  await track(ops, cron(slot("watchdog")), async () => ({}), "manual-instance");
  assert.equal(ops.rows("ops_native_workflow_runs_v1").length, 0);
  assert.equal(ops.rows("ops_workflow_heartbeats").length, 2);
  assert.deepEqual(await readNativeWorkflowIssues(ops, ["watchdog"], now), [
    { kind: "watchdog", reason: "missing", scheduledAt: "2026-12-01T03:30:00.000Z" },
  ]);
  assert.equal(nativeWorkflowOutcome("publication-drain", { publication: { status: "degraded" } }), "failed");
  assert.equal(nativeWorkflowOutcome("embedding-backfill", { status: "deferred" }), "deferred");
  assert.equal(nativeWorkflowOutcome("crawler-daily", { sourceConfigValid: true, crawlers: [{ status: "completed", outcome: "success", discoveredCount: 0 }] }), "success");
});

test("a failed completion checkpoint leaves a visible running heartbeat until it can be retried", async (t) => {
  const ops = new SqliteD1("ops");
  t.after(() => ops.close());
  const message = cron("2026-12-01T00:00:00Z");
  const checkpoints = new Set<string>();
  let rejectCompletion = true;
  let effects = 0;
  const run = () => withNativeWorkflowHeartbeat(ops, message, workflowInstanceId(message), async (name, effect) => {
    if (checkpoints.has(name)) return;
    if (name === "native-heartbeat-complete" && rejectCompletion) throw new Error("heartbeat write unavailable");
    await effect();
    checkpoints.add(name);
  }, async () => {
    if (checkpoints.has("workflow-work")) return;
    effects++;
    checkpoints.add("workflow-work");
  }, () => "success");
  await assert.rejects(run(), /heartbeat write unavailable/);
  const row = ops.rows("ops_native_workflow_runs_v1")[0];
  assert.equal(row.status, "running");
  ops.db.prepare("INSERT INTO ops_native_workflow_runs_v1 (kind,scheduled_at,instance_id,started_at,status) VALUES (?,?,?,?,?)")
    .run("watchdog", "2026-12-01T00:30:00.000Z", "newer-running", "2026-12-01T00:30:00.000Z", "running");
  const issues = await readNativeWorkflowIssues(ops, ["watchdog"], new Date("2026-12-01T00:36:00Z"));
  assert.equal(issues[0].reason, "running-overdue");
  rejectCompletion = false;
  await run();
  const completed = ops.rows("ops_native_workflow_runs_v1")[0];
  assert.equal(completed.status, "success");
  assert.equal(completed.started_at, row.started_at);
  assert.equal(effects, 1);
});
