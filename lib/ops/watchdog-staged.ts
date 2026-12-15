import type { ReviewedTerminal } from "./stage-evidence";
import { latestM8ScheduledSlot } from "@/lib/cloudflare/async-pipeline/contracts";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { resolveM8CrawlerSourcePolicy } from "@/lib/cloudflare/async-pipeline/crawler-source-ownership";
import { ingestStageGateFromEnvironment, isIngestStageEnabled, resolveIngestBootstrapSources } from "@/lib/cloudflare/ingest-stages/flags";
import { enabledNativeWorkflowKinds } from "@/lib/cloudflare/ops-write/native-workflow-runs";
import { INCREMENTAL_SOURCE_KEYS } from "@/lib/ingest/incremental";

export interface DiscoveryRow {
  job_id: string;
  source_key: string;
  scan_status: string | null;
  scan_updated_at: string | null;
  next_attempt_at: string | null;
  attempt_count: number;
  retryable: number | null;
  status: string;
  created_at: string;
  completed_at: string | null;
  result_ref: string | null;
  observed_count: number | null;
  recovery_completed_at: string | null;
  recovery_observed_count: number | null;
  coverage: "api-window" | "website-fallback" | "unverified" | null;
}

// The old worker recorded the first outage as a successful empty snapshot.
// The recovery below is the one verified manifest recorded in the first-run
// incident report. A generic operator run cannot establish scheduled freshness.
const NEURIS_FIRST_FAILED_JOB = "a93abb37-282b-44d8-ba2d-c61562542a46";
export const NEURIS_VERIFIED_RECOVERY_JOB = "cb785015-1d0f-49a0-958d-d14dd859d47e";
const NEURIS_FIRST_REQUEST_HASH = "b6913fac036ba0e246584b60df01b64b9f276c5ab1fbc3511f536675a9119adb";
const NEURIS_MANIFEST_PREFIX = "stages/private-neuris/bverfg-neuris-private-v1/manifest/";
export const NEURIS_RECOVERY_MANIFEST = NEURIS_MANIFEST_PREFIX + "5ff6eca8ff22251d937cca375afe42a315811e4ee1524b7e34283f87007c9d4f.json";

// D1's LIKE/GLOB pattern budget is smaller than a content-addressed path.
// Prefix/length/suffix and a short hex-only pattern preserve strict identity
// without requiring a long wildcard pattern.
function exactManifestPath(prefix: string) {
  return `instr(j.result_ref,'${prefix}')=1 AND length(j.result_ref)=${prefix.length + 69}
    AND substr(j.result_ref,-5)='.json' AND substr(j.result_ref,${prefix.length+1},64) NOT GLOB '*[^0-9a-f]*'`;
}

export interface WatchdogStageBacklog {
  stage: string;
  terminalCount: number;
  alertCount: number;
  stalledCount: number;
  oldestStalledAt: string | null;
}

// Only timestamps, never raw stored values, may leave the public health boundary.
export function healthTimestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,19) === value.slice(0,19) ? value : null;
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
  // Exact default-window identities also let SQLite seek (article_id,stage,created_at).
  const requests = ["scheduled-discovery", "native-discovery"].flatMap(prefix =>
    ["default", ...Array.from({ length: 20 }, (_, i) => i + 1)].map(limit => `${prefix}:${source}:${limit}:default`));
  const rows = await watchdogRows<DiscoveryRow>(db, `SELECT j.status,j.created_at,j.completed_at,j.result_ref,s.observed_count,
    COALESCE(rs.job_id,j.id) job_id,j.source_key,COALESCE(rs.status,s.status) scan_status,
    COALESCE(rs.updated_at,s.updated_at) scan_updated_at,j.attempt_count,j.next_attempt_at,j.last_failure_retryable retryable,
    CASE WHEN rs.job_id IS NOT NULL THEN r.completed_at END AS recovery_completed_at,
    rs.observed_count AS recovery_observed_count,
    CASE
      WHEN rs.job_id IS NOT NULL THEN 'api-window'
      WHEN j.source_key='de-bverfg' AND (${exactManifestPath("neuris:website-fallback:" + NEURIS_MANIFEST_PREFIX)}) THEN 'website-fallback'
      WHEN j.source_key='de-bverfg' AND (${exactManifestPath("neuris:api-window:" + NEURIS_MANIFEST_PREFIX)}) AND s.observed_count IS NOT NULL THEN 'api-window'
      WHEN j.source_key='de-bverfg' AND (instr(j.result_ref,'${NEURIS_MANIFEST_PREFIX}')=1 OR j.result_ref LIKE 'neuris:%' OR j.id=?) THEN 'unverified'
    END AS coverage
    FROM ingest_stage_jobs j LEFT JOIN ingest_discovery_scans_v1 s ON s.job_id=j.id AND s.source_key=j.source_key AND s.status<>'capturing'
      AND length(s.manifest_hash)=64 AND s.manifest_hash NOT GLOB '*[^0-9a-f]*'
      AND s.manifest_ref='stages/ingest-discovery-snapshot/' || s.source_key || '/' || s.manifest_hash || '.json'
    LEFT JOIN ingest_stage_jobs r ON j.id=? AND j.source_key='de-bverfg' AND s.observed_count=0
      AND j.status='succeeded' AND j.source_version='discovery-request-v1:2026-12-01'
      AND j.content_hash=? AND j.payload_ref='stages/ingest-discovery-request/de-bverfg/' || j.content_hash || '.json'
      AND r.id=? AND r.stage=j.stage AND r.source_key=j.source_key AND r.article_id=j.article_id
      AND r.content_hash=j.content_hash AND r.payload_ref=j.payload_ref
      AND r.source_version='operator-neuris-transport-recovery-v1:' || substr(j.created_at,1,10)
      AND r.status='succeeded' AND r.result_ref=? AND r.created_at>=j.completed_at
      AND r.completed_at>=r.created_at AND r.completed_at<=? AND julianday(r.completed_at)<=julianday(j.created_at)+2.0/24
    LEFT JOIN ingest_discovery_scans_v1 rs ON rs.job_id=r.id AND rs.source_key=r.source_key AND rs.status='reserved'
      AND rs.observed_count=22 AND length(rs.manifest_hash)=64 AND rs.manifest_hash NOT GLOB '*[^0-9a-f]*'
      AND rs.manifest_ref='stages/ingest-discovery-snapshot/de-bverfg/' || rs.manifest_hash || '.json'
      AND rs.captured_at BETWEEN r.created_at AND r.completed_at AND rs.updated_at<=?
    WHERE j.stage='discovery' AND j.source_key=? AND j.created_at BETWEEN ? AND ?
      AND j.article_id IN (${requests.map(() => "?").join(",")})
      AND ((substr(j.article_id,1,length('scheduled-discovery:' || j.source_key || ':'))='scheduled-discovery:' || j.source_key || ':' AND substr(j.created_at,12)=?)
        OR (substr(j.article_id,1,length('native-discovery:' || j.source_key || ':'))='native-discovery:' || j.source_key || ':'
          AND substr(j.article_id,-8)=':default' AND substr(j.created_at,12,5)=?))
      AND j.source_version='discovery-request-v1:' || substr(j.created_at,1,10)
    ORDER BY substr(j.created_at,1,10) DESC,(j.article_id LIKE 'scheduled-discovery:%') DESC,j.created_at DESC,j.id DESC LIMIT 64`,
  NEURIS_FIRST_FAILED_JOB, NEURIS_FIRST_FAILED_JOB, NEURIS_FIRST_REQUEST_HASH, NEURIS_VERIFIED_RECOVERY_JOB,
  NEURIS_RECOVERY_MANIFEST, end, end, source, start, end, ...requests, latestSlot.slice(11), latestSlot.slice(11,16));
  return rows.map(row => row.recovery_completed_at ? {
    ...row, completed_at: row.recovery_completed_at, observed_count: row.recovery_observed_count,
  } : row);
}

export function readNativeScheduledCollection<T>(db: D1RuntimeDatabase, source: string, start: string, end: string) {
  const slot = new Date(latestM8ScheduledSlot("crawler-daily", Date.parse(end))!).toISOString();
  return watchdogRows<T>(db, `WITH native AS (
      SELECT source_key,status,started_at,finished_at,discovered_count,fetched_count,failed_count,metadata,id,
        substr(json_extract(CASE WHEN json_valid(metadata) THEN metadata END,'$.idempotencyKey'),length('m8:crawler-daily:')+1) AS scheduled_at
      FROM ingestion_runs WHERE source_key=? AND started_at BETWEEN ? AND ?
        AND json_extract(CASE WHEN json_valid(metadata) THEN metadata END,'$.crawler')='worldcons-ingest-native-v1'
        AND json_extract(CASE WHEN json_valid(metadata) THEN metadata END,'$.idempotencyKey') LIKE 'm8:crawler-daily:%'
    )
    SELECT * FROM native WHERE scheduled_at BETWEEN ? AND ? AND scheduled_at<=started_at AND substr(scheduled_at,12)=?
    ORDER BY scheduled_at DESC,started_at DESC,id DESC LIMIT 64`, source, start, end, start, end, slot.slice(11));
}

export function discoveryObservedCount(row: DiscoveryRow | undefined) {
  if (!row || row.status !== "succeeded" || row.coverage === "unverified") return null;
  if (row.observed_count !== null) {
    if (!Number.isSafeInteger(row.observed_count) || row.observed_count < 0) return null;
    if (row.coverage === null && row.result_ref !== `discovery-snapshot:${row.job_id}:${row.observed_count}`) return null;
    return row.observed_count;
  }
  const count = /^fanout:[^:]+:(\d+)$/.exec(row.result_ref ?? "")?.[1];
  return count !== undefined && row.result_ref === `fanout:${row.source_key}:${count}` && Number.isSafeInteger(Number(count))
    ? Number(count) : null;
}

export function discoverySuccessful(row: DiscoveryRow | undefined, end: string) {
  return Boolean(row?.completed_at && healthTimestamp(row.completed_at) && healthTimestamp(row.created_at)
    && Date.parse(row.completed_at) >= Date.parse(row.created_at) && Date.parse(row.completed_at) <= Date.parse(end) &&
    row.coverage !== "website-fallback" && discoveryObservedCount(row) !== null);
}

export function resolveCollectionOwners(environment: Record<string, string | undefined>) {
  const policy = resolveM8CrawlerSourcePolicy(environment.M8_CRAWLER_SOURCE_EXCLUDE, INCREMENTAL_SOURCE_KEYS);
  const gate = ingestStageGateFromEnvironment(environment);
  return {
    nativeSources: enabledNativeWorkflowKinds(environment).includes("crawler-daily") ? policy.effective : [],
    stagedSources: isIngestStageEnabled(gate, "discovery")
      ? resolveIngestBootstrapSources(environment.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST, INCREMENTAL_SOURCE_KEYS) : [],
  };
}

export async function readWatchdogStageBacklog(db: D1RuntimeDatabase, source: string, now: Date, reviewed: ReviewedTerminal[] = []) {
  const cutoff = new Date(now.getTime() - 2 * 3_600_000).toISOString();
  const due = `CASE
    WHEN status='leased' THEN COALESCE(lease_expires_at,updated_at)
    WHEN status IN ('pending','failed') THEN COALESCE(next_attempt_at,updated_at) END`;
  const result = await watchdogRows<{ stage: string; terminal_count: number; alert_count: number; stalled_count: number; oldest_stalled_at: string | null }>(db, `
    WITH reviewed AS MATERIALIZED (SELECT value AS item FROM json_each(?)), downstream AS (
      SELECT stage,${due} AS due_at,
        CASE WHEN status='dead_letter' OR (status='failed' AND last_failure_retryable IS NOT 1) THEN 1 ELSE 0 END AS terminal,
        CASE WHEN status='dead_letter' AND EXISTS (SELECT 1 FROM reviewed
          WHERE json_extract(item,'$.id')=j.id AND json_extract(item,'$.stage')=j.stage
            AND json_extract(item,'$.fence')=j.claimed_fencing_token AND json_extract(item,'$.completed')=j.completed_at
            AND json_extract(item,'$.code')=j.last_error_code AND json_extract(item,'$.key')=j.idempotency_key)
          THEN 1 ELSE 0 END AS tracked
      FROM ingest_stage_jobs j WHERE source_key=?
        AND (stage<>'discovery' OR status='dead_letter') AND status IN ('pending','leased','failed','dead_letter')
      UNION ALL
      SELECT 'discovery-reservation',COALESCE(lease_expires_at,updated_at),0,0 FROM ingest_discovery_scans_v1
        WHERE source_key=? AND status<>'reserved'
      UNION ALL
      SELECT 'dispatch-outbox',NULL,1,0 FROM ingest_stage_dispatch_outbox o JOIN ingest_stage_jobs j ON j.id=o.job_id
        WHERE j.source_key=? AND o.dead_lettered_at IS NOT NULL
      UNION ALL
      SELECT 'core-bridge',NULL,1,0 FROM ingest_core_bridge_outbox WHERE source_key=? AND dead_lettered_at IS NOT NULL
    )
    SELECT stage,SUM(terminal) AS terminal_count,SUM(terminal-tracked) AS alert_count,
      SUM(CASE WHEN terminal=0 AND due_at<=? THEN 1 ELSE 0 END) AS stalled_count,
      MIN(CASE WHEN terminal=0 AND due_at<=? THEN due_at END) AS oldest_stalled_at
    FROM downstream GROUP BY stage HAVING terminal_count>0 OR stalled_count>0 ORDER BY stage`,
  JSON.stringify(reviewed.filter(r => r.source === source)), source, source, source, source, cutoff, cutoff);
  return result.map((row): WatchdogStageBacklog => ({
    stage: row.stage, terminalCount: row.terminal_count, alertCount: row.alert_count,
    stalledCount: row.stalled_count, oldestStalledAt: row.oldest_stalled_at,
  }));
}
