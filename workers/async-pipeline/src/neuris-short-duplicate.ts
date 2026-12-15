import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { NEURIS_OPERATOR_APPROVAL_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { inspectPublication } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { getIngestStageJobById, type IngestStageJobRow } from "@/lib/cloudflare/ingest-stages/repository";
import { verifyBverfgOfficialText } from "@/lib/ingest/official-source-verify";
import { parseNeurisDetail } from "./neuris-bverfg";
import { sha256Bytes, verifyArchivedNeuris } from "./neuris-bverfg-stage";
import { runNeurisCorePromotion, type NeurisBindings } from "./neuris-core-promotion";

// Finite operator recovery of two sealed pairs. No change to live discovery,
// owner selection or approval. A changed snapshot requires a new review.
const targets = [
  {
    job: "3d98f862-c044-490f-ae66-b56c524cc2fa", owner: "1de97511-6bc1-4796-b03a-50b2855425e3",
    ownerJob: "9aa92a90-1b4c-4ff7-89e4-2ba6e8e64a11", version: "9ed7f3a3-5323-5e83-acbd-69507f79280c",
    evidence: "813866dfab6411ee419812b6695d24eca336386f87f003e34667e79a70c2e824",
    webRef: "stages/ingest-crawl/de-bverfg/9b8b070a8014863f1fe782b54009895f1564736125ccf9b2cb62b0660928e5f6.json",
    webHash: "61c329a73bb04aeaaa4671491cc31dfa0715055ef565e958ab3f03510d747486",
    apiHash: "0550f4b5fa44228c4b092f8341948f0659df06560dbad94d1894ecca97bf1030",
    url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/rk20261111_2bvr219826.html?nn=68112",
    ecli: "ecli:de:bverfg:2026:rk20261111.2bvr219826", docket: "2 BvR 2198/26",
    day: "2026-11-11", decisionLine: "am 11. November 2026 einstimmig beschlossen:",
    doc: "KVRE467522601", form: "order_only",
  },
  {
    job: "8c3bd48a-0e78-4b8b-9a41-6063e33655f5", owner: "c60d3b22-7944-4e5b-a42b-d9c8ffd1629a",
    ownerJob: "5cef9675-7c32-483a-a767-a29a01cd5317", version: "0d11a734-e58d-5580-a5f8-9a52792ace19",
    evidence: "5ca55cb19b874ffc0c23756fc190d8d49d9a661081eb798437677c4d3c8d0b04",
    webRef: "stages/ingest-crawl/de-bverfg/0ab7c06cae2661f589f683df073a5c4ca2abac191844ee26e93f7face101b397.json",
    webHash: "8902140744d3375436b47ea9dcadb0975cd46deb61b378a0c5b1dbbe724f9f35",
    apiHash: "d50571528c29375515e93f9935b409c2806dfaf105abe82b811e180e19c12ac4",
    url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/lk20261104_2bvl000826.html?nn=68112",
    ecli: "ecli:de:bverfg:2026:lk20261104.2bvl000826", docket: "2 BvL 8/26",
    day: "2026-11-04", decisionLine: "am 4. November 2026 einstimmig beschlossen:",
    doc: "KVRE467502601", form: "short",
  },
] as const;
export const shortDuplicateTarget = (id: unknown) => targets.find(t => t.job === id);
export const shortOperator = "operator:cloudflare-iam-german-recovery";
export const shortReason = "Verified complete short decision and existing NeuRIS release, approval and search";
const sha = (s: string) => sha256Bytes(new TextEncoder().encode(s).buffer);
const clean = (s: string) => s.normalize("NFC").replace(/–/gu, "-").replace(/\s+/gu, " ").trim();
function requireProof(ok: unknown, code: string): asserts ok {
  if (!ok) throw Error("neuris.short_duplicate_" + code);
}

type Pair = { ecli: string; docket: string; decisionLine: string; form: "order_only" | "short" };
export function compareShortDecision(web: string, api: Record<string, unknown>, pair: Pair) {
  const lines = web.split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
  const start = lines.indexOf(pair.decisionLine);
  const end = lines.indexOf("European Case Law Identifier (ECLI):");
  requireProof(start > 4 && lines.lastIndexOf(pair.decisionLine) === start &&
    lines[4] === "- " + pair.docket + " -" && end > start + 3 &&
    lines.lastIndexOf(lines[end]) === end && lines[end + 1]?.toLowerCase() === pair.ecli, "structure");
  const names = lines.slice(end - 3, end);
  const header = clean(lines.slice(0, start).join(" "));
  requireProof(new Set(names).size === 3 && names.every(name =>
    /^[\p{Lu}][\p{L}'’-]*(?: [\p{L}'’-]+){0,4}$/u.test(name) && header.includes(name)), "signatures");
  const body = lines.slice(start + 1, end - 3);
  requireProof(typeof api.tenor === "string" && clean(api.tenor) &&
    ["leitsatz", "orientierungssatz", "sonstigerOrientierungssatz", "tatbestand", "entscheidungsgruende",
      "abweichendeMeinung", "sonstigerLangtext"].every(k => api[k] == null), "sections");
  if (pair.form === "order_only") {
    requireProof(body.length === 2 && api.gruende == null && clean(body.join(" ")) === clean(api.tenor), "order");
    return { paragraphs: 0, tenor: clean(api.tenor), reasons: "" };
  }
  requireProof(body.length === 6 && clean(body[0]) === clean(api.tenor) &&
    body[1] === "G r ü n d e :" && body[2] === "1" && body[4] === "2" &&
    typeof api.gruende === "string" && clean(body[3] + " " + body[5]) === clean(api.gruende), "reasons");
  return { paragraphs: 2, tenor: clean(api.tenor), reasons: clean(api.gruende) };
}

export async function verifyShortDuplicate(bindings: NeurisBindings, search: D1RuntimeDatabase,
  job: IngestStageJobRow) {
  const t = shortDuplicateTarget(job.id);
  requireProof(t && job.stage === "normalize" && job.source_key === "de-bverfg" &&
    job.source_version === t.day + "T00:00:00.000Z" && job.payload_ref === t.webRef &&
    job.content_hash === t.webHash && job.result_ref === null &&
    job.article_id === "native:" + (await sha("de-bverfg\u001f" + t.url)).slice(0, 32), "job");
  let expectedReason: unknown;
  if (job.status === "dead_letter") {
    requireProof(job.last_error_code === "neuris.core_identity_conflict" &&
      job.attempt_count === 1 && job.claimed_fencing_token === "1", "terminal");
  } else {
    requireProof(job.status === "leased" && job.attempt_count >= 2 &&
      job.claimed_fencing_token === String(job.attempt_count), "lease");
    const ledgers = await e2eRows(bindings.ingestDb, `SELECT operator_id,reason,previous_fencing_token,
        previous_error_code,previous_attempt_count FROM ingest_stage_redrive_records WHERE job_id=?
        AND stage='normalize' AND outcome='redriven' AND previous_status='dead_letter' LIMIT 2`, job.id);
    const r = ledgers[0];
    expectedReason = r?.reason;
    requireProof(ledgers.length === 1 && r.operator_id === shortOperator &&
      r.previous_fencing_token === "1" && r.previous_attempt_count === 1 &&
      r.previous_error_code === "neuris.core_identity_conflict", "redrive");
  }

  const bytes = await (await bindings.bucket.get(t.webRef))?.arrayBuffer();
  requireProof(bytes && bytes.byteLength > 0 && bytes.byteLength <= 1_000_000, "archive");
  const web = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const candidate = web?.candidate, meta = candidate?.metadata;
  requireProof(t.webRef.endsWith("/" + await sha256Canonical(web) + ".json") &&
    typeof web.text === "string" && await sha(web.text) === t.webHash && web.canonicalUrl === t.url &&
    candidate?.url === t.url && candidate.sourceKey === job.source_key && candidate.publishedAt === job.source_version &&
    meta?.bverfgOfficialSupplement === true && meta?.officialIdentityVerification === "bverfg-ecli-exact-v1" &&
    meta?.collection?.sourceUrlVerified === true &&
    verifyBverfgOfficialText(web.text, t.url, t.url)?.ecli.toLowerCase() === t.ecli, "web");

  const ownerJob = await getIngestStageJobById(bindings.ingestDb, t.ownerJob);
  requireProof(ownerJob?.stage === "normalize" && ownerJob.status === "succeeded" &&
    ownerJob.source_key === job.source_key, "owner");
  // No write opt-in. Require replay of the original promotion with unique live ownership.
  const promoted = await runNeurisCorePromotion(bindings, t.ownerJob, new Date().toISOString());
  requireProof(promoted.state === "promoted_private" && promoted.replay && promoted.articleId === t.owner, "promotion");
  const raw = await verifyArchivedNeuris({ job: ownerJob, ingestDb: bindings.ingestDb }, bindings.bucket);
  const identity = raw.lineage.identity;
  requireProof(raw.shortForm === t.form && raw.reviewReasons.length === 1 && raw.reviewReasons[0] === t.form &&
    identity.ecli === t.ecli && identity.decisionDate === t.day && identity.documentNumber === t.doc &&
    identity.dockets.length === 1 && identity.dockets[0] === t.docket &&
    raw.lineage.canonicalUrl === "https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/" + t.doc &&
    raw.bodySha256 === t.apiHash && parseNeurisDetail(raw.rawDetail, identity, true).body === raw.body, "source");
  const equal = compareShortDecision(web.text, raw.rawDetail as Record<string, unknown>, t);
  const published = await inspectPublication(bindings.coreDb, search, t.owner);
  requireProof(published?.source === job.source_key && published.policy === NEURIS_OPERATOR_APPROVAL_POLICY &&
    published.contentHash === t.apiHash && published.versionId === t.version && published.evidenceId === t.evidence,
    "publication");
  const rows = await e2eRows(bindings.coreDb, `SELECT v.cleaned_text FROM articles a
    JOIN bverfg_neuris_promotions_v1 m ON m.article_id=a.id AND m.evidence_hash=? AND m.normalize_job_id=?
    JOIN bverfg_neuris_releases_v1 r ON r.article_id=a.id AND r.approval_key=?
    JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published' AND p.version_id=r.version_id
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id AND v.content_hash=r.version_hash
    WHERE a.id=? AND a.canonical_url=? AND m.ecli=? AND p.version_id=?`, promoted.evidenceHash, t.ownerJob,
    published.approvalKey, t.owner, raw.lineage.canonicalUrl, t.ecli, t.version);
  requireProof(rows.length === 1 && rows[0].cleaned_text === raw.body, "snapshot");
  const proof = { policy: "bverfg-verified-short-duplicate-v1", articleId: t.owner, versionId: t.version,
    normalizeJobId: t.job, ownerNormalizeJobId: t.ownerJob, archiveRef: t.webRef, apiBodyHash: t.apiHash,
    webBodyHash: t.webHash, ecli: t.ecli, evidenceId: t.evidence, form: t.form, paragraphs: equal.paragraphs,
    tenorHash: await sha(equal.tenor), reasonHash: equal.reasons ? await sha(equal.reasons) : null };
  if (job.status === "leased") requireProof(expectedReason === shortReason + " " + await sha256Canonical(proof), "seal");
  return proof;
}
