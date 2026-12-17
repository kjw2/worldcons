/**
 * Staged-ingestion Queue consumer (M2, corrected M3 semantics).
 *
 * The `worldcons-ingest` Worker owns one consumer per stage queue. A consumer:
 *
 *   1. checks the rollout gate (default OFF, production-only, allowlist-narrowed);
 *   2. validates the ID-only message against the stable contract;
 *   3. re-reads the durable job row (the source of truth) and confirms the
 *      message's idempotency identity and *fencing token* match it, so a forged,
 *      stale or superseded message can never drive or complete work;
 *   4. delegates to a registered per-stage handler.
 *
 * Correctness rules enforced here (audited M0-M2 fixes):
 * - A consumer may only complete a job while the row is still `leased` under the
 *   exact `fencingToken` in the message. A durable retry releases the attempt
 *   into indexed D1 pending work. Ack that attempt's message: the scheduled
 *   dispatcher creates a new fenced delivery when due. Retrying the obsolete
 *   physical message in parallel exhausts Queue retries before the D1 backoff.
 *   An unexplained pending delivery still retries, and no uncommitted failure
 *   is acknowledged.
 * - A missing handler is fail-closed: the job is moved to `dead_letter` with an
 *   explicit `ingest_stage.handler_missing` code (never false-completed, never
 *   silently acked while still live).
 * - A completion is acked only after the durable `completeStageAndRegisterNext`
 *   reports `completed: true`. The next stage job is only registered when a
 *   handler is actually wired for it, so the pipeline cannot fabricate a
 *   downstream job this deployment cannot process.
 */
import {
  isIngestStageQueueMessage,
  INGEST_STAGE_NEXT,
  type IngestStage,
  type IngestStageQueueMessage,
} from "../../../lib/cloudflare/ingest-stages/contracts";
import { isIngestStageEnabled, type IngestStageRolloutGate } from "../../../lib/cloudflare/ingest-stages/flags";
import { SCHEDULED_OWNER_PREFIX } from "../../../lib/cloudflare/ingest-stages/scheduled-claim";
import {
  completeStageAndRegisterNext,
} from "../../../lib/cloudflare/ingest-stages/dispatcher";
import {
  failIngestStageJob,
  getIngestStageJobById,
  type IngestStageJobRow,
} from "../../../lib/cloudflare/ingest-stages/repository";
import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";

/** A stage handler's bounded outcome. `blocked` is an explicit, terminal, non-retryable block. */
export interface IngestStageHandlerOutcome {
  status: "succeeded" | "retry" | "blocked";
  resultRef?: string | null;
  /**
   * The canonical core article id the next stage must address when this stage
   * resolved an identity different from the incoming job's `article_id` (the
   * normalize stage maps a `native:` candidate id to the real core UUID). When
   * omitted, the next job inherits the current `article_id` unchanged.
   */
  nextArticleId?: string;
  errorCode?: string;
  errorSummary?: string | null;
  retryNotBefore?: number;
  nextSourceVersion?: string;
  nextContentHash?: string;
  nextPayloadRef?: string | null;
  /**
   * When `false`, the completed stage does not register a single next-stage job.
   * A fan-out stage (discovery) uses this because it registers its own
   * per-record next jobs directly. Defaults to `true` when a handler for the
   * next stage exists.
   */
  registerNext?: boolean;
}

export interface IngestStageHandlerContext {
  env: unknown;
  ingestDb: D1RuntimeDatabase;
  coreDb: D1RuntimeDatabase;
  message: IngestStageQueueMessage;
  job: IngestStageJobRow;
  now: string;
}

export type IngestStageHandler = (
  context: IngestStageHandlerContext,
) => Promise<IngestStageHandlerOutcome>;

export type IngestStageHandlerRegistry = Partial<Record<IngestStage, IngestStageHandler>>;

/**
 * The pure Queue-batch partition, mirroring the M8 gate decision:
 * - invalid payloads retry (bounded) toward the DLQ;
 * - valid but gate-blocked messages ack without dispatch/processing;
 * - eligible messages are processed by the stage handler.
 */
export interface IngestStageQueuePartition<T> {
  eligible: T[];
  blocked: T[];
  invalid: T[];
}

export function planIngestStageBatch<T>(
  gate: IngestStageRolloutGate,
  messages: readonly T[],
  getBody: (message: T) => unknown,
): IngestStageQueuePartition<T> {
  const partition: IngestStageQueuePartition<T> = { eligible: [], blocked: [], invalid: [] };
  for (const message of messages) {
    const body = getBody(message);
    if (!isIngestStageQueueMessage(body)) {
      partition.invalid.push(message);
    } else if (isIngestStageEnabled(gate, body.stage)) {
      partition.eligible.push(message);
    } else {
      partition.blocked.push(message);
    }
  }
  return partition;
}

export interface IngestStageQueueMessageHandle {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface ConsumeIngestStageBatchDeps {
  gate: IngestStageRolloutGate;
  ingestDb: D1RuntimeDatabase;
  coreDb: D1RuntimeDatabase;
  now: string;
  handlers: IngestStageHandlerRegistry;
  env: unknown;
  invalidRetryDelaySeconds: number;
  /** Read at handler entry and final mutation; production supplies a live clock.
   * Omitting it preserves the fixed `deps.now` used by deterministic callers. */
  clock?: () => string;
  /**
   * Per-source ownership gate at the official-fetch entry stages. When supplied,
   * a discovery/crawl job whose `source_key` is not an authorized staged source
   * must be rejected (dead-lettered) before any handler runs. This is what keeps
   * the broad source-ownership split intact while an explicit single-case canary
   * remains a controlled exception: the Worker wires this to
   * `canarySourceGateAllows` with the configured staged allowlist, so a
   * non-staged country is only ever fetched when its payload carries the explicit
   * `stages/canary/` prefix. Absent = no extra narrowing (existing behaviour
   * preserved).
   */
  sourceGate?: (input: { stage: IngestStage; sourceKey: string | null; payloadRef: string | null }) => boolean;
}

export interface ConsumeIngestStageBatchResult {
  eligible: number;
  blocked: number;
  invalid: number;
  processed: number;
  completed: number;
  blockedJobs: number;
  retried: number;
  stale: number;
  ignored: number;
}

/** True when the row is in a terminal state that must never be reprocessed. */
function isTerminal(job: IngestStageJobRow): boolean {
  return job.status === "succeeded" || job.status === "dead_letter" || job.status === "cancelled";
}

/** Acknowledging this delivery is not completing the job. A durable pending
 * retry is owned by the scheduled D1 dispatcher, not by the old Queue lease. */
function releasedRetry(job: IngestStageJobRow, body: IngestStageQueueMessage): boolean {
  if (job.status !== "pending" || job.last_failure_retryable !== 1
    || !job.next_attempt_at || !Number.isFinite(Date.parse(job.next_attempt_at))
    || job.claimed_by !== null || job.claimed_attempt_id !== null || job.lease_expires_at !== null
    || !job.claimed_fencing_token || !/^[1-9]\d*$/.test(job.claimed_fencing_token)
    || !/^[1-9]\d*$/.test(body.fencingToken)) return false;
  return BigInt(job.claimed_fencing_token) >= BigInt(body.fencingToken);
}

async function deliverySettled(db: D1RuntimeDatabase, body: IngestStageQueueMessage): Promise<boolean> {
  const current = await getIngestStageJobById(db, body.jobId);
  if (!current || current.idempotency_key !== body.idempotencyKey) return false;
  if (isTerminal(current) || releasedRetry(current, body)) return true;
  return current.status === "leased" && Boolean(current.claimed_fencing_token)
    && /^[1-9]\d*$/.test(current.claimed_fencing_token!)
    && /^[1-9]\d*$/.test(body.fencingToken)
    && BigInt(current.claimed_fencing_token!) > BigInt(body.fencingToken);
}

/**
 * Consumes one stage queue batch. Malformed -> retry; gate-blocked -> ack;
 * eligible -> re-read the job and run the registered handler under the exact
 * lease. See the module header for the full ack/retry/completion contract.
 */
export async function consumeIngestStageBatch(
  batch: { queue: string; messages: ReadonlyArray<IngestStageQueueMessageHandle> },
  deps: ConsumeIngestStageBatchDeps,
): Promise<ConsumeIngestStageBatchResult> {
  const plan = planIngestStageBatch(deps.gate, batch.messages, (message) => message.body);
  for (const message of plan.invalid) message.retry({ delaySeconds: deps.invalidRetryDelaySeconds });
  for (const message of plan.blocked) message.ack();
  const result: ConsumeIngestStageBatchResult = {
    eligible: plan.eligible.length,
    blocked: plan.blocked.length,
    invalid: plan.invalid.length,
    processed: 0,
    completed: 0,
    blockedJobs: 0,
    retried: 0,
    stale: 0,
    ignored: 0,
  };
  const clock = deps.clock ?? (() => deps.now);
  const blockDelivery = async (
    message: IngestStageQueueMessageHandle,
    body: IngestStageQueueMessage,
    job: IngestStageJobRow,
    errorCode: string,
    errorSummary: string | null,
  ) => {
    const failed = await failIngestStageJob(deps.ingestDb, {
      jobId: job.id, fencingToken: body.fencingToken, stage: body.stage,
      errorCode, errorSummary, retry: false, now: clock(), clock,
    });
    if (failed?.status === "dead_letter") {
      message.ack();
      result.blockedJobs += 1;
    } else {
      // Expired or superseded owners cannot record a terminal block. Retire
      // this delivery only when durable state proves another owner settled it.
      if (await deliverySettled(deps.ingestDb, body)) message.ack();
      else message.retry();
      result.stale += 1;
    }
  };
  const consumeOne = async (message: IngestStageQueueMessageHandle) => {
    const body = message.body as IngestStageQueueMessage;
    const job = await getIngestStageJobById(deps.ingestDb, body.jobId);
    // No durable job: nothing to protect. (A previously-completed job row is
    // never deleted, so this only happens for a phantomed message.)
    if (!job) {
      message.ack();
      result.ignored += 1;
      return;
    }
    // The message must address the durable job by its own idempotency identity.
    if (job.idempotency_key !== body.idempotencyKey) {
      message.retry({ delaySeconds: deps.invalidRetryDelaySeconds });
      result.retried += 1;
      return;
    }
    if (isTerminal(job)) {
      message.ack();
      result.ignored += 1;
      return;
    }
    if (job.status !== "leased") {
      // A proven durable retry already owns the next dispatch. Without that
      // proof (e.g. a never-leased row), do not acknowledge the delivery.
      if (releasedRetry(job, body)) message.ack();
      else message.retry();
      result.stale += 1;
      return;
    }
    if (job.claimed_fencing_token !== body.fencingToken) {
      // The lease was superseded (or reclaimed) by another owner. This stale
      // delivery must not complete the job; ack it because a newer owner holds
      // the live lease and will process it.
      message.ack();
      result.stale += 1;
      return;
    }
    const now = clock();
    if (!job.lease_expires_at || !(Date.parse(job.lease_expires_at) > Date.parse(now))) {
      // A matching fence alone does not authorize work after its lease expires.
      // The scheduled dispatcher owns reclaiming this durable job.
      message.retry();
      result.stale += 1;
      return;
    }
    // Per-source ownership gate: a live job for a source that is not an
    // authorized staged source (and is not the explicit canary exception) is a
    // terminal block. It must not run a handler that would fetch/persist it.
    if (deps.sourceGate && !deps.sourceGate({ stage: job.stage, sourceKey: job.source_key, payloadRef: job.payload_ref })) {
      await blockDelivery(message, body, job, "ingest_stage.source_not_authorized",
        `Source "${job.source_key ?? "unknown"}" is not an authorized staged source and carries no canary payload.`);
      return;
    }
    const handler = deps.handlers[body.stage];
    if (!handler) {
      // Fail closed, explicitly: record a terminal block and ack. Never a
      // no-op ack that would leave a live leased job silently unresolved.
      await blockDelivery(message, body, job, "ingest_stage.handler_missing",
        `No consumer handler is registered for stage ${body.stage}.`);
      return;
    }
    let outcome: IngestStageHandlerOutcome;
    try {
      outcome = await handler({ env:deps.env, ingestDb:deps.ingestDb, coreDb:deps.coreDb, message:body, job, now });
    } catch (error) {
      // Only recognized timeouts transfer ownership to the D1 retry path.
      // A process crash or an unexpected failure still uses lease recovery.
      if (!job.claimed_by?.startsWith(SCHEDULED_OWNER_PREFIX) || !(error instanceof Error) ||
        !(error.name === "TimeoutError" || error.message === "crawler.fetch_timeout" ||
          ("code" in error && error.code === "ETIMEDOUT"))) throw error;
      outcome = { status:"retry", errorCode:"ingest_stage.transport_timeout" };
    }
    result.processed += 1;
    if (outcome.status === "succeeded") {
      const nextStage = INGEST_STAGE_NEXT[body.stage];
      const registerNext = outcome.registerNext !== false && nextStage !== null && Boolean(deps.handlers[nextStage]);
      const advanced = await completeStageAndRegisterNext({
        ingestDb: deps.ingestDb,
        jobId: job.id,
        fencingToken: body.fencingToken,
        resultRef: outcome.resultRef ?? null,
        nextArticleId: outcome.nextArticleId,
        nextSourceVersion: outcome.nextSourceVersion,
        nextContentHash: outcome.nextContentHash,
        nextPayloadRef: outcome.nextPayloadRef,
        registerNext,
        now: clock(),
        clock,
      });
      if (advanced.completed) {
        message.ack();
        result.completed += 1;
      } else {
        // A stale completion may only retire the delivery if durable state
        // proves the job is terminal or another attempt owns its continuation.
        if (await deliverySettled(deps.ingestDb, body)) {
          message.ack();
          result.ignored += 1;
        } else {
          message.retry();
          result.stale += 1;
        }
      }
      return;
    }
    if (outcome.status === "retry") {
      const failedAt = clock();
      const failed = await failIngestStageJob(deps.ingestDb, {
        jobId: job.id,
        fencingToken: body.fencingToken,
        stage: body.stage,
        errorCode: outcome.errorCode ?? "ingest_stage.handler_retry",
        errorSummary: outcome.errorSummary ?? null,
        retry: true,
        ...(outcome.retryNotBefore !== undefined
          ? { backoffSeconds: Math.max(60, Math.ceil((outcome.retryNotBefore - Date.parse(failedAt)) / 1000)) }
          : {}),
        now: failedAt,
        clock,
      });
      if (failed?.status === "pending") {
        // D1 owns the retry budget/backoff; never retry this old Queue lease.
        message.ack();
        result.retried += 1;
      } else if (failed?.status === "dead_letter") {
        message.ack();
        result.blockedJobs += 1;
      } else if (await deliverySettled(deps.ingestDb, body)) {
        message.ack();
        result.stale += 1;
      } else {
        message.retry();
        result.stale += 1;
      }
      return;
    }
    // Explicit terminal block: durably record it, then ack.
    await blockDelivery(message, body, job, outcome.errorCode ?? "ingest_stage.handler_blocked",
      outcome.errorSummary ?? null);
  };

  // Leave a crashed delivery unacknowledged, finish independent siblings and
  // surface the original error. Successfully acknowledged work stays settled.
  const failures: unknown[] = [];
  for (const message of plan.eligible) {
    try {
      await consumeOne(message);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw failures[0];
  return result;
}

/** Maps a physical queue name to its stage, or `null` when not a stage queue. */
export function stageForQueueName(queue: string, queueToStage: Readonly<Record<string, IngestStage>>): IngestStage | null {
  return queueToStage[queue] ?? null;
}
