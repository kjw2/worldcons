import { INGEST_STAGE_NAMES, INGEST_STAGE_NEXT, isIngestStageJobStatus, type IngestStage } from "@/lib/cloudflare/ingest-stages/contracts";
import { readStageReceipts, type StageDatabases } from "./stage-evidence";
import { healthTimestamp, watchdogRows, type DiscoveryRow } from "./watchdog-staged";

const limit = 128;
const targetMs = 2 * 3_600_000;
interface Step {
  candidate: string;
  item: "reserved" | "pending" | "covered_existing";
  depth: number;
  id: string;
  stage: IngestStage;
  article_id: string;
  created_at: string;
  completed_at: string | null;
  status: string;
  due_at: string | null;
  attempt_count: number;
  retryable: number | null;
  result_generation: string | null;
  advanced: number;
  valid: number;
}

// A daily observation may reuse a two-week-old job. Walk only the reservation
// and fenced nextKey edges, never a time range of unrelated stage successes.
// Both event and child are unique indexed point reads, even for a corrupt cycle.
const chainSql = `WITH RECURSIVE items AS MATERIALIZED (
    SELECT candidate_id,status,crawl_job_id,source_version,snapshot_hash FROM ingest_discovery_items_v1
    WHERE job_id=? LIMIT ${limit + 1}
  ), chain(candidate,item,depth,id,valid) AS (
    SELECT i.candidate_id,i.status,1,c.id,
      c.article_id=i.candidate_id AND c.stage='crawl' AND c.content_hash=i.snapshot_hash
      AND (c.source_version=i.source_version OR (c.source_version=i.source_version||':recheck:'||substr(c.created_at,1,10)))
    FROM items i LEFT JOIN ingest_stage_jobs c ON c.id=i.crawl_job_id
    UNION ALL
    SELECT x.candidate,x.item,x.depth+1,n.id,
      e.job_id=p.id AND e.stage=p.stage AND e.fencing_token=p.claimed_fencing_token
      AND e.event_type='job_stage_advanced' AND e.occurred_at=p.completed_at AND p.status='succeeded'
      AND n.stage=json_extract(e.safe_details,'$.nextStage')
      AND ((n.article_id=p.article_id AND json_extract(e.safe_details,'$.resolvedArticleId') IS NULL)
        OR (json_extract(e.safe_details,'$.fromArticleId')=p.article_id
          AND json_extract(e.safe_details,'$.resolvedArticleId')=n.article_id AND p.result_ref=n.article_id))
      AND n.created_at<=p.completed_at
    FROM chain x CROSS JOIN ingest_stage_jobs p ON p.id=x.id
    CROSS JOIN ingest_stage_job_events e ON e.id='job-advanced:'||p.id||':'||p.claimed_fencing_token
    CROSS JOIN ingest_stage_jobs n ON n.idempotency_key=json_extract(e.safe_details,'$.nextKey')
    WHERE x.depth<6
  )
  SELECT x.candidate,x.item,x.depth,j.id,j.stage,j.status,j.article_id,j.created_at,j.completed_at,j.attempt_count,
    j.last_failure_retryable retryable,CASE WHEN j.status='leased' THEN j.lease_expires_at ELSE j.next_attempt_at END due_at,
    CASE WHEN substr(j.result_ref,1,11)='generation:' THEN substr(j.result_ref,12) END result_generation,
    EXISTS(SELECT 1 FROM ingest_stage_job_events WHERE id='job-advanced:'||j.id||':'||j.claimed_fencing_token) advanced,
    x.valid AND j.source_key=? AND j.idempotency_key='ingest-stage'||char(31)||j.article_id||char(31)||j.stage||
      char(31)||j.source_version||char(31)||j.content_hash AS valid
  FROM chain x LEFT JOIN ingest_stage_jobs j ON j.id=x.id ORDER BY x.candidate,x.depth LIMIT ${limit * 6 + 1}`;

function stageCounts(stage: IngestStage) {
  return { stage, succeeded: 0, reused: 0, pending: 0, leased: 0, retrying: 0, failed: 0,
    overdue: 0, stopped: 0, lastCompletedAt: null as string | null, oldestDueAt: null as string | null };
}

export async function readStageCohort(db: StageDatabases, discovery: DiscoveryRow, now: string) {
  const start = Date.parse(discovery.created_at), end = Date.parse(now);
  if (discovery.observed_count === null || discovery.observed_count > limit || !discovery.scan_status
    || !["pending","leased","reserved"].includes(discovery.scan_status) || !healthTimestamp(discovery.scan_updated_at)
    || !(Date.parse(discovery.scan_updated_at!) >= start && Date.parse(discovery.scan_updated_at!) <= end))
    throw Error("health.cohort_unavailable");
  const steps = await watchdogRows<Step>(db.ingest, chainSql, discovery.job_id, discovery.source_key);
  const items = steps.filter(row => row.depth === 1);
  const pending = items.filter(row => row.item === "pending").length;
  const reserved = items.filter(row => row.item === "reserved").length;
  const covered = items.filter(row => row.item === "covered_existing").length;
  if (items.length !== discovery.observed_count || pending + reserved + covered !== items.length
    || (discovery.scan_status === "reserved" && pending > 0)) throw Error("health.cohort_inconsistent");

  const stages = INGEST_STAGE_NAMES.slice(1).map(stageCounts);
  const seen = new Set<string>();
  const searches: Step[] = [];
  let unknown = 0, failed = 0, retrying = 0, inFlight = pending, stopped = 0, overdue = 0;
  let maxSearchSeconds: number | null = null;
  let previous: Step | undefined;
  for (const [index, step] of steps.entries()) {
    if (step.item !== "reserved" && !step.id) continue;
    const created = Date.parse(step.created_at);
    const stage = stages[step.depth - 1];
    const linked = step.depth === 1 || (previous?.candidate === step.candidate && previous.advanced === 1
      && INGEST_STAGE_NEXT[previous.stage] === step.stage);
    previous = undefined;
    if (!linked || step.valid !== 1 || !step.id || step.item !== "reserved" || !stage || stage.stage !== step.stage
      || !isIngestStageJobStatus(step.status) || !healthTimestamp(step.created_at) || !(created <= end)) { unknown++; continue; }
    if (step.status === "succeeded" && (!healthTimestamp(step.completed_at)
      || !(Date.parse(step.completed_at!) >= created && Date.parse(step.completed_at!) <= end))) { unknown++; continue; }
    previous = step;
    if (seen.has(step.id)) continue;
    seen.add(step.id);
    const reused = created < start;
    if (reused) stage.reused++;
    if (step.status === "succeeded") {
      const completed = Date.parse(step.completed_at!);
      if (!reused) {
        stage.succeeded++;
        if (!stage.lastCompletedAt || step.completed_at! > stage.lastCompletedAt) stage.lastCompletedAt = step.completed_at;
      }
      if (step.stage === "search") {
        searches.push(step);
        if (!reused) maxSearchSeconds = Math.max(maxSearchSeconds ?? 0, Math.floor((completed - start) / 1000));
      } else if (!step.advanced) {
        // Preserved/private material can intentionally stop here. No claim
        // about a translation, public version, or search result follows.
        if (step.stage === "normalize" || step.stage === "translate") { stage.stopped++; stopped++; }
        else unknown++;
      } else if (steps[index + 1]?.candidate !== step.candidate) unknown++;
    } else if (step.status === "dead_letter" || step.status === "cancelled" || (step.status === "failed" && step.retryable !== 1)) {
      stage.failed++; failed++;
    } else {
      inFlight++;
      if (step.status === "leased") stage.leased++;
      else if (step.attempt_count > 0 || step.status === "failed") { stage.retrying++; retrying++; }
      else stage.pending++;
      const due = Date.parse(step.due_at!);
      if (!healthTimestamp(step.due_at)) unknown++;
      else {
        if (!stage.oldestDueAt || step.due_at! < stage.oldestDueAt) stage.oldestDueAt = step.due_at;
        if (end - due >= targetMs) { stage.overdue++; overdue++; }
      }
    }
  }
  const receipts = await readStageReceipts(db, searches.map(s => s.article_id), now).catch(() => null);
  const currentSearch = receipts && searches.filter(s => {
    const r = receipts.get(s.article_id);
    return r && r.source_key === discovery.source_key && r.generation_id === s.result_generation && r.result === "completed_verified";
  });
  const verified = currentSearch?.length ?? null;
  if (verified !== searches.length) unknown += searches.length - (verified ?? 0);
  const waiting = inFlight > 0 || discovery.scan_status !== "reserved";
  const delayed = overdue > 0 || (waiting && end - start > targetMs) || (maxSearchSeconds ?? 0) > targetMs / 1000;
  const status = failed ? "failed" : unknown ? "unknown" : delayed ? "delayed" : retrying ? "retrying"
    : waiting ? "running" : stopped ? "stopped" : "complete";
  return { status, covered, reserved, pending, stages, inFlight, retrying, stopped, failed, unknown, overdue, delayed,
    maxSearchSeconds, currentSearch: verified,
    reusedCurrentSearch: currentSearch?.filter(s => Date.parse(s.created_at) < start).length ?? null,
    ageSeconds: Math.floor((end - start) / 1000) };
}
