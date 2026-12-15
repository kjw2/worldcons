import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import targets from "./neuris-pinpoint-targets.json";
import { approvalIdentity, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { bverfgOfficialDecisionUrl } from "./official-source-verify";

export const PINPOINT_POLICY = "worldcons.neuris-pinpoint-correction.v1";
export const PINPOINT_ACTOR = "worldcons-neuris-pinpoint-repair";
export const PINPOINT_SCHEMA = "worldcons.neuris-pinpoint-approval.v1";
export const PINPOINT_LEDGER = "852d283ddf9e8ccc8e7fca497c9e4ad82c8d35958000705e3813b5773edaf5e6";
export const PINPOINT_ARCHIVED_COURT = { doc: "KVRE467532601", sha: "8057fa9a3b6e8bda2ba54b5809824b7c581fee9786dc59845ae2d5fef7709f21" };
export type Pinpoint = (typeof targets)[number];
type Row = Record<string, unknown>;
export function pinpointTarget(articleId: unknown) {
  return targets.find(t => t.articleId === articleId);
}
export function requirePin(value: unknown, reason: string): asserts value {
  if (!value) throw Error("neuris_pinpoint." + reason);
}
export async function pinpointHash(value: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

// Offsets refer to UTF-16 units of the prior P3 body. Never replace a word,
// a digit, or part of the previously approved dissent.
export async function restorePinpoints(t: Pinpoint, previous: Row) {
  requirePin(previous.id === t.versionId && previous.article_id === t.articleId &&
    previous.content_hash === t.versionHash && Number(previous.revision) === t.previousRevision &&
    previous.source_key === "de-bverfg" && previous.version_role == null &&
    previous.original_url === previous.canonical_url && previous.original_published_at === t.date &&
    previous.canonical_url === "https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/" + t.doc &&
    typeof previous.summary_json === "string" && await pinpointHash(previous.summary_json) === t.summaryHash &&
    typeof previous.source_metadata === "string" && await pinpointHash(previous.source_metadata) === t.metadataHash,
  "previous_snapshot");
  const before = previous.cleaned_text;
  requirePin(typeof before === "string" && before.length === t.beforeLength &&
    await pinpointHash(before) === t.beforeSha256 && t.replacements.length === t.references &&
    t.schema === "worldcons.neuris-pinpoint-candidate.v1" && !t.approved, "previous_body");
  let boundary = before.length - t.unchangedSuffixLength;
  const suffix = before.slice(boundary);
  requirePin((suffix ? await pinpointHash(suffix) : null) === t.unchangedSuffixSha256, "suffix");
  let body = before;
  for (const [at, width, value] of [...t.replacements].reverse()) {
    requirePin(typeof at === "number" && Number.isInteger(at) && at >= 0 && at < boundary &&
      (width === 0 || width === 1) && at + width <= boundary && before.slice(at, at + width) === " ".repeat(width) &&
      typeof value === "string" && /^ *<(?:[A-D]|\d[0-9,. Rnf]*)> *$/u.test(value), "edit");
    body = body.slice(0, at) + value + body.slice(at + width);
    boundary = at;
  }
  requirePin(body.endsWith(suffix) && body.length === t.afterLength &&
    await pinpointHash(body) === t.afterSha256, "restored_body");
  return body;
}

export type CourtProof = { url: string; htmlSha256: string; bodySha256: string; state: string };
export function pinpointArtifact(t: Pinpoint, court: CourtProof) {
  requirePin(!t.hold && court.url === bverfgOfficialDecisionUrl(t.ecli, t.date.slice(0, 10)) &&
    (t.doc !== PINPOINT_ARCHIVED_COURT.doc || court.htmlSha256 === PINPOINT_ARCHIVED_COURT.sha) &&
    /^[a-f0-9]{64}$/u.test(court.htmlSha256) && court.bodySha256 === t.afterSha256 &&
    (court.state === "equal" || (t.unchangedSuffixLength > 0 && court.state === "supplemented_title_only_dissent")),
  "independent_source");
  return { schema: "worldcons.neuris-pinpoint-review.v1", ledger: PINPOINT_LEDGER,
    articleId: t.articleId, doc: t.doc, versionId: t.versionId, versionHash: t.versionHash,
    generation: t.generation, verification: t.verification, sourceRef: t.apiRef, normalizedRef: t.normalizedRef,
    before: t.beforeSha256, after: t.afterSha256, references: t.references, suffix: t.unchangedSuffixSha256,
    summary: t.summaryHash, metadata: t.metadataHash,
    court: { url: court.url, state: court.state, htmlSha256: court.htmlSha256, bodySha256: court.bodySha256 } };
}

export async function verifyPinpointSnapshot(t: Pinpoint, previous: Row, next: Row) {
  if (t.hold || !previous || !next || next.cleaned_text !== await restorePinpoints(t, previous)) return false;
  return ["source_key", "slug", "jurisdiction", "institution_name", "content_type", "original_url",
    "canonical_url", "original_language", "original_title", "original_published_at", "korean_title",
    "discovered_at", "fetched_at", "summarized_at", "case_key", "summary_json", "source_metadata"]
    .every(k => next[k] === previous[k]);
}

// Called by both the public reader and the independent search verifier.
export async function verifyPinpointRelease(previous: Row, next: Row, evidence: Row) {
  try {
    const t = pinpointTarget(next.article_id);
    if (!t || t.hold || next.parent_version_id !== t.versionId || Number(next.revision) !== t.previousRevision + 1 ||
        next.provenance_actor_id !== PINPOINT_ACTOR || next.prompt_ref !== PINPOINT_POLICY ||
        evidence.article_id !== t.articleId || evidence.policy_version !== PINPOINT_POLICY) return false;
    const identity = await approvalIdentity(t.articleId, next, PINPOINT_POLICY);
    if (identity.approvalKey !== evidence.approval_key || identity.approvalSnapshotHash !== evidence.approval_snapshot_hash ||
        identity.sourceContentHash !== evidence.source_content_hash) return false;
    const doc = JSON.parse(String(evidence.evidence_document));
    const artifact = pinpointArtifact(t, doc.sourceArtifact.court);
    const seal = await sha256Canonical(artifact);
    return doc.schema === PINPOINT_SCHEMA && doc.articleId === t.articleId && doc.actorId === PINPOINT_ACTOR &&
      doc.policyVersion === PINPOINT_POLICY && doc.versionId === next.id && doc.versionHash === next.content_hash &&
      doc.candidateId === t.normalizeJob && evidence.discovery_candidate_id === t.normalizeJob &&
      doc.pipelineRunId === evidence.pipeline_run_id && doc.approvalSnapshotHash === identity.approvalSnapshotHash &&
      doc.sourceContentHash === identity.sourceContentHash && evidence.evidence_ref === "core:e2e-approval:" + identity.approvalKey &&
      doc.checks?.previousReleasePreserved === true && doc.checks.archivedApiIntegrity === true &&
      doc.checks.officialTextVerified === true && doc.checks.pinpointDiffVerified === true &&
      doc.checks.summaryUnchanged === true && doc.checks.metadataUnchanged === true &&
      doc.humanApproval === false && doc.legalAccuracyVerified === false && doc.operatorReviewHash === seal &&
      doc.sourceArtifactHash === seal && evidence.source_artifact_hash === seal &&
      doc.sourceArtifactRef === "core:neuris-pinpoint:" + seal && evidence.source_artifact_ref === doc.sourceArtifactRef &&
      doc.approvalKey === evidence.approval_key && await sha256Canonical(doc.sourceArtifact) === seal &&
      await verifyPinpointSnapshot(t, previous, next);
  } catch { return false; }
}

export async function readPinpointRelease(db: D1RuntimeDatabase, id: string) {
  const t = pinpointTarget(id);
  if (!t || t.hold) return null;
  const rows = await e2eRows(db, `SELECT v.*,g.generation_id,g.approval_key,g.source_content_hash AS approved_source_hash,g.approval_snapshot_hash AS approved_snapshot_hash,
      g.projection_input_hash,g.approval_evidence_ref,g.source_evidence_ref,g.pipeline_run_id,g.discovery_candidate_id,
      g.approval_hash_schema,g.policy_version
    FROM article_publications_p3 p JOIN article_content_versions_p3 v ON v.article_id=p.article_id AND v.id=p.version_id
    JOIN bverfg_neuris_releases_v1 r ON r.article_id=p.article_id AND r.version_id=? AND r.version_hash=?
    JOIN e2e_generation_heads_v1 h ON h.article_id=p.article_id
    JOIN e2e_generations_v1 g ON g.article_id=h.article_id AND g.generation_id=h.generation_id
      AND g.expected_version_id=v.id AND g.expected_publication_id=p.id AND g.expected_publication_state='published'
      AND g.expected_version_revision=CAST(v.revision AS INTEGER) AND g.expected_publication_revision=CAST(p.revision AS INTEGER)
      AND g.policy_version=? AND g.approval_mode='automatic'
    WHERE p.article_id=? AND p.state='published' AND v.parent_version_id=? AND v.revision=p.revision`,
    t.firstVersion, t.firstHash, PINPOINT_POLICY, id, t.versionId);
  if (rows.length !== 1) return null;
  const next = rows[0];
  const [previous] = await e2eRows(db, "SELECT * FROM article_content_versions_p3 WHERE article_id=? AND id=?", id, t.versionId);
  const [proof] = await e2eRows(db, `SELECT * FROM e2e_approval_evidence_v1 WHERE article_id=? AND approval_key=?
    AND source_content_hash=? AND approval_snapshot_hash=? AND evidence_ref=? AND source_artifact_ref=?
    AND discovery_candidate_id=? AND pipeline_run_id=?`, id, next.approval_key, next.approved_source_hash,
    next.approved_snapshot_hash, next.approval_evidence_ref, next.source_evidence_ref, next.discovery_candidate_id, next.pipeline_run_id);
  if (!proof || !previous || !await verifyPinpointRelease(previous, next, proof)) return null;
  return { articleId: id, hash: String(next.content_hash), url: String(next.canonical_url), versionId: String(next.id),
    generationId: String(next.generation_id), reviewHash: String(proof.source_artifact_hash) };
}
