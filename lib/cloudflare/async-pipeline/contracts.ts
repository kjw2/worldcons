export const M8_SCHEMA_VERSION = 1 as const;

export const M8_TASK_KINDS = [
  "admin-job-drain",
  "watchdog",
  "crawler-daily",
  "search-projection-sync",
  "embedding-backfill",
  "summary-drain",
  "translation-drain",
  "publication-drain",
  "admin-health",
  "analytics-retention",
] as const;

export type M8TaskKind = (typeof M8_TASK_KINDS)[number];

/**
 * Sentinel used by `M8_ENABLED_KINDS` to opt a rollout into every known kind.
 * It is intentionally not the default: an unset/empty/invalid allowlist while
 * the scheduler is enabled resolves to a closed (fail-closed) policy.
 */
export const M8_ENABLED_KINDS_ANY = "*" as const;

export const M8_WORKFLOW_INSTANCE_ID_MAX_LENGTH = 100 as const;

/**
 * Bounded retry backoff applied to schema-invalid Queue payloads. Combined with
 * the consumer's `max_retries` this drives poison messages to the DLQ without
 * hot-looping the consumer.
 */
export const M8_INVALID_RETRY_DELAY_SECONDS = 300 as const;

export interface M8TaskMessage {
  schemaVersion: typeof M8_SCHEMA_VERSION;
  kind: M8TaskKind;
  scheduledFor: string;
  idempotencyKey: string;
  trigger?: "cron";
}

export const M8_CRAWLER_CRON = "0 21 * * *";
const CRON_TASKS: Readonly<Record<string, readonly M8TaskKind[]>> = {
  "*/15 * * * *": ["admin-job-drain", "watchdog"],
  [M8_CRAWLER_CRON]: ["crawler-daily"],
  "30 1 * * *": ["embedding-backfill"],
  "30 3,9,15,21 * * *": ["translation-drain"],
  "50 3,9,15,21 * * *": ["publication-drain"],
  "17 20 * * *": ["admin-health"],
  "0 2 * * *": ["analytics-retention"],
};

const scheduledMinutesByKind = new Map<M8TaskKind, number[]>();
for (const [expression, kinds] of Object.entries(CRON_TASKS)) {
  const [minuteField, hourField] = expression.split(" ");
  const hours = hourField === "*" ? Array.from({ length: 24 }, (_, hour) => hour) : hourField.split(",").map(Number);
  const minutes = minuteField.startsWith("*/")
    ? Array.from({ length: 60 }, (_, minute) => minute).filter((minute) => minute % Number(minuteField.slice(2)) === 0)
    : [Number(minuteField)];
  for (const kind of kinds) scheduledMinutesByKind.set(kind, hours.flatMap((hour) => minutes.map((minute) => hour * 60 + minute)).sort((a, b) => b - a));
}

export const M8_SCHEDULED_KINDS = Object.freeze([...scheduledMinutesByKind.keys()]);

export function latestM8ScheduledSlot(kind: M8TaskKind, now: number) {
  const minutes = scheduledMinutesByKind.get(kind);
  if (!minutes || !Number.isFinite(now)) return null;
  const day = Math.floor(now / 86_400_000) * 86_400_000;
  const minute = minutes.find((slot) => day + slot * 60_000 <= now);
  return minute === undefined ? day - 86_400_000 + minutes[0] * 60_000 : day + minute * 60_000;
}

function scheduledMinute(scheduledTime: number) {
  const date = new Date(scheduledTime);
  if (!Number.isFinite(date.getTime())) throw new Error("m8.invalid_scheduled_time");
  date.setUTCSeconds(0, 0);
  return date.toISOString();
}

export function buildM8IdempotencyKey(kind: M8TaskKind, scheduledFor: string) {
  return `m8:${kind}:${scheduledFor}`;
}

export function buildM8TaskMessage(kind: M8TaskKind, scheduledTime: number): M8TaskMessage {
  const scheduledFor = scheduledMinute(scheduledTime);
  return {
    schemaVersion: M8_SCHEMA_VERSION,
    kind,
    scheduledFor,
    idempotencyKey: buildM8IdempotencyKey(kind, scheduledFor),
  };
}

export function messagesForM8Cron(cron: string, scheduledTime: number): M8TaskMessage[] {
  return (CRON_TASKS[cron] ?? []).map((kind) => ({ ...buildM8TaskMessage(kind, scheduledTime), trigger: "cron" }));
}

export function isM8TaskMessage(value: unknown): value is M8TaskMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<M8TaskMessage>;
  if (candidate.schemaVersion !== M8_SCHEMA_VERSION) return false;
  if (candidate.trigger !== undefined && candidate.trigger !== "cron") return false;
  if (!M8_TASK_KINDS.includes(candidate.kind as M8TaskKind)) return false;
  if (typeof candidate.scheduledFor !== "string" || !Number.isFinite(Date.parse(candidate.scheduledFor))
    || scheduledMinute(Date.parse(candidate.scheduledFor)) !== candidate.scheduledFor) {
    return false;
  }
  return candidate.idempotencyKey === buildM8IdempotencyKey(candidate.kind as M8TaskKind, candidate.scheduledFor);
}

export interface M8EnabledKindsPolicy {
  /** True only for the explicit `*` sentinel. Never implied by absence. */
  any: boolean;
  /** The concrete allowed kinds parsed from the allowlist. */
  kinds: readonly M8TaskKind[];
  /** Raw allowlist string as supplied by the environment. */
  raw: string;
  /** Config validation result; failures imply a permanently closed gate. */
  valid: boolean;
  /** Human-readable reason when `valid` is false. */
  reason?: string;
}

function m8KnownKind(value: string): value is M8TaskKind {
  return (M8_TASK_KINDS as readonly string[]).includes(value);
}

/**
 * Runtime-neutral parser for the `M8_ENABLED_KINDS` env allowlist.
 *
 * Semantics:
 * - Comma-separated, exact `M8TaskKind` values. Whitespace around entries is
 *   trimmed; empty entries are ignored.
 * - `*` (alone or as an entry) means "all known kinds" and is only honored when
 *   it is the sole non-empty entry.
 * - An absent/empty allowlist is INVALID (fail closed): enabling the scheduler
 *   must never implicitly enable every kind.
 * - Any unknown kind, or `*` mixed with explicit kinds, is INVALID.
 *
 * An invalid policy makes every gate resolve to "denied" so a misconfigured
 * rollout cannot dispatch anything.
 */
export function parseM8EnabledKinds(raw: string | undefined | null): M8EnabledKindsPolicy {
  const value = (raw ?? "").trim();
  if (value === "") {
    return { any: false, kinds: [], raw: value, valid: false, reason: "m8.enabled_kinds_empty" };
  }
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (entries.length === 0) {
    return { any: false, kinds: [], raw: value, valid: false, reason: "m8.enabled_kinds_empty" };
  }
  if (entries.includes(M8_ENABLED_KINDS_ANY)) {
    if (entries.length !== 1) {
      return {
        any: false,
        kinds: [],
        raw: value,
        valid: false,
        reason: "m8.enabled_kinds_wildcard_mixed",
      };
    }
    return { any: true, kinds: [...M8_TASK_KINDS], raw: value, valid: true };
  }
  const unknown = entries.filter((entry) => !m8KnownKind(entry));
  if (unknown.length > 0) {
    return {
      any: false,
      kinds: [],
      raw: value,
      valid: false,
      reason: `m8.enabled_kinds_unknown:${unknown.join("|")}`,
    };
  }
  const kinds = [...new Set(entries as M8TaskKind[])];
  return { any: false, kinds, raw: value, valid: true };
}

export interface M8RolloutGate {
  schedulerEnabled: boolean;
  policy: M8EnabledKindsPolicy;
}

/**
 * Combined rollout gate. The scheduler boolean is the master switch; the
 * allowlist can only narrow, never widen, what is eligible. A closed gate
 * (scheduler off, or an invalid allowlist) denies every kind.
 */
export function resolveM8RolloutGate(
  schedulerEnabled: boolean,
  enabledKinds: string | undefined | null,
): M8RolloutGate {
  return { schedulerEnabled, policy: parseM8EnabledKinds(enabledKinds) };
}

export function isM8KindEnabled(gate: M8RolloutGate, kind: M8TaskKind): boolean {
  if (!gate.schedulerEnabled || !gate.policy.valid) return false;
  return gate.policy.any || gate.policy.kinds.includes(kind);
}

export interface M8QueuePartition<T> {
  /** Schema-valid messages whose kind the gate allows; these dispatch. */
  eligible: T[];
  /** Schema-valid but gate-blocked messages; ack without dispatch. */
  blocked: T[];
  /** Schema-invalid messages; retry toward the DLQ. */
  invalid: T[];
}

/**
 * Partitions a Queue batch against the gate. The Worker uses this so the
 * ack/retry/dispatch decision is a single tested function:
 * - invalid -> retry (bounded) so poison messages reach the DLQ;
 * - blocked -> ack (no dispatch, no DLQ churn while a rollout gate is closed);
 * - eligible -> create Workflow(s) then ack.
 */
export function partitionM8QueueBatch<T>(
  gate: M8RolloutGate,
  messages: readonly T[],
  getBody: (message: T) => unknown,
): M8QueuePartition<T> {
  const partition: M8QueuePartition<T> = { eligible: [], blocked: [], invalid: [] };
  for (const message of messages) {
    const body = getBody(message);
    if (!isM8TaskMessage(body)) {
      partition.invalid.push(message);
    } else if (isM8KindEnabled(gate, body.kind)) {
      partition.eligible.push(message);
    } else {
      partition.blocked.push(message);
    }
  }
  return partition;
}

export interface M8WorkflowCreate {
  /** Deterministic, Cloudflare-safe Workflow instance id. */
  id: string;
  params: M8TaskMessage;
}

/**
 * Collapses a set of eligible messages into deterministic Workflow creates.
 *
 * Cloudflare `createBatch` is idempotent by instance id, but the identity is
 * also enforced here so duplicate Queue delivery during a consumer restart can
 * never schedule two Workflows (and therefore two GitHub side effects) for the
 * same `m8:<kind>:<minute>` identity. The first occurrence wins; ordering is the
 * inbound batch order.
 */
export function dedupeM8WorkflowCreates<T>(
  messages: readonly T[],
  getBody: (message: T) => unknown,
): M8WorkflowCreate[] {
  const byId = new Map<string, M8WorkflowCreate>();
  for (const message of messages) {
    const body = getBody(message);
    if (!isM8TaskMessage(body)) continue;
    const id = workflowInstanceId(body);
    if (!byId.has(id)) byId.set(id, { id, params: body });
  }
  return [...byId.values()];
}

export interface M8QueuePlan<T> extends M8QueuePartition<T> {
  /** Deduplicated deterministic Workflow creates for the eligible messages. */
  creates: M8WorkflowCreate[];
}

/**
 * Single tested decision function for the Queue consumer. It extends
 * `partitionM8QueueBatch` with the idempotent Workflow-create set so the
 * Worker's ack/retry/dispatch behavior and the no-duplicate guarantee are one
 * runtime-neutral contract.
 */
export function planM8QueueBatch<T>(
  gate: M8RolloutGate,
  messages: readonly T[],
  getBody: (message: T) => unknown,
): M8QueuePlan<T> {
  const partition = partitionM8QueueBatch(gate, messages, getBody);
  return { ...partition, creates: dedupeM8WorkflowCreates(partition.eligible, getBody) };
}

export function workflowInstanceId(message: M8TaskMessage) {
  return message.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, M8_WORKFLOW_INSTANCE_ID_MAX_LENGTH);
}

const M8_WORKFLOW_INSTANCE_ID_PATTERN = /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/;

/**
 * True when an id is acceptable to Cloudflare Workflows: it must start with a
 * letter/underscore, contain only `[A-Za-z0-9_-]`, and be at most 100 chars.
 * `workflowInstanceId` is deterministic, so this is a property of the mapper.
 */
export function isM8WorkflowInstanceId(id: string): boolean {
  return id.length > 0 && id.length <= M8_WORKFLOW_INSTANCE_ID_MAX_LENGTH && M8_WORKFLOW_INSTANCE_ID_PATTERN.test(id);
}

export const M8_CRON_EXPRESSIONS = Object.freeze(Object.keys(CRON_TASKS));
