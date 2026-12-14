import { createHash } from "node:crypto";
import { SummarySchema } from "@/lib/ai/schema";
import { approvalSourceMetadata } from "@/lib/cloudflare/core-write/authority";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { APPROVAL_HASH_SCHEMA, approvalIdentity, sha256Canonical, STAGED_APPROVAL_POLICY } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { buildIngestStageIdempotencyKey } from "@/lib/cloudflare/ingest-stages/contracts";
import { ingestStageGateFromEnvironment, isIngestStageEnabled } from "@/lib/cloudflare/ingest-stages/flags";
import type { PublicationStageObservation, StageCandidate } from "./publication-snapshot";

// Independent observations, never an exclusion. An Ingest lease can fail
// immediately after the read. Only Core can authorize a publication.
const stages = ["translate", "public-judgment", "publish"] as const;

const jobsSql = `SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS observed,
    j.id,j.idempotency_key,j.stage,j.status,j.created_at,j.updated_at,j.completed_at,j.lease_expires_at,
    j.payload_ref,j.result_ref,
    (j.last_error_code IS NULL AND j.last_error_summary IS NULL AND j.last_failure_retryable IS NULL
     AND j.next_attempt_at=j.created_at AND j.max_attempts>0 AND
     CASE j.status
       WHEN 'pending' THEN j.attempt_count=0 AND j.claimed_fencing_token IS NULL AND j.claimed_by IS NULL
         AND j.claimed_attempt_id IS NULL AND j.lease_expires_at IS NULL AND j.updated_at=j.created_at
       WHEN 'leased' THEN j.attempt_count=1 AND j.claimed_fencing_token='1' AND length(j.claimed_by)>0
         AND length(j.claimed_attempt_id)>0 AND EXISTS (SELECT 1 FROM ingest_stage_job_events e
           WHERE e.job_id=j.id AND e.stage=j.stage AND e.event_type='job_dispatched'
             AND e.fencing_token=j.claimed_fencing_token AND e.occurred_at=j.updated_at)
       WHEN 'succeeded' THEN j.attempt_count=1 AND j.claimed_fencing_token='1'
         AND j.lease_expires_at IS NULL AND j.updated_at=j.completed_at
       ELSE 0 END) AS clean
  FROM ingest_stage_jobs j WHERE j.idempotency_key IN (?,?,?)
    AND j.article_id=? AND j.source_key=? AND j.source_version=? AND j.content_hash=?
    AND length(CAST(j.payload_ref AS BLOB)) BETWEEN 1 AND 512
    AND COALESCE(length(CAST(j.result_ref AS BLOB)),0)<=160 AND length(j.id)=36
    AND length(j.created_at)=24 AND length(j.updated_at)=24
    AND COALESCE(length(j.completed_at),0)<=24 AND COALESCE(length(j.lease_expires_at),0)<=24 LIMIT 3`;

// Recheck the sampled Core input after looking up the exact job keys. Only a
// first publication is considered. Bound the canonical hash inputs in SQL,
// process them in memory and never put article fields or receipts in output.
const inputFields = ["slug","source_key","jurisdiction","institution_name","content_type","original_language",
  "original_title","korean_title","original_published_at","original_url","canonical_url","cleaned_text",
  "case_key","summary_json","source_metadata"];
const receiptFields = ["approval_key","approval_snapshot_hash","source_content_hash","source_artifact_ref",
  "source_artifact_hash","discovery_candidate_id","pipeline_run_id","created_at","evidence_document"];
function inputBytes(alias: string, fields: string[]) {
  return fields.map(field => `COALESCE(length(CAST(${alias}.${field} AS BLOB)),0)`).join("+");
}
const recheckSql = `SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS checked,
    ${inputFields.map(field => "a." + field).join(",")},
    e.approval_key,e.approval_snapshot_hash,e.source_content_hash AS approved_source_hash,e.source_artifact_ref,
    e.source_artifact_hash,e.discovery_candidate_id,e.pipeline_run_id,e.created_at AS approved_at,e.evidence_document
  FROM articles a JOIN e2e_source_policies_v1 sp ON sp.source_key=a.source_key AND sp.required=1
  LEFT JOIN e2e_approval_evidence_v1 e ON e.evidence_ref=? AND e.article_id=a.id AND e.policy_version=?
  WHERE a.id=? AND a.source_key=? AND a.content_hash=? AND a.lifecycle_revision=?
    AND a.summarized_at=? AND a.updated_at=? AND a.updated_at=a.summarized_at
    AND a.status='summarized' AND a.translation_status='translated' AND a.error_class IS NULL
    AND a.translation_error_code IS NULL AND COALESCE(a.catalog_ai_stale_v4,0)=0
    AND a.review_state IN ('summarized','approved') AND a.lifecycle_review_state IN ('unreviewed','approved')
    AND a.lifecycle_collection_state='source_text_ready' AND a.lifecycle_processing_state='complete'
    AND a.lifecycle_attention_state='clear' AND length(trim(a.korean_title))>0 AND length(trim(a.cleaned_text))>0
    AND json_type(a.source_metadata,'$.collection.publishable')='true'
    AND json_type(a.source_metadata,'$.collection.sourceTextAvailable')='true'
    AND json_type(a.source_metadata,'$.collection.sourceUrlVerified')='true'
    AND COALESCE(json_extract(a.source_metadata,'$.collection.robotsDisallowed'),0)=0
    AND json_extract(a.source_metadata,'$.collection.strategy')<>'seed'
    AND COALESCE(json_extract(a.source_metadata,'$.collectionSafety.publishable'),1)=1
    AND COALESCE(json_extract(a.source_metadata,'$.catalog.sourceOnly'),0)=0
    AND COALESCE(json_extract(a.source_metadata,'$.sourceTextStatus'),'')<>'not_available'
    AND NOT EXISTS (SELECT 1 FROM article_publications_p3 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM article_publication_history_p3 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM article_content_versions_p3 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM article_version_heads_p3 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM article_revision_heads_v4 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM case_catalog_publications_v1 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM e2e_generation_heads_v1 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM e2e_generations_v1 WHERE article_id=a.id)
    AND NOT EXISTS (SELECT 1 FROM article_publication_quarantine_p3 WHERE article_id=a.id)
    AND ${inputBytes("a", inputFields)} <= 131072
    AND ${inputBytes("e", receiptFields)} <= 8192 LIMIT 1`;

function time(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw Error("invalid_stage_timestamp");
  }
  return Date.parse(value);
}

const unverified = { status: "unverified" } as const;
export async function observePublicationStage(
  core: D1RuntimeDatabase, ingest: D1RuntimeDatabase, candidate: StageCandidate, observedAt: string,
  env: Record<string, string | undefined>,
): Promise<PublicationStageObservation> {
  try {
    const { mismatch: { articleId, lifecycleRevision }, sourceKey, contentHash, summarizedAt, updatedAt } = candidate;
    const gate = ingestStageGateFromEnvironment(env);
    if (env.WORLDCONS_E2E_STAGED_APPROVAL_ENABLED !== "true" || env.WORLDCONS_E2E_VERIFIER_ENABLED !== "true" ||
        !env.WORLDCONS_E2E_STAGED_SOURCES?.split(",").map(s => s.trim()).includes(sourceKey) ||
        !stages.every(s => isIngestStageEnabled(gate, s))) return unverified;

    const keys = stages.map(stage => buildIngestStageIdempotencyKey({ articleId, stage, sourceVersion: contentHash, contentHash }));
    const rows = await e2eRows(ingest, jobsSql, ...keys, articleId, sourceKey, contentHash, contentHash);
    const jobs = keys.map(key => rows.find(row => row.idempotency_key === key));
    const index = rows.length - 1;
    const job = jobs[index];
    const stage = stages[index];
    const at = time(observedAt);
    const summary = time(summarizedAt);
    if (!job || !stage || job.completed_at !== null || job.result_ref !== null ||
        (job.status !== "leased" && job.status !== "pending")) return unverified;
    // Parent completion and child creation are the same fenced Ingest batch.
    for (let i = 0; i <= index; i++) {
      const row = jobs[i];
      if (!row || row.stage !== stages[i] || row.clean !== 1 || !/^[a-f0-9-]{36}$/u.test(String(row.id)) ||
          time(row.created_at) > time(row.updated_at) || time(row.updated_at) > at) return unverified;
      if (i < index && (row.status !== "succeeded" || row.completed_at !== jobs[i+1]?.created_at)) return unverified;
    }
    const translation = jobs[0]!;
    if (!String(translation.payload_ref).startsWith("stages/ingest-crawl/") || time(translation.created_at) > summary) return unverified;
    if (stage === "translate") {
      if (job.status !== "leased" || time(job.updated_at) > summary) return unverified;
    } else if (translation.result_ref !== articleId || translation.payload_ref !== jobs[1]?.payload_ref ||
               time(translation.completed_at) < summary) return unverified;
    // Only a pristine first dispatch. One 15-minute slot plus the deployed
    // five-minute lease, with a separate hard bound across both successors.
    const deadline = Math.min(summary + 40 * 60_000, time(job.created_at) + 20 * 60_000,
      job.status === "leased" ? time(job.lease_expires_at) : Infinity);
    if (summary > at || at > time(job.observed) || time(job.observed) >= deadline ||
        (job.status === "leased" && time(job.lease_expires_at) - time(job.updated_at) !== 300_000)) return unverified;

    const receipt = stage === "publish" ? jobs[1]?.result_ref : null;
    const [a] = await e2eRows(core, recheckSql, receipt, STAGED_APPROVAL_POLICY, articleId, sourceKey,
      contentHash, lifecycleRevision, summarizedAt, updatedAt);
    if (!a || time(a.checked) < time(job.observed) || time(a.checked) >= deadline ||
        createHash("sha256").update(String(a.cleaned_text).replace(/\s+/gu," ").trim()).digest("hex") !== contentHash) return unverified;
    const parsed = SummarySchema.safeParse(JSON.parse(String(a.summary_json)));
    if (!parsed.success || parsed.data.riskFlags.length || !parsed.data.summary.coreSummary.length ||
        !/[가-힣]/u.test(String(a.korean_title)) || !/[가-힣]/u.test(parsed.data.koreanTitle) ||
        parsed.data.summary.coreSummary.some(line => !/[가-힣]/u.test(line))) return unverified;
    let approvalKey = null;
    if (stage === "publish") {
      if (!a.approval_key || typeof a.evidence_document !== "string") return unverified;
      const identity = await approvalIdentity(articleId, { ...a,
        source_metadata: approvalSourceMetadata(a.source_metadata, true) }, STAGED_APPROVAL_POLICY);
      const proof = JSON.parse(a.evidence_document);
      if (receipt !== "core:e2e-approval:" + identity.approvalKey || a.approval_key !== identity.approvalKey ||
          a.approved_source_hash !== identity.sourceContentHash || a.approval_snapshot_hash !== identity.approvalSnapshotHash ||
          a.pipeline_run_id !== "ingest-stage:" + jobs[1]?.id || a.source_artifact_ref !== jobs[1]?.payload_ref ||
          time(a.approved_at) < time(jobs[1]?.created_at) || time(a.approved_at) > time(job.created_at) ||
          proof.schema !== "worldcons.automatic-approval.v1" || proof.articleId !== articleId ||
          proof.policyVersion !== STAGED_APPROVAL_POLICY || proof.approvalKey !== identity.approvalKey ||
          proof.approvalSnapshotHash !== identity.approvalSnapshotHash || proof.sourceContentHash !== identity.sourceContentHash ||
          proof.pipelineRunId !== a.pipeline_run_id || proof.candidateId !== a.discovery_candidate_id ||
          proof.sourceArtifactRef !== a.source_artifact_ref || proof.sourceArtifactHash !== a.source_artifact_hash ||
          !/^[a-f0-9]{64}$/u.test(proof.sourceArtifactHash) || !String(proof.candidateId).startsWith("native:") ||
          !["sourceTextMatches","officialHost","publicPermission","translationPersisted","summarySchema","noReviewBlock","noRiskFlags"]
            .every(key => proof.checks?.[key] === true)) return unverified;
      const payload = await sha256Canonical({ mode:"automatic", hashSchema:APPROVAL_HASH_SCHEMA, policyVersion:STAGED_APPROVAL_POLICY,
        evidenceRef:receipt, sourceEvidenceRef:a.source_artifact_ref, pipelineRunId:a.pipeline_run_id, discoveryCandidateId:a.discovery_candidate_id });
      if (job.payload_ref !== `stages/e2e-approval/${articleId}/${payload}.json`) return unverified;
      approvalKey = identity.approvalKey;
    }
    return { status:"matched_job", stage, jobId:String(job.id), jobState:job.status,
      ingestObservedAt:String(job.observed), coreRecheckedAt:String(a.checked), deadline:new Date(deadline).toISOString(), approvalKey };
  } catch { return { status:"unavailable" }; }
}
