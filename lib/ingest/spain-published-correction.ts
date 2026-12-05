import sourceChecks from "../../docs/operations/worldcons-spain-five-source-recheck-20261204.json";
import drafts from "../../docs/operations/worldcons-spain-five-corrected-summaries-20261204.json";
import batch1SourceChecks from "../../docs/operations/worldcons-spain-p3-3-batch1-source-recheck-20261204.json";
import batch1Drafts from "../../docs/operations/worldcons-spain-p3-3-batch1-corrected-summaries-20261204.json";
import batch2SourceChecks from "../../docs/operations/worldcons-spain-p3-3-batch2-source-recheck-20261205.json";
import batch2Drafts from "../../docs/operations/worldcons-spain-p3-3-batch2-corrected-summaries-20261205.json";
import { SummarySchema } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";

export const SPAIN_PUBLISHED_CORRECTION_POLICY="worldcons.spain-published-summary-correction.v1";
export const SPAIN_CORRECTION_SOURCE="es-tribunal-constitucional";
type Row=Record<string,unknown>;
export const spainCorrectionObject=(v:unknown):Row=>{
  if(typeof v==="string")try{return spainCorrectionObject(JSON.parse(v));}catch{return {};}
  return v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
};
export async function spainCorrectionSha(s:string) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))].map(x=>x.toString(16).padStart(2,"0")).join("");
}
export function compactSpanish(s:string) {
  return s.normalize("NFKC").replace(/[\u2018\u2019\u201a\u201b]/gu,"'").replace(/[\u201c\u201d\u201e\u201f]/gu,'"').replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/\s+/gu,"").trim();
}
export function spainCorrectionTarget(id:unknown) {
  const legacy=sourceChecks.records.find(x=>x.id===id);
  const source=legacy?{...legacy,publicationRevision:2,structuredOrder:false,officialReasonsHash:null,officialOpinionsHash:null,officialCoverage:null}:[...batch1SourceChecks.records,...batch2SourceChecks.records].find(x=>x.id===id);
  const draft=source&&(legacy?drafts.items:[...batch1Drafts.items,...batch2Drafts.items]).find(x=>x.hj===source.hj);
  return source&&draft?{source,draft}:null;
}
export function cleanSpainStructuredOrder(s:string) {
  return s.replace(/^\s*(?:FALLO|ACUERDA|ACUERDO|PARTE DISPOSITIVA)\s*[:.]?\s*\n/iu,"")
    .replace(/\n\s*Publíquese (?:esta|este) (?:sentencia|auto|declaración) en el [“"«]?Boletín Oficial del Estado[”"»]?\.\s*$/iu,"").trim();
}
export function spainArchivedSections(body:string,structuredOrder=false) {
  if(structuredOrder){
    const parts=body.split(/\n---\n/);
    const orders=parts.filter(x=>/^\s*Fallo\/Dictamen\s*\n/iu.test(x));
    const reasons=parts.filter(x=>/^\s*Fundamentos jur[ií]dicos\s*\n/iu.test(x));
    const opinions=parts.filter(x=>/^\s*Votos particulares\s*\n/iu.test(x));
    if(orders.length!==1||reasons.length!==1||opinions.length>1||parts.indexOf(reasons[0])>=parts.indexOf(orders[0])||
      (opinions.length&&parts.indexOf(opinions[0])<=parts.indexOf(orders[0])))throw Error("spain_correction.section_boundaries");
    const order=cleanSpainStructuredOrder(orders[0].replace(/^\s*Fallo\/Dictamen\s*\n/iu,""));
    if(!order)throw Error("spain_correction.section_boundaries");
    return {order,reasons:reasons[0],opinions:opinions[0]??""};
  }
  const orderStart=body.indexOf("\nFALLO\n"),orderEnd=body.indexOf("\n---\n",orderStart);
  const reasonStart=body.indexOf("\nFundamentos jurídicos\n");
  const opinionStart=body.indexOf("\nVotos particulares\n",orderEnd);
  const opinionEnd=opinionStart<0?-1:body.indexOf("\n---\n",opinionStart);
  if(reasonStart<0||orderStart<=reasonStart||orderEnd<=orderStart||body.indexOf("\nFALLO\n",orderStart+7)>=0)throw Error("spain_correction.section_boundaries");
  return {order:body.slice(orderStart+7,orderEnd).trim(),reasons:body.slice(reasonStart,orderStart),
    opinions:opinionStart<0?"":body.slice(opinionStart,opinionEnd<0?body.length:opinionEnd)};
}
/** Complete bounded byte coverage, not a claim of semantic review of every
 * paragraph. Never put a 1.34M character body into a model prompt or truncate it. */
export async function spainCoverage(body:string) {
  if(!body||body.length>2000000)throw Error("spain_correction.body_bound");
  const spans: {start:number;end:number;sha256:string}[]=[];
  for(let start=0;start<body.length;){
    let end=Math.min(body.length,start+80000);
    if(end<body.length&&/[\ud800-\udbff]/u.test(body[end-1]))end--;
    if(end<body.length){const split=body.lastIndexOf("\n",end-1);if(split>start+40000)end=split+1;}
    if(end<=start)throw Error("spain_correction.invalid_chunk");
    spans.push({start,end,sha256:await spainCorrectionSha(body.slice(start,end))});
    start=end;
  }
  if(spans.at(-1)?.end!==body.length||spans.some((x,i)=>x.start!==(i?spans[i-1].end:0)||x.end-x.start>80000))
    throw Error("spain_correction.coverage_gap");
  return {chars:body.length,chunks:spans.length,manifestHash:await sha256Canonical(spans)};
}
export async function correctedSpainSummary(articleId:string,oldSummary:unknown,body:string,title:string) {
  const t=spainCorrectionTarget(articleId);
  if(!t||title!==t.source.title)throw Error("spain_correction.target_invalid");
  const old=SummarySchema.parse(spainCorrectionObject(oldSummary));
  if(t.source.structuredOrder&&(old.riskFlags.length!==1||old.riskFlags[0]!=="source_text_incomplete"))throw Error("spain_correction.other_risk_flags");
  // Preserve existing topic/entity classification; replace the complete
  // narrative and legal-provision fields with source-grounded editorial work.
  const summary=SummarySchema.parse({...old,aiMetadata:undefined,koreanTitle:t.draft.koreanTitle,
    originalTitle:title,summary:t.draft.summary,riskFlags:[]});
  if(auditLegalEvidence({sourceKey:SPAIN_CORRECTION_SOURCE,originalTitle:title,cleanedText:body},summary).status!=="pass")throw Error("spain_correction.legal_audit_failed");
  return summary;
}
export async function verifySpainCorrectionSnapshot(row:Row) {
  const meta=spainCorrectionObject(row.source_metadata),p=spainCorrectionObject(meta.spainSummaryCorrection),c=spainCorrectionObject(meta.collection);
  const articleId=String(row.article_id??row.id??""),t=spainCorrectionTarget(articleId);
  if(!t||row.source_key!==SPAIN_CORRECTION_SOURCE||row.canonical_url!==t.source.url||
    row.original_title!==t.source.title||row.original_published_at!==t.source.decisionDate||
    typeof row.cleaned_text!=="string"||row.cleaned_text.length!==t.source.archivedChars||
    c.publishable!==true||c.sourceUrlVerified!==true||c.sourceTextAvailable!==true||c.robotsDisallowed===true||
    spainCorrectionObject(meta.collectionSafety).publishable===false||meta.sourceTextStatus==="not_available"||
    spainCorrectionObject(meta.catalog).sourceOnly===true||spainCorrectionObject(meta.review).required===true||
    p.policy!==SPAIN_PUBLISHED_CORRECTION_POLICY||p.hj!==t.source.hj||p.previousVersionId!==t.source.versionId||
    p.previousSummaryHash!==t.source.oldSummaryHash||p.archivedBodyHash!==t.source.archivedBodyHash||
    p.officialBodyHash!==t.source.officialBodyHash||p.orderHash!==t.source.orderHash||p.officialOrderMatched!==true||
    p.humanApproval!==false||p.legalAccuracyVerified!==false||p.coverageScope!=="complete_hash_coverage_targeted_legal_review"||
    await spainCorrectionSha(row.cleaned_text)!==t.source.archivedBodyHash)return null;
  const s=SummarySchema.safeParse(spainCorrectionObject(row.summary_json));
  if(!s.success||s.data.originalTitle!==t.source.title||s.data.koreanTitle!==t.draft.koreanTitle||
    s.data.koreanTitle!==row.korean_title||s.data.riskFlags.length||s.data.aiMetadata||
    await sha256Canonical(s.data.summary)!==await sha256Canonical(t.draft.summary)||
    p.correctedSummaryHash!==await sha256Canonical(spainCorrectionObject(row.summary_json)))return null;
  const sections=spainArchivedSections(row.cleaned_text,t.source.structuredOrder);
  if(await spainCorrectionSha(compactSpanish(sections.order))!==t.source.orderHash||
    t.draft.reasonAnchors.some(x=>!compactSpanish(sections.reasons).includes(compactSpanish(x)))||
    t.draft.opinionAnchors.some(x=>!compactSpanish(sections.opinions).includes(compactSpanish(x))))return null;
  if(await sha256Canonical(await spainCoverage(row.cleaned_text))!==await sha256Canonical(p.archivedCoverage)||
    spainCorrectionObject(p.officialCoverage).chars!==t.source.officialChars||
    !/^[a-f0-9]{64}$/.test(String(spainCorrectionObject(p.officialCoverage).manifestHash))||
    p.anchorsHash!==await sha256Canonical({reasons:t.draft.reasonAnchors,opinions:t.draft.opinionAnchors}))return null;
  if(t.source.structuredOrder&&(
    await sha256Canonical(p.officialCoverage)!==await sha256Canonical(t.source.officialCoverage)||
    p.officialReasonsHash!==t.source.officialReasonsHash||p.officialOpinionsHash!==t.source.officialOpinionsHash))return null;
  return p;
}
