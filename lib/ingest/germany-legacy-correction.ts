import { SummarySchema, type SummarySchemaOutput } from "@/lib/ai/schema";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { caseNumberKey } from "@/lib/search/case-number";
import { bverfgDecisionIdentity, isOfficialHost } from "./official-source-verify";
import { adoptionDissent, peppSummary } from "./germany-legacy-correction-drafts";
import manifest from "./germany-legacy-correction-targets.json";
import {
  GERMANY_COMPLETE_SOURCE_APPROVAL, GERMANY_COMPLETE_SOURCE_POLICY, germanCompleteManifest, germanRubrumManifest,
  germanCompleteRaw, germanCompleteSummary, type GermanCompleteSource,
} from "./germany-complete-source";
import { germanOfficialRubrum } from "./germany-rubrum-recovery";
import {
  GERMANY_ECLI_APPROVAL, GERMANY_ECLI_POLICY, germanEcliManifest, germanEcliSummary,
  type GermanEcliEvidence, type GermanEcliTagCorrection,
} from "./germany-ecli-correction";
import { GERMANY_JOINED_APPROVAL, GERMANY_JOINED_POLICY, germanJoinedAnchors } from "./germany-joined-dockets";
import joinedManifest from "./germany-joined-docket-targets.json";
import { GERMANY_DISSENT_SUMMARY_POLICY, GERMANY_DISSENT_SUMMARY_APPROVAL,
  germanDissentSummaryManifest, germanDissentSummary, germanDissentSection } from "./germany-dissent-summary";
import { GERMANY_SOURCE_FLAG_SUMMARY_POLICY, GERMANY_SOURCE_FLAG_SUMMARY_APPROVAL,
  germanSourceFlagSummaryManifest, germanSourceFlagSummary } from "./germany-source-flag-summary";

export const GERMANY_LEGACY_SOURCE = "de-bverfg";
export const GERMANY_LEGACY_POLICY = "worldcons.bverfg-legacy-source-correction.v1";
export const GERMANY_LEGACY_APPROVAL = "worldcons.bverfg-legacy-source-correction-approval.v1";
export type GermanRow = Record<string, unknown>;
export type GermanSnapshot = Record<string, GermanRow[]>;
export const germanSnapshotTables = {
  article: ["articles", "id"],
  publication: ["article_publications_p3", "article_id"],
  version: ["article_content_versions_p3", "article_id"],
  p3: ["article_version_heads_p3", "article_id"],
  v4: ["article_revision_heads_v4", "article_id"],
  catalog: ["case_catalog_publications_v1", "article_id"],
  generation: ["e2e_generations_v1", "article_id"],
  generationHead: ["e2e_generation_heads_v1", "article_id"],
  neuris: ["bverfg_neuris_promotions_v1", "article_id"],
  release: ["bverfg_neuris_releases_v1", "article_id"],
  identifiers: ["case_identifiers_v1", "article_id"],
  caseMetadata: ["case_metadata_v1", "article_id"],
  tags: ["article_tags", "article_id"],
  sourcePolicy: ["e2e_source_policies_v1", "source_key"],
} as const;

export interface GermanArchive {
  ref: string;
  sha256: string;
  size: number;
  textSha256: string;
  role: "public" | "core" | "staged";
}

interface GermanTargetSnapshot {
  id: string;
  versionId: string;
  publicationId: string;
  versionRevision: number;
  publicationRevision: number;
  previousDate: string;
  date: string;
  url: string;
  title: string;
  dockets: string[];
  slug: string;
  coreHash: string | null;
  coreRawHash: string;
  coreBodyHash: string;
  previousBodyHash: string;
  previousSummaryHash: string;
  revisedSummaryHash: string;
  history: Record<string, string>;
  snapshots: Record<string, string>;
  archives: GermanArchive[];
  stage?: { id: string; rowHash: string; canonicalHash: string };
  evidence: GermanRow;
}

type GermanLegacyTarget = GermanTargetSnapshot & {
  kind: "date" | "pepp" | "docket" | "dissent";
  ecli: string;
  replacement?: never;
};
export type GermanCompleteTarget = GermanTargetSnapshot & { kind: "complete"; ecli: string; replacement: GermanCompleteSource };
export type GermanEditorialTarget = GermanCompleteTarget & {
  replacement: GermanCompleteSource & { editorial: NonNullable<GermanCompleteSource["editorial"]> };
};
export function isGermanEditorial(target: GermanTarget): target is GermanEditorialTarget {
  return target.kind === "complete" && Boolean(target.replacement.editorial);
}
export type GermanEcliTarget = GermanTargetSnapshot & {
  kind: "ecli";
  urlCandidateEcli: string;
  verifiedEcli: string | null;
  summary: SummarySchemaOutput | null;
  tagCorrection?: GermanEcliTagCorrection;
  evidence: GermanEcliEvidence;
  replacement?: never;
};
export type GermanJoinedTarget = GermanTargetSnapshot & {
  kind: "joined";
  replacement?: never;
  urlCandidateEcli: string;
  predecessorRole: null | "enrichment_full";
  priorGenerationId: string | null;
  newIdentifiers: string[];
  retainedIdentifierIds: string[];
  identifierSnapshot: GermanRow[];
  revisedCoreMetadataHash: string;
  evidence: {
    scope: "archived_immutable_body" | "archived_header_official_order";
    headerSha256: string;
    orderSha256: string;
    citationDockets: string[];
    printedEcli: string | null;
    officialOrder?: { sha256: string; htmlSha256: string; robotsSha256: string; fetchedAt: string };
  };
};
export type GermanDissentSummaryTarget = GermanTargetSnapshot & {
  kind: "dissent-summary";
  ecli: string;
  replacement?: never;
  priorGenerationId: string | null;
  summary: SummarySchemaOutput;
  coreMetadataHash: string;
  evidence: {
    scope: "immutable_signed_opinion_official_excerpt_review";
    officialUrl: string;
    officialReviewDate: string;
    directDownloadError: string;
    officialAnchors: string[];
    offset: number; end: number;
    opinionSha256: string;
    paragraphs: number;
    heading: string;
    signatures: string[];
  };
};
export type GermanSourceFlagSummaryTarget = GermanTargetSnapshot & {
  kind: "source-flag-summary";
  ecli: string;
  replacement?: never;
  priorGenerationId: string | null;
  summary: SummarySchemaOutput;
  coreMetadataHash: string;
  evidence: {
    scope: "official_neuris_exact_order_reasons_headnotes" | "official_neuris_reviewed_text_variant";
    apiUrl: string; documentNumber: string; fetchedAt: string;
    api: { ref: string; sha256: string; size: number };
    normalizedOrderSha256: string; normalizedReasonsSha256: string;
    paragraphs: number; orderMethod: string;
    headnoteMethod: "not_present" | "exact_with_api_pinpoints" | "reviewed_label_variants";
    variant?: {
      disposition: "minor_text_variant" | "material_difference_warning";
      storedReasonsSha256: string;
      reasonsAt: number; footerAt: number; signatures: string[];
      edits: {offset: number; official: string; stored: string}[];
      courtUrl: string; reviewedAt: string;
      note: string;
    };
  };
};
export type GermanTarget = GermanLegacyTarget | GermanCompleteTarget | GermanEcliTarget | GermanJoinedTarget | GermanDissentSummaryTarget | GermanSourceFlagSummaryTarget;
export function isGermanSummaryOnly(target: GermanTarget): target is GermanDissentSummaryTarget | GermanSourceFlagSummaryTarget {
  return target.kind === "dissent-summary" || target.kind === "source-flag-summary";
}

export const germanJoinedManifest = joinedManifest as unknown as {
  auditSha256: string; auditHead: string; targets: GermanJoinedTarget[];
};

export function germanJoinedTarget(id: unknown) {
  return germanJoinedManifest.targets.find(target => target.id === id);
}

export const germanManifest = manifest as unknown as {
  auditSha256: string; auditHead: string; targets: GermanLegacyTarget[];
};

export function germanLegacyTarget(id: unknown) {
  return germanManifest.targets.find(target => target.id === id);
}

export function germanCorrectionPolicy(target: GermanTarget) {
  if (target.kind === "source-flag-summary") return GERMANY_SOURCE_FLAG_SUMMARY_POLICY;
  if (target.kind === "dissent-summary") return GERMANY_DISSENT_SUMMARY_POLICY;
  if (target.kind === "joined") return GERMANY_JOINED_POLICY;
  if (target.kind === "ecli") return GERMANY_ECLI_POLICY;
  return target.replacement ? GERMANY_COMPLETE_SOURCE_POLICY : GERMANY_LEGACY_POLICY;
}

export function germanCorrectionApproval(target: GermanTarget) {
  if (target.kind === "source-flag-summary") return GERMANY_SOURCE_FLAG_SUMMARY_APPROVAL;
  if (target.kind === "dissent-summary") return GERMANY_DISSENT_SUMMARY_APPROVAL;
  if (target.kind === "joined") return GERMANY_JOINED_APPROVAL;
  if (target.kind === "ecli") return GERMANY_ECLI_APPROVAL;
  return target.replacement ? GERMANY_COMPLETE_SOURCE_APPROVAL : GERMANY_LEGACY_APPROVAL;
}

export function germanObject(value: unknown): GermanRow {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error("german_legacy.invalid_object");
  return parsed as GermanRow;
}

export async function germanSha(value: string | ArrayBuffer) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(n => n.toString(16).padStart(2, "0")).join("");
}

export async function germanRowsHash(rows: GermanRow[]) {
  return sha256Canonical((await Promise.all(rows.map(row => sha256Canonical(row)))).sort());
}

export function germanRequestKey(target: GermanTarget) {
  return `${germanCorrectionPolicy(target)}:${target.id}:${target.versionId}`;
}

export function germanSummary(kind: GermanTarget["kind"], previous: string) {
  if (kind === "joined") return previous;
  const original = SummarySchema.parse(JSON.parse(previous));
  if (kind === "pepp") return JSON.stringify(SummarySchema.parse(peppSummary));
  if (kind === "dissent") {
    delete original.aiMetadata;
    original.summary.coreSummary.push(adoptionDissent);
    original.riskFlags = original.riskFlags.filter(flag => flag !== "source_text_incomplete");
    return JSON.stringify(original);
  }
  return previous;
}

export function germanCaseMetadata(target: GermanTarget, metadata: unknown) {
  const revised = germanObject(metadata);
  if (target.kind === "joined") return {
    ...revised, caseNumber: target.dockets[0],
    bverfgJoinedDockets: { policy: GERMANY_JOINED_POLICY, dockets: target.dockets },
  };
  if (target.kind === "ecli") {
    const { archivedPrintedEcli, officialHtmlPrintedEcli, html, pdf } = target.evidence;
    delete revised.ecli;
    return {
      ...revised, caseNumber: target.dockets[0],
      ...(target.dockets[1] ? { docketNumber: target.dockets[1] } : {}),
      ...(target.verifiedEcli ? { ecli: target.verifiedEcli } : {}),
      bverfgEcliProvenance: {
        status: target.verifiedEcli ? "official_ecli_confirmed" : "official_footer_conflict",
        archivedPrintedEcli, officialHtmlPrintedEcli, officialHtmlUrl: html.url,
        urlDerivedCandidateEcli: target.urlCandidateEcli,
        verifiedOfficialEcli: target.verifiedEcli,
        ...(pdf ? { officialPdfPrintedEcli: pdf.printedEcli, officialPdfUrl: pdf.url } : {}),
      },
    };
  }
  if (target.replacement) {
    const { textPrefixHash, titleDateHash } = target.replacement;
    return { ...revised, ecli: target.ecli,
      ...(target.replacement.editorial ? { bverfgEditorialTranscription: {
        schema: target.replacement.editorial.schema, omittedRubrum: target.replacement.editorial.omittedRubrum,
        previousVersionId: target.versionId, source: target.replacement.editorial.supportingSource.url,
        reviewNote: target.replacement.editorial.reviewNote, officialPdfVerified: false,
        ...(target.replacement.editorial.rubrumRecovery ? { officialHtmlVerified: true, partyCount: 67 } : {}),
      } } : {}),
      ...(target.dockets.length > 1 ? { caseNumber: target.dockets[0], docketNumber: target.dockets[1],
        bverfgJoinedDockets: { policy: GERMANY_JOINED_POLICY, dockets: target.dockets } } : {}),
      ...(revised.dedupKeys ? { dedupKeys: { ...germanObject(revised.dedupKeys), textPrefixHash, titleDateHash } } : {}) };
  }
  if (target.kind === "docket") return { ...revised, caseNumber: target.dockets[0], ecli: target.ecli };
  if (target.kind === "pepp") return { ...revised, caseNumber: target.dockets[0], docketNumber: target.dockets[1], ecli: target.ecli };
  return revised;
}

export const germanCaseKey = (target: GermanTarget, previous: unknown) =>
  target.kind === "docket" || target.kind === "ecli" || target.kind === "joined" ||
    (target.kind === "complete" && target.dockets.length > 1)
    ? caseNumberKey(GERMANY_LEGACY_SOURCE, target.dockets[0]) : previous;

export function germanJoinedIdentifier(target: Pick<GermanTarget, "dockets" | "url">, docket: string) {
  return {
    identifier_type: "docket", identifier_scope: "decision", raw_value: docket,
    normalized_value: caseNumberKey(GERMANY_LEGACY_SOURCE, docket), is_primary: docket === target.dockets[0],
    provenance_url: target.url,
  };
}

export const germanProofField = (target: GermanTarget) => isGermanEditorial(target)&&target.replacement.editorial.rubrumRecovery ? "germanRubrumRecovery" :
  target.kind === "source-flag-summary" ? "germanSourceFlagSummaryCorrection" :
  target.kind === "dissent-summary" ? "germanDissentSummaryCorrection" :
  target.kind === "joined" ? "germanJoinedDocketCorrection" : "germanLegacyCorrection";

export function germanEcliIdentifiers(target: GermanEcliTarget) {
  return [
    ...target.dockets.map((raw_value, index) => ({
      identifier_type: "docket", identifier_scope: "decision", raw_value,
      normalized_value: caseNumberKey(GERMANY_LEGACY_SOURCE, raw_value), is_primary: index === 0,
      provenance_url: target.url,
    })),
    ...(target.verifiedEcli ? [{ identifier_type: "ecli", identifier_scope: "decision",
      raw_value: target.verifiedEcli, normalized_value: target.verifiedEcli.toLowerCase().replace(/[^a-z0-9]/gu, ""), is_primary: false,
      provenance_url: target.evidence.officialHtmlPrintedEcli === target.verifiedEcli ? target.url : target.evidence.pdf!.url,
    }] : []),
  ];
}

export const germanRawFields = [
  "raw_text", "raw_text_storage_ref", "raw_text_blob_hash", "raw_text_blob_size",
  "raw_text_externalized_at", "raw_text_blob_contract_version",
] as const;

export function germanRawSnapshot(row: GermanRow) {
  return Object.fromEntries(germanRawFields.map(key => [key, row[key]]));
}

export async function germanProof(target: GermanTarget) {
  const audit = isGermanEditorial(target)&&target.replacement.editorial.rubrumRecovery ? germanRubrumManifest :
    target.kind === "source-flag-summary" ? germanSourceFlagSummaryManifest :
    target.kind === "dissent-summary" ? germanDissentSummaryManifest : target.kind === "joined" ? germanJoinedManifest :
    target.kind === "ecli" ? germanEcliManifest : target.replacement ? germanCompleteManifest : germanManifest;
  return {
    policy: germanCorrectionPolicy(target),
    auditHead: audit.auditHead,
    auditSha256: audit.auditSha256,
    articleId: target.id,
    previousVersionId: target.versionId,
    targetHash: await sha256Canonical(target),
    evidence: target.evidence,
    archives: target.archives,
    ...(target.kind === "ecli" && target.tagCorrection ? { tagCorrection: target.tagCorrection } : {}),
    ...(target.replacement ? { completeRaw: target.replacement.raw,
      ...(target.replacement.editorial ? { editorialTranscription: target.replacement.editorial } : { officialHtml: target.replacement.html }),
      replacementContentHash: target.replacement.contentHash } : {}),
    humanApproval: false,
    legalAccuracyVerified: false,
  };
}

export async function germanVersionFields(target: GermanTarget, previous: GermanRow, coreRaw: GermanRow, completeBody?: string): Promise<GermanRow> {
  const replacement = target.replacement;
  const summary = target.kind === "source-flag-summary" ? germanSourceFlagSummary(target) :
    target.kind === "dissent-summary" ? germanDissentSummary(target) : target.kind === "ecli" && target.summary ? germanEcliSummary(target.summary) :
    replacement ? germanCompleteSummary(replacement) : germanSummary(target.kind, String(previous.summary_json));
  const changedSummary = summary !== previous.summary_json;
  const body = replacement ? completeBody : target.kind === "pepp" ? coreRaw.cleaned_text : previous.cleaned_text;
  const raw = replacement ? germanCompleteRaw(replacement) : target.kind === "pepp" ? germanRawSnapshot(coreRaw) : {};
  return {
    ...previous, ...raw,
    original_published_at: target.date + "T00:00:00.000Z",
    case_key: germanCaseKey(target, previous.case_key),
    ...(target.kind === "ecli" ? { case_identifiers_snapshot: JSON.stringify(germanEcliIdentifiers(target)) } : {}),
    ...(target.kind === "joined" ? { case_identifiers_snapshot: JSON.stringify(target.identifierSnapshot) } : {}),
    ...(target.kind === "complete" && target.dockets.length > 1
      ? { case_identifiers_snapshot: JSON.stringify(target.dockets.map(docket => germanJoinedIdentifier(target, docket))) } : {}),
    ...(target.kind === "docket" ? { case_identifiers_snapshot: JSON.stringify([
      { identifier_type: "docket", identifier_scope: "decision", raw_value: target.dockets[0],
        normalized_value: caseNumberKey(GERMANY_LEGACY_SOURCE, target.dockets[0]), is_primary: true },
    ]) } : {}),
    cleaned_text: body,
    summary_json: summary,
    korean_title: isGermanSummaryOnly(target) ? previous.korean_title :
      changedSummary ? SummarySchema.parse(JSON.parse(summary)).koreanTitle : previous.korean_title,
    source_metadata: JSON.stringify({
      ...germanCaseMetadata(target, previous.source_metadata), [germanProofField(target)]: await germanProof(target),
    }),
  };
}

const editionFields = ["id", "parent_version_id", "revision", "content_hash", "provenance_actor_type", "provenance_actor_id",
  "model_ref", "prompt_ref", "created_at"];

export async function germanEditionHash(version: GermanRow, parentId: string, revision: number, policy = GERMANY_LEGACY_POLICY) {
  return sha256Canonical({ policy, parentId, revision,
    content: Object.fromEntries(Object.entries(version).filter(([key]) => !editionFields.includes(key))) });
}

export async function verifyGermanVersion(target: GermanTarget, version: GermanRow, previous: GermanRow) {
  const policy = germanCorrectionPolicy(target);
  const replacement = target.replacement;
  if (await sha256Canonical(previous) !== target.history[target.versionId] ||
      version.parent_version_id !== target.versionId || version.revision !== String(target.versionRevision + 1) ||
      version.provenance_actor_type !== "import" || version.provenance_actor_id !== policy ||
      version.prompt_ref !== policy || version.model_ref !== null ||
      version.content_hash !== await germanEditionHash(version, target.versionId, target.versionRevision + 1, policy) ||
      await germanSha(String(version.cleaned_text)) !== (replacement?.raw.textSha256 ?? target.coreBodyHash) ||
      await germanSha(String(version.summary_json)) !== target.revisedSummaryHash) return false;
  const raw = replacement?.raw ?? target.archives.find(artifact => artifact.role === (target.kind === "pepp" ? "core" : "public"));
  if (raw && (version.raw_text_storage_ref !== raw.ref || version.raw_text_blob_hash !== raw.sha256 ||
      Number(version.raw_text_blob_size) !== raw.size)) return false;
  if (target.kind === "pepp" && await sha256Canonical(germanRawSnapshot(version)) !== target.coreRawHash) return false;
  if (target.kind === "ecli" && await sha256Canonical(germanRawSnapshot(version)) !==
      await sha256Canonical(germanRawSnapshot(previous))) return false;
  const expected = await germanVersionFields(target, previous, version, String(version.cleaned_text));
  for (const key of editionFields) delete expected[key];
  return Object.entries(expected).every(([key, value]) => version[key] === value);
}

export async function verifyGermanArchives(
  target: GermanTarget, read: (ref: string) => Promise<ArrayBuffer | null>, article: GermanRow, previous: GermanRow,
) {
  const identity = bverfgDecisionIdentity(target.url);
  if (!identity || !isOfficialHost(GERMANY_LEGACY_SOURCE, target.url) ||
      identity.ecli.toLowerCase() !== (target.kind === "ecli" || target.kind === "joined" ? target.urlCandidateEcli : target.ecli).toLowerCase() ||
      identity.publishedAt.slice(0, 10) !== target.date) {
    throw Error("german_legacy.url_identity");
  }
  if (target.kind === "joined") {
    const body = String(previous.cleaned_text);
    const anchors = germanJoinedAnchors(body);
    if (!anchors || anchors.date !== target.date ||
        await sha256Canonical(anchors.dockets) !== await sha256Canonical(target.dockets) ||
        await germanSha(anchors.header) !== target.evidence.headerSha256 ||
        await germanSha(anchors.order) !== target.evidence.orderSha256 ||
        await germanSha(body) !== target.previousBodyHash || article.cleaned_text !== body ||
        (anchors.order ? target.evidence.scope !== "archived_immutable_body" :
          target.evidence.scope !== "archived_header_official_order" || !target.evidence.officialOrder)) {
      throw Error("german_joined.source_anchors");
    }
  }
  if (target.kind === "dissent-summary") {
    const body = String(previous.cleaned_text);
    const p = target.evidence;
    const section = germanDissentSection(body,p.offset,p.end);
    if (!section || p.scope !== "immutable_signed_opinion_official_excerpt_review" ||
        bverfgDecisionIdentity(p.officialUrl)?.ecli.toLowerCase() !== identity.ecli.toLowerCase() ||
        await germanSha(body) !== target.previousBodyHash || article.cleaned_text !== body ||
        section.heading !== p.heading || section.paragraphs !== p.paragraphs ||
        await germanSha(section.text) !== p.opinionSha256 ||
        !p.signatures.length || section.lines.slice(-p.signatures.length).join("|") !== p.signatures.join("|"))
      throw Error("german_dissent_summary.source_anchors");
  }
  if (target.kind === "source-flag-summary") {
    const p=target.evidence, body=String(previous.cleaned_text);
    const apiRef="stages/private-neuris/bverfg-source-flag-audit-v1/"+p.api.sha256+".json";
    const variant=p.scope==="official_neuris_reviewed_text_variant"?p.variant:null;
    if ((p.scope !== "official_neuris_exact_order_reasons_headnotes" && !variant) ||
        (p.scope === "official_neuris_exact_order_reasons_headnotes" && p.variant) || p.api.ref!==apiRef ||
        p.apiUrl!=="https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/"+p.documentNumber ||
        !/^[A-Z]{4}[0-9]{9}$/u.test(p.documentNumber) ||
        await germanSha(body)!==target.previousBodyHash || article.cleaned_text!==body ||
        !p.paragraphs || !/^[a-f0-9]{64}$/u.test(p.normalizedOrderSha256) ||
        !/^[a-f0-9]{64}$/u.test(p.normalizedReasonsSha256))
      throw Error("german_source_flag_summary.source_anchors");
    const bytes=await read(apiRef);
    if (!bytes||bytes.byteLength!==p.api.size||await germanSha(bytes)!==p.api.sha256)
      throw Error("german_source_flag_summary.api_integrity");
    const raw=germanObject(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    const key=(s:string)=>s.replace(/\s+/gu,"").toLowerCase();
    const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"")
      .replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
    if (raw.dokumentNummer!==p.documentNumber||raw.gericht!=="BVerfG"||raw.courtName!=="BVerfG"||
        String(raw.ecli).toLowerCase()!==identity.ecli.toLowerCase()||raw.datum!==target.date||
        (raw.vorabdokument!=null&&raw.vorabdokument!==false)||!Array.isArray(raw.aktenzeichenListe)||
        await sha256Canonical(raw.aktenzeichenListe.map(x=>key(String(x))).sort())!==
          await sha256Canonical(target.dockets.map(key).sort()) ||
        !String(raw.tenor??"").trim()||!String(raw.gruende??raw.entscheidungsgruende??"").trim()||
        await germanSha(compact(String(raw.tenor)))!==p.normalizedOrderSha256||
        await germanSha(compact(String(raw.gruende??raw.entscheidungsgruende)))!==p.normalizedReasonsSha256||
        Boolean(raw.abweichendeMeinung)||
        target.summary.riskFlags.includes("source_text_incomplete")!==(variant?.disposition==="material_difference_warning"))
      throw Error("german_source_flag_summary.api_identity");
    if(variant){
      const {reasonsAt,footerAt,signatures,edits}=variant;
      const pinned:Record<string,{edits:Array<[string,string]>;material:boolean}>={
        "4496093c-68d4-435f-a8e8-85dfaa28ef1b":{edits:[["",","]],material:false},
        "670d6407-02cf-4aa4-b5d3-2fd39dffc544":{edits:[["ver",""]],material:false},
        "8552cb50-aa6f-4a8f-899a-7a92ae03a161":{edits:[["vgl.",""]],material:false},
        "a1d65eb1-960d-4289-9b5b-efe8467f191d":{edits:[["","-"],["","-"]],material:false},
        "bd30fb13-7825-4335-9181-a0fdcf976653":{edits:[["§",""],["§",""],["§",""],["§",""],["nicht.",""],["§",""]],material:true},
        "c4006cb7-9317-4b6c-98ec-a18adf8e3a2c":{edits:[["...","…"],["Euro","€"],["Euro","€"],["Euro","€"],["Art.",""],["...","…"]],material:false},
        "d89e6bea-4f83-4540-bee4-b0516bbc6d55":{edits:[["Abs.",""],["vgl.",""],["(",""],["(",""]],material:false},
        "eb7b55a8-09ac-43a9-a624-dd11e8a0bf08":{edits:[["","-"],["","-"],["","-"],["","-"],["23.",""],["","<Juli2024>"],["","<Juli2024>"],["","<Juli2024>"],["","<Juli2024>"],["Rn.",""],["","<GK>"],[",J.A.Pye","<GK>,J.A.Pye<Oxford>"],["bs.1inVerbindungmit(vgl.<345>;","rt.2Abs.1inVerbindungmitArt.20Abs.3GG(vgl.BVerfGE85,337<345>;97,169"],["","BVerfGE54,277"],["","<Sept.2022>"],["","<Sept.2022>"],["","<Sept.2022>"],["","Art.101Abs.1Satz2GG"],["<195f.>;<316f.>;<187f.>;<106f.>;","BVerfGE82,159<195f.>;126,286<316f.>;128,157<187f.>;129,78<106f.>;135,155"]],material:false},
        "ec7e8ddc-1ac6-4f2d-beb0-a2e8cc8e2e6e":{edits:[["","<GVNRWS.441>"],["","<GVNRWS.1394>"],["","1."],["","2."],["","1."],["","2."],["","1."],["","2."],["","3."],["","4."],["n.",""],["","<EU>"],["","<EU>"],["","<Feb.2024>"],["","<Feb.2024>"],["","<VVPolGNRW>"]],material:false},
      };
      const expected=pinned[target.id];
      if(!expected||expected.material!==(variant.disposition==="material_difference_warning")||
        variant.courtUrl!==target.url||!variant.note||!Number.isSafeInteger(reasonsAt)||
        !Number.isSafeInteger(footerAt)||reasonsAt<0||footerAt<=reasonsAt||footerAt>body.length||
        !body.slice(footerAt).startsWith("European Case Law Identifier")||
        await sha256Canonical(edits.map(e=>[e.official,e.stored]))!==await sha256Canonical(expected.edits))
        throw Error("german_source_flag_summary.variant_identity");
      const ls=body.slice(reasonsAt,footerAt).split(/\r?\n/u).map(l=>l.trim()).filter(Boolean);
      if(!/^(?:G\s*r\s*ü\s*n\s*d\s*e|Entscheidungsgründe)\s*:?$/iu.test(ls.shift()??""))
        throw Error("german_source_flag_summary.variant_heading");
      const nums=ls.filter(l=>/^\d+$/u.test(l)).map(Number);
      const text=ls.filter(l=>!/^\d+$/u.test(l));
      if(nums.length!==p.paragraphs||nums.some((n,i)=>n!==i+1)||!signatures.length||
        await sha256Canonical(text.slice(-signatures.length))!==await sha256Canonical(signatures))
        throw Error("german_source_flag_summary.variant_sequence");
      const stored=compact(text.slice(0,-signatures.length).join(" "));
      const official=compact(String(raw.gruende??raw.entscheidungsgruende));
      let at=0,reconstructed="";
      for(const e of edits){
        if(!Number.isSafeInteger(e.offset)||e.offset<at||e.offset>official.length||
          official.slice(e.offset,e.offset+e.official.length)!==e.official)
          throw Error("german_source_flag_summary.variant_edit");
        reconstructed+=official.slice(at,e.offset)+e.stored;at=e.offset+e.official.length;
      }
      reconstructed+=official.slice(at);
      if(reconstructed!==stored||await germanSha(stored)!==variant.storedReasonsSha256)
        throw Error("german_source_flag_summary.variant_difference");
    }
  }
  for (const archive of target.archives) {
    const bytes = await read(archive.ref);
    if (!bytes || bytes.byteLength !== archive.size || await germanSha(bytes) !== archive.sha256) throw Error("german_legacy.archive_integrity");
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const payload = archive.role === "staged" ? germanObject(parsed) : null;
    const raw = payload ? payload.text : parsed;
    if (typeof raw !== "string" || await germanSha(raw) !== archive.textSha256) throw Error("german_legacy.archive_text");
    if (payload) {
      if (await sha256Canonical(payload) !== target.stage?.canonicalHash ||
          germanObject(payload.candidate).sourceKey !== GERMANY_LEGACY_SOURCE ||
          bverfgDecisionIdentity(String(payload.canonicalUrl))?.ecli !== identity.ecli) throw Error("german_legacy.staged_identity");
    } else {
      const row = archive.role === "core" ? article : previous;
      if (row.raw_text_storage_ref !== archive.ref || row.raw_text_blob_hash !== archive.sha256 ||
          Number(row.raw_text_blob_size) !== archive.size ||
          (row.raw_text !== null && row.raw_text !== raw) ||
          ((target.kind === "date" || target.kind === "complete") && (raw !== row.cleaned_text || raw !== article.cleaned_text))) {
        throw Error("german_legacy.raw_linkage");
      }
    }
    if (target.kind === "joined") {
      const anchors = germanJoinedAnchors(raw);
      const normalize = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();
      const current = germanJoinedAnchors(String(previous.cleaned_text))!;
      if (!anchors || anchors.date !== current.date ||
          await sha256Canonical(anchors.dockets) !== await sha256Canonical(current.dockets) ||
          normalize(anchors.order) !== normalize(current.order)) throw Error("german_joined.archive_anchors");
    }
  }
  if (target.kind === "ecli") {
    for (const [format, artifact] of [["html", target.evidence.html], ["pdf", target.evidence.pdf]] as const) {
      if (!artifact) continue;
      if (artifact.ref !== `stages/bverfg-footer-provenance-v1/${format}/${artifact.sha256}.${format}`) {
        throw Error("german_ecli.evidence_ref");
      }
      const bytes = await read(artifact.ref);
      if (!bytes || bytes.byteLength !== artifact.size || await germanSha(bytes) !== artifact.sha256) {
        throw Error("german_ecli.evidence_integrity");
      }
    }
  }
  if(isGermanEditorial(target)){
    const e=target.replacement.editorial, original=String(previous.cleaned_text);
    if(e.rubrumRecovery){
      const r=e.rubrumRecovery,artifact=e.supportingSource,edit=e.edits[0];
      if(target.id!=="07dfc3d3-f8ec-41ec-bd32-e522f09ccbbb"||
        target.versionId!=="9b91061c-0801-5e1b-a6d3-21d16281e20d"||
        target.versionRevision!==3||target.publicationRevision!==3||
        e.priorGenerationId!=="797f56d99b3f0dc15bb0fb71513110ecd6cd1c00d0c2ec2df6318547af68f400"||
        e.priorGenerationPolicy!==GERMANY_COMPLETE_SOURCE_POLICY||
        e.schema!=="worldcons.bverfg-editorial-transcription.v1"||e.omittedRubrum||r.partyCount!==67||e.paragraphs!==70||
        target.replacement.summary.riskFlags.includes("source_text_incomplete")||
        artifact.kind!=="official-court-html"||!isOfficialHost(GERMANY_LEGACY_SOURCE,artifact.url)||
        bverfgDecisionIdentity(artifact.url)?.ecli.toLowerCase()!==identity.ecli.toLowerCase()||
        artifact.ref!=="stages/bverfg-editorial-transcription-v1/"+artifact.sha256+".html"||
        !/^[a-f0-9]{64}$/u.test(r.robotsSha256)||r.spacingMs<30000||
        e.prefix!==""||e.suffix!==""||e.edits.length!==1||edit.at!==0||
        await germanSha(original)!==target.previousBodyHash||article.cleaned_text!==original||
        !original.startsWith(edit.before)||!edit.before.includes("Das vollständige Rubrum")||
        await germanSha(edit.before)!==r.precedingPrefixSha256)
        throw Error("german_rubrum.source_scope");
      const bytes=await read(artifact.ref);
      if(!bytes||bytes.byteLength!==artifact.size||await germanSha(bytes)!==artifact.sha256)
        throw Error("german_rubrum.source_integrity");
      const official=germanOfficialRubrum(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
      const tail=original.slice(edit.before.length);
      if(official.prefix!==edit.after||await germanSha(official.prefix)!==r.restoredPrefixSha256||
        await germanSha(official.reasonText)!==r.officialReasonsSha256||
        !tail.startsWith(official.tenor+"\n")||
        await germanSha(tail)!==r.retainedTailSha256||
        await germanSha(edit.after+tail)!==target.replacement.raw.textSha256)
        throw Error("german_rubrum.reconstruction");
      return;
    }
    const expected:Record<string,{source:string;paragraphs:number;omitted:boolean;changes:number}>={
      "07dfc3d3-f8ec-41ec-bd32-e522f09ccbbb":{source:"https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE465722601",paragraphs:70,omitted:true,changes:7},
      "bd30fb13-7825-4335-9181-a0fdcf976653":{source:"https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE460092401",paragraphs:245,omitted:false,changes:6},
      "c7b91f03-e835-489e-b2f9-1a646214d227":{source:"https://de.openlegaldata.io/case/bverfg-2024-07-23-2-bvr-161423",paragraphs:58,omitted:false,changes:1},
    };
    const x=expected[target.id];
    if(!x||e.schema!=="worldcons.bverfg-editorial-transcription.v1"||
      e.supportingSource.url!==x.source||e.paragraphs!==x.paragraphs||e.omittedRubrum!==x.omitted||
      (e.omittedRubrum!==target.replacement.summary.riskFlags.includes("source_text_incomplete"))||
      await germanSha(original)!==target.previousBodyHash||
      article.cleaned_text!==original||!e.reviewNote||
      (!x.omitted&&(e.prefix!==""||e.suffix!==""))||e.edits.length!==x.changes)
      throw Error("german_editorial.source_scope");
    const artifact=e.supportingSource;
    const extension=artifact.kind==="official-neuris-json"?"json":"html";
    if(artifact.ref!=="stages/bverfg-editorial-transcription-v1/"+artifact.sha256+"."+extension)
      throw Error("german_editorial.source_ref");
    const source=await read(artifact.ref);
    if(!source||source.byteLength!==artifact.size||await germanSha(source)!==artifact.sha256)
      throw Error("german_editorial.source_integrity");
    const sourceText=new TextDecoder("utf-8",{fatal:true}).decode(source);
    if(artifact.kind==="official-neuris-json"){
      const j=germanObject(sourceText);
      if(String(j.ecli).toLowerCase()!==identity.ecli.toLowerCase()||j.datum!==target.date||
          j.gericht!=="BVerfG"||j.courtName!=="BVerfG"||!Array.isArray(j.aktenzeichenListe)||
          await sha256Canonical(j.aktenzeichenListe)!==await sha256Canonical(target.dockets))
        throw Error("german_editorial.api_identity");
    }else if(!sourceText.replace(/\s+/gu," ").includes("verfahrensrechtliche Bedeutung.")||!sourceText.replace(/\s+/gu," ").includes("2 BvR 1614/23"))
      throw Error("german_editorial.mirror_identity");
    let at=0,edited=e.prefix;
    for(const edit of e.edits){
      if(!Number.isSafeInteger(edit.at)||edit.at<at||edit.at>original.length||
          original.slice(edit.at,edit.at+edit.before.length)!==edit.before)
        throw Error("german_editorial.edit_anchor");
      edited+=original.slice(at,edit.at)+edit.after;
      at=edit.at+edit.before.length;
    }
    edited+=original.slice(at)+e.suffix;
    if(await germanSha(edited)!==target.replacement.raw.textSha256)
      throw Error("german_editorial.reconstructed_hash");
    const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"")
      .replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
    if(!Number.isSafeInteger(e.reasonsAt)||!Number.isSafeInteger(e.reasonsEnd)||e.reasonsAt<0||
        e.reasonsEnd<=e.reasonsAt||e.reasonsEnd>original.length||
        e.edits.some(z=>z.at<e.reasonsAt||z.at+z.before.length>e.reasonsEnd))
      throw Error("german_editorial.reasons_scope");
    const delta=e.edits.reduce((n,z)=>n+z.after.length-z.before.length,0);
    const reasons=edited.slice(e.prefix.length+e.reasonsAt,e.prefix.length+e.reasonsEnd+delta)
      .split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
    if(!/^G\s*r\s*ü\s*n\s*d\s*e\s*:?$/iu.test(reasons.shift()??""))
      throw Error("german_editorial.reasons_heading");
    const nums=reasons.filter(s=>/^\d+$/u.test(s)).map(Number);
    if(nums.length!==e.paragraphs||nums.some((n,i)=>n!==i+1)||
        (e.signatures.length&&await sha256Canonical(reasons.slice(-e.signatures.length))!==await sha256Canonical(e.signatures)))
      throw Error("german_editorial.reasons_sequence");
    const reasonText=compact((e.signatures.length?reasons.slice(0,-e.signatures.length):reasons)
      .filter(s=>!/^\d+$/u.test(s)).join(" "));
    if(await germanSha(reasonText)!==e.editedReasonsSha256)
      throw Error("german_editorial.reasons_hash");
    if(artifact.kind==="official-neuris-json"){
      const j=germanObject(sourceText);
      if(compact(String(j.gruende??j.entscheidungsgruende??""))!==reasonText)
        throw Error("german_editorial.api_reasons");
    }
  }
}

export async function readGermanCompleteBody(
  replacement: GermanCompleteSource,
  read: (ref: string) => Promise<ArrayBuffer | null>,
) {
  const { raw, html } = replacement;
  if (raw.ref !== `artifacts/article_raw/de-bverfg/${raw.sha256}.json` ||
      (html ? html.ref !== `stages/bverfg-complete-source-v1/html/${html.sha256}.html` : !replacement.editorial)) {
    throw Error("german_complete.source_ref");
  }
  const [rawBytes, htmlBytes] = await Promise.all([read(raw.ref), html ? read(html.ref) : Promise.resolve(null)]);
  if (!rawBytes || rawBytes.byteLength !== raw.size || await germanSha(rawBytes) !== raw.sha256 ||
      (html && (!htmlBytes || htmlBytes.byteLength !== html.size || await germanSha(htmlBytes) !== html.sha256))) {
    throw Error("german_complete.source_integrity");
  }
  const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
  if (typeof body !== "string" || await germanSha(body) !== raw.textSha256 ||
      (await germanSha(body.replace(/\s+/gu, " ").trim())).slice(0, 32) !== replacement.contentHash) {
    throw Error("german_complete.source_text");
  }
  return body;
}
