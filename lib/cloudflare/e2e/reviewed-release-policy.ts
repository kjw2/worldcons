import ledger from "../../../docs/operations/worldcons-m7-reviewed-releases-20261216.json";
import { caseNumberKey, normalizeCaseNumber } from "@/lib/search/case-number";
import { verifyBverfgOfficialText } from "@/lib/ingest/official-source-verify";
import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { sha256Canonical } from "./contracts";
import { e2eRows, type GenerationRow as Row } from "./generation-state";

export const RELEASE_POLICY = "worldcons.reviewed-publication-identity.v1";
export const RELEASE_SEAL = "0a202fec9dcf0c5da070703f2a71d6b650fe33dff219d23a4704bc6cc6c3787d";
export type ReleaseTarget = typeof ledger.entries[number];

export function requireRelease(test: unknown, reason: string): asserts test {
  if (!test) throw Error("reviewed_release." + reason);
}

export async function releaseTarget(id: unknown, seal: unknown) {
  requireRelease(seal === RELEASE_SEAL && ledger.seal === seal && ledger.entries.length === 12 &&
    await sha256Canonical(ledger.entries) === seal, "manifest");
  const t = ledger.entries.find(row => row.id === id);
  requireRelease(t, "target");
  return t;
}

export function releaseEvidence(t: ReleaseTarget) {
  return { seal: RELEASE_SEAL, articleId: t.id, previousVersionId: t.version, versionDigest: t.hashes.v,
    number: t.number, day: t.day, ecli: t.ecli, search: t.search,
    source: t.context ? "https://www.legifrance.gouv.fr/cons/id/" + t.context : "archived-bverfg",
    purpose: t.search ? "verify_existing_publication" : "correct_publication_identity" };
}

const json = (value: unknown): Row => typeof value === "string" ? JSON.parse(value) : value as Row;
export function checkOriginal(t: ReleaseTarget, v: Row) {
  const text = String(v.cleaned_text);
  const summary = json(v.summary_json);
  const url = String(v.canonical_url);
  requireRelease(v.article_id === t.id && v.id === t.version && v.version_role == null &&
    text.replace(/\s/gu,"").includes(t.ecli) && json(json(v.source_metadata).collection).publishable === true &&
    summary.koreanTitle && Array.isArray(summary.riskFlags) && !summary.riskFlags.length, "identity");
  if (t.search) {
    const court = verifyBverfgOfficialText(text, url, url);
    requireRelease(v.source_key === "de-bverfg" && court?.ecli.toLowerCase() === t.ecli.toLowerCase() &&
      v.original_published_at === t.day + "T00:00:00.000Z" && json(v.source_metadata).caseNumber === t.number &&
      text.replace(/\s+/gu," ").includes(t.number), "court");
  } else {
    requireRelease(v.source_key === "fr-conseil-constitutionnel" && t.context &&
      url.endsWith("/decision/2026/" + t.number.replace(/[- ]/gu,"") + ".htm") &&
      new URL(url).origin === "https://www.conseil-constitutionnel.fr", "france");
    const month = ["janvier","février","mars","avril","mai","juin","juillet","août","septembre","octobre","novembre","décembre"];
    const [y,m,d] = t.day.split("-").map(Number);
    const day = (d === 1 ? "1er" : String(d)) + month[m-1] + y;
    const compact = (s: string) => s.replace(/\s/gu,"").toLowerCase();
    requireRelease(compact(String(v.original_title)).includes(day) &&
      (compact(text).includes("rendupublicle" + day) || (t.number === "2026-169 ORGA" && compact(text).includes(day))), "date");
  }
}

// The archived body stays verbatim, including the erroneous year in the ORGA heading.
// Only the public title, typed identifiers and publication day are corrected.
export function correctedFrance(t: ReleaseTarget, original: Row) {
  requireRelease(!t.search && t.context, "france_only");
  const title = (s: string) => t.number === "2026-169 ORGA" ? s.replace("2019-169 ORGA",t.number) : s;
  const originalTitle = title(String(original.original_title));
  requireRelease(normalizeCaseNumber("fr-conseil-constitutionnel",originalTitle) === t.number,"number");
  const summary = json(original.summary_json);
  if (typeof summary.originalTitle === "string") summary.originalTitle = title(summary.originalTitle);
  const caseKey = caseNumberKey("fr-conseil-constitutionnel",t.number);
  return { original_title: originalTitle, original_published_at: t.day+"T00:00:00.000Z", case_key: caseKey,
    summary_json: JSON.stringify(summary), source_metadata: JSON.stringify({ ...json(original.source_metadata),
      decisionNumber: t.number, caseNumber: t.number, decisionDate: t.day, ecli: t.ecli,
      reviewedIdentity: releaseEvidence(t) }) };
}

export async function verifyReviewedRelease(core: D1RuntimeDatabase, version: Row, proof: Row) {
  const t = await releaseTarget(version.article_id, RELEASE_SEAL);
  const [original] = await e2eRows(core,"SELECT * FROM article_content_versions_p3 WHERE article_id=? AND id=?", t.id,t.version);
  if (!original || await sha256Canonical(original) !== t.hashes.v || proof.schema !== RELEASE_POLICY ||
    proof.humanApproval !== false || proof.legalAccuracyVerified !== false ||
    proof.sourceArtifactHash !== await sha256Canonical(releaseEvidence(t)) ||
    await sha256Canonical(proof.sourceArtifact) !== proof.sourceArtifactHash) return false;
  checkOriginal(t,original);
  if (t.search) return version.id === t.version && await sha256Canonical(version) === t.hashes.v;
  const corrected = correctedFrance(t,original);
  return version.parent_version_id === t.version && Number(version.revision) === Number(original.revision)+1 &&
    version.version_role == null && Object.entries(corrected).every(([key,value]) => version[key] === value) &&
    ["cleaned_text","raw_text_blob_hash","raw_text_storage_ref","korean_title","slug","source_key","canonical_url",
      "original_url","original_language","jurisdiction","institution_name","content_type"].every(key => version[key] === original[key]);
}
