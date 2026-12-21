import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";
import { e2eRows } from "../../../lib/cloudflare/e2e/generation-state";
import { sha256Canonical } from "../../../lib/cloudflare/e2e/contracts";
import { registerIngestStageJob } from "../../../lib/cloudflare/ingest-stages/repository";
import { caseNumberKey } from "../../../lib/search/case-number";
import { bverfgDecisionIdentity, bverfgOfficialDecisionUrl, isOfficialHost } from "../../../lib/ingest/official-source-verify";
import type { IngestStageHandlerContext, IngestStageHandlerOutcome } from "./ingest-stage-consumer";
import type { IngestStageRawBucket } from "./ingest-stage-handlers";
import { nativeStageCandidateId, parseNativeStageCandidate, type NativeStageCandidate } from "./native-crawler";
import {
  createNeurisBverfgClient, isNeurisOrigin, NEURIS_POLICY, NeurisRequestError, neurisDetailUrl,
  NEURIS_MAX_BYTES, neurisDocketKey, normalizeNeurisEcli, parseNeurisDetail, validNeurisDate, type NeurisIdentity,
} from "./neuris-bverfg";
import { compareNeurisOfficialSource, NEURIS_OFFICIAL_HTML_MAX_BYTES, NEURIS_OFFICIAL_POLICY } from "./neuris-source-integrity";
import { NEURIS_TEXT_POLICY, receiptTextPolicy, type NeurisTextPolicy } from "./neuris-text";

export const BVERFG_SOURCE = "de-bverfg";
export const SHADOW_DISCOVERY_PREFIX = "scheduled-neuris-shadow:de-bverfg:";
export const NEURIS_PROCESSING_POLICY = "bverfg-neuris-normalize-private-v1";
export const NEURIS_ARCHIVE_RECHECK = "bverfg-neuris-archive-recheck-v1";
export const isNeurisNormalization = (value:string) =>
  value === NEURIS_PROCESSING_POLICY || value === NEURIS_ARCHIVE_RECHECK;
const RECEIPT_PREFIX = `stages/private-neuris/${NEURIS_POLICY}/receipt/`;
const NORMALIZED_PREFIX = `stages/private-neuris/${NEURIS_PROCESSING_POLICY}/`;
const OFFICIAL_PREFIX = "stages/private-neuris/" + NEURIS_OFFICIAL_POLICY + "/html/";
const OFFICIAL_UNAVAILABLE_REASONS = ["official_identity_unsupported", "official_robots_disallowed", "official_source_unavailable",
  "official_identity_conflict"] as const;
type OfficialReceipt = { policy: typeof NEURIS_OFFICIAL_POLICY } & (
  { state: "unavailable"; reason: typeof OFFICIAL_UNAVAILABLE_REASONS[number] } |
  { state: "fetched"; url: string; rawRef: string; sha256: string });
type Client = ReturnType<typeof createNeurisBverfgClient>;

export async function sha256Bytes(bytes: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function archiveNeuris(bucket: IngestStageRawBucket, kind: "page" | "detail" | "manifest" | "receipt" | "normalized", data: unknown) {
  const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(JSON.stringify(data));
  const hash = await sha256Bytes(bytes.buffer);
  const prefix = kind === "normalized" ? NORMALIZED_PREFIX : `stages/private-neuris/${NEURIS_POLICY}/${kind}/`;
  const ref = `${prefix}${hash}.json`;
  await bucket.put(ref, bytes, { httpMetadata: { contentType: "application/json" } });
  return ref;
}

export function neurisReceiptHash(ref: string) {
  const tail = ref.slice(RECEIPT_PREFIX.length);
  return ref.startsWith(RECEIPT_PREFIX) && /^[a-f0-9]{64}\.json$/.test(tail) ? tail.slice(0, -5) : null;
}

async function readNeurisBytes(bucket: IngestStageRawBucket, ref: string, limit: number, digest?: string) {
  const object = await bucket.get(ref);
  if (!object) throw Error("neuris.archive_missing");
  if ("size" in object && typeof object.size === "number" && object.size > limit) throw Error("neuris.invalid_archive_digest");
  const bytes = await object.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > limit || (digest && await sha256Bytes(bytes) !== digest)) {
    throw Error("neuris.invalid_archive_digest");
  }
  return bytes;
}

async function readNeurisJson(bucket: IngestStageRawBucket, ref: string, digest?: string) {
  const bytes = await readNeurisBytes(bucket, ref, NEURIS_MAX_BYTES, digest);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw Error("neuris.invalid_archive_json");
  }
}

async function verifyOfficialReceipt(bucket: IngestStageRawBucket, identity: NeurisIdentity, api: Record<string, unknown>,
  value: unknown, textPolicy: NeurisTextPolicy) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("neuris.invalid_official_receipt");
  const proof = value as OfficialReceipt;
  if (proof.policy !== NEURIS_OFFICIAL_POLICY) throw Error("neuris.invalid_official_receipt");
  if (proof.state === "unavailable" && OFFICIAL_UNAVAILABLE_REASONS.includes(proof.reason)) {
    return { evidence: { ...proof, comparison: "unavailable" as const }, reviewReason: proof.reason, body: null };
  }
  if (proof.state !== "fetched" || typeof proof.url !== "string" || proof.url !== bverfgOfficialDecisionUrl(identity.ecli, identity.decisionDate) ||
      typeof proof.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(proof.sha256) ||
      proof.rawRef !== OFFICIAL_PREFIX + proof.sha256 + ".html") throw Error("neuris.invalid_official_receipt");
  const bytes = await readNeurisBytes(bucket, proof.rawRef, NEURIS_OFFICIAL_HTML_MAX_BYTES, proof.sha256);
  let html: string;
  try {
    html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { evidence: { ...proof, comparison: "rejected" as const, reason: "official_encoding" }, reviewReason: "official_encoding", body: null };
  }
  const checked = compareNeurisOfficialSource(identity, api, { url: proof.url, html }, textPolicy);
  if (checked.state === "rejected") {
    return { evidence: { ...proof, comparison: checked.state, reason: checked.reason }, reviewReason: checked.reason, body: null };
  }
  return {
    evidence: {
      ...proof, comparison: checked.state, dissentParagraphs: checked.dissentParagraphs,
      ...(checked.appendix ? { appendixSha256: await sha256Bytes(new TextEncoder().encode(checked.appendix).buffer) } : {}),
    },
    // Keep the verified HTML in memory only. Never add it to the archived lineage.
    verifiedHtml: checked.state === "equal" ? html : null,
    reviewReason: null, body: [checked.body, checked.appendix].filter(Boolean).join("\n\n"),
  };
}

// Historical receipts and the atomic crawl -> normalize transition use the same
// key. A crash before dispatch leaves an ordinary pending normalize job.
export async function registerArchivedNeurisNormalization(db: D1RuntimeDatabase, now: string) {
  const [crawl] = await e2eRows(db, `SELECT c.article_id,c.result_ref
    FROM ingest_stage_jobs c WHERE c.stage='crawl' AND c.source_key=? AND c.status='succeeded'
      AND instr(c.result_ref,?)=1 AND length(c.result_ref)=? AND substr(c.result_ref,-5)='.json'
      AND substr(c.result_ref,?,64) NOT GLOB '*[^0-9a-f]*'
      AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs n WHERE n.stage='normalize'
        AND n.article_id=c.article_id AND n.source_version=? AND n.payload_ref=c.result_ref)
    ORDER BY c.completed_at,c.id LIMIT 1`, BVERFG_SOURCE, RECEIPT_PREFIX,
    RECEIPT_PREFIX.length + 69, RECEIPT_PREFIX.length + 1, NEURIS_PROCESSING_POLICY);
  if (!crawl) return;
  const payloadRef = String(crawl.result_ref);
  const contentHash = neurisReceiptHash(payloadRef);
  if (!contentHash) throw Error("neuris.invalid_receipt_ref");
  await registerIngestStageJob(db, {
    stage: "normalize", sourceKey: BVERFG_SOURCE, articleId: String(crawl.article_id),
    sourceVersion: NEURIS_PROCESSING_POLICY, payloadRef, contentHash, now,
  });
}

export async function normalizeArchivedNeuris(context: IngestStageHandlerContext, bucket: IngestStageRawBucket) {
  const { lineage, body, bodySha256, reviewReasons: sourceReviewReasons } = await verifyArchivedNeuris(context, bucket);
  const core = compareNeurisCore(lineage.identity, await readBverfgCoreIdentities(context.coreDb));
  const reviewReasons = [...sourceReviewReasons, ...(core.status === "review" ? ["core_identity_conflict"] : [])];
  const state = reviewReasons.length ? "needs_review" : core.status === "existing" ? "existing_owner" : "held_for_approval";
  return archiveNeuris(bucket, "normalized", {
    ...lineage, core, reviewReasons, state, collectionPublishable: false,
    ...(state === "held_for_approval" ? { collectionState: "source_text_ready", body, bodySha256 } : {}),
  });
}

export async function readNeurisNormalized(bucket: IngestStageRawBucket, ref: string) {
  const tail = ref.slice(NORMALIZED_PREFIX.length);
  if (!ref.startsWith(NORMALIZED_PREFIX) || !/^[a-f0-9]{64}\.json$/.test(tail)) throw Error("neuris.invalid_normalized_ref");
  return readNeurisJson(bucket, ref, tail.slice(0, -5));
}

export async function readNeurisAcquisitionArtifact(bucket: IngestStageRawBucket, kind: "manifest" | "page", ref: string) {
  const prefix = `stages/private-neuris/${NEURIS_POLICY}/${kind}/`;
  const tail = ref.slice(prefix.length);
  if (!ref.startsWith(prefix) || !/^[a-f0-9]{64}\.json$/.test(tail)) throw Error("neuris.invalid_discovery_artifact_ref");
  return readNeurisJson(bucket, ref, tail.slice(0,-5));
}

export async function verifyArchivedNeuris(
  { job, ingestDb }: Pick<IngestStageHandlerContext, "job" | "ingestDb">,
  bucket: IngestStageRawBucket,
) {
  const receiptRef = job.payload_ref ?? "";
  const receiptHash = neurisReceiptHash(receiptRef);
  if (job.source_key !== BVERFG_SOURCE || !isNeurisNormalization(job.source_version) || !receiptHash || receiptHash !== job.content_hash) {
    throw Error("neuris.invalid_normalization_job");
  }
  const [crawl] = await e2eRows(ingestDb, `SELECT id,payload_ref,content_hash FROM ingest_stage_jobs
    WHERE stage='crawl' AND status='succeeded' AND source_key=? AND article_id=? AND result_ref=?
    ORDER BY completed_at,id LIMIT 1`, BVERFG_SOURCE, job.article_id, receiptRef);
  if (!crawl) throw Error("neuris.invalid_receipt_lineage");
  const pinned = await readNeurisJson(bucket, String(crawl.payload_ref));
  const candidate = parseNativeStageCandidate(pinned);
  const identity = candidate && stageNeurisIdentity(candidate);
  const conflicts = candidate?.metadata.neurisInventoryConflicts;
  if (!candidate || !identity || !Array.isArray(conflicts) || conflicts.some(v => typeof v !== "string")
      || await sha256Canonical(pinned) !== crawl.content_hash
      || crawl.payload_ref !== `stages/ingest-discovery/${BVERFG_SOURCE}/${crawl.content_hash}.json`
      || await nativeStageCandidateId(BVERFG_SOURCE, candidate.url) !== job.article_id
      || candidate.publishedAt !== identity.decisionDate + "T00:00:00.000Z") {
    throw Error("neuris.invalid_pinned_candidate");
  }
  const receipt = await readNeurisJson(bucket, receiptRef, receiptHash) as Partial<{
    schema: string; identity: unknown; url: string; rawRef: string; approval: string;
    inventoryConflicts: unknown; identityVerified: boolean; content: string; bodyLength: number; textPolicy: unknown;
    officialSource: unknown;
    core: { status?: unknown };
  }> | null;
  const detailPrefix = `stages/private-neuris/${NEURIS_POLICY}/detail/`;
  const detailTail = typeof receipt?.rawRef === "string" ? receipt.rawRef.slice(detailPrefix.length) : null;
  if (!receipt || receipt.schema !== NEURIS_POLICY || receipt.approval !== "required"
      || receipt.url !== candidate.url || typeof receipt.rawRef !== "string" || !receipt.rawRef.startsWith(detailPrefix)
      || !detailTail || !/^[a-f0-9]{64}\.json$/.test(detailTail) || !receipt.identity || !Array.isArray(receipt.inventoryConflicts)
      || await sha256Canonical(receipt.identity) !== await sha256Canonical(identity)
      || await sha256Canonical(receipt.inventoryConflicts) !== await sha256Canonical(conflicts)) {
    throw Error("neuris.invalid_receipt_identity");
  }
  const raw = await readNeurisJson(bucket, receipt.rawRef, detailTail.slice(0, -5));
  const textPolicy = receiptTextPolicy(receipt);
  const acquired = parseNeurisDetail(raw, identity, false, textPolicy);
  if (acquired.identityVerified !== receipt.identityVerified || acquired.content !== receipt.content || acquired.body.length !== receipt.bodyLength) {
    throw Error("neuris.invalid_receipt_content");
  }
  const normalized = parseNeurisDetail(raw, identity, true, textPolicy);
  // The original v1 receipts are immutable and predate the separate court proof.
  const official = Object.hasOwn(receipt, "officialSource")
    ? await verifyOfficialReceipt(bucket, identity, raw as Record<string, unknown>, receipt.officialSource, textPolicy) : null;
  const body = official?.body ?? normalized.body;
  const reviewReasons = [
    ...(!normalized.identityVerified ? ["missing_ecli"] : []),
    ...(identity.dockets.some(docket => !/^[12] Bv[A-Za-z]+ [1-9]\d{0,6}\/(?:\d{2}|\d{4})(?:\s*-\s*Vz [1-9]\d{0,6}\/\d{2})?$/iu.test(docket))
      ? ["unrecognized_docket"] : []),
    ...(!["Urteil", "Beschluss", "Einstweilige Anordnung", "Ablehnung einstweilige Anordnung",
      "Kammerbeschluss", "Stattgebender Kammerbeschluss", "Gegenstandswertfestsetzung im verfassungsgerichtlichen Verfahren",
      "Beschwerdekammerbeschluss", "Nichtannahmebeschluss"].includes(identity.documentType) ? ["document_type"] : []),
    ...(normalized.content !== "body" ? [normalized.content] : []),
    ...(conflicts.length > 0 ? ["inventory_conflict"] : []),
    ...(official?.reviewReason ? [official.reviewReason] : []),
  ];
  return {
    lineage: {
      schema: NEURIS_PROCESSING_POLICY, acquisitionPolicy: NEURIS_POLICY, sourceKey: BVERFG_SOURCE,
      ...(job.source_version === NEURIS_ARCHIVE_RECHECK ? {archiveRecheck: NEURIS_ARCHIVE_RECHECK} : {}),
      ...(textPolicy === NEURIS_TEXT_POLICY ? { textPolicy } : {}),
      canonicalUrl: candidate.url, originalPublishedAt: identity.decisionDate, identity,
      receiptRef, receiptHash, rawRef: receipt.rawRef, crawlJobId: String(crawl.id),
      ...(official ? { officialSource: official.evidence } : {}),
    },
    receiptCoreStatus: receipt.core?.status, receiptCoreArticleIds: (receipt.core as { articleIds?: unknown } | undefined)?.articleIds,
    rawDetail: raw, reviewReasons, body,
    verifiedHtml: official && "verifiedHtml" in official ? official.verifiedHtml : null,
    shortForm: normalized.hasOfficialTenor && (normalized.content === "short" || normalized.content === "order_only")
      ? normalized.content : null,
    bodySha256: await sha256Bytes(new TextEncoder().encode(body).buffer),
  };
}

type CoreIdentity = {
  id: string;
  date: string | null;
  ecli: string | null;
  ecliAliases: string[];
  providerUrl: string | undefined;
  docketKeys: Set<string>;
  type?: string;
};

export async function readBverfgCoreIdentities(db: D1RuntimeDatabase): Promise<CoreIdentity[]> {
  // Project just the identity fields. Omit legacy body/translation and potentially
  // large provenance objects from the read. Fail closed if the bound is reached.
  const rows = await e2eRows(db, `SELECT id,canonical_url,original_url,original_published_at,case_key,
    CASE WHEN json_valid(source_metadata) THEN json_object(
      'ecli', json_extract(source_metadata,'$.ecli'),
      'caseNumber', json_extract(source_metadata,'$.caseNumber'),
      'case_number', json_extract(source_metadata,'$.case_number'),
      'docketNumber', json_extract(source_metadata,'$.docketNumber'),
      'docket', json_extract(source_metadata,'$.docket'),
      'docket_number', json_extract(source_metadata,'$.docket_number'),
      'decisionNumber', json_extract(source_metadata,'$.decisionNumber'),
      'resolutionNumber', json_extract(source_metadata,'$.resolutionNumber'),
      'fileNumbers', json_extract(source_metadata,'$.fileNumbers'),
      'dockets', json_extract(source_metadata,'$.dockets'),
      'inventoryEcli', json_extract(source_metadata,'$.sourceInventory.ecli'),
      'inventoryCase', json_extract(source_metadata,'$.sourceInventory.caseNumber'),
      'catalogEcli', json_extract(source_metadata,'$.case.ecli'),
      'catalogCase', json_extract(source_metadata,'$.case.caseNumber'),
      'catalogDockets', json_extract(source_metadata,'$.case.dockets'),
      'verified', json_extract(source_metadata,'$.collection.sourceUrlVerified'),
      'authority', json_extract(source_metadata,'$.officialIdentityVerification'),
      'type', json_extract(source_metadata,'$.documentType')
    ) END AS identity_metadata,
    (SELECT json_group_array(json_object('type',ci.identifier_type,'value',ci.normalized_value,'raw',ci.raw_value))
      FROM case_identifiers_v1 ci WHERE ci.article_id=a.id AND ci.source_key='de-bverfg'
      AND ci.identifier_type IN ('ecli','docket','case_key')) AS catalog_identifiers
    FROM articles a WHERE source_key=? LIMIT 10001`, BVERFG_SOURCE);
  if (rows.length > 10_000) throw Error("neuris.core_identity_budget_exceeded");
  return rows.map(row => {
    const metadata = typeof row.identity_metadata === "string" ? JSON.parse(row.identity_metadata) : {};
    const urls = [row.canonical_url, row.original_url].filter((v): v is string => typeof v === "string");
    const verifiedUrls = metadata.verified === 1 || metadata.authority === "bverfg-ecli-exact-v1"
      ? urls.filter(url => isOfficialHost(BVERFG_SOURCE, url)).map(bverfgDecisionIdentity) : [];
    const storedDate = typeof row.original_published_at === "string" ? row.original_published_at.slice(0, 10) : null;
    const catalog = JSON.parse(String(row.catalog_identifiers ?? "[]")) as { type: string; value: string; raw: string }[];
    const ecliValues = [metadata.ecli, metadata.inventoryEcli, metadata.catalogEcli, ...verifiedUrls.map(url => url?.ecli),
      ...catalog.filter(item => item.type === "ecli").flatMap(item => [item.value, item.raw])];
    const rawEcli = ecliValues.find(value => typeof value === "string" && value);
    const embedded = typeof rawEcli === "string" ? /:[a-z]{2}(20\d{2})(\d{2})(\d{2})\./i.exec(rawEcli) : null;
    const ecliDate = embedded ? embedded.slice(1).join("-") : null;
    const date = validNeurisDate(storedDate) ? storedDate : validNeurisDate(ecliDate) ? ecliDate : null;
    const docketKeys = new Set<string>();
    for (const value of [metadata.caseNumber, metadata.case_number, metadata.docketNumber, metadata.docket,
      metadata.docket_number, metadata.decisionNumber, metadata.resolutionNumber, metadata.inventoryCase, metadata.catalogCase,
      ...(Array.isArray(metadata.fileNumbers) ? metadata.fileNumbers : []),
      ...(Array.isArray(metadata.dockets) ? metadata.dockets : []),
      ...(Array.isArray(metadata.catalogDockets) ? metadata.catalogDockets : []),
      ...catalog.filter(item => item.type !== "ecli").flatMap(item => [item.value, item.raw])]) {
      if (typeof value !== "string") continue;
      docketKeys.add(neurisDocketKey(value));
      const key = caseNumberKey(BVERFG_SOURCE, value);
      if (key) docketKeys.add(key);
    }
    if (typeof row.case_key === "string") docketKeys.add(row.case_key.toLowerCase());
    for (const url of urls.filter(url => isOfficialHost(BVERFG_SOURCE, url))) {
      const key = caseNumberKey(BVERFG_SOURCE, url);
      if (key) docketKeys.add(key);
    }
    const ecliAliases = [...new Set<string>(ecliValues.flatMap(value => {
      if (typeof value !== "string") return [];
      const embeddedDate = /:[a-z]{2}(20\d{2})(\d{2})(\d{2})\./i.exec(value)?.slice(1).join("-");
      const normalized = embeddedDate && normalizeNeurisEcli(value, embeddedDate);
      return normalized ? [normalized] : [];
    }))];
    return {
      id: String(row.id), date, ecli: validNeurisDate(ecliDate) ? normalizeNeurisEcli(rawEcli, ecliDate) : null,
      ecliAliases,
      providerUrl: urls.find(isNeurisOrigin), docketKeys, type: typeof metadata.type === "string" ? metadata.type : undefined,
    };
  });
}

export function neurisIdentityDocketKeys(dockets: string[]) {
  return dockets.flatMap(docket => [neurisDocketKey(docket), caseNumberKey(BVERFG_SOURCE, docket)])
    .filter((key): key is string => !!key);
}

export function compareNeurisCore(row: NeurisIdentity, core: CoreIdentity[]) {
  const docketKeys = neurisIdentityDocketKeys(row.dockets);
  const related = core.filter(article => (row.ecli && article.ecliAliases.includes(row.ecli))
    || article.providerUrl === neurisDetailUrl(row.documentNumber)
    || (article.date === row.decisionDate && docketKeys.some(key => article.docketKeys.has(key))));
  const exact = related.filter(article => row.ecli && article.ecli === row.ecli && article.ecliAliases.length === 1 && article.date === row.decisionDate
    && (!article.docketKeys.size || docketKeys.some(key => article.docketKeys.has(key)))
    && (!article.type || article.type === row.documentType)
    && (!article.providerUrl || article.providerUrl === neurisDetailUrl(row.documentNumber)));
  const status = !row.ecli || related.length > 1 || (related.length > 0 && exact.length !== 1)
    ? "review" : exact.length === 1 ? "existing" : "additional_candidate";
  return { status, articleIds: related.map(article => article.id).sort() };
}

export function compareNeurisInventory(row: NeurisIdentity, inventory: NeurisIdentity[]) {
  const dockets = neurisIdentityDocketKeys(row.dockets);
  return inventory.filter(other => other.documentNumber !== row.documentNumber &&
    ((row.ecli && other.ecli === row.ecli) ||
      (other.decisionDate === row.decisionDate && dockets.some(key => neurisIdentityDocketKeys(other.dockets).includes(key)))))
    .map(other => other.documentNumber);
}

export function neurisStageCandidate(row: NeurisIdentity, inventoryConflicts: string[]): NativeStageCandidate {
  return {
    sourceKey: BVERFG_SOURCE, url: neurisDetailUrl(row.documentNumber),
    title: row.dockets.join("; "),
    publishedAt: row.decisionDate + "T00:00:00.000Z",
    contentType: row.documentType === "Einstweilige Anordnung" ? "order" : "decision",
    metadata: { neurisPolicy: NEURIS_POLICY, neurisIdentity: row, neurisInventoryConflicts: inventoryConflicts },
  };
}

export function isNeurisCandidate(candidate: NativeStageCandidate) {
  return candidate.metadata.neurisPolicy !== undefined || isNeurisOrigin(candidate.url);
}

export function neurisFailure(error: unknown): IngestStageHandlerOutcome {
  const message = error instanceof Error ? error.message : "neuris.unavailable";
  const code = message.startsWith("neuris.") ? message : "neuris.processing_failed";
  if (error instanceof NeurisRequestError && error.retryAt !== undefined) {
    return { status: "retry", errorCode: code, retryNotBefore: error.retryAt,
      ...(error.detailDigest ? {errorSummary:"neuris-detail-v1:" + error.detailDigest} : {}) };
  }
  return {
    status: /^(neuris\.(?:(?:api_search|api_detail|court_html|court_robots)_)?http_|neuris\.(?:invalid|wrong|detail_identity|provisional|unexpected))/.test(code) ? "blocked" : "retry",
    errorCode: code,
  };
}

// Only retry the unfinished court step. Never substitute API text for court evidence.
export async function resumeNeurisDetail(bucket:IngestStageRawBucket, expected:NeurisIdentity,
  job:Pick<IngestStageHandlerContext["job"],"source_version"|"last_error_code"|"last_error_summary">) {
  const digest = job.source_version==="discovery-snapshot-v1:f751b1564abcb0b34ffc36920a4f68f0fa38afa2d6685ea3f3de2b6082c4239f:tls-525:0655211c-55bf-4640-bf3c-cfe3459e7feb"
    && expected.documentNumber==="KVRE467592601"
    ? "ad667ff1c49596349f40cc51ed43e4df170b3abebec6a3dd7f9d23b6dc577b46"
    : /^neuris\.court_(?:html|robots)_(?:http_\d{3}|transport|timeout)$/.test(job.last_error_code??"")
      ? /^neuris-detail-v1:([0-9a-f]{64})$/.exec(job.last_error_summary??"")?.[1] : undefined;
  if (!digest) return;
  const rawRef="stages/private-neuris/"+NEURIS_POLICY+"/detail/"+digest+".json";
  const raw=await readNeurisJson(bucket,rawRef,digest);
  return {rawRef,document:parseNeurisDetail(raw,expected)};
}

export async function acquireNeurisEvidence(client: Client, bucket: IngestStageRawBucket, db: D1RuntimeDatabase,
  expected: NeurisIdentity, inventoryConflicts: string[], mode: "primary" | "shadow", job?:IngestStageHandlerContext["job"]) {
  let saved=job && mode==="primary" ? await resumeNeurisDetail(bucket,expected,job) : undefined;
  if (!saved) {
    const detail=await client.detail(expected);
    saved={rawRef:await archiveNeuris(bucket,"detail",detail.bytes),document:detail.document};
  }
  const {rawRef,document}=saved;
  const acquiredOfficial = mode === "primary"
    ? inventoryConflicts.length ? { state: "unavailable", reason: "official_identity_conflict" } as const
      : await client.official(expected).catch((error:unknown)=>{
        if (error instanceof NeurisRequestError && error.message.startsWith("neuris.court_"))
          error.detailDigest=rawRef.slice(-69,-5);
        throw error;
      })
    : null;
  let officialSource: OfficialReceipt | undefined;
  if (acquiredOfficial?.state === "fetched") {
    const rawBytes = new Uint8Array(acquiredOfficial.bytes);
    const sha256 = await sha256Bytes(rawBytes.buffer);
    const officialRef = OFFICIAL_PREFIX + sha256 + ".html";
    await bucket.put(officialRef, rawBytes, { httpMetadata: { contentType: "text/html" } });
    officialSource = { policy: NEURIS_OFFICIAL_POLICY, state: "fetched", url: acquiredOfficial.url, rawRef: officialRef, sha256 };
  } else if (acquiredOfficial) {
    officialSource = { policy: NEURIS_OFFICIAL_POLICY, ...acquiredOfficial };
  }
  // Recheck the live Core immediately before writing the private receipt.
  const core = compareNeurisCore(expected, await readBverfgCoreIdentities(db));
  const receipt = {
    schema: NEURIS_POLICY, identity: expected, url: neurisDetailUrl(expected.documentNumber), rawRef,
    core, inventoryConflicts, identityVerified: document.identityVerified, content: document.content,
    textPolicy: NEURIS_TEXT_POLICY, bodyLength: document.body.length, approval: "required",
    ...(officialSource ? { officialSource } : {}),
    reviewRequired: !document.identityVerified || core.status === "review" || inventoryConflicts.length > 0 ||
      document.content !== "body" || officialSource?.state === "unavailable",
  };
  return archiveNeuris(bucket, "receipt", receipt);
}

export function stageNeurisIdentity(candidate: NativeStageCandidate): NeurisIdentity | null {
  const row = candidate.metadata.neurisIdentity as NeurisIdentity | undefined;
  if (candidate.sourceKey !== BVERFG_SOURCE || candidate.metadata.neurisPolicy !== NEURIS_POLICY || !row
      || typeof row.documentNumber !== "string" || !validNeurisDate(row.decisionDate)
      || (row.ecli !== null && (!row.ecli || normalizeNeurisEcli(row.ecli, row.decisionDate) !== row.ecli))
      || !Array.isArray(row.dockets) || !row.dockets.length || row.dockets.some(value => typeof value !== "string" || !value)
      || typeof row.documentType !== "string" || !row.documentType) return null;
  try { return candidate.url === neurisDetailUrl(row.documentNumber) ? row : null; }
  catch { return null; }
}
