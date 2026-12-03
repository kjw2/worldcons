import { spainOfficialDecisionId } from "../search/official-case-url";
import { normalizeSpainDateOnly } from "./spain-decision-date";
import { MIN_PUBLISHABLE_TEXT_LENGTH } from "./publishability";

export const SPAIN_HJ_SHORT_AUTO_POLICY = "spain-hj-short-auto-v1" as const;
export const SPAIN_HJ_SHORT_AUTO_MIN_TEXT_LENGTH = MIN_PUBLISHABLE_TEXT_LENGTH;
export const SPAIN_HJ_LEGACY_TEXT_LENGTH = 2_000;

const REQUIRED_SECTIONS = [
  "RESOLUCIONES_ANTECEDENTES",
  "RESOLUCIONES_FUNDAMENTOS",
  "RESOLUCIONES_DICTAMEN",
] as const;
const OPTIONAL_SECTION = "RESOLUCIONES_VOTOS_PARTICULARES" as const;
const SECTION_KEYS = [...REQUIRED_SECTIONS, OPTIONAL_SECTION] as const;
type SpainShortSourceSection = (typeof SECTION_KEYS)[number];

export interface SpainShortAutoSourceInput {
  payload: Record<string, unknown>;
  requestedHjId: unknown;
  candidateUrl: string;
  /** Must describe this response's refreshed date validation, never stale metadata. */
  dateValidationOk: boolean;
  decisionDate: unknown;
  /** The caller supplies its existing official HTML-to-text normalizer. */
  cleanHtml: (value: string) => string;
}

export interface SpainShortAutoSourceValidation {
  accepted: boolean;
  policy: typeof SPAIN_HJ_SHORT_AUTO_POLICY;
  reason: string;
  hjId: string | null;
  resolutionNumber: number | null;
  resolutionYear: number | null;
  decisionDate: string | null;
  sectionLengths: Record<SpainShortSourceSection, number>;
  cleanedTextLength: number;
  text: string;
}

function positiveInteger(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function officialUrlId(value: string): number | null {
  try {
    const url = new URL(value);
    if (url.origin !== "https://hj.tribunalconstitucional.es" || url.username || url.password) return null;
    return positiveInteger(spainOfficialDecisionId(value));
  } catch {
    return null;
  }
}

function placeholderText(text: string): boolean {
  const normalized = text
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/&(?:#(?:x[0-9a-f]+|\d+)|[a-z][a-z0-9]+);/gi, " ")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (!/\p{L}/u.test(normalized)) return true;
  if (/^[ivxlcdm]+$/i.test(normalized)) return true;
  const withoutHeadingNumber = normalized.replace(/^(?:[ivxlcdm]+|\d+)[\s.:)º°-]+/i, "");
  return /^(?:antecedentes(?: de hecho)?|fundamentos(?: juridicos| de derecho)?|dictamen|fallo|parte dispositiva|votos? particulares?|texto(?: integro| completo)?|contenido|resolucion|sentencia|auto|error(?: \d{3})?|null|undefined|n\/a|sin (?:texto|contenido|datos)|no (?:disponible|hay (?:texto|contenido|datos))|(?:texto|contenido|documento) no disponible|pendiente(?: de (?:publicacion|texto|actualizacion))?|cargando(?: contenido| documento)?|not available|coming soon|lorem ipsum(?: dolor sit amet)?)$/i.test(withoutHeadingNumber);
}

/**
 * An alternative source-text admission policy for official short AUTOs.
 * It does not make a legal relevance judgment or grant publication approval.
 * The existing long-text route is deliberately outside this policy.
 */
export function validateSpainShortAutoSource(input: SpainShortAutoSourceInput): SpainShortAutoSourceValidation {
  const { payload } = input;
  const requestedId = positiveInteger(input.requestedHjId);
  const urlId = officialUrlId(input.candidateUrl);
  const payloadId = positiveInteger(payload.ID);
  const identityMatches = requestedId !== null && requestedId === urlId && requestedId === payloadId;
  const resolutionNumber = positiveInteger(payload.NUMERO_RESOLUCION);
  const parsedYear = positiveInteger(payload.ANNO_RESOLUCION);
  const resolutionYear = parsedYear !== null && parsedYear >= 1900 && parsedYear <= 9999 ? parsedYear : null;
  const decisionDate = normalizeSpainDateOnly(input.decisionDate) ?? null;
  const sectionLengths = Object.fromEntries(SECTION_KEYS.map((key) => [key, 0])) as Record<SpainShortSourceSection, number>;
  const sectionTexts = Object.fromEntries(SECTION_KEYS.map((key) => [key, ""])) as Record<SpainShortSourceSection, string>;
  let malformedSection = false;
  let missingRequiredSection = false;

  for (const key of SECTION_KEYS) {
    const raw = payload[key];
    if (raw === undefined || raw === null) {
      if (key !== OPTIONAL_SECTION) missingRequiredSection = true;
      continue;
    }
    if (!Array.isArray(raw)) {
      malformedSection = true;
      continue;
    }
    if (key !== OPTIONAL_SECTION && raw.length === 0) missingRequiredSection = true;
    const texts: string[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.TEXTO !== "string") {
        malformedSection = true;
        continue;
      }
      try {
        const cleaned = input.cleanHtml(entry.TEXTO);
        if (typeof cleaned !== "string") {
          malformedSection = true;
          continue;
        }
        if (cleaned.trim()) texts.push(cleaned);
      } catch {
        malformedSection = true;
      }
    }
    sectionTexts[key] = texts.join("\n\n");
    sectionLengths[key] = sectionTexts[key].length;
  }

  const text = SECTION_KEYS.map((key) => sectionTexts[key]).filter(Boolean).join("\n\n");
  const result = (reason: string, accepted = false): SpainShortAutoSourceValidation => ({
    accepted,
    policy: SPAIN_HJ_SHORT_AUTO_POLICY,
    reason,
    hjId: identityMatches ? String(requestedId) : null,
    resolutionNumber,
    resolutionYear,
    decisionDate,
    sectionLengths,
    cleanedTextLength: text.length,
    text,
  });

  if (text.length >= SPAIN_HJ_LEGACY_TEXT_LENGTH) return result("legacy_length_path");
  if (!identityMatches) return result("identity_mismatch");
  if (typeof payload.TIPO_RESOLUCION !== "string" || payload.TIPO_RESOLUCION.trim().toUpperCase() !== "AUTO") {
    return result("unsupported_resolution_type");
  }
  if (resolutionNumber === null || resolutionYear === null) return result("invalid_resolution_identity");
  if (input.dateValidationOk !== true || !decisionDate) return result("date_validation_failed");
  if (Number(decisionDate.slice(0, 4)) !== resolutionYear) return result("resolution_year_mismatch");
  if ((payload.AVISO !== undefined && payload.AVISO !== null && typeof payload.AVISO !== "string")
    || (payload.CONTENIDO_IRRELEVANTE_PARA_INTERNET !== undefined
      && payload.CONTENIDO_IRRELEVANTE_PARA_INTERNET !== null
      && typeof payload.CONTENIDO_IRRELEVANTE_PARA_INTERNET !== "boolean")) {
    return result("malformed_official_notice");
  }
  if (payload.CONTENIDO_IRRELEVANTE_PARA_INTERNET === true
    || /no incorpora doctrina constitucional|no contiene doctrina constitucional/i.test(String(payload.AVISO ?? ""))) {
    return result("official_metadata_requires_review");
  }
  if (malformedSection) return result("malformed_section");
  if (missingRequiredSection) return result("missing_required_section");
  if (REQUIRED_SECTIONS.some((key) => sectionLengths[key] === 0)) return result("empty_required_section");
  if (REQUIRED_SECTIONS.some((key) => placeholderText(sectionTexts[key]))
    || (sectionLengths[OPTIONAL_SECTION] > 0 && placeholderText(sectionTexts[OPTIONAL_SECTION]))) {
    return result("placeholder_section");
  }
  if (text.length < SPAIN_HJ_SHORT_AUTO_MIN_TEXT_LENGTH) return result("below_minimum_length");
  return result("verified_official_short_auto", true);
}

function sourceEvidenceRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Only this two-field automatic failure is safe to resolve without a review action. */
export function isSpainStrictSourceTextReview(value: unknown): boolean {
  const review = sourceEvidenceRecord(value);
  if (!review) return false;
  const keys = Object.keys(review);
  return keys.length === 2 && keys.includes("required") && keys.includes("reason")
    && review.required === true && review.reason === "strict_source_text_gate_failed";
}

/**
 * Rechecks the persisted short-source evidence against the actual normalized
 * body and exact official identity. This is an internal source gate, not a
 * publication authorization or a replacement for the crawler validation.
 */
export function hasVerifiedSpainShortSourceEvidence(
  metadata: Record<string, unknown>,
  text: string,
  url: string,
): boolean {
  const source = sourceEvidenceRecord(metadata);
  if (!source || typeof text !== "string") return false;
  const quality = sourceEvidenceRecord(source.sourceTextQuality);
  const collection = sourceEvidenceRecord(source.collection);
  const dateValidation = sourceEvidenceRecord(source.dateValidation);
  if (!quality || !collection || !dateValidation
    || quality.accepted !== true || quality.policy !== SPAIN_HJ_SHORT_AUTO_POLICY
    || quality.reason !== "verified_official_short_auto"
    || dateValidation.ok !== true) return false;
  if (collection.sourceUrlVerified !== true || collection.sourceTextAvailable !== true
    || collection.strictSourceTextAvailable !== true || collection.publishable !== true) return false;

  const review = source.review === undefined || source.review === null ? null : sourceEvidenceRecord(source.review);
  if ((source.review !== undefined && source.review !== null && !review)
    || (review && review.required !== undefined && review.required !== false)) return false;
  const noticePattern = /no incorpora doctrina constitucional|no contiene doctrina constitucional/i;
  for (const field of ["notice", "officialNotice", "AVISO"] as const) {
    const notice = source[field];
    if (notice !== undefined && notice !== null
      && (typeof notice !== "string" || noticePattern.test(notice))) return false;
  }
  const directIrrelevant = source.CONTENIDO_IRRELEVANTE_PARA_INTERNET;
  if (directIrrelevant !== undefined && directIrrelevant !== null && directIrrelevant !== false) return false;
  const safety = source.collectionSafety === undefined || source.collectionSafety === null
    ? null : sourceEvidenceRecord(source.collectionSafety);
  if (source.collectionSafety !== undefined && source.collectionSafety !== null && !safety) return false;
  const safetyIrrelevant = safety?.contenidoIrrelevanteParaInternet;
  if (safetyIrrelevant !== undefined && safetyIrrelevant !== null && safetyIrrelevant !== false) return false;

  const urlId = officialUrlId(url);
  const metadataId = positiveInteger(source.hjId);
  const evidenceId = positiveInteger(quality.hjId);
  if (urlId === null || urlId !== metadataId || urlId !== evidenceId
    || typeof quality.hjId !== "string" || quality.hjId !== String(urlId)) return false;
  if (typeof source.resolutionType !== "string" || source.resolutionType.trim().toUpperCase() !== "AUTO") return false;
  const number = quality.resolutionNumber;
  const year = quality.resolutionYear;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0
    || typeof year !== "number" || !Number.isSafeInteger(year) || year < 1900 || year > 9999) return false;
  if (typeof source.caseNumber !== "string") return false;
  const caseNumber = source.caseNumber.trim().match(/^(\d+)\s*\/\s*(\d{4})$/);
  if (!caseNumber || positiveInteger(caseNumber[1]) !== number || positiveInteger(caseNumber[2]) !== year) return false;
  const evidenceDate = normalizeSpainDateOnly(quality.decisionDate);
  if (!evidenceDate || quality.decisionDate !== evidenceDate
    || normalizeSpainDateOnly(source.decisionDate) !== evidenceDate
    || normalizeSpainDateOnly(source.officialDecisionDate) !== evidenceDate
    || Number(evidenceDate.slice(0, 4)) !== year) return false;

  const normalized = text.replace(/[\u00a0\t ]+/g, " ").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (normalized !== text || normalized.length < MIN_PUBLISHABLE_TEXT_LENGTH
    || normalized.length >= SPAIN_HJ_LEGACY_TEXT_LENGTH
    || quality.cleanedTextLength !== normalized.length) return false;
  const lengths = sourceEvidenceRecord(quality.sectionLengths);
  if (!lengths) return false;
  let sum = 0;
  let present = 0;
  for (const key of SECTION_KEYS) {
    const length = lengths[key];
    if (typeof length !== "number" || !Number.isSafeInteger(length)
      || length < (key === OPTIONAL_SECTION ? 0 : 1)) return false;
    sum += length;
    if (length > 0) present += 1;
  }
  return sum + Math.max(0, present - 1) * 2 === normalized.length;
}
