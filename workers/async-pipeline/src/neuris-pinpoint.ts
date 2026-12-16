import { canonicalJson } from "@/lib/backfill/canonical-json";
import { transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { APPROVAL_HASH_SCHEMA, approvalIdentity, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { bverfgOfficialDecisionUrl } from "@/lib/ingest/official-source-verify";
import { PINPOINT_ACTOR, PINPOINT_ARCHIVED_COURT, PINPOINT_POLICY, PINPOINT_SCHEMA, pinpointTarget, pinpointArtifact, readPinpointRelease,
  applyReviewedReasons, reasonReview, requirePin, restorePinpoints, verifyPinpointSnapshot, type Pinpoint } from "@/lib/ingest/neuris-pinpoint";
import { NEURIS_TEXT_POLICY } from "./neuris-text";
import { createNeurisBverfgClient, NEURIS_MAX_BYTES, NeurisRequestError, parseNeurisDetail, type NeurisIdentity } from "./neuris-bverfg";
import { readNeurisNormalized, sha256Bytes } from "./neuris-bverfg-stage";
import { compareNeurisOfficialSource, NEURIS_OFFICIAL_HTML_MAX_BYTES, NEURIS_OFFICIAL_POLICY } from "./neuris-source-integrity";
import type { NeurisBindings } from "./neuris-core-promotion";

type Row = Record<string, unknown>;
const archived = PINPOINT_ARCHIVED_COURT;
const htmlRef = (sha: string) => "stages/private-neuris/" + NEURIS_OFFICIAL_POLICY + "/html/" + sha + ".html";
const receiptRef = (sha: string) => "stages/private-neuris/neuris-pinpoint-review-v1/" + sha + ".json";
const decode = (bytes: ArrayBuffer) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
async function read(bucket: NeurisBindings["bucket"], key: string, max: number) {
  const bytes = await (await bucket.get(key))?.arrayBuffer();
  requirePin(bytes && bytes.byteLength > 0 && bytes.byteLength <= max, "missing_artifact");
  return bytes;
}

export function pinpointCommand(payload: unknown) {
  const data = payload as Row | null;
  const reasons = data?.mode === "inspect-neuris-reasons" || data?.mode === "publish-neuris-reasons";
  if (!reasons && data?.mode !== "inspect-neuris-pinpoints" && data?.mode !== "publish-neuris-pinpoints") return null;
  if (!data) return null;
  const t = pinpointTarget(data.articleId);
  const publish = data.mode === "publish-neuris-pinpoints" || data.mode === "publish-neuris-reasons";
  if (reasons) requirePin(t?.hold && reasonReview(t.articleId), "reason_command");
  requirePin(t && Object.keys(data).sort().join(",") === (publish ? "articleId,mode,reviewHash" : "articleId,mode"),
    "command");
  const mode = reasons ? { reasons: true as const } : {};
  if (!publish) return { articleId: t.articleId, reviewHash: null, ...mode };
  requirePin((reasons || !t.hold) && typeof data.reviewHash === "string" && /^[a-f0-9]{64}$/u.test(data.reviewHash), "approval");
  return { articleId: t.articleId, reviewHash: data.reviewHash, ...mode };
}

async function previousRelease(db: NeurisBindings["coreDb"], t: Pinpoint) {
  const [version] = await e2eRows(db, `SELECT v.* FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id
    JOIN article_content_versions_p3 v ON v.article_id=a.id AND v.id=p.version_id AND v.revision=p.revision
    JOIN bverfg_neuris_releases_v1 r ON r.article_id=a.id AND r.version_id=? AND r.version_hash=?
    JOIN bverfg_neuris_promotions_v1 m ON m.article_id=a.id AND m.ecli=? AND m.normalize_job_id=?
    JOIN e2e_generation_heads_v1 h ON h.article_id=p.article_id AND h.generation_id=?
    JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.article_id=a.id AND g.expected_version_id=v.id
      AND g.expected_publication_id=p.id AND g.expected_publication_revision=CAST(p.revision AS INTEGER)
    JOIN e2e_generation_progress_v1 z ON z.generation_id=g.generation_id AND z.state='completed_verified'
    JOIN e2e_verification_evidence_v1 e ON e.generation_id=g.generation_id AND e.evidence_id=? AND e.result='completed_verified'
    WHERE a.id=? AND p.version_id=? AND p.state='published' AND a.status='summarized' AND a.content_hash=?
      AND a.review_state='approved' AND a.lifecycle_review_state='approved' AND a.lifecycle_attention_state='clear'
      AND a.cleaned_text IS NULL AND a.summary_json IS NULL AND a.canonical_url=v.canonical_url
      AND json_extract(a.source_metadata,'$.neurisPromotion.normalizedRef')=?`,
    t.firstVersion, t.firstHash, t.ecli, t.normalizeJob, t.generation, t.verification, t.articleId, t.versionId,
    t.originalHash, t.normalizedRef);
  requirePin(version, "release_changed");
  return version;
}

// Require both dated API captures to reproduce the previous publication,
// the same rejected comparison and finally the exact archived court result.
export function correctedReasons(doc: string, value: unknown) {
  requirePin(typeof value === "string", "reason_input");
  if (doc === "KVRE467542601") {
    const token = "Gerichtshofsnoch";
    requirePin(value.indexOf(token) === 7616 && value.lastIndexOf(token) === 7616, "reason_boundary");
    return value.replace(token, "Gerichtshofs noch");
  }
  const boundary = "sei. I. Der Antrag auf Unterbrechung der Strafvollstreckung";
  requirePin(doc === "KVRE467412601" && value.startsWith("1. a) Das Landgericht Bonn ") &&
    value.indexOf(boundary) === 4154 && value.lastIndexOf(boundary) === 4154, "reason_sections");
  return "I. " + value.replace(boundary, boundary.replace(" I. ", " II. "));
}

async function review(bindings: NeurisBindings, t: Pinpoint, reviewHash: string | null, reasons: boolean) {
  const { bucket, coreDb } = bindings;
  const old = await previousRelease(coreDb, t);
  let body = await restorePinpoints(t, old);
  const n = await readNeurisNormalized(bucket, t.normalizedRef) as { identity: NeurisIdentity; rawRef: string };
  requirePin(n.rawRef === t.apiRef && n.identity.documentNumber === t.doc && n.identity.ecli === t.ecli &&
    n.identity.decisionDate === t.date.slice(0, 10) && t.textPolicy === NEURIS_TEXT_POLICY, "lineage");
  const api = await read(bucket, t.apiRef, NEURIS_MAX_BYTES);
  requirePin(t.apiRef.endsWith("/" + await sha256Bytes(api) + ".json"), "api_hash");
  const raw = JSON.parse(decode(api));
  const legacy = parseNeurisDetail(raw, n.identity, true, "legacy").body;
  const corrected = parseNeurisDetail(raw, n.identity, true, NEURIS_TEXT_POLICY).body;
  const suffix = body.slice(body.length - t.unchangedSuffixLength);
  requirePin(legacy + suffix === old.cleaned_text && corrected + suffix === body, "parser_difference");
  const plan = reasons ? reasonReview(t.articleId) : undefined;
  if (t.hold && !plan) return { state: "held" as const, reason: "prior_reasons_mismatch", references: t.references };
  const url = bverfgOfficialDecisionUrl(t.ecli, n.identity.decisionDate);
  requirePin(url, "url");
  let html: ArrayBuffer;
  let sha: string;
  if (reviewHash || plan || t.doc === archived.doc) {
    const receipt = reviewHash && JSON.parse(decode(await read(bucket, receiptRef(reviewHash), 16384)));
    sha = reviewHash ? receipt?.court?.htmlSha256 : plan?.court ?? archived.sha;
    requirePin(typeof sha === "string" && /^[a-f0-9]{64}$/u.test(sha) &&
      (!plan || plan.court === sha) && (t.doc !== archived.doc || sha === archived.sha), "court_ref");
    html = await read(bucket, htmlRef(sha), NEURIS_OFFICIAL_HTML_MAX_BYTES);
    requirePin(await sha256Bytes(html) === sha, "court_hash");
  } else {
    const site = await createNeurisBverfgClient(bindings.ingestDb).official(n.identity).catch(error => {
      if (!(error instanceof NeurisRequestError)) throw error;
      return { state: "unavailable" as const, reason: error.message };
    });
    if (site.state !== "fetched") return { state: "held" as const, reason: site.reason, references: t.references };
    requirePin(site.url === url, "court_url");
    html = new Uint8Array(site.bytes).buffer;
    sha = await sha256Bytes(html);
  }
  const compare = (detail: typeof raw) => compareNeurisOfficialSource(n.identity, detail, { url, html: decode(html) });
  let equal = compare(raw);
  if (plan) {
    const later = await readNeurisNormalized(bucket, plan.normalization) as Record<string, unknown>;
    const source = later.officialSource as Record<string, unknown>;
    requirePin(later.collectionPublishable === false && later.state === "needs_review" &&
      JSON.stringify(later.reviewReasons) === '["reasons_mismatch"]' && later.rawRef === plan.detail &&
      plan.detail !== String(t.apiRef) && await sha256Canonical(later.identity) === await sha256Canonical(n.identity) &&
      source.state === "fetched" && source.url === url && source.sha256 === sha && source.rawRef === htmlRef(sha) &&
      source.comparison === "rejected" && source.reason === "reasons_mismatch", "reason_lineage");
    const bytes = await read(bucket, plan.detail, NEURIS_MAX_BYTES);
    requirePin(plan.detail.endsWith("/" + await sha256Bytes(bytes) + ".json"), "reason_api");
    const next = JSON.parse(decode(bytes));
    body = await applyReviewedReasons(t, body);
    for (const detail of [raw, next]) {
      const failure = compare(detail);
      requirePin(failure.state === "rejected" && failure.reason === "reasons_mismatch" &&
        parseNeurisDetail(detail, n.identity, true, "legacy").body === legacy &&
        parseNeurisDetail(detail, n.identity, true, NEURIS_TEXT_POLICY).body === corrected, "reason_difference");
      equal = compare({ ...detail, gruende: correctedReasons(t.doc, detail.gruende) });
      requirePin(equal.state === "equal" && !equal.appendix && equal.body === body, "reason_comparison");
    }
  }
  if (equal.state === "rejected") return { state: "held" as const, reason: equal.reason, references: t.references };
  const full = equal.body + (equal.appendix ? "\n\n" + equal.appendix : "");
  if (full !== body) return { state: "held" as const, reason: "court_body_mismatch", references: t.references };
  const court = { url, htmlSha256: sha, bodySha256: plan?.expected ?? t.afterSha256, state: equal.state };
  const artifact = pinpointArtifact(t, court);
  const seal = await sha256Canonical(artifact);
  if (reviewHash) {
    requirePin(seal === reviewHash && await sha256Canonical(JSON.parse(decode(
      await read(bucket, receiptRef(reviewHash), 16384)))) === seal, "review_changed");
  } else {
    const write = async (ref: string, bytes: Uint8Array, contentType: string) => {
      await bucket.put(ref, bytes, { httpMetadata: { contentType } });
    };
    if (!plan && t.doc !== archived.doc) await write(htmlRef(sha), new Uint8Array(html), "text/html");
    requirePin(await sha256Bytes(await read(bucket, htmlRef(sha), NEURIS_OFFICIAL_HTML_MAX_BYTES)) === sha, "html_changed");
    await write(receiptRef(seal), new TextEncoder().encode(canonicalJson(artifact)), "application/json");
    requirePin(await sha256Canonical(JSON.parse(decode(await read(bucket, receiptRef(seal), 16384)))) === seal,
      "review_unreadable");
  }
  await previousRelease(coreDb, t);
  return { state: "ready" as const, old, body, artifact, court, seal };
}

// A separate authenticated, single-article command must name a validated review.
// No operation advances another article or changes the sealed initial release.
export async function runPinpointCommand(bindings: NeurisBindings,
  command: { articleId: string; reviewHash: string | null; reasons?: true }, workflowId: string) {
  const { coreDb: db } = bindings;
  const t = pinpointTarget(command.articleId);
  const seal = command.reviewHash;
  const reasons = command.reasons === true;
  requirePin(t && (!reasons || (t.hold && reasonReview(t.articleId))) &&
    (seal === null || ((reasons || !t.hold) && /^[a-f0-9]{64}$/u.test(seal))), "not_allowed");
  const already = await readPinpointRelease(db, t.articleId);
  if (already) {
    requirePin(!seal || already.reviewHash === seal, "replay");
    return { state: "already_published", versionId: already.versionId, generationId: already.generationId };
  }
  const checked = await review(bindings, t, seal, reasons);
  if (checked.state === "held") return checked;
  if (!seal) return { state: "ready_for_review", articleId: t.articleId, versionId: t.versionId,
    reviewHash: checked.seal, references: t.references, courtState: checked.court.state };
  const { old, body, court, artifact } = checked;
  const [owner] = await e2eRows(db, "SELECT * FROM articles WHERE id=?", t.articleId);
  requirePin(owner && owner.canonical_url === old.canonical_url && seal === checked.seal, "owner");
  const reviewed: Row = { ...owner, cleaned_text: body };
  for (const field of ["slug", "source_key", "jurisdiction", "institution_name", "content_type", "case_key",
    "original_url", "canonical_url", "original_language", "original_title", "korean_title", "original_published_at",
    "discovered_at", "fetched_at", "summarized_at", "summary_json", "source_metadata", "error_metadata"])
    reviewed[field] = old[field];
  const identity = await approvalIdentity(t.articleId, reviewed, PINPOINT_POLICY);
  const approval = { policyVersion: PINPOINT_POLICY, hashSchema: APPROVAL_HASH_SCHEMA, mode: "automatic",
    evidenceRef: "core:e2e-approval:" + identity.approvalKey, sourceEvidenceRef: "core:neuris-pinpoint:" + seal,
    pipelineRunId: "neuris-pinpoint:" + workflowId, discoveryCandidateId: t.normalizeJob } as const;
  const now = new Date().toISOString();
  let reason = "";
  const result = await transitionArticlePublicationInD1(db, {
    articleId: t.articleId, targetState: "published", actorType: "system", actorId: PINPOINT_ACTOR,
    expectedLegacyUpdatedAt: String(owner.updated_at), expectedVersionRevision: t.previousRevision,
    expectedPublicationRevision: t.previousRevision, captureLegacy: true, promptRef: PINPOINT_POLICY,
    provenanceActorType: "import", provenanceActorId: PINPOINT_ACTOR, e2eApproval: approval,
    idempotencyKey: "neuris-pinpoint:" + identity.approvalKey, reason: reasons ? "Restore citations and verified court spacing or section labels." : "Restore verified citation pinpoints only.",
  }, undefined, {
    reviewedArticle: reviewed, pinpoint: { reviewHash: seal, court },
    onFailure(code) { reason = code; },
    async approvalEvidence(version: Row) {
      requirePin(await verifyPinpointSnapshot(t, old, version) &&
        (await approvalIdentity(t.articleId, version, PINPOINT_POLICY)).approvalKey === identity.approvalKey, "version");
      const doc = { schema: PINPOINT_SCHEMA, policyVersion: PINPOINT_POLICY, articleId: t.articleId, ...identity,
        versionId: version.id, versionHash: version.content_hash, actorId: PINPOINT_ACTOR,
        sourceArtifact: artifact, sourceArtifactHash: seal, operatorReviewHash: seal,
        sourceArtifactRef: approval.sourceEvidenceRef, candidateId: t.normalizeJob,
        pipelineRunId: approval.pipelineRunId, observedAt: now, humanApproval: false, legalAccuracyVerified: false,
        checks: { previousReleasePreserved: true, archivedApiIntegrity: true, officialTextVerified: true,
          pinpointDiffVerified: true, ...(reasons ? { reasonComparisonVerified: true } : {}), summaryUnchanged: true, metadataUnchanged: true } };
      return db.prepare(`INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,
        source_content_hash,policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,
        pipeline_run_id,evidence_document,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(identity.approvalKey, t.articleId, identity.approvalSnapshotHash, identity.sourceContentHash,
          PINPOINT_POLICY, approval.evidenceRef, approval.sourceEvidenceRef, seal, t.normalizeJob,
          approval.pipelineRunId, canonicalJson(doc), now);
    },
  });
  if (!result.ok) throw Error("neuris_pinpoint.publication_" + result.error.code + "_" + reason);
  const generation = result.data.generation;
  requirePin(generation?.searchRepairOutboxId, "missing_projection");
  return { state: "published_pending_verification", versionId: result.data.versionId,
    generationId: generation.generationId, outboxId: generation.searchRepairOutboxId };
}
