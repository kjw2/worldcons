import { websiteOwnerRef } from "../../../lib/cloudflare/ingest-stages/german-owner";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import type { GatewaySummaryConfig } from "@/lib/ai/gateway-summary";
import { readNeurisAutoStage, type NeurisAutoRequest } from "./neuris-auto-contract";
import { runNeurisCorePromotion, type NeurisBindings } from "./neuris-core-promotion";
import { runNeurisDownstream, type NeurisReviewerConfig } from "./neuris-downstream";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import type { IngestStageHandlerOutcome } from "./ingest-stage-consumer";

function blocked(errorCode: string): IngestStageHandlerOutcome { return { status: "blocked", errorCode }; }
function retry(errorCode: string): IngestStageHandlerOutcome { return { status: "retry", errorCode }; }

/** The scheduled service entry point accepts only a real leased stage job.
 * No caller-supplied body, summary, publication decision, model or article ID.
 * Existing Core claims and the P3 atomic writer remain the durable authority.
 */
export async function runNeurisAutomaticStage(bindings: NeurisBindings, input: NeurisAutoRequest,
  config: NeurisReviewerConfig, gateway?: GatewaySummaryConfig, clock = () => new Date().toISOString()): Promise<IngestStageHandlerOutcome> {
  if (config.WORLDCONS_NEURIS_AUTO_ENABLED !== "true") return retry("neuris.automatic_disabled");
  try {
    const { job, normalize, stage } = await readNeurisAutoStage(bindings.ingestDb, input, clock());
    const { coreDb } = bindings;
    let articleId = job.article_id;
    const next = (): IngestStageHandlerOutcome => ({ status: "succeeded", resultRef: articleId,
      nextArticleId: articleId, nextSourceVersion: job.source_version,
      nextContentHash: job.content_hash, nextPayloadRef: job.payload_ref });
    if (stage === "translate") {
      let promoted = await runNeurisCorePromotion(bindings, normalize.id, clock());
      if (promoted.state === "held_for_approval") {
        // Recheck the live stage lease before the independent Core transaction.
        await readNeurisAutoStage(bindings.ingestDb, input, clock());
        promoted = await runNeurisCorePromotion(bindings, normalize.id, clock(), {
          technicalAdmission: { evidenceHash: promoted.evidenceHash, automationJobId: job.id },
        });
      }
      if (promoted.state === "existing_owner") {
        if ("websiteOwner" in promoted && promoted.websiteOwner) {
          const ref=await websiteOwnerRef(job.idempotency_key,promoted.websiteOwner);
          return { status:"succeeded", resultRef:ref, registerNext:false };
        }
        if("aliasEvidence" in promoted&&promoted.aliasEvidence){
          const proof=promoted.aliasEvidence;
          const ref="stages/private-neuris/bverfg-neuris-vz-alias-v1/"+await sha256Canonical(proof)+".json";
          await bindings.bucket.put(ref,new TextEncoder().encode(JSON.stringify(proof)),{httpMetadata:{contentType:"application/json"}});
          return {status:"succeeded",resultRef:"existing_owner:"+promoted.articleIds.join(",")+":"+ref,registerNext:false};
        }
        return { status: "succeeded", resultRef: "existing_owner:" + promoted.articleIds.join(","), registerNext: false };
      }
      if (promoted.state === "conflict") return { status: "blocked",
        errorCode: promoted.reviewReasons?.includes("existing_owner_source_mismatch")
          ? "neuris.existing_owner_source_mismatch" : "neuris.identity_or_source_review_required",
        errorSummary: (promoted.reviewReasons ?? ["core_identity_conflict"]).join(",").slice(0, 500) };
      if (promoted.state !== "promoted_private") return retry("neuris.auto_admission_unconfirmed");
      articleId = promoted.articleId;
      // Historical manual releases are genuine completed work, not new AI
      // requests. If their Search repair is still in progress, reconcile via
      // the same downstream stages instead of recreating a release.
      const inspected = await runNeurisDownstream(bindings, { action: "inspect", articleId }, config, undefined, clock);
      if (inspected.state === "published" && "searchState" in inspected && inspected.searchState === "completed_verified")
        return { status: "succeeded", resultRef: "already_verified:" + articleId, registerNext: false };
      if (inspected.state === "published" || inspected.state === "summarized_private") return next();
      // A consumed permit may have an archived response whose Core write was
      // interrupted. The AI action validates and resumes that exact claim;
      // it never blindly sends a replacement provider request.
      const ai = await runNeurisDownstream(bindings, { action: "ai", articleId }, config, gateway, clock,
        undefined, undefined, input);
      return ai.state === "summarized_private" ? next() : retry("neuris.ai_claim_without_result");
    }
    // All later jobs must refer to the exact owner created by their successful
    // translate predecessor. Core identity is never inferred from the docket.
    const [owner] = await e2eRows(coreDb, "SELECT article_id FROM bverfg_neuris_promotions_v1 WHERE normalize_job_id=?", normalize.id);
    if (!owner || owner.article_id !== articleId) return blocked("neuris.auto_core_owner_mismatch");
    if (stage === "public-judgment") {
      const inspected = await runNeurisDownstream(bindings, { action: "inspect", articleId }, config, undefined, clock);
      if (inspected.state === "published") return next();
      if (inspected.state !== "summarized_private" || !("autoSummaryIssue" in inspected)) return retry("neuris.private_summary_required");
      if (inspected.autoSummaryIssue) return blocked(inspected.autoSummaryIssue);
      return next();
    }
    if (stage === "publish") {
      const published = await runNeurisDownstream(bindings, { action: "publish", articleId }, config, undefined, clock,
        undefined, undefined, input);
      return published.state === "published" ? next() : retry("neuris.release_commit_unconfirmed");
    }
    // The existing Core Search outbox owns projection and public-API
    // verification. Do not issue an independent, unfenced index write.
    const [verified] = await e2eRows(coreDb, `SELECT p.state AS publication_state,g.state,o.status AS repair_status,
      e.result,e.verified_at,g.last_error_code,h.generation_id
      FROM bverfg_neuris_releases_v1 r
      JOIN article_publications_p3 p ON p.article_id=r.article_id AND p.version_id=r.version_id
      JOIN e2e_generation_heads_v1 h ON h.article_id=r.article_id
      JOIN e2e_generations_v1 v ON v.generation_id=h.generation_id AND v.expected_version_id=r.version_id
      JOIN e2e_generation_progress_v1 g ON g.generation_id=h.generation_id
      JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=h.generation_id
      LEFT JOIN e2e_verification_evidence_v1 e ON e.generation_id=h.generation_id
      WHERE r.article_id=?`, articleId);
    if (!verified || verified.publication_state !== "published") return blocked("neuris.auto_publication_changed");
    if (verified.state === "completed_verified" && verified.repair_status === "verified" &&
        verified.result === "completed_verified" && verified.verified_at)
      return { status: "succeeded", resultRef: "generation:" + verified.generation_id, registerNext: false };
    if (["dead_letter","blocked","superseded","review_required"].includes(String(verified.state)))
      return blocked(typeof verified.last_error_code === "string" && verified.last_error_code ? verified.last_error_code : "neuris.search_verification_terminal");
    return retry("neuris.search_verification_pending");
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = /^neuris\.[a-z0-9_]+$/u.test(message) ? message : "neuris.automatic_stage_unavailable";
    // Unknown request outcomes only recheck for a late receipt within the
    // existing finite retry budget. The journal never permits another send.
    if (/^neuris\.(?:invalid_|auto_lineage_invalid|auto_predecessor_invalid|auto_core_owner_mismatch|downstream_lineage_changed|official_proof_required|source_incomplete_dissent|source_identifiers_require_review|source_policy_blocked|source_exceeds_summary_limit|summary_risk_review_required|legal_evidence_blocked|summary_provenance_missing|release_already_decided|ai_recovery_(?:response_rejected|legacy_unknown|permit_expired|request_changed))/u.test(code))
      return blocked(code);
    return retry(code);
  }
}
