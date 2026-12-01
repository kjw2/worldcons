import {
  latestM8ScheduledSlot,
  M8_SCHEDULED_KINDS,
  resolveM8RolloutGate,
  isM8KindEnabled,
  workflowInstanceId,
  type M8TaskKind,
  type M8TaskMessage,
} from "@/lib/cloudflare/async-pipeline/contracts";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";

type TerminalStatus = "success" | "failed" | "deferred";
type WorkflowStatus = "running" | TerminalStatus;
type ScheduleEnvironment = { M8_SCHEDULER_ENABLED?: string; M8_ENABLED_KINDS?: string };

export function enabledNativeWorkflowKinds(env: ScheduleEnvironment) {
  const gate = resolveM8RolloutGate(env.M8_SCHEDULER_ENABLED === "true", env.M8_ENABLED_KINDS);
  return M8_SCHEDULED_KINDS.filter((kind) => isM8KindEnabled(gate, kind));
}

export function scheduledWorkflowIdentity(message: M8TaskMessage, instanceId: string) {
  const scheduledAt = Date.parse(message.scheduledFor);
  if (message.trigger !== "cron" || latestM8ScheduledSlot(message.kind, scheduledAt) !== scheduledAt
    || instanceId !== workflowInstanceId(message)) return null;
  return { kind: message.kind, scheduledAt: message.scheduledFor, instanceId };
}

type WorkflowIdentity = NonNullable<ReturnType<typeof scheduledWorkflowIdentity>>;

async function recordNativeWorkflowRun(db: D1RuntimeDatabase, identity: WorkflowIdentity, status: WorkflowStatus) {
  const now = new Date().toISOString();
  // Runs occupy their own slots. An older run cannot overwrite a newer slot.
  // A repeated start or terminal write is idempotent, and a genuinely completed
  // retry can replace failure for the same instance.
  const statement = status === "running"
    ? db.prepare(`INSERT INTO ops_native_workflow_runs_v1 (kind,scheduled_at,instance_id,started_at,status)
        VALUES (?,?,?,?,'running') ON CONFLICT(kind,scheduled_at) DO NOTHING RETURNING instance_id`)
        .bind(identity.kind, identity.scheduledAt, identity.instanceId, now)
    : db.prepare(`UPDATE ops_native_workflow_runs_v1 SET completed_at=MAX(started_at,?),status=?
        WHERE kind=? AND scheduled_at=? AND instance_id=?
          AND (status='running' OR (status='failed' AND ?<>'failed')) RETURNING instance_id`)
        .bind(now, status, identity.kind, identity.scheduledAt, identity.instanceId, status);
  const result = await statement.all<{ instance_id: string }>();
  if (result.success === false || result.error || !Array.isArray(result.results)) throw new Error("native_workflow_heartbeat.write_failed");
  if (result.results.length === 0) {
    const existing = await db.prepare("SELECT instance_id FROM ops_native_workflow_runs_v1 WHERE kind=? AND scheduled_at=?")
      .bind(identity.kind, identity.scheduledAt).all<{ instance_id: string }>();
    if (existing.success === false || existing.error || existing.results?.[0]?.instance_id !== identity.instanceId) {
      throw new Error("native_workflow_heartbeat.instance_mismatch");
    }
  }
}

type HeartbeatCheckpoint = (name: string, run: () => Promise<void>) => Promise<unknown>;

export async function withNativeWorkflowHeartbeat<T>(
  db: D1RuntimeDatabase,
  message: M8TaskMessage,
  instanceId: string,
  checkpoint: HeartbeatCheckpoint,
  run: () => Promise<T>,
  outcome: (result: T) => TerminalStatus,
) {
  const identity = scheduledWorkflowIdentity(message, instanceId);
  if (!identity) return run();
  await checkpoint("native-heartbeat-start", () => recordNativeWorkflowRun(db, identity, "running"));
  let result: T;
  try {
    result = await run();
  } catch (error) {
    try {
      await checkpoint("native-heartbeat-exception", () => recordNativeWorkflowRun(db, identity, "failed"));
    } catch (heartbeatError) {
      console.error(JSON.stringify({ event: "native_workflow_heartbeat_failed", instanceId, error: String(heartbeatError).slice(0, 200) }));
    }
    throw error;
  }
  await checkpoint("native-heartbeat-complete", () => recordNativeWorkflowRun(db, identity, outcome(result)));
  return result;
}

function operationOutcome(value: unknown): TerminalStatus {
  if (!value || typeof value !== "object") return "success";
  const result = value as Record<string, unknown>;
  if (["failed", "degraded", "unavailable", "failing"].includes(String(result.status))
    || Number(result.failedCount ?? result.failed ?? 0) > 0) return "failed";
  return result.status === "deferred" ? "deferred" : "success";
}

export function nativeWorkflowOutcome(kind: M8TaskKind, value: unknown): TerminalStatus {
  const result = (value ?? {}) as Record<string, unknown>;
  if (kind === "crawler-daily") {
    if (result.sourceConfigValid !== true || !Array.isArray(result.crawlers)) return "failed";
    return result.crawlers.some((source) => source.status !== "completed" || source.outcome !== "success") ? "failed" : "success";
  }
  const work = [value, result.translation, result.publication, result.searchProjection, result.outbox].map(operationOutcome);
  return work.includes("failed") ? "failed" : work.includes("deferred") ? "deferred" : "success";
}

interface NativeRun {
  scheduled_at: string;
  status: WorkflowStatus;
  started_at: string;
  completed_at: string | null;
}

export interface NativeWorkflowIssue {
  kind: M8TaskKind;
  reason: "missing" | "failed" | "running-overdue" | "deferred";
  scheduledAt: string;
}

export async function readNativeWorkflowHealth(db: D1RuntimeDatabase, kinds: readonly M8TaskKind[], now: Date) {
  return Promise.all(kinds.map(async (kind) => {
    const instant = now.getTime();
    const current = latestM8ScheduledSlot(kind, instant);
    const due = latestM8ScheduledSlot(kind, instant - (kind === "watchdog" || kind === "admin-job-drain" ? 5 : 15) * 60_000);
    if (due === null || current === null) throw new Error("native_workflow_heartbeat.invalid_schedule");
    // Compare actual cron slots, including the previous day across UTC midnight.
    // Allow long-running drains to finish while still requiring each slot to start.
    const runtimeMinutes = kind === "watchdog" ? 30 : kind === "embedding-backfill" || kind === "translation-drain" ? 360 : 180;
    const overdue = latestM8ScheduledSlot(kind, instant - runtimeMinutes * 60_000)!;
    const [overdueSlot, dueSlot, currentSlot] = [overdue, due, current].map((time) => new Date(time).toISOString());
    const result = await db.prepare(`SELECT scheduled_at,status,started_at,completed_at FROM ops_native_workflow_runs_v1
      WHERE kind=? AND scheduled_at<=? ORDER BY scheduled_at DESC LIMIT ?`)
      .bind(kind, currentSlot, Math.ceil(runtimeMinutes / 15) + 2).all<NativeRun>();
    if (result.success === false || result.error || !Array.isArray(result.results)) throw new Error("native_workflow_heartbeat.read_failed");
    const rows = result.results;
    const latest = rows[0] ?? null;
    const dueRun = rows.find((row) => row.scheduled_at === dueSlot);
    const lastTerminal = rows.find((row) => row.status !== "running");
    const overdueRun = rows.find((row) => row.status === "running" && row.scheduled_at <= overdueSlot
      && (!lastTerminal || row.scheduled_at > lastTerminal.scheduled_at));
    let issue: NativeWorkflowIssue | null = null;
    if (latest?.scheduled_at === currentSlot && latest.status === "failed") {
      issue = { kind, reason: "failed", scheduledAt: currentSlot };
    } else if (!dueRun) {
      issue = { kind, reason: "missing", scheduledAt: dueSlot };
    } else if (lastTerminal && lastTerminal.scheduled_at >= dueSlot
      && (lastTerminal.status === "failed" || lastTerminal.status === "deferred")) {
      issue = { kind, reason: lastTerminal.status, scheduledAt: lastTerminal.scheduled_at };
    } else if (overdueRun) {
      issue = { kind, reason: "running-overdue", scheduledAt: overdueRun.scheduled_at };
    }
    return { kind, latest, issue };
  }));
}

export async function readNativeWorkflowIssues(db: D1RuntimeDatabase, kinds: readonly M8TaskKind[], now: Date) {
  const health = await readNativeWorkflowHealth(db, kinds, now);
  return health.flatMap(({ issue }) => issue ? [issue] : []);
}
