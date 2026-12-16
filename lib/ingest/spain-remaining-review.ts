import { z } from "zod";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { SummarySchema } from "@/lib/ai/schema";
import {
  APPROVAL_HASH_SCHEMA, approvalIdentity, OFFICIAL_DATE_ONLY_POLICY, REMOVAL_AUTHORITY_POLICY,
  sha256Canonical, STAGED_APPROVAL_POLICY,
} from "@/lib/cloudflare/e2e/contracts";
import type { SpainSnapshot, SpainSnapshotHashes, SpainSnapshotRow } from "@/lib/cloudflare/core-write/spain-remaining-snapshots";
import type { SpainPriorityOfficial } from "./spain-priority-correction";
import {
  cleanSpainStructuredOrder, compactSpanish, spainArchivedSections, SPAIN_CORRECTION_SOURCE,
  spainCorrectionObject as object, spainCorrectionSha as hashText, spainCoverage,
} from "./spain-published-correction";

export const SPAIN_REMAINING_POLICY = "worldcons.spain-p3-3-remaining-review.v1";
export const SPAIN_REMAINING_APPROVAL_SCHEMA = "worldcons.spain-p3-3-remaining-review-approval.v1";
export const SPAIN_REMAINING_BUNDLE_SCHEMA = "worldcons.spain-p3-3-remaining-review-bundle.v1";
export const SPAIN_REMAINING_BASE = "0cf925a";
export const SPAIN_REMAINING_COHORT_HASH = "93ff4ce2c2be0f1f6b3e75c80d3d1d868cbd1829b634166c4db6c37e77048ef4";
export const SPAIN_REMAINING_CHECKS = [
  "officialDetailIdentity", "currentSourceVerified", "authoritativeOrderVerified", "sharedSectionAnchors",
  "exactReviewedSnapshots", "summarySchema", "noRiskFlags",
] as const;
export const SPAIN_REMAINING_HJ32134 = {
  hj: 32134,
  archivedOrderHash: "0822cd3ebacb12168074259062e6d5fafa11b88dabc96c207386a30925441d99",
  officialOrderHash: "5b32220249080633899b0ab128587d24569f2ba71dc1f5590c98c0a1cb4edb1c",
  archivedBodyHash: "40de4302e54e4b96f31a72b7ed70e37b69fd9004f49c7673aadea60b7bcc992c",
  officialBodyHash: "6954c9fef35ebb3889a1f9bb17349f5ced06c56acef2287493c1b026430f87ae",
  findingHash: "18a6769f1f6dcb0b7024d226366230d0df653133558b9bc27f961e26e79ce3e9",
} as const;

const text = (max: number) => z.string().min(1).max(max).refine(s => Boolean(s.trim()));
const anchors = z.array(z.string().min(12).max(600)).max(24);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const reconciliation = z.object({
  archivedOrderHash: sha256, officialOrderHash: sha256, reason: text(1600),
}).strict();
const narrative = SummarySchema.shape.summary.extend({
  coreSummary: z.array(text(2400)).min(1).max(16),
  referencedProvisions: z.array(SummarySchema.shape.summary.shape.referencedProvisions.element.extend({
    jurisdiction: text(200), lawName: text(300), article: text(180), description: text(1200),
  }).strict()).max(60),
  background: text(8000), caseStructure: text(8000), implications: text(8000), practicalNotes: text(8000),
}).strict();
export const SpainRemainingReviewSchema = z.object({
  hj: z.number().int().positive(),
  id: z.string().uuid(),
  versionId: z.string().uuid(),
  decision: z.enum(["keep", "correct", "blocked"]),
  findings: z.array(text(1600)).min(1).max(16),
  orderKo: text(8000).optional().nullable(),
  reasonAnchors: anchors.optional().nullable(),
  opinionAnchors: anchors.optional().nullable(),
  draft: z.object({ koreanTitle: text(400), summary: narrative }).strict().optional().nullable(),
  orderReconciliation: reconciliation.optional(),
}).strict();
export type SpainRemainingReview = z.infer<typeof SpainRemainingReviewSchema>;
type Anchors = { reasonAnchors: string[]; opinionAnchors: string[]; orderReconciliation?: z.infer<typeof reconciliation> };
export type SpainRemainingDraft = NonNullable<SpainRemainingReview["draft"]> & Anchors;
type Row = SpainSnapshotRow;

const officialUrl = (hj: number) => `https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/${hj}`;
function forHj(url: unknown, hj: number) {
  if (typeof url !== "string") return false;
  const parsed = new URL(url);
  return parsed.origin === "https://hj.tribunalconstitucional.es" && !parsed.username && !parsed.password
    && new RegExp(`/resolucion/show/${hj}/?$`, "iu").test(parsed.pathname);
}
const caseIdentity = (title: unknown) => typeof title === "string"
  ? title.normalize("NFD").replace(/\p{M}/gu, "").match(/^(SENTENCIA|AUTO|DECLARACION)\s+(\d+\/\d{4})(?=\b)/iu)
  : null;

// This archived decision was cleared only for summarization. The later
// publication requires its own ledger, approval and lifecycle transition.
export function juneSummaryReview(a: Row, hj: number, versionId: string) {
  if (hj !== 32109 || a.id !== "448fa96e-7514-4684-8c15-f1f40c135797" || versionId !== "6d4b229a-5a59-5f36-a94f-36313f38d45a" ||
    a.lifecycle_review_state !== "approved_for_processing" || Number(a.lifecycle_revision) !== 4) return false;
  const m = object(a.source_metadata);
  const v = object(m.review);
  return Object.keys(v).length === 3 && v.decision === "approved_for_summary" && v.previousStatus === "cleaned" &&
    v.reviewedAt === "2026-07-15T00:40:15.395Z" && Array.isArray(m.reviewHistory) && m.reviewHistory.length === 1 &&
    JSON.stringify(m.reviewHistory[0]) === JSON.stringify(v);
}

function publishableMetadata(value: unknown, isCore: boolean, checkedSummaryReview = false) {
  const metadata = object(value);
  const collection = object(metadata.collection);
  const safety = object(metadata.collectionSafety);
  return collection.publishable === true && collection.sourceTextAvailable === true && collection.sourceUrlVerified === true
    && collection.robotsDisallowed !== true && safety.publishable !== false && safety.contenidoIrrelevanteParaInternet !== true
    && (!isCore || (safety.publishable === true && safety.contenidoIrrelevanteParaInternet === false))
    && (checkedSummaryReview || (metadata.review == null && metadata.reviewHistory == null)) && metadata.sourceTextStatus !== "not_available"
    && ![true, 1, "1"].includes(object(metadata.catalog).sourceOnly as never);
}

export async function validateSpainRemainingCore(snapshot: SpainSnapshot, id: string, hj: number, versionId: string) {
  const { a, p, v, h, h4, gh, g, pr, ev, out, catalog } = snapshot;
  const reviewed = !!a && juneSummaryReview(a, hj, versionId);
  if (!a || a.id !== id || a.source_key !== SPAIN_CORRECTION_SOURCE
    || !forHj(a.original_url, hj) || a.canonical_url !== officialUrl(hj)
    || String(object(a.source_metadata).hjId) !== String(hj) || !publishableMetadata(a.source_metadata, true, reviewed)
    || a.status !== "summarized" || a.translation_status !== "translated" || a.collection_publishable !== 1
    || a.lifecycle_collection_state !== "source_text_ready" || a.lifecycle_processing_state !== "complete"
    || (!reviewed && a.lifecycle_review_state !== "unreviewed") || a.lifecycle_attention_state !== "clear"
    || ![null, "summarized"].includes(a.review_state as never)) throw Error("spain_remaining.core_ineligible");
  if (catalog) throw Error("spain_remaining.catalog_protected");
  if (!v || v.id !== versionId || v.article_id !== id || v.source_key !== SPAIN_CORRECTION_SOURCE || v.version_role != null
    || !forHj(v.original_url, hj) || !forHj(v.canonical_url, hj) || !publishableMetadata(v.source_metadata, false)) {
    throw Error("spain_remaining.immutable_version_ineligible");
  }
  if (!p || p.article_id !== id || !p.id || p.state !== "published" || !p.published_at || p.version_id !== versionId
    || !Number.isSafeInteger(Number(p.revision)) || Number(p.revision) < 1 || Number(v.revision) < 1
    || [h, h4].some(head => !head || head.article_id !== id || head.current_version_id !== versionId
      || Number(head.current_revision) !== Number(v.revision))) throw Error("spain_remaining.publication_or_heads_mismatch");
  if (!gh && [g, pr, ev, out].every(row => row === null)) return { a, p, v, priorPolicy: null };
  const policy = g?.policy_version;
  if (!gh || !g || !pr || !ev || !out || (policy !== OFFICIAL_DATE_ONLY_POLICY && policy !== STAGED_APPROVAL_POLICY)
    || gh.article_id !== id || g.article_id !== id || gh.generation_id !== g.generation_id
    || Number(gh.generation_seq) !== Number(g.generation_seq) || g.approval_mode !== "automatic"
    || g.approval_hash_schema !== APPROVAL_HASH_SCHEMA || g.source_key !== SPAIN_CORRECTION_SOURCE
    || g.expected_version_id !== versionId || Number(g.expected_version_revision) !== Number(v.revision)
    || g.expected_publication_id !== p.id || Number(g.expected_publication_revision) !== Number(p.revision)
    || g.expected_publication_state !== "published" || pr.generation_id !== g.generation_id
    || pr.state !== "completed_verified" || !pr.verified_at || !pr.verification_evidence_ref
    || ev.article_id !== id || ev.policy_version !== policy || ev.approval_key !== g.approval_key
    || ev.approval_snapshot_hash !== g.approval_snapshot_hash || ev.source_content_hash !== g.source_content_hash
    || ev.evidence_ref !== g.approval_evidence_ref || ev.source_artifact_ref !== g.source_evidence_ref
    || ev.pipeline_run_id !== g.pipeline_run_id || ev.discovery_candidate_id !== g.discovery_candidate_id
    || out.article_id !== id || out.generation_id !== g.generation_id || out.policy_version !== policy
    || out.expected_version_id !== versionId || Number(out.expected_version_revision) !== Number(v.revision)
    || out.expected_publication_id !== p.id || Number(out.expected_publication_revision) !== Number(p.revision)
    || out.expected_publication_state !== "published" || out.projection_input_hash !== g.projection_input_hash
    || Number(out.generation_seq) !== Number(g.generation_seq) || out.operation !== "project"
    || out.payload_evidence_ref !== ev.evidence_ref || out.status !== "verified" || out.evidence_ref !== pr.verification_evidence_ref) {
    throw Error("spain_remaining.prior_generation_ineligible");
  }
  const identity = await approvalIdentity(id, v, policy);
  if (identity.approvalKey !== ev.approval_key || identity.approvalSnapshotHash !== ev.approval_snapshot_hash
    || identity.sourceContentHash !== ev.source_content_hash) throw Error("spain_remaining.prior_approval_mismatch");
  return { a, p, v, priorPolicy: policy };
}

export function validateSpainRemainingAlias(snapshot: SpainSnapshot, id: string, hj: number) {
  const { a, p, v, h, h4, gh, g, pr, ev, out, catalog } = snapshot;
  if (!a || a.id !== id || a.source_key !== SPAIN_CORRECTION_SOURCE || catalog
    || ![a.original_url, a.canonical_url].some(url => forHj(url, hj))) throw Error("spain_remaining.alias_identity");
  if (hj === 32109 && (id !== "1d16aaba-01d8-4be9-a6d1-638a1b974d49" ||
    a.original_url !== officialUrl(hj) + "?ACTION=disposiciones-citadas" || a.canonical_url !== a.original_url ||
    a.collection_publishable !== 0 || a.status !== "failed_summary" || a.review_state !== "needs_triage"))
    throw Error("spain_remaining.alias_not_private");
  if (hj === 32086 || hj === 32109) {
    if ([p, v, h, h4, gh, g, pr, ev, out].some(Boolean)) throw Error("spain_remaining.alias_unpublished_state");
    return;
  }
  if (!p || !v || !h || !h4 || !gh || !g || !pr || !ev || !out || p.article_id !== id
    || p.state !== "withdrawn" || v.id !== p.version_id || v.article_id !== id || v.original_published_at !== null
    || h.article_id !== id || h4.article_id !== id || h.current_version_id !== v.id || h4.current_version_id !== v.id
    || gh.article_id !== id || gh.generation_id !== g.generation_id || g.article_id !== id
    || g.expected_version_id !== v.id || g.expected_publication_id !== p.id || g.expected_publication_state !== "withdrawn"
    || g.policy_version !== REMOVAL_AUTHORITY_POLICY || pr.generation_id !== g.generation_id || pr.state !== "blocked"
    || ev.approval_key !== g.approval_key || out.generation_id !== g.generation_id
    || out.operation !== "remove" || out.status !== "verified") throw Error("spain_remaining.alias_withdrawn_state");
}

export function spainRemainingOldSummaries(article: Row, archive: Row) {
  const parse = (row: Row, label: string) => {
    const result = SummarySchema.safeParse(object(row.summary_json));
    if (!result.success) throw Error(`spain_remaining.${label}_summary_schema:${result.error.issues.map(issue => issue.path.join(".")).join(",")}`);
    if (result.data.riskFlags.some(flag => flag !== "source_text_incomplete")) throw Error(`spain_remaining.${label}_risk_hold`);
    return result.data;
  };
  return { core: parse(article, "core"), archived: parse(archive, "archived") };
}

type SourceIdentity = {
  url: string;
  coreOriginalUrl: string;
  coreTitle: string;
  archivedTitle: string;
  date: string;
  caseNumber: string;
  storedEcli: string | null;
  storedEcliBasis: "missing" | "matches-detail" | "legacy-derived-auto";
  coreMetadataHash: string;
  officialTitle: string;
  officialDetailIdentity: NonNullable<SpainPriorityOfficial["detailIdentity"]>;
};

async function sourceIdentity(hj: number, article: Row, archive: Row, official: SpainPriorityOfficial): Promise<SourceIdentity> {
  const { candidate, detailIdentity } = official;
  const metadata = object(article.source_metadata);
  const archivedMetadata = object(archive.source_metadata);
  const officialCase = caseIdentity(candidate.title);
  const caseNumber = officialCase?.[2];
  const date = candidate.publishedAt;
  const [number, year] = caseNumber?.split("/") ?? [];
  const derivedAuto = metadata.ecliDerived === true && metadata.resolutionType === "AUTO"
    && officialCase?.[1].toUpperCase() === "AUTO" && metadata.ecli === `ECLI:ES:TC:${year}:${number}`
    && detailIdentity?.ecli === `${metadata.ecli}A`;
  if (official.explicitlyRestricted !== false) throw Error("spain_remaining.official_identity_mismatch:restricted");
  if (official.hjId !== String(hj) || candidate.url !== officialUrl(hj) || String(candidate.metadata.hjId) !== String(hj)) {
    throw Error("spain_remaining.official_identity_mismatch:hj_or_url");
  }
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/u.test(date) || !detailIdentity
    || detailIdentity.decisionDate !== date.slice(0, 10) || article.original_published_at !== date || archive.original_published_at !== date) {
    throw Error("spain_remaining.official_identity_mismatch:decision_date_or_detail");
  }
  if (!caseNumber || [candidate.metadata, metadata, archivedMetadata].some(row => row.caseNumber !== caseNumber)
    || [article.original_title, archive.original_title, detailIdentity.heading].some(value => {
      const id = caseIdentity(value);
      return id?.[1].toUpperCase() !== officialCase?.[1].toUpperCase() || id?.[2] !== caseNumber;
    })) throw Error("spain_remaining.official_identity_mismatch:case_heading_or_number");
  if (!/^ECLI:ES:TC:\d{4}:[0-9A-Z]+$/u.test(detailIdentity.ecli)
    || (metadata.ecli != null && metadata.ecli !== detailIdentity.ecli && !derivedAuto)
    || (archivedMetadata.ecli != null && archivedMetadata.ecli !== detailIdentity.ecli)) {
    throw Error("spain_remaining.official_identity_mismatch:ecli");
  }
  return {
    url: candidate.url, coreOriginalUrl: String(article.original_url),
    coreTitle: String(article.original_title), archivedTitle: String(archive.original_title),
    date, caseNumber, storedEcli: metadata.ecli == null ? null : String(metadata.ecli),
    storedEcliBasis: metadata.ecli == null ? "missing" : derivedAuto ? "legacy-derived-auto" : "matches-detail",
    coreMetadataHash: await sha256Canonical(metadata), officialTitle: candidate.title, officialDetailIdentity: detailIdentity,
  };
}

function archivedSections(body: string, official: SpainPriorityOfficial) {
  const { antecedents, reasons, disposition, opinions } = official.sections;
  const common = { reasons, order: cleanSpainStructuredOrder(disposition), opinions };
  if (body === official.text) return { format: "api" as const, antecedents, ...common };
  // Some older API captures differ only before the exactly delimited shared
  // reasons/order/opinions suffix. Prove that suffix in both API representations.
  const tail = [reasons, disposition, opinions].filter(Boolean).join("\n\n");
  if (official.text === [antecedents, tail].filter(Boolean).join("\n\n") && body.endsWith("\n\n" + tail)) {
    return { format: "api-shared-tail" as const, antecedents: body.slice(0, -tail.length - 2), ...common };
  }
  const head = [antecedents, reasons, disposition].filter(Boolean).join("\n\n") + "\n\n";
  if (opinions && official.text === head + opinions && body.startsWith(head)) {
    return { format: "api-shared-head" as const, antecedents, ...common, opinions: body.slice(head.length) };
  }
  const parsed = spainArchivedSections(body, true);
  const blocks = body.split("\n---\n");
  const introductions = blocks.filter(block => /^\s*Antecedentes\s*\n/iu.test(block));
  if (introductions.length !== 1) throw Error("spain_remaining.archived_antecedents_boundary");
  return {
    format: "html" as const, order: parsed.order,
    antecedents: introductions[0].replace(/^\s*Antecedentes\s*\n/iu, ""),
    reasons: parsed.reasons.replace(/^\s*Fundamentos jur[ií]dicos\s*\n/iu, ""),
    opinions: parsed.opinions.replace(/^\s*Votos particulares\s*\n/iu, ""),
  };
}

export async function inspectSpainRemainingSource(
  hj: number, article: Row, archive: Row, official: SpainPriorityOfficial, anchors: Anchors,
) {
  const identity = await sourceIdentity(hj, article, archive, official);
  const coreBody = article.cleaned_text;
  const archivedBody = archive.cleaned_text;
  if (typeof coreBody !== "string" || typeof archivedBody !== "string") throw Error("spain_remaining.body_missing");
  const { antecedents, disposition, reasons, opinions } = official.sections;
  const order = cleanSpainStructuredOrder(disposition);
  if (!order || !reasons || compactSpanish(official.text)
    !== compactSpanish([antecedents, reasons, disposition, opinions].filter(Boolean).join("\n\n"))
    || official.contentHash !== await hashText(official.text.replace(/\s+/gu, " ").trim())) {
    throw Error("spain_remaining.official_section_integrity");
  }
  let sections;
  try { sections = archivedSections(archivedBody, official); }
  catch (error) { throw Error("spain_remaining.archived_section_integrity:" + (error as Error).message); }
  const mode = coreBody === official.text ? "exact-api" : coreBody === archivedBody && sections.format === "html" ? "immutable-html" : null;
  if (!mode) throw Error("spain_remaining.core_body_unverified");
  const [archivedOrderHash, officialOrderHash, coreBodyHash, archivedBodyHash, officialBodyHash] = await Promise.all([
    hashText(compactSpanish(sections.order)), hashText(compactSpanish(order)),
    hashText(coreBody), hashText(archivedBody), hashText(official.text),
  ]);
  const orderReview = anchors.orderReconciliation;
  if (archivedOrderHash !== officialOrderHash) {
    // The captured 32134 HTML and live API differ in the placement of a
    // quotation in the operative order. Never normalize it out or infer assent.
    const observed = SPAIN_REMAINING_HJ32134;
    if (hj !== observed.hj || mode !== "exact-api" || !orderReview || orderReview.archivedOrderHash !== archivedOrderHash
      || orderReview.officialOrderHash !== officialOrderHash || archivedBodyHash !== observed.archivedBodyHash
      || officialBodyHash !== observed.officialBodyHash || archivedOrderHash !== observed.archivedOrderHash
      || officialOrderHash !== observed.officialOrderHash) {
      throw Error(`spain_remaining.archived_order_mismatch:archive=${archivedOrderHash}:official=${officialOrderHash}`);
    }
  } else if (orderReview) {
    throw Error("spain_remaining.unexpected_order_reconciliation");
  }
  // Ignore layout spacing and typographic punctuation, preserving case and
  // requiring literal contiguous text inside the same two delimited sections.
  for (const [kind, officialText, archivedText, values] of [
    ["reasons", reasons, sections.reasons, anchors.reasonAnchors],
    ["opinions", opinions, sections.opinions, anchors.opinionAnchors],
  ] as const) {
    const supplied = new Set<string>();
    if (Boolean(officialText.trim()) !== Boolean(archivedText.trim())
      || Boolean(officialText.trim()) !== Boolean(values.length)) throw Error(`spain_remaining.${kind}_coverage`);
    for (const [index, anchor] of values.entries()) {
      const match = compactSpanish(anchor);
      if (match.length < 12 || supplied.has(match) || !compactSpanish(officialText).includes(match)
        || !compactSpanish(archivedText).includes(match)) throw Error(`spain_remaining.${kind}_anchor_mismatch:${index + 1}`);
      supplied.add(match);
    }
  }
  return {
    identity, mode, archivedFormat: sections.format, coreBodyHash, archivedBodyHash, officialBodyHash,
    officialContentHash: official.contentHash, officialOrderHash, archivedOrderHash,
    officialSectionsHash: await sha256Canonical(official.sections), archivedSectionsHash: await sha256Canonical(sections),
    anchorsHash: await sha256Canonical({ reasonAnchors: anchors.reasonAnchors, opinionAnchors: anchors.opinionAnchors }),
    orderReconciliationHash: orderReview ? await sha256Canonical(orderReview) : null,
    archivedCoverage: await spainCoverage(archivedBody),
    officialCoverage: await spainCoverage(official.text),
  };
}

export async function buildSpainRemainingSummary(article: Row, archive: Row, draft: SpainRemainingDraft) {
  const old = spainRemainingOldSummaries(article, archive);
  const revised = SummarySchema.parse({
    ...old.core,
    ...(article.id === "23db1158-ec4f-4499-8000-cf4288f0a723" ?
      { tags: ["스페인 헌법재판소", "헌법소원", "재판관 회피", "기피 신청", "심리 전 각하"] } : {}),
    aiMetadata: undefined, originalTitle: article.original_title, koreanTitle: draft.koreanTitle,
    summary: draft.summary, riskFlags: [],
  });
  const editorialContent = ({ koreanTitle, summary }: typeof revised) => ({ koreanTitle, summary });
  if (await sha256Canonical(editorialContent(old.archived)) === await sha256Canonical(editorialContent(revised))) {
    throw Error("spain_remaining.no_editorial_change");
  }
  const audit = auditLegalEvidence({
    sourceKey: SPAIN_CORRECTION_SOURCE, originalTitle: String(article.original_title), cleanedText: String(article.cleaned_text),
  }, revised);
  if (audit.status !== "pass") throw Error("spain_remaining.legal_audit_" + audit.status + ":" + audit.findings.map(f => f.code).join(","));
  return revised;
}

export type SpainRemainingSource = Awaited<ReturnType<typeof inspectSpainRemainingSource>>;
export type SpainRemainingEvidence = {
  id: string; hj: number; versionId: string; versionRevision: number; publicationId: string; publicationRevision: number;
  reviewHash: string; priorPolicy: string | null; priorGenerationId: string | null;
  snapshots: SpainSnapshotHashes;
  alias: { id: string; snapshots: SpainSnapshotHashes; search: { docs: 0; fts: 0 } } | null;
  source: SpainRemainingSource;
  correctedSummaryHash: string;
};
export type SpainRemainingEntry = { evidence: SpainRemainingEvidence; draft: SpainRemainingDraft };
export type SpainRemainingLedgerRow = {
  id: string; hj: number; versionId: string; decision: SpainRemainingReview["decision"]; shard: number;
  reviewHash: string; coreHash: string; officialHash: string; sourceIndexHash: string;
  sourceProofHash: string | null; correctionHash: string | null;
  findings: string[]; orderKo: string | null; sourceException: string | null;
};
export type SpainRemainingBundle = {
  schema: string; base: string;
  ledgerHash: string | null;
  ledger: { cohortHash: string; sourceIndexHash: string; shardHashes: string[]; rows: SpainRemainingLedgerRow[] } | null;
  corrections: SpainRemainingEntry[];
};
