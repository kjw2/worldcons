import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";
import { readArticlePublicationSnapshotFromD1, transitionArticlePublicationInD1 } from "../../../lib/cloudflare/core-write/authority";
import { consumeSearchRepair } from "../../../lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair, verificationApiBase, type SearchVerificationOptions } from "../../../lib/cloudflare/e2e/search-verification";
import { currentGenerations, e2eRows } from "../../../lib/cloudflare/e2e/generation-state";
import { GERMAN_WEBSITE_POLICY, STAGED_APPROVAL_POLICY, validE2EApproval, type E2EApprovalContext, type E2EGenerationReceipt } from "../../../lib/cloudflare/e2e/contracts";

export interface StagedE2EOptions {
  sources:readonly string[];
  search:D1RuntimeDatabase;
  verification:SearchVerificationOptions;
}
export async function publishStagedApproved(core:D1RuntimeDatabase,articleId:string,approval:E2EApprovalContext,
  website?:{ingest:D1RuntimeDatabase;contentHash:string}) {
  const policy = !website ? STAGED_APPROVAL_POLICY : GERMAN_WEBSITE_POLICY;
  if (!validE2EApproval(approval)||approval.mode!=="automatic"||approval.policyVersion!==policy)
    throw new Error("e2e.staged_approval_missing");
  if (website) {
    // A written bucket object alone does not mean the judgment lease committed.
    const [judged] = await e2eRows(website.ingest,`SELECT id FROM ingest_stage_jobs
      WHERE id=? AND stage='public-judgment' AND status='succeeded' AND completed_at IS NOT NULL
        AND source_key='de-bverfg' AND article_id=? AND content_hash=? AND source_version=content_hash
        AND result_ref=? AND payload_ref=?`,
      approval.pipelineRunId?.slice("ingest-stage:".length) ?? "",articleId,website.contentHash,
      approval.evidenceRef,approval.sourceEvidenceRef);
    if (!judged) throw new Error("e2e.website_judgment_not_committed");
    const [current] = await e2eRows(core,`SELECT a.id FROM articles a JOIN e2e_approval_evidence_v1 e ON e.article_id=a.id
      WHERE a.id=? AND a.source_key='de-bverfg' AND a.content_hash=? AND e.approval_key=?
        AND e.evidence_ref=? AND json_extract(e.evidence_document,'$.contentHash')=a.content_hash`,
      articleId,website.contentHash,approval.evidenceRef.slice("core:e2e-approval:".length),approval.evidenceRef);
    if (!current) throw new Error("e2e.staged_publication_superseded");
  }
  const snapshot=await readArticlePublicationSnapshotFromD1(core,articleId);
  if (!snapshot.ok) throw new Error("e2e.staged_snapshot_unavailable");
  const result=await transitionArticlePublicationInD1(core,{articleId,expectedVersionRevision:snapshot.data.versionRevision,
    expectedPublicationRevision:snapshot.data.publicationRevision,expectedLegacyUpdatedAt:snapshot.data.legacyUpdatedAt,
    idempotencyKey:`e2e-staged:${approval.evidenceRef}`,targetState:"published",captureLegacy:true,actorType:"compatibility",
    actorId:"ingest-stage-e2e",provenanceActorType:"llm",provenanceActorId:"ingest-stage-e2e",
    correlationId:approval.pipelineRunId,reason:"Recorded official-source and summary policy approval",e2eApproval:approval});
  if (!result.ok) throw new Error(`e2e.staged_publication_failed:${result.error.code}`);
  if (!result.data.generation) throw new Error("e2e.staged_generation_missing");
  const g=(await currentGenerations(core,[articleId])).get(articleId);
  if (!g?.input_current||g.generation_id!==result.data.generation.generationId) throw new Error("e2e.staged_publication_superseded");
  return result.data;
}
export async function currentWebsiteSearch(core:D1RuntimeDatabase,articleId:string,contentHash:string,
  generation:E2EGenerationReceipt) {
  const g = (await currentGenerations(core,[articleId])).get(articleId);
  if (!g?.input_current || g.policy_version !== GERMAN_WEBSITE_POLICY || g.generation_id !== generation.generationId ||
    g.approval_key !== generation.approvalKey || g.projection_input_hash !== generation.projectionInputHash ||
    g.expected_publication_state !== "published" || !generation.searchRepairOutboxId) return false;
  const [match] = await e2eRows(core,`SELECT a.id FROM articles a JOIN e2e_search_repair_outbox_v1 o ON o.article_id=a.id
    WHERE a.id=? AND a.content_hash=? AND o.generation_id=? AND o.outbox_id=?`,
    articleId,contentHash,generation.generationId,generation.searchRepairOutboxId);
  return !!match;
}

export async function finishStagedSearch(core:D1RuntimeDatabase,options:StagedE2EOptions,generation:E2EGenerationReceipt) {
  const message={schemaVersion:1,type:"e2e-search-repair",outboxId:generation.searchRepairOutboxId};
  const applied=await consumeSearchRepair(core,options.search,message,{clock:options.verification.clock});
  if (!["awaiting_verification","terminal"].includes(applied.status)) return {status:"retry"} as const;
  return verifySearchRepair(core,options.search,message,options.verification);
}

/** Default off; a malformed protected cohort must never fall through to legacy writers. */
export function stagedE2EOptionsFromEnvironment(env:{
  WORLDCONS_SEARCH:D1RuntimeDatabase; WORLDCONS_E2E_STAGED_APPROVAL_ENABLED?:string; WORLDCONS_E2E_STAGED_SOURCES?:string;
  WORLDCONS_E2E_VERIFIER_ENABLED?:string; WORLDCONS_E2E_VERIFIER_API_BASE_URL?:string; WORLDCONS_E2E_DEPLOYMENT_REF?:string;
}):StagedE2EOptions|undefined {
  if (env.WORLDCONS_E2E_STAGED_APPROVAL_ENABLED!=="true") return undefined;
  const sources=[...new Set((env.WORLDCONS_E2E_STAGED_SOURCES??"").split(",").map(s=>s.trim()))];
  if (env.WORLDCONS_E2E_VERIFIER_ENABLED!=="true"||!sources.length
    || sources.some(s=>!["fr-conseil-constitutionnel","es-tribunal-constitucional"].includes(s))
    || !env.WORLDCONS_E2E_DEPLOYMENT_REF?.trim()||env.WORLDCONS_E2E_DEPLOYMENT_REF.length>500)
    throw new Error("e2e.staged_configuration_incomplete");
  const apiBaseUrl=verificationApiBase(env.WORLDCONS_E2E_VERIFIER_API_BASE_URL??"");
  return {sources,search:env.WORLDCONS_SEARCH,verification:{apiBaseUrl,deploymentRef:env.WORLDCONS_E2E_DEPLOYMENT_REF}};
}
