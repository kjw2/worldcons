import { releaseTarget, RELEASE_POLICY } from "../e2e/reviewed-release-policy";
import { reviewPublication, type ReleaseArchive } from "./reviewed-release";
import {protectedSourceRequired,recordRemovalAuthority} from "../e2e/manual-approval";
import {franceConstitUrlId,franceLegifranceEvidenceMatches} from "@/lib/ingest/france-legifrance-identity";
import {SCOTUS_AUTOMATIC_POLICY,scotusAutomaticSnapshot} from "@/lib/ingest/scotus-automatic-policy";
import {SPAIN_PUBLISHED_CORRECTION_POLICY,verifySpainCorrectionSnapshot} from "@/lib/ingest/spain-published-correction";
import { SPAIN_PRIORITY_CORRECTION_POLICY, spainPriorityTarget, type SpainPriorityOfficial } from "@/lib/ingest/spain-priority-correction";
import { prepareSpainPriorityCorrection, readSpainPriorityReplay, spainPriorityRequestKey, type SpainPriorityCorrectionPlan } from "./spain-priority-correction";
import { SPAIN_REMAINING_POLICY } from "@/lib/ingest/spain-remaining-review";
import { spainRemainingTarget } from "@/lib/ingest/spain-remaining-manifest";
import { prepareSpainRemainingCorrection, readSpainRemainingReplay, spainRemainingRequestKey } from "./spain-remaining-correction";
import { prepareGermanCorrection, readGermanReplay, type GermanCorrectionEvidence } from "./germany-legacy-correction";
import { GERMANY_LEGACY_POLICY, GERMANY_LEGACY_SOURCE, germanEditionHash, germanLegacyTarget, germanRequestKey, type GermanTarget } from "@/lib/ingest/germany-legacy-correction";
import { germanJoinedTarget } from "@/lib/ingest/germany-legacy-correction";
import { GERMANY_JOINED_POLICY } from "@/lib/ingest/germany-joined-dockets";
import { GERMANY_COMPLETE_SOURCE_POLICY, germanCompleteTarget, germanCompleteRubrumTarget } from "@/lib/ingest/germany-complete-source";
import { GERMANY_ECLI_POLICY, germanEcliTarget } from "@/lib/ingest/germany-ecli-correction";
import { GERMANY_DISSENT_SUMMARY_POLICY, germanDissentSummaryTarget } from "@/lib/ingest/germany-dissent-summary";
import { GERMANY_SOURCE_FLAG_SUMMARY_POLICY, germanSourceFlagSummaryTarget } from "@/lib/ingest/germany-source-flag-summary";
import {NEURIS_DISSENT_SUPPLEMENT_POLICY,NEURIS_DISSENT_TARGET,verifyNeurisDissentSupplementSnapshot} from "@/lib/ingest/neuris-dissent-supplement";
import { PINPOINT_POLICY, PINPOINT_ACTOR, pinpointTarget, reasonReview, verifyPinpointSnapshot, pinpointArtifact, type CourtProof } from "@/lib/ingest/neuris-pinpoint";
import {
  automaticPublicationCandidates, GERMAN_STAGE_OWNERSHIP,
} from "../publication/automatic-eligibility";
import {HUMAN_APPROVAL_POLICY,NEURIS_OPERATOR_APPROVAL_POLICY,OFFICIAL_DATE_ONLY_POLICY,REMOVAL_AUTHORITY_POLICY,GERMAN_WEBSITE_POLICY,STAGED_APPROVAL_POLICY} from "../e2e/contracts";
import { websiteSnapshot, websiteProofMatches } from "../e2e/german-website-approval";
import { hasE2ETable } from "@/lib/cloudflare/e2e/generation-state";
import {
  assertSpainDateOnlyAuthorization,
  buildSpainDateOnlyApprovalEvidence,
  spainDateOnlyContentHash,
  spainDateOnlyDateOnly,
  spainDateOnlyEvidenceInsert,
  spainDateOnlyVersionId,
  validateSpainDateOnlyEvidence,
  type SpainDateOnlyApprovalEvidence,
} from "@/lib/ingest/spain-date-only-republication";
import type { SpainOfficialDateEvidence } from "@/lib/ingest/spain-decision-date-recovery";
import { approvalIdentity, approvalHashSchema, sha256Canonical, validE2EApproval } from "@/lib/cloudflare/e2e/contracts";
import { prepareGenerationCommit, readGenerationReplay } from "@/lib/cloudflare/e2e/generation-ledger";
import { articleLifecycleError } from "@/lib/article-lifecycle/errors";
import type {
  ArticleAttentionState,
  ArticleCollectionState,
  ArticleLifecycleResult,
  ArticleLifecycleReviewState,
  ArticleLifecycleSnapshot,
  ArticleLifecycleTransitionInput,
  ArticleLifecycleTransitionResult,
  ArticleProcessingState,
} from "@/lib/article-lifecycle/types";
import { articlePublicationError } from "@/lib/article-publication/errors";
import type {
  ArticlePublicationResult,
  ArticlePublicationSnapshot,
  ArticlePublicationState,
  ArticlePublicationTransitionInput,
  ArticlePublicationTransitionResult,
} from "@/lib/article-publication/types";
import type {
  D1RuntimeDatabase,
  D1RuntimePreparedStatement,
  D1RuntimeResult,
} from "@/lib/cloudflare/d1/runtime-binding";
import { m13ProfileValueForEnvVar } from "@/lib/cloudflare/m13/profile-override";
import { hasVerifiedSpainShortSourceEvidence, isSpainStrictSourceTextReview, isSpainPendingBodyReview, hasVerifiedSpainPendingBodySnapshot } from "@/lib/ingest/spain-short-source";

export const CORE_WRITE_AUTHORITY_ENV = "WORLDCONS_CORE_WRITE_AUTHORITY";
export const CORE_WRITE_CANARY_MARKER_ENV = "WORLDCONS_CORE_WRITE_CANARY_MARKER";
export const CORE_LIFECYCLE_BOUNDARY_PATH = "/v1/core/lifecycle";
export const CORE_PUBLICATION_BOUNDARY_PATH = "/v1/core/publication";

export type CoreWriteAuthority = "supabase" | "d1-canary" | "d1";

export interface CoreWriteAuthorityConfig {
  authority: CoreWriteAuthority;
}

interface RuntimeCoreWriteGlobal {
  __worldconsCoreWriteAuthorityV1?: CoreWriteAuthorityConfig;
}

function runtimeGlobal() {
  return globalThis as typeof globalThis & RuntimeCoreWriteGlobal;
}

export function resolveCoreWriteAuthorityConfig(
  environment: Record<string, string | undefined> = {},
): CoreWriteAuthorityConfig {
  if (m13ProfileValueForEnvVar(CORE_WRITE_AUTHORITY_ENV, environment) === "d1") return { authority: "d1" };
  const raw = environment[CORE_WRITE_AUTHORITY_ENV]?.trim().toLowerCase();
  return raw === "d1-canary" ? { authority: raw } : { authority: "d1" };
}

export function setRuntimeCoreWriteAuthorityConfig(config: CoreWriteAuthorityConfig) {
  runtimeGlobal().__worldconsCoreWriteAuthorityV1 = config;
}

export function getRuntimeCoreWriteAuthorityConfig(
  environment: Record<string, string | undefined> = process.env,
) {
  return runtimeGlobal().__worldconsCoreWriteAuthorityV1 ?? resolveCoreWriteAuthorityConfig(environment);
}

export function resolveCoreWriteCanaryMarker(
  environment: Record<string, string | undefined> = process.env,
) {
  const marker = environment[CORE_WRITE_CANARY_MARKER_ENV]?.trim();
  if (!marker) return false;
  if (marker === "1" || marker.toLowerCase() === "true") return true;
  const runId = environment.GITHUB_RUN_ID?.trim();
  return Boolean(runId && marker === runId);
}

export function shouldUseD1CoreWrite(
  config: CoreWriteAuthorityConfig,
  canary = resolveCoreWriteCanaryMarker(),
) {
  return config.authority === "d1" || (config.authority === "d1-canary" && canary);
}

type Row = Record<string, unknown>;

function asNumber(value: unknown) {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function nullableText(value: unknown) {
  return typeof value === "string" ? value : null;
}

function asBool(value: unknown) {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === "1") return true;
  if (value === 0 || value === "0") return false;
  return null;
}

function ensureSuccess(result: D1RuntimeResult, code: string) {
  if (result.success === false || result.error) throw new Error(code);
  return result;
}

async function one<T extends Row>(
  binding: D1RuntimeDatabase,
  sql: string,
  values: unknown[] = [],
): Promise<T | null> {
  const result = ensureSuccess(await binding.prepare(sql).bind(...values).all<T>(), "core_d1.read_failed");
  return (result.results?.[0] as T | undefined) ?? null;
}

function changes(result: D1RuntimeResult) {
  ensureSuccess(result, "core_d1.write_failed");
  const raw = result.meta?.changes;
  const n = typeof raw === "number" ? raw : Number(raw ?? 0);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("core_d1.invalid_changes");
  return n;
}

async function batch(binding: D1RuntimeDatabase, statements: D1RuntimePreparedStatement[]) {
  if (!binding.batch) throw new Error("core_d1.batch_unavailable");
  const results = await binding.batch(statements);
  for (const result of results) {
    if (result.error?.includes("e2e_commit_snapshot_match")) throw new Error("e2e_commit_snapshot_match");
    ensureSuccess(result, "core_d1.batch_failed");
  }
  return results;
}

function decimalIdentity() {
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return (BigInt(Date.now()) * 1_000_000n + BigInt(random[0] % 1_000_000)).toString();
}

async function sha256Hex(input: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));
  return [...digest].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function deterministicVersionId(articleId: string, contentHash: string) {
  const hash = await sha256Hex(`${articleId}:${contentHash}`);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function jsonObject(value: unknown) {
  if (typeof value !== "string") return value && typeof value === "object" ? value as Record<string, unknown> : {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function approvalSourceMetadata(value: unknown, includeApprovalSafety = false, includeSpainPriorityCorrection = false,
  includeSpainRemainingCorrection = false) {
  const source = jsonObject(value);
  const collection = jsonObject(source.collection);
  const safety = jsonObject(source.collectionSafety);
  const catalog = jsonObject(source.catalog);
  const legifrance = jsonObject(source.legifrance);
  const officialConstit = Object.fromEntries(
    ["policy","fond","id","publicUrl","decisionDate","caseNumber","referenceStem","ecli","bodyHash","detailVerified","provider","licence","nor","nature","dereferenced"]
      .filter(key => typeof legifrance[key] === "string" || typeof legifrance[key] === "boolean")
      .map(key => [key, legifrance[key]]),
  );
  return {
    ...(jsonObject(source.neurisDissentSupplement).policy===NEURIS_DISSENT_SUPPLEMENT_POLICY?{
      neurisDissentSupplement:jsonObject(source.neurisDissentSupplement)
    }:{}),
    ...(jsonObject(source.spainSummaryCorrection).policy===SPAIN_PUBLISHED_CORRECTION_POLICY?{
      spainSummaryCorrection:jsonObject(source.spainSummaryCorrection),hjId:source.hjId
    }:{}),
    ...(includeSpainPriorityCorrection && jsonObject(source.spainPriorityCorrection).policy === SPAIN_PRIORITY_CORRECTION_POLICY ? {
      spainPriorityCorrection: jsonObject(source.spainPriorityCorrection), hjId: source.hjId, ecli: source.ecli,
    } : {}),
    ...(includeSpainRemainingCorrection && jsonObject(source.spainRemainingCorrection).policy === SPAIN_REMAINING_POLICY ? {
      spainRemainingCorrection: jsonObject(source.spainRemainingCorrection), hjId: source.hjId,
      ...(source.ecli !== undefined ? { ecli: source.ecli } : {}),
    } : {}),
    ...(jsonObject(source.scotusAutomatic).policy===SCOTUS_AUTOMATIC_POLICY?{
      scotusAutomatic:jsonObject(source.scotusAutomatic),docket:source.docket,officialPdf:jsonObject(source.officialPdf)
    }:{}),
    ...(source.legifrance !== undefined ? { legifrance: officialConstit } : {}),
    ...(includeApprovalSafety && source.sourceTextStatus !== undefined ? { sourceTextStatus: source.sourceTextStatus } : {}),
    ...(includeApprovalSafety && safety.publishable !== undefined ? { collectionSafety: { publishable: safety.publishable } } : {}),
    ...(includeApprovalSafety && catalog.sourceOnly !== undefined ? { catalog: { sourceOnly: catalog.sourceOnly } } : {}),
    ...(source.resolutionType !== undefined ? { resolutionType: source.resolutionType } : {}),
    ...(source.caseNumber !== undefined ? { caseNumber: source.caseNumber } : {}),
    ...(source.boeUsedForFiltering !== undefined ? { boeUsedForFiltering: source.boeUsedForFiltering } : {}),
    ...(source.boePublishedAt !== undefined ? { boePublishedAt: source.boePublishedAt } : {}),
    ...(source.referenceBoe !== undefined ? { referenceBoe: source.referenceBoe } : {}),
    ...(source.boeNumber !== undefined ? { boeNumber: source.boeNumber } : {}),
    ...(source.boeUrl !== undefined ? { boeUrl: source.boeUrl } : {}),
    collection: {
      ...(collection.strategy !== undefined ? { strategy: collection.strategy } : {}),
      ...(collection.confidence !== undefined ? { confidence: collection.confidence } : {}),
      ...(collection.sourceUrlVerified !== undefined ? { sourceUrlVerified: collection.sourceUrlVerified } : {}),
      ...(collection.publishable !== undefined ? { publishable: collection.publishable } : {}),
      ...(collection.sourceTextAvailable !== undefined ? { sourceTextAvailable: collection.sourceTextAvailable } : {}),
      ...(collection.strictSourceTextAvailable !== undefined ? { strictSourceTextAvailable: collection.strictSourceTextAvailable } : {}),
      ...(collection.sourceTextPolicy !== undefined ? { sourceTextPolicy: collection.sourceTextPolicy } : {}),
      ...(collection.robotsDisallowed !== undefined ? { robotsDisallowed: collection.robotsDisallowed } : {}),
    },
  };
}

function safeErrorMetadata(value: unknown, errorClass: unknown) {
  const source = jsonObject(value);
  const result: Record<string, unknown> = {};
  if (typeof errorClass === "string" && /^[a-z][a-z0-9._-]{0,119}$/u.test(errorClass)) result.errorClass = errorClass;
  if (typeof source.retryable === "boolean") result.retryable = source.retryable;
  if (typeof source.requestedProvider === "string" && source.requestedProvider.length <= 80) result.requestedProvider = source.requestedProvider;
  if (typeof source.requestedModel === "string" && source.requestedModel.length <= 200) result.requestedModel = source.requestedModel;
  return result;
}

function lifecycleSnapshot(row: Row): ArticleLifecycleSnapshot {
  return {
    articleId: String(row.article_id ?? row.id ?? ""),
    revision: asNumber(row.lifecycle_revision ?? row.revision),
    collectionState: nullableText(row.lifecycle_collection_state ?? row.collection_state) as ArticleCollectionState | null,
    processingState: nullableText(row.lifecycle_processing_state ?? row.processing_state) as ArticleProcessingState | null,
    reviewState: nullableText(row.lifecycle_review_state ?? row.review_state) as ArticleLifecycleReviewState | null,
    attentionState: nullableText(row.lifecycle_attention_state ?? row.attention_state) as ArticleAttentionState | null,
    attentionCode: nullableText(row.lifecycle_attention_code ?? row.attention_code),
    attentionRetryable: asBool(row.lifecycle_attention_retryable ?? row.attention_retryable),
    attentionSeverity: nullableText(row.lifecycle_attention_severity ?? row.attention_severity) as ArticleLifecycleSnapshot["attentionSeverity"],
    attentionSource: nullableText(row.lifecycle_attention_source ?? row.attention_source) as ArticleLifecycleSnapshot["attentionSource"],
  };
}

function axisAllowed(axis: "collection" | "processing" | "review", from: string | null, to: string, source: string) {
  if (!from || from === to || source === "backfill.reconcile") return true;
  if (axis === "collection") {
    if (from === "discovered") return ["metadata_only", "source_fetched", "source_text_ready"].includes(to);
    if (from === "metadata_only") return ["source_fetched", "source_text_ready"].includes(to);
    if (from === "source_fetched") return ["metadata_only", "source_text_ready"].includes(to);
    if (from === "source_text_ready") return to === "metadata_only" && source === "ingestion.refresh";
  }
  if (axis === "processing") {
    if (from === "not_ready") return ["ready", "complete"].includes(to);
    if (from === "ready") return ["not_ready", "running", "complete"].includes(to);
    if (from === "running") return ["ready", "complete"].includes(to);
    if (from === "complete") return (to === "ready" && ["ingestion.refresh", "summary.resummary"].includes(source))
      || (to === "running" && source === "summary.resummary");
  }
  if (axis === "review") {
    if (from === "unreviewed") return ["needs_review", "approved_for_processing", "approved", "closed_private"].includes(to);
    if (from === "needs_review") return ["approved_for_processing", "approved", "closed_private"].includes(to);
    if (from === "approved_for_processing") return ["needs_review", "approved", "closed_private"].includes(to);
    if (from === "approved") return ["needs_review", "closed_private"].includes(to);
    if (from === "closed_private") return ["needs_review", "approved_for_processing", "approved"].includes(to);
  }
  return false;
}

export async function readArticleLifecycleFromD1(
  binding: D1RuntimeDatabase,
  articleId: string,
): Promise<ArticleLifecycleResult<ArticleLifecycleSnapshot>> {
  try {
    const row = await one<Row>(
      binding,
      "SELECT id,lifecycle_revision,lifecycle_collection_state,lifecycle_processing_state,lifecycle_review_state,lifecycle_attention_state,lifecycle_attention_code,lifecycle_attention_retryable,lifecycle_attention_severity,lifecycle_attention_source FROM articles WHERE id = ?",
      [articleId],
    );
    return row
      ? { ok: true, data: lifecycleSnapshot(row) }
      : { ok: false, error: articleLifecycleError("not_found") };
  } catch {
    return { ok: false, error: articleLifecycleError("unavailable") };
  }
}

interface ArticleLifecycleInternalSourceProof {
  spainShortSource?: {
    url: string;
    metadata: Record<string, unknown>;
    text: string;
  };
  spainPendingBody?: { url: string; metadata: Record<string, unknown>; text: string };
}

export async function transitionArticleLifecycleInD1(
  binding: D1RuntimeDatabase,
  input: ArticleLifecycleTransitionInput,
  atomicBefore: D1RuntimePreparedStatement[] = [],
  internalProof?: ArticleLifecycleInternalSourceProof,
): Promise<ArticleLifecycleResult<ArticleLifecycleTransitionResult>> {
  try {
    const existing = await one<Row>(
      binding,
      "SELECT article_id,to_revision,collection_state,processing_state,review_state,attention_state,attention_code,attention_retryable,attention_severity,attention_source FROM article_lifecycle_events_p2 WHERE article_id = ? AND idempotency_key = ?",
      [input.articleId, input.idempotencyKey],
    );
    if (existing) {
      return { ok: true, data: { ...lifecycleSnapshot(existing), revision: asNumber(existing.to_revision), applied: false, idempotent: true } };
    }
    const article = await one<Row>(binding, "SELECT * FROM articles WHERE id = ?", [input.articleId]);
    if (!article) return { ok: false, error: articleLifecycleError("not_found") };
    const current = lifecycleSnapshot(article);
    if (current.revision !== input.expectedRevision) return { ok: false, error: articleLifecycleError("stale_revision") };

    const collectionState = input.collectionState ?? current.collectionState;
    const processingState = input.processingState ?? current.processingState;
    const reviewState = input.reviewState ?? current.reviewState;
    let spainShortSourceRecovery = false;
    if (input.reasonCode === "spain_short_source_gate_resolved" || input.reasonCode === "spain_pending_body_gate_resolved") {
      const pendingBody = input.reasonCode === "spain_pending_body_gate_resolved";
      const proof = pendingBody ? internalProof?.spainPendingBody : internalProof?.spainShortSource;
      let oldMetadata: Record<string, unknown> | null = null;
      if (typeof article.source_metadata === "string") {
        try {
          const parsed: unknown = JSON.parse(article.source_metadata);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) oldMetadata = parsed as Record<string, unknown>;
        } catch {
          oldMetadata = null;
        }
      }
      if (!proof || atomicBefore.length < 2
        || input.source !== "ingestion.refresh" || input.actorType !== "ingestion"
        || input.actorId !== "worldcons-ingest-native-v1"
        || article.source_key !== "es-tribunal-constitucional"
        || article.status !== "metadata_only" || article.review_state !== "needs_triage"
        || article.summary_json !== null || article.current_version_id != null
        || current.collectionState !== "metadata_only" || current.processingState !== "not_ready"
        || current.reviewState !== "needs_review"
        || current.attentionState !== "active" || current.attentionCode !== "collection.metadata_only"
        || current.attentionRetryable !== true || current.attentionSource !== "collection"
        || collectionState !== "source_text_ready" || processingState !== "ready" || reviewState !== "unreviewed"
        || input.attention?.operation !== "clear"
        || input.attention.resolvesCodes.length !== 1 || input.attention.resolvesCodes[0] !== "collection.metadata_only"
        || !oldMetadata || typeof article.canonical_url !== "string"
        || (pendingBody
          ? (!isSpainPendingBodyReview(oldMetadata.review) || proof.url !== article.canonical_url ||
            !(await hasVerifiedSpainPendingBodySnapshot(proof.metadata,proof.text,proof.url,true,oldMetadata)))
          : (!isSpainStrictSourceTextReview(oldMetadata.review) ||
            !hasVerifiedSpainShortSourceEvidence(proof.metadata,proof.text,proof.url) ||
            !hasVerifiedSpainShortSourceEvidence(proof.metadata,proof.text,article.canonical_url)))) {
        return { ok: false, error: articleLifecycleError("illegal_transition") };
      }
      // The native caller also repeats these publication/version predicates in
      // its source CAS so a concurrent publication aborts the atomic batch.
      const artifacts = await one<Row>(
        binding,
        "SELECT EXISTS(SELECT 1 FROM article_publications_p3 WHERE article_id=?) AS has_publication, EXISTS(SELECT 1 FROM article_content_versions_p3 WHERE article_id=?) AS has_version",
        [input.articleId, input.articleId],
      );
      if (!artifacts || artifacts.has_publication !== 0 || artifacts.has_version !== 0) {
        return { ok: false, error: articleLifecycleError("illegal_transition") };
      }
      spainShortSourceRecovery = true;
    }
    let attentionState = current.attentionState;
    let attentionCode = current.attentionCode;
    let attentionRetryable = current.attentionRetryable;
    let attentionSeverity = current.attentionSeverity;
    let attentionSource = current.attentionSource;
    const attention = input.attention ?? { operation: "keep" as const };
    const now = new Date().toISOString();
    let attentionRaisedAt = nullableText(article.lifecycle_attention_raised_at);
    let attentionClearedAt = nullableText(article.lifecycle_attention_cleared_at);
    if (attention.operation === "raise" || attention.operation === "quarantine") {
      attentionState = attention.operation === "quarantine" ? "anomaly" : "active";
      attentionCode = attention.code;
      attentionRetryable = attention.retryable;
      attentionSeverity = attention.severity;
      attentionSource = attention.source;
      attentionRaisedAt = now;
      attentionClearedAt = null;
    } else if (
      attention.operation === "clear"
      && (current.attentionState === "active" || current.attentionState === "anomaly")
      && current.attentionCode
      && attention.resolvesCodes.includes(current.attentionCode)
    ) {
      attentionState = "clear";
      attentionCode = null;
      attentionRetryable = null;
      attentionSeverity = null;
      attentionSource = null;
      attentionClearedAt = now;
    }
    if (!attentionState && collectionState && processingState && reviewState) attentionState = "clear";
    if (attentionState !== "anomaly") {
      if (!collectionState || !processingState || !reviewState) return { ok: false, error: articleLifecycleError("illegal_transition") };
      if (!axisAllowed("collection", current.collectionState, collectionState, input.source)
        || !axisAllowed("processing", current.processingState, processingState, input.source)
        || (!axisAllowed("review", current.reviewState, reviewState, input.source) && !spainShortSourceRecovery)) {
        return { ok: false, error: articleLifecycleError("illegal_transition") };
      }
      if (processingState !== "not_ready" && collectionState !== "source_text_ready") {
        return { ok: false, error: articleLifecycleError("illegal_transition") };
      }
      if (["approved_for_processing", "approved"].includes(reviewState) && collectionState !== "source_text_ready") {
        return { ok: false, error: articleLifecycleError("illegal_transition") };
      }
    }
    const applied = JSON.stringify([
      collectionState, processingState, reviewState, attentionState, attentionCode,
      attentionRetryable, attentionSeverity, attentionSource,
    ]) !== JSON.stringify([
      current.collectionState, current.processingState, current.reviewState, current.attentionState,
      current.attentionCode, current.attentionRetryable, current.attentionSeverity, current.attentionSource,
    ]);
    const revision = current.revision + (applied ? 1 : 0);
    const statements: D1RuntimePreparedStatement[] = [...atomicBefore];
    if (applied) {
      statements.push(binding.prepare(
        "UPDATE articles SET lifecycle_collection_state=?,lifecycle_processing_state=?,lifecycle_review_state=?,lifecycle_attention_state=?,lifecycle_attention_code=?,lifecycle_attention_retryable=?,lifecycle_attention_severity=?,lifecycle_attention_source=?,lifecycle_attention_raised_at=?,lifecycle_attention_cleared_at=?,lifecycle_revision=?,lifecycle_changed_at=?,lifecycle_collection_changed_at=CASE WHEN lifecycle_collection_state IS NOT ? THEN ? ELSE lifecycle_collection_changed_at END,lifecycle_processing_changed_at=CASE WHEN lifecycle_processing_state IS NOT ? THEN ? ELSE lifecycle_processing_changed_at END,lifecycle_review_changed_at=CASE WHEN lifecycle_review_state IS NOT ? THEN ? ELSE lifecycle_review_changed_at END,lifecycle_attention_changed_at=CASE WHEN lifecycle_attention_state IS NOT ? OR lifecycle_attention_code IS NOT ? THEN ? ELSE lifecycle_attention_changed_at END WHERE id=? AND CAST(lifecycle_revision AS INTEGER)=?",
      ).bind(
        collectionState, processingState, reviewState, attentionState, attentionCode,
        attentionRetryable === null ? null : Number(attentionRetryable), attentionSeverity, attentionSource, attentionRaisedAt, attentionClearedAt,
        revision, now, collectionState, now, processingState, now, reviewState, now,
        attentionState, attentionCode, now, input.articleId, current.revision,
      ));
    }
    const eventValues = [
      decimalIdentity(), input.articleId, input.idempotencyKey, String(current.revision), String(revision),
      input.actorType, input.actorId ?? null, input.source, input.reasonCode, Number(applied),
      collectionState, processingState, reviewState, attentionState, attentionCode,
      attentionRetryable === null ? null : Number(attentionRetryable), attentionSeverity, attentionSource, now,
    ];
    statements.push(applied
      ? binding.prepare(
          "INSERT INTO article_lifecycle_events_p2 (id,article_id,idempotency_key,from_revision,to_revision,actor_type,actor_id,transition_source,reason_code,applied,collection_state,processing_state,review_state,attention_state,attention_code,attention_retryable,attention_severity,attention_source,occurred_at) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM articles WHERE id=? AND CAST(lifecycle_revision AS INTEGER)=?)",
        ).bind(...eventValues, input.articleId, revision)
      : binding.prepare(
          "INSERT INTO article_lifecycle_events_p2 (id,article_id,idempotency_key,from_revision,to_revision,actor_type,actor_id,transition_source,reason_code,applied,collection_state,processing_state,review_state,attention_state,attention_code,attention_retryable,attention_severity,attention_source,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ).bind(...eventValues));
    const results = await batch(binding, statements);
    if (applied && (changes(results[atomicBefore.length]) !== 1 || changes(results[atomicBefore.length + 1]) !== 1)) {
      return { ok: false, error: articleLifecycleError("stale_revision") };
    }
    return {
      ok: true,
      data: {
        articleId: input.articleId,
        revision,
        collectionState,
        processingState,
        reviewState,
        attentionState,
        attentionCode,
        attentionRetryable,
        attentionSeverity,
        attentionSource,
        applied,
        idempotent: false,
      },
    };
  } catch {
    return { ok: false, error: articleLifecycleError("unavailable") };
  }
}

function publicationSnapshot(row: Row): ArticlePublicationSnapshot {
  return {
    articleId: String(row.article_id ?? ""),
    versionRevision: asNumber(row.version_revision),
    publicationRevision: asNumber(row.publication_revision),
    publicationState: nullableText(row.publication_state) as ArticlePublicationState | null,
    legacyUpdatedAt: String(row.legacy_updated_at ?? ""),
  };
}

function publicationTransitionAllowed(
  from: ArticlePublicationState | null,
  to: ArticlePublicationState,
  actorType: string,
  versionChanged: boolean,
) {
  if (!from) return ["draft", "in_review"].includes(to) || (to === "published" && ["compatibility", "backfill"].includes(actorType));
  if (from === to) return versionChanged;
  if (from === "draft") return to === "in_review" || (to === "published" && ["compatibility", "backfill"].includes(actorType));
  if (from === "in_review") return ["draft", "published", "withdrawn"].includes(to);
  if (from === "published") return to === "withdrawn";
  if (from === "withdrawn") return to === "in_review" || (to === "published" && ["human", "compatibility", "backfill"].includes(actorType));
  return false;
}

function publicationEligible(article: Row, version: Row, verifiedNeuris = false) {
  const metadata = jsonObject(version.source_metadata);
  const collection = jsonObject(metadata.collection);
  const language = String(article.original_language ?? version.original_language ?? "").trim().toLowerCase();
  const translationStatus = nullableText(article.translation_status);
  const translationReady = language === "ko"
    ? translationStatus === null || translationStatus === "not_required" || translationStatus === "translated"
    : translationStatus === "translated" || (translationStatus === null && article.status === "summarized" && Boolean(article.summary_json));
  return translationReady
    && article.lifecycle_collection_state === "source_text_ready"
    && article.lifecycle_processing_state === "complete"
    && ["unreviewed", "approved"].includes(String(article.lifecycle_review_state ?? ""))
    && article.lifecycle_attention_state === "clear"
    && String(version.slug ?? "").trim().length > 0
    && String(version.source_key ?? "").trim().length > 0
    && String(version.jurisdiction ?? "").trim().length > 0
    && String(version.institution_name ?? "").trim().length > 0
    && String(version.original_url ?? "").trim().length > 0
    && String(version.canonical_url ?? "").trim().length > 0
    && String(version.original_language ?? "").trim().length > 0
    && String(version.korean_title ?? version.original_title ?? "").trim().length > 0
    && Boolean(version.summary_json)
    && (String(version.cleaned_text ?? "").trim().length >= 500 ||
      (verifiedNeuris && article.source_key === "de-bverfg" &&
        ["short","order_only"].includes(String(jsonObject(jsonObject(article.source_metadata).neurisPromotion).sourceTextKind)) &&
        String(version.cleaned_text ?? "").trim().length > 0))
    && collection.publishable === true
    && collection.sourceTextAvailable === true
    && collection.sourceUrlVerified === true
    && collection.robotsDisallowed !== true
    && collection.strategy !== "seed";
}

export async function readArticlePublicationSnapshotFromD1(
  binding: D1RuntimeDatabase,
  articleId: string,
): Promise<ArticlePublicationResult<ArticlePublicationSnapshot>> {
  try {
    const row = await one<Row>(
      binding,
      `SELECT a.id AS article_id,a.updated_at AS legacy_updated_at,
        CASE
          WHEN CAST(COALESCE(v4.current_revision,'0') AS INTEGER) > CAST(COALESCE(h.current_revision,'0') AS INTEGER)
            THEN v4.current_revision
          ELSE COALESCE(h.current_revision,'0')
        END AS version_revision,
        COALESCE(p.revision,0) AS publication_revision,p.state AS publication_state
       FROM articles a
       LEFT JOIN article_version_heads_p3 h ON h.article_id=a.id
       LEFT JOIN article_revision_heads_v4 v4 ON v4.article_id=a.id
       LEFT JOIN article_publications_p3 p ON p.article_id=a.id
       WHERE a.id=?`,
      [articleId],
    );
    return row ? { ok: true, data: publicationSnapshot(row) } : { ok: false, error: articlePublicationError("not_found") };
  } catch {
    return { ok: false, error: articlePublicationError("unavailable") };
  }
}

async function auditStatements(
  binding: D1RuntimeDatabase,
  articleId: string,
  events: Array<{
    eventType: string;
    versionId: string | null;
    publicationId: string | null;
    publicationRevision: number | null;
    actorType: string;
    actorId: string | null;
    reason: string;
    requestId: string | null;
    correlationId: string | null;
    metadata: Record<string, unknown>;
    occurredAt: string;
  }>,
) {
  const previous = await one<Row>(
    binding,
    "SELECT ledger_revision,entry_hash FROM article_audit_ledger_p3 WHERE article_id=? ORDER BY CAST(ledger_revision AS INTEGER) DESC LIMIT 1",
    [articleId],
  );
  let revision = asNumber(previous?.ledger_revision);
  let previousHash = nullableText(previous?.entry_hash);
  const statements: D1RuntimePreparedStatement[] = [];
  for (const event of events) {
    revision += 1;
    const metadata = JSON.stringify(event.metadata);
    const entryHash = await sha256Hex([
      articleId, String(revision), event.eventType, event.versionId ?? "", event.publicationId ?? "",
      event.publicationRevision === null ? "" : String(event.publicationRevision), event.actorType,
      event.actorId ?? "", event.reason, event.requestId ?? "", event.correlationId ?? "",
      metadata, previousHash ?? "", event.occurredAt,
    ].join("|"));
    statements.push(binding.prepare(
      "INSERT INTO article_audit_ledger_p3 (id,article_id,ledger_revision,event_type,article_version_id,publication_id,publication_revision,actor_type,actor_id,reason,request_id,correlation_id,safe_metadata,previous_entry_hash,entry_hash,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(
      decimalIdentity(), articleId, String(revision), event.eventType, event.versionId,
      event.publicationId, event.publicationRevision === null ? null : String(event.publicationRevision),
      event.actorType, event.actorId, event.reason, event.requestId, event.correlationId,
      metadata, previousHash, entryHash, event.occurredAt,
    ));
    previousHash = entryHash;
  }
  return statements;
}

/** Internal capability from the verified NeuRIS release handler. Never decoded from request input. */
export interface NeurisPublicationCommit {
  reviewedArticle: Row;
  approvalEvidence: D1RuntimePreparedStatement;
  clock: () => string;
  releaseStatements: (version: Row, now: string) => D1RuntimePreparedStatement[];
}

/** Internal source repair, preserving the sealed Core and original release. */
export interface NeurisDissentSupplementCommit {
  pinpoint?: { court: CourtProof; reviewHash: string };
  reviewedArticle: Row;
  approvalEvidence: (version:Row)=>Promise<D1RuntimePreparedStatement>;
  // Internal IAM workflow only. Never expose database error text via public API.
  onFailure?: (reason:string)=>void;
}

export async function publishSpainPriorityCorrectionInD1(
  core: D1RuntimeDatabase, search: D1RuntimeDatabase, articleId: string, official: SpainPriorityOfficial,
) {
  const target = spainPriorityTarget(articleId);
  if (!target) throw Error("spain_priority.target_not_allowed");
  const replay = await readSpainPriorityReplay(core, target, official);
  if (replay) return replay;
  const plan = await prepareSpainPriorityCorrection(core, search, target, official,
    metadata => approvalSourceMetadata(metadata, true, true));
  const { source } = target;
  const policy = SPAIN_PRIORITY_CORRECTION_POLICY;
  const result = await transitionArticlePublication(core, {
    articleId, expectedVersionRevision: source.archivedVersionRevision, expectedPublicationRevision: source.publicationRevision,
    idempotencyKey: spainPriorityRequestKey(target), targetState: "published", captureLegacy: true,
    actorType: "compatibility", actorId: policy, provenanceActorType: "import", provenanceActorId: policy, promptRef: policy,
    reason: "Correct the exact HJ disposition and reasoning using the verified current Core source.",
    safeMetadata: { previousVersionId: source.archivedVersionId, officialEvidenceHash: plan.sourceArtifactHash, humanApproval: false },
    e2eApproval: plan.e2eApproval,
  }, undefined, undefined, plan);
  if (!result.ok) throw Error("spain_priority.publication:" + result.error.code);
  const generation = result.data.generation;
  if (!generation?.searchRepairOutboxId) throw Error("spain_priority.outbox_missing");
  return {
    articleId, versionId: result.data.versionId, publicationRevision: result.data.publicationRevision,
    generationId: generation.generationId, outboxId: generation.searchRepairOutboxId, replay: result.data.idempotent,
  };
}

export async function publishSpainRemainingCorrectionInD1(
  core: D1RuntimeDatabase, search: D1RuntimeDatabase, articleId: string, ledgerHash: string, official: SpainPriorityOfficial,
) {
  if (!/^[a-f0-9]{64}$/u.test(ledgerHash)) throw Error("spain_remaining.invalid_ledger_hash");
  const target = await spainRemainingTarget(articleId, ledgerHash);
  if (!target) throw Error("spain_remaining.target_not_allowed");
  const replay = await readSpainRemainingReplay(core, search, target, official);
  if (replay) return replay;
  const plan = await prepareSpainRemainingCorrection(core, search, target, official,
    metadata => approvalSourceMetadata(metadata, true, false, true));
  const { evidence } = target;
  const policy = SPAIN_REMAINING_POLICY;
  const result = await transitionArticlePublication(core, {
    articleId, expectedVersionRevision: evidence.versionRevision, expectedPublicationRevision: evidence.publicationRevision,
    idempotencyKey: spainRemainingRequestKey(target), targetState: "published", captureLegacy: true,
    actorType: "compatibility", actorId: policy, provenanceActorType: "import", provenanceActorId: policy, promptRef: policy,
    reason: "Publish the reviewed correction on the exact verified Spain HJ source snapshot.",
    safeMetadata: { previousVersionId: evidence.versionId, officialEvidenceHash: plan.sourceArtifactHash, humanApproval: false },
    e2eApproval: plan.e2eApproval,
  }, undefined, undefined, plan);
  if (!result.ok) throw Error("spain_remaining.publication:" + result.error.code);
  const generation = result.data.generation;
  if (!generation?.searchRepairOutboxId) throw Error("spain_remaining.outbox_missing");
  return {
    articleId, versionId: result.data.versionId, publicationRevision: result.data.publicationRevision,
    generationId: generation.generationId, outboxId: generation.searchRepairOutboxId, replay: result.data.idempotent,
  };
}

export function transitionArticlePublicationInD1(
  binding: D1RuntimeDatabase,
  input: ArticlePublicationTransitionInput,
  neuris?: NeurisPublicationCommit,
  supplement?: NeurisDissentSupplementCommit,
): Promise<ArticlePublicationResult<ArticlePublicationTransitionResult>> {
  return transitionArticlePublication(binding, input, neuris, supplement);
}

/** Fixed-cohort German website correction. Evidence and writes share the P3 transaction. */
export async function publishGermanLegacyCorrectionInD1(binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, articleId: string) {
  const target = germanLegacyTarget(articleId);
  if (!target) throw Error("german_legacy.target_not_allowed");
  return publishExactGermanCorrection(binding, evidence, target);
}

export async function publishGermanCompleteSourceInD1(binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, articleId: string) {
  const target = germanCompleteTarget(articleId);
  if (!target) throw Error("german_complete.target_not_allowed");
  return publishExactGermanCorrection(binding, evidence, target);
}

export async function publishGermanCompleteRubrumInD1(binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, articleId: string) {
  const target = germanCompleteRubrumTarget(articleId);
  if (!target) throw Error("german_rubrum.target_not_allowed");
  return publishExactGermanCorrection(binding, evidence, target);
}

export async function publishGermanEcliCorrectionInD1(binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, articleId: string) {
  const target = germanEcliTarget(articleId);
  if (!target) throw Error("german_ecli.target_not_allowed");
  return publishExactGermanCorrection(binding, evidence, target);
}

export async function publishGermanJoinedDocketsInD1(binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, articleId: string) {
  const target = germanJoinedTarget(articleId);
  if (!target) throw Error("german_joined.target_not_allowed");
  return publishExactGermanCorrection(binding, evidence, target);
}

export async function publishGermanDissentSummaryInD1(binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, articleId: string) {
  const target = germanDissentSummaryTarget(articleId);
  if (!target) throw Error("german_dissent_summary.target_not_allowed");
  return publishExactGermanCorrection(binding, evidence, target);
}

export async function publishGermanSourceFlagSummaryInD1(binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence, articleId: string) {
  const target = germanSourceFlagSummaryTarget(articleId);
  if (!target) throw Error("german_source_flag_summary.target_not_allowed");
  return publishExactGermanCorrection(binding, evidence, target);
}

async function publishExactGermanCorrection(
  binding: D1RuntimeDatabase, evidence: GermanCorrectionEvidence,
  target: GermanTarget,
) {
  const articleId = target.id;
  const replay = await readGermanReplay(binding, evidence, target);
  if (replay) return replay;
  let plan;
  try {
    plan = await prepareGermanCorrection(binding, evidence, target);
  } catch (error) {
    const raced = await readGermanReplay(binding, evidence, target);
    if (raced) return raced;
    throw error;
  }
  const policy = plan.e2eApproval.policyVersion;
  const result = await transitionArticlePublication(binding, {
    articleId, expectedVersionRevision: target.versionRevision, expectedPublicationRevision: target.publicationRevision,
    expectedLegacyUpdatedAt: String(plan.article.updated_at), idempotencyKey: germanRequestKey(target),
    targetState: "published", captureLegacy: true, actorType: "compatibility", actorId: policy,
    provenanceActorType: "import", provenanceActorId: policy, promptRef: policy,
    reason: target.kind === "joined" ? "Index the verified dockets of the published German decision." :
      "Apply the source-bound German legacy correction while preserving immutable publication history.",
    safeMetadata: { previousVersionId: target.versionId, sourceArtifactHash: plan.sourceArtifactHash, humanApproval: false },
    e2eApproval: plan.e2eApproval,
  }, undefined, undefined, undefined, plan);
  if (!result.ok) {
    const raced = await readGermanReplay(binding, evidence, target);
    if (raced) return raced;
    throw Error("german_legacy.publication:" + result.error.code);
  }
  if (result.data.idempotent) {
    const committed = await readGermanReplay(binding, evidence, target);
    if (!committed) throw Error("german_legacy.replay_changed");
    return committed;
  }
  const { versionId, publicationRevision, generation } = result.data;
  if (!generation?.searchRepairOutboxId) throw Error("german_legacy.outbox_missing");
  return { articleId, versionId, publicationRevision, generationId: generation.generationId,
    outboxId: generation.searchRepairOutboxId, replay: false };
}

export async function commitReviewedPublication(core: D1RuntimeDatabase, ingest: D1RuntimeDatabase,
  bucket: ReleaseArchive, id: string, seal: string) {
  const target = await releaseTarget(id,seal);
  const plan = await reviewPublication(core,ingest,bucket,target);
  if (plan.state === "recorded") return plan;
  const result = await transitionArticlePublication(core,{
    articleId:id, expectedVersionRevision:Number(plan.archived.revision), expectedPublicationRevision:plan.revision,
    idempotencyKey:"official-identity:"+target.version, targetState:"published", captureLegacy:true,
    actorType:"compatibility", actorId:RELEASE_POLICY, provenanceActorType:"import", provenanceActorId:RELEASE_POLICY,
    reason:"Correct the exact published French decision identity using its official record and archived ECLI.",
    safeMetadata:{previousVersionId:target.version,officialContext:target.context,humanApproval:false},
    e2eApproval:plan.e2eApproval,
  },undefined,undefined,plan);
  if (!result.ok) throw Error("reviewed_release.publication:"+result.error.code);
  const receipt=result.data.generation;
  if(!receipt?.searchRepairOutboxId) throw Error("reviewed_release.missing_outbox");
  return {state:"recorded",articleId:id,versionId:result.data.versionId,generationId:receipt.generationId,
    outboxId:receipt.searchRepairOutboxId,replay:result.data.idempotent};
}

async function transitionArticlePublication(
  binding: D1RuntimeDatabase,
  input: ArticlePublicationTransitionInput,
  neuris?: NeurisPublicationCommit,
  supplement?: NeurisDissentSupplementCommit,
  spainExact?: SpainPriorityCorrectionPlan | Awaited<ReturnType<typeof prepareSpainRemainingCorrection>> |
    Extract<Awaited<ReturnType<typeof reviewPublication>>, {state:"prepare"}>,
  germanExact?: Awaited<ReturnType<typeof prepareGermanCorrection>>,
): Promise<ArticlePublicationResult<ArticlePublicationTransitionResult>> {
  try {
    const automatic = input.automaticLegacyPublication === true;
    const identityReview = input.e2eApproval?.policyVersion === RELEASE_POLICY;
    if (identityReview && (!spainExact || spainExact.e2eApproval !== input.e2eApproval ||
      input.actorType !== "compatibility" || input.captureLegacy !== true || input.targetState !== "published" ||
      input.officialDateOnlyCorrection)) return {ok:false,error:articlePublicationError("ineligible")};
    if (automatic && (input.targetState !== "published" || input.actorType !== "compatibility"
      || input.captureLegacy !== true || input.e2eApproval || input.officialDateOnlyCorrection)) {
      return { ok: false, error: articlePublicationError("invalid_input") };
    }
    if(input.e2eApproval!==undefined&&!validE2EApproval(input.e2eApproval))return {ok:false,error:articlePublicationError("invalid_input")};
    if (input.e2eApproval && [GERMANY_LEGACY_POLICY, GERMANY_COMPLETE_SOURCE_POLICY, GERMANY_ECLI_POLICY, GERMANY_JOINED_POLICY, GERMANY_DISSENT_SUMMARY_POLICY, GERMANY_SOURCE_FLAG_SUMMARY_POLICY].includes(input.e2eApproval.policyVersion) &&
      (!germanExact || germanExact.e2eApproval !== input.e2eApproval || input.e2eApproval.mode !== "automatic" || input.targetState !== "published" ||
        input.actorType !== "compatibility" || input.captureLegacy !== true || input.officialDateOnlyCorrection)) {
      return { ok: false, error: articlePublicationError("ineligible") };
    }
    if ([SPAIN_PRIORITY_CORRECTION_POLICY, SPAIN_REMAINING_POLICY].includes(input.e2eApproval?.policyVersion ?? "")
      && (!spainExact || spainExact.e2eApproval.policyVersion !== input.e2eApproval?.policyVersion)) {
      return { ok: false, error: articlePublicationError("ineligible") };
    }
    const pin = supplement?.pinpoint && pinpointTarget(input.articleId);
    if (supplement?.pinpoint && (!pin || (pin.hold && !reasonReview(pin.articleId)) || neuris || automatic || input.officialDateOnlyCorrection ||
      input.e2eApproval?.policyVersion !== PINPOINT_POLICY || input.e2eApproval.mode !== "automatic" ||
      input.targetState !== "published" || input.captureLegacy !== true || input.actorType !== "system" ||
      input.actorId !== PINPOINT_ACTOR || input.provenanceActorType !== "import" ||
      input.provenanceActorId !== PINPOINT_ACTOR || input.promptRef !== PINPOINT_POLICY ||
      await sha256Canonical(pinpointArtifact(pin, supplement.pinpoint.court)) !== supplement.pinpoint.reviewHash))
      return { ok: false, error: articlePublicationError("invalid_input") };
    if (input.e2eApproval?.policyVersion === PINPOINT_POLICY && !pin)
      return { ok: false, error: articlePublicationError("ineligible") };
    if(supplement&&!pin&&(neuris||automatic||input.officialDateOnlyCorrection||input.articleId!==NEURIS_DISSENT_TARGET.articleId||
      input.e2eApproval?.policyVersion!==NEURIS_DISSENT_SUPPLEMENT_POLICY||input.e2eApproval.mode!=="automatic"||
      input.targetState!=="published"||input.actorType!=="system"||input.captureLegacy!==true))
      return {ok:false,error:articlePublicationError("invalid_input")};
    if(input.e2eApproval?.policyVersion===NEURIS_DISSENT_SUPPLEMENT_POLICY&&!supplement)
      return {ok:false,error:articlePublicationError("ineligible")};
    if(input.e2eApproval?.policyVersion===NEURIS_OPERATOR_APPROVAL_POLICY&&(!neuris||input.actorType!=="system"||input.e2eApproval.mode!=="automatic"||input.targetState!=="published"))return {ok:false,error:articlePublicationError("ineligible")};
    if(input.officialDateOnlyCorrection&&input.e2eApproval?.policyVersion===OFFICIAL_DATE_ONLY_POLICY)return {ok:false,error:articlePublicationError("invalid_input")};
    if(input.e2eApproval?.policyVersion===OFFICIAL_DATE_ONLY_POLICY&&!input.officialDateOnlyCorrection)return {ok:false,error:articlePublicationError("invalid_input")};
    const protectedSource=await protectedSourceRequired(binding,input.articleId);
    if (automatic && protectedSource) return { ok: false, error: articlePublicationError("ineligible") };
    const sourceRule=await hasE2ETable(binding,"e2e_source_policies_v1")?
      await one<Row>(binding,"SELECT p.required FROM articles a JOIN e2e_source_policies_v1 p ON p.source_key=a.source_key WHERE a.id=?",[input.articleId]):null;
    const managed=await hasE2ETable(binding,"e2e_generation_heads_v1")?await one<Row>(binding,
      "SELECT g.* FROM e2e_generation_heads_v1 h JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id WHERE h.article_id=?",[input.articleId]):null;
    if(input.e2eApproval&&((input.e2eApproval.policyVersion===HUMAN_APPROVAL_POLICY&&input.e2eApproval.mode!=="human")
      ||([GERMAN_WEBSITE_POLICY,STAGED_APPROVAL_POLICY,REMOVAL_AUTHORITY_POLICY,SCOTUS_AUTOMATIC_POLICY,SPAIN_PUBLISHED_CORRECTION_POLICY].includes(input.e2eApproval.policyVersion)&&input.e2eApproval.mode!=="automatic")))return {ok:false,error:articlePublicationError("invalid_input")};
    if(input.e2eApproval?.policyVersion===REMOVAL_AUTHORITY_POLICY&&input.targetState==="published")return {ok:false,error:articlePublicationError("ineligible")};
    if(Number(sourceRule?.required)===1&&input.e2eApproval&&![RELEASE_POLICY,GERMAN_WEBSITE_POLICY,STAGED_APPROVAL_POLICY,HUMAN_APPROVAL_POLICY,NEURIS_OPERATOR_APPROVAL_POLICY,REMOVAL_AUTHORITY_POLICY,OFFICIAL_DATE_ONLY_POLICY,SCOTUS_AUTOMATIC_POLICY,SPAIN_PUBLISHED_CORRECTION_POLICY,NEURIS_DISSENT_SUPPLEMENT_POLICY,PINPOINT_POLICY,SPAIN_PRIORITY_CORRECTION_POLICY,SPAIN_REMAINING_POLICY].includes(input.e2eApproval.policyVersion))return {ok:false,error:articlePublicationError("ineligible")};
    let reusedApproval=false;
    if(!input.e2eApproval&&!input.officialDateOnlyCorrection&&protectedSource&&input.targetState==="published") {
      if(!managed||managed.expected_publication_state!=="published")return {ok:false,error:articlePublicationError("ineligible")};
      input={...input,e2eApproval:{hashSchema:managed.approval_hash_schema as "worldcons.approval.v1"|"worldcons.approval.v2",mode:String(managed.approval_mode) as "human"|"automatic",policyVersion:String(managed.policy_version),
        evidenceRef:String(managed.approval_evidence_ref),sourceEvidenceRef:String(managed.source_evidence_ref),
        pipelineRunId:managed.pipeline_run_id as string|null,discoveryCandidateId:managed.discovery_candidate_id as string|null}};
      reusedApproval=true;
    }
    const previousRequest = await one<Row>(
      binding,
      "SELECT article_id,publication_id,publication_revision,version_id,version_revision,state,version_created,publication_applied FROM article_publication_requests_p3 WHERE article_id=? AND idempotency_key=?",
      [input.articleId, input.idempotencyKey],
    );
    if (previousRequest) {
      return {
        ok: true,
        data: {
          articleId: String(previousRequest.article_id),
          versionId: String(previousRequest.version_id),
          versionRevision: asNumber(previousRequest.version_revision),
          publicationId: String(previousRequest.publication_id),
          publicationRevision: asNumber(previousRequest.publication_revision),
          publicationState: String(previousRequest.state) as ArticlePublicationState,
          versionCreated: asBool(previousRequest.version_created) === true,
          publicationApplied: asBool(previousRequest.publication_applied) === true,
          idempotent: true,
          ...(input.e2eApproval ? { generation: await readGenerationReplay(binding, input) } : {}),
        },
      };
    }
    const storedArticle = await one<Row>(binding, "SELECT * FROM articles WHERE id=?", [input.articleId]);
    if (!storedArticle) return { ok: false, error: articlePublicationError("not_found") };
    if (!input.e2eApproval && input.actorType === "compatibility" && input.targetState === "published" &&
      storedArticle.source_key === "de-bverfg" && await one<Row>(binding,
        `SELECT a.id FROM articles a WHERE a.id=? AND ${GERMAN_STAGE_OWNERSHIP}`, [input.articleId])) {
      return { ok: false, error: articlePublicationError("ineligible") };
    }
    if (neuris && (input.targetState !== "published" ||
      !((input.actorType==="human"&&input.e2eApproval?.policyVersion===HUMAN_APPROVAL_POLICY) ||
        (input.actorType==="system"&&input.e2eApproval?.policyVersion===NEURIS_OPERATOR_APPROVAL_POLICY&&input.e2eApproval.mode==="automatic")) ||
      input.captureLegacy !== true ||
      storedArticle.status !== "metadata_only" || !jsonObject(storedArticle.source_metadata).neurisPromotion)) {
      return { ok: false, error: articlePublicationError("ineligible") };
    }
    const article: Row = germanExact ? { ...germanExact.revised, updated_at: germanExact.article.updated_at }
      : spainExact?.revised ?? supplement?.reviewedArticle ?? neuris?.reviewedArticle ?? storedArticle;
    if (pin) {
      const old = await one<Row>(binding, "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",
        [pin.versionId, pin.articleId]);
      if (!old || storedArticle.source_key !== "de-bverfg" || storedArticle.content_hash !== pin.originalHash ||
        storedArticle.cleaned_text != null || storedArticle.summary_json != null || storedArticle.status !== "summarized" ||
        storedArticle.review_state !== "approved" || storedArticle.lifecycle_review_state !== "approved" ||
        storedArticle.lifecycle_attention_state !== "clear" || managed?.generation_id !== pin.generation ||
        managed.expected_version_id !== pin.versionId || article.updated_at !== storedArticle.updated_at ||
        !await verifyPinpointSnapshot(pin, old, article))
        return { ok: false, error: articlePublicationError("ineligible") };
    } else if(supplement){
      const t=NEURIS_DISSENT_TARGET;
      const old=await one<Row>(binding,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",[t.versionId,t.articleId]);
      if(!old||storedArticle.id!==t.articleId||storedArticle.source_key!=="de-bverfg"||storedArticle.content_hash!==t.oldBodyHash||
        storedArticle.cleaned_text!=null||storedArticle.summary_json!=null||storedArticle.status!=="summarized"||
        storedArticle.review_state!=="approved"||storedArticle.lifecycle_review_state!=="approved"||storedArticle.lifecycle_attention_state!=="clear"||
        managed?.generation_id!==t.generationId||managed.expected_version_id!==t.versionId||
        article.updated_at!==storedArticle.updated_at||!await verifyNeurisDissentSupplementSnapshot(article,old))
        return {ok:false,error:articlePublicationError("ineligible")};
    }
    if(reusedApproval&&(input.e2eApproval?.policyVersion===NEURIS_DISSENT_SUPPLEMENT_POLICY || input.e2eApproval?.policyVersion===PINPOINT_POLICY)&&input.captureLegacy===true)
      return {ok:false,error:articlePublicationError("ineligible")};
    if(input.e2eApproval?.policyVersion===SPAIN_PUBLISHED_CORRECTION_POLICY&&
      (input.targetState!=="published"||input.e2eApproval.mode!=="automatic"||!await verifySpainCorrectionSnapshot(article)))return {ok:false,error:articlePublicationError("ineligible")};
    if(input.e2eApproval?.policyVersion===SCOTUS_AUTOMATIC_POLICY&&
      (input.targetState!=="published"||input.e2eApproval.mode!=="automatic"||!await scotusAutomaticSnapshot(article)))return {ok:false,error:articlePublicationError("ineligible")};
    const website = input.e2eApproval?.policyVersion === GERMAN_WEBSITE_POLICY;
    if (website) {
      const identity = websiteSnapshot(article);
      if (!identity || input.actorType !== "compatibility" || input.actorId !== "ingest-stage-e2e" ||
        input.targetState !== "published" || !input.captureLegacy || input.versionId || input.officialDateOnlyCorrection)
        return { ok: false, error: articlePublicationError("ineligible") };
      const evidence = await one<Row>(binding,
        "SELECT evidence_document FROM e2e_approval_evidence_v1 WHERE approval_key=? AND article_id=? AND evidence_ref=? AND policy_version=?",
        [input.e2eApproval!.evidenceRef.slice('core:e2e-approval:'.length), input.articleId, input.e2eApproval!.evidenceRef, GERMAN_WEBSITE_POLICY]);
      const proof = jsonObject(evidence?.evidence_document);
      if (!websiteProofMatches(article,proof) || identity.normalizeJobId !== proof.normalizeJobId ||
        identity.contentHash !== proof.contentHash || proof.sourceArtifactRef !== input.e2eApproval!.sourceEvidenceRef ||
        proof.pipelineRunId !== input.e2eApproval!.pipelineRunId || proof.candidateId !== input.e2eApproval!.discoveryCandidateId)
        return { ok: false, error: articlePublicationError("ineligible") };
    }
    if (input.expectedLegacyUpdatedAt && String(article.updated_at ?? "") !== input.expectedLegacyUpdatedAt) {
      return { ok: false, error: articlePublicationError("stale_revision") };
    }
    if (input.e2eApproval && input.targetState === "published") {
      // The German plan independently pins Core safety and the withdrawn
      // catalog record. Public safety is taken from the exact P3 successor.
      const metadata = jsonObject(germanExact?.candidate.source_metadata ?? article.source_metadata);
      const safety = jsonObject(metadata.collectionSafety);
      const catalog = jsonObject(metadata.catalog);
      if (safety.publishable === false || metadata.sourceTextStatus === "not_available"
        || (catalog.sourceOnly === true || catalog.sourceOnly === 1 || catalog.sourceOnly === "1")
        || ["needs_review", "needs_triage", "closed_private", "rejected", "blocked"].includes(String(article.review_state ?? ""))) {
        return { ok: false, error: articlePublicationError("ineligible") };
      }
      if (input.e2eApproval.mode === "automatic") {
        // M1 accepts recorded approval evidence only for the initial FR/ES
        // legacy cohort. Full content/provenance policy validation is M4.
        const host = website || (germanExact && article.source_key === GERMANY_LEGACY_SOURCE) ? "www.bundesverfassungsgericht.de"
          : article.source_key === "de-bverfg" && ((input.e2eApproval.policyVersion===NEURIS_OPERATOR_APPROVAL_POLICY && (neuris || reusedApproval))||
          ((input.e2eApproval.policyVersion===NEURIS_DISSENT_SUPPLEMENT_POLICY || input.e2eApproval.policyVersion===PINPOINT_POLICY)&&(supplement||reusedApproval)))
          ? "testphase.rechtsinformationen.bund.de"
          : article.source_key === "fr-conseil-constitutionnel" ? "www.conseil-constitutionnel.fr"
          : article.source_key === "es-tribunal-constitucional" ? "hj.tribunalconstitucional.es"
          : article.source_key==="us-scotus"&&input.e2eApproval.policyVersion===SCOTUS_AUTOMATIC_POLICY?"www.supremecourt.gov":null;
        let url: URL;
        try { url = new URL(String(article.canonical_url ?? "")); }
        catch { return { ok: false, error: articlePublicationError("ineligible") }; }
        const officialDila=article.source_key==="fr-conseil-constitutionnel"&&franceConstitUrlId(String(article.canonical_url))!==null&&
          await franceLegifranceEvidenceMatches({url:String(article.canonical_url),title:String(article.original_title),publishedAt:article.original_published_at,text:String(article.cleaned_text??""),metadata});
        if (!host || url.protocol !== "https:" || (url.hostname !== host&&!officialDila)) {
          return { ok: false, error: articlePublicationError("ineligible") };
        }
      }
    }
    const publication = await one<Row>(binding, "SELECT * FROM article_publications_p3 WHERE article_id=?", [input.articleId]);
    if (website && publication && publication.state !== "published")
      return { ok: false, error: articlePublicationError("ineligible") };
    const currentPublicationRevision = asNumber(publication?.revision);
    if (currentPublicationRevision !== input.expectedPublicationRevision) {
      return { ok: false, error: articlePublicationError("stale_revision") };
    }
    const p3Head = await one<Row>(binding, "SELECT * FROM article_version_heads_p3 WHERE article_id=?", [input.articleId]);
    const v4Head = await one<Row>(binding, "SELECT * FROM article_revision_heads_v4 WHERE article_id=?", [input.articleId]);
    const p3Revision = asNumber(p3Head?.current_revision);
    const v4Revision = asNumber(v4Head?.current_revision);
    // article_revision_heads_v4 is the global revision allocator used by the
    // authoritative backfill path. Legacy/P3-only articles may not have it yet,
    // so fall back to the P3 head; when both exist, never allocate below either.
    const head = v4Head && v4Revision >= p3Revision ? v4Head : p3Head;
    const currentVersionRevision = Math.max(p3Revision, v4Revision);
    if (currentVersionRevision !== input.expectedVersionRevision) {
      return { ok: false, error: articlePublicationError("stale_revision") };
    }
    const automaticCandidates = automatic ? await automaticPublicationCandidates(binding) : null;
    if (automaticCandidates && !await one<Row>(binding, `SELECT a.id ${automaticCandidates} AND a.id=?`, [input.articleId])) {
      return { ok: false, error: articlePublicationError("ineligible") };
    }
    let version: Row | null = null;
    let versionCreated = false;
    let versionId = input.versionId ?? null;
    let versionRevision = currentVersionRevision;
    let versionInsert: D1RuntimePreparedStatement | null = null;
    let headUpsert: D1RuntimePreparedStatement | null = null;
    let globalHeadUpsert: D1RuntimePreparedStatement | null = null;
    let dateOnlyEvidenceInsert: D1RuntimePreparedStatement | null = null;
    let dateOnlyArticleDateUpdate: D1RuntimePreparedStatement | null = null;
    let dateOnlyFreshnessInsert: D1RuntimePreparedStatement | null = null;
    let dateOnlyApproval: SpainDateOnlyApprovalEvidence | null = null;
    let dateOnlyPrevious: Row | null = null;
    const now = germanExact?.now ?? neuris?.clock() ?? new Date().toISOString();
    const dateOnly = input.officialDateOnlyCorrection;
    if (germanExact) {
      const existingGenerationMatches = germanExact.priorGenerationId
        ? managed?.generation_id === germanExact.priorGenerationId
        : !managed && !protectedSource;
      if (!existingGenerationMatches || !p3Head || !v4Head ||
          head?.current_version_id !== germanExact.previous.id || publication?.version_id !== germanExact.previous.id) {
        return { ok: false, error: articlePublicationError("stale_revision") };
      }
      const candidate = germanExact.candidate;
      const revision = currentVersionRevision + 1;
      const policy = germanExact.e2eApproval.policyVersion;
      const contentHash = await germanEditionHash(candidate, String(candidate.id), revision, policy);
      versionId = await deterministicVersionId(input.articleId, contentHash);
      versionRevision = revision;
      versionCreated = true;
      version = { ...candidate, id: versionId, revision: String(revision), parent_version_id: candidate.id, content_hash: contentHash,
        provenance_actor_type: "import", provenance_actor_id: policy, prompt_ref: policy,
        model_ref: null, created_at: now };
      const columns = Object.keys(version);
      if (columns.length >= 100 || columns.some(column => !/^[a-z_][a-z0-9_]*$/u.test(column))) {
        return { ok: false, error: articlePublicationError("unavailable") };
      }
      versionInsert = binding.prepare(`INSERT INTO article_content_versions_p3 (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
        .bind(...columns.map(column => version![column]));
      headUpsert = binding.prepare("UPDATE article_version_heads_p3 SET current_version_id=?,current_revision=?,updated_at=? WHERE article_id=? AND current_version_id=? AND current_revision=?")
        .bind(versionId, version.revision, now, input.articleId, p3Head.current_version_id, p3Head.current_revision);
      globalHeadUpsert = binding.prepare("UPDATE article_revision_heads_v4 SET current_version_id=?,current_revision=?,updated_at=? WHERE article_id=? AND current_version_id=? AND current_revision=?")
        .bind(versionId, version.revision, now, input.articleId, v4Head.current_version_id, v4Head.current_revision);
    } else if (dateOnly) {
      if (input.targetState !== "published") return { ok: false, error: articlePublicationError("ineligible") };
      if (!/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/u.test(dateOnly.correctedOriginalPublishedAt)
        || !/^[a-f0-9]{64}$/u.test(dateOnly.evidenceSha256)) {
        return { ok: false, error: articlePublicationError("invalid_input") };
      }
      if (dateOnly.decisionDate !== dateOnly.correctedOriginalPublishedAt.slice(0, 10)) {
        return { ok: false, error: articlePublicationError("invalid_input") };
      }
      const previous = await one<Row>(binding,
        "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",
        [dateOnly.previousVersionId, input.articleId]);
      if (!previous) return { ok: false, error: articlePublicationError("not_found") };
      dateOnlyPrevious = previous;
      if (nullableText(previous.original_published_at)) return { ok: false, error: articlePublicationError("ineligible") };
      if (!publication || publication.state !== "published" || String(publication.version_id) !== String(previous.id)) {
        return { ok: false, error: articlePublicationError("ineligible") };
      }
      const metadata = jsonObject(article.source_metadata);
      const safety = jsonObject(metadata.collectionSafety);
      const catalog = jsonObject(metadata.catalog);
      if (safety.publishable === false || metadata.sourceTextStatus === "not_available"
        || (catalog.sourceOnly === true || catalog.sourceOnly === 1 || catalog.sourceOnly === "1")
        || ["needs_review", "needs_triage", "closed_private", "rejected", "blocked"].includes(String(article.review_state ?? ""))) {
        return { ok: false, error: articlePublicationError("ineligible") };
      }
      if (input.versionId && String(input.versionId) !== String(previous.id)) {
        return { ok: false, error: articlePublicationError("invalid_input") };
      }
      const existingArticleDate = nullableText(article.original_published_at);
      if (existingArticleDate && spainDateOnlyDateOnly(existingArticleDate) !== dateOnly.decisionDate) {
        return { ok: false, error: articlePublicationError("ineligible") };
      }
      const evidence: SpainOfficialDateEvidence = {
        hjId: dateOnly.hjId,
        canonicalUrl: dateOnly.officialSourceUrl,
        fetched: true,
        ok: true,
        decisionDate: dateOnly.decisionDate,
        ...(dateOnly.rawFechaRegistro ? { rawFechaRegistro: dateOnly.rawFechaRegistro } : {}),
        ...(dateOnly.boeDate ? { boeDate: dateOnly.boeDate } : {}),
        ...(dateOnly.ecli ? { ecli: dateOnly.ecli } : {}),
        heading: {
          identifierText: dateOnly.headingIdentifier,
          resolutionType: dateOnly.resolutionType as "SENTENCIA" | "AUTO" | "DECLARACION",
          resolutionNumber: dateOnly.resolutionNumber,
          resolutionYear: dateOnly.resolutionYear,
          decisionDate: dateOnly.decisionDate,
          ...(dateOnly.ecli ? { ecli: dateOnly.ecli } : {}),
          ...(dateOnly.boeDate ? { boeDate: dateOnly.boeDate } : {}),
        },
        evidenceBasis: "detail_heading",
        checks: [],
        warnings: [],
      };
      const evidenceValidation = validateSpainDateOnlyEvidence({
        article,
        version: previous,
        evidence,
        correctedOriginalPublishedAt: dateOnly.correctedOriginalPublishedAt,
      });
      if (!evidenceValidation.ok) return { ok: false, error: articlePublicationError("ineligible") };

      const contentHash = await spainDateOnlyContentHash(previous, dateOnly.correctedOriginalPublishedAt);
      const newVersionId = await spainDateOnlyVersionId(input.articleId, contentHash);
      const newRevision = currentVersionRevision + 1;
      version = {
        ...previous,
        id: newVersionId,
        revision: String(newRevision),
        parent_version_id: previous.id,
        content_hash: contentHash,
        provenance_actor_type: "import",
        provenance_actor_id: input.actorId ?? null,
        model_ref: "official:FECHA_REGISTRO",
        prompt_ref: OFFICIAL_DATE_ONLY_POLICY,
        original_published_at: dateOnly.correctedOriginalPublishedAt,
        created_at: now,
      };
      versionId = newVersionId;
      versionRevision = newRevision;
      versionCreated = true;

      const authorization = await assertSpainDateOnlyAuthorization({
        articleId: input.articleId,
        previousVersion: previous,
        correctedVersion: version,
        publication,
        managed,
        correction: dateOnly,
      });
      if (!authorization.ok) return { ok: false, error: articlePublicationError("ineligible") };
      const approval = await buildSpainDateOnlyApprovalEvidence({
        articleId: input.articleId,
        previousVersion: previous,
        correctedVersion: version,
        managed,
        correction: dateOnly,
        evidence,
        observedAt: now,
      });
      input = { ...input, e2eApproval: approval.approvalContext };
      dateOnlyApproval = approval;
      dateOnlyEvidenceInsert = spainDateOnlyEvidenceInsert(binding, input.articleId, approval, now);
      if (!existingArticleDate) {
        dateOnlyArticleDateUpdate = binding.prepare(
          "UPDATE articles SET original_published_at=?,updated_at=? WHERE id=? AND original_published_at IS NULL AND content_hash IS ? AND updated_at IS ?",
        ).bind(dateOnly.correctedOriginalPublishedAt, now, input.articleId, article.content_hash ?? null, article.updated_at ?? null);
      }
      versionInsert = binding.prepare(
        `INSERT INTO article_content_versions_p3 (
          id,article_id,revision,parent_version_id,content_hash,provenance_actor_type,provenance_actor_id,model_ref,prompt_ref,
          slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,korean_title,
          original_published_at,discovered_at,fetched_at,summarized_at,cleaned_text,summary_json,source_metadata,error_metadata,created_at,
          case_key,version_document_schema,version_role,case_metadata_snapshot,case_identifiers_snapshot,authority_evidence_hash,
          source_snapshot_id,source_snapshot_hash,source_content_hash,source_anchor_version_id,enrichment_source_content_hash,
          raw_text_storage_ref,raw_text_blob_hash,raw_text_blob_size,raw_text_externalized_at,raw_text_blob_contract_version
        ) SELECT ?,article_id,?,?,?,'import',?,'official:FECHA_REGISTRO',?,slug,source_key,jurisdiction,institution_name,content_type,
          original_url,canonical_url,original_language,original_title,korean_title,?,discovered_at,fetched_at,summarized_at,cleaned_text,
          summary_json,source_metadata,error_metadata,?,case_key,version_document_schema,version_role,case_metadata_snapshot,
          case_identifiers_snapshot,authority_evidence_hash,source_snapshot_id,source_snapshot_hash,source_content_hash,
          source_anchor_version_id,enrichment_source_content_hash,raw_text_storage_ref,raw_text_blob_hash,raw_text_blob_size,
          raw_text_externalized_at,raw_text_blob_contract_version
        FROM article_content_versions_p3
        WHERE id=? AND article_id=? AND original_published_at IS NULL AND content_hash=? AND CAST(revision AS INTEGER)=CAST(? AS INTEGER)`,
      ).bind(
        newVersionId, String(newRevision), String(previous.id), contentHash, input.actorId ?? null,
        OFFICIAL_DATE_ONLY_POLICY, dateOnly.correctedOriginalPublishedAt, now,
        previous.id, input.articleId, previous.content_hash, previous.revision,
      );
      headUpsert = binding.prepare(
        "INSERT INTO article_version_heads_p3 (article_id,current_version_id,current_revision,updated_at) VALUES (?,?,?,?) ON CONFLICT(article_id) DO UPDATE SET current_version_id=excluded.current_version_id,current_revision=excluded.current_revision,updated_at=excluded.updated_at WHERE article_version_heads_p3.current_version_id=? AND article_version_heads_p3.current_revision=?",
      ).bind(input.articleId, newVersionId, String(newRevision), now,
        p3Head?.current_version_id ?? "", p3Head?.current_revision ?? "0");
      globalHeadUpsert = binding.prepare(
        "INSERT INTO article_revision_heads_v4 (article_id,current_version_id,current_revision,updated_at) VALUES (?,?,?,?) ON CONFLICT(article_id) DO UPDATE SET current_version_id=excluded.current_version_id,current_revision=excluded.current_revision,updated_at=excluded.updated_at WHERE article_revision_heads_v4.current_version_id=? AND article_revision_heads_v4.current_revision=?",
      ).bind(input.articleId, newVersionId, String(newRevision), now,
        v4Head?.current_version_id ?? "", v4Head?.current_revision ?? "0");
      dateOnlyFreshnessInsert = binding.prepare(
        `INSERT OR IGNORE INTO legacy_version_freshness_classifications_v4
          (version_id,article_id,freshness,freshness_basis,source_anchor_version_id,source_content_hash,evidence,classified_at,classified_by)
         SELECT ?,?,'current','legacy_same_version',NULL,?,?,?,'spain-official-date-only'
         WHERE EXISTS (SELECT 1 FROM article_content_versions_p3 WHERE id=? AND article_id=? AND original_published_at=?)`,
      ).bind(
        newVersionId, input.articleId, contentHash,
        JSON.stringify({
          reason: "verified_official_fecha_registro_date_only_republish",
          policyVersion: OFFICIAL_DATE_ONLY_POLICY,
          evidenceSha256: dateOnly.evidenceSha256,
          previousVersionId: previous.id,
          decisionDate: dateOnly.decisionDate,
          authorizationBasis: authorization.authorizationBasis,
        }),
        now, newVersionId, input.articleId, dateOnly.correctedOriginalPublishedAt,
      );
    } else if (input.captureLegacy === true) {
      const sourceMetadata = pin || identityReview ? jsonObject(article.source_metadata) : approvalSourceMetadata(article.source_metadata, Boolean(input.e2eApproval),
        spainExact?.e2eApproval.policyVersion === SPAIN_PRIORITY_CORRECTION_POLICY,
        spainExact?.e2eApproval.policyVersion === SPAIN_REMAINING_POLICY);
      const errorMetadata = safeErrorMetadata(article.error_metadata, article.error_class);
      const versionDocument = {
        slug: article.slug,
        sourceKey: article.source_key,
        jurisdiction: article.jurisdiction,
        institutionName: article.institution_name,
        contentType: article.content_type,
        originalUrl: article.original_url,
        canonicalUrl: article.canonical_url,
        originalLanguage: article.original_language,
        originalTitle: article.original_title,
        koreanTitle: article.korean_title,
        originalPublishedAt: article.original_published_at,
        discoveredAt: article.discovered_at,
        fetchedAt: article.fetched_at,
        summarizedAt: article.summarized_at,
        cleanedText: article.cleaned_text,
        summaryJson: jsonObject(article.summary_json),
        sourceMetadata,
        errorMetadata,
      };
      const contentHash = await sha256Hex(JSON.stringify(versionDocument));
      // Preserve legacy content_hash/deterministicVersionId. M1 uses a separate
      // semantic approval hash to reuse the CURRENT version on timestamp-only
      // recollection (including the first opt-in of a legacy P3 publication).
      const candidate = { ...article, source_metadata: sourceMetadata };
      const candidateApproval = input.e2eApproval
        ? await approvalIdentity(input.articleId, candidate, input.e2eApproval.policyVersion) : null;
      if (input.e2eApproval && head?.current_version_id) {
        const active = await one<Row>(binding,
          "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",
          [head.current_version_id, input.articleId]);
        // Catalog/anchor captures keep their existing owner until M5 coverage.
        if (active?.version_role != null) return { ok: false, error: articlePublicationError("ineligible") };
        if (active && (await approvalIdentity(input.articleId, active, input.e2eApproval.policyVersion)).approvalSnapshotHash
          === candidateApproval!.approvalSnapshotHash) version = active;
      }
      if (!version) version = await one<Row>(
        binding,
        "SELECT * FROM article_content_versions_p3 WHERE article_id=? AND content_hash=?",
        [input.articleId, contentHash],
      );
      if (input.e2eApproval && version) {
        // A historical hash match must not move publication behind the head.
        // Also fail closed if legacy content_hash omits a changed semantic field.
        if (version.id !== head?.current_version_id
          || (await approvalIdentity(input.articleId, version, input.e2eApproval.policyVersion)).approvalSnapshotHash
            !== candidateApproval!.approvalSnapshotHash) {
          return { ok: false, error: articlePublicationError("ineligible") };
        }
      }
      if (!version) {
        versionRevision = currentVersionRevision + 1;
        versionId = await deterministicVersionId(input.articleId, contentHash);
        version = {
          id: versionId,
          article_id: input.articleId,
          revision: String(versionRevision),
          content_hash: contentHash,
          case_key: article.case_key ?? null,
          slug: article.slug,
          source_key: article.source_key,
          jurisdiction: article.jurisdiction,
          institution_name: article.institution_name,
          content_type: article.content_type,
          original_url: article.original_url,
          canonical_url: article.canonical_url,
          original_language: article.original_language,
          original_title: article.original_title,
          korean_title: article.korean_title,
          original_published_at: article.original_published_at,
          discovered_at: article.discovered_at,
          fetched_at: article.fetched_at,
          summarized_at: article.summarized_at,
          raw_text: article.raw_text,
          cleaned_text: article.cleaned_text,
          summary_json: JSON.stringify(versionDocument.summaryJson),
          source_metadata: JSON.stringify(sourceMetadata),
          error_metadata: JSON.stringify(errorMetadata),
        };
        versionInsert = binding.prepare(
          "INSERT INTO article_content_versions_p3 (id,article_id,revision,parent_version_id,content_hash,provenance_actor_type,provenance_actor_id,model_ref,prompt_ref,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,korean_title,original_published_at,discovered_at,fetched_at,summarized_at,cleaned_text,summary_json,source_metadata,error_metadata,created_at,case_key,version_document_schema,raw_text_storage_ref,raw_text_blob_hash,raw_text_blob_size,raw_text_externalized_at,raw_text_blob_contract_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ).bind(
          versionId, input.articleId, String(versionRevision), head?.current_version_id ?? null, contentHash,
          input.provenanceActorType ?? "human", input.provenanceActorId ?? null, input.modelRef ?? null,
          input.promptRef ?? null, article.slug, article.source_key, article.jurisdiction,
          article.institution_name, article.content_type, article.original_url, article.canonical_url,
          article.original_language, article.original_title ?? null, article.korean_title ?? null,
          article.original_published_at ?? null, article.discovered_at ?? null, article.fetched_at ?? null,
          article.summarized_at ?? null, article.cleaned_text ?? null,
          JSON.stringify(versionDocument.summaryJson), JSON.stringify(sourceMetadata), JSON.stringify(errorMetadata),
          now, article.case_key ?? null, "p3.article.v1", article.raw_text_storage_ref ?? null,
          article.raw_text_blob_hash ?? null, article.raw_text_blob_size ?? null,
          article.raw_text_externalized_at ?? null, article.raw_text_blob_contract_version ?? null,
        );
        headUpsert = binding.prepare(
          "INSERT INTO article_version_heads_p3 (article_id,current_version_id,current_revision,updated_at) VALUES (?,?,?,?) ON CONFLICT(article_id) DO UPDATE SET current_version_id=excluded.current_version_id,current_revision=excluded.current_revision,updated_at=excluded.updated_at"
          + (input.e2eApproval ? " WHERE article_version_heads_p3.current_version_id=? AND article_version_heads_p3.current_revision=?" : ""),
        ).bind(input.articleId, versionId, String(versionRevision), now,
          ...(input.e2eApproval ? [p3Head?.current_version_id ?? "", p3Head?.current_revision ?? "0"] : []));
        globalHeadUpsert = binding.prepare(
          "INSERT INTO article_revision_heads_v4 (article_id,current_version_id,current_revision,updated_at) VALUES (?,?,?,?) ON CONFLICT(article_id) DO UPDATE SET current_version_id=excluded.current_version_id,current_revision=excluded.current_revision,updated_at=excluded.updated_at"
          + (input.e2eApproval ? " WHERE article_revision_heads_v4.current_version_id=? AND article_revision_heads_v4.current_revision=?" : ""),
        ).bind(input.articleId, versionId, String(versionRevision), now,
          ...(input.e2eApproval ? [v4Head?.current_version_id ?? "", v4Head?.current_revision ?? "0"] : []));
        versionCreated = true;
      } else {
        versionId = String(version.id);
        versionRevision = asNumber(version.revision);
      }
    } else {
      if (!versionId) return { ok: false, error: articlePublicationError("invalid_input") };
      version = await one<Row>(
        binding,
        "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",
        [versionId, input.articleId],
      );
      if (!version) return { ok: false, error: articlePublicationError("not_found") };
      versionRevision = asNumber(version.revision);
    }
    if (!version || !versionId) return { ok: false, error: articlePublicationError("internal") };
    if (pin && (!versionCreated || versionRevision !== pin.previousRevision + 1 ||
      currentPublicationRevision !== pin.previousRevision || publication?.state !== "published" ||
      publication.version_id !== pin.versionId || p3Head?.current_version_id !== pin.versionId ||
      v4Head?.current_version_id !== pin.versionId))
      return { ok: false, error: articlePublicationError("ineligible") };
    if(supplement&&!pin&&(!versionCreated||versionRevision!==2||currentPublicationRevision!==1||
      publication?.state!=="published"||publication.version_id!==NEURIS_DISSENT_TARGET.versionId||
      p3Head?.current_version_id!==NEURIS_DISSENT_TARGET.versionId||v4Head?.current_version_id!==NEURIS_DISSENT_TARGET.versionId))
      return {ok:false,error:articlePublicationError("ineligible")};

    const oldState = nullableText(publication?.state) as ArticlePublicationState | null;
    const oldVersionId = nullableText(publication?.version_id);
    const publicationApplied = !publication
      || input.targetState !== oldState
      || versionId !== oldVersionId
      || (input.repairProjection===true&&protectedSource&&oldState===input.targetState&&(reusedApproval||input.targetState!=="published"));
    const reviewedHumanPublish=input.targetState==="published"&&input.actorType==="human"&&input.e2eApproval?.policyVersion===HUMAN_APPROVAL_POLICY
      &&(oldState===null||oldState==="draft");
    const reviewedNeurisOperatorPublish=Boolean(neuris)&&input.targetState==="published"&&input.actorType==="system"&&input.e2eApproval?.policyVersion===NEURIS_OPERATOR_APPROVAL_POLICY&&oldState===null;
    if (publicationApplied && !reviewedHumanPublish && !reviewedNeurisOperatorPublish && !(input.repairProjection===true&&reusedApproval&&oldState==="published"&&input.targetState==="published") && !publicationTransitionAllowed(oldState, input.targetState, input.actorType, versionId !== oldVersionId)) {
      return { ok: false, error: articlePublicationError("illegal_transition") };
    }
    if (oldState === "withdrawn" && input.targetState === "published" && input.reason.trim().length < 8) {
      return { ok: false, error: articlePublicationError("illegal_transition") };
    }
    if (input.targetState === "published" && !publicationEligible(article, version, Boolean(neuris))) {
      return { ok: false, error: articlePublicationError("ineligible") };
    }
    const publicationId = publication ? String(publication.id) : crypto.randomUUID();
    const publicationRevision = publication
      ? currentPublicationRevision + (publicationApplied ? 1 : 0)
      : 1;
    if(!input.officialDateOnlyCorrection&&(reusedApproval||(input.e2eApproval?.mode==="human"&&input.actorType!=="human"))) {
      if(!managed||managed.expected_publication_state!=="published"||version.id!==managed.expected_version_id
        ||(await approvalIdentity(input.articleId,version,input.e2eApproval!.policyVersion,approvalHashSchema(input.e2eApproval!))).approvalSnapshotHash!==managed.approval_snapshot_hash)
        return {ok:false,error:articlePublicationError("ineligible")};
    }
    if(!input.e2eApproval&&protectedSource&&input.targetState!=="published")input={...input,e2eApproval:await recordRemovalAuthority(binding,
      {articleId:input.articleId,snapshot:version,actorType:input.actorType,actorId:input.actorId,requestId:input.idempotencyKey,targetState:input.targetState,now})};
    const generationCommit = input.e2eApproval ? await prepareGenerationCommit(binding, input,
      { article: storedArticle, p3Head, v4Head, publication },
      { version, publicationId, publicationRevision, now, reviewedState: neuris ? "approved" : undefined }) : null;
    if (spainExact && (!versionCreated || !publicationApplied || !generationCommit?.result.created
      || oldVersionId !== spainExact.archived.id || head?.current_version_id !== spainExact.archived.id)) {
      return { ok: false, error: articlePublicationError("stale_revision") };
    }
    const spainStatements = spainExact && await spainExact.statements({ ...version, parent_version_id: head?.current_version_id });
    if (germanExact && (!versionCreated || !publicationApplied || !generationCommit?.result.created ||
      oldVersionId !== germanExact.previous.id)) return { ok: false, error: articlePublicationError("stale_revision") };
    const germanStatements = germanExact && await germanExact.statements(version);
    const statements: D1RuntimePreparedStatement[] = [];
    const automaticGuardToken = automaticCandidates ? crypto.randomUUID() : null;
    if (automaticGuardToken) {
      // Legacy writes can change review or content while a publish is building
      // its immutable version. Assert both eligibility and the observed
      // snapshot in the SAME D1 guard statement. Separate EXISTS predicates
      // avoid exceeding D1's maximum expression-tree depth (100) when the
      // automatic eligibility chain and all snapshot comparisons are combined.
      const captureColumns = ["updated_at", "lifecycle_revision", "case_key", "slug", "source_key",
        "jurisdiction", "institution_name", "content_type", "original_url", "canonical_url", "original_language",
        "original_title", "korean_title", "original_published_at", "discovered_at", "fetched_at", "summarized_at",
        "cleaned_text", "summary_json", "source_metadata", "error_metadata", "error_class", "raw_text_storage_ref",
        "raw_text_blob_hash", "raw_text_blob_size", "raw_text_externalized_at", "raw_text_blob_contract_version"];
      statements.push(binding.prepare(`INSERT INTO e2e_commit_guards_v1 (token,assertion)
        VALUES (?,CASE WHEN EXISTS (SELECT 1 ${automaticCandidates} AND a.id=?)
          AND EXISTS (SELECT 1 FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id
          WHERE a.id=?
          AND (${captureColumns.map((column) => `a.${column} IS ?`).join(" AND ")})
          AND (p.id IS ? AND p.state IS ? AND p.version_id IS ? AND p.revision IS ?)
          AND ((SELECT current_version_id FROM article_version_heads_p3 WHERE article_id=a.id) IS ?
          AND (SELECT current_revision FROM article_version_heads_p3 WHERE article_id=a.id) IS ?
          AND (SELECT current_version_id FROM article_revision_heads_v4 WHERE article_id=a.id) IS ?
          AND (SELECT current_revision FROM article_revision_heads_v4 WHERE article_id=a.id) IS ?))
        THEN 1 ELSE 0 END)`).bind(
        automaticGuardToken, input.articleId, input.articleId, ...captureColumns.map((column) => article[column] ?? null),
        publication?.id ?? null, publication?.state ?? null, publication?.version_id ?? null, publication?.revision ?? null,
        p3Head?.current_version_id ?? null, p3Head?.current_revision ?? null,
        v4Head?.current_version_id ?? null, v4Head?.current_revision ?? null,
      ));
    }
    // The narrow approval receipt commits in the SAME batch as the generation
    // guard, so any rejected date-only publication leaves no evidence behind.
    if (dateOnlyEvidenceInsert) statements.push(dateOnlyEvidenceInsert);
    if (neuris) statements.push(neuris.approvalEvidence);
    if (supplement) statements.push(await supplement.approvalEvidence(version));
    if (spainStatements) statements.push(...spainStatements.guards, spainStatements.approval);
    if (germanStatements) statements.push(...germanStatements.guards, germanStatements.approval);
    // CHECK failure aborts the ENTIRE D1 batch before any P3/outbox/audit write.
    // Checking UPDATE changes after batch() would leave other writes committed.
    if (generationCommit) {
      statements.push(generationCommit.guard);
      if (generationCommit.authorization) statements.push(generationCommit.authorization);
    }
    if (neuris) statements.push(...neuris.releaseStatements(version, now));
    if (dateOnlyArticleDateUpdate) statements.push(dateOnlyArticleDateUpdate);
    if (spainStatements) statements.push(spainStatements.update);
    if (germanStatements) statements.push(...germanStatements.updates);
    if (versionInsert) statements.push(versionInsert);
    if (dateOnlyFreshnessInsert) statements.push(dateOnlyFreshnessInsert);
    // A newly captured, published legacy snapshot is the authoritative current
    // Core state (guarded by expectedLegacyUpdatedAt). Search gate2 requires a
    // current classification for the exact immutable P3 version. Keep that
    // evidence in the SAME D1 transaction as the publication: a successful
    // publish must never disappear from Search because freshness was omitted.
    if (versionCreated && input.captureLegacy === true && input.targetState === "published" &&
        !(germanExact?.e2eApproval.policyVersion === GERMANY_JOINED_POLICY && version.version_role === "enrichment_full")) {
      statements.push(binding.prepare(
        `INSERT INTO legacy_version_freshness_classifications_v4
          (version_id,article_id,freshness,freshness_basis,source_anchor_version_id,source_content_hash,evidence,classified_at,classified_by)
         VALUES (?,?,'current','legacy_same_version',NULL,?,?,?,'p3-authority-transition')
         ON CONFLICT(version_id) DO NOTHING`,
      ).bind(
        versionId, input.articleId, version.content_hash ?? null,
        JSON.stringify({ reason: "fresh_p3_capture", publicationState: "published", guardedLegacyUpdatedAt: input.expectedLegacyUpdatedAt ?? null }),
        now,
      ));
    }
    if (headUpsert) statements.push(headUpsert);
    if (globalHeadUpsert) statements.push(globalHeadUpsert);
    if (!publication) {
      statements.push(binding.prepare(
        "INSERT INTO article_publications_p3 (id,article_id,state,version_id,revision,decided_by_type,decided_by_id,reason,published_at,withdrawn_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        publicationId, input.articleId, input.targetState, versionId, String(publicationRevision),
        input.actorType, input.actorId ?? null, input.reason,
        input.targetState === "published" ? now : null, input.targetState === "withdrawn" ? now : null, now, now,
      ));
    } else if (publicationApplied) {
      statements.push(binding.prepare(
        "UPDATE article_publications_p3 SET state=?,version_id=?,revision=?,decided_by_type=?,decided_by_id=?,reason=?,published_at=CASE WHEN ?='published' THEN COALESCE(published_at,?) ELSE published_at END,withdrawn_at=CASE WHEN ?='withdrawn' THEN ? WHEN ?='published' THEN NULL ELSE withdrawn_at END,updated_at=? WHERE id=? AND CAST(revision AS INTEGER)=?",
      ).bind(
        input.targetState, versionId, String(publicationRevision), input.actorType, input.actorId ?? null,
        input.reason, input.targetState, now, input.targetState, now, input.targetState, now,
        publicationId, currentPublicationRevision,
      ));
    }
    const auditEvents: Parameters<typeof auditStatements>[2] = [];
    if (versionCreated) {
      auditEvents.push({
        eventType: "article.version.created",
        versionId,
        publicationId: null,
        publicationRevision: null,
        actorType: input.provenanceActorType ?? "human",
        actorId: input.provenanceActorId ?? null,
        reason: input.reason,
        requestId: input.requestId ?? null,
        correlationId: input.correlationId ?? null,
        metadata: { contentHash: version.content_hash, revision: versionRevision },
        occurredAt: now,
      });
    }
    if (publicationApplied) {
      statements.push(binding.prepare(
        "INSERT INTO article_publication_history_p3 (id,publication_id,article_id,publication_revision,from_state,to_state,from_version_id,to_version_id,idempotency_key,actor_type,actor_id,reason,request_id,correlation_id,occurred_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        decimalIdentity(), publicationId, input.articleId, String(publicationRevision), oldState,
        input.targetState, oldVersionId, versionId, input.idempotencyKey, input.actorType,
        input.actorId ?? null, input.reason, input.requestId ?? null, input.correlationId ?? null, now,
      ));
      auditEvents.push({
        eventType: input.targetState === "published"
          ? "article.publication.published"
          : input.targetState === "withdrawn"
            ? "article.publication.withdrawn"
            : `article.publication.${input.targetState}`,
        versionId,
        publicationId,
        publicationRevision,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        reason: input.reason,
        requestId: input.requestId ?? null,
        correlationId: input.correlationId ?? null,
        metadata: { ...(input.safeMetadata ?? {}), fromState: oldState, toState: input.targetState },
        occurredAt: now,
      });
      statements.push(binding.prepare(
        "INSERT OR IGNORE INTO article_cache_outbox_p3 (id,event_key,event_type,article_id,publication_id,publication_revision,version_id,publication_state,article_slug,status,attempt_count,max_attempts,available_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'pending',0,12,?,?,?)",
      ).bind(
        crypto.randomUUID(), `article-publication:${publicationId}:${publicationRevision}`,
        "publication.changed", input.articleId, publicationId, String(publicationRevision),
        versionId, input.targetState, String(version.slug ?? ""), now, now, now,
      ));
    } else {
      auditEvents.push({
        eventType: input.captureLegacy ? "article.version.capture_noop" : "article.publication.noop",
        versionId,
        publicationId,
        publicationRevision,
        actorType: input.captureLegacy ? input.provenanceActorType ?? "human" : input.actorType,
        actorId: input.captureLegacy ? input.provenanceActorId ?? null : input.actorId ?? null,
        reason: input.reason,
        requestId: input.requestId ?? null,
        correlationId: input.correlationId ?? null,
        metadata: input.safeMetadata ?? {},
        occurredAt: now,
      });
    }
    statements.push(...await auditStatements(binding, input.articleId, auditEvents));
    statements.push(binding.prepare(
      "INSERT INTO article_publication_requests_p3 (id,article_id,idempotency_key,publication_id,publication_revision,version_id,version_revision,state,version_created,publication_applied,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(
      decimalIdentity(), input.articleId, input.idempotencyKey, publicationId, String(publicationRevision),
      versionId, String(versionRevision), input.targetState, Number(versionCreated), Number(publicationApplied), now,
    ));
    if (generationCommit) statements.push(...generationCommit.statements, generationCommit.cleanup);
    if (dateOnly && dateOnlyPrevious && dateOnlyApproval) {
      const guardToken = crypto.randomUUID();
      statements.push(
        binding.prepare(
          `INSERT INTO e2e_commit_guards_v1 (token,assertion) VALUES (?,CASE WHEN
            EXISTS (SELECT 1 FROM article_content_versions_p3 WHERE id=? AND article_id=? AND parent_version_id=? AND original_published_at=? AND content_hash=?)
            AND EXISTS (SELECT 1 FROM article_content_versions_p3 WHERE id=? AND article_id=? AND original_published_at IS NULL AND content_hash=? AND CAST(revision AS INTEGER)=CAST(? AS INTEGER))
            AND EXISTS (SELECT 1 FROM article_publications_p3 WHERE id=? AND article_id=? AND state='published' AND version_id=? AND CAST(revision AS INTEGER)=CAST(? AS INTEGER))
            AND EXISTS (SELECT 1 FROM article_version_heads_p3 WHERE article_id=? AND current_version_id=? AND CAST(current_revision AS INTEGER)=CAST(? AS INTEGER))
            AND EXISTS (SELECT 1 FROM article_revision_heads_v4 WHERE article_id=? AND current_version_id=? AND CAST(current_revision AS INTEGER)=CAST(? AS INTEGER))
            AND EXISTS (SELECT 1 FROM articles WHERE id=? AND original_published_at=?)
            AND EXISTS (SELECT 1 FROM e2e_approval_evidence_v1 WHERE approval_key=? AND article_id=? AND policy_version=? AND source_artifact_hash=?)
            THEN 1 ELSE 0 END)`,
        ).bind(
          guardToken,
          version.id, input.articleId, dateOnlyPrevious.id, dateOnly.correctedOriginalPublishedAt, version.content_hash,
          dateOnlyPrevious.id, input.articleId, dateOnlyPrevious.content_hash, dateOnlyPrevious.revision,
          publicationId, input.articleId, version.id, publicationRevision,
          input.articleId, version.id, versionRevision,
          input.articleId, version.id, versionRevision,
          input.articleId, dateOnly.correctedOriginalPublishedAt,
          dateOnlyApproval.identity.approvalKey, input.articleId, OFFICIAL_DATE_ONLY_POLICY, dateOnlyApproval.sourceArtifactHash,
        ),
        binding.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=?").bind(guardToken),
      );
    }
    if (automaticGuardToken) statements.push(binding.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=?").bind(automaticGuardToken));
    if (spainStatements) statements.push(spainStatements.cleanup);
    if (germanStatements) statements.push(germanStatements.cleanup);
    await batch(binding, statements);
    return {
      ok: true,
      data: {
        articleId: input.articleId,
        versionId,
        versionRevision,
        publicationId,
        publicationRevision,
        publicationState: input.targetState,
        versionCreated,
        publicationApplied,
        idempotent: false,
        ...(generationCommit ? { generation: generationCommit.result } : {}),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = message.includes("e2e_commit_snapshot_match") ? "stale_revision"
      : message.includes("e2e.invalid_replay") ? "invalid_input" : "unavailable";
    if(supplement?.onFailure){
      const underlying=message.replace(/^(?:D1_ERROR|D1_EXEC_ERROR):\s*/u,"");
      const recognized=underlying.match(/\b(?:bverfg_neuris_[a-z0-9_]+|e2e_[a-z0-9_]+|e2e\.[a-z0-9_]+|neuris_supplement\.[a-z0-9_]+|core_d1\.[a-z0-9_]+)\b/u)?.[0]
        ??underlying.match(/(?:CHECK|UNIQUE|NOT NULL|FOREIGN KEY) constraint failed(?:: [a-zA-Z0-9_., ]{1,180})?/u)?.[0]
        ??underlying.match(/(?:Expression tree is too large|too many SQL variables|parser stack overflow|no such (?:table|column): [a-zA-Z0-9_.]+)/iu)?.[0]
        ??underlying.replace(/"[^"]*"|'[^']*'|[a-f0-9]{32,}/giu,"[redacted]").slice(0,180);
      supplement.onFailure(recognized.replace(/[^a-zA-Z0-9_.,: -]/gu,"_").slice(0,200));
    }
    return { ok: false, error: articlePublicationError(code) };
  }
}

export async function deleteCoreCanaryArticleFromD1(binding: D1RuntimeDatabase, articleId: string) {
  const statements = [
    "DELETE FROM article_cache_outbox_p3 WHERE article_id=?",
    "DELETE FROM article_publication_requests_p3 WHERE article_id=?",
    "DELETE FROM article_audit_ledger_p3 WHERE article_id=?",
    "DELETE FROM article_publication_history_p3 WHERE article_id=?",
    "DELETE FROM article_publications_p3 WHERE article_id=?",
    "DELETE FROM article_version_heads_p3 WHERE article_id=?",
    "DELETE FROM article_content_versions_p3 WHERE article_id=?",
    "DELETE FROM article_lifecycle_events_p2 WHERE article_id=?",
    "DELETE FROM articles WHERE id=?",
  ].map((sql) => binding.prepare(sql).bind(articleId));
  await batch(binding, statements);
}
