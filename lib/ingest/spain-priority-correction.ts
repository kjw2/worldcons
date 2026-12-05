import evidence from "../../docs/operations/worldcons-spain-p3-3-priority-six-evidence-20261205.json";
import drafts from "../../docs/operations/worldcons-spain-p3-3-priority-six-drafts-20261205.json";
import { SummarySchema } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import {
  cleanSpainStructuredOrder, compactSpanish, SPAIN_CORRECTION_SOURCE, spainArchivedSections,
  spainCorrectionObject, spainCorrectionSha, spainCoverage,
} from "./spain-published-correction";

export const SPAIN_PRIORITY_CORRECTION_POLICY = "worldcons.spain-p3-3-snapshot-correction.v1";
export const SPAIN_PRIORITY_APPROVAL_SCHEMA = "worldcons.spain-p3-3-snapshot-correction-approval.v1";

export function spainPriorityTarget(articleId: unknown) {
  const source = evidence.records.find(row => row.id === articleId);
  const draft = source && drafts.items.find(item => item.hj === source.hj);
  return source && draft ? { source, draft } : null;
}

export type SpainPriorityTarget = NonNullable<ReturnType<typeof spainPriorityTarget>>;
type Row = Record<string, unknown>;
type Sections = { antecedents: string; reasons: string; disposition: string; opinions: string };
export type SpainPriorityOfficial = {
  hjId: string;
  candidate: { url: string; title: string; publishedAt?: string | null; metadata: Record<string, unknown> };
  text: string;
  contentHash: string;
  sections: Sections;
  explicitlyRestricted: boolean;
  detailIdentity?: { heading: string; ecli: string; decisionDate: string };
};

export function spainPriorityMetadataMatches(row: Row, target: SpainPriorityTarget) {
  const { source } = target;
  const metadata = spainCorrectionObject(row.source_metadata);
  const collection = spainCorrectionObject(metadata.collection);
  return row.source_key === SPAIN_CORRECTION_SOURCE && row.original_url === source.url
    && row.canonical_url === source.url && row.original_title === source.coreTitle
    && row.original_published_at === source.date && metadata.caseNumber === source.caseNumber
    && String(metadata.hjId) === String(source.hj) && metadata.ecli === source.officialDetailIdentity.ecli
    && collection.publishable === true && collection.sourceUrlVerified === true
    && collection.sourceTextAvailable === true && collection.robotsDisallowed !== true
    && spainCorrectionObject(metadata.collectionSafety).publishable === true
    && metadata.review == null && metadata.reviewHistory == null
    && metadata.sourceTextStatus !== "not_available"
    && ![true, 1, "1"].includes(spainCorrectionObject(metadata.catalog).sourceOnly as never);
}

export async function checkSpainPrioritySource(target: SpainPriorityTarget, coreBody: string, archivedBody: string, official: SpainPriorityOfficial) {
  const { source, draft } = target;
  if (official.explicitlyRestricted || official.hjId !== String(source.hj)
    || official.candidate.url !== source.url || official.candidate.title !== source.officialTitle
    || official.candidate.publishedAt !== source.date || official.candidate.metadata.caseNumber !== source.caseNumber
    || await sha256Canonical(official.detailIdentity ?? null) !== await sha256Canonical(source.officialDetailIdentity)
    || coreBody !== official.text || await spainCorrectionSha(coreBody) !== source.coreBodyHash
    || await spainCorrectionSha(official.text) !== source.officialBodyHash
    || await spainCorrectionSha(official.text.replace(/\s+/gu, " ").trim()) !== source.coreContentHash
    || official.contentHash !== source.officialNormalizedWhitespaceHash) {
    throw Error("spain_priority.core_or_official_source_changed");
  }

  const order = compactSpanish(cleanSpainStructuredOrder(official.sections.disposition));
  const reasons = compactSpanish(official.sections.reasons);
  const opinions = compactSpanish(official.sections.opinions);
  const antecedents = compactSpanish(official.sections.antecedents);
  const officialHashes = {
    antecedents: await spainCorrectionSha(official.sections.antecedents), order: await spainCorrectionSha(order),
    reasons: await spainCorrectionSha(reasons), opinions: await spainCorrectionSha(opinions),
  };
  if (await sha256Canonical(officialHashes) !== await sha256Canonical(source.officialSectionHashes)
    || await sha256Canonical(await spainCoverage(official.text)) !== await sha256Canonical(source.officialCoverage)) {
    throw Error("spain_priority.official_sections_changed");
  }
  if (await spainCorrectionSha(archivedBody) !== source.archivedBodyHash
    || await sha256Canonical(await spainCoverage(archivedBody)) !== await sha256Canonical(source.archivedCoverage)) {
    throw Error("spain_priority.archived_body_changed");
  }
  let archived = { order, reasons, opinions };
  if (source.archivedFormat === "html") {
    const sections = spainArchivedSections(archivedBody, true);
    archived = {
      order: compactSpanish(sections.order),
      reasons: compactSpanish(sections.reasons.replace(/^\s*Fundamentos jur[ií]dicos\s*\n/iu, "")),
      opinions: compactSpanish(sections.opinions.replace(/^\s*Votos particulares\s*\n/iu, "")),
    };
  } else if (compactSpanish(archivedBody) !== antecedents + reasons + order + opinions) {
    throw Error("spain_priority.archived_section_boundaries");
  }
  if (order !== archived.order || await sha256Canonical({
    order: await spainCorrectionSha(archived.order), reasons: await spainCorrectionSha(archived.reasons),
    opinions: await spainCorrectionSha(archived.opinions),
  }) !== await sha256Canonical(source.archivedSectionHashes)) throw Error("spain_priority.archived_sections_changed");

  for (const [part, anchors, text] of [
    ["reasons", draft.reasonAnchors, reasons],
    ["opinions", draft.opinionAnchors, opinions],
  ] as const) {
    if (Boolean(text) !== Boolean(anchors.length) || anchors.some(anchor => {
      const needle = compactSpanish(anchor).toLowerCase();
      return !needle || !text.toLowerCase().includes(needle) || !archived[part].toLowerCase().includes(needle);
    })) throw Error("spain_priority." + part + "_anchors_changed");
  }
  if (await sha256Canonical({ reasons: draft.reasonAnchors, opinions: draft.opinionAnchors }) !== source.anchorsHash) {
    throw Error("spain_priority.anchor_manifest_changed");
  }
}

export async function spainPrioritySummary(target: SpainPriorityTarget, core: Row, archived: Row) {
  const { source, draft } = target;
  const oldCore = SummarySchema.parse(spainCorrectionObject(core.summary_json));
  const oldPublic = SummarySchema.parse(spainCorrectionObject(archived.summary_json));
  if ([...oldCore.riskFlags, ...oldPublic.riskFlags].some(flag => flag !== "source_text_incomplete")) {
    throw Error("spain_priority.other_risk_flags");
  }
  const summary = SummarySchema.parse({
    ...oldCore, aiMetadata: undefined, koreanTitle: draft.koreanTitle, originalTitle: source.coreTitle,
    summary: draft.summary, riskFlags: [],
  });
  if (await sha256Canonical(summary) !== source.correctedSummaryHash || auditLegalEvidence({
    sourceKey: SPAIN_CORRECTION_SOURCE, originalTitle: source.coreTitle, cleanedText: String(core.cleaned_text),
  }, summary).status !== "pass") throw Error("spain_priority.corrected_summary_invalid");
  return summary;
}

export async function spainPriorityProof(target: SpainPriorityTarget) {
  const { source } = target;
  return {
    policy: SPAIN_PRIORITY_CORRECTION_POLICY, hj: source.hj,
    manifestHash: await sha256Canonical(source),
    previousVersionId: source.archivedVersionId, previousVersionHash: source.archivedVersionHash,
    previousSummaryHash: source.archivedSummaryHash, previousCoreSummaryHash: source.coreSummaryHash,
    previousGenerationId: source.priorGeneration?.id ?? null,
    coreBodyHash: source.coreBodyHash, archivedBodyHash: source.archivedBodyHash,
    officialBodyHash: source.officialBodyHash, officialDetailIdentity: source.officialDetailIdentity,
    officialSectionHashes: source.officialSectionHashes,
    archivedSectionHashes: source.archivedSectionHashes, archivedCoverage: source.archivedCoverage,
    officialCoverage: source.officialCoverage, anchorsHash: source.anchorsHash,
    correctedSummaryHash: source.correctedSummaryHash,
    coverageScope: "complete_hash_coverage_targeted_legal_review", humanApproval: false, legalAccuracyVerified: false,
  };
}

export async function verifySpainPriorityVersion(target: SpainPriorityTarget, version: Row, archived: Row) {
  const { source, draft } = target;
  const proof = await spainPriorityProof(target);
  const summary = SummarySchema.safeParse(spainCorrectionObject(version.summary_json));
  if (version.article_id !== source.id || version.parent_version_id !== source.archivedVersionId
    || Number(version.revision) !== source.archivedVersionRevision + 1
    || !spainPriorityMetadataMatches(version, target) || version.korean_title !== draft.koreanTitle
    || typeof version.cleaned_text !== "string" || await spainCorrectionSha(version.cleaned_text) !== source.coreBodyHash
    || !summary.success || summary.data.aiMetadata || summary.data.riskFlags.length
    || await sha256Canonical(spainCorrectionObject(version.summary_json)) !== source.correctedSummaryHash
    || await sha256Canonical(archived) !== source.archivedSnapshotHash
    || await sha256Canonical(spainCorrectionObject(version.source_metadata).spainPriorityCorrection ?? null)
      !== await sha256Canonical(proof)) return null;
  return proof;
}
