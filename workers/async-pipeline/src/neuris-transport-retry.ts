import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { INGEST_STAGE_MAX_ATTEMPTS } from "@/lib/cloudflare/ingest-stages/contracts";
import { readTerminal, type Terminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { inspectPublication } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { redriveIngestStageDeadLetter } from "@/lib/cloudflare/ingest-stages/redrive";
import { dispatchIngestStagePass, type IngestStageQueueSender } from "@/lib/cloudflare/ingest-stages/dispatcher";
import type { IngestStageRawBucket } from "./ingest-stage-handlers";
import { nativeStageCandidateId, parseNativeStageCandidate } from "./native-crawler";
import { stageNeurisIdentity } from "./neuris-bverfg-stage";

type Bindings = {
  ingest: D1RuntimeDatabase;
  core: D1RuntimeDatabase;
  search: D1RuntimeDatabase;
  bucket: Pick<IngestStageRawBucket, "get">;
};
type Command = {jobId:string; seal:string|null};
const source = "de-bverfg";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function parseTransportRetry(input: unknown): Command | null {
  if (!input || typeof input !== "object") return null;
  const v = input as Record<string, unknown>;
  if (v.mode !== "inspect-neuris-transport" && v.mode !== "retry-neuris-transport") return null;
  const inspect = v.mode === "inspect-neuris-transport";
  if (typeof v.jobId !== "string" || !uuid.test(v.jobId) ||
      Object.keys(v).sort().join(",") !== (inspect ? "jobId,mode" : "jobId,mode,seal") ||
      (!inspect && (typeof v.seal !== "string" || !/^[0-9a-f]{64}$/.test(v.seal))))
    throw Error("neuris.transport_invalid_command");
  return {jobId:v.jobId, seal:inspect ? null : String(v.seal)};
}

// An existing publication cannot prove that a later fetch succeeded.
// Only retry a reserved recheck with an exhausted first budget, never a new intake.
export function isExhaustedRecheck(j: Terminal) {
  return j.source_key === source && j.stage === "crawl" && j.status === "dead_letter" &&
    j.last_failure_retryable === 1 && /^neuris\.(?:(?:api_detail|court_robots|court_html)_)?http_525$/.test(j.last_error_code ?? "") &&
    j.attempt_count === INGEST_STAGE_MAX_ATTEMPTS && j.max_attempts === INGEST_STAGE_MAX_ATTEMPTS &&
    j.claimed_fencing_token === String(INGEST_STAGE_MAX_ATTEMPTS) &&
    j.source_version === "discovery-snapshot-v1:" + j.content_hash + ":recheck:" + j.created_at.slice(0,10) &&
    j.payload_ref === "stages/ingest-discovery/de-bverfg/" + j.content_hash + ".json";
}

export async function inspectTransportRetry(db: Bindings, jobId: string) {
  const job = await readTerminal(db.ingest, jobId);
  if (!job || !isExhaustedRecheck(job)) throw Error("neuris.transport_not_eligible");
  const artifact = await db.bucket.get(job.payload_ref!);
  if (!artifact) throw Error("neuris.transport_missing_snapshot");
  const raw = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await artifact.arrayBuffer()));
  const candidate = parseNativeStageCandidate(raw);
  const identity = candidate && stageNeurisIdentity(candidate);
  if (!candidate || !identity?.ecli || !Array.isArray(candidate.metadata.neurisInventoryConflicts) ||
      candidate.metadata.neurisInventoryConflicts.length || await sha256Canonical(raw) !== job.content_hash ||
      await nativeStageCandidateId(source,candidate.url) !== job.article_id)
    throw Error("neuris.transport_snapshot_changed");
  const links = await e2eRows(db.ingest, `SELECT i.job_id, i.existing_article_id FROM ingest_discovery_items_v1 i
    JOIN ingest_discovery_scans_v1 s ON s.job_id=i.job_id AND s.source_key=? AND s.status='reserved'
    WHERE i.crawl_job_id=? AND i.candidate_id=? AND i.status='reserved' AND i.snapshot_hash=?
      AND i.source_version=? AND i.canonical_url=? AND i.artifact_ref=? AND i.existing_article_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs newer WHERE newer.stage='crawl'
        AND newer.article_id=i.candidate_id AND newer.id<>i.crawl_job_id AND newer.created_at>=?) LIMIT 2`,
    source,job.id,job.article_id,job.content_hash,job.source_version,candidate.url,job.payload_ref,job.created_at);
  if (links.length !== 1) throw Error("neuris.transport_stale_discovery");
  const articleId = String(links[0].existing_article_id);
  const rows = await e2eRows(db.core, `SELECT a.source_metadata, a.updated_at, a.content_hash FROM articles a
    JOIN bverfg_neuris_promotions_v1 p ON p.article_id=a.id AND p.ecli=?
    WHERE a.id=? AND a.source_key=? AND a.canonical_url=? AND a.review_state='approved'
    AND substr(a.original_published_at,1,10)=? AND a.lifecycle_attention_state='clear'`,
    identity.ecli,articleId,source,candidate.url,identity.decisionDate);
  const owner = rows.length === 1 && JSON.parse(String(rows[0].source_metadata))?.neurisPromotion?.identity;
  if (!owner || await sha256Canonical(owner) !== await sha256Canonical(identity))
    throw Error("neuris.transport_owner_changed");
  const published = await inspectPublication(db.core,db.search,articleId);
  if (!published || published.source !== source || published.contentHash !== rows[0].content_hash)
    throw Error("neuris.transport_publication_unverified");
  const seal = await sha256Canonical(["de-neuris-transport-v1", job, links[0], rows[0], published]);
  return {jobId, articleId, documentNumber:identity.documentNumber, ecli:identity.ecli,
    versionId:String(published.versionId), fence:job.claimed_fencing_token!, seal};
}

export async function retryNeurisTransport(db: Bindings, cmd: Command, queue: IngestStageQueueSender) {
  const proof = await inspectTransportRetry(db,cmd.jobId);
  if (!cmd.seal) return {...proof,state:"inspected"};
  if (cmd.seal !== proof.seal) throw Error("neuris.transport_stale_seal");
  const redrive = await redriveIngestStageDeadLetter(db.ingest,{
    jobId:cmd.jobId,stage:"crawl",expectedFencingToken:proof.fence,
    operatorId:"operator:cloudflare-iam-neuris-transport",reason:"Recheck published NeuRIS source after exhausted HTTP 525 " + proof.seal,
    now:new Date().toISOString(),
  });
  if (redrive.outcome !== "redriven") return {...proof,state:redrive.outcome};
  // The normal consumer fetches fresh evidence. If the source is cooling down,
  // the next reconciliation tick owns the pending row.
  const sent = await dispatchIngestStagePass({
    ingestDb:db.ingest,queue,stage:"crawl",workerId:"neuris-transport:"+cmd.jobId,
    jobId:cmd.jobId,limit:1,leaseSeconds:300,now:new Date().toISOString(),
    scheduled:{freshOnly:false,sources:[source]},
  });
  return {...proof,state:"redriven",enqueued:sent.enqueued,dispatchFailures:sent.failed};
}
