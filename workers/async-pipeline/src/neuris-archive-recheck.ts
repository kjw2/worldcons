import { e2eRows } from "../../../lib/cloudflare/e2e/generation-state";
import { terminalFrom, terminalMatchesEvent } from "../../../lib/cloudflare/ingest-stages/dead-letter-guard";
import { getIngestStageJobById, registerIngestStageJob } from "../../../lib/cloudflare/ingest-stages/repository";
import { NEURIS_ARCHIVE_RECHECK, NEURIS_PROCESSING_POLICY, verifyArchivedNeuris, readNeurisNormalized, neurisReceiptHash } from "./neuris-bverfg-stage";
import { archivedWebsiteOwner, priorTextReceipt } from "./neuris-archived-website";
import type { NeurisBindings } from "./neuris-core-promotion";
import { NEURIS_POLICY } from "./neuris-bverfg";
import { NEURIS_OFFICIAL_POLICY } from "./neuris-source-integrity";
import { NEURIS_TEXT_POLICY } from "./neuris-text";

// This recovery path accepts only an exact match between the two sources.
// A supplemented dissent is a valid archive, but can never produce verifiedHtml
// under the same comparison policy. This shortcut can only decline a retry.
// It must never authorize a job or promote a publication.
export function supplementedOwnerMismatch(
  reason: unknown, prior: Record<string, unknown>, hash: string, ref: string,
) {
  const source = prior.officialSource as Record<string, unknown> | undefined;
  return reason === "existing_owner_source_mismatch"
    && prior.schema === NEURIS_PROCESSING_POLICY && prior.acquisitionPolicy === NEURIS_POLICY
    && prior.sourceKey === "de-bverfg" && prior.textPolicy === NEURIS_TEXT_POLICY
    && prior.state === "existing_owner" && prior.collectionPublishable === false
    && prior.receiptHash === hash && prior.receiptRef === ref && neurisReceiptHash(ref) === hash
    && source?.state === "fetched" && source.policy === NEURIS_OFFICIAL_POLICY
    && typeof source.sha256 === "string" && /^[0-9a-f]{64}$/.test(source.sha256)
    && source.rawRef === `stages/private-neuris/${NEURIS_OFFICIAL_POLICY}/html/${source.sha256}.html`
    && typeof source.appendixSha256 === "string" && /^[0-9a-f]{64}$/.test(source.appendixSha256)
    && typeof source.dissentParagraphs === "number" && Number.isSafeInteger(source.dissentParagraphs)
    && source.dissentParagraphs > 0
    && typeof source.comparison === "string"
    && ["supplemented_missing_dissent", "supplemented_title_only_dissent",
        "supplemented_partial_dissent", "supplemented_multiple_dissent"].includes(source.comparison);
}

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
  let unchanged = 0;
  for (const row of rows) {
    const job = await getIngestStageJobById(ingestDb, String(row.id));
    if (!job?.result_ref || !job.payload_ref) continue;
    const prior = await readNeurisNormalized(bucket, job.result_ref) as Record<string,unknown>;
    if (prior.receiptHash !== job.content_hash || prior.receiptRef !== job.payload_ref) continue;
    if (supplementedOwnerMismatch(row.reason, prior, job.content_hash, job.payload_ref)) {
      unchanged++;
      continue;
    }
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
  if (unchanged) console.info(JSON.stringify({event:"neuris_unchanged_supplement", skipped:unchanged}));
  return {created:recovered.length, jobs:recovered};
}
