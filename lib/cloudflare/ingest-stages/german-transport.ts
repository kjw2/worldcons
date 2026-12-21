import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { sha256Canonical } from "../e2e/contracts";
import { buildIngestStageIdempotencyKey, INGEST_STAGE_MAX_ATTEMPTS, ingestStageQueueMessageId } from "./contracts";
import { digestText, terminalFrom, terminalMatchesEvent } from "./dead-letter-guard";
import type { DiscoveryBucket } from "./discovery-coverage";
import type { NativeStageCandidate } from "../../../workers/async-pipeline/src/native-crawler";
import type { IngestStageJobRow } from "./repository";

export function isGermanTlsFailure(code: string | null | undefined) {
  return /^(?:neuris\.(?:api_detail_)?|(?:neuris|crawler)\.(?:court_html_|court_robots_)?)http_525$/.test(code ?? "");
}
const source = "de-bverfg";
const prefix = "discovery-snapshot-v1:";
const marker = ":tls-525:";
const day = 86_400_000;

// Only a settled, dispatched terminal with an intact reservation may supply
// a candidate. A probe is never itself eligible for another probe.
const eligible = `SELECT DISTINCT j.id,j.article_id,j.content_hash,j.source_version,j.idempotency_key,j.last_error_code,
    j.payload_ref,i.canonical_url
  ${terminalFrom}
  CROSS JOIN ingest_discovery_scans_v1 s ON s.source_key=j.source_key AND s.status='reserved'
  CROSS JOIN ingest_discovery_items_v1 i ON i.job_id=s.job_id AND i.candidate_id=j.article_id AND i.crawl_job_id=j.id AND i.status='reserved'
    AND i.snapshot_hash=j.content_hash AND i.artifact_ref=j.payload_ref
  WHERE j.source_key='de-bverfg' AND j.stage='crawl' AND j.status='dead_letter'
    AND j.last_error_code IN ('neuris.http_525','neuris.api_detail_http_525','neuris.court_robots_http_525','neuris.court_html_http_525','crawler.http_525','crawler.court_robots_http_525','crawler.court_html_http_525') AND j.last_failure_retryable=1
    AND j.attempt_count=j.max_attempts AND j.max_attempts=? AND j.completed_at<?
    AND instr(j.source_version,':tls-525:')=0 AND (${terminalMatchesEvent})
    AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs c WHERE c.article_id=j.article_id AND c.stage='crawl'
      AND c.id<>j.id AND (c.created_at>=j.created_at OR c.status IN ('pending','failed','leased')))
  ORDER BY j.completed_at,j.id LIMIT 20`;

type Candidate = { id:string; article_id:string; content_hash:string; source_version:string; idempotency_key:string;
  last_error_code:string; payload_ref:string; canonical_url:string };

export async function germanTransportChecks(db:D1RuntimeDatabase, bucket:DiscoveryBucket, now:string,
  listed:NativeStageCandidate[], limit:number) {
  const checks = new Map<string,{candidate:NativeStageCandidate; version:string; parent:string; hash:string}>();
  // The parent must already have been terminal at the beginning of this 06:00 KST slot.
  const slot = new Date(Math.floor((Date.parse(now)+3*3600000)/day)*day-3*3600000).toISOString();
  const result = await db.prepare(eligible).bind(INGEST_STAGE_MAX_ATTEMPTS,slot).all<Candidate>();
  if (result.success===false || result.error || !result.results) throw Error("discovery.transport_inventory");
  for (const row of result.results) {
    if (checks.size>=limit) break;
    const hash=row.content_hash, base=prefix+hash, url=row.canonical_url;
    if (!/^[a-f0-9]{64}$/.test(hash) || !/^[a-f0-9-]{36}$/.test(row.id)
        || (row.source_version!==base && !(row.source_version.startsWith(base) && /^:recheck:\d{4}-\d\d-\d\d$/.test(row.source_version.slice(base.length))))
        || row.payload_ref!=="stages/ingest-discovery/de-bverfg/"+hash+".json"
        || row.article_id!=="native:"+(await digestText(source+"\u001f"+url)).slice(0,32)) continue;
    const allowed = row.last_error_code.startsWith("neuris.")
      ? /^https:\/\/testphase\.rechtsinformationen\.bund\.de\/v1\/rechtsprechung\/KVRE[0-9]+$/.test(url)
      : /^https:\/\/www\.bundesverfassungsgericht\.de\/SharedDocs\/Entscheidungen\/DE\/[0-9]{4}\/[0-9]{2}\/[a-z0-9_]+\.html(?:\?nn=[0-9]+)?$/i.test(url);
    const key=buildIngestStageIdempotencyKey({stage:"crawl",articleId:row.article_id,sourceVersion:row.source_version,contentHash:hash});
    if (!allowed || row.idempotency_key!==key) continue;
    // The outbox is indexed by message_id, not job_id.
    const message=await ingestStageQueueMessageId({stage:"crawl",idempotencyKey:key});
    const dispatch=await db.prepare(`SELECT 1 FROM ingest_stage_dispatch_outbox
      WHERE message_id=? AND job_id=? AND idempotency_key=? AND stage='crawl' AND status='dispatched'
        AND dispatched_at IS NOT NULL AND lease_expires_at IS NULL AND dead_lettered_at IS NULL`)
      .bind(message,row.id,key).all();
    if (dispatch.success===false || dispatch.error || dispatch.results?.length!==1) continue;
    // Never overwrite a changed listing. An omitted court item can be
    // restored only from the original content-addressed candidate.
    let candidate=listed.find(c=>c.url===url);
    if (!candidate && row.last_error_code.startsWith("crawler.")) {
      try {
        const object=await bucket.get(row.payload_ref);
        if (!object) continue;
        candidate=JSON.parse(new TextDecoder().decode(await object.arrayBuffer()));
      } catch { continue; } // retain the existing alert, continue the listing
    }
    if (candidate?.sourceKey!==source || candidate.url!==url || await sha256Canonical(candidate)!==hash) continue;
    checks.set(row.article_id,{candidate,version:base+marker+row.id,parent:row.id,hash});
  }
  return checks;
}

export function transportVersion(hash:string,version:unknown) {
  const start=prefix+hash+marker;
  return typeof version==="string" && version.startsWith(start) && /^[a-f0-9-]{36}$/.test(version.slice(start.length)) ? version : null;
}

// Resolve only the transport alert, and only after a successful handoff to
// normalization. Publication and search retain their independent checks.
export async function transportSuccessor(db:D1RuntimeDatabase, job:IngestStageJobRow, now:string) {
  if (job.stage!=="crawl" || job.source_key!==source || job.status!=="dead_letter" ||
      !isGermanTlsFailure(job.last_error_code) ||
      job.last_failure_retryable!==1 || job.attempt_count!==INGEST_STAGE_MAX_ATTEMPTS ||
      job.max_attempts!==INGEST_STAGE_MAX_ATTEMPTS || !job.completed_at) return;
  const version=prefix+job.content_hash+marker+job.id;
  const key=buildIngestStageIdempotencyKey({stage:"crawl",articleId:job.article_id,sourceVersion:version,contentHash:job.content_hash});
  const result=await db.prepare(`SELECT c.id AS crawlId,n.id AS normalizeId
    FROM ingest_stage_jobs c
    JOIN ingest_stage_job_events e ON e.id='job-succeeded:'||c.id||':'||c.claimed_fencing_token
      AND e.job_id=c.id AND e.event_type='job_succeeded' AND e.stage='crawl' AND e.occurred_at=c.completed_at
      AND e.fencing_token=c.claimed_fencing_token
    JOIN ingest_stage_job_events a ON a.id='job-advanced:'||c.id||':'||c.claimed_fencing_token
      AND a.job_id=c.id AND a.event_type='job_stage_advanced' AND a.stage='crawl' AND a.occurred_at=c.completed_at
      AND a.fencing_token=c.claimed_fencing_token AND json_extract(a.safe_details,'$.nextStage')='normalize'
    JOIN ingest_stage_jobs n ON n.idempotency_key=json_extract(a.safe_details,'$.nextKey')
      AND n.stage='normalize' AND n.source_key=c.source_key AND n.article_id=c.article_id AND n.status='succeeded'
    JOIN ingest_stage_job_events v ON v.id='job-succeeded:'||n.id||':'||n.claimed_fencing_token
      AND v.job_id=n.id AND v.event_type='job_succeeded' AND v.stage='normalize' AND v.occurred_at=n.completed_at
      AND v.fencing_token=n.claimed_fencing_token
    WHERE c.idempotency_key=? AND c.article_id=? AND c.source_version=? AND c.content_hash=? AND c.payload_ref=?
      AND c.source_key='de-bverfg' AND c.stage='crawl' AND c.status='succeeded' AND c.result_ref IS NOT NULL
      AND c.claimed_by LIKE 'worldcons-ingest:%' AND c.created_at>? AND c.completed_at BETWEEN c.created_at AND ?
      AND c.claimed_fencing_token=CAST(c.attempt_count AS TEXT) AND n.claimed_fencing_token=CAST(n.attempt_count AS TEXT)
      AND n.created_at<=c.completed_at AND n.completed_at BETWEEN n.created_at AND ?
      AND EXISTS (SELECT 1 FROM ingest_discovery_items_v1 i JOIN ingest_discovery_scans_v1 s ON s.job_id=i.job_id
        WHERE i.candidate_id=c.article_id AND i.source_version=c.source_version AND i.snapshot_hash=c.content_hash
          AND i.crawl_job_id=c.id AND i.artifact_ref=c.payload_ref AND i.status='reserved' AND s.source_key=c.source_key)
    LIMIT 1`).bind(key,job.article_id,version,job.content_hash,job.payload_ref,job.completed_at,now,now)
    .all<{crawlId:string; normalizeId:string}>();
  if (result.success===false || result.error) throw Error("discovery.transport_successor");
  return result.results?.[0];
}
