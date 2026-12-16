import { matchingBverfgDocket } from "@/lib/ingest/bverfg-docket";
import { verifyBverfgOfficialText } from "@/lib/ingest/official-source-verify";
import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { SCHEDULED_OWNER_PREFIX } from "../ingest-stages/scheduled-claim";
import { e2eRows, type GenerationRow } from "./generation-state";

export interface GermanWebsiteStage {
  ingest: D1RuntimeDatabase;
  jobId: string;
  fence: string;
  candidateMetadata: Record<string, unknown>;
}

const jobId = /^[a-f0-9-]{36}$/u;
const hex = /^[a-f0-9]{64}$/u;
function metadataOf(row: GenerationRow): GenerationRow {
  const value = row.source_metadata;
  try { return (typeof value === "string" ? JSON.parse(value) : value) ?? {}; }
  catch { return {}; }
}

function official(value: unknown) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.origin === "https://www.bundesverfassungsgericht.de" && !url.username && !url.password && !url.hash;
  } catch { return false; }
}

// Recompute the identity from the version's own text, not just the discovery title.
function decision(row: GenerationRow) {
  if (row.source_key !== "de-bverfg" || !official(row.canonical_url) || !official(row.original_url) ||
    typeof row.cleaned_text !== "string" || row.cleaned_text.trim().length < 500) return null;
  const url = String(row.canonical_url);
  const source = verifyBverfgOfficialText(row.cleaned_text, url, String(row.original_url));
  const docket = matchingBverfgDocket(row.cleaned_text.slice(0,4000), url);
  if (!source || !docket || source.publishedAt !== row.original_published_at ||
    docket !== metadataOf(row).caseNumber) return null;
  return { ecli: source.ecli, caseNumber: docket };
}

export function websiteSnapshot(row: GenerationRow) {
  const meta = metadataOf(row);
  const ingestion = meta.ingestion as GenerationRow | undefined;
  const id = decision(row);
  if (!id || meta.neurisPromotion || meta.bverfgOfficialSupplement !== true ||
    meta.officialIdentityVerification !== "bverfg-ecli-exact-v1" || meta.ecli !== id.ecli ||
    ingestion?.crawler !== "worldcons-ingest-native-v1" ||
    typeof ingestion.runId !== "string" || !/^ingest-stage:[a-f0-9-]{36}$/u.test(ingestion.runId) ||
    !hex.test(String(row.content_hash)) || row.status !== "summarized" || row.translation_status !== "translated" ||
    row.lifecycle_collection_state !== "source_text_ready" || row.lifecycle_processing_state !== "complete" ||
    !["unreviewed","approved"].includes(String(row.lifecycle_review_state)) || row.lifecycle_attention_state !== "clear" ||
    !["summarized","approved","unreviewed"].includes(String(row.review_state))) return null;
  return { ...id, normalizeJobId: ingestion.runId.slice("ingest-stage:".length), contentHash: row.content_hash };
}

export async function scheduledWebsiteEvidence(row: GenerationRow, stage: GermanWebsiteStage, input: {
  pipelineRunId: string; candidateId: string; candidateUrl: string; canonicalUrl: string;
  sourceArtifactHash: string; sourceArtifactRef: string; now: string;
}) {
  const snapshot = websiteSnapshot(row);
  const candidate = stage.candidateMetadata;
  if (!snapshot || candidate.bverfgOfficialSupplement !== true || candidate.neurisPromotion ||
    candidate.officialIdentityVerification !== "bverfg-ecli-exact-v1" || candidate.ecli !== snapshot.ecli ||
    // Older list captures could include the adjacent decision's docket. Only
    // the docket extracted from the identical body and encoded in the ECLI counts.
    (candidate.caseNumber !== snapshot.caseNumber && candidate.discoveryIndex !== "official-listing") ||
    !jobId.test(stage.jobId) || !/^[1-9]\d*$/u.test(stage.fence) ||
    input.pipelineRunId !== "ingest-stage:" + stage.jobId || input.canonicalUrl !== row.canonical_url ||
    input.candidateUrl !== row.original_url || !/^native:[a-f0-9]{32}$/u.test(input.candidateId) ||
    input.sourceArtifactRef !== "stages/ingest-crawl/de-bverfg/" + input.sourceArtifactHash + ".json") return null;
  // Bind both ends of the handoff. Normalize owns the native id, judgment the Core id.
  const [owner] = await e2eRows(stage.ingest, `SELECT n.id FROM ingest_stage_jobs n JOIN ingest_stage_jobs j
    ON j.id=? AND j.article_id=n.result_ref AND j.source_key=n.source_key AND j.payload_ref=n.payload_ref
    WHERE n.id=? AND n.source_key='de-bverfg' AND n.stage='normalize' AND n.status='succeeded'
      AND n.article_id=? AND n.result_ref=? AND n.payload_ref=? AND instr(n.claimed_by,?)=1
      AND j.stage='public-judgment' AND j.status='leased' AND j.claimed_fencing_token=? AND j.lease_expires_at>?
      AND j.content_hash=? AND j.source_version=j.content_hash AND instr(j.claimed_by,?)=1`,
    stage.jobId,snapshot.normalizeJobId,input.candidateId,row.id,input.sourceArtifactRef,SCHEDULED_OWNER_PREFIX,
    stage.fence,input.now,snapshot.contentHash,SCHEDULED_OWNER_PREFIX);
  return owner ? { ...snapshot, stageJobId: stage.jobId, stageFence: stage.fence,
    docketSource: "official_body_and_ecli", listingDocketDiffered: candidate.caseNumber !== snapshot.caseNumber,
    authorizationKind: "scheduled_pipeline", humanApproval: false, legalAccuracyVerified: false } : null;
}

export function websiteProofMatches(row: GenerationRow, proof: GenerationRow) {
  const id = decision(row);
  return !!id && proof.ecli === id.ecli && proof.caseNumber === id.caseNumber &&
    proof.canonicalUrl === row.canonical_url && proof.authorizationKind === "scheduled_pipeline" &&
    proof.docketSource === "official_body_and_ecli" && typeof proof.listingDocketDiffered === "boolean" &&
    proof.humanApproval === false && proof.legalAccuracyVerified === false &&
    jobId.test(String(proof.normalizeJobId)) && jobId.test(String(proof.stageJobId)) &&
    proof.pipelineRunId === "ingest-stage:" + proof.stageJobId && /^[1-9]\d*$/u.test(String(proof.stageFence)) &&
    hex.test(String(proof.contentHash)) && /^native:[a-f0-9]{32}$/u.test(String(proof.candidateId)) &&
    hex.test(String(proof.sourceArtifactHash)) &&
    proof.sourceArtifactRef === "stages/ingest-crawl/de-bverfg/" + proof.sourceArtifactHash + ".json";
}
