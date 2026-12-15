import { load } from "cheerio";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { inspectCorrectedPublication } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { getIngestStageJobById, type IngestStageJobRow } from "@/lib/cloudflare/ingest-stages/repository";
import { verifyBverfgOfficialText } from "@/lib/ingest/official-source-verify";
import { PINPOINT_ARCHIVED_COURT, PINPOINT_POLICY, pinpointHash, pinpointTarget } from "@/lib/ingest/neuris-pinpoint";
import { readNeurisNormalized, sha256Bytes, verifyArchivedNeuris } from "./neuris-bverfg-stage";
import { parseNeurisDetail } from "./neuris-bverfg";
import { compareNeurisOfficialSource, NEURIS_OFFICIAL_HTML_MAX_BYTES } from "./neuris-source-integrity";
import { runNeurisCorePromotion, type NeurisBindings } from "./neuris-core-promotion";

const owner = pinpointTarget("cdca1193-49ee-47d1-a8d6-51181c047016")!;
const version = "0d49927a-9a26-555b-a90e-cdfd1ade921c";
const generation = "91001d7b142a7ba8b72ab182b64fd70dfcc0e3351610188c6f5dfc981bad1094";
const evidence = "11e5d41992013a996b754998f82ede90f4dec3402d77f20cc2bb9b7593f3e199";
const review = "d4343dd010972af3ca559420a5f9e649303ddbf21d81facb4786f0f0d53fff49";
const url = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/rk20261110_2bvr219726.html?nn=68112";
const normalizedJob = "5e9afd20-1471-4267-b4e1-3563d21cafe2";
const web = {
  job: "8313916e-403a-445b-8ac4-867fca23bf0f", stage: "normalize", error: "neuris.core_identity_conflict",
  candidate: "native:82f14c1d3b1a345bae02e983590b1e12", sourceVersion: "2026-11-10T00:00:00.000Z",
  hash: "56e19d70c535335bc0cd98eb0ce8781bda7793d60a60a8d435050df36b35a6ed",
  ref: "stages/ingest-crawl/de-bverfg/a159dbfee2dde10b09050df40819d4d43c58e301c89e7eb3619c7c4ae955b858.json",
} as const;
const api = {
  job: "24de5571-8533-4576-b524-9baf9e75d717", stage: "translate", error: "neuris.existing_owner_source_mismatch",
  candidate: "native:bfb402b2047a2f85251d01372359cd19", sourceVersion: "neuris-auto-v1:" + normalizedJob,
  hash: "31e84cfead3b2b07e5889af39e54db3dafe05750c62f91d9506e3f2c6d9d70b2",
  ref: "stages/private-neuris/bverfg-neuris-normalize-private-v1/f834055a0a666c4532acfacdc2dba387497949b04df0fbbfa8715fe393677de4.json",
} as const;

export const duplicateOperator = "operator:cloudflare-iam-german-recovery";
export const duplicateReason = "Verified same decision including 21 reasons against the corrected publication. Panel discrepancy retained.";
export const pinpointDuplicateTarget = (id: unknown) => [web, api].find(t => t.job === id);
const clean = (s: string) => s.normalize("NFC").replace(/–/gu, "-").replace(/\s+/gu, " ").trim();
const decode = (v: ArrayBuffer) => new TextDecoder("utf-8", { fatal: true }).decode(v);
function requireMatch(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error("neuris.pinpoint_duplicate_" + reason);
}

// Match like fields across both sealed court representations. The discrepancy
// between the panel and signatures belongs to the source and remains unresolved.
export function comparePinpointCourt(text: string, html: string, detail: Record<string, unknown>) {
  const lines = text.split(/\r?\n/u).map(x => x.trim()).filter(Boolean);
  const start = lines.indexOf("am 10. November 2026 einstimmig beschlossen:");
  const end = lines.indexOf("European Case Law Identifier (ECLI):");
  const $ = load(html);
  const decision = $("main .c-decision");
  const header = decision.children(".c-decision__rubrum");
  const order = decision.children(".c-decision__tenor");
  const blocks = decision.children(".c-decision__reasons").children();
  const judges = decision.children(".c-decision__judges").children();
  requireMatch(start > 5 && end === start + 48 && lines.lastIndexOf(lines[end]) === end &&
    lines.lastIndexOf(lines[start]) === start && lines[4] === "- 2 BvR 2197/26 -" &&
    lines[end + 1]?.toLowerCase() === owner.ecli && decision.length === 1 && header.length === 1 &&
    clean(header.text()) === clean(lines.slice(3, start + 1).join(" ")), "header");
  const signers = lines.slice(end - 3, end);
  requireMatch(judges.length === 3 && signers.join("|") === "Langenfeld|Fetzer|Kaufhold" &&
    signers.every((name, i) => clean(judges.eq(i).text()) === name) &&
    clean(header.text()).includes("die Richterinnen Langenfeld, Fetzer und den Richter Offenloch"), "signatures");
  requireMatch(order.length === 1 && typeof detail.tenor === "string" && !!clean(detail.tenor) &&
    clean(order.text()) === clean(lines[start + 1]) && clean(order.text()) === clean(detail.tenor) &&
    ["leitsatz","orientierungssatz","sonstigerOrientierungssatz","tatbestand","entscheidungsgruende",
      "abweichendeMeinung","sonstigerLangtext"].every(k => detail[k] == null), "order");
  requireMatch(blocks.length === 43 && lines[start + 2] === "G r ü n d e :" &&
    clean(blocks.eq(0).text()) === lines[start + 2], "structure");
  const paragraphs: string[] = [];
  for (let i = 1; i <= 21; i++) {
    const number = blocks.eq(2 * i - 1);
    const value = clean(lines[start + 2 + 2 * i]);
    requireMatch(lines[start + 1 + 2 * i] === String(i) && number.is(".is-anchor") &&
      clean(number.text()) === String(i) && value && clean(blocks.eq(2 * i).text()) === value, "paragraph");
    paragraphs.push(value);
  }
  requireMatch(typeof detail.gruende === "string" && paragraphs.join(" ") === clean(detail.gruende), "reasons");
  return { tenor: clean(detail.tenor), paragraphs,
    panelDiscrepancy: { position: 3, header: "Offenloch", signature: "Kaufhold", resolved: false } };
}

async function artifact(bucket: NeurisBindings["bucket"], ref: string, limit: number) {
  const bytes = await (await bucket.get(ref))?.arrayBuffer();
  requireMatch(bytes && bytes.byteLength && bytes.byteLength <= limit, "archive");
  return bytes;
}

export async function verifyPinpointDuplicate(b: NeurisBindings, search: D1RuntimeDatabase, job: IngestStageJobRow) {
  const t = pinpointDuplicateTarget(job.id);
  requireMatch(t && job.stage === t.stage && job.source_key === "de-bverfg" && job.article_id === t.candidate &&
    job.source_version === t.sourceVersion && job.content_hash === t.hash && job.payload_ref === t.ref &&
    job.result_ref === null, "job");
  let reason: unknown;
  if (job.status === "dead_letter") {
    requireMatch(job.last_error_code === t.error && job.attempt_count === 1 && job.claimed_fencing_token === "1", "terminal");
  } else {
    requireMatch(job.status === "leased" && job.attempt_count >= 2 &&
      job.claimed_fencing_token === String(job.attempt_count), "lease");
    const list = await e2eRows(b.ingestDb, "SELECT * FROM ingest_stage_redrive_records WHERE job_id=? AND outcome='redriven' LIMIT 2", job.id);
    const r = list[0];
    requireMatch(list.length === 1 && r.stage === job.stage && r.operator_id === duplicateOperator &&
      r.previous_status === "dead_letter" && r.previous_error_code === t.error &&
      r.previous_fencing_token === "1" && r.previous_attempt_count === 1, "redrive");
    reason = r.reason;
  }

  const archive = JSON.parse(decode(await artifact(b.bucket, web.ref, 1_000_000)));
  const c = archive?.candidate, m = c?.metadata;
  requireMatch(web.ref.endsWith("/" + await sha256Canonical(archive) + ".json") &&
    typeof archive.text === "string" && await pinpointHash(archive.text) === web.hash &&
    archive.canonicalUrl === url && c?.url === url && c.sourceKey === "de-bverfg" && c.publishedAt === owner.date &&
    m?.bverfgOfficialSupplement === true && m?.officialIdentityVerification === "bverfg-ecli-exact-v1" &&
    m?.collection?.sourceUrlVerified === true && verifyBverfgOfficialText(archive.text, url, url)?.ecli.toLowerCase() === owner.ecli, "web");

  const parent = await getIngestStageJobById(b.ingestDb, normalizedJob);
  requireMatch(parent?.stage === "normalize" && parent.status === "succeeded" && parent.content_hash === api.hash &&
    parent.article_id === api.candidate && parent.result_ref === api.ref, "parent");
  const raw = await verifyArchivedNeuris({ job: parent, ingestDb: b.ingestDb }, b.bucket);
  const n = await readNeurisNormalized(b.bucket, api.ref) as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw.lineage))
    requireMatch(Object.hasOwn(n, key) && await sha256Canonical(n[key]) === await sha256Canonical(value), "lineage");
  const normalizedCore = n.core as Record<string, unknown>;
  const ids = (a: unknown) => Array.isArray(a) && a.length === 1 && a[0] === owner.articleId;
  const { identity, officialSource } = raw.lineage;
  requireMatch(n.state === "existing_owner" && n.collectionPublishable === false &&
    normalizedCore?.status === "existing" && ids(normalizedCore.articleIds) &&
    raw.receiptCoreStatus === "existing" && ids(raw.receiptCoreArticleIds) &&
    !raw.reviewReasons.length && Array.isArray(n.reviewReasons) && !n.reviewReasons.length &&
    identity.ecli === owner.ecli && identity.documentNumber === owner.doc && identity.decisionDate === owner.date.slice(0,10) &&
    identity.dockets.length === 1 && identity.dockets[0] === "2 BvR 2197/26" &&
    officialSource?.state === "fetched" && officialSource.url === url &&
    officialSource.sha256 === PINPOINT_ARCHIVED_COURT.sha && officialSource.comparison === "equal", "identity");
  const htmlBytes = await artifact(b.bucket, officialSource.rawRef, NEURIS_OFFICIAL_HTML_MAX_BYTES);
  requireMatch(await sha256Bytes(htmlBytes) === PINPOINT_ARCHIVED_COURT.sha, "court_hash");
  const html = decode(htmlBytes);
  const detail = raw.rawDetail as Record<string, unknown>;
  const court = compareNeurisOfficialSource(identity, detail, { html, url });
  // Legacy API text omits the four citations. The archived court comparison
  // already restored them in the verified body of this second acquisition.
  const original = parseNeurisDetail(detail, identity, true, "legacy").body;
  const originalBodyHash = await pinpointHash(original);
  const corrected = parseNeurisDetail(detail, identity, true).body;
  requireMatch(originalBodyHash === owner.beforeSha256 && raw.bodySha256 === owner.afterSha256 &&
    raw.body === corrected && court.state === "equal" && !court.appendix && court.body === corrected &&
    await pinpointHash(corrected) === owner.afterSha256, "body");
  const match = comparePinpointCourt(archive.text, html, detail);

  // No write option. Require an exact replay of the original ownership and
  // the independently verified corrected version and search generation.
  const promotion = await runNeurisCorePromotion(b, owner.normalizeJob, new Date().toISOString());
  requireMatch(promotion.state === "promoted_private" && promotion.replay &&
    promotion.articleId === owner.articleId, "owner");
  const p = await inspectCorrectedPublication(b.coreDb, search, owner.articleId, promotion.evidenceHash);
  requireMatch(p && p.versionId === version && p.generationId === generation && p.evidenceId === evidence &&
    p.reviewHash === review && p.policy === PINPOINT_POLICY, "publication");
  const proof = { policy: "bverfg-verified-pinpoint-duplicate-v1", jobId: job.id, stage: t.stage, articleId: owner.articleId,
    versionId: version, generationId: generation, evidenceId: evidence, approvalKey: p.approvalKey, reviewHash: review,
    normalizeJobId: normalizedJob, ownerNormalizeJobId: owner.normalizeJob, ecli: owner.ecli, doc: owner.doc,
    webRef: web.ref, webBodyHash: web.hash, normalizedRef: api.ref, apiRef: raw.lineage.rawRef,
    courtHtmlHash: officialSource.sha256, originalBodyHash, correctedBodyHash: raw.bodySha256,
    references: owner.references, paragraphs: match.paragraphs.length, reasonHash: await sha256Canonical(match.paragraphs),
    tenorHash: await pinpointHash(match.tenor), panelDiscrepancy: match.panelDiscrepancy };
  if (job.status === "leased")
    requireMatch(reason === duplicateReason + " " + await sha256Canonical(proof), "seal");
  return proof;
}
