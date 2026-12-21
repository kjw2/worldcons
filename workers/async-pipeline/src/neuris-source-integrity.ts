import { load } from "cheerio";
import { NEURIS_TEXT_POLICY, protectPinpoints, type NeurisTextPolicy } from "./neuris-text";
import { bverfgOfficialDecisionUrl } from "../../../lib/ingest/official-source-verify";

/** Narrow, fail-closed comparisons; no body or personal information is logged. */
export function suspectNeurisDissentHeadingOnly(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const s = value.replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ").trim();
  return s.length <= 600 && /^(?:Abweichende Meinung|Sondervotum)\b[^.!?]{1,230}\bvom\s+\d{1,2}\.\s+\p{L}+\s+20\d{2}\s*[-–—]\s*[12]\s+Bv\p{L}+\s+\d+\/\d{2,4}(?:\s+(?:["„“«][^"“»]{1,200}["“”»]))?\s*[-–—]?\s*$/iu.test(s);
}
function compact(s: string) {
  return s.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/gu,"-")
    .replace(/[\u201c\u201d\u201e\u00ab\u00bb]/gu,'"').replace(/[\u2018\u2019]/gu,"'")
    .replace(/\u00ad/gu,"").replace(/\s+/gu,"");
}
/** Exact known archived decision only, never approximate text matching. */
export function compareChurchBurdenDecision(officialText: string, raw: Record<string,unknown>) {
  const ecli="ecli:de:bverfg:2026:rk20261008.2bvr052424";
  const docketKeys=(xs: string[])=>[...new Set(xs.map(s=>s.replace(/\s+/gu,"").toLowerCase()))].sort().join("|");
  const expected=["2 BvR 524/24","2 BvR 1577/23","2 BvR 1629/23"];
  if (String(raw.ecli).toLowerCase()!==ecli || raw.gericht!=="BVerfG" || raw.courtName!=="BVerfG" ||
      raw.datum!=="2026-10-08" || raw.dokumentNummer!=="KVRE467432601" || raw.dokumenttyp!=="Nichtannahmebeschluss" ||
      !Array.isArray(raw.aktenzeichenListe) || raw.aktenzeichenListe.some(x=>typeof x!=="string") ||
      docketKeys(raw.aktenzeichenListe as string[])!==docketKeys(expected) ||
      typeof raw.tenor!=="string" || !raw.tenor.trim() || typeof raw.gruende!=="string" ||
      ["leitsatz","tatbestand","entscheidungsgruende","abweichendeMeinung","sonstigerLangtext"].some(k=>raw[k]!=null&&String(raw[k]).trim())) return null;
  const ls=officialText.split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
  const start=ls.findIndex(s=>/^G\s*r\s*ü\s*n\s*d\s*e\s*:\s*$/iu.test(s));
  const stop=ls.findIndex(s=>s==="European Case Law Identifier (ECLI):");
  if(start<1||stop<=start||ls[stop+1]?.toLowerCase()!==ecli) return null;
  const header=ls.slice(0,start);
  const dockets=header.flatMap(s=>s.match(/^[-–—]\s*([12]\s+Bv\p{L}+\s+\d+\/\d{2,4})\s*[-–—]$/iu)?.[1]??[]);
  if(docketKeys(dockets)!==docketKeys(expected)||!compact(header.join(" ")).endsWith(compact(raw.tenor))) return null;
  const reason=ls.slice(start+1,stop);
  if(reason.slice(-3).join(" ")!=="Langenfeld Fetzer Offenloch"||!["Langenfeld","Fetzer","Offenloch"].every(n=>header.join(" ").includes(n)))return null;
  const numbered=reason.slice(0,-3),numbers=numbered.filter(s=>/^\d+$/u.test(s));
  if(numbers.length!==78||!numbers.every((s,i)=>Number(s)===i+1))return null;
  const a=compact(numbered.filter(s=>!/^\d+$/u.test(s)).join(" "));
  // This one known archived rendering splits a single word. No fuzzy match.
  const b=compact(raw.gruende).replace("gewähr-leistete","gewährleistete");
  return a===b&&a.length===60242?{ecli,reasonText:a,tenorText:compact(raw.tenor),paragraphs:78}:null;
}

export const NEURIS_OFFICIAL_POLICY = "bverfg-neuris-official-completeness-v1";
export const NEURIS_OFFICIAL_HTML_MAX_BYTES = 3_000_000;

const DISSENT_TITLE = /^(?:Abweichende Meinung|Sondervotum)(?:\s|:|$)/iu;
const REASONS_TITLE = /^(?:G\s*r\s*ü\s*n\s*d\s*e|Entscheidungsgründe)\s*:\s*$/iu;
const OUTLINE_TITLE = /^(?:[A-Z]|[IVXLCDM]{1,6})\.$/u;
const UNSUPPORTED_MARKUP = "script,style,noscript,template,iframe,object,embed,svg,canvas,img,table,[hidden],[aria-hidden=true],[style]";
const BLOCK_TAGS = "address,blockquote,br,div,dl,dt,dd,h1,h2,h3,h4,h5,h6,li,ol,p,section,ul";
const DOCKET = /\b([12])\s+Bv([a-z]+)\s+([1-9]\d{0,6})\/(\d{2}|\d{4})(?![\d/])/giu;
const GERMAN_MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

export function screenNeurisPrivateAiSource(body: string) {
  const patterns = {
    email: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu,
    iban: /\bDE(?:\s*\d){20}\b/gu,
    phone: /\b(?:Telefon|Tel\.|Mobiltelefon|Fax|Handynummer|Rufnummer)\s*[:.]?\s*(?:\+49|0049|0)[\d\s/()-]{6,}/giu,
    birthDate: /\b(?:geboren\s+am|Geburtsdatum)\s*:?\s*\d{1,2}\.\s*\d{1,2}\.\s*\d{4}/giu,
    address: /\b(?:wohnhaft|Wohnanschrift|Privatanschrift)\s*(?:in|:)?\s*[^\n.;]{0,90}\d{1,4}\b/giu,
  };
  return Object.fromEntries(Object.entries(patterns).map(([name, pattern]) => [name, [...body.matchAll(pattern)].length]));
}

function words(value: string) {
  return value.normalize("NFC").replace(/\u00ad/gu, "")
    .replace(/[\u2010-\u2015\u2212]/gu, "-").replace(/[„“”«»]/gu, '"').replace(/[‘’‚]/gu, "'")
    .replace(/\s+/gu, " ").trim();
}

function textLines(text: string) {
  return text.split(/\r?\n/u).map(line => line.replace(/[^\S\n]+/gu, " ").trim()).filter(Boolean);
}

function fragmentLines(html: string) {
  const $ = load(html, {}, false);
  $(BLOCK_TAGS).before("\n").after("\n");
  return textLines($.root().text());
}

// Ignore spacing around punctuation while preserving every word and punctuation token.
function lexicalText(value: string) {
  return words(value).match(/\p{N}+(?:[.,]\p{N}+)+|[\p{L}\p{M}\p{N}]+|[^\s]/gu)?.join(" ") ?? "";
}

function apiLines(value: string, policy: NeurisTextPolicy) {
  // NeuRIS plain text often includes legal pinpoints such as "<C>" and "<64>".
  return /<\/(?:p|div|span|strong|em|b|i|a|h[1-6]|ol|ul|li)\s*>|<br\s*\/?>/iu.test(value)
    ? fragmentLines(protectPinpoints(value, policy)) : textLines(value);
}

function signedNames(text: string[]) {
  return text.length > 0 && new Set(text).size === text.length &&
    text.every(name => /^\p{Lu}[\p{L}'’\-]*(?: \p{L}[\p{L}'’\-]*){0,4}$/u.test(name));
}

type SourceSection = { text: string; paragraphs: number };

function section(lines: string[], allowHeading: boolean): SourceSection | null {
  const content = allowHeading && REASONS_TITLE.test(lines[0] ?? "") ? lines.slice(1) : lines;
  let paragraphs = 0;
  for (const [index, line] of content.entries()) {
    if (!/^\d+$/u.test(line)) continue;
    if (line !== String(++paragraphs) || !/\p{L}/u.test(content[index + 1] ?? "")) return null;
  }
  const text = words(content.filter(line => !/^\d+$/u.test(line)).join(" "));
  return { text, paragraphs };
}

function officialSection(html: string, lines: string[], allowHeading: boolean) {
  const $ = load(html, {}, false);
  const anchors = $(".is-anchor");
  const content = section(lines, allowHeading);
  if (content?.paragraphs !== anchors.length ||
      anchors.toArray().some((node, index) => $(node).attr("id") !== String(index + 1) || words($(node).text()) !== String(index + 1)))
    return null;
  return content;
}

function sameSection(api: SourceSection | null, official: SourceSection | null) {
  return api && official && lexicalText(api.text) === lexicalText(official.text) &&
    (!api.paragraphs || api.paragraphs === official.paragraphs);
}

function docketStem(match: RegExpMatchArray) {
  return (match[1] + "bv" + match[2] + match[3].padStart(4, "0") + match[4].slice(-2)).toLowerCase();
}

function docketIdentity(match: RegExpMatchArray, decisionYear: number) {
  const shortYear = Number(match[4]);
  const year = Math.floor(decisionYear / 100) * 100 + shortYear;
  return docketStem(match) + "/" + (match[4].length === 4 ? shortYear : year > decisionYear ? year - 100 : year);
}

type IntegrityMismatch = "official_identity" | "official_structure" | "official_dockets" |
  "order_mismatch" | "reasons_mismatch" | "lead_note_mismatch" | "dissent_mismatch" |
  "dissent_truncated" | "source_identifiers_require_review";

type CourtOpinion = { heading: string[]; lines: string[]; names: string[]; section: SourceSection };

function headingEnd(lines: string[], start: number, title: string, maxLines: number) {
  for (let end = start + 1; end <= Math.min(lines.length, start + maxLines); end++) {
    if (lexicalText(lines.slice(start, end).join(" ")) === title) return end;
  }
  return -1;
}

function matchesNumberedPrefix(lines: string[], official: CourtOpinion) {
  const partial = section(lines, false);
  if (!partial?.paragraphs || partial.paragraphs >= official.section.paragraphs) return false;
  // Bound the prefix at the next independently verified official anchor. An
  // unnumbered fragment, mid-paragraph cut or premature signature is ambiguous.
  const next = official.lines.indexOf(String(partial.paragraphs + 1));
  return next > 0 && lexicalText(lines.join(" ")) === lexicalText(official.lines.slice(0, next).join(" "));
}

function opinionMatches(lines: string[], official: CourtOpinion) {
  const { names } = official;
  const withoutSignature = words(lines.slice(-names.length).join(" ")) === words(names.join(" "))
    ? lines.slice(0, -names.length) : lines;
  const content = section(withoutSignature, false);
  if (!content) return false;
  if (content.paragraphs) return lexicalText(withoutSignature.join(" ")) === lexicalText(official.lines.join(" "));
  const text = lexicalText(lines.join(" "));
  return sameSection(content, official.section) ||
    text === lexicalText(official.section.text + " " + names.join(" "));
}

function renderOpinion(opinion: CourtOpinion) {
  return [...opinion.heading, ...opinion.lines, ...opinion.names].join("\n");
}

/**
 * Compare independently acquired API fields and court HTML. Repairs use only
 * explicitly delimited, numbered and signed court opinions in court order.
 */
export function compareNeurisOfficialSource(
  identity: { ecli: string | null; decisionDate: string; dockets: string[] },
  api: Record<string, unknown>,
  official: { url: string; html: string },
  textPolicy: NeurisTextPolicy = NEURIS_TEXT_POLICY,
): { state: "rejected"; reason: IntegrityMismatch } |
  { state: "equal" | "supplemented_missing_dissent" | "supplemented_title_only_dissent" |
    "supplemented_partial_dissent" | "supplemented_multiple_dissent"; body: string; appendix: string; dissentParagraphs: number } {
  const reject = (reason: IntegrityMismatch) => ({ state: "rejected", reason } as const);
  const url = bverfgOfficialDecisionUrl(identity.ecli, identity.decisionDate);
  if (!url || !identity.ecli || url !== official.url) return reject("official_identity");
  if (!/<\/main\s*>/iu.test(official.html) || !/<\/html\s*>\s*$/iu.test(official.html) ||
      /[\u0000\ufffd]/u.test(official.html)) return reject("official_structure");
  const $ = load(official.html);
  const main = $("main");
  const decision = main.find(".c-decision");
  const ecliLabel = main.find(".l-widget__headline").filter((_, element) =>
    words($(element).text()) === "European Case Law Identifier (ECLI):");
  const ecliContent = ecliLabel.closest(".l-widget").children(".l-widget__content");
  if (ecliLabel.length !== 1 || ecliContent.length !== 1 || ecliContent.find(UNSUPPORTED_MARKUP).length)
    return reject("official_identity");
  const printed = words(ecliContent.text()).toLowerCase();
  const canonical = identity.ecli.toLowerCase();
  // Only the redundant year segment may be absent. The exact URL (above),
  // API, court heading, docket set and complete body must still agree.
  if (printed !== canonical && (
    printed !== canonical.replace(/^ecli:de:bverfg:20\d{2}:/u, "ecli:de:bverfg:") ||
    api.gericht !== "BVerfG" || api.courtName !== "BVerfG" ||
    typeof api.ecli !== "string" || api.ecli.toLowerCase() !== canonical ||
    api.datum !== identity.decisionDate || !Array.isArray(api.aktenzeichenListe) ||
    !api.aktenzeichenListe.length || (main.text().match(/ECLI:DE:BVerfG:/giu) ?? []).length !== 1
  )) return reject("official_identity");
  const rubrum = decision.children(".c-decision__rubrum");
  const tenor = decision.children(".c-decision__tenor");
  const reasons = decision.children(".c-decision__reasons");
  const principles = decision.children(".c-decision__principles");
  const dissentList = decision.children(".c-decision__sondervota");
  const dissent = dissentList.children(".c-decision__sondervotum");
  const panel = decision.children(".c-decision__judges");
  if (main.length !== 1 || decision.length !== 1 || rubrum.length !== 1 || tenor.length !== 1 ||
      reasons.length > 1 || principles.length > 1 || panel.length > 1 || dissentList.length > 1 ||
      main.find(".c-decision__tenor,.c-decision__reasons,.c-decision__rubrum,.c-decision__principles").length !==
        2 + reasons.length + principles.length ||
      main.find(".c-decision__sondervota,.c-decision__sondervotum").length !== dissentList.length + dissent.length ||
      (dissentList.length > 0 && !dissent.length) || dissentList.children().length !== dissent.length ||
      dissentList.contents().toArray().some(node => node.type === "text" && node.data.trim()) ||
      decision.find(UNSUPPORTED_MARKUP).length ||
      decision.children().not(".c-related,.c-decision__principles,.c-decision__rubrum,.c-decision__tenor,.c-decision__reasons,.c-decision__judges,.c-decision__sondervota").length)
    return reject("official_structure");
  // A heading outside the court's separate opinion section is unresolved.
  if (decision.find("h1,h2,h3,h4,h5,h6,p").filter((_, element) =>
    !$(element).closest(".c-decision__sondervotum").length && DISSENT_TITLE.test(words($(element).text()))).length)
    return reject("official_structure");

  const header = fragmentLines(rubrum.html() ?? "");
  const headerEnd = header.findIndex(line => /^(?:IM NAMEN DES VOLKES|In de[mn] Verfahren\b)/u.test(line));
  if (header[0] !== "BUNDESVERFASSUNGSGERICHT" || headerEnd < 2 ||
      !/(?:beschlossen|entschieden|für Recht erkannt)\s*:\s*$/u.test(header.at(-1) ?? "")) return reject("official_structure");
  const decisionYear = Number(identity.decisionDate.slice(0, 4));
  const expectedDockets = identity.dockets.map(docket => {
    const [match] = words(docket).matchAll(DOCKET);
    return match?.[0] === words(docket) ? docketIdentity(match, decisionYear) : null;
  });
  const officialDockets = [...header.slice(1, headerEnd).join(" ").matchAll(DOCKET)].map(match => docketIdentity(match, decisionYear));
  const ecliDocket = identity.ecli.toLowerCase().split(".").at(-1);
  if (expectedDockets.includes(null) || new Set(expectedDockets).size !== expectedDockets.length ||
      expectedDockets.filter(docket => docket?.split("/")[0] === ecliDocket).length !== 1 ||
      officialDockets.sort().join("|") !== expectedDockets.sort().join("|")) return reject("official_dockets");
  if ([api.abweichendeEclis, api.abweichendeAktenzeichen].some(value =>
    value != null && value !== "" && !(Array.isArray(value) && value.length === 0))) return reject("official_identity");
  if ((api.ecli != null && String(api.ecli).toLowerCase() !== identity.ecli.toLowerCase()) ||
      (api.datum != null && api.datum !== identity.decisionDate)) return reject("official_identity");
  if (api.aktenzeichenListe != null) {
    if (!Array.isArray(api.aktenzeichenListe)) return reject("official_dockets");
    const apiDockets = api.aktenzeichenListe.map(docket => {
      if (typeof docket !== "string") return null;
      const trimmed = words(docket);
      const [match] = trimmed.matchAll(DOCKET);
      return match?.[0] === trimmed ? docketIdentity(match, decisionYear) : null;
    });
    if (apiDockets.includes(null) || apiDockets.sort().join("|") !== expectedDockets.join("|")) return reject("official_dockets");
  }
  if (api.aktenzeichen != null && api.aktenzeichen !== "") {
    const primary = typeof api.aktenzeichen === "string" ? words(api.aktenzeichen) : "";
    const [match] = primary.matchAll(DOCKET);
    if (!match || match[0] !== primary || !expectedDockets.includes(docketIdentity(match, decisionYear)))
      return reject("official_dockets");
  }

  const fields = ["leitsatz", "tenor", "tatbestand", "entscheidungsgruende", "gruende", "abweichendeMeinung"] as const;
  if (fields.some(field => api[field] != null && (typeof api[field] !== "string" ||
    /[\u0000\ufffd]/u.test(api[field]) || load(api[field], {}, false)(UNSUPPORTED_MARKUP).length)))
    return reject("official_structure");
  const parts = Object.fromEntries(fields.map(field => [field, apiLines(String(api[field] ?? ""), textPolicy)]));
  if (String(api.sonstigerLangtext ?? "").trim()) return reject("official_structure");
  if (Object.values(screenNeurisPrivateAiSource([...Object.values(parts).flat(), decision.text()].join("\n"))).some(Boolean))
    return reject("source_identifiers_require_review");

  const order = words(fragmentLines(tenor.html() ?? "").join(" "));
  if (!/\p{L}/u.test(order) || lexicalText(order) !== lexicalText(parts.tenor.join(" "))) return reject("order_mismatch");
  const majorityLines = fragmentLines(reasons.html() ?? "");
  const majority = officialSection(reasons.html() ?? "", majorityLines, true);
  const judges = fragmentLines(panel.html() ?? "");
  if (!reasons.length && (!signedNames(judges) || judges.some(name => !header.join(" ").includes(name))))
    return reject("official_structure");
  const reasonParts = [...parts.tatbestand, ...parts.entscheidungsgruende, ...parts.gruende];
  const apiReasons = section(reasonParts, true);
  // The API can omit standalone HTML outline labels such as A. and III.
  reasons.children("h2,h3,h4,h5,h6").filter((_, element) => OUTLINE_TITLE.test(words($(element).text()))).remove();
  const reasonsWithoutOutline = section(fragmentLines(reasons.html() ?? ""), true);
  if (!majority || (reasons.length && !majority.text) ||
      (!sameSection(apiReasons, majority) && !sameSection(apiReasons, reasonsWithoutOutline)))
    return reject("reasons_mismatch");

  // The published citation supplies a second bound on numbered majority paragraphs.
  const citation = main.find(".l-widget__headline").filter((_, element) => words($(element).text()) === "Zitiervorschlag:");
  const citedRange = words(citation.closest(".l-widget").children(".l-widget__content").text()).match(/\bRn\.\s*(\d+)\s*-\s*(\d+)\b/u);
  if (citation.length > 1 || (citedRange && (Number(citedRange[1]) !== 1 || Number(citedRange[2]) !== majority?.paragraphs)))
    return reject("official_structure");

  let leadNote = fragmentLines(principles.html() ?? "");
  if (/^Leit(?:satz|sätze)\s+(?:zum|zu dem)\s/u.test(leadNote[0] ?? "")) {
    leadNote = leadNote.slice(1);
    if (/^-\s*[12]\s+Bv/iu.test(words(leadNote[0] ?? ""))) {
      const dockets = [...leadNote[0].matchAll(DOCKET)];
      if (!dockets.length || dockets.some(match => !expectedDockets.includes(docketIdentity(match, decisionYear))))
        return reject("lead_note_mismatch");
      leadNote = leadNote.slice(1);
    }
    if (leadNote[0] && header.slice(1, headerEnd).includes(leadNote[0])) leadNote = leadNote.slice(1);
  }
  const officialLead = lexicalText(leadNote.join(" "));
  const apiLead = lexicalText(parts.leitsatz.join(" "));
  if (officialLead !== apiLead) {
    // Some API renders append bare locators after the lead note's final sentence.
    const locators = officialLead && /[.!?]$/u.test(officialLead) && apiLead.startsWith(officialLead + " ")
      ? apiLead.slice(officialLead.length + 1) : "";
    if (!/^[1-9]\d{0,3}(?: [1-9]\d{0,3}){0,7}$/u.test(locators) ||
        locators.split(" ").some(number => Number(number) > (majority?.paragraphs ?? 0))) return reject("lead_note_mismatch");
  }

  const bodyParts = fields.map(field => parts[field].join("\n"));
  const renderBody = (texts: string[]) => [...new Set(texts.filter(Boolean))].join("\n\n");
  const body = renderBody(bodyParts);
  const dissentLines = parts.abweichendeMeinung;
  const apiDissent = lexicalText(dissentLines.join(" "));
  if (!dissent.length) return apiDissent ? reject("dissent_mismatch") : { state: "equal", body, appendix: "", dissentParagraphs: 0 };
  const opinions = new Map<string, CourtOpinion>();
  for (const element of dissent.toArray()) {
    const block = $(element);
    const heading = block.children("h2");
    const signature = block.children(".c-decision__judges");
    const names = fragmentLines(signature.html() ?? "");
    const headingLines = fragmentLines(heading.html() ?? "");
    const title = words(headingLines.join(" "));
    const titleTokens = lexicalText(title);
    const date = /\bvom\s+(\d{1,2})\.\s*(\p{L}+)\s+(20\d{2})\b/u.exec(title);
    const titleDate = date && [date[3], String(GERMAN_MONTHS.indexOf(date[2]) + 1).padStart(2, "0"), date[1].padStart(2, "0")].join("-");
    if (opinions.has(titleTokens) || heading.length !== 1 || !DISSENT_TITLE.test(title) || signature.length !== 1 ||
        !heading.is(block.children().first()) || !signature.is(block.children().last()) ||
        !signedNames(names) || names.some(name => !judges.includes(name)) ||
        (/\bder Richter(?:in|innen)?\b|\bdes Richters\b/u.test(title) && names.some(name => !title.includes(name))) ||
        (/\bvom\b/u.test(title) && titleDate !== identity.decisionDate) ||
        [...title.matchAll(DOCKET)].some(match => !expectedDockets.includes(docketIdentity(match, decisionYear)))) return reject("dissent_mismatch");
    heading.remove();
    signature.remove();
    const opinionHtml = block.html() ?? "";
    const lines = fragmentLines(opinionHtml);
    const opinion = officialSection(opinionHtml, lines, false);
    if (!majority.text || !opinion?.paragraphs || !/[.!?]["”’)]?$/u.test(opinion.text) ||
        lines.some(line => DISSENT_TITLE.test(line) || /^(?:\[\s*)?(?:…|\.{3}|Auszug|gekürzt)(?:\s*\])?$/iu.test(line)))
      return reject("dissent_truncated");
    opinions.set(titleTokens, { heading: headingLines, lines, names, section: opinion });
  }

  const entries = [...opinions];
  const dissentParagraphs = entries.reduce((total, [, opinion]) => total + opinion.section.paragraphs, 0);
  const officialAppendix = entries.map(([, opinion]) => renderOpinion(opinion)).join("\n\n");
  const bodyWithoutOpinion = renderBody(bodyParts.slice(0, -1));
  if (!apiDissent) return { state: "supplemented_missing_dissent", body, appendix: officialAppendix, dissentParagraphs };
  if (entries.length > 1) {
    // Every supplied opinion must have a unique exact heading in court order.
    const starts = dissentLines.flatMap((line, index) => DISSENT_TITLE.test(line) ? [index] : []);
    if (starts[0] !== 0) return reject("dissent_mismatch");
    let previous = -1;
    let recovered = starts.length !== entries.length;
    for (const [index, start] of starts.entries()) {
      const limit = starts[index + 1] ?? dissentLines.length;
      const segment = dissentLines.slice(start, limit);
      const matches = entries.flatMap(([title, opinion], position) => {
        const end = headingEnd(segment, 0, title, opinion.heading.length + 1);
        return end > 0 ? [{ position, opinion, end }] : [];
      });
      const match = matches[0];
      if (matches.length !== 1 || match.position <= previous) return reject("dissent_mismatch");
      previous = match.position;
      const lines = segment.slice(match.end);
      if (lines.length && opinionMatches(lines, match.opinion)) continue;
      if (lines.length && !matchesNumberedPrefix(lines, match.opinion)) return reject("dissent_mismatch");
      recovered = true;
    }
    return recovered ? { state: "supplemented_multiple_dissent", body: bodyWithoutOpinion, appendix: officialAppendix, dissentParagraphs }
      : { state: "equal", body, appendix: "", dissentParagraphs };
  }

  const [[titleTokens, officialOpinion]] = entries;
  const { heading: headingLines, names, section: opinion } = officialOpinion;
  const appendix = [...officialOpinion.lines, ...names].join("\n");
  if (apiDissent === titleTokens) return { state: "supplemented_title_only_dissent", body, appendix, dissentParagraphs };
  // Compare complete opinion text, allowing presentation-only paragraph markers.
  const contentAt = headingEnd(dissentLines, 0, titleTokens, headingLines.length + 1);
  const explicitHeading = contentAt >= 0;
  const apiContent = explicitHeading ? dissentLines.slice(contentAt) : dissentLines;
  const withoutSignature = words(apiContent.slice(-names.length).join(" ")) === words(names.join(" "))
    ? apiContent.slice(0, -names.length) : apiContent;
  const apiOpinion = section(withoutSignature, false);
  const opinionTokens = lexicalText(opinion.text);
  const flatOpinion = apiDissent.startsWith(titleTokens + " ") ? apiDissent.slice(titleTokens.length + 1) : "";
  if ((explicitHeading && sameSection(apiOpinion, opinion)) || flatOpinion === opinionTokens ||
      flatOpinion === opinionTokens + " " + lexicalText(names.join(" ")))
    return { state: "equal", body, appendix: "", dissentParagraphs };
  if (!explicitHeading && !flatOpinion && sameSection(apiOpinion, opinion)) {
    const labeled = renderBody([...bodyParts.slice(0, -1), [...headingLines, ...dissentLines].join("\n")]);
    return { state: "equal", body: labeled, appendix: "", dissentParagraphs };
  }
  if (explicitHeading && matchesNumberedPrefix(apiContent, officialOpinion))
    return { state: "supplemented_partial_dissent", body: bodyWithoutOpinion, appendix: officialAppendix, dissentParagraphs };
  const prefix = apiOpinion && !flatOpinion ? lexicalText(apiOpinion.text) : flatOpinion;
  if (prefix && opinionTokens.startsWith(prefix + " ")) return reject("dissent_truncated");
  return reject("dissent_mismatch");
}
