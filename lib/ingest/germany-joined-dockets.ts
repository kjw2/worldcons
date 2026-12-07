import { normalizeCaseNumber } from "@/lib/search/case-number";

export const GERMANY_JOINED_POLICY = "worldcons.bverfg-joined-docket-correction.v1";
export const GERMANY_JOINED_APPROVAL = "worldcons.bverfg-joined-docket-correction-approval.v1";

const months = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const docket = "[12]\\s+Bv[A-Za-z]+\\s+\\d{1,7}\\s*/\\s*\\d{2}";
const docketLine = new RegExp(`^[-–—]?\\s*(${docket}(?:\\s*[,;–—-]+\\s*${docket})*)\\s*[-–—]?$`, "iu");
const datePattern = "\\b(\\d{1,2})\\.\\s+(" + months.join("|") + ")\\s+(\\d{4})\\b";

function isoDate(match: RegExpMatchArray) {
  return `${match[3]}-${String(months.indexOf(match[2]) + 1).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
}

/** Read the court's own heading and decision lead. Recitals and citation widgets do not supply dockets. */
export function germanJoinedAnchors(text: string) {
  const heading = /^[^\S\r\n]*BUNDESVERFASSUNGSGERICHT[^\S\r\n]*\r?$/mu.exec(text);
  if (!heading || heading.index > 25_000) return null;
  const after = text.slice(heading.index + heading[0].length);
  const recital = /^[^\S\r\n]*(?:In de[mn]\s+Verfahren|In den auf\s+Erlass einer Vollstreckungsanordnung\s+gerichteten Verfahren|Über die Verfassungsbeschwerde)\b/mu.exec(after);
  if (!recital || recital.index > 8_000) return null;
  const header = after.slice(0, recital.index).trim();
  const lines = header.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const dockets: string[] = [];
  for (const line of lines) {
    const matches = [...line.matchAll(new RegExp(`\\b${docket}\\b`, "giu"))];
    if (matches.length && !docketLine.test(line)) return null;
    for (const match of matches) {
      const normalized = normalizeCaseNumber("de-bverfg", match[0]);
      if (!normalized || dockets.includes(normalized)) return null;
      dockets.push(normalized);
    }
  }
  if (!dockets.length) return null;
  const proceeding = after.slice(recital.index);
  const seal = /^\s*hat\s+(?:das\s+Bundesverfassungsgericht|die\s+\d\.\s+Kammer\s+des\s+(?:Ersten|Zweiten)\s+Senats\s+des\s+Bundesverfassungsgerichts)\b/imu.exec(proceeding);
  if (!seal) return null;
  const orderStart = /\b(?:beschlossen|entschieden|für\s+Recht\s+erkannt)\s*:/iu.exec(proceeding.slice(seal.index));
  if (!orderStart || orderStart.index > 9_000) return null;
  const at = seal.index + orderStart.index;
  const lead = proceeding.slice(seal.index, at);
  const announced = header.match(new RegExp("Verkündet\\s+am\\s+" + datePattern, "u"));
  const decided = [...lead.matchAll(new RegExp("\\bam\\s+" + datePattern, "gu"))].at(-1);
  const preamble = text.slice(0, heading.index);
  const titledDate = [...preamble.matchAll(new RegExp("^\\s*(?:Urteil|Beschluss)\\s+vom\\s+" + datePattern, "gmu"))].at(-1);
  const date = announced ? isoDate(announced) : decided ? isoDate(decided) : titledDate ? isoDate(titledDate) : null;
  if (announced && decided && isoDate(announced) !== isoDate(decided)) return null;
  const tail = proceeding.slice(at + orderStart[0].length);
  const end = tail.search(/^\s*(?:G\s*r\s*ü\s*n\s*d\s*e|Entscheidungsgründe|European Case Law Identifier \(ECLI\))\s*:?\s*$/imu);
  const order = (end >= 0 ? tail.slice(0, end) : tail).trim();
  if (order.length > 20_000 || (!order && end < 0)) return null;
  return { header, order, date, dockets };
}

export function publishedGermanJoinedDockets(sourceKey: string, metadata: unknown) {
  if (sourceKey !== "de-bverfg" || !metadata || typeof metadata !== "object") return [];
  const entry = (metadata as Record<string, unknown>).bverfgJoinedDockets;
  if (!entry || typeof entry !== "object") return [];
  const { policy, dockets } = entry as Record<string, unknown>;
  if (policy !== GERMANY_JOINED_POLICY || !Array.isArray(dockets) || dockets.length < 2 ||
      dockets.some(value => typeof value !== "string" || normalizeCaseNumber(sourceKey, value) !== value) ||
      new Set(dockets).size !== dockets.length) return [];
  return dockets as string[];
}
