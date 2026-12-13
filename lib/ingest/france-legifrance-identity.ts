/**
 * CONSTIT is an official DILA source. An ID on the exact public CONSTIT
 * path, not an arbitrary Legifrance URL, may participate in FR approval.
 * Keep the older Conseil URLs/IDs intact during the transport change.
 */
export const FRANCE_LEGIFRANCE_SOURCE = "fr-conseil-constitutionnel";
export const FRANCE_LEGIFRANCE_POLICY = "legifrance-constit-api-v1";
export const FRANCE_LEGIFRANCE_ROOT = "https://api.piste.gouv.fr/dila/legifrance/lf-engine-app";
export const FRANCE_LEGIFRANCE_TOKEN = "https://oauth.piste.gouv.fr/api/oauth/token";

export function franceRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") { try { return franceRecord(JSON.parse(value)); } catch { return {}; } }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function franceConstitId(value: unknown): string | null {
  return typeof value === "string" && /^CONSTEXT[0-9]{12}$/u.test(value) ? value : null;
}
export function franceConstitUrl(id: string): string {
  if (!franceConstitId(id)) throw Error("legifrance.invalid_id");
  return "https://www.legifrance.gouv.fr/cons/id/" + id;
}
export function franceConstitUrlId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.origin !== "https://www.legifrance.gouv.fr" || url.username || url.password || url.search || url.hash) return null;
    return franceConstitId(url.pathname.match(/^\/cons\/id\/(CONSTEXT[0-9]{12})\/?$/u)?.[1]);
  } catch { return null; }
}

export function franceDateOnly(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 4_102_444_800_000) {
    return new Date(value).toISOString().slice(0,10);
  }
  if (typeof value !== "string") return null;
  const m = value.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/u);
  if (!m || !Number.isFinite(Date.parse(m[1] + "T00:00:00Z")) ||
      new Date(m[1] + "T00:00:00Z").toISOString().slice(0,10) !== m[1]) return null;
  return m[1];
}

/** The entire docket group and type, not a bare number or a word in the body.
 * Preserve unknown official uppercase decision types (ORGA, LP, RIP, etc.).
 */
export function franceDecisionReference(title: string): { caseNumber: string; stem: string; first: string; type: string; subcase?: string } | null {
  const t = title.normalize("NFKC").replace(/\u00a0/g," ").replace(/\u2013|\u2011/g,"-");
  const m = t.match(/(?:^|\b[Dd][eé]cision\s+(?:n[°ºo]\s*)?)(\d{4})\s*-\s*(\d+)((?:\s*[/_,]\s*(?:\d{4}-)?\d+)*)?(?:-(\d+))?\s+(?:(DR|R)\s+)?([A-Z][A-Z0-9]{0,11})(?:-([a-z][a-z0-9]{0,15}|CNCCFP))?(?=\s|$|[.,;:])/u);
  if (!m) return null;
  const more = m[3]?.match(/\d+(?:-\d+)?/gu) ?? [];
  const numbers = [m[2], ...more.map(n => n.includes("-") ? n.split("-")[1] : n)];
  if (more.some(n => n.includes("-") && n.split("-")[0] !== m[1])) return null;
  if (new Set(numbers).size !== numbers.length) return null;
  const subcase=m[4];
  // CONSTIT uses AN-CNCCFP for election-finance referrals. The Conseil
  // official title and URL identify these same decisions as AN. Accept
  // only this observed uppercase suffix on an ordinary single AN docket;
  // do not silently strip unknown qualifiers or change the identity.
  if(m[7]==="CNCCFP"&&(m[6]!=="AN"||m[5]||subcase||more.length))return null;
  // CONSTIT drops DR from recusal headings. Its ECLI and official Conseil
  // URL keep the sub-number and DR.DC; never collapse it into the main DC.
  if(subcase&&(more.length||m[6]!=="DC"||(m[5]&&m[5]!=="DR")))return null;
  if(m[5]==="DR"&&!subcase)return null;
  const qualifier=subcase?"DR":m[5];
  const type=(qualifier?qualifier+".":"")+m[6];
  return { caseNumber: m[1] + "-" + numbers.join("/") + (subcase?"-"+subcase:"") + " " + type.replace(/\./g," "),
    stem: (m[1]+numbers.join("_")+(subcase??"")+type.replace(/\./g,"")).toLowerCase(), first: m[1]+"."+numbers[0], type,
    ...(subcase?{subcase}:{}) };
}
export function franceTitleDecisionDate(title: string): string | null {
  const months: Record<string,string> = {janvier:"01",fevrier:"02",mars:"03",avril:"04",mai:"05",juin:"06",juillet:"07",aout:"08",septembre:"09",octobre:"10",novembre:"11",decembre:"12"};
  const normalized = title.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/\u00a0/g," ");
  // CONSTIT search titles use "Décision 2026-1234 QPC - 20 novembre 2026 - ...".
  // The Conseil website uses "Décision n° ... du 20 novembre 2026".
  // Anchor the date to the decision heading, never a later date in the subject.
  const heading = normalized.match(/^decision\s+(?:n[°ºo]\s*)?\d{4}\s*-\s*\d+(?:\s*[/_,]\s*(?:\d{4}-)?\d+)*(?:-\d+)?\s+(?:(?:dr|r)\s+)?[a-z][a-z0-9]{0,11}(?:-[a-z][a-z0-9]{0,15})?\s+(?:du\s+|-\s*)(\d{1,2})(?:er)?\s+([a-z]+)\s+(\d{4})\b/u);
  const m = heading;
  return m && months[m[2]] ? franceDateOnly(m[3]+"-"+months[m[2]]+"-"+m[1].padStart(2,"0")) : null;
}

export function franceConseilPath(value: unknown): { year: string; stem: string } | null {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    if (u.origin !== "https://www.conseil-constitutionnel.fr" || u.username || u.password) return null;
    const m = u.pathname.match(/^\/decision\/(\d{4})\/([a-z0-9_-]+)\.html?$/iu);
    return m ? {year:m[1],stem:m[2].toLowerCase()} : null;
  } catch { return null; }
}
export function franceConstitEcliMatches(value: unknown, reference: ReturnType<typeof franceDecisionReference>, date: string): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (typeof value !== "string" || !reference) return false;
  const m = value.toUpperCase().match(/^ECLI:FR:CC:(\d{4}):(\d{4}\.\d+)((?:[._]\d+)*)\.([A-Z][A-Z0-9]{0,11}(?:\.[A-Z][A-Z0-9]{0,11})?)$/u);
  return !!m && m[1] === date.slice(0,4) && m[2] === reference.first && m[4] === reference.type &&
    (!reference.subcase||m[3]==="."+reference.subcase);
}

export async function franceLegifranceTextHash(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text.replace(/\s+/gu," ").trim());
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(b=>b.toString(16).padStart(2,"0")).join("");
}

/** Evidence written only by the API crawl. The exact official ID, title,
 * date, case identity and source text must agree at normalization/approval. */
export async function franceLegifranceEvidenceMatches(input: {
  url: string; title: string; publishedAt: unknown; text: string; metadata: unknown;
}): Promise<boolean> {
  const meta = franceRecord(input.metadata);
  const p = franceRecord(meta.legifrance);
  const c = franceRecord(meta.collection);
  const ref = franceDecisionReference(input.title);
  const date = franceDateOnly(input.publishedAt);
  const id = franceConstitId(p.id);
  const path = franceConseilPath(input.url);
  if (!id || !ref || !date || p.policy !== FRANCE_LEGIFRANCE_POLICY ||
      p.fond !== "CONSTIT" || p.detailVerified !== true || p.publicUrl !== franceConstitUrl(id) ||
      p.decisionDate !== date || p.caseNumber !== ref.caseNumber ||
      p.referenceStem !== ref.stem || meta.caseNumber !== ref.caseNumber ||
      !franceConstitEcliMatches(p.ecli,ref,date) ||
      (franceConstitUrlId(input.url) !== id && !(path?.year === date.slice(0,4) && path.stem === ref.stem)) ||
      c.sourceUrlVerified !== true || c.sourceTextAvailable !== true || c.publishable !== true ||
      c.robotsDisallowed === true || typeof p.bodyHash !== "string" || !input.text.trim()) return false;
  return p.bodyHash === await franceLegifranceTextHash(input.text);
}
