import { sha256Canonical } from "../e2e/contracts";
import { digestText, terminalFrom, terminalMatchesEvent, type Terminal } from "./dead-letter-guard";

export const FR_WINDOW_ACTOR = "operator:cloudflare-iam-fr-window";
export const FR_WINDOW_SOURCE = "fr-conseil-constitutionnel";
export const FR_WINDOW_ANCHOR = "0dc86fdb-99cc-4d39-ac23-7c35880fa9ab";
export const FR_WINDOW_HASH = "4c072eefa497cf3c4841ee27d7a88e73a90b1223e9fb528a557af69d3fd9a386";

// Original UTC dispatch dates. Both jobs exhausted their budgets before midnight.
// The endpoints of the provider query are inclusive.
const slots = new Map([
  ["a5c2ea16-8c90-4c66-8236-9bc128367e2e", "2026-12-11"],
  ["9e63a041-6d6e-44fc-b6a3-075923d3139b", "2026-12-12"],
]);
export function franceReplayWindow(id: string) {
  const to = slots.get(id);
  if (!to) return null;
  return { from: new Date(Date.parse(to) - 180 * 86400000).toISOString().slice(0, 10), to };
}

// Operator-only. Never extend the normal, current-slot admin retry policy.
export async function franceReplayGuard(job: Terminal, now: string) {
  const w = franceReplayWindow(job.id);
  const src = FR_WINDOW_SOURCE;
  if (!w || job.source_key !== src || job.stage !== "discovery" || job.status !== "dead_letter" ||
      job.article_id !== "scheduled-discovery:" + src + ":1:default" ||
      job.source_version !== "discovery-request-v1:" + w.to || job.created_at !== w.to + "T21:00:00.000Z" ||
      !job.completed_at || job.completed_at.slice(0,10) !== w.to || job.completed_at <= job.created_at ||
      job.completed_at > now || job.last_error_code !== "ingest_stage.discovery_failed" ||
      job.last_error_summary !== "legifrance.invalid_decision_identity" || job.last_failure_retryable !== 1 ||
      job.claimed_fencing_token !== "8" || job.attempt_count !== 8 || job.max_attempts !== 8 ||
      job.content_hash !== await digestText(JSON.stringify({ sourceKey: src, limit: 1, rangeDays: null })) ||
      job.payload_ref !== "stages/ingest-discovery-request/" + src + "/" + job.content_hash + ".json") return null;

  const sql = `SELECT j.id ${terminalFrom}
    WHERE j.id=? AND e.id=? AND (${terminalMatchesEvent}) AND j.idempotency_key=? AND j.stage='discovery'
      AND j.source_key=? AND j.article_id=? AND j.source_version=? AND j.payload_ref=? AND j.content_hash=?
      AND j.created_at=? AND j.completed_at=? AND j.attempt_count=8 AND j.max_attempts=8
      AND j.last_error_code=? AND j.last_error_summary=? AND j.last_failure_retryable=1
      AND NOT EXISTS (SELECT 1 FROM ingest_discovery_scans_v1 WHERE job_id=j.id)
      AND NOT EXISTS (SELECT 1 FROM ingest_stage_redrive_records WHERE job_id=j.id AND outcome='redriven')
      AND EXISTS (SELECT 1 FROM ingest_discovery_scans_v1 s JOIN ingest_stage_jobs a ON a.id=s.job_id
        WHERE s.job_id=? AND s.manifest_hash=? AND s.observed_count=74 AND s.status='reserved'
        AND s.source_key=j.source_key AND a.status='succeeded' AND a.stage='discovery'
        AND a.article_id=j.article_id AND a.content_hash=j.content_hash AND s.captured_at>j.completed_at)`;
  return { sql, args: [job.id, job.event_id, job.idempotency_key, src, job.article_id, job.source_version,
    job.payload_ref, job.content_hash, job.created_at, job.completed_at, job.last_error_code, job.last_error_summary,
    FR_WINDOW_ANCHOR, FR_WINDOW_HASH], token: await sha256Canonical(["fr-window.v1", job, w, FR_WINDOW_HASH]) };
}
