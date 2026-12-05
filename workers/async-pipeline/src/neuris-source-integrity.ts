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
