import { e2eRows } from "../../../lib/cloudflare/e2e/generation-state";
import { terminalFrom, terminalMatchesEvent } from "../../../lib/cloudflare/ingest-stages/dead-letter-guard";
import { getIngestStageJobById, registerIngestStageJob } from "../../../lib/cloudflare/ingest-stages/repository";
import { NEURIS_ARCHIVE_RECHECK, NEURIS_PROCESSING_POLICY, verifyArchivedNeuris, readNeurisNormalized } from "./neuris-bverfg-stage";
import { archivedWebsiteOwner, priorTextReceipt } from "./neuris-archived-website";
import type { NeurisBindings } from "./neuris-core-promotion";

// A new normalization version preserves both the old rejected artifact and its
// terminal event. Registration is idempotent even across overlapping cron ticks.
export async function registerCourtArchiveRecheck(bindings: NeurisBindings, now: string) {
  const { ingestDb, bucket } = bindings;
  const rows = await e2eRows(ingestDb, `SELECT n.id, j.id AS failed, j.last_error_summary AS reason
    ${terminalFrom}
    JOIN ingest_stage_jobs n ON n.id=substr(j.source_version,16) AND j.source_version='neuris-auto-v1:'||n.id
      AND n.article_id=j.article_id AND n.source_key=j.source_key AND n.stage='normalize'
      AND n.status='succeeded' AND n.result_ref=j.payload_ref AND n.content_hash=j.content_hash
      AND n.source_version=? AND n.completed_at=j.created_at
    WHERE j.stage='translate' AND j.source_key='de-bverfg' AND j.status='dead_letter'
      AND j.last_failure_retryable=0 AND (${terminalMatchesEvent})
      AND ((j.last_error_summary='official_source_unavailable' AND n.content_hash=? AND j.last_error_code='neuris.identity_or_source_review_required')
        OR (j.last_error_code='neuris.identity_or_source_review_required' AND j.last_error_summary='official_identity')
        OR (j.last_error_code='neuris.existing_owner_source_mismatch' AND j.last_error_summary='existing_owner_source_mismatch'))
      AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs r WHERE r.article_id=j.article_id AND r.source_key=j.source_key
        AND ((r.stage='normalize' AND r.source_version=? AND r.content_hash=n.content_hash)
          OR (r.stage IN ('crawl','normalize','translate') AND r.created_at>j.created_at
            AND NOT (r.stage='crawl' AND r.status='dead_letter' AND r.last_error_code='neuris.http_525'))))
    ORDER BY j.completed_at DESC LIMIT 4`, NEURIS_PROCESSING_POLICY, priorTextReceipt, NEURIS_ARCHIVE_RECHECK);
  const recovered:string[]=[];
  for (const row of rows) {
    const job = await getIngestStageJobById(ingestDb, String(row.id));
    if (!job?.result_ref || !job.payload_ref) continue;
    const prior = await readNeurisNormalized(bucket, job.result_ref) as Record<string,unknown>;
    if (prior.receiptHash !== job.content_hash || prior.receiptRef !== job.payload_ref) continue;
    const current = await verifyArchivedNeuris({ job, ingestDb }, bucket);
    if (current.receiptCoreStatus === "review") continue;
    if (row.reason==="official_source_unavailable") {
      if (!await archivedWebsiteOwner(bindings,current)) continue;
    } else if (current.reviewReasons.length || !current.verifiedHtml) continue;
    if (row.reason === "existing_owner_source_mismatch" && current.receiptCoreStatus !== "existing") continue;
    const result = await registerIngestStageJob(ingestDb, { stage:"normalize", articleId: job.article_id,
      sourceKey:"de-bverfg", sourceVersion:NEURIS_ARCHIVE_RECHECK,
      contentHash:job.content_hash, payloadRef:job.payload_ref, now });
    if (result.created) recovered.push(result.job.id);
  }
  return {created:recovered.length, jobs:recovered};
}
