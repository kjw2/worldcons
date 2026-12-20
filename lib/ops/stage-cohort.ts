import { websiteOwnerId, websiteOwnerRef } from "@/lib/cloudflare/ingest-stages/german-owner";
import { INGEST_STAGE_NAMES, INGEST_STAGE_NEXT, isIngestStageJobStatus, type IngestStage } from "@/lib/cloudflare/ingest-stages/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { articleReviewSql } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { digestText } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { reviewedOwner, reviewedSearch, replacedSearch, reviewWait } from "./stage-reviewed-links";
import { readStageReceipts, type ReviewedTerminal, type StageDatabases } from "./stage-evidence";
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
  canonical_url: string;
  result_ref: string | null;
  confirmed: number;
  fence: string;
  code: string | null;
  job_key: string;
}

// A daily observation may reuse a two-week-old job. Walk only the reservation
// and fenced nextKey edges, never a time range of unrelated stage successes.
// Both event and child are unique indexed point reads, even for a corrupt cycle.
const chainSql = `WITH RECURSIVE items AS MATERIALIZED (
    SELECT candidate_id,canonical_url,status,crawl_job_id,source_version,snapshot_hash FROM ingest_discovery_items_v1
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
    j.claimed_fencing_token fence,j.last_error_code code,j.idempotency_key job_key,
    CASE WHEN j.stage IN ('normalize','translate','search') THEN j.result_ref END result_ref,
    i.canonical_url,
    EXISTS(SELECT 1 FROM ingest_stage_job_events e
      WHERE e.id='job-succeeded:'||j.id||':'||j.claimed_fencing_token AND e.job_id=j.id
        AND e.event_type='job_succeeded' AND e.fencing_token=j.claimed_fencing_token AND e.stage=j.stage
        AND e.occurred_at=j.completed_at AND j.claimed_fencing_token=CAST(j.attempt_count AS TEXT)
        AND j.attempt_count>0 AND j.completed_at=j.updated_at AND j.lease_expires_at IS NULL) confirmed,
    x.valid AND j.source_key=? AND j.idempotency_key='ingest-stage'||char(31)||j.article_id||char(31)||j.stage||
      char(31)||j.source_version||char(31)||j.content_hash AS valid
  FROM chain x JOIN items i ON i.candidate_id=x.candidate LEFT JOIN ingest_stage_jobs j ON j.id=x.id ORDER BY x.candidate,x.depth LIMIT ${limit * 6 + 1}`;

function stageCounts(stage: IngestStage) {
  return { stage, succeeded: 0, reused: 0, pending: 0, leased: 0, retrying: 0, failed: 0,
    overdue: 0, stopped: 0, lastCompletedAt: null as string | null, oldestDueAt: null as string | null };
}

// A missing advance alone never proves a legitimate stop. Check the fenced
// completion, candidate URL, source and current Core owner in bounded batches.
// A pre-existing publication is not a new publish or search success.
async function explainStops(db: StageDatabases, source: string, stops: Step[], now: string) {
  const counts = { existingOwner: 0, awaitingSource: 0 };
  if (!stops.length || !db.core || !db.search) return counts;
  const candidates = [];
  for (const s of stops) {
    if (s.confirmed !== 1 || !s.result_ref || !s.canonical_url || s.candidate !== s.article_id
      || "native:" + (await digestText(source + "\u001f" + s.canonical_url)).slice(0,32) !== s.candidate) continue;
    const archive = source==="de-bverfg" ? reviewedOwner(s) : undefined;
    const website=source==="de-bverfg" && s.stage==="translate" ? websiteOwnerId(s.result_ref) : undefined;
    const owner = website ?? archive?.owner ?? (s.stage === "translate" && source === "de-bverfg"
      ? /^(?:existing_owner|already_verified):([a-f0-9-]+)$/.exec(s.result_ref)?.[1]
      : s.stage === "normalize" ? s.result_ref : null);
    if (owner && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(owner)) candidates.push({ s, owner, archive, website });
  }
  if (!candidates.length) return counts;
  const ids = [...new Set(candidates.map(c => c.owner))];
  const rows = await e2eRows(db.core, `WITH reviewed AS (${articleReviewSql}
      WHERE a.id IN (SELECT value FROM json_each(?)))
    SELECT r.*,a.canonical_url,a.created_at,p.updated_at publication_at,
      (SELECT min(x.occurred_at) FROM article_publication_history_p3 x
        WHERE x.article_id=a.id AND x.to_state='published') first_publication
    FROM reviewed r JOIN articles a ON a.id=r.id
    LEFT JOIN article_publications_p3 p ON p.article_id=r.id LIMIT 129`, JSON.stringify(ids));
  const owners = new Map(rows.map(row => [row.id, row]));
  if (owners.size !== rows.length || rows.length > ids.length) throw Error("health.ambiguous_owner");
  const published = rows.filter(r => r.state === "published");
  const receipts = await readStageReceipts(db, published.filter(r => r.generation_id).map(r => String(r.id)), now);
  const docs = await e2eRows(db.search, `SELECT article_id,source_key,publication_state FROM search_documents
    WHERE article_id IN (SELECT value FROM json_each(?)) LIMIT 129`, JSON.stringify(ids));
  const documents = new Map(docs.map(row => [row.article_id, row]));
  for (const { s, owner, archive, website } of candidates) {
    const a = owners.get(owner), doc = documents.get(owner), receipt = receipts.get(owner);
    if (archive && (a?.version_id!==archive.version || a.version_hash!==archive.hash ||
      !(Date.parse(String(a.first_publication))<=Date.parse(s.completed_at!)))) continue;
    if (website && (!a?.generation_id || !a.version_id || !a.version_hash || !a.canonical_url ||
        !/^https:\/\/testphase\.rechtsinformationen\.bund\.de\/v1\/rechtsprechung\/KVRE\d+$/.test(s.canonical_url) ||
        s.result_ref!==await websiteOwnerRef(s.job_key,{owner,url:String(a.canonical_url),
          version:String(a.version_id),hash:String(a.version_hash)}))) continue;
    if (!a || a.source_key !== source || (!website && a.canonical_url !== (archive?.ownerUrl ?? s.canonical_url))
      || !(Date.parse(String(a.created_at)) <= Date.parse(s.completed_at!))) continue;
    if (source === "es-tribunal-constitucional" && a.awaiting === 1 && !doc) counts.awaitingSource++;
    else if (a.state === "published" && a.history && a.version_hash && doc?.source_key === source
      && doc.publication_state === "published" && (archive || Date.parse(String(a.publication_at)) <= Date.parse(s.created_at))
      && (a.generation_id ? receipt?.result === "completed_verified" && receipt.source_key === source
        && receipt.generation_id === a.generation_id : a.eligible === 1)) counts.existingOwner++;
  }
  return counts;
}

export async function readStageCohort(db: StageDatabases, discovery: DiscoveryRow, now: string,
  reviewed: ReviewedTerminal[] = []) {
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
  const searches: Step[] = [], stops: Step[] = [];
  const tracked = new Map(reviewed.map(r => [r.id, r]));
  let trackedTerminals = 0;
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
        if (step.stage === "normalize" || step.stage === "translate") { stage.stopped++; stopped++; stops.push(step); }
        else unknown++;
      } else if (steps[index + 1]?.candidate !== step.candidate) unknown++;
    } else if (step.status === "dead_letter" || step.status === "cancelled" || (step.status === "failed" && step.retryable !== 1)) {
      const match = tracked.get(step.id);
      if (step.status === "dead_letter" && match && match.source === discovery.source_key && match.stage === step.stage
        && match.fence === step.fence && match.completed === step.completed_at && match.code === step.code
        && match.key === step.job_key) trackedTerminals++;
      else { stage.failed++; failed++; }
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
  // A replacement counts only when the current receipt is complete and
  // the old search is independently tied to that exact publication.
  const candidates = searches.flatMap(step=>{
    const receipt=receipts?.get(step.article_id);
    return receipt && receipt.source_key===discovery.source_key && receipt.result==="completed_verified"
      ? [{step,receipt}] : [];
  });
  const replacements = db.core && discovery.source_key==="es-tribunal-constitucional"
    ? await replacedSearch(db.core,candidates,start).catch(()=>new Set<string>()) : new Set<string>();
  const linked = new Set<string>();
  const waits = new Map<string,number>();
  for(const {step,receipt} of candidates) {
    if(step.result_generation===receipt.generation_id || replacements.has(step.id)) continue;
    if(await reviewedSearch(step,receipt).catch(()=>false)){
      linked.add(step.id);
      const wait=await reviewWait(db.ingest,step,start).catch(()=>0);
      if(wait>0) waits.set(step.id,wait);
    }
  }
  const currentSearch = receipts && candidates.filter(({step,receipt})=>
    step.result_generation===receipt.generation_id || replacements.has(step.id) || linked.has(step.id)).map(x=>x.step);
  const verified = currentSearch?.length ?? null;
  if (verified !== searches.length) unknown += searches.length - (verified ?? 0);
  const elapsed=searches.filter(s=>Date.parse(s.created_at)>=start).map(s=>
    Math.floor((Date.parse(s.completed_at!)-start-(waits.get(s.id)??0))/1000));
  const eligibleMaxSearchSeconds=elapsed.length ? Math.max(...elapsed) : null;
  const reasons = await explainStops(db, discovery.source_key, stops, now)
    .catch(() => ({ existingOwner: 0, awaitingSource: 0 }));
  const unexplainedStops = stopped - reasons.existingOwner - reasons.awaitingSource;
  const waiting = inFlight > 0 || discovery.scan_status !== "reserved";
  const delayed = overdue > 0 || (waiting && end - start > targetMs) || (eligibleMaxSearchSeconds ?? 0) > targetMs / 1000;
  const status = failed ? "failed" : unknown ? "unknown" : delayed ? "delayed" : retrying ? "retrying"
    : unexplainedStops ? "stopped" : waiting ? "running" : "complete";
  return { status, covered, reserved, pending, stages, inFlight, retrying, stopped, failed, unknown, overdue, delayed,
    ...reasons, unexplainedStops, trackedTerminals, maxSearchSeconds, eligibleMaxSearchSeconds,
    reviewWaitSeconds:Math.floor([...waits.values()].reduce((sum,value)=>sum+value,0)/1000),
    replacedSearchCount:replacements.size, reviewedSearchCount:linked.size, currentSearch: verified,
    reusedCurrentSearch: currentSearch?.filter(s => Date.parse(s.created_at) < start).length ?? null,
    ageSeconds: Math.floor((end - start) / 1000) };
}
