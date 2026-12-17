/**
 * Durable staged-ingestion repository (M0/M1).
 *
 * All reads/writes here are against `worldcons_ingest` (the source of truth for
 * stage jobs) using the runtime-safe `D1RuntimeDatabase` seam, so the same code
 * runs in the Worker, scripts and tests. Nothing imports Node builtins.
 *
 * Concurrency contract:
 * - claims are an *indexed* bounded SELECT (`stage,status,next_attempt_at,...`)
 *   followed by a *conditional* UPDATE that only transitions a row still in a
 *   claimable state. The UPDATE's `meta.changes` is the arbiter, so two
 *   dispatchers racing on one row can never both claim it.
 * - a claim stamps a `fencing_token`; every completion/advance requires the
 *   matching token, so a stale worker whose lease expired cannot complete work.
 */
import type { D1RuntimeDatabase, D1RuntimePreparedStatement } from "@/lib/cloudflare/d1/runtime-binding";
import { SCHEDULED_OWNER_PREFIX, scheduledClaimPolicy, stampScheduledClaim, type ScheduledStagePolicy } from "./scheduled-claim";
import { scheduledRetryPolicy, STAGE_RETRY_WINDOW_EXHAUSTED } from "./retry-policy";
import {
  buildIngestStageIdempotencyKey,
  ingestStageQueueMessageId,
  INGEST_STAGE_MAX_ATTEMPTS,
  type IngestStage,
  type IngestStageJobStatus,
} from "./contracts";

export interface IngestStageJobRow {
  id: string;
  idempotency_key: string;
  stage: IngestStage;
  article_id: string;
  source_key: string | null;
  source_version: string;
  content_hash: string;
  status: IngestStageJobStatus;
  priority: number;
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | null;
  claimed_by: string | null;
  claimed_attempt_id: string | null;
  claimed_fencing_token: string | null;
  lease_expires_at: string | null;
  last_error_code: string | null;
  last_error_summary: string | null;
  /** 1 = the last failure was transient/retryable, 0 = explicit terminal block, NULL = legacy row. */
  last_failure_retryable: number | null;
  payload_ref: string | null;
  result_ref: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

function ensureRows<T>(result: { success?: boolean; error?: string | null; results?: T[] }): T[] {
  if (result.success === false || result.error) throw new Error("ingest_stage.query_failed");
  return result.results ?? [];
}

function ensureWrite(result: { success?: boolean; error?: string | null; meta?: Record<string, unknown> }): number {
  if (result.success === false || result.error) throw new Error("ingest_stage.write_failed");
  const changes = result.meta?.changes;
  return typeof changes === "number" ? changes : 0;
}

function run(statement: D1RuntimePreparedStatement): Promise<{ success?: boolean; error?: string | null; meta?: Record<string, unknown> }> {
  if (!statement.run) throw new Error("ingest_stage.write_unavailable");
  return statement.run();
}

export function newIngestStageId(): string {
  return crypto.randomUUID();
}

export interface RegisterIngestStageJobInput {
  stage: IngestStage;
  articleId: string;
  sourceKey?: string | null;
  sourceVersion: string;
  contentHash: string;
  priority?: number;
  payloadRef?: string | null;
  now: string;
}

/**
 * Registers a job for `(articleId, stage, sourceVersion, contentHash)`.
 *
 * Idempotent by `unique(idempotency_key)`: a duplicate registration returns the
 * existing row unchanged, so registration is safe to replay from any discovery
 * or previous-stage producer.
 */
export async function registerIngestStageJob(
  db: D1RuntimeDatabase,
  input: RegisterIngestStageJobInput,
): Promise<{ job: IngestStageJobRow; created: boolean }> {
  const idempotencyKey = buildIngestStageIdempotencyKey({
    articleId: input.articleId,
    stage: input.stage,
    sourceVersion: input.sourceVersion,
    contentHash: input.contentHash,
  });
  const existing = await getIngestStageJobByIdempotencyKey(db, idempotencyKey);
  if (existing) return { job: existing, created: false };
  const id = newIngestStageId();
  await run(
    db
      .prepare(
        `INSERT INTO ingest_stage_jobs
          (id, idempotency_key, stage, article_id, source_key, source_version, content_hash, status, priority, attempt_count, max_attempts, next_attempt_at, payload_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?, ?, ?, ?, ?)
         ON CONFLICT(idempotency_key) DO NOTHING`,
      )
      .bind(
        id,
        idempotencyKey,
        input.stage,
        input.articleId,
        input.sourceKey ?? null,
        input.sourceVersion,
        input.contentHash,
        input.priority ?? 0,
        INGEST_STAGE_MAX_ATTEMPTS,
        input.now,
        input.payloadRef ?? null,
        input.now,
        input.now,
      ),
  );
  const job = await getIngestStageJobByIdempotencyKey(db, idempotencyKey);
  if (!job) throw new Error("ingest_stage.register_failed");
  return { job, created: job.id === id };
}

export async function getIngestStageJobById(db: D1RuntimeDatabase, id: string): Promise<IngestStageJobRow | null> {
  const rows = ensureRows(
    await db.prepare(`SELECT * FROM ingest_stage_jobs WHERE id = ? LIMIT 1`).bind(id).all<IngestStageJobRow>(),
  );
  return rows[0] ?? null;
}

export async function getIngestStageJobByIdempotencyKey(
  db: D1RuntimeDatabase,
  idempotencyKey: string,
): Promise<IngestStageJobRow | null> {
  const rows = ensureRows(
    await db
      .prepare(`SELECT * FROM ingest_stage_jobs WHERE idempotency_key = ? LIMIT 1`)
      .bind(idempotencyKey)
      .all<IngestStageJobRow>(),
  );
  return rows[0] ?? null;
}

async function retryDeadline(db: D1RuntimeDatabase, job: IngestStageJobRow) {
  const messageId = await ingestStageQueueMessageId({stage: job.stage, idempotencyKey: job.idempotency_key});
  const [outbox] = ensureRows(await db.prepare(
    "SELECT created_at FROM ingest_stage_dispatch_outbox WHERE message_id=? AND job_id=?",
  ).bind(messageId,job.id).all<{created_at:string}>());
  let anchor = outbox?.created_at ?? job.created_at;
  // Only a recorded operator decision can start a new window. Re-observation
  // through discovery and ordinary retries retain the original deadline.
  if (job.max_attempts > INGEST_STAGE_MAX_ATTEMPTS) {
    const [grant] = ensureRows(await db.prepare(
      `SELECT created_at FROM ingest_stage_redrive_records WHERE job_id=? AND outcome='redriven'
       AND operator_id NOT LIKE 'discovery-reservation:%' ORDER BY created_at DESC LIMIT 1`,
    ).bind(job.id).all<{created_at:string}>());
    if (grant && grant.created_at > anchor) anchor = grant.created_at;
  }
  const start=Date.parse(anchor);
  return Number.isFinite(start) ? start + scheduledRetryPolicy(job.stage,job.attempt_count).windowMs : 0;
}

export interface ClaimIngestStageJobsInput {
  stage: IngestStage;
  workerId: string;
  limit: number;
  leaseSeconds: number;
  now: string;
  /**
   * Optional bounded single-job claim. When set the SELECT is narrowed to exactly
   * this job id (still stage-scoped and claimable-only), so an operator canary can
   * lease one specific job without touching any other work.
   */
  jobId?: string;
  /** Production CONSTIT lane only: do not consume fetch attempts during the
   * shared PISTE cooldown. Other sources and downstream stages remain due. */
  respectFranceApiCooldown?: boolean;
  scheduled?: ScheduledStagePolicy;
}

/**
 * Claims up to `limit` claimable jobs for a stage.
 *
 * The SELECT is bounded (`LIMIT`) and driven by `ingest_stage_jobs_claim_idx`,
 * matching freshly `pending` rows or `leased` rows whose lease has expired. Each
 * candidate is then conditionally transitioned; a row already taken by another
 * dispatcher yields `changes = 0` and is skipped, so the claimed set never
 * contains two dispatchers' overlapping work.
 */
export async function claimIngestStageJobs(
  db: D1RuntimeDatabase,
  input: ClaimIngestStageJobsInput,
): Promise<IngestStageJobRow[]> {
  const bounded = input.scheduled ? 1 : Math.max(1, Math.min(100, Math.trunc(input.limit)));
  const scheduled = scheduledClaimPolicy(input.stage, input.now, input.scheduled);
  // An optional explicit job id narrows the bound to exactly one row. It is
  // still gated by the same stage/claimable predicates, so it can never reach a
  // different stage or a job another owner legitimately holds.
  const jobFilter = input.jobId ? " AND id = ?" : "";
  const franceGate = input.respectFranceApiCooldown && (input.stage === "discovery" || input.stage === "crawl");
  // The existing pre-upgrade retry row has no durable provider cooldown.
  // Apply the same conservative one-hour minimum to recent exact legacy
  // provider rate/auth rejections across the France fetch lane.
  // No index on the legacy error/time columns. On fast ticks a larger
  // population must wait for the complete quarter-hour check, never infer
  // that there was no rejection from an incomplete sample.
  const legacyGate = input.scheduled?.freshOnly
    ? `(SELECT COUNT(*) <= 512 AND COUNT(*) FILTER (
        WHERE source_key='fr-conseil-constitutionnel'
          AND last_error_summary IN ('legifrance.http_429','legifrance.http_401','legifrance.http_403')
          AND updated_at>?) = 0
        FROM (SELECT source_key,last_error_summary,updated_at
          FROM ingest_stage_jobs INDEXED BY ingest_stage_jobs_claim_idx
          WHERE stage IN ('discovery','crawl') AND status IN ('pending','dead_letter') LIMIT 513))`
    : `NOT EXISTS (SELECT 1 FROM ingest_stage_jobs AS legacy
        WHERE legacy.source_key='fr-conseil-constitutionnel' AND legacy.stage IN ('discovery','crawl')
          AND legacy.status IN ('pending','dead_letter')
          AND legacy.last_error_summary IN ('legifrance.http_429','legifrance.http_401','legifrance.http_403') AND legacy.updated_at>?)`;
  const cooldownFilter = franceGate ? ` AND (source_key IS NOT 'fr-conseil-constitutionnel' OR (
    NOT EXISTS (SELECT 1 FROM source_request_governor_states WHERE source_key='legifrance-constit-api-v1' AND next_request_not_before>?)
    AND ${legacyGate}
  ))` : "";
  const cooldownArgs = franceGate ? [input.now, new Date(Date.parse(input.now)-3600000).toISOString()] : [];
  // Bound work before filtering/sorting on minute ticks. The quarter-hour pass
  // still sees the whole due set, including sources beyond a blocked window.
  const candidates = input.scheduled?.freshOnly
    ? `(SELECT * FROM ingest_stage_jobs INDEXED BY ingest_stage_jobs_claim_idx
          WHERE stage=? AND status='pending' AND next_attempt_at<=?
          ORDER BY next_attempt_at, priority, created_at LIMIT 128) AS ingest_stage_jobs`
    : "ingest_stage_jobs";
  const claimable = ensureRows(
    await db
      .prepare(
        // Explicit status membership lets the reconciliation plan seek both
        // leading index columns instead of walking the entire stage history.
        `SELECT * FROM ${candidates}
          WHERE stage = ? AND status IN ('pending','leased')
            AND (status = 'pending' OR lease_expires_at <= ?)
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)${jobFilter}${scheduled.filter}${cooldownFilter}
          ORDER BY ${scheduled.order} priority DESC, next_attempt_at ASC, created_at ASC
          LIMIT ?`,
      )
      .bind(...(input.scheduled?.freshOnly ? [input.stage, input.now] : []),
        input.stage, input.now, input.now, ...(input.jobId ? [input.jobId] : []),
        ...scheduled.args, ...cooldownArgs, ...scheduled.orderArgs, bounded)
      .all<IngestStageJobRow>(),
  );
  const leased: IngestStageJobRow[] = [];
  for (const candidate of claimable) {
    // A consumer may have crashed without recording failIngestStageJob. Its
    // expired lease is still claimable, but a job at its attempt budget must
    // not be re-leased forever (potentially repeating paid translation work).
    // Terminalize it conditionally and retain the diagnostic in D1.
    const deadline = input.scheduled && candidate.attempt_count > 0
      ? await retryDeadline(db,candidate) : Infinity;
    const expired = Date.parse(input.now) >= deadline;
    if (expired || candidate.attempt_count >= candidate.max_attempts) {
      const reason = expired ? STAGE_RETRY_WINDOW_EXHAUSTED : "ingest_stage.lease_attempts_exhausted";
      const changes = ensureWrite(
        await run(
          db.prepare(
            `UPDATE ingest_stage_jobs
                SET status = 'dead_letter',
                    claimed_by = NULL, claimed_attempt_id = NULL,
                    lease_expires_at = NULL, next_attempt_at = NULL,
                    last_error_code = ?, last_error_summary = ?, last_failure_retryable = 0,
                    completed_at = ?, updated_at = ?
              WHERE id = ? AND claimed_fencing_token IS ?
                AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
                AND attempt_count = ? AND max_attempts = ? AND updated_at = ?
                AND (status = 'pending'
                  OR (status = 'leased' AND lease_expires_at <= ?))`,
          ).bind(reason, expired ? "Recovery deadline elapsed. Last failure: " + (candidate.last_error_code ?? "lease_expired")
            : "Lease expired after the maximum number of attempts.",
            input.now, input.now, candidate.id, candidate.claimed_fencing_token, input.now,
            candidate.attempt_count, candidate.max_attempts, candidate.updated_at,input.now),
        ),
      );
      if (changes === 1) {
        await appendIngestStageEvent(db, {
          jobId: candidate.id,
          stage: input.stage,
          eventType: "job_dead_lettered",
          fencingToken: candidate.claimed_fencing_token,
          safeDetails: { errorCode: reason, reason, attemptCount: candidate.attempt_count, previousError: candidate.last_error_code },
          occurredAt: input.now,
        });
      }
      continue;
    }
    const attemptId = newIngestStageId();
    const fencingToken = String(candidate.attempt_count + 1);
    const leaseExpiresAt = new Date(Math.min(deadline,Date.parse(input.now) + input.leaseSeconds * 1000)).toISOString();
    // First attempts have no dispatch history. Check that invariant by the
    // unique message index for just the winner, so a backlog of terminal
    // outboxes cannot turn a minute tick into a scan. Recovery owns all replays.
    const firstMessageId = input.scheduled?.freshOnly
      ? await ingestStageQueueMessageId({ stage: input.stage, idempotencyKey: candidate.idempotency_key })
      : undefined;
    const claim = db.prepare(
      `UPDATE ingest_stage_jobs
          SET status = 'leased', claimed_by = ?, claimed_attempt_id = ?, claimed_fencing_token = ?,
              lease_expires_at = ?, attempt_count = attempt_count + 1, updated_at = ?
        WHERE id = ? AND stage = ? AND attempt_count = ? AND attempt_count < max_attempts
          AND claimed_fencing_token IS ?
          AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
          AND (status = 'pending' OR (status = 'leased' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))
          ${scheduled.filter}${cooldownFilter}
          ${firstMessageId ? "AND NOT EXISTS (SELECT 1 FROM ingest_stage_dispatch_outbox WHERE message_id=?)" : ""}`,
    ).bind(
      input.workerId, attemptId, fencingToken, leaseExpiresAt, input.now,
      candidate.id, input.stage, candidate.attempt_count, candidate.claimed_fencing_token,
      input.now, input.now, ...scheduled.args, ...cooldownArgs, ...(firstMessageId ? [firstMessageId] : []),
    );
    let changes: number;
    if (input.scheduled) {
      if (!db.batch) throw Error("ingest_stage.atomic_batch_required");
      const [leasedRow, stamp] = await db.batch([
        claim, stampScheduledClaim(db, input.stage, input.now, candidate.id, attemptId),
      ]);
      changes = ensureWrite(leasedRow);
      if (ensureWrite(stamp) !== changes) throw Error("ingest_stage.pacing_write_failed");
    } else {
      changes = ensureWrite(await run(claim));
    }
    if (changes !== 1) continue;
    leased.push({
      ...candidate,
      status: "leased",
      claimed_by: input.workerId,
      claimed_attempt_id: attemptId,
      claimed_fencing_token: fencingToken,
      lease_expires_at: leaseExpiresAt,
      attempt_count: candidate.attempt_count + 1,
      updated_at: input.now,
    });
    await appendIngestStageEvent(db, {
      jobId: candidate.id,
      attemptId,
      stage: input.stage,
      eventType: "job_leased",
      fencingToken,
      occurredAt: input.now,
    });
  }
  return leased;
}

export interface CompleteIngestStageJobInput {
  jobId: string;
  fencingToken: string;
  stage: IngestStage;
  resultRef?: string | null;
  now: string;
  clock?: () => string;
}

/**
 * Marks a leased job succeeded. Requires the matching fencing token so a worker
 * whose lease expired cannot complete the job.
 */
export async function completeIngestStageJob(
  db: D1RuntimeDatabase,
  input: CompleteIngestStageJobInput,
): Promise<boolean> {
  const now = input.clock?.() ?? input.now;
  const changes = ensureWrite(
    await run(
      db
        .prepare(
          `UPDATE ingest_stage_jobs
              SET status = 'succeeded',
                  result_ref = ?,
                  lease_expires_at = NULL,
                  completed_at = ?,
                  updated_at = ?
            WHERE id = ?
              AND status = 'leased'
              AND claimed_fencing_token = ?
              AND lease_expires_at > ?`,
        )
        .bind(input.resultRef ?? null, now, now, input.jobId, input.fencingToken, now),
    ),
  );
  if (changes === 1) {
    await appendIngestStageEvent(db, {
      jobId: input.jobId,
      stage: input.stage,
      eventType: "job_succeeded",
      fencingToken: input.fencingToken,
      occurredAt: now,
    });
  }
  return changes === 1;
}

export interface FailIngestStageJobInput {
  jobId: string;
  fencingToken: string;
  stage: IngestStage;
  errorCode: string;
  errorSummary?: string | null;
  retry: boolean;
  backoffSeconds?: number;
  now: string;
  /** Re-read after the durable job lookup, immediately before the fenced write. */
  clock?: () => string;
}

/**
 * Fails a leased job. A retryable failure returns it to `pending` with a bounded
 * `next_attempt_at`; a terminal failure (or one that exhausted `max_attempts`)
 * moves it to `dead_letter`. Returns the resulting status, or `null` when the
 * fencing token no longer owns the job.
 */
export async function failIngestStageJob(
  db: D1RuntimeDatabase,
  input: FailIngestStageJobInput,
): Promise<{ status: IngestStageJobStatus; attemptCount: number } | null> {
  const job = await getIngestStageJobById(db, input.jobId);
  const scheduled = job?.claimed_by?.startsWith(SCHEDULED_OWNER_PREFIX);
  const deadline = job && scheduled && input.retry ? await retryDeadline(db,job) : Infinity;
  const now = input.clock?.() ?? input.now;
  if (!job || job.claimed_fencing_token !== input.fencingToken || job.status !== "leased"
    || !job.lease_expires_at || !(Date.parse(job.lease_expires_at) > Date.parse(now))) return null;
  const exhausted = job.attempt_count >= job.max_attempts;
  const floor = scheduled ? scheduledRetryPolicy(job.stage,job.attempt_count).delaySeconds : 0;
  const delay = Math.max(floor,input.backoffSeconds ?? 60);
  const due = Date.parse(now) + delay * 1000;
  const expired = input.retry && (!Number.isFinite(due) || due >= deadline || due > Date.UTC(9999,11,31));
  const deadLetter = !input.retry || exhausted || expired;
  const nextAttemptAt = deadLetter ? null : new Date(due).toISOString();
  const code = expired ? STAGE_RETRY_WINDOW_EXHAUSTED : input.errorCode;
  const status: IngestStageJobStatus = deadLetter ? "dead_letter" : "pending";
  const changes = ensureWrite(
    await run(
      db
        .prepare(
          `UPDATE ingest_stage_jobs
              SET status = ?,
                  next_attempt_at = ?,
                  lease_expires_at = NULL,
                  claimed_by = NULL,
                  claimed_attempt_id = NULL,
                  last_error_code = ?,
                  last_error_summary = ?,
                  last_failure_retryable = ?,
                  completed_at = ?,
                  updated_at = ?
            WHERE id = ?
              AND status = 'leased'
              AND claimed_fencing_token = ?
              AND lease_expires_at > ?`,
        )
        .bind(
          status,
          nextAttemptAt,
          code,
          expired ? ("No retry within deadline. Last failure: " + input.errorCode).slice(0,500) : input.errorSummary ?? null,
          input.retry && !expired ? 1 : 0,
          deadLetter ? now : null,
          now,
          input.jobId,
          input.fencingToken,
          now,
        ),
    ),
  );
  if (changes !== 1) return null;
  await appendIngestStageEvent(db, {
    jobId: input.jobId,
    stage: input.stage,
    eventType: deadLetter ? "job_dead_lettered" : "job_retry_scheduled",
    fencingToken: input.fencingToken,
    safeDetails: { errorCode: code, attemptCount: job.attempt_count, nextAttemptAt,
      ...(expired ? { previousError: input.errorCode } : {}) },
    occurredAt: now,
  });
  return { status, attemptCount: job.attempt_count };
}

export interface AppendIngestStageEventInput {
  jobId: string;
  stage: IngestStage;
  eventType: string;
  attemptId?: string | null;
  fencingToken?: string | null;
  safeDetails?: Record<string, unknown>;
  occurredAt: string;
}

/** Appends an append-only job event; diagnostics only, never authority. */
export async function appendIngestStageEvent(
  db: D1RuntimeDatabase,
  input: AppendIngestStageEventInput,
): Promise<void> {
  await run(
    db
      .prepare(
        `INSERT INTO ingest_stage_job_events
          (id, job_id, attempt_id, event_type, stage, fencing_token, safe_details, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newIngestStageId(),
        input.jobId,
        input.attemptId ?? null,
        input.eventType,
        input.stage,
        input.fencingToken ?? null,
        JSON.stringify(input.safeDetails ?? {}),
        input.occurredAt,
      ),
  );
}
