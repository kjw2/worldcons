import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { sha256Canonical } from "../e2e/contracts";
import { allPredicates } from "../e2e/sql-predicates";
import { buildIngestStageIdempotencyKey, INGEST_STAGE_MAX_ATTEMPTS } from "./contracts";
import type { IngestStageJobRow } from "./repository";
import { scheduledClaimPolicy } from "./scheduled-claim";

export async function digestText(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Only the operator surface pays for the two outbox probes. No scheduler polling.
export const terminalMatchesEvent = `
  j.status='dead_letter' AND j.claimed_by IS NULL AND j.claimed_attempt_id IS NULL
  AND j.lease_expires_at IS NULL AND j.next_attempt_at IS NULL AND j.result_ref IS NULL
  AND j.completed_at=j.updated_at AND j.attempt_count>0 AND j.attempt_count<=j.max_attempts
  AND j.claimed_fencing_token=CAST(j.attempt_count AS TEXT)
  AND e.stage=j.stage AND e.fencing_token=j.claimed_fencing_token AND e.occurred_at=j.completed_at
  AND json_extract(e.safe_details,'$.errorCode')=j.last_error_code
  AND json_extract(e.safe_details,'$.attemptCount')=j.attempt_count`;
const settled = `${terminalMatchesEvent}
  AND NOT EXISTS (SELECT 1 FROM ingest_stage_dispatch_outbox d WHERE d.job_id=j.id
    AND (d.status<>'dispatched' OR d.dead_lettered_at IS NOT NULL OR d.lease_expires_at IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM ingest_core_bridge_outbox b WHERE b.job_id=j.id
    AND (b.status<>'applied' OR b.dead_lettered_at IS NOT NULL OR b.lease_expires_at IS NOT NULL))`;

export const terminalFrom = `FROM ingest_stage_jobs j
  LEFT JOIN ingest_stage_job_events e ON e.id=(SELECT id FROM ingest_stage_job_events
    WHERE job_id=j.id AND event_type='job_dead_lettered' ORDER BY occurred_at DESC,id DESC LIMIT 1)`;

export type Terminal = IngestStageJobRow & { event_id: string };

export async function readTerminal(db: D1RuntimeDatabase, id: string) {
  const result = await db.prepare(`SELECT j.*,e.id event_id ${terminalFrom} WHERE j.id=? AND ${settled}`)
    .bind(id).all<Terminal>();
  if (result.success !== true || result.error || !result.results) throw Error("ingest_stage.review_unavailable");
  const job = result.results[0];
  if (!job || !job.source_key || !job.completed_at || !Number.isFinite(Date.parse(job.completed_at))
      || !/^[a-f0-9]{64}$/.test(job.content_hash) || !job.last_error_code || !job.source_version
      || job.idempotency_key !== buildIngestStageIdempotencyKey({
        stage: job.stage, articleId: job.article_id, sourceVersion: job.source_version, contentHash: job.content_hash,
      })) return null;
  return job;
}

// The only general admin retry is a pre-snapshot transport hold in the current
// daily FR request. There is no article, approval or generation to race across
// databases. Downstream jobs require their dedicated, evidence-aware procedures.
export async function discoveryRedriveGuard(job: Terminal, now: string) {
  const source = "fr-conseil-constitutionnel";
  const slot = new Date(Date.parse(now) - 21 * 3600_000).toISOString().slice(0, 10);
  if (job.stage !== "discovery" || job.source_key !== source
      || job.article_id !== `scheduled-discovery:${source}:1:default`
      || job.source_version !== "discovery-request-v1:" + slot
      || job.created_at.slice(0, 10) !== slot || job.created_at > job.completed_at! || job.completed_at! > now
      || job.last_failure_retryable !== 1 || job.attempt_count !== INGEST_STAGE_MAX_ATTEMPTS
      || job.max_attempts !== job.attempt_count
      || !["legifrance.request_deferred", "legifrance.rate_limited"].includes(job.last_error_code ?? "")
      || job.content_hash !== await digestText(JSON.stringify({ sourceKey: source, limit: 1, rangeDays: null }))
      || job.payload_ref !== `stages/ingest-discovery-request/${source}/${job.content_hash}.json`) return null;

  const policy = scheduledClaimPolicy("discovery", now, { sources: [source], freshOnly: false });
  const fields = ["id", "stage", "idempotency_key", "source_key", "article_id", "source_version", "content_hash",
    "payload_ref", "attempt_count", "max_attempts", "claimed_fencing_token", "last_error_code",
    "last_failure_retryable", "created_at", "completed_at"] as const;
  const values = fields.map(field => job[field]);
  const token = await sha256Canonical(["ingest-dead-letter.v1", job.event_id, ...values]);
  // Re-run this exact predicate INSIDE the audited Ingest transaction. A token
  // alone cannot prove that the job, snapshot or governor did not change.
  // Keep both the standalone read and the enclosing ledger INSERT below
  // D1's expression depth limit, including the nested scheduled policy.
  const sql = `SELECT j.id ${terminalFrom} WHERE e.id=? AND ${allPredicates(fields.map(field => "j." + field + "=?"))}
    AND (${settled})
    AND NOT EXISTS (SELECT 1 FROM ingest_discovery_scans_v1 s WHERE s.job_id=j.id)
    AND NOT EXISTS (SELECT 1 FROM ingest_stage_redrive_records r WHERE r.job_id=j.id AND r.outcome='redriven')
    AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs n WHERE n.article_id=j.article_id AND n.stage=j.stage
      AND n.id<>j.id AND (n.created_at>=j.created_at OR n.status IN ('pending','leased')))
    AND NOT EXISTS (SELECT 1 FROM source_request_governor_states
      WHERE source_key='legifrance-constit-api-v1' AND next_request_not_before>?)
    AND EXISTS (SELECT 1 FROM ingest_stage_jobs WHERE id=j.id AND stage='discovery' ${policy.filter})`;
  return { token, sql, args: [job.event_id, ...values, now, ...policy.args] };
}
