import { resolveP5OperationalPolicy } from "@/lib/admin/p5/policy";
import { latestM8ScheduledSlot } from "@/lib/cloudflare/async-pipeline/contracts";
import { getRuntimeD1Binding, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { INCREMENTAL_SOURCE_KEYS } from "@/lib/ingest/incremental";
import { readStageCohort } from "@/lib/ops/stage-cohort";
import { readStageFailureReview, type ReviewedTerminal, type StageDatabases } from "@/lib/ops/stage-evidence";
import {
  discoveryObservedCount, discoverySuccessful, healthTimestamp, readNativeScheduledCollection, readWatchdogDiscovery,
  resolveCollectionOwners, watchdogRows,
} from "@/lib/ops/watchdog-staged";
import { collectionHealthBySource, type CollectionHealthRunRow } from "./health";

interface NativeRow {
  id: string;
  started_at: string;
  scheduled_at: string;
  finished_at: string | null;
  status: string;
  discovered_count: number;
  failed_count: number;
  fetched_count: number;
  metadata: string;
}

function nativeRun(row: NativeRow, source: string, now: string) {
  const m = JSON.parse(row.metadata);
  const started = healthTimestamp(row.started_at), finished = healthTimestamp(row.finished_at);
  const success = row.status === "completed" && m.outcome === "success" && started && finished
    && healthTimestamp(row.scheduled_at) && finished >= started && finished <= now && row.failed_count === 0;
  const status = success ? "success" : row.status === "running" && !finished ? "running"
    : row.status === "failed" || m.outcome === "failed" ? "failed" : "degraded";
  // Metadata may contain provider responses, URLs, errors and free-form checkpoints.
  return { source_key: source, started_at: started, finished_at: finished, status, scheduled: row.scheduled_at,
    id: /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(row.id) ? row.id : null,
    fetched_count: row.fetched_count, failed_count: row.failed_count, discovered: row.discovered_count,
    error_message: status === "failed" || status === "degraded" ? "native_collection_failed" : null,
    metadata: { recordsAdded: m.recordsAdded ?? m.addedCount ?? m.insertedCount, verifiedSourceTextCount: m.verifiedSourceTextCount,
      uncollectedCount: m.uncollectedCandidateCount ?? m.uncollectedCount, openCandidateCount: m.openCandidateCount,
      lastVerifiedPublishedAt: healthTimestamp(m.lastVerifiedPublishedAt) } };
}

async function sourceHealth(db: StageDatabases, source: string, path: "native" | "staged" | "unassigned",
  now: Date, paused: boolean, warning: number, reviewed: ReviewedTerminal[]) {
  const end = now.toISOString(), start = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const due = new Date(latestM8ScheduledSlot("crawler-daily", now.getTime() - 2 * 3_600_000)!).toISOString();
  const missing = { source_key: source };
  const unavailable = { runs: [] as CollectionHealthRunRow[], source: { ...collectionHealthBySource([missing])[0],
    collectionPath: path, scheduledAt: null, freshnessSeconds: null, discoveredCount: null,
    state: "unknown", nextAttemptAt: null, cohort: null, healthy: false } };
  if (path === "unassigned") return unavailable;
  try {
    const discovery = path === "staged" ? await readWatchdogDiscovery(db.ingest, source, start, end) : [];
    const runs = path === "native"
      ? (await readNativeScheduledCollection<NativeRow>(db.ingest, source, start, end)).map(row => nativeRun(row, source, end))
      : discovery.map(row => {
        const retrying = row.status === "failed" && row.retryable === 1 && !row.completed_at;
        const status = discoverySuccessful(row, end) ? "success"
          : row.status === "succeeded" ? "degraded" : retrying || ["pending","leased"].includes(row.status) ? "running" : "failed";
        return { source_key: source, scheduled: row.created_at, started_at: healthTimestamp(row.created_at),
          finished_at: healthTimestamp(row.completed_at), discovered: discoveryObservedCount(row), status,
          error_message: status === "degraded" ? "discovery_unverified" : status === "failed" ? "discovery_failed" : null };
      });
    const latest = runs[0], success = runs.find(r => r.status === "success");
    const row = discovery[0];
    const [metrics] = collectionHealthBySource(runs.length ? runs : [missing]);
    const freshnessSeconds = success && healthTimestamp(success.scheduled)
      ? Math.floor((now.getTime() - Date.parse(success.scheduled)) / 1000) : null;
    const cohort = row && latest.status === "success" ? await readStageCohort(db, row, end, reviewed).catch(() => null) : null;
    const retrying = latest?.status === "running" && row?.attempt_count > 0 && row.status !== "leased";
    const state = !latest || !healthTimestamp(latest.scheduled) || latest.scheduled < due ? "missing"
      : latest.status === "running" && latest.scheduled <= due ? "delayed"
      : retrying ? "retrying" : latest.status;
    const pauseExcused = paused && state === "missing" && (!latest || latest.status === "success");
    const fresh = freshnessSeconds !== null && (paused || freshnessSeconds <= warning);
    const healthy = (pauseExcused || (state === "success" || state === "running") && fresh)
      && (!row || latest.status !== "success" || cohort?.status === "complete" || cohort?.status === "running");
    return { runs, source: { ...metrics, collectionPath: path, scheduledAt: healthTimestamp(latest?.scheduled),
      discoveredCount: latest?.discovered ?? null, freshnessSeconds, state, healthy,
      nextAttemptAt: retrying ? healthTimestamp(row.next_attempt_at) : null,
      recordsCollected: cohort?.stages[0].succeeded ?? metrics.recordsCollected, cohort } };
  } catch {
    return unavailable;
  }
}

// Bound the active queue independently of today's cohort. An older stuck job
// must still be visible after tomorrow's scheduled discovery rolls over.
async function queue(db: D1RuntimeDatabase, now: Date) {
  const rows = await watchdogRows<{ due: string; kind: string; terminal: number }>(db, `
    SELECT 'job' kind, status='failed' AND last_failure_retryable IS NOT 1 terminal,
      CASE WHEN status='leased' THEN lease_expires_at ELSE next_attempt_at END due
    FROM ingest_stage_jobs INDEXED BY ingest_stage_jobs_lease_idx WHERE status IN ('pending','leased','failed')
    UNION ALL SELECT 'reservation',0,COALESCE(lease_expires_at,updated_at)
      FROM ingest_discovery_scans_v1 WHERE status IN ('capturing','pending','leased')
    UNION ALL SELECT 'dispatch',dead_lettered_at IS NOT NULL,COALESCE(lease_expires_at,next_attempt_at,updated_at)
      FROM ingest_stage_dispatch_outbox WHERE status IN ('pending','failed')
    UNION ALL SELECT 'bridge',dead_lettered_at IS NOT NULL,COALESCE(lease_expires_at,next_attempt_at,updated_at)
      FROM ingest_core_bridge_outbox WHERE status IN ('pending','failed') LIMIT 257`);
  if (rows.length > 256 || rows.some(r => !r.terminal && !healthTimestamp(r.due))) return null;
  return { active: rows.filter(r => r.kind === "job" && !r.terminal).length,
    overdue: rows.filter(r => !r.terminal && Date.parse(r.due) <= now.getTime() - 2 * 3_600_000).length,
    failed: rows.filter(r => r.terminal).length, dispatchFailures: rows.filter(r => r.terminal && r.kind === "dispatch").length,
    bridgeFailures: rows.filter(r => r.terminal && r.kind === "bridge").length };
}

export async function readOperationalHealth(now: Date, paused: boolean, environment = process.env) {
  const ingest = getRuntimeD1Binding("worldcons_ingest");
  if (!ingest) return null;
  const db = { ingest, core: getRuntimeD1Binding("worldcons_core"), search: getRuntimeD1Binding("worldcons_search") };
  const { nativeSources, stagedSources } = resolveCollectionOwners(environment);
  const policy = resolveP5OperationalPolicy(environment);
  const review = await readStageFailureReview(db, now.toISOString()).catch(() => null);
  const deadLetters = review?.summary ?? null;
  const [sources, stageQueue] = await Promise.all([
    Promise.all(INCREMENTAL_SOURCE_KEYS.map(source => {
      const native = nativeSources.includes(source), staged = stagedSources.includes(source);
      return sourceHealth(db, source, native === staged ? "unassigned" : native ? "native" : "staged", now, paused,
        (policy.sourceFreshnessOverrides[source] ?? policy.sourceFreshnessSeconds).warning, review?.reviewed ?? []);
    })),
    queue(ingest, now).catch(() => null),
  ]);
  const bySource = sources.map(result => result.source);
  const recent = sources.flatMap<CollectionHealthRunRow>(result => result.runs)
    .sort((a,b) => String(b.started_at).localeCompare(String(a.started_at)));
  const successful = recent.filter(row => row.status === "success")
    .sort((a,b) => String(b.finished_at).localeCompare(String(a.finished_at)))[0] ?? null;
  // The audit inventory stays open independently of current operational alerts.
  const issues = [
    ...bySource.filter(s => !s.healthy).map(s => "source." + s.sourceKey),
    ...(deadLetters?.alerting == null ? ["dead_letter.unknown"] : deadLetters.alerting ? ["dead_letter.open"] : []),
    ...(!stageQueue ? ["stage_queue.unknown"] : stageQueue.overdue || stageQueue.failed ? ["stage_queue.blocked"] : []),
  ];
  return { latest: recent[0] ?? null, successful, recent, bySource, deadLetters, stageQueue, issues, degraded: issues.length > 0 };
}
