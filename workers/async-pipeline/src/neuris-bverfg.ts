import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";
import { e2eRows } from "../../../lib/cloudflare/e2e/generation-state";

export const NEURIS_POLICY = "bverfg-neuris-private-v1";
export const NEURIS_ORIGIN = "https://testphase.rechtsinformationen.bund.de";
const SEARCH_PATH = "/v1/rechtsprechung";
export const NEURIS_RANGE_DAYS = 60;
export const NEURIS_MAX_BYTES = 8 * 1024 * 1024;
const PAGE_SIZE = 50;
const PAGE_BUDGET = 4;
const TIMEOUT_MS = 15_000;
const SPACING_MS = 10_000;
const MILLIS_PER_DAY = 86_400_000;
const DOCUMENT_ID = /^[A-Z]{4}[0-9]{9}$/;

export function neurisMode(value: unknown) {
  if (value === undefined || value === "legacy") return "legacy";
  if (value === "shadow" || value === "primary") return value;
  return "invalid";
}

export interface NeurisWindow { from: string; to: string }
export interface NeurisIdentity {
  documentNumber: string;
  decisionDate: string;
  ecli: string | null;
  dockets: string[];
  documentType: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("neuris.invalid_object");
  return value as Record<string, unknown>;
}

function string(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw Error("neuris.invalid_string");
  }
  return value.trim();
}

export function validNeurisDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function normalizeNeurisEcli(value: unknown, date: string): string | null {
  if (typeof value !== "string") return null;
  const match = /^ECLI:DE:BVerfG:(20\d{2}):[a-z]{2}(20\d{6})\.[a-z0-9]+$/i.exec(value);
  return match && match[1] === date.slice(0, 4) && match[2] === date.replace(/-/g, "") ? value.toLowerCase() : null;
}

function identity(documentNumber: unknown, decisionDate: unknown, ecli: unknown, dockets: unknown, documentType: unknown): NeurisIdentity {
  if (typeof documentNumber !== "string" || !DOCUMENT_ID.test(documentNumber)) throw Error("neuris.invalid_document_number");
  if (!validNeurisDate(decisionDate)) throw Error("neuris.invalid_date");
  const normalizedEcli = normalizeNeurisEcli(ecli, decisionDate);
  if (!normalizedEcli && ecli != null && ecli !== "") throw Error("neuris.invalid_ecli");
  if (!Array.isArray(dockets) || dockets.length < 1 || dockets.length > 32) throw Error("neuris.invalid_dockets");
  return {
    documentNumber, decisionDate, ecli: normalizedEcli,
    dockets: dockets.map(value => string(value, 180).replace(/\s+/g, " ")),
    documentType: string(documentType, 150),
  };
}

function rejectProvisional(value: unknown) {
  if (value != null && value !== false) throw Error("neuris.provisional_document");
}

export function neurisDailyWindow(day: string): NeurisWindow {
  if (!validNeurisDate(day)) throw Error("neuris.invalid_date");
  // Both provider bounds are inclusive.
  return { from: new Date(Date.parse(day) - (NEURIS_RANGE_DAYS - 1) * MILLIS_PER_DAY).toISOString().slice(0, 10), to: day };
}

export function neurisSearchUrl(window: NeurisWindow, page: number, size = PAGE_SIZE): string {
  if (!validNeurisDate(window.from) || !validNeurisDate(window.to) || window.from > window.to
      || !Number.isInteger(page) || page < 0 || page >= PAGE_BUDGET
      || !Number.isInteger(size) || size < 1 || size > PAGE_SIZE) throw Error("neuris.invalid_search");
  const params = new URLSearchParams({ court: "BVerfG", dateFrom: window.from, dateTo: window.to,
    sort: "documentNumber", size: String(size), pageIndex: String(page) });
  return NEURIS_ORIGIN + SEARCH_PATH + "?" + params.toString();
}

export function neurisDetailUrl(id: string): string {
  if (!DOCUMENT_ID.test(id)) throw Error("neuris.invalid_document_number");
  return NEURIS_ORIGIN + SEARCH_PATH + "/" + id;
}

export function isNeurisOrigin(value: string): boolean {
  try { return new URL(value).hostname === new URL(NEURIS_ORIGIN).hostname; }
  catch { return false; }
}

export function parseNeurisSearchPage(value: unknown, window: NeurisWindow, page: number, size: number,
  previous?: { total: number; lastId: string }) {
  neurisSearchUrl(window, page, size);
  const data = object(value);
  const total = data.totalItems;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 || !Array.isArray(data.member)) {
    throw Error("neuris.invalid_count");
  }
  if (total > PAGE_BUDGET * size) throw Error("neuris.page_budget_exceeded");
  if ((page > 0 && (!previous || page * size >= total)) || (previous && previous.total !== total)
      || data.member.length !== Math.min(size, total - page * size)) throw Error("neuris.page_count_mismatch");
  let lastId = previous?.lastId ?? "";
  const rows = data.member.map(entry => {
    const item = object(object(entry).item);
    if (item.courtName !== "BVerfG" || item.courtType !== "BVerfG") throw Error("neuris.wrong_search_court");
    rejectProvisional(item.vorabdokument);
    const row = identity(item.documentNumber, item.decisionDate, item.ecli, item.fileNumbers, item.documentType);
    if (row.documentNumber <= lastId) throw Error("neuris.search_order");
    lastId = row.documentNumber;
    if (row.decisionDate < window.from || row.decisionDate > window.to) throw Error("neuris.outside_window");
    return row;
  });
  const more = (page + 1) * size < total;
  const { next } = object(data.view);
  if (more ? typeof next !== "string" || !next.trim() : next !== null) throw Error("neuris.pagination_mismatch");
  return { rows, total, lastId, more };
}

// Compare every docket, including suffixes such as " - Vz 1/26".
export function neurisDocketKey(value: string) {
  return value.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, "").toLowerCase();
}

function docketSet(dockets: string[]) {
  return [...new Set(dockets.map(neurisDocketKey))].sort().join("\u001f");
}

const BODY_FIELDS = ["leitsatz", "orientierungssatz", "sonstigerOrientierungssatz", "tenor",
  "tatbestand", "entscheidungsgruende", "gruende", "sonstigerLangtext", "abweichendeMeinung"] as const;

function plainText(html: string) {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
    auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", sect: "§" };
  return html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(?:p|div|li|tr|h[1-6])>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, key: string) => {
      if (!key.startsWith("#")) return Object.hasOwn(entities, key) ? entities[key] : whole;
      const hex = key[1]?.toLowerCase() === "x";
      const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
    }).replace(/\r\n?/g, "\n").replace(/[^\S\n]+/gu, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const NORMALIZED_BODY_FIELDS = ["leitsatz", "tenor", "tatbestand", "entscheidungsgruende", "gruende", "abweichendeMeinung"] as const;

export function parseNeurisDetail(value: unknown, expected: NeurisIdentity, forPrivateNormalization = false) {
  const data = object(value);
  if (data.gericht !== "BVerfG" || data.courtName !== "BVerfG") throw Error("neuris.wrong_detail_court");
  rejectProvisional(data.vorabdokument);
  const actual = identity(data.dokumentNummer, data.datum, data.ecli, data.aktenzeichenListe, data.dokumenttyp);
  if (actual.documentNumber !== expected.documentNumber || actual.decisionDate !== expected.decisionDate
      || actual.ecli !== expected.ecli || actual.documentType !== expected.documentType
      || docketSet(actual.dockets) !== docketSet(expected.dockets)) throw Error("neuris.detail_identity_mismatch");
  const parts = (forPrivateNormalization ? NORMALIZED_BODY_FIELDS : BODY_FIELDS).flatMap(key => {
    const field = data[key];
    if (field == null) return [];
    if (typeof field !== "string") throw Error("neuris.invalid_body_field");
    const text = plainText(forPrivateNormalization
      ? field.replace(/<(blockquote|figure|iframe|object|svg|template|script|style|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
      : field);
    return text ? [{ field: key, text }] : [];
  });
  const body = [...new Set(parts.map(part => part.text))].join("\n\n");
  const substantiveLength = [...new Set(parts.filter(part => part.field !== "tenor" && part.field !== "leitsatz")
    .map(part => part.text))].join("\n\n").length;
  const content = !body ? "missing" : parts.every(part => part.field === "tenor") ? "order_only"
    : (forPrivateNormalization ? substantiveLength < 500 : body.length < 200) ? "short" : "body";
  return { ...actual, body, content, identityVerified: actual.ecli !== null,
    hasOfficialTenor: parts.some(part => part.field === "tenor") };
}

export class NeurisRequestError extends Error {
  constructor(message: string, readonly retryAt?: number) { super(message); }
}

function retryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const date = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(date) && date <= 8.64e15 ? Math.max(now, date) : undefined;
}

async function readJson(response: Response, signal: AbortSignal) {
  if (!/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    throw Error("neuris.expected_json");
  }
  if (Number(response.headers.get("content-length")) > NEURIS_MAX_BYTES) throw Error("neuris.response_too_large");
  if (!response.body) throw Error("neuris.response_body_missing");
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > NEURIS_MAX_BYTES) throw Error("neuris.response_too_large");
      chunks.push(value);
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown };
}

async function getJson(fetcher: typeof fetch, url: string, now: () => number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response: Response | undefined;
  try {
    // Workers before compatibility date 2026-12-22 do not support redirect:"error".
    // Manual mode sends exactly the approved request and never follows a redirect;
    // the response check below rejects every 3xx before parsing any body.
    response = await fetcher(url, { method: "GET", redirect: "manual", signal: controller.signal,
      headers: { accept: "application/json", "user-agent": "ConstitutionalCourtCurationBot/0.1 (+https://worldcons.cclib.workers.dev/)" } });
    if (response.redirected || (response.url && response.url !== url) || (response.status >= 300 && response.status < 400)) {
      throw Error("neuris.unexpected_response_url");
    }
    if (response.status !== 200) {
      const at = now();
      const retryAt = retryAfter(response.headers.get("retry-after"), at);
      const transient = response.status === 429 || response.status >= 500;
      throw new NeurisRequestError("neuris.http_" + response.status, transient ? Math.max(at + 60_000, retryAt ?? 0) : retryAt);
    }
    return await readJson(response, controller.signal);
  } catch (error) {
    if (controller.signal.aborted || !response) throw new NeurisRequestError("neuris.transport", now() + 60_000);
    throw error;
  } finally {
    clearTimeout(timer);
    if (response?.body && !response.body.locked) void response.body.cancel().catch(() => undefined);
  }
}

export interface NeurisTransportOptions {
  fetch?: typeof fetch;
  clock?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/** Share a single lease and cooldown across the discovery and crawl queues. */
export function createNeurisBverfgClient(db: D1RuntimeDatabase, options: NeurisTransportOptions = {}) {
  const now = options.clock ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const iso = (ms: number) => new Date(ms).toISOString();
  async function request(url: string) {
    const started = async () => {
      const at = now();
      const stamp = iso(at);
      const hold = iso(at + TIMEOUT_MS + SPACING_MS);
      const rows = await e2eRows(db, `INSERT INTO source_request_governor_states
        (source_key,last_request_started_at,next_request_not_before,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(source_key) DO UPDATE SET last_request_started_at=excluded.last_request_started_at,
        next_request_not_before=excluded.next_request_not_before,updated_at=excluded.updated_at
        WHERE source_request_governor_states.next_request_not_before<=excluded.last_request_started_at
        RETURNING source_key`, NEURIS_POLICY, stamp, hold, stamp);
      return rows.length === 1 ? { stamp, hold } : null;
    };
    const availableAt = async () => {
      const [row] = await e2eRows(db, "SELECT next_request_not_before FROM source_request_governor_states WHERE source_key=?", NEURIS_POLICY);
      const at = Date.parse(String(row?.next_request_not_before));
      if (!Number.isFinite(at)) throw Error("neuris.governor_unavailable");
      return at;
    };
    let permit = await started();
    if (!permit) {
      const delay = (await availableAt()) - now();
      if (delay > 0 && delay <= SPACING_MS) await sleep(delay);
      if (delay <= SPACING_MS) permit = await started();
      if (!permit) throw new NeurisRequestError("neuris.request_deferred", await availableAt());
    }
    let next = now() + SPACING_MS;
    try {
      return await getJson(options.fetch ?? fetch, url, now);
    } catch (error) {
      if (error instanceof NeurisRequestError) next = Math.max(next, error.retryAt ?? 0);
      throw error;
    } finally {
      const rows = await e2eRows(db, `UPDATE source_request_governor_states SET next_request_not_before=?,updated_at=?
        WHERE source_key=? AND last_request_started_at=? AND next_request_not_before=? RETURNING source_key`,
      iso(next), iso(now()), NEURIS_POLICY, permit.stamp, permit.hold);
      if (rows.length !== 1) throw Error("neuris.governor_lease_lost");
    }
  }
  return {
    async search(window: NeurisWindow, archive: (bytes: Uint8Array) => Promise<string>) {
      const rows: NeurisIdentity[] = [];
      const pageRefs: string[] = [];
      let previous: ReturnType<typeof parseNeurisSearchPage> | undefined;
      for (let index = 0; index < PAGE_BUDGET; index++) {
        const { bytes, value } = await request(neurisSearchUrl(window, index));
        previous = parseNeurisSearchPage(value, window, index, PAGE_SIZE, previous);
        pageRefs.push(await archive(bytes));
        rows.push(...previous.rows);
        if (!previous.more && rows.length === previous.total) return { rows, pageRefs, total: previous.total };
      }
      throw Error("neuris.incomplete_inventory");
    },
    async detail(expected: NeurisIdentity) {
      const { bytes, value } = await request(neurisDetailUrl(expected.documentNumber));
      return { bytes, document: parseNeurisDetail(value, expected) };
    },
  };
}
