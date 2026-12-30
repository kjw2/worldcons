import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import type { IngestStage } from "./contracts";

export interface ScheduledStagePolicy {
  /** Fast ticks may only start new work. Recovery retains the quarter-hour cadence. */
  freshOnly: boolean;
  sources: readonly string[];
}

/** One covering range seek per enabled stage, including when all work is future-dated.
 * Registrations always set next_attempt_at. NULL (redrive) belongs to reconciliation. */
export async function duePendingStages(db: D1RuntimeDatabase, stages: readonly IngestStage[], now: string) {
  if (!stages.length) return [];
  const result = await db.prepare(`WITH enabled(name) AS (VALUES ${stages.map(() => "(?)").join(",")})
    SELECT name FROM enabled WHERE EXISTS (
      SELECT 1 FROM ingest_stage_jobs INDEXED BY ingest_stage_jobs_claim_idx
      WHERE stage=name AND status='pending' AND next_attempt_at<=?
    )`).bind(...stages, now).all<{ name: IngestStage }>();
  if (!result.success || !result.results) throw Error("ingest_stage.preflight_failed");
  return result.results.map(row => row.name);
}

/** A single indexed preflight for the recovery tick. Include manual redrives
 * and expired leases. The authoritative claim still checks all fences, source
 * restrictions and cooldowns. A failed preflight falls back to the full pass. */
export async function dueRecoveryStages(db: D1RuntimeDatabase, stages: readonly IngestStage[], now: string) {
  if (!stages.length) return [];
  try {
    const result = await db.prepare(`WITH enabled(name) AS (VALUES ${stages.map(() => "(?)").join(",")})
      SELECT name FROM enabled WHERE EXISTS (
        SELECT 1 FROM ingest_stage_jobs INDEXED BY ingest_stage_jobs_claim_idx
        WHERE stage=name AND status='pending' AND next_attempt_at<=?
      ) OR EXISTS (
        SELECT 1 FROM ingest_stage_jobs INDEXED BY ingest_stage_jobs_claim_idx
        WHERE stage=name AND status='pending' AND next_attempt_at IS NULL
      ) OR EXISTS (
        SELECT 1 FROM ingest_stage_jobs INDEXED BY ingest_stage_jobs_claim_idx
        WHERE stage=name AND status='leased' AND lease_expires_at<=?
          AND (next_attempt_at IS NULL OR next_attempt_at<=?)
      )`).bind(...stages, now, now, now).all<{name: IngestStage}>();
    if (result.success && !result.error && Array.isArray(result.results)
        && result.results.every(row => stages.includes(row.name))) {
      const due = new Set(result.results.map(row => row.name));
      return stages.filter(stage => due.has(stage));
    }
  } catch { /* preserve the established recovery path */ }
  return [...stages];
}

export const STAGE_PACING_PREFIX = "ingest-stage-dispatch-v1:";
export const FETCH_STAGE_PREFIX = "ingest-stage-fetch-v1:";
export const TRANSLATE_STAGE_GOVERNOR = "ingest-stage-summary-v1";
export const SCHEDULED_OWNER_PREFIX = "worldcons-ingest:";

/** Both the candidate read and the conditional write use this predicate.
 * Concurrent schedulers selecting DIFFERENT jobs must still compete for one slot.
 * The source keys in this table are separate from the providers' own permits. */
export function scheduledClaimPolicy(stage: IngestStage, now: string, policy?: ScheduledStagePolicy) {
  if (!policy) return { filter: "", args: [], order: "", orderArgs: [] };
  if (!policy.sources.length) throw Error("ingest_stage.no_scheduled_sources");
  const fetch = stage === "discovery" || stage === "crawl";
  const other = stage === "discovery" ? "crawl" : "discovery";
  const prefix = STAGE_PACING_PREFIX + stage + ":";
  const keys = policy.sources.map(source => prefix + source);
  if (stage === "translate") keys.push(TRANSLATE_STAGE_GOVERNOR);
  // Correlate permit reads with the three sources, not every row in a burst.
  const ready = fetch ? `WITH sources(src) AS (VALUES ${policy.sources.map(() => "(?)").join(",")})
    SELECT src FROM sources WHERE NOT EXISTS (
      SELECT 1 FROM ingest_stage_jobs AS other INDEXED BY ingest_stage_jobs_lease_idx
      WHERE other.status='leased' AND other.lease_expires_at>? AND other.stage=? AND other.source_key=src)
    AND NOT EXISTS (SELECT 1 FROM source_request_governor_states AS g
      WHERE g.source_key IN (src, ? || src, ? || src,
        CASE src WHEN 'de-bverfg' THEN 'bverfg-neuris-private-v1' END)
        AND g.next_request_not_before>?)
    AND NOT EXISTS (SELECT 1 FROM source_request_permits AS p
      WHERE p.source_key=src AND p.lease_expires_at>? AND p.released_at IS NULL)`
    : policy.sources.map(() => "?").join(",");
  const filter = `
    AND source_key IN (${ready})
    AND COALESCE(payload_ref,'') NOT LIKE 'stages/canary/%'
    ${policy.freshOnly ? `AND status='pending' AND attempt_count=0 AND claimed_fencing_token IS NULL
      AND next_attempt_at IS NOT NULL
      ${stage === "discovery" ? "AND article_id LIKE 'scheduled-discovery:%'" : ""}` : ""}
    AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs AS busy INDEXED BY ingest_stage_jobs_lease_idx
      WHERE busy.status='leased' AND busy.lease_expires_at>? AND busy.stage=?)
    AND NOT EXISTS (SELECT 1 FROM source_request_governor_states
      WHERE source_key IN (${keys.map(() => "?").join(",")}) AND next_request_not_before>?)
    ${policy.freshOnly ? "" : `AND id NOT IN (SELECT job_id FROM ingest_stage_dispatch_outbox
      WHERE status='failed' AND next_attempt_at IS NULL AND dead_lettered_at IS NOT NULL
      UNION ALL SELECT job_id FROM ingest_stage_dispatch_outbox WHERE status='failed' AND next_attempt_at>?)`}`;
  return {
    filter,
    args: [...policy.sources,
      ...(fetch ? [now, other, STAGE_PACING_PREFIX + other + ":", FETCH_STAGE_PREFIX, now, now] : []),
      now, stage, ...keys, now, ...(policy.freshOnly ? [] : [now])],
    // Rotate sources first. Within a source, an older due retry or expired
    // lease precedes a newly failed higher-priority job. Fresh work still
    // uses the normal priority order, including on quarter-hour ticks.
    order: `${policy.freshOnly ? "" : "(attempt_count>0) DESC,"}
      (SELECT last_request_started_at FROM source_request_governor_states AS g
        WHERE g.source_key=? || ingest_stage_jobs.source_key) ASC,
      ${policy.freshOnly ? "" : "CASE WHEN attempt_count>0 THEN COALESCE(lease_expires_at,next_attempt_at,updated_at) END ASC,"}`,
    orderArgs: [prefix],
  };
}

/** Written in the claim transaction, only for the winner. A busy or delayed
 * consumer also occupies the stage until its job settles or its lease expires. */
export function stampScheduledClaim(db: D1RuntimeDatabase, stage: IngestStage, now: string, id: string, attempt: string) {
  const at = Date.parse(now);
  const local = stage === "normalize" || stage === "public-judgment" || stage === "publish";
  const until = Math.max(at + (local ? 15_000 : 45_000), (Math.floor(at / 60_000) + 1) * 60_000);
  return db.prepare(`INSERT INTO source_request_governor_states
      (source_key,last_request_started_at,next_request_not_before,updated_at)
    SELECT ? || source_key,?,?,? FROM ingest_stage_jobs
      WHERE id=? AND status='leased' AND claimed_attempt_id=?
    ON CONFLICT(source_key) DO UPDATE SET last_request_started_at=excluded.last_request_started_at,
      next_request_not_before=excluded.next_request_not_before,updated_at=excluded.updated_at`)
    .bind(STAGE_PACING_PREFIX + stage + ":", now, new Date(until).toISOString(), now, id, attempt);
}
