import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";
import { e2eRows } from "../../../lib/cloudflare/e2e/generation-state";
import { authoritativeCaseMetadata, caseNumberKey } from "../../../lib/search/case-number";
import { bverfgDecisionIdentity, isOfficialHost } from "../../../lib/ingest/official-source-verify";
import type { IngestStageHandlerOutcome } from "./ingest-stage-consumer";
import type { IngestStageRawBucket } from "./ingest-stage-handlers";
import type { NativeStageCandidate } from "./native-crawler";
import {
  createNeurisBverfgClient, isNeurisOrigin, NEURIS_POLICY, NeurisRequestError, neurisDetailUrl,
  neurisDocketKey, normalizeNeurisEcli, validNeurisDate, type NeurisIdentity,
} from "./neuris-bverfg";

export const BVERFG_SOURCE = "de-bverfg";
export const SHADOW_DISCOVERY_PREFIX = "scheduled-neuris-shadow:de-bverfg:";
type Client = ReturnType<typeof createNeurisBverfgClient>;

export async function archiveNeuris(bucket: IngestStageRawBucket, kind: "page" | "detail" | "manifest" | "receipt", data: unknown) {
  const bytes = data instanceof Uint8Array ? data : new TextEncoder().encode(JSON.stringify(data));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  const ref = `stages/private-neuris/${NEURIS_POLICY}/${kind}/${hash}.json`;
  await bucket.put(ref, bytes, { httpMetadata: { contentType: "application/json" } });
  return ref;
}

type CoreIdentity = {
  id: string;
  date: string | null;
  ecli: string | null;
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
      'verified', json_extract(source_metadata,'$.collection.sourceUrlVerified'),
      'authority', json_extract(source_metadata,'$.officialIdentityVerification'),
      'type', json_extract(source_metadata,'$.documentType')
    ) END AS identity_metadata
    FROM articles WHERE source_key=? LIMIT 10001`, BVERFG_SOURCE);
  if (rows.length > 10_000) throw Error("neuris.core_identity_budget_exceeded");
  return rows.map(row => {
    const metadata = typeof row.identity_metadata === "string" ? JSON.parse(row.identity_metadata) : {};
    const urls = [row.canonical_url, row.original_url].filter((v): v is string => typeof v === "string");
    const verifiedUrl = metadata.verified === 1 || metadata.authority === "bverfg-ecli-exact-v1"
      ? urls.filter(url => isOfficialHost(BVERFG_SOURCE, url)).map(bverfgDecisionIdentity).find(Boolean) : null;
    const storedDate = typeof row.original_published_at === "string" ? row.original_published_at.slice(0, 10) : null;
    const rawEcli = metadata.ecli || metadata.inventoryEcli || verifiedUrl?.ecli;
    const embedded = typeof rawEcli === "string" ? /:[a-z]{2}(20\d{2})(\d{2})(\d{2})\./i.exec(rawEcli) : null;
    const ecliDate = embedded ? embedded.slice(1).join("-") : null;
    const date = validNeurisDate(storedDate) ? storedDate : validNeurisDate(ecliDate) ? ecliDate : null;
    const docketKeys = new Set<string>();
    for (const value of [metadata.caseNumber, metadata.case_number, metadata.docketNumber, metadata.docket,
      metadata.docket_number, metadata.decisionNumber, metadata.resolutionNumber, metadata.inventoryCase,
      ...(Array.isArray(metadata.fileNumbers) ? metadata.fileNumbers : []),
      ...(Array.isArray(metadata.dockets) ? metadata.dockets : [])]) {
      if (typeof value === "string") docketKeys.add(neurisDocketKey(value));
    }
    const canonical = authoritativeCaseMetadata(BVERFG_SOURCE, metadata)?.caseKey;
    if (canonical) docketKeys.add(canonical);
    if (typeof row.case_key === "string") docketKeys.add(row.case_key.toLowerCase());
    for (const url of urls.filter(url => isOfficialHost(BVERFG_SOURCE, url))) {
      const key = caseNumberKey(BVERFG_SOURCE, url);
      if (key) docketKeys.add(key);
    }
    return {
      id: String(row.id), date, ecli: validNeurisDate(ecliDate) ? normalizeNeurisEcli(rawEcli, ecliDate) : null,
      providerUrl: urls.find(isNeurisOrigin), docketKeys, type: typeof metadata.type === "string" ? metadata.type : undefined,
    };
  });
}

function keysFor(dockets: string[]) {
  return dockets.flatMap(docket => [neurisDocketKey(docket), caseNumberKey(BVERFG_SOURCE, docket)])
    .filter((key): key is string => !!key);
}

export function compareNeurisCore(row: NeurisIdentity, core: CoreIdentity[]) {
  const docketKeys = keysFor(row.dockets);
  const related = core.filter(article => (row.ecli && article.ecli === row.ecli)
    || article.providerUrl === neurisDetailUrl(row.documentNumber)
    || (article.date === row.decisionDate && docketKeys.some(key => article.docketKeys.has(key))));
  const exact = related.filter(article => row.ecli && article.ecli === row.ecli && article.date === row.decisionDate
    && (!article.docketKeys.size || docketKeys.some(key => article.docketKeys.has(key)))
    && (!article.type || article.type === row.documentType)
    && (!article.providerUrl || article.providerUrl === neurisDetailUrl(row.documentNumber)));
  const status = !row.ecli || related.length > 1 || (related.length > 0 && exact.length !== 1)
    ? "review" : exact.length === 1 ? "existing" : "additional_candidate";
  return { status, articleIds: related.map(article => article.id).sort() };
}

export function compareNeurisInventory(row: NeurisIdentity, inventory: NeurisIdentity[]) {
  const dockets = keysFor(row.dockets);
  return inventory.filter(other => other.documentNumber !== row.documentNumber &&
    ((row.ecli && other.ecli === row.ecli) ||
      (other.decisionDate === row.decisionDate && dockets.some(key => keysFor(other.dockets).includes(key)))))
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
    return { status: "retry", errorCode: code, retryNotBefore: error.retryAt };
  }
  return {
    status: /^(neuris\.http_|neuris\.(?:invalid|wrong|detail_identity|provisional|unexpected))/.test(code) ? "blocked" : "retry",
    errorCode: code,
  };
}

export async function acquireNeurisEvidence(client: Client, bucket: IngestStageRawBucket, db: D1RuntimeDatabase,
  expected: NeurisIdentity, inventoryConflicts: string[]) {
  const { bytes, document } = await client.detail(expected);
  // Recheck the live Core immediately before writing the private receipt.
  const core = compareNeurisCore(expected, await readBverfgCoreIdentities(db));
  const rawRef = await archiveNeuris(bucket, "detail", bytes);
  const receipt = {
    schema: NEURIS_POLICY, identity: expected, url: neurisDetailUrl(expected.documentNumber), rawRef,
    core, inventoryConflicts, identityVerified: document.identityVerified, content: document.content,
    bodyLength: document.body.length, approval: "required",
    reviewRequired: !document.identityVerified || core.status === "review" || inventoryConflicts.length > 0 || document.content !== "body",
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
