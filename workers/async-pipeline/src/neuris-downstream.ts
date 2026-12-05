import { canonicalJson } from "@/lib/backfill/canonical-json";
import type { LlmMessage } from "@/lib/ai/client";
import { buildNeurisSummaryUserPrompt, NEURIS_FULL_SOURCE_MAX_CHARS, NEURIS_FULL_SOURCE_MAX_BYTES, buildSummarySystemPrompt } from "@/lib/ai/prompts";
import { completeGatewaySummaryJson, type GatewaySummaryConfig } from "@/lib/ai/gateway-summary";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { normalizeSummaryCandidate, SummarySchema, applicableSummaryRiskFlags } from "@/lib/ai/schema";
import { approvalSourceMetadata, transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { approvalIdentity, HUMAN_APPROVAL_POLICY, NEURIS_OPERATOR_APPROVAL_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { prepareApprovalEvidence } from "@/lib/cloudflare/e2e/manual-approval";
import type { NormalizedArticle } from "@/lib/sources/types";
import { neurisDetailUrl } from "./neuris-bverfg";
import { readNeurisNormalized, sha256Bytes } from "./neuris-bverfg-stage";
import { runNeurisCorePromotion, type NeurisBindings } from "./neuris-core-promotion";
import { suspectNeurisDissentHeadingOnly } from "./neuris-source-integrity";
import { NEURIS_AUTO_ACTOR, readNeurisAutoStage, type NeurisAutoRequest } from "./neuris-auto-contract";
import { inspectNeurisAiRecovery, NEURIS_AI_RECOVERY_POLICY, runNeurisRecoverableAi } from "./neuris-ai-recovery";

export const NEURIS_DOWNSTREAM_POLICY = "bverfg-neuris-restricted-downstream-v2";
type Action = "inspect" | "ai" | "publish";
export interface NeurisDownstreamRequest {
  action: Action;
  articleId: string;
  approval?: unknown;
}
export interface NeurisReviewerConfig {
  WORLDCONS_NEURIS_REVIEWER?: string;
  WORLDCONS_NEURIS_AI_REVIEWER?: string;
  WORLDCONS_NEURIS_PUBLIC_REVIEWER?: string;
  WORLDCONS_NEURIS_AI_ENABLED?: string;
  WORLDCONS_NEURIS_PUBLIC_ENABLED?: string;
  WORLDCONS_NEURIS_AI_IAM_JOBS?: string;
  WORLDCONS_NEURIS_PUBLIC_IAM_JOBS?: string;
  WORLDCONS_NEURIS_AUTO_ENABLED?: string;
}
export interface NeurisIamPublicationContext {
  normalizeJobId: string;
  evidenceHash: string;
  bodySha256: string;
  privateSummaryHash: string;
  publicationSummary: unknown;
  workflowInstanceId: string;
  sourceReviewNote: string;
}
// Only the account-IAM operator Workflow may supply this internal context.
// It is never parsed from the public bearer route and never authorizes publication.
export interface NeurisIamAiContext {
  normalizeJobId: string;
  evidenceHash: string;
  bodySha256: string;
  workflowInstanceId: string;
  sourceReviewNote: string;
  retry?: { priorWorkflowInstanceId: string; gatewayLogId: string };
}
const DAY = 86_400_000;
// Preserve the existing audit-column contract without a time-based release gate.
const OBSERVATION_REMOVED = { required: false, policy: NEURIS_DOWNSTREAM_POLICY };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const HASH = /^[a-f0-9]{64}$/u;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function screenNeurisPrivateAiSource(body: string) {
  const patterns = {
    email: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu,
    iban: /\bDE(?:\s*\d){20}\b/gu,
    phone: /\b(?:Telefon|Tel\.|Mobiltelefon|Fax|Handynummer|Rufnummer)\s*[:.]?\s*(?:\+49|0049|0)[\d\s/()-]{6,}/giu,
    birthDate: /\b(?:geboren\s+am|Geburtsdatum)\s*:?\s*\d{1,2}\.\s*\d{1,2}\.\s*\d{4}/giu,
    address: /\b(?:wohnhaft|Wohnanschrift|Privatanschrift)\s*(?:in|:)?\s*[^\n.;]{0,90}\d{1,4}\b/giu,
  };
  return Object.fromEntries(Object.entries(patterns).map(([name, pattern]) => [name, [...body.matchAll(pattern)].length]));
}

type Summary = ReturnType<typeof SummarySchema.parse>;
export function automaticNeurisSummaryIssue(summary: Summary | null, sourceTextKind: unknown, legalStatus: string | undefined) {
  if (!summary) return "neuris.private_summary_required";
  if (legalStatus !== "pass") return "neuris.legal_evidence_blocked";
  if (!summary.aiMetadata?.provider || !summary.aiMetadata.model || summary.aiMetadata.model === "unknown")
    return "neuris.summary_provenance_missing";
  // Do not erase an actual model warning. A verified short/operative-only
  // official text may retain its source-text limitation in the published JSON.
  if (applicableSummaryRiskFlags("de-bverfg",summary.riskFlags).some(flag => flag !== "source_text_incomplete" ||
      !["short", "order_only"].includes(String(sourceTextKind))))
    return "neuris.summary_risk_review_required";
  return null;
}

async function verifyIamAiReview(context: NeurisIamAiContext, config: NeurisReviewerConfig,
  evidence: { articleId: string; normalizeJobId: string; evidenceHash: string; bodySha256: string; normalizedRef: string },
  body: string, now: string) {
  const ids = (config.WORLDCONS_NEURIS_AI_IAM_JOBS ?? "").split(",").filter(Boolean);
  if (!ids.length || ids.some(id => !UUID.test(id)) || new Set(ids).size !== ids.length ||
      !ids.includes(evidence.normalizeJobId) || context.normalizeJobId !== evidence.normalizeJobId ||
      context.evidenceHash !== evidence.evidenceHash || context.bodySha256 !== evidence.bodySha256 ||
      !/^[a-zA-Z0-9_-]{1,100}$/u.test(context.workflowInstanceId) ||
      typeof context.sourceReviewNote !== "string" || !context.sourceReviewNote.trim() ||
      context.sourceReviewNote.length > 300 || /[\u0000-\u001f\u007f]/u.test(context.sourceReviewNote)) {
    throw Error("neuris.invalid_iam_ai_authorization");
  }
  const screening = screenNeurisPrivateAiSource(body);
  if (Object.values(screening).some(count => count !== 0)) throw Error("neuris.source_identifiers_require_review");
  const expiresAt = Date.parse(now) + DAY;
  const approval = { review: {
    ...evidence, policy: NEURIS_DOWNSTREAM_POLICY, scope: "ai", decision: "approve",
    reviewerId: "cloudflare-iam-operator", authorizationKind: "iam_workflow",
    workflowInstanceId: context.workflowInstanceId, reviewRef: "workflow:" + context.workflowInstanceId,
    reviewedAt: now, expiresAt: new Date(expiresAt).toISOString(),
    humanApproval: false, publicationAuthorized: false,
    sourceReviewNote: context.sourceReviewNote, screening,
    screeningLimit: "direct_identifier_patterns_only", gatewayProcessingAllowed: true,
  } };
  return { approval, approvalHash: await sha256Canonical(approval), actorId: "cloudflare-iam-operator",
    note: context.sourceReviewNote, expiresAt };
}

function reviewer(value?: string) {
  try {
    const item = record(JSON.parse(value ?? "null"));
    const key = record(item.publicKey);
    if (typeof item.id === "string" && /^[\w.@-]{1,100}$/.test(item.id) &&
      key.kty === "EC" && key.crv === "P-256" && /^[\w-]{43}$/.test(String(key.x)) && /^[\w-]{43}$/.test(String(key.y))) {
      return { id: item.id, publicKey: { kty: "EC", crv: "P-256", x: String(key.x), y: String(key.y) } };
    }
  } catch { /* Invalid provisioned authority fails closed. */ }
  throw Error("neuris.reviewer_unavailable");
}

async function verifyReview(value: unknown, config: NeurisReviewerConfig, scope: "ai" | "publish",
  expected: Record<string, unknown>, earliest: string, now: string) {
  // A single configured operator may sign both distinct, evidence-bound actions.
  // Existing scope-specific configurations remain compatible; either alone suffices.
  const trusted = reviewer(config.WORLDCONS_NEURIS_REVIEWER ??
    (scope === "ai" ? config.WORLDCONS_NEURIS_AI_REVIEWER ?? config.WORLDCONS_NEURIS_PUBLIC_REVIEWER
      : config.WORLDCONS_NEURIS_PUBLIC_REVIEWER ?? config.WORLDCONS_NEURIS_AI_REVIEWER));
  const envelope = record(value);
  const review = record(envelope.review);
  const signature = envelope.signature;
  const date = (input: unknown) => typeof input === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(input)
    ? Date.parse(input) : NaN;
  const reviewedAt = date(review.reviewedAt), expiresAt = date(review.expiresAt);
  const attestation = scope === "ai"
    ? ["piiReviewed", "dataSafetyReviewed", "gatewayProcessingAllowed"]
    : ["piiReviewed", "dataSafetyReviewed", "redistributionAllowed", "legalAccuracyReviewed", "riskFlagsReviewed"];
  if (Object.keys(envelope).length !== 2 || review.policy !== NEURIS_DOWNSTREAM_POLICY || review.scope !== scope || review.decision !== "approve" ||
    review.reviewerId !== trusted.id || !Object.entries(expected).every(([key, field]) => review[key] === field) ||
    !attestation.every(key => review[key] === true) || typeof review.reviewRef !== "string" ||
    !/^[\x21-\x7e]{1,180}$/.test(review.reviewRef) || typeof review.note !== "string" ||
    !review.note.trim() || review.note.length > 500 || /[\u0000-\u001f\u007f]/u.test(review.note) ||
    !(reviewedAt >= Date.parse(earliest) && reviewedAt <= Date.parse(now) && expiresAt > Date.parse(now)
      && expiresAt <= reviewedAt + DAY) ||
    typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature)) throw Error("neuris.invalid_downstream_approval");
  const allowed = new Set([...Object.keys(expected), ...attestation, "policy", "scope", "decision",
    "reviewerId", "reviewRef", "note", "reviewedAt", "expiresAt"]);
  if (Object.keys(review).some(key => !allowed.has(key))) throw Error("neuris.invalid_downstream_approval");
  const key = await crypto.subtle.importKey("jwk", trusted.publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key,
    Uint8Array.from(signature.match(/../g)!, pair => parseInt(pair, 16)), new TextEncoder().encode(canonicalJson(review)));
  if (!valid) throw Error("neuris.invalid_downstream_signature");
  const approval = { review, signature };
  return { approval, approvalHash: await sha256Canonical(approval), actorId: trusted.id, note: review.note, expiresAt };
}

export async function runNeurisDownstream(bindings: NeurisBindings, input: NeurisDownstreamRequest,
  config: NeurisReviewerConfig, gateway?: GatewaySummaryConfig, clock = () => new Date().toISOString(),
  iamAi?: NeurisIamAiContext, iamPublication?: NeurisIamPublicationContext, automatic?: NeurisAutoRequest) {
  const { coreDb: core, bucket } = bindings;
  if (!UUID.test(input.articleId) || !["inspect", "ai", "publish"].includes(input.action)) throw Error("neuris.invalid_downstream_request");
  if (iamAi && (input.action !== "ai" || input.approval !== undefined)) throw Error("neuris.invalid_iam_ai_authorization");
  if (iamPublication && (input.action !== "publish" || input.approval !== undefined || iamAi)) throw Error("neuris.invalid_iam_publication_authorization");
  if (automatic && (config.WORLDCONS_NEURIS_AUTO_ENABLED !== "true" || iamAi || iamPublication ||
      input.approval !== undefined || input.action === "inspect")) throw Error("neuris.invalid_auto_authorization");
  const [owner] = await e2eRows(core, "SELECT * FROM bverfg_neuris_promotions_v1 WHERE article_id=?", input.articleId);
  if (!owner) throw Error("neuris.private_owner_required");
  const now = clock();
  const assertAutomatic = async () => {
    if (!automatic) throw Error("neuris.invalid_auto_authorization");
    const stage = await readNeurisAutoStage(bindings.ingestDb, automatic, clock());
    if (stage.normalize.id !== owner.normalize_job_id || stage.stage !== (input.action === "ai" ? "translate" : "publish") ||
        (stage.stage === "publish" && stage.job.article_id !== input.articleId))
      throw Error("neuris.invalid_auto_authorization");
    return stage;
  };
  const autoStage = automatic ? await assertAutomatic() : null;
  const checked = await runNeurisCorePromotion(bindings, String(owner.normalize_job_id), now, { includeVerifiedShortBody: true });
  if (checked.state !== "promoted_private" || checked.articleId !== input.articleId || checked.evidenceHash !== owner.evidence_hash) {
    throw Error("neuris.downstream_lineage_changed");
  }
  const [article] = await e2eRows(core, "SELECT * FROM articles WHERE id=?", input.articleId);
  const metadata = record(JSON.parse(String(article.source_metadata)));
  const promotion = record(metadata.neurisPromotion);
  const normalizedRef = String(promotion.normalizedRef);
  const normalized = record(await readNeurisNormalized(bucket, normalizedRef));
  const shortForm = promotion.sourceTextKind === "short" || promotion.sourceTextKind === "order_only";
  const verifiedShortBody = "verifiedShortBody" in checked ? checked.verifiedShortBody : undefined;
  const body = shortForm ? verifiedShortBody : normalized.body;
  const identity = record(normalized.identity);
  const url = neurisDetailUrl(String(identity.documentNumber));
  const bodySha256 = String(shortForm ? promotion.bodySha256 : normalized.bodySha256);
  if (article.source_key !== "de-bverfg" || article.canonical_url !== url || article.original_url !== url ||
    owner.canonical_url !== url || promotion.evidenceHash !== owner.evidence_hash ||
    normalized.state !== (shortForm ? "needs_review" : "held_for_approval") || normalized.collectionPublishable !== false ||
    typeof body !== "string" || (shortForm ? !body.trim() : body.trim().length < 500) || !HASH.test(bodySha256) || article.content_hash !== bodySha256 ||
    promotion.bodySha256 !== bodySha256 || await sha256Bytes(new TextEncoder().encode(body).buffer) !== bodySha256) {
    throw Error("neuris.downstream_lineage_changed");
  }
  const evidence = { articleId: input.articleId, normalizeJobId: String(owner.normalize_job_id),
    evidenceHash: String(owner.evidence_hash), bodySha256, normalizedRef };
  const inputBytes = new TextEncoder().encode(body).byteLength;
  const inputCapacity = {
    bodyChars: body.length, bodyBytes: inputBytes,
    maxChars: NEURIS_FULL_SOURCE_MAX_CHARS, maxBytes: NEURIS_FULL_SOURCE_MAX_BYTES,
    withinLimit: body.length <= NEURIS_FULL_SOURCE_MAX_CHARS && inputBytes <= NEURIS_FULL_SOURCE_MAX_BYTES,
    mode: "full-source" as const,
  };
  const [result] = await e2eRows(core, `SELECT c.*,s.summary_hash,s.summary_json,s.completed_at
    FROM bverfg_neuris_ai_claims_v1 c LEFT JOIN bverfg_neuris_ai_results_v1 s ON s.article_id=c.article_id
    WHERE c.article_id=?`, input.articleId);
  const [release] = await e2eRows(core, `SELECT r.approval_hash,r.approval,r.version_id,p.state,g.state AS search_state
    FROM bverfg_neuris_releases_v1 r LEFT JOIN article_publications_p3 p ON p.article_id=r.article_id
    LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=r.article_id
    LEFT JOIN e2e_generation_progress_v1 g ON g.generation_id=h.generation_id WHERE r.article_id=?`, input.articleId);
  const replay = input.approval === undefined ? null : await sha256Canonical(input.approval);
  if (!release && input.action !== "inspect" && suspectNeurisDissentHeadingOnly(body.split("\n\n").at(-1)))
    throw Error("neuris.source_incomplete_dissent");
  let retryPrior: { approvalHash: string; expiresAt: number } | null = null;
  if (input.action === "ai" && automatic && result?.summary_hash) {
    if (!result.summary_json ||
      await sha256Canonical(SummarySchema.parse(JSON.parse(String(result.summary_json)))) !== result.summary_hash)
      throw Error("neuris.invalid_private_summary");
    return { state: "summarized_private", ...evidence, summaryHash: result.summary_hash };
  }
  if (input.action === "ai" && result && !automatic) {
    const previous = record(record(JSON.parse(String(result.approval))).review);
    const sameIam = iamAi && previous.authorizationKind === "iam_workflow" &&
      previous.workflowInstanceId === iamAi.workflowInstanceId && previous.normalizeJobId === iamAi.normalizeJobId &&
      previous.evidenceHash === iamAi.evidenceHash && previous.bodySha256 === iamAi.bodySha256 &&
      previous.sourceReviewNote === iamAi.sourceReviewNote;
    if (iamAi?.retry) {
      if (previous.authorizationKind !== "iam_workflow" ||
          previous.workflowInstanceId !== iamAi.retry.priorWorkflowInstanceId ||
          previous.normalizeJobId !== iamAi.normalizeJobId || previous.evidenceHash !== iamAi.evidenceHash ||
          previous.bodySha256 !== iamAi.bodySha256 ||
          !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(iamAi.retry.gatewayLogId) ||
          iamAi.workflowInstanceId === iamAi.retry.priorWorkflowInstanceId) throw Error("neuris.invalid_ai_recovery");
      const [priorRetry] = await e2eRows(core, "SELECT * FROM bverfg_neuris_ai_retries_v1 WHERE article_id=?", input.articleId);
      if (priorRetry) {
        if (priorRetry.retry_workflow_instance_id !== iamAi.workflowInstanceId ||
            priorRetry.gateway_log_id !== iamAi.retry.gatewayLogId) throw Error("neuris.ai_retry_consumed");
        return { state: result.summary_hash ? "summarized_private" : "ai_retry_consumed", ...evidence, summaryHash: result.summary_hash };
      }
      if (result.summary_hash) throw Error("neuris.ai_already_summarized");
      const expiresAt = Date.parse(String(previous.expiresAt));
      if (!(expiresAt > Date.parse(now))) throw Error("neuris.approval_expired");
      retryPrior = { approvalHash: String(result.approval_hash), expiresAt };
    } else {
      if (!sameIam && result.approval_hash !== replay) throw Error("neuris.ai_permit_consumed");
      return { state: result.summary_hash ? "summarized_private" : "ai_permit_consumed", ...evidence, summaryHash: result.summary_hash };
    }
  }
  if (iamAi?.retry && !retryPrior) throw Error("neuris.invalid_ai_recovery");
  if (input.action === "publish" && release) {
    if (automatic) {
      if (release.state !== "published") throw Error("neuris.release_already_decided");
      return { state: "published", ...evidence, versionId: release.version_id, searchState: release.search_state };
    }
    const previous = record(record(JSON.parse(String(release.approval))).review);
    const sameIam = iamPublication && previous.authorizationKind === "iam_workflow" &&
      previous.workflowInstanceId === iamPublication.workflowInstanceId && previous.normalizeJobId === iamPublication.normalizeJobId &&
      previous.evidenceHash === iamPublication.evidenceHash && previous.bodySha256 === iamPublication.bodySha256 &&
      previous.summaryHash === iamPublication.privateSummaryHash && previous.sourceReviewNote === iamPublication.sourceReviewNote &&
      previous.editorialInputHash === await sha256Canonical(SummarySchema.parse(iamPublication.publicationSummary));
    if ((!sameIam && release.approval_hash !== replay) || release.state !== "published") throw Error("neuris.release_already_decided");
    return { state: release.state, ...evidence, versionId: release.version_id, searchState: release.search_state };
  }

  const privateSummary = result?.summary_json ? SummarySchema.parse(JSON.parse(String(result.summary_json))) : null;
  if (privateSummary && await sha256Canonical(privateSummary) !== result.summary_hash) throw Error("neuris.invalid_private_summary");
  const editorial = iamPublication ? SummarySchema.parse(iamPublication.publicationSummary) : null;
  if (editorial && (editorial.aiMetadata || editorial.originalTitle !== article.original_title ||
    !editorial.koreanTitle.trim() || !editorial.summary.coreSummary.length || applicableSummaryRiskFlags("de-bverfg",editorial.riskFlags).length)) throw Error("neuris.invalid_publication_summary");
  const summary = editorial ? { ...editorial, aiMetadata: { provider: "editorial-assistant", model: "gpt-6.2",
    generatedAt: now } } : privateSummary;
  const publicSummaryJson = editorial ? JSON.stringify(summary) : typeof result?.summary_json === "string" ? result.summary_json : null;
  const legalAudit = summary && auditLegalEvidence({
    sourceKey: "de-bverfg", originalTitle: String(article.original_title), cleanedText: body,
  }, summary);
  const autoSummaryIssue = automaticNeurisSummaryIssue(summary, promotion.sourceTextKind, legalAudit?.status);
  const collection = record(metadata.collection);
  const safety = record(metadata.collectionSafety);
  const catalog = record(metadata.catalog);
  if (collection.strategy !== "official-neuris-api" || collection.sourceUrlVerified !== true ||
    collection.robotsDisallowed === true || safety.publishable === false || metadata.sourceTextStatus === "not_available" ||
    [1, true, "1"].includes(catalog.sourceOnly as never)) throw Error("neuris.source_policy_blocked");

  const articleMetadata = { ...metadata, collection: { ...collection, sourceTextAvailable: true, publishable: true,
    ...(shortForm ? { sourceTextPolicy: "official-neuris-" + promotion.sourceTextKind } : {}) } };
  const reviewed = { ...article, source_metadata: articleMetadata, cleaned_text: body, summary_json: publicSummaryJson,
    korean_title: summary?.koreanTitle ?? null, summarized_at: result?.completed_at ?? null, status: "summarized",
    translation_status: "translated", review_state: "approved", lifecycle_review_state: "approved",
    lifecycle_collection_state: "source_text_ready", lifecycle_processing_state: "complete" };
  const snapshot = { ...reviewed, source_metadata: approvalSourceMetadata(articleMetadata, true) };
  const publicationPolicy = iamPublication || automatic ? NEURIS_OPERATOR_APPROVAL_POLICY : HUMAN_APPROVAL_POLICY;
  const version = summary ? await approvalIdentity(input.articleId, snapshot, publicationPolicy) : null;
  if (input.action === "inspect") return {
    state: release?.state ?? (summary ? "summarized_private" : result ? "ai_permit_consumed" : "held_private"),
    ...evidence, canonicalUrl: url, policy: NEURIS_DOWNSTREAM_POLICY, observationRequired: false, inputCapacity, summary, summaryHash: result?.summary_hash ?? null,
    approvalSnapshotHash: version?.approvalSnapshotHash ?? null, versionId: release?.version_id ?? null,
    searchState: release?.search_state ?? null, legalFindings: legalAudit?.findings ?? [],
    autoSummaryIssue, sourceTextKind: promotion.sourceTextKind ?? "body",
    aiRecovery: result && !summary ? await inspectNeurisAiRecovery(core, bucket, evidence, result, now) : null,
    aiEnabled: config.WORLDCONS_NEURIS_AI_ENABLED === "true", publicationEnabled: config.WORLDCONS_NEURIS_PUBLIC_ENABLED === "true",
  };
  if (article.status !== "metadata_only" || article.review_state !== "closed_private" || article.collection_publishable !== 0 ||
    article.cleaned_text !== null || article.summary_json !== null) throw Error("neuris.private_hold_required");
  if (input.action === "ai") {
    if (config.WORLDCONS_NEURIS_AI_ENABLED !== "true" || !gateway) throw Error("neuris.ai_unavailable");
    if (!inputCapacity.withinLimit) throw Error("neuris.source_exceeds_summary_limit");
    const source: NormalizedArticle = { sourceKey: "de-bverfg", jurisdiction: String(article.jurisdiction),
      institutionName: String(article.institution_name), contentType: "decision", originalUrl: url, canonicalUrl: url,
      originalLanguage: "de", originalTitle: String(article.original_title),
      originalPublishedAt: String(article.original_published_at), cleanedText: body };
    // Validate and construct the complete bounded request before consuming the permit.
    const userPrompt = buildNeurisSummaryUserPrompt(source);
    const messages: LlmMessage[] = [
        { role: "system", content: buildSummarySystemPrompt(source.sourceKey) + (automatic
          ? "\nFor scheduled NeuRIS publication: ground every statement in the official text. Distinguish procedural nonacceptance, dismissal and interim relief from a merits ruling. Do not infer a chamber, party identity, nationality, dates, provision or outcome from the docket. Distinguish allegations from judicial findings. Omit unnecessary personal details and never infer redacted identities. Cite only provisions explicitly present; preserve actual uncertainty in riskFlags. Use conservative Korean legal terminology."
          : "") + (shortForm
          ? "\nThe official document is a short or operative-only court decision. Summarize only what is actually stated. If reasons are not supplied, explicitly say so and never invent reasoning."
          : "") }, { role: "user", content: userPrompt },
      ];
    if (automatic) {
      const stage = await assertAutomatic();
      const screening = screenNeurisPrivateAiSource(body);
      if (Object.values(screening).some(count => count !== 0)) throw Error("neuris.source_identifiers_require_review");
      // Invalid local configuration is definitely unsent. Validate before the
      // durable request-start CAS, which can never safely be reset.
      if (!gateway.ai || typeof gateway.ai.run !== "function" ||
          !/^[a-zA-Z0-9_-]{1,80}$/u.test(gateway.gatewayId) || !/^[a-zA-Z0-9_-]{1,80}$/u.test(gateway.route))
        throw Error("neuris.ai_unavailable");
      const requestHash = await sha256Canonical({ messages, gatewayId: gateway.gatewayId, route: gateway.route });
      const sourceInputHash = await sha256Canonical(source);
      let recoveryClaim = result;
      if (!recoveryClaim) {
        const reviewedAt = clock(), expiresAt = Date.parse(reviewedAt) + DAY;
        const note = "Scheduled official-source AI processing; source lineage and direct identifier patterns verified; no human review.";
        const approval = { review: { ...evidence, policy: NEURIS_DOWNSTREAM_POLICY, scope: "ai", decision: "approve",
          reviewerId: NEURIS_AUTO_ACTOR, authorizationKind: "scheduled_pipeline", stageJobId: automatic.jobId,
          stageFence: automatic.fencingToken, reviewRef: "ingest-stage:" + automatic.jobId,
          recoveryPolicy: NEURIS_AI_RECOVERY_POLICY, requestHash, sourceInputHash,
          reviewedAt, expiresAt: new Date(expiresAt).toISOString(), humanApproval: false, publicationAuthorized: false,
          sourceReviewNote: note, screening, screeningLimit: "direct_identifier_patterns_only", gatewayProcessingAllowed: true } };
        const approvalHash = await sha256Canonical(approval), claimedAt = clock();
        if (!(Date.parse(claimedAt) < expiresAt)) throw Error("neuris.ai_recovery_permit_expired");
        await assertAutomatic();
        await e2eRows(core, `INSERT INTO bverfg_neuris_ai_claims_v1
          (article_id,normalize_job_id,evidence_hash,body_sha256,normalized_ref,approval_hash,approval,observation,claimed_at)
          SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_claims_v1 WHERE article_id=?)`,
          input.articleId, evidence.normalizeJobId, evidence.evidenceHash, bodySha256, normalizedRef,
          approvalHash, canonicalJson(approval), canonicalJson(OBSERVATION_REMOVED), claimedAt, input.articleId);
        // A concurrent invocation can win the claim. Its immutable request seal
        // remains authoritative; only the journal CAS may issue the request.
        [recoveryClaim] = await e2eRows(core, "SELECT * FROM bverfg_neuris_ai_claims_v1 WHERE article_id=?", input.articleId);
      }
      if (!recoveryClaim) throw Error("neuris.ai_recovery_storage_unavailable");
      const recovered = await runNeurisRecoverableAi({ core, bucket, evidence, claim: recoveryClaim,
        requestHash, sourceInputHash, originalTitle: source.originalTitle!,
        stage: { jobId: automatic.jobId, fencingToken: automatic.fencingToken,
          leaseExpiresAt: String(stage.job.lease_expires_at) },
        request: () => completeGatewaySummaryJson(messages, { ...gateway, repairInvalidJson: false }),
        assertLease: assertAutomatic, clock });
      return { state: "summarized_private", ...evidence, summaryHash: recovered.summaryHash };
    }
    const review = iamAi ? await verifyIamAiReview(iamAi, config, evidence, body, clock())
      : await verifyReview(input.approval, config, "ai", evidence, String(owner.promoted_at), clock());
    const claimedAt = clock();
    if (Date.parse(claimedAt) >= review.expiresAt) {
      throw Error("neuris.approval_expired");
    }
    const resultApprovalHash = retryPrior?.approvalHash ?? review.approvalHash;
    const permitExpiresAt = Math.min(retryPrior?.expiresAt ?? review.expiresAt, review.expiresAt);
    const [claim] = retryPrior && iamAi?.retry ? await e2eRows(core, `INSERT INTO bverfg_neuris_ai_retries_v1
      (article_id,prior_approval_hash,prior_workflow_instance_id,gateway_log_id,retry_workflow_instance_id,retry_approval,claimed_at)
      SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_results_v1 WHERE article_id=?)
      AND NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_retries_v1 WHERE article_id=?)
      RETURNING article_id`, input.articleId, retryPrior.approvalHash, iamAi.retry.priorWorkflowInstanceId,
      iamAi.retry.gatewayLogId, iamAi.workflowInstanceId, canonicalJson(review.approval), claimedAt, input.articleId, input.articleId)
      : await e2eRows(core, `INSERT INTO bverfg_neuris_ai_claims_v1
      (article_id,normalize_job_id,evidence_hash,body_sha256,normalized_ref,approval_hash,approval,observation,claimed_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_claims_v1 WHERE article_id=?)
      RETURNING article_id`, input.articleId, evidence.normalizeJobId, evidence.evidenceHash, bodySha256,
      normalizedRef, review.approvalHash, canonicalJson(review.approval), canonicalJson(OBSERVATION_REMOVED), claimedAt, input.articleId);
    if (!claim) throw Error(retryPrior ? "neuris.ai_retry_consumed" : "neuris.ai_permit_consumed");
    let phase = "gateway";
    try {
      if (Date.parse(clock()) >= permitExpiresAt) throw Error("neuris.approval_expired");
      // Preserve the seal on malformed output instead of issuing a second provider request.
      const completion = await completeGatewaySummaryJson(messages, { ...gateway, repairInvalidJson: false });
      phase = "summary";
      const completedAt = clock();
      const parsed = SummarySchema.parse(normalizeSummaryCandidate(JSON.parse(completion.content), source.sourceKey));
      if (!/[\uAC00-\uD7A3]/u.test(parsed.koreanTitle) || !parsed.summary.coreSummary.some(line => /[\uAC00-\uD7A3]/u.test(line))) {
        throw Error("neuris.invalid_private_summary");
      }
      const model = /^[a-zA-Z0-9._:/-]{1,160}$/u.test(completion.model) ? completion.model : "unknown";
      const saved = { ...parsed, originalTitle: source.originalTitle,
        aiMetadata: { provider: completion.provider, model, generatedAt: completedAt } };
      const summaryJson = JSON.stringify(saved);
      // The public provider must be able to return the exact summary for E2E verification.
      if (summaryJson.length > 12_000 || Date.parse(completedAt) >= permitExpiresAt) throw Error("neuris.invalid_private_summary");
      const summaryHash = await sha256Canonical(saved);
      phase = "persist";
      await e2eRows(core, `INSERT INTO bverfg_neuris_ai_results_v1
        (article_id,approval_hash,summary_hash,summary_json,completed_at) VALUES (?,?,?,?,?)`,
        input.articleId, resultApprovalHash, summaryHash, summaryJson, completedAt);
      return { state: "summarized_private", ...evidence, summaryHash };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (phase === "gateway" && message === "summary_gateway.invalid_json") throw Error("neuris.gateway_invalid_json");
      if (phase === "gateway" && message === "summary_gateway.empty_response") throw Error("neuris.gateway_empty_response");
      if (phase === "gateway" && message === "summary_gateway.invalid_response") throw Error("neuris.gateway_invalid_response");
      throw Error(phase === "persist" ? "neuris.private_result_persist_failed" :
        phase === "summary" ? "neuris.invalid_private_summary" : "neuris.ai_attempt_unconfirmed");
    }
  }

  if (config.WORLDCONS_NEURIS_PUBLIC_ENABLED !== "true") throw Error("neuris.publication_disabled");
  if (!privateSummary || !summary || !version || !result?.completed_at) throw Error("neuris.private_summary_required");
  if (legalAudit?.status !== "pass") throw Error("neuris.legal_evidence_blocked");
  if (automatic && autoSummaryIssue) throw Error(autoSummaryIssue);
  let iamProof: Record<string, unknown> | undefined;
  let iamReview: { approval: unknown; approvalHash: string; actorId: string; note: string; expiresAt: number } | undefined;
  if (automatic) {
    await assertAutomatic();
    if (!publicSummaryJson || publicSummaryJson.length > 12000 || await sha256Canonical(summary) !== result.summary_hash)
      throw Error("neuris.invalid_private_summary");
    const screening = screenNeurisPrivateAiSource(body + "\n" + publicSummaryJson);
    if (Object.values(screening).some(count => count !== 0)) throw Error("neuris.source_identifiers_require_review");
    const reviewedAt = clock(), expiresAt = Date.parse(reviewedAt) + DAY;
    const note = "Scheduled official-source publication: exact stored AI summary, source lineage, schema, risk flags and automated evidence checks; no human legal certification.";
    const approval = { review: { ...evidence, policy: NEURIS_OPERATOR_APPROVAL_POLICY, scope: "publish", decision: "approve",
      reviewerId: NEURIS_AUTO_ACTOR, authorizationKind: "scheduled_pipeline", stageJobId: automatic.jobId,
      stageFence: automatic.fencingToken, humanApproval: false, publicationAuthorized: true, summaryHash: result.summary_hash,
      publicSummaryHash: result.summary_hash, publicSummaryJson, approvalSnapshotHash: version.approvalSnapshotHash,
      sourceReviewNote: note, reviewedAt, expiresAt: new Date(expiresAt).toISOString(), screening,
      screeningLimit: "direct_identifier_patterns_only" } };
    iamReview = { approval, approvalHash: await sha256Canonical(approval), actorId: NEURIS_AUTO_ACTOR, note, expiresAt };
    iamProof = { schema: "worldcons.neuris-operator-approval.v1", authorizationKind: "scheduled_pipeline", humanApproval: false,
      stageJobId: automatic.jobId, stageFence: automatic.fencingToken, normalizeJobId: evidence.normalizeJobId,
      privateSummaryHash: result.summary_hash, publicSummaryHash: result.summary_hash,
      checks: { operatorAuthorized: true, officialHost: true, sourceIntegrity: true, summarySchema: true,
        automatedLegalAuditPassed: true, directIdentifierScreenPassed: true, automaticSummaryEligible: true },
      screeningLimit: "direct_identifier_patterns_only", legalAccuracyVerified: false };
  }
  if (iamPublication && editorial) {
    const ids = (config.WORLDCONS_NEURIS_PUBLIC_IAM_JOBS ?? "").split(",").filter(Boolean);
    if (!ids.length || ids.some(id => !UUID.test(id)) || new Set(ids).size !== ids.length ||
      !ids.includes(evidence.normalizeJobId) || iamPublication.normalizeJobId !== evidence.normalizeJobId ||
      iamPublication.evidenceHash !== evidence.evidenceHash || iamPublication.bodySha256 !== evidence.bodySha256 ||
      iamPublication.privateSummaryHash !== result.summary_hash || !/^[a-zA-Z0-9_-]{1,100}$/u.test(iamPublication.workflowInstanceId) ||
      typeof iamPublication.sourceReviewNote !== "string" || !iamPublication.sourceReviewNote.trim() ||
      iamPublication.sourceReviewNote.length > 300 || /[\u0000-\u001f\u007f]/u.test(iamPublication.sourceReviewNote)) throw Error("neuris.invalid_iam_publication_authorization");
    if (!publicSummaryJson || publicSummaryJson.length > 12000) throw Error("neuris.invalid_publication_summary");
    const screening = screenNeurisPrivateAiSource(body + "\n" + publicSummaryJson);
    if (Object.values(screening).some(count => count !== 0)) throw Error("neuris.source_identifiers_require_review");
    const reviewedAt = clock(), expiresAt = Date.parse(reviewedAt) + DAY;
    const publicSummaryHash = await sha256Canonical(summary);
    const approval = { review: { ...evidence, policy: NEURIS_OPERATOR_APPROVAL_POLICY, scope: "publish", decision: "approve",
      reviewerId: "cloudflare-iam-operator", authorizationKind: "iam_workflow", workflowInstanceId: iamPublication.workflowInstanceId,
      humanApproval: false, publicationAuthorized: true, summaryHash: result.summary_hash, publicSummaryHash,
      publicSummaryJson, editorialInputHash: await sha256Canonical(editorial), approvalSnapshotHash: version.approvalSnapshotHash,
      sourceReviewNote: iamPublication.sourceReviewNote, reviewedAt, expiresAt: new Date(expiresAt).toISOString(), screening,
      screeningLimit: "direct_identifier_patterns_only" } };
    iamReview = { approval, approvalHash: await sha256Canonical(approval), actorId: "cloudflare-iam-operator",
      note: iamPublication.sourceReviewNote, expiresAt };
    iamProof = { schema: "worldcons.neuris-operator-approval.v1", authorizationKind: "iam_workflow", humanApproval: false,
      operatorWorkflowInstanceId: iamPublication.workflowInstanceId, privateSummaryHash: result.summary_hash, publicSummaryHash,
      checks: { operatorAuthorized: true, officialHost: true, sourceIntegrity: true, summarySchema: true,
        automatedLegalAuditPassed: true, directIdentifierScreenPassed: true }, screeningLimit: "direct_identifier_patterns_only" };
  }
  const review = iamReview ?? await verifyReview(input.approval, config, "publish", { ...evidence,
    summaryHash: result.summary_hash, approvalSnapshotHash: version.approvalSnapshotHash },
    String(result.completed_at), clock());
  const requestId = "neuris-release:" + review.approvalHash;
  const proof = await prepareApprovalEvidence(core, input.articleId, snapshot, publicationPolicy, iamPublication || automatic ? "automatic" : "human", {
    ...(iamProof ?? { schema: "worldcons.human-approval.v1",
    checks: { reviewedExactSnapshot: true, officialHost: true, publicPermission: true, summarySchema: true,
      riskFlagsAcknowledged: true, piiReviewed: true, legalAccuracyReviewed: true, dataSafetyReviewed: true } }),
    actorId: review.actorId, note: review.note, requestId,
    riskFlags: summary.riskFlags, neurisReviewHash: review.approvalHash,
  }, clock(), autoStage ? { candidateId: autoStage.normalize.article_id, pipelineRunId: "ingest-stage:" + autoStage.job.id } : undefined);
  const published = await transitionArticlePublicationInD1(core, {
    articleId: input.articleId, targetState: "published", actorType: iamPublication || automatic ? "system" : "human", actorId: review.actorId,
    ...(iamPublication ? { provenanceActorType: "llm" as const, provenanceActorId: "editorial-assistant", modelRef: "gpt-6.2" } : {}),
    ...(automatic ? { provenanceActorType: "llm" as const, provenanceActorId: summary.aiMetadata!.provider, modelRef: summary.aiMetadata!.model } : {}),
    captureLegacy: true, expectedVersionRevision: 0, expectedPublicationRevision: 0,
    expectedLegacyUpdatedAt: String(article.updated_at), reason: review.note, idempotencyKey: requestId, e2eApproval: proof.context,
  }, {
    reviewedArticle: reviewed, approvalEvidence: proof.insert, clock,
    releaseStatements: (version, at) => {
      if (Date.parse(at) >= review.expiresAt) {
        throw Error("neuris.approval_expired");
      }
      return [
        core.prepare(`INSERT INTO bverfg_neuris_releases_v1
          (article_id,version_id,version_hash,approval_key,approval_hash,approval,observation,article_metadata,version_metadata,released_at)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(input.articleId, version.id, version.content_hash, proof.identity.approvalKey,
          review.approvalHash, canonicalJson(review.approval), canonicalJson(OBSERVATION_REMOVED), JSON.stringify(articleMetadata),
          version.source_metadata, at),
        core.prepare(`UPDATE articles SET status='summarized',review_state='approved',lifecycle_collection_state='source_text_ready',
          lifecycle_processing_state='complete',lifecycle_review_state='approved',translation_status='translated',
          collection_publishable=1,source_metadata=?,summarized_at=?,updated_at=? WHERE id=?`)
          .bind(JSON.stringify(articleMetadata), result.completed_at, at, input.articleId),
      ];
    },
  });
  if (!published.ok) throw Error("neuris.release_commit_failed");
  return { state: "published", ...evidence, versionId: published.data.versionId,
    generationId: published.data.generation?.generationId, searchState: "publication_committed" };
}
