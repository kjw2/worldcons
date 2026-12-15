/** Production reads only. Keep source and summary bodies in process memory. */
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { decodeArticleRawText } from "../lib/article-raw/codec";
import { bverfgDecisionIdentity, bverfgOfficialDecisionUrl, isOfficialHost } from "../lib/ingest/official-source-verify";
import { sha256Canonical } from "../lib/cloudflare/e2e/contracts";
import { publishedGermanJoinedDockets } from "../lib/ingest/germany-joined-dockets";
import { NEURIS_DISSENT_TARGET as supplementTarget, NEURIS_DISSENT_SUPPLEMENT_POLICY as supplementPolicy,
  extractVerifiedDissentAppendix, verifyNeurisDissentSupplementSnapshot } from "../lib/ingest/neuris-dissent-supplement";
import { parseNeurisDetail, type NeurisIdentity } from "../workers/async-pipeline/src/neuris-bverfg";
import { receiptTextPolicy } from "../workers/async-pipeline/src/neuris-text";
import { BoundedCourtReader, auditTextKey, dockets, inspectCourtText, inspectOfficialSections, officialMainText, sha } from "./lib/germany-audit-official";

const run = promisify(execFile);
const cli = "node_modules/wrangler/bin/wrangler.js";
const config = "workers/async-pipeline/wrangler.jsonc";
const driftIds = ["1911f63c-734a-4a8a-88f6-f4c98a798903", "83efc521-32cc-4880-9fd1-38272abe969d"];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const hex = /^[0-9a-f]{64}$/u;
const rawRef = /^artifacts\/article_raw\/de-bverfg\/([0-9a-f]{64})\.json$/u;
const crawlRef = /^stages\/ingest-crawl\/de-bverfg\/([0-9a-f]{64})\.json$/u;
const neurisRef = /^stages\/private-neuris\/(?:bverfg-neuris-private-v1\/(?:receipt|detail)|bverfg-neuris-normalize-private-v1|bverfg-neuris-official-completeness-v1\/html)\/([0-9a-f]{64})\.(?:json|html)$/u;
const options = { windowsHide: true, timeout: 60_000, maxBuffer: 12 * 1024 * 1024,
  env: { ...process.env, WRANGLER_SEND_METRICS: "false" } };

type Row = Record<string, unknown>;
type Inventory = {
  id: string; version_id: string; content_hash: string; revision: string; core_updated: string;
  release_version: string | null; release_hash: string | null; generation: string | null; generation_state: string | null;
  generation_version: string | null; generation_policy: string | null;
  chars: number | null; core_chars: number | null; raw_chars: number | null; core_raw_chars: number | null;
  summary_chars: number | null; core_summary_chars: number | null; same_body: 0 | 1; same_summary: 0 | 1;
};
type CourtText = ReturnType<typeof inspectCourtText>;
type Evidence = { status: string; ref?: string; sha256?: string; textSha256?: string; cleanedExact?: boolean;
  normalizedExact?: boolean; sectionExact?: boolean; markers?: CourtText; code?: string };

export async function select<T>(sql: string, db: "worldcons_core" | "worldcons_ingest" | "worldcons_search" = "worldcons_core"): Promise<T[]> {
  if (!/^SELECT\s/u.test(sql) || sql.includes(";") || sql.includes("--")) throw Error("d1_select_only");
  const { stdout } = await run(process.execPath, [cli, "d1", "execute", db, "--remote", "--json",
    "--config", config, "--command", sql], { ...options, encoding: "utf8" });
  for (const start of stdout.matchAll(/^\[/gmu)) {
    let response;
    try { response = JSON.parse(stdout.slice(start.index)); } catch { continue; }
    if (Array.isArray(response) && response.length === 1 && response[0]?.success === true &&
        response[0].meta?.changes === 0 && Array.isArray(response[0].results)) return response[0].results as T[];
  }
  throw Error("d1_incomplete_select");
}

function exactIds(ids: string[]) {
  if (!ids.length || ids.length > 30 || ids.some(id => !uuid.test(id)) || new Set(ids).size !== ids.length) throw Error("invalid_id_batch");
  return ids.map(id => `'${id}'`).join(",");
}

const inventorySql = `SELECT a.id,p.version_id,p.revision,v.content_hash,a.updated_at core_updated,
  r.version_id release_version,r.version_hash release_hash,h.generation_id generation,gp.state generation_state,
  g.expected_version_id generation_version,g.policy_version generation_policy,
  length(v.cleaned_text) chars,length(a.cleaned_text) core_chars,length(v.raw_text) raw_chars,length(a.raw_text) core_raw_chars,
  length(v.summary_json) summary_chars,length(a.summary_json) core_summary_chars,
  a.cleaned_text IS v.cleaned_text same_body,a.summary_json IS v.summary_json same_summary
  FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id
  LEFT JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id AND v.source_key=a.source_key
  LEFT JOIN bverfg_neuris_releases_v1 r ON r.article_id=a.id
  LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=a.id
  LEFT JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.article_id=a.id
  LEFT JOIN e2e_generation_progress_v1 gp ON gp.generation_id=h.generation_id
  WHERE a.source_key='de-bverfg' AND p.state='published'`;

function s(row: Row, key: string) { return typeof row[key] === "string" ? row[key] as string : null; }
function json(value: unknown): Row {
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Row : {};
}

export async function getObject(ref: string) {
  if (!rawRef.test(ref) && !crawlRef.test(ref) && !neurisRef.test(ref)) throw Error("invalid_archive_reference");
  const { stdout } = await run(process.execPath, [cli, "r2", "object", "get", `worldcons-artifacts/${ref}`, "--remote", "--pipe",
    "--config", config], { ...options, encoding: "buffer" });
  if (!stdout.length || stdout.length > 8 * 1024 * 1024) throw Error("archive_size_mismatch");
  return stdout;
}

async function object(ref: string, pattern: RegExp, expected?: string | null) {
  const hash = pattern.exec(ref)?.[1];
  if (!hash || (expected !== undefined && hash !== expected)) throw Error("invalid_archive_reference");
  const bytes = await getObject(ref);
  if (sha(bytes) !== hash) throw Error("archive_sha256_mismatch");
  return { bytes, hash };
}

function failure(error: unknown): string {
  const e = error as Error & { stderr?: string | Buffer; code?: string; killed?: boolean };
  const diagnostics = String(e.stderr ?? "");
  if (/does not exist|not found|NoSuchKey/i.test(diagnostics)) return "archive_object_missing";
  if (e.killed) return "transport_timeout";
  if (e.stderr !== undefined) return `remote_cli_${String(e.code ?? "failed")}`;
  return /^[a-z0-9_]+$/iu.test(e.message) ? e.message : e.name;
}

function compareText(text: string, expected: string, markers: CourtText) {
  const found = inspectCourtText(text);
  return { textSha256: sha(text), cleanedExact: text === expected, normalizedExact: auditTextKey(text) === auditTextKey(expected),
    sectionExact: !!found.decisionHash && found.decisionHash === markers.decisionHash, markers: found };
}

async function legacyArchive(row: Row, prefix: "pub" | "core", expected: string, markers: CourtText): Promise<Evidence> {
  const ref = s(row, `${prefix}_ref`), inline = s(row, `${prefix}_raw`);
  if (!ref) return inline === null ? { status: "no_raw" } : { status: "inline_verified", ...compareText(inline, expected, markers) };
  const recorded = s(row, `${prefix}_raw_hash`);
  try {
    const { bytes, hash } = await object(ref, rawRef, recorded);
    if (Number(row[`${prefix}_raw_size`]) !== bytes.length) throw Error("archive_size_mismatch");
    const text = decodeArticleRawText(bytes);
    if (inline !== null && inline !== text) throw Error("archive_inline_conflict");
    return { status: "archive_verified", ref, sha256: hash, ...compareText(text, expected, markers) };
  } catch (cause) { return { status: "archive_failed", ref, sha256: recorded ?? undefined, code: failure(cause) }; }
}

async function neurisArchive(row: Row, expected: string) {
  const artifacts: Record<string, Evidence> = {};
  const get = async (name: string, ref: string | null) => {
    if (!ref) throw Error(`missing_${name}_ref`);
    artifacts[name] = { status: "archive_failed", ref };
    const { bytes, hash } = await object(ref, neurisRef);
    artifacts[name] = { status: "archive_verified", ref, sha256: hash };
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  };
  try {
    const normalized = json(await get("normalized", s(row, "normalized_ref")));
    const identity = json(normalized.identity);
    const receipt = json(await get("receipt", s(normalized, "receiptRef")));
    const raw = json(await get("detail", s(receipt, "rawRef")));
    const { documentNumber, decisionDate, ecli: archivedEcli, dockets: rawDockets, documentType } = identity;
    if (typeof documentNumber !== "string" || typeof decisionDate !== "string" || typeof archivedEcli !== "string" ||
        !Array.isArray(rawDockets) || !rawDockets.length || rawDockets.some(d => typeof d !== "string") || typeof documentType !== "string")
      throw Error("neuris_archive_identity_conflict");
    const expectedIdentity: NeurisIdentity = { documentNumber, decisionDate, ecli: archivedEcli, dockets: rawDockets, documentType };
    const parsed = parseNeurisDetail(raw, expectedIdentity, true, receiptTextPolicy(receipt));
    const ecli = s(identity, "ecli")?.toLowerCase();
    const docketList = Array.isArray(identity.dockets) ? dockets(identity.dockets.join(" ")) : [];
    const official = json(receipt.officialSource);
    const officialText = official.state === "fetched" ? officialMainText(await get("official", s(official, "rawRef"))) : null;
    if (official.state === "fetched" && (!officialText || artifacts.official.sha256 !== official.sha256)) throw Error("official_archive_conflict");
    const officialMarkers = officialText ? inspectCourtText(officialText) : null;
    const date = s(identity, "decisionDate");
    const sameIdentity = ecli === s(row, "release_ecli") && date === s(row, "release_date") &&
      parsed.ecli === ecli && parsed.decisionDate === date && parsed.documentNumber === identity.documentNumber &&
      dockets(parsed.dockets.join(" ")).join("|") === docketList.join("|");
    const bodyHash = sha(expected);
    if (!sameIdentity || receipt.rawRef !== normalized.rawRef || normalized.receiptHash !== artifacts.receipt.sha256 ||
      (officialMarkers && (officialMarkers.ecli !== ecli || officialMarkers.headerDockets.join("|") !== docketList.join("|"))))
      throw Error("neuris_archive_identity_conflict");
    const archivedBody = s(normalized, "body");
    // Earlier short-form normalization receipts withheld the body. Rebuild only
    // the documented length/form exceptions and require the immutable claim hash.
    const shortForm = normalized.state === "needs_review" && archivedBody === null && normalized.bodySha256 == null &&
      (parsed.content === "short" || parsed.content === "order_only") && parsed.hasOfficialTenor &&
      Array.isArray(normalized.reviewReasons) && normalized.reviewReasons.length === 1 && normalized.reviewReasons[0] === parsed.content;
    const archivedBodyHash = archivedBody ? sha(archivedBody) : shortForm ? sha(parsed.body) : null;
    if (!archivedBodyHash || archivedBodyHash !== (shortForm ? row.approved_body_hash : normalized.bodySha256))
      throw Error("neuris_normalized_body_digest_conflict");
    return { status: "archive_verified", artifacts, ecli, date, dockets: docketList, bodyHash: archivedBodyHash,
      approvedBodyHash: row.approved_body_hash, publishedBodyMatch: archivedBodyHash === bodyHash, rebuiltShortForm: shortForm,
      sourceForm: parsed.content, officialMarkers, officialUnavailable: s(official, "reason") };
  } catch (cause) { return { status: "archive_failed", artifacts, code: failure(cause) }; }
}

async function crawlArchive(ref: string, textHash: string, canonicalUrl: string) {
  const keyHash = crawlRef.exec(ref)?.[1];
  if (!keyHash || !hex.test(textHash)) throw Error("invalid_crawl_archive_reference");
  const bytes = await getObject(ref);
  const payload = json(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const candidate = json(payload.candidate);
  const actualUrl = s(payload, "canonicalUrl");
  const expected = bverfgDecisionIdentity(canonicalUrl);
  const actual = actualUrl && isOfficialHost("de-bverfg", actualUrl) ? bverfgDecisionIdentity(actualUrl) : null;
  const text = s(payload, "text");
  const canonicalHash = await sha256Canonical(payload);
  if (!text || sha(text) !== textHash || (keyHash !== textHash && keyHash !== canonicalHash) || candidate.sourceKey !== "de-bverfg" ||
    !actual || !expected || actual.ecli !== expected.ecli) throw Error("crawl_archive_content_or_identity_conflict");
  const markers = inspectCourtText(text);
  if (markers.ecli !== actual.ecli.toLowerCase()) throw Error("crawl_archive_ecli_conflict");
  return { payload, text, evidence: { status: "archive_verified", ref, sha256: sha(bytes), textSha256: textHash, canonicalHash, markers } };
}

async function verifiedSupplement(pin: Inventory, row: Row) {
  const t = supplementTarget;
  if (pin.id !== t.articleId || pin.release_version !== t.versionId || pin.release_hash !== t.versionHash ||
    pin.generation_policy !== supplementPolicy || pin.generation_state !== "completed_verified" || pin.generation_version !== pin.version_id) return null;
  const [original] = await select<Row>(`SELECT v.* FROM article_content_versions_p3 v WHERE v.id IN (${exactIds([t.versionId])}) AND v.article_id IN (${exactIds([t.articleId])})`);
  if (!original) throw Error("sealed_original_version_missing");
  const receipt = await crawlArchive(t.archiveRef, t.officialBodyHash, t.officialUrl);
  const verified = await verifyNeurisDissentSupplementSnapshot({ cleaned_text: row.pub_body, summary_json: row.pub_summary,
    source_metadata: row.pub_metadata, source_key: "de-bverfg", canonical_url: row.pub_url, original_url: row.pub_original_url,
    original_published_at: row.pub_date, original_title: row.pub_title, slug: row.pub_slug, korean_title: row.pub_korean_title }, original);
  if (!verified || receipt.evidence.canonicalHash !== t.archiveHash || receipt.payload.fetchedAt !== t.archiveFetchedAt ||
    verified.appendix !== await extractVerifiedDissentAppendix(receipt.text)) throw Error("sealed_supplement_evidence_conflict");
  return { ...receipt.evidence, dissentHash: t.dissentHash, dissentParagraphs: 17, originalBodyHash: t.oldBodyHash };
}

function inspectSummary(value: string | null) {
  let obj: Row;
  try { obj = json(value); } catch { return { valid: false, flags: [], mentionsDissent: false }; }
  const summary = json(obj.summary);
  const narrative = [obj.koreanTitle, summary.coreSummary, summary.background, summary.caseStructure,
    summary.implications, summary.practicalNotes].flat().filter(x => typeof x === "string").join(" ");
  return { valid: typeof obj.koreanTitle === "string" && Object.keys(summary).length > 0,
    flags: Array.isArray(obj.riskFlags) ? obj.riskFlags.filter((f): f is string => typeof f === "string" && /^[a-z_]{1,80}$/u.test(f)) : [],
    mentionsDissent: /(?:반대|별개|소수|보충|개별|분리)\s*의견|Sondervotum|abweichende Meinung/iu.test(narrative) };
}

function textLength(value: string | null) { return value === null ? null : [...value].length; }

function storedDecisionDockets(metadata: Row) {
  return dockets([metadata.caseNumber, metadata.docketNumber,
    ...(Array.isArray(metadata.caseNumbers) ? metadata.caseNumbers : []), ...publishedGermanJoinedDockets("de-bverfg", metadata)].join(" "));
}

async function auditOne(pin: Inventory, row: Row, court: BoundedCourtReader | null) {
  const pub = s(row, "pub_body"), core = s(row, "core_body"), summary = s(row, "pub_summary"), coreSummary = s(row, "core_summary");
  if (row.article_id !== pin.id || pin.content_hash !== row.content_hash || row.core_updated !== pin.core_updated ||
      textLength(pub) !== pin.chars || textLength(core) !== pin.core_chars || textLength(s(row, "pub_raw")) !== pin.raw_chars ||
      textLength(s(row, "core_raw")) !== pin.core_raw_chars || textLength(summary) !== pin.summary_chars ||
      textLength(coreSummary) !== pin.core_summary_chars || (pub === core) !== !!pin.same_body || (summary === coreSummary) !== !!pin.same_summary)
    throw Error(`unstable_or_incomplete_record_${pin.id}`);
  let supplement: Awaited<ReturnType<typeof verifiedSupplement>> = null;
  let supplementError: string | null = null;
  if (pin.release_version && pin.release_version !== pin.version_id) {
    try { supplement = await verifiedSupplement(pin, row); } catch (cause) { supplementError = failure(cause); }
  }
  const sealed = !!pin.release_version && core === null && coreSummary === null;
  const releaseMatches = !!supplement || (pin.release_version === pin.version_id && pin.release_hash === pin.content_hash);
  const metadata = json(row.pub_metadata), coreMetadata = json(row.core_metadata);
  const url = s(row, "pub_url"), coreUrl = s(row, "core_url");
  const identity = url && isOfficialHost("de-bverfg", url) ? bverfgDecisionIdentity(url) : null;
  const date = s(row, "pub_date")?.slice(0, 10) ?? null;
  const publicEcli = s(metadata, "ecli")?.toLowerCase() ?? s(row, "release_ecli") ?? identity?.ecli.toLowerCase() ?? null;
  const storedDockets = storedDecisionDockets(metadata);
  const markers = inspectCourtText(pub ?? ""), coreMarkers = core !== null && core !== pub ? inspectCourtText(core) : null;
  const pubReview = inspectSummary(summary), coreReview = summary === coreSummary || sealed ? null : inspectSummary(coreSummary);
  const archive = await legacyArchive(row, "pub", pub ?? "", markers);
  const coreArchive = (row.core_ref !== row.pub_ref || (row.core_ref == null && row.core_raw !== row.pub_raw) || coreMarkers) && !sealed
    ? await legacyArchive(row, "core", core ?? "", coreMarkers ?? markers) : null;
  const neuris = pin.release_version ? await neurisArchive(row, pub ?? "") : null;
  let live: unknown = null;
  if (court) {
    const officialUrl = identity ? bverfgOfficialDecisionUrl(identity.ecli, identity.publishedAt.slice(0, 10)) :
      date ? bverfgOfficialDecisionUrl(publicEcli, date) : null;
    try {
      if (!officialUrl) throw Error("invalid_official_identity");
      const { html, ...proof } = await court.read(officialUrl);
      const main = officialMainText(html);
      if (!main) throw Error("unexpected_official_structure");
      const liveMarkers = inspectCourtText(main);
      live = { status: liveMarkers.ecli === publicEcli ? "fetched_identity_verified" : "fetched_identity_conflict",
        url: officialUrl, ...proof, ...compareText(main, pub ?? "", markers),
        sections: inspectOfficialSections(html), orderExact: !!liveMarkers.orderHash && liveMarkers.orderHash === markers.orderHash,
        coreSectionExact: !!liveMarkers.decisionHash && liveMarkers.decisionHash === (coreMarkers ?? markers).decisionHash };
    } catch (cause) { live = { status: "unavailable", url: officialUrl, code: failure(cause) }; }
  }
  const signals: string[] = [];
  const add = (condition: unknown, code: string) => { if (condition) signals.push(code); };
  add(!sealed && !pin.same_body, "core_public_body_drift");
  add(!sealed && !pin.same_summary, "core_public_summary_drift");
  add(pin.release_version && (!sealed || !releaseMatches), "unexpected_release_seal_or_version");
  add(pin.release_version && (pin.generation_state !== "completed_verified" || pin.generation_version !== pin.version_id), "release_generation_conflict");
  add(!pubReview.valid, "invalid_summary_shape");
  add(pubReview.flags.includes("source_text_incomplete"), "summary_incomplete_source_flag");
  add(markers.dissentAt.length && !pubReview.mentionsDissent, "summary_separate_opinion_not_explicit");
  add(pubReview.mentionsDissent && !markers.dissentAt.length && !pin.release_version, "summary_opinion_without_detected_heading");
  add(markers.footer && markers.ecli !== publicEcli, "public_body_ecli_conflict");
  add(identity && (identity.ecli.toLowerCase() !== publicEcli || identity.publishedAt.slice(0, 10) !== date), "public_url_identity_conflict");
  add(date && s(row, "core_date")?.slice(0, 10) !== date, "core_public_date_drift");
  add(url !== coreUrl, "core_public_url_drift");
  add(publicEcli && s(coreMetadata, "ecli") && s(coreMetadata, "ecli")?.toLowerCase() !== publicEcli, "core_public_ecli_drift");
  add(markers.headerDockets.length && storedDockets.some(d => !markers.headerDockets.includes(d)), "stored_docket_outside_header");
  add(markers.headerDockets.length && storedDockets.length && markers.headerDockets.some(d => !storedDockets.includes(d)), "stored_docket_set_partial");
  add(markers.headerDockets.length && markers.citationDockets.length && markers.headerDockets.join("|") !== markers.citationDockets.join("|"), "source_citation_header_docket_difference");
  add(archive.status.endsWith("verified") && archive.markers?.ecli && archive.markers.ecli !== publicEcli, "archive_ecli_conflict");
  add(archive.markers?.dissentAt.length && archive.sectionExact === false && !markers.dissentAt.length, "archived_opinion_heading_absent_in_public");
  add(archive.status.endsWith("verified") && !archive.cleanedExact && !archive.normalizedExact && !archive.sectionExact, "archive_render_requires_comparison");
  add(neuris?.status === "archive_verified" && neuris.approvedBodyHash !== (supplement?.originalBodyHash ?? sha(pub ?? "")), "approved_public_body_hash_difference");
  const archiveMatched = (archive.status.endsWith("verified") && (archive.cleanedExact || archive.normalizedExact || archive.sectionExact) &&
    archive.markers?.ecli === publicEcli && !!publicEcli) || (neuris?.status === "archive_verified" && (supplement ?
      neuris.bodyHash === supplement.originalBodyHash && neuris.approvedBodyHash === supplement.originalBodyHash :
      neuris.publishedBodyMatch && neuris.approvedBodyHash === sha(pub ?? "")));
  const high = signals.some(flag => /drift|conflict|incomplete_source|absent_in_public|approved_public|unexpected_release|invalid_summary/u.test(flag));
  return { id: pin.id, version: [pin.version_id, pin.revision, pin.content_hash], lane: pin.release_version ? "neuris" : "website",
    identity: { url, ecli: publicEcli, date, storedDockets, coreDate: s(row, "core_date"), coreEcli: s(coreMetadata, "ecli"), coreDockets: storedDecisionDockets(coreMetadata) },
    text: { chars: pin.chars, sha256: pub === null ? null : sha(pub), summarySha256: summary === null ? null : sha(summary), markers },
    core: { seal: sealed ? "intentional" : "ordinary", chars: pin.core_chars, sha256: core === null ? null : sha(core), summarySha256: coreSummary === null ? null : sha(coreSummary), markers: coreMarkers },
    summary: pubReview, coreSummary: coreReview, archive, coreArchive, neuris, live,
    ...(pin.release_version ? { release: { version: pin.release_version, generation: pin.generation, state: pin.generation_state,
      generationVersion: pin.generation_version, supplement, supplementError } } : {}),
    classification: archiveMatched ? "archive_verified" : archive.status === "archive_failed" || neuris?.status === "archive_failed" ? "archive_unavailable" :
      archive.status === "no_raw" && !neuris ? "missing_raw_evidence" : "needs_source_comparison",
    priority: high ? "high" : signals.length || markers.dissentAt.length ? "review" : "routine", signals };
}

async function details(pins: Inventory[]) {
  const versionIds = exactIds(pins.map(x => x.version_id));
  const rows = await select<Row>(`SELECT v.id,v.article_id,v.content_hash,a.updated_at core_updated,
    v.cleaned_text pub_body,a.cleaned_text core_body,v.summary_json pub_summary,a.summary_json core_summary,
    v.source_metadata pub_metadata,a.source_metadata core_metadata,v.canonical_url pub_url,a.canonical_url core_url,
    v.original_url pub_original_url,v.original_title pub_title,v.slug pub_slug,v.korean_title pub_korean_title,
    v.original_published_at pub_date,a.original_published_at core_date,v.raw_text pub_raw,a.raw_text core_raw,
    v.raw_text_storage_ref pub_ref,a.raw_text_storage_ref core_ref,v.raw_text_blob_hash pub_raw_hash,a.raw_text_blob_hash core_raw_hash,
    v.raw_text_blob_size pub_raw_size,a.raw_text_blob_size core_raw_size,
    n.ecli release_ecli,n.decision_date release_date,c.normalized_ref,c.body_sha256 approved_body_hash
    FROM article_content_versions_p3 v JOIN articles a ON a.id=v.article_id
    LEFT JOIN bverfg_neuris_promotions_v1 n ON n.article_id=a.id
    LEFT JOIN bverfg_neuris_ai_claims_v1 c ON c.article_id=a.id
    WHERE v.id IN (${versionIds}) AND a.id IN (${exactIds(pins.map(x => x.id))}) AND a.source_key='de-bverfg'`);
  if (rows.length !== pins.length) throw Error("d1_record_count_mismatch");
  return new Map(rows.map(row => [row.id, row]));
}

async function parallel<T, U>(items: T[], concurrency: number, fn: (item: T) => Promise<U>): Promise<U[]> {
  let cursor = 0;
  const result: U[] = [];
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      result[index] = await fn(items[index]);
    }
  }));
  return result;
}

type AuditRecord = Awaited<ReturnType<typeof auditOne>>;

// Editorial findings from reviewing the exact archived decision and current
// immutable version. Keep them bound to those inputs on every rerun.
const historicalMismatches = [
  { articleId: driftIds[1], versionId: "6fc42574-0e35-5feb-af7a-de26df431a8b",
    summarySha256: "232c8368e6a342f06e1d66ee50bb90cc4ebe9be55d9d1600957dab76a74514cb",
    archiveSha256: "7bf5c2d5fdfb945b5a8870738990b140e5a5e00d7b541c1f0367e990838a3b8b",
    finding: "public_summary_misstates_inadmissibility", anchors: ["operative_items_1_through_3", "reasons_74_75_157"] },
  { articleId: "e57b654b-b46b-4b5a-90db-18453e428d68", versionId: "09d95fcf-76f3-5b5f-a5de-715deb090d6f",
    summarySha256: "e641aa88b11e56a4f9c15d9d1f8ab7a42432466e2335be6d4510e74b722f77f7",
    archiveSha256: "3e491ac303d027065c17abef69f3d7e16d4df6a1be3ac32c384155f420cfd932",
    finding: "public_metadata_docket_differs_from_archived_header", anchors: ["decision_header", "ecli_footer"] },
];

async function stagedCrawlEvidence(records: AuditRecord[]) {
  const jobs = await select<{ id: string; result_ref: string; payload_ref: string; content_hash: string }>(
    `SELECT id,result_ref,payload_ref,content_hash FROM ingest_stage_jobs WHERE source_key='de-bverfg' AND stage='normalize'
    AND status='succeeded' AND payload_ref LIKE 'stages/ingest-crawl/de-bverfg/%' ORDER BY id LIMIT 101`, "worldcons_ingest");
  if (jobs.length > 100) throw Error("crawl_archive_inventory_exceeds_bound");
  const byArticle = new Map(records.map(record => [record.id, record]));
  return parallel(jobs.filter(job => byArticle.has(job.result_ref)), 4, async job => {
    const audit = byArticle.get(job.result_ref)!;
    try {
      const { evidence, text } = await crawlArchive(job.payload_ref, job.content_hash, audit.identity.url ?? "");
      return { articleId: audit.id, versionId: audit.version[0], jobId: job.id, ...evidence,
        cleanedExact: sha(text) === audit.text.sha256, sectionExact: !!evidence.markers.decisionHash &&
          evidence.markers.decisionHash === audit.text.markers.decisionHash };
    } catch (cause) { return { articleId: audit.id, versionId: audit.version[0], jobId: job.id, ref: job.payload_ref,
      textSha256: job.content_hash, status: "archive_failed", code: failure(cause), cleanedExact: false, sectionExact: false }; }
  });
}

async function main() {
  const args = process.argv.slice(2);
  const focus = args.includes("--drifts-only");
  const onlyIds = args.filter(arg => arg.startsWith("--only=")).map(arg => arg.slice(7));
  const liveIds = args.filter(arg => arg.startsWith("--live=")).map(arg => arg.slice(7));
  const output = args.find(arg => arg.startsWith("--out="))?.slice(6);
  const reuse = args.find(arg => arg.startsWith("--reuse="))?.slice(8);
  if (!args.includes("--remote") || !output || liveIds.length > 6 || new Set(liveIds).size !== liveIds.length ||
    onlyIds.length > 6 || (focus && onlyIds.length > 0) || new Set(onlyIds).size !== onlyIds.length ||
    (reuse && (focus || onlyIds.length || liveIds.length)) || [...liveIds, ...onlyIds].some(id => !uuid.test(id)) || args.some(arg =>
      !["--remote", "--drifts-only", `--out=${output}`, `--reuse=${reuse}`, ...liveIds.map(id => `--live=${id}`), ...onlyIds.map(id => `--only=${id}`)].includes(arg)))
    throw Error("Usage: tsx scripts/audit-germany-published-sources.ts --remote --out=<ledger.json> [--drifts-only | --only=<article-uuid> up to six] [--live=<article-uuid> up to six | --reuse=<full-audit-ledger.json>]");
  const capturedAt = new Date().toISOString();
  const subset = focus ? driftIds : onlyIds;
  const where = subset.length ? ` AND a.id IN (${exactIds(subset)})` : "";
  const query = inventorySql + where + " ORDER BY a.id LIMIT 1465";
  const pins = await select<Inventory>(query);
  if (pins.length !== (subset.length || 1464) || (!subset.length && pins.filter(p => p.release_version !== null).length !== 15) ||
    new Set(pins.map(p => p.id)).size !== pins.length || pins.some(p => !hex.test(p.content_hash)) || liveIds.some(id => !pins.some(p => p.id === id)))
    throw Error("published_cohort_changed");
  const court = new BoundedCourtReader();
  const result: AuditRecord[] = [];
  const prior = reuse ? JSON.parse(await readFile(reuse, "utf8")) as {
    schema: string; scope: string; capturedAt: string; completedAt: string; records: AuditRecord[]; liveIds: string[];
  } : null;
  const priorById = new Map(prior?.records.map(record => [record.id, record]));
  if (prior) {
    if (prior.schema !== "worldcons-germany-published-source-audit-v1" || prior.scope !== "published_germany_1464" ||
      priorById.size !== pins.length || prior.records.length !== pins.length) throw Error("invalid_prior_ledger");
    for (const pin of pins) {
      const record = priorById.get(pin.id);
      if (!record || JSON.stringify(record.version) !== JSON.stringify([pin.version_id, pin.revision, pin.content_hash]))
        throw Error(`prior_ledger_version_conflict_${pin.id}`);
      if (pin.release_version || driftIds.includes(pin.id)) continue;
      if (record.text.chars !== pin.chars || record.core.chars !== pin.core_chars ||
        (record.core.sha256 === record.text.sha256) !== !!pin.same_body ||
        (record.core.summarySha256 === record.text.summarySha256) !== !!pin.same_summary)
        throw Error(`prior_ledger_core_conflict_${pin.id}`);
      result.push(record);
    }
  }
  for (const id of [...new Set([...(subset.length ? subset : driftIds), ...liveIds])]) {
    const pin = pins.find(p => p.id === id);
    if (!pin) throw Error(`missing_priority_record_${id}`);
    const audited = await auditOne(pin, (await details([pin])).get(pin.version_id)!, liveIds.includes(id) ? court : null);
    const earlier = priorById.get(id);
    if (earlier?.live) {
      if (audited.text.sha256 !== earlier.text.sha256 || audited.text.summarySha256 !== earlier.text.summarySha256)
        throw Error(`prior_live_evidence_conflict_${id}`);
      audited.live = earlier.live;
    }
    result.push(audited);
    console.log(`Priority record ${id} audited`);
  }
  const batches: Inventory[][] = [];
  let total = 0;
  for (const p of pins.filter(p => !result.some(done => done.id === p.id))) {
    const size = (p.chars ?? 0) + (p.core_chars ?? 0) + (p.raw_chars ?? 0) + (p.core_raw_chars ?? 0) + (p.summary_chars ?? 0) + (p.core_summary_chars ?? 0);
    if (size > 2_000_000) throw Error(`record_exceeds_audit_read_bound_${p.id}`);
    if (!batches.length || batches.at(-1)!.length === 30 || total + size > 650_000) { batches.push([]); total = 0; }
    batches.at(-1)!.push(p);
    total += size;
  }
  let completed = result.length;
  for (const batch of await parallel(batches, 4, async batch => {
    const rows = await details(batch);
    const checked = await parallel(batch, 2, pin => auditOne(pin, rows.get(pin.version_id)!, null));
    completed += checked.length;
    console.log(`Audited ${completed}/${pins.length}`);
    return checked;
  })) result.push(...batch);
  const stageEvidence = await stagedCrawlEvidence(result);
  if (JSON.stringify(await select<Inventory>(query)) !== JSON.stringify(pins)) throw Error("published_cohort_changed_during_audit");
  result.sort((a, b) => a.id.localeCompare(b.id));
  const spanishProofs = await select<Row>(`SELECT g.policy_version,pr.state,count(*) n FROM e2e_generation_heads_v1 h
    JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id JOIN e2e_generation_progress_v1 pr ON pr.generation_id=g.generation_id
    WHERE g.policy_version IN ('worldcons.spain-published-summary-correction.v1','worldcons.spain-p3-3-snapshot-correction.v1',
    'worldcons.spain-p3-3-remaining-review.v1') GROUP BY 1,2 ORDER BY 1,2`);
  await writeFile(output, JSON.stringify({ schema: "worldcons-germany-published-source-audit-v1", capturedAt, completedAt: new Date().toISOString(),
    scope: focus ? "legacy_drifts" : onlyIds.length ? "exact_subset" : "published_germany_1464", liveIds: prior?.liveIds ?? liveIds,
    ...(prior ? { priorCapture: [prior.capturedAt, prior.completedAt] } : {}), spanishProofs, stageEvidence,
    confirmedMismatches: historicalMismatches.filter(finding => result.some(record => record.id === finding.articleId &&
      record.version[0] === finding.versionId && record.text.summarySha256 === finding.summarySha256 &&
      record.archive.status === "archive_verified" && record.archive.sha256 === finding.archiveSha256)),
    records: result }, null, 0) + "\n", { flag: "wx" });
  console.log(`Wrote ${result.length} records to ${output}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(cause => { console.error(failure(cause)); process.exitCode = 1; });
}
