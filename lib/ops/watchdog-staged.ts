import { latestM8ScheduledSlot } from "@/lib/cloudflare/async-pipeline/contracts";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";

interface DiscoveryRow {
  status: string;
  created_at: string;
  completed_at: string | null;
  result_ref: string | null;
  observed_count: number | null;
}

export interface WatchdogStageBacklog {
  stage: string;
  terminalCount: number;
  stalledCount: number;
  oldestStalledAt: string | null;
}

export async function watchdogRows<T>(db: D1RuntimeDatabase, sql: string, ...values: unknown[]): Promise<T[]> {
  const result = await db.prepare(sql).bind(...values).all<T>();
  if (result.success === false || result.error || !Array.isArray(result.results)) throw new Error("watchdog_d1.read_failed");
  return result.results;
}

export async function readWatchdogDiscovery(db: D1RuntimeDatabase, source: string, start: string, end: string) {
  // New scheduled jobs carry explicit lineage and the exact UTC cron slot.
  // Legacy default requests used the actual dispatch time, including seconds
  // (production 2026-11-30T21:00:39Z). Only accept the expected cron minute and
  // matching UTC day, and prefer explicit scheduled evidence on that day.
  const latestSlot = new Date(latestM8ScheduledSlot("crawler-daily", Date.parse(end))!).toISOString();
  return watchdogRows<DiscoveryRow>(db, `SELECT j.status,j.created_at,j.completed_at,j.result_ref,s.observed_count
    FROM ingest_stage_jobs j LEFT JOIN ingest_discovery_scans_v1 s ON s.job_id=j.id
    WHERE j.stage='discovery' AND j.source_key=? AND j.created_at BETWEEN ? AND ?
      AND ((j.article_id LIKE 'scheduled-discovery:%' AND substr(j.created_at,12)=?)
        OR (substr(j.article_id,1,length('native-discovery:' || j.source_key || ':'))='native-discovery:' || j.source_key || ':'
          AND substr(j.article_id,-8)=':default' AND substr(j.created_at,12,5)=?))
      AND j.source_version='discovery-request-v1:' || substr(j.created_at,1,10)
    ORDER BY substr(j.created_at,1,10) DESC,(j.article_id LIKE 'scheduled-discovery:%') DESC,j.created_at DESC,j.id DESC`, source, start, end, latestSlot.slice(11), latestSlot.slice(11,16));
}

export function discoveryObservedCount(row: DiscoveryRow | undefined) {
  if (!row || row.status !== "succeeded") return null;
  if (row.observed_count !== null) return row.observed_count;
  const count = /^fanout:[^:]+:(\d+)$/.exec(row.result_ref ?? "")?.[1];
  return count === undefined ? null : Number(count);
}

export async function readWatchdogStageBacklog(db: D1RuntimeDatabase, source: string, now: Date) {
  const cutoff = new Date(now.getTime() - 2 * 3_600_000).toISOString();
  const due = `CASE
    WHEN status='leased' THEN COALESCE(lease_expires_at,updated_at)
    WHEN status IN ('pending','failed') THEN COALESCE(next_attempt_at,updated_at) END`;
  const result = await watchdogRows<{ stage: string; terminal_count: number; stalled_count: number; oldest_stalled_at: string | null }>(db, `
    WITH downstream AS (
      SELECT stage,${due} AS due_at,
        CASE WHEN status='dead_letter' OR (status='failed' AND last_failure_retryable=0) THEN 1 ELSE 0 END AS terminal
      FROM ingest_stage_jobs WHERE source_key=? AND stage<>'discovery'
        AND status IN ('pending','leased','failed','dead_letter')
      UNION ALL
      SELECT 'discovery-reservation',COALESCE(lease_expires_at,updated_at),0 FROM ingest_discovery_scans_v1
        WHERE source_key=? AND status<>'reserved'
      UNION ALL
      SELECT 'dispatch-outbox',NULL,1 FROM ingest_stage_dispatch_outbox o JOIN ingest_stage_jobs j ON j.id=o.job_id
        WHERE j.source_key=? AND o.dead_lettered_at IS NOT NULL
      UNION ALL
      SELECT 'core-bridge',NULL,1 FROM ingest_core_bridge_outbox WHERE source_key=? AND dead_lettered_at IS NOT NULL
    )
    SELECT stage,SUM(terminal) AS terminal_count,
      SUM(CASE WHEN terminal=0 AND due_at<=? THEN 1 ELSE 0 END) AS stalled_count,
      MIN(CASE WHEN terminal=0 AND due_at<=? THEN due_at END) AS oldest_stalled_at
    FROM downstream GROUP BY stage HAVING terminal_count>0 OR stalled_count>0 ORDER BY stage`,
  source, source, source, source, cutoff, cutoff);
  return result.map((row): WatchdogStageBacklog => ({
    stage: row.stage, terminalCount: row.terminal_count,
    stalledCount: row.stalled_count, oldestStalledAt: row.oldest_stalled_at,
  }));
}
