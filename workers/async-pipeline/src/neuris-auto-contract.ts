import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { getIngestStageJobById, registerIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { isNeurisNormalization, NEURIS_ARCHIVE_RECHECK, NEURIS_PROCESSING_POLICY } from "./neuris-bverfg-stage";

export const NEURIS_AUTO_PREFIX = "neuris-auto-v1:";
export const NEURIS_AUTO_ACTOR = "worldcons-neuris-scheduled-pipeline";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const FENCE = /^[1-9][0-9]*$/u;
export type NeurisAutoStage = "translate" | "public-judgment" | "publish" | "search";
export type NeurisAutoRequest = { jobId: string; fencingToken: string };

export function autoNormalizeId(sourceVersion: string) {
  const id = sourceVersion.slice(NEURIS_AUTO_PREFIX.length);
  return sourceVersion.startsWith(NEURIS_AUTO_PREFIX) && UUID.test(id) ? id : null;
}

export function neurisAutoVersion(normalizeJobId: string) {
  if (!UUID.test(normalizeJobId)) throw Error("neuris.invalid_auto_normalize_id");
  return NEURIS_AUTO_PREFIX + normalizeJobId;
}

// Recover the normalize -> translate handoff for preexisting archives, including
// a crash before scheduling. The same idempotency key is used for new normalize
// completions; old terminal translate jobs are not re-created or reset.
export async function registerArchivedNeurisDownstream(db: D1RuntimeDatabase, now: string, limit = 1) {
  const rows = await e2eRows(db, `SELECT n.id,n.article_id,n.result_ref,n.content_hash
    FROM ingest_stage_jobs n
    WHERE n.source_key='de-bverfg' AND n.stage='normalize' AND n.status='succeeded'
      AND n.source_version IN (?,?) AND n.result_ref IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs t WHERE
        t.idempotency_key='ingest-stage'||char(31)||n.article_id||char(31)||'translate'||char(31)||?||n.id||char(31)||n.content_hash)
    ORDER BY n.completed_at DESC,n.id LIMIT ?`, NEURIS_PROCESSING_POLICY, NEURIS_ARCHIVE_RECHECK, NEURIS_AUTO_PREFIX,
    Math.min(10, Math.max(1, Math.trunc(limit))));
  let created = 0;
  for (const row of rows) {
    const r = await registerIngestStageJob(db, { stage: "translate", sourceKey: "de-bverfg",
      articleId: String(row.article_id), sourceVersion: neurisAutoVersion(String(row.id)),
      contentHash: String(row.content_hash), payloadRef: String(row.result_ref), now });
    if (r.created) created++;
  }
  return { selected: rows.length, created };
}

/** Only an actual live, fenced queue job can authorize an automatic action. */
export async function readNeurisAutoStage(db: D1RuntimeDatabase, input: NeurisAutoRequest, now: string) {
  if (!input || Object.keys(input).length !== 2 || typeof input.jobId !== "string" ||
      typeof input.fencingToken !== "string" || !UUID.test(input.jobId) || !FENCE.test(input.fencingToken)) {
    throw Error("neuris.invalid_auto_request");
  }
  const job = await getIngestStageJobById(db, input.jobId);
  const normalizeId = job && autoNormalizeId(job.source_version);
  if (!job || job.source_key !== "de-bverfg" || !normalizeId ||
      !["translate","public-judgment","publish","search"].includes(job.stage) ||
      job.status !== "leased" || job.claimed_fencing_token !== input.fencingToken ||
      !(Date.parse(String(job.lease_expires_at)) > Date.parse(now))) {
    throw Error("neuris.auto_lease_invalid");
  }
  const normalize = await getIngestStageJobById(db, normalizeId);
  if (!normalize || normalize.source_key !== "de-bverfg" || normalize.stage !== "normalize" ||
      normalize.status !== "succeeded" || !isNeurisNormalization(normalize.source_version) ||
      !normalize.result_ref || job.payload_ref !== normalize.result_ref || job.content_hash !== normalize.content_hash ||
      !/^stages\/private-neuris\/bverfg-neuris-normalize-private-v1\/[a-f0-9]{64}\.json$/u.test(normalize.result_ref)) {
    throw Error("neuris.auto_lineage_invalid");
  }
  const stage = job.stage as NeurisAutoStage;
  if (stage === "translate") {
    if (job.article_id !== normalize.article_id) throw Error("neuris.auto_lineage_invalid");
  } else {
    if (!UUID.test(job.article_id)) throw Error("neuris.auto_lineage_invalid");
    const previous = stage === "public-judgment" ? "translate" : stage === "publish" ? "public-judgment" : "publish";
    const [parent] = await e2eRows(db, `SELECT id FROM ingest_stage_jobs WHERE
      stage=? AND article_id=? AND source_key='de-bverfg' AND status='succeeded'
      AND source_version=? AND content_hash=? AND payload_ref=? AND result_ref=? LIMIT 1`,
      previous, previous === "translate" ? normalize.article_id : job.article_id,
      job.source_version, job.content_hash, job.payload_ref, job.article_id);
    if (!parent) throw Error("neuris.auto_predecessor_invalid");
  }
  return { job, normalize, stage };
}
