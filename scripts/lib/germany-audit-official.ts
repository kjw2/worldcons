import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { load } from "cheerio";
import { parseRobotsTxt, robotsDelayMs } from "../../lib/crawler/robots";

export const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export const courtOrigin = "https://www.bundesverfassungsgericht.de";
const agent = "ConstitutionalCourtCurationBot/0.1 (+https://worldcons.cclib.workers.dev/)";
const spacing = 30_000;

export function auditTextKey(value: string) {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim();
}

const months = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const docketPattern = /\b[12]\s*Bv[A-Za-z]+\s*\d{1,7}\s*\/\s*\d{2,4}\b/giu;
export const dockets = (value: string) => [...new Set([...value.matchAll(docketPattern)].map(match => match[0].replace(/\s+/gu, "").toLowerCase()))].sort();

function dates(value: string) {
  return [...new Set([...value.matchAll(/\b(\d{1,2})\.\s+(\p{L}+)\s+(\d{4})\b/gu)]
    .filter(match => months.includes(match[2])).map(([, day, month, year]) =>
      `${year}-${String(months.indexOf(month) + 1).padStart(2, "0")}-${day.padStart(2, "0")}`))].sort();
}

const ecliLabel = /^[ \t]*European Case Law Identifier \(ECLI\):[ \t]*\r?$/imu;
const ecliToken = /\bECLI:DE:BVerfG:\d{4}:[a-z]{2}\d{8}\.[a-z0-9]+\b/iu;
const dissentWord = /\b(?:Abweichende\s+Meinung|Sondervot(?:um|en|a))\b/iu;
const dissentHeading = /^[ \t]*(?:Abweichende[ \t]+Meinung|Sondervotum)(?:[ \t]+(?:der|des|von)\b|[ \t]*:?[ \t]*\r?$)/gimu;

export function inspectCourtText(text: string) {
  const label = ecliLabel.exec(text);
  const foot = label ? text.slice(label.index + label[0].length) : "";
  const ecli = foot.trimStart().match(/^ECLI:DE:BVerfG:\d{4}:[a-z]{2}\d{8}\.[a-z0-9]+\b/iu)?.[0].toLowerCase() ?? null;
  const end = label?.index ?? text.length;
  const start = text.search(/^[ \t]*(?:Leits(?:atz|ätze)\b|BUNDESVERFASSUNGSGERICHT[\s\u00a0]*$)/mu);
  const rubrumAt = text.search(/^[ \t]*BUNDESVERFASSUNGSGERICHT[\s\u00a0]*$/mu);
  const block = rubrumAt >= 0 && rubrumAt < end ? text.slice(rubrumAt, end) : "";
  const headerEnd = block.search(/^\s*(?:IM NAMEN DES VOLKES|In de[mn] Verfahren|über die Verfassungsbeschwerde)\b/mu);
  const header = headerEnd > 0 ? block.slice(0, headerEnd) : block.slice(0, 550);
  const decision = start >= 0 && start < end ? auditTextKey(text.slice(start, end)) : null;
  const headings = [...text.slice(0, end).matchAll(dissentHeading)].map(match => match.index!);
  const reasonsAt = text.search(/^[ \t]*(?:G[ \t]*r[ \t]*ü[ \t]*n[ \t]*d[ \t]*e|Entscheidungsgründe)[ \t]*:?[ \t]*\r?$/imu);
  const orderAt = text.search(/(?:beschlossen|entschieden|für Recht erkannt)[ \t]*:/iu);
  const order = orderAt >= 0 && orderAt < reasonsAt ? text.slice(orderAt, reasonsAt).replace(/^[^:]+:/u, "") : null;
  const decisionLead = rubrumAt >= 0 && orderAt > rubrumAt ? text.slice(Math.max(rubrumAt, orderAt - 450), orderAt) : "";
  const announcedDates = dates([...decisionLead.matchAll(/\bam\s+(\d{1,2}\.\s+\p{L}+\s+\d{4})(?=[\s,]|$)/gu)]
    .map(match => match[1]).join("\n"));
  const citation = foot.split(/Zitiervorschlag\s*:/iu)[1] ?? "";
  const range = /\bRn\.\s*(\d+)(?:\s*[-–]\s*(\d+))?/u.exec(citation);
  const majorityEnd = headings.find(offset => offset > reasonsAt) ?? end;
  const numberLines = reasonsAt >= 0 ? [...text.slice(reasonsAt, majorityEnd).matchAll(/^[ \t]*(\d+)[ \t]*\r?$/gmu)].map(m => Number(m[1])) : [];
  let sequential = 0;
  for (const n of numberLines) if (n === sequential + 1) sequential++;
  return {
    decisionHash: decision ? sha(decision) : null,
    tailHash: sha(auditTextKey(text.slice(Math.max(0, end - 600), end))),
    ecli, unlabeledEcli: ecli ? null : text.match(ecliToken)?.[0].toLowerCase() ?? null,
    headerDockets: dockets(header), citationDockets: dockets(citation.split(/\bRn\./u)[0]),
    dates: dates([text.slice(0, Math.max(rubrumAt, 0)), header, citation.split(/\bRn\./u)[0]].join("\n")),
    announcedDate: announcedDates.length === 1 ? announcedDates[0] : null,
    orderAt: orderAt < end ? orderAt : -1, orderHash: order ? sha(auditTextKey(order)) : null,
    reasonsAt: reasonsAt < end ? reasonsAt : -1, dissentAt: headings,
    dissentMention: dissentWord.test(text.slice(0, end)), footer: !!ecli,
    citedLastParagraph: range ? Number(range[2] ?? range[1]) : null, sequentialParagraphs: sequential,
  };
}

export function officialMainText(html: string) {
  if (!/<\/main\s*>/iu.test(html) || !/<\/html\s*>\s*$/iu.test(html) || /[\u0000\ufffd]/u.test(html)) return null;
  const $ = load(html);
  const main = $("main");
  if (main.length !== 1 || main.find(".c-decision").length !== 1) return null;
  main.find("script,style,template,noscript").remove();
  main.find("address,blockquote,br,div,dl,dt,dd,h1,h2,h3,h4,h5,h6,li,ol,p,section,ul").before("\n").after("\n");
  return main.text();
}

export function inspectOfficialSections(html: string) {
  const $ = load(html);
  const decision = $("main .c-decision");
  const order = decision.children(".c-decision__tenor");
  const reasons = decision.children(".c-decision__reasons");
  const opinions = decision.children(".c-decision__sondervota").children(".c-decision__sondervotum");
  const orderText = order.find("p,li").toArray().map(node => auditTextKey($(node).text())).filter(Boolean).join(" ");
  return { orderHash: order.length === 1 && orderText ? sha(orderText) : null,
    ordersProceduralDismissal: /\bwerden verworfen\b/iu.test(orderText) && /\bsind unzulässig\b/iu.test(reasons.text()),
    opinionCount: opinions.length, reasonAnchors: reasons.find(".is-anchor").length,
    opinionAnchors: opinions.toArray().map(node => $(node).find(".is-anchor").length) };
}

export class BoundedCourtReader {
  private robots?: Promise<string>;
  private nextStart = 0;
  private stopReason: string | null = null;

  private async get(url: string, accept: string, limit: number, spacingMs: number) {
    await delay(Math.max(this.nextStart - Date.now(), 0));
    this.nextStart = Date.now() + spacingMs;
    let res: Response;
    try {
      res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": agent, accept } });
    } catch (cause) {
      const code = (cause as { cause?: { code?: string } }).cause?.code ?? (cause as Error).name;
      throw Error(`fetch_${code}`);
    }
    if (res.status === 429 || res.status === 503 || res.headers.has("retry-after")) this.stopReason = `deferred_after_http_${res.status}`;
    if (!res.ok || res.redirected) throw Error(`http_${res.status}`);
    if (res.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== accept) throw Error("unexpected_content_type");
    if (Number(res.headers.get("content-length")) > limit || !res.body) throw Error("response_size_or_body");
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > limit) throw Error("response_size_limit");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    if (!bytes) throw Error("empty_response");
    return Buffer.concat(chunks);
  }

  private async readDocument(url: string, accept: string, limit: number) {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    if (new URL(url).origin !== courtOrigin) throw Error("invalid_court_origin");
    if (this.stopReason) throw Error(this.stopReason);
    this.robots ??= this.get(`${courtOrigin}/robots.txt`, "text/plain", 512_000, spacing)
      .then(bytes => decoder.decode(bytes)).catch(cause => { throw Error(`robots_${(cause as Error).message}`); });
    const robots = await this.robots;
    const policy = parseRobotsTxt(robots, url, agent);
    if (!policy.allowed) throw Error("robots_disallowed");
    const interval = robotsDelayMs(policy, spacing);
    if (interval > 60_000) throw Error("robots_delay_exceeds_audit_window");
    this.nextStart += interval - spacing;
    const bytes = await this.get(url, accept, limit, spacing);
    return { data: bytes, bytes: bytes.length, sha256: sha(bytes), robotsSha256: sha(robots), spacingMs: interval,
      fetchedAt: new Date().toISOString() };
  }

  async read(url: string) {
    const { data, ...receipt } = await this.readDocument(url, "text/html", 3_000_000);
    return { html: new TextDecoder("utf-8", { fatal: true }).decode(data), ...receipt };
  }

  async readPdf(url: string) {
    const { data, ...receipt } = await this.readDocument(url, "application/pdf", 3_000_000);
    if (!data.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw Error("invalid_pdf");
    return { pdf: data, ...receipt };
  }
}
