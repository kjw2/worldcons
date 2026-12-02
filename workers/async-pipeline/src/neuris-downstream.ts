import { canonicalJson } from "@/lib/backfill/canonical-json";
import { buildNeurisSummaryUserPrompt, NEURIS_FULL_SOURCE_MAX_CHARS, NEURIS_FULL_SOURCE_MAX_BYTES, SUMMARY_SYSTEM_PROMPT } from "@/lib/ai/prompts";
import { completeGatewaySummaryJson, type GatewaySummaryConfig } from "@/lib/ai/gateway-summary";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { SummarySchema } from "@/lib/ai/schema";
import { approvalSourceMetadata, transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { approvalIdentity, HUMAN_APPROVAL_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { prepareApprovalEvidence } from "@/lib/cloudflare/e2e/manual-approval";
import { readDiscoverySnapshot } from "@/lib/cloudflare/ingest-stages/discovery-coverage";
import { latestM8ScheduledSlot } from "@/lib/cloudflare/async-pipeline/contracts";
import { NEURIS_RECOVERY_MANIFEST, NEURIS_VERIFIED_RECOVERY_JOB, readWatchdogDiscovery } from "@/lib/ops/watchdog-staged";
import type { NormalizedArticle } from "@/lib/sources/types";
import { neurisDetailUrl } from "./neuris-bverfg";
import { readNeurisNormalized, sha256Bytes } from "./neuris-bverfg-stage";
import { runNeurisCorePromotion, verifyNeurisInventory, type NeurisBindings } from "./neuris-core-promotion";

export const NEURIS_DOWNSTREAM_POLICY = "bverfg-neuris-restricted-downstream-v1";
type Action = "inspect" | "ai" | "publish";
export interface NeurisDownstreamRequest {
  action: Action;
  articleId: string;
  approval?: unknown;
}
export interface NeurisReviewerConfig {
  WORLDCONS_NEURIS_AI_REVIEWER?: string;
  WORLDCONS_NEURIS_PUBLIC_REVIEWER?: string;
  WORLDCONS_NEURIS_AI_ENABLED?: string;
  WORLDCONS_NEURIS_PUBLIC_ENABLED?: string;
}
type Observation = { through: string; slots: { day: string; jobId: string; manifestRef: string }[] };
const DAY = 86_400_000;
const FIRST_PRIMARY_SLOT = "2026-12-01T21:00:00.000Z";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const HASH = /^[a-f0-9]{64}$/u;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function verifyNeurisObservation({ ingestDb, bucket }: NeurisBindings, now: string): Promise<Observation | null> {
  const end = latestM8ScheduledSlot("crawler-daily", Date.parse(now));
  if (end === null || end < Date.parse(FIRST_PRIMARY_SLOT) + 7 * DAY) return null;
  const slots = [];
  for (let offset = 7; offset > 0; offset--) {
    const start = end - offset * DAY;
    const slot = new Date(start).toISOString();
    const day = slot.slice(0, 10);
    const [job] = await e2eRows(ingestDb, `SELECT id,result_ref,completed_at FROM ingest_stage_jobs
      WHERE stage='discovery' AND status='succeeded' AND source_key='de-bverfg'
        AND article_id='scheduled-discovery:de-bverfg:1:default' AND source_version=? AND created_at=?`,
      "discovery-request-v1:" + day, slot);
    const watch = slot === FIRST_PRIMARY_SLOT && !String(job?.result_ref).startsWith("neuris:api-window:")
      ? await readWatchdogDiscovery(ingestDb, "de-bverfg", slot, new Date(start + DAY - 1).toISOString()) : [];
    const recovery = watch.find(row => row.coverage === "api-window" && row.recovery_completed_at);
    const completion = Date.parse(String(recovery?.completed_at ?? job?.completed_at));
    if (!(completion >= start && completion < start + DAY)) return null;
    const jobId = recovery ? NEURIS_VERIFIED_RECOVERY_JOB : String(job.id);
    const snapshot = await readDiscoverySnapshot(ingestDb, bucket, jobId);
    const manifestRef = snapshot?.scope.evidenceRef;
    const observed = Date.parse(String(snapshot?.observedAt));
    if (!manifestRef || snapshot.sourceKey !== "de-bverfg" || !(observed >= start && observed <= completion) ||
      (recovery ? manifestRef !== NEURIS_RECOVERY_MANIFEST || snapshot.scope.coverage !== undefined
        : snapshot.scope.coverage !== "api-window" || job.result_ref !== `neuris:api-window:${manifestRef}`)) return null;
    await verifyNeurisInventory(bucket, jobId, manifestRef, day);
    slots.push({ day, jobId, manifestRef });
  }
  return { through: new Date(end).toISOString(), slots };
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
  const ai = reviewer(config.WORLDCONS_NEURIS_AI_REVIEWER);
  const pub = reviewer(config.WORLDCONS_NEURIS_PUBLIC_REVIEWER);
  if (ai.id === pub.id || canonicalJson(ai.publicKey) === canonicalJson(pub.publicKey)) throw Error("neuris.reviewers_must_differ");
  const trusted = scope === "ai" ? ai : pub;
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
  observe = verifyNeurisObservation) {
  const { coreDb: core, bucket } = bindings;
  if (!UUID.test(input.articleId) || !["inspect", "ai", "publish"].includes(input.action)) throw Error("neuris.invalid_downstream_request");
  const [owner] = await e2eRows(core, "SELECT * FROM bverfg_neuris_promotions_v1 WHERE article_id=?", input.articleId);
  if (!owner) throw Error("neuris.private_owner_required");
  const now = clock();
  const checked = await runNeurisCorePromotion(bindings, String(owner.normalize_job_id), now);
  if (checked.state !== "promoted_private" || checked.articleId !== input.articleId || checked.evidenceHash !== owner.evidence_hash) {
    throw Error("neuris.downstream_lineage_changed");
  }
  const [article] = await e2eRows(core, "SELECT * FROM articles WHERE id=?", input.articleId);
  const metadata = record(JSON.parse(String(article.source_metadata)));
  const promotion = record(metadata.neurisPromotion);
  const normalizedRef = String(promotion.normalizedRef);
  const normalized = record(await readNeurisNormalized(bucket, normalizedRef));
  const body = normalized.body;
  const identity = record(normalized.identity);
  const url = neurisDetailUrl(String(identity.documentNumber));
  const bodySha256 = String(normalized.bodySha256);
  if (article.source_key !== "de-bverfg" || article.canonical_url !== url || article.original_url !== url ||
    owner.canonical_url !== url || promotion.evidenceHash !== owner.evidence_hash ||
    normalized.state !== "held_for_approval" || normalized.collectionPublishable !== false ||
    typeof body !== "string" || body.trim().length < 500 || !HASH.test(bodySha256) || article.content_hash !== bodySha256 ||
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
  const [result] = await e2eRows(core, `SELECT c.approval_hash,c.approval,s.summary_hash,s.summary_json,s.completed_at
    FROM bverfg_neuris_ai_claims_v1 c LEFT JOIN bverfg_neuris_ai_results_v1 s ON s.article_id=c.article_id
    WHERE c.article_id=?`, input.articleId);
  const [release] = await e2eRows(core, `SELECT r.approval_hash,r.version_id,p.state,g.state AS search_state
    FROM bverfg_neuris_releases_v1 r LEFT JOIN article_publications_p3 p ON p.article_id=r.article_id
    LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=r.article_id
    LEFT JOIN e2e_generation_progress_v1 g ON g.generation_id=h.generation_id WHERE r.article_id=?`, input.articleId);
  const replay = input.approval === undefined ? null : await sha256Canonical(input.approval);
  if (input.action === "ai" && result) {
    if (result.approval_hash !== replay) throw Error("neuris.ai_permit_consumed");
    return { state: result.summary_hash ? "summarized_private" : "ai_permit_consumed", ...evidence, summaryHash: result.summary_hash };
  }
  if (input.action === "publish" && release) {
    if (release.approval_hash !== replay || release.state !== "published") throw Error("neuris.release_already_decided");
    return { state: release.state, ...evidence, versionId: release.version_id, searchState: release.search_state };
  }

  const summary = result?.summary_json ? SummarySchema.parse(JSON.parse(String(result.summary_json))) : null;
  if (summary && await sha256Canonical(summary) !== result.summary_hash) throw Error("neuris.invalid_private_summary");
  const legalAudit = summary && auditLegalEvidence({
    sourceKey: "de-bverfg", originalTitle: String(article.original_title), cleanedText: body,
  }, summary);
  const collection = record(metadata.collection);
  const safety = record(metadata.collectionSafety);
  const catalog = record(metadata.catalog);
  if (collection.strategy !== "official-neuris-api" || collection.sourceUrlVerified !== true ||
    collection.robotsDisallowed === true || safety.publishable === false || metadata.sourceTextStatus === "not_available" ||
    [1, true, "1"].includes(catalog.sourceOnly as never)) throw Error("neuris.source_policy_blocked");

  const articleMetadata = { ...metadata, collection: { ...collection, sourceTextAvailable: true, publishable: true } };
  const reviewed = { ...article, source_metadata: articleMetadata, cleaned_text: body, summary_json: result?.summary_json ?? null,
    korean_title: summary?.koreanTitle ?? null, summarized_at: result?.completed_at ?? null, status: "summarized",
    translation_status: "translated", review_state: "approved", lifecycle_review_state: "approved",
    lifecycle_collection_state: "source_text_ready", lifecycle_processing_state: "complete" };
  const snapshot = { ...reviewed, source_metadata: approvalSourceMetadata(articleMetadata, true) };
  const version = summary ? await approvalIdentity(input.articleId, snapshot, HUMAN_APPROVAL_POLICY) : null;
  const observation = await observe(bindings, now);
  const observationHash = observation ? await sha256Canonical(observation) : null;
  if (input.action === "inspect") return {
    state: release?.state ?? (summary ? "summarized_private" : result ? "ai_permit_consumed" : "held_private"),
    ...evidence, canonicalUrl: url, observation, observationHash, inputCapacity, summary, summaryHash: result?.summary_hash ?? null,
    approvalSnapshotHash: version?.approvalSnapshotHash ?? null, versionId: release?.version_id ?? null,
    searchState: release?.search_state ?? null, legalFindings: legalAudit?.findings ?? [],
    aiEnabled: config.WORLDCONS_NEURIS_AI_ENABLED === "true", publicationEnabled: config.WORLDCONS_NEURIS_PUBLIC_ENABLED === "true",
  };
  if (!observation || !observationHash) throw Error("neuris.observation_required");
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
    const review = await verifyReview(input.approval, config, "ai", { ...evidence, observationHash },
      [observation.through, String(owner.promoted_at)].sort().at(-1)!, clock());
    const claimedAt = clock();
    if (Date.parse(claimedAt) >= review.expiresAt ||
      latestM8ScheduledSlot("crawler-daily", Date.parse(claimedAt)) !== latestM8ScheduledSlot("crawler-daily", Date.parse(now))) {
      throw Error("neuris.approval_expired");
    }
    const [claim] = await e2eRows(core, `INSERT INTO bverfg_neuris_ai_claims_v1
      (article_id,normalize_job_id,evidence_hash,body_sha256,normalized_ref,approval_hash,approval,observation,claimed_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_claims_v1 WHERE article_id=?)
      RETURNING article_id`, input.articleId, evidence.normalizeJobId, evidence.evidenceHash, bodySha256,
      normalizedRef, review.approvalHash, canonicalJson(review.approval), canonicalJson(observation), claimedAt, input.articleId);
    if (!claim) throw Error("neuris.ai_permit_consumed");
    try {
      if (Date.parse(clock()) >= review.expiresAt) throw Error("neuris.approval_expired");
      // Preserve the seal on malformed output instead of issuing a second provider request.
      const completion = await completeGatewaySummaryJson([
        { role: "system", content: SUMMARY_SYSTEM_PROMPT }, { role: "user", content: userPrompt },
      ], { ...gateway, repairInvalidJson: false });
      const completedAt = clock();
      const parsed = SummarySchema.parse(JSON.parse(completion.content));
      if (!/[\uAC00-\uD7A3]/u.test(parsed.koreanTitle) || !parsed.summary.coreSummary.some(line => /[\uAC00-\uD7A3]/u.test(line))) {
        throw Error("neuris.invalid_private_summary");
      }
      const model = /^[a-zA-Z0-9._:/-]{1,160}$/u.test(completion.model) ? completion.model : "unknown";
      const saved = { ...parsed, originalTitle: source.originalTitle,
        aiMetadata: { provider: completion.provider, model, generatedAt: completedAt } };
      const summaryJson = JSON.stringify(saved);
      // The public provider must be able to return the exact summary for E2E verification.
      if (summaryJson.length > 12_000 || Date.parse(completedAt) >= review.expiresAt) throw Error("neuris.invalid_private_summary");
      const summaryHash = await sha256Canonical(saved);
      await e2eRows(core, `INSERT INTO bverfg_neuris_ai_results_v1
        (article_id,approval_hash,summary_hash,summary_json,completed_at) VALUES (?,?,?,?,?)`,
        input.articleId, review.approvalHash, summaryHash, summaryJson, completedAt);
      return { state: "summarized_private", ...evidence, summaryHash };
    } catch {
      throw Error("neuris.ai_attempt_unconfirmed");
    }
  }

  if (config.WORLDCONS_NEURIS_PUBLIC_ENABLED !== "true") throw Error("neuris.publication_disabled");
  if (!summary || !version || !result?.completed_at) throw Error("neuris.private_summary_required");
  if (legalAudit?.status !== "pass") throw Error("neuris.legal_evidence_blocked");
  const review = await verifyReview(input.approval, config, "publish", { ...evidence, observationHash,
    summaryHash: result.summary_hash, approvalSnapshotHash: version.approvalSnapshotHash },
    [observation.through, String(result.completed_at)].sort().at(-1)!, clock());
  if (record(record(JSON.parse(String(result.approval))).review).reviewerId === review.actorId) {
    throw Error("neuris.reviewers_must_differ");
  }
  const requestId = "neuris-release:" + review.approvalHash;
  const proof = await prepareApprovalEvidence(core, input.articleId, snapshot, HUMAN_APPROVAL_POLICY, "human", {
    schema: "worldcons.human-approval.v1", actorId: review.actorId, note: review.note, requestId,
    checks: { reviewedExactSnapshot: true, officialHost: true, publicPermission: true, summarySchema: true,
      riskFlagsAcknowledged: true, piiReviewed: true, legalAccuracyReviewed: true, dataSafetyReviewed: true },
    riskFlags: summary.riskFlags, neurisReviewHash: review.approvalHash,
  }, clock());
  const published = await transitionArticlePublicationInD1(core, {
    articleId: input.articleId, targetState: "published", actorType: "human", actorId: review.actorId,
    captureLegacy: true, expectedVersionRevision: 0, expectedPublicationRevision: 0,
    expectedLegacyUpdatedAt: String(article.updated_at), reason: review.note, idempotencyKey: requestId, e2eApproval: proof.context,
  }, {
    reviewedArticle: reviewed, approvalEvidence: proof.insert, clock,
    releaseStatements: (version, at) => {
      if (Date.parse(at) >= review.expiresAt ||
        latestM8ScheduledSlot("crawler-daily", Date.parse(at)) !== latestM8ScheduledSlot("crawler-daily", Date.parse(now))) {
        throw Error("neuris.approval_expired");
      }
      return [
        core.prepare(`INSERT INTO bverfg_neuris_releases_v1
          (article_id,version_id,version_hash,approval_key,approval_hash,approval,observation,article_metadata,version_metadata,released_at)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(input.articleId, version.id, version.content_hash, proof.identity.approvalKey,
          review.approvalHash, canonicalJson(review.approval), canonicalJson(observation), JSON.stringify(articleMetadata),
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
