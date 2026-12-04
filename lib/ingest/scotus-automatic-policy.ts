import { SummarySchema } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { constitutionalKeywordScore } from "@/lib/sources/relevance";
import { isOfficialScotusPdfUrl, normalizeScotusDocket, scotusBodyDocketMatches } from "./official-source-verify";

export const SCOTUS_AUTOMATIC_POLICY="worldcons.scotus-automatic-publication.v1";
export type ScotusRow=Record<string,unknown>;
export function scotusObject(v:unknown):ScotusRow {
  if(typeof v==="string")try{return scotusObject(JSON.parse(v));}catch{return {};}
  return v&&typeof v==="object"&&!Array.isArray(v)?v as ScotusRow:{};
}
export function scotusNormalizedText(text:string) {
  return text.replace(/[\u00a0\t ]+/g," ").replace(/\n[ \t]+/g,"\n").replace(/\n{3,}/g,"\n\n").trim();
}
export async function scotusSha(value:string|Uint8Array) {
  const bytes=typeof value==="string"?new TextEncoder().encode(value):value;
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes).buffer))].map(b=>b.toString(16).padStart(2,"0")).join("");
}
export function scotusKeywordRelevant(title:string,text:string) {
  // PDF line-break hyphenation is typography, not a change in the words.
  // This derived text is used only for relevance; archived text/hash stay exact.
  const joined=text.replace(/(\p{L})[-\u00ad]\s*\r?\n\s*(?=\p{L})/gu,"$1").replace(/\s+/gu," ");
  return constitutionalKeywordScore({originalTitle:title,cleanedText:joined})>=1;
}
export async function scotusSourceProof(metadata:unknown,url:string,title:string,text:string) {
  const m=scotusObject(metadata),p=scotusObject(m.officialPdf),c=scotusObject(m.collection);
  const docket=typeof m.docket==="string"?normalizeScotusDocket(m.docket):null;
  if(!isOfficialScotusPdfUrl(url)||p.url!==url||!docket||p.docketVerified!==true||
    typeof p.sha256!=="string"||!/^[a-f0-9]{64}$/.test(p.sha256)||p.r2Key!=="artifacts/scotus_pdf/"+p.sha256+".pdf"||
    !Number.isInteger(p.sizeBytes)||Number(p.sizeBytes)<100||Number(p.sizeBytes)>8*1024*1024||
    !Number.isInteger(p.pageCount)||Number(p.pageCount)<1||Number(p.pageCount)>80||p.extractor!=="unpdf"||
    c.strategy!=="official-pdf"||c.sourceUrlVerified!==true||c.sourceTextAvailable!==true||c.robotsDisallowed===true||
    scotusObject(m.collectionSafety).publishable===false||m.sourceTextStatus==="not_available"||
    [true,1,"1"].includes(scotusObject(m.catalog).sourceOnly as never)||text.trim().length<800||
    !scotusBodyDocketMatches(text,docket)||!scotusKeywordRelevant(title,text))return null;
  return {policy:SCOTUS_AUTOMATIC_POLICY,docket,pdfHash:p.sha256,bodyHash:await scotusSha(text.replace(/\s+/gu," ").trim())};
}
export function scotusSummaryEligible(row:ScotusRow) {
  const summary=SummarySchema.safeParse(scotusObject(row.summary_json));
  if(!summary.success||summary.data.riskFlags.length||!/[가-힣]/u.test(summary.data.koreanTitle)||
    !summary.data.summary.coreSummary.length||summary.data.summary.coreSummary.some(x=>!/[가-힣]/u.test(x))||
    summary.data.koreanTitle!==row.korean_title)return false;
  return auditLegalEvidence({sourceKey:"us-scotus",originalTitle:String(row.original_title),cleanedText:String(row.cleaned_text)},summary.data).status==="pass";
}
export async function scotusAutomaticSnapshot(row:ScotusRow) {
  const m=scotusObject(row.source_metadata),proof=scotusObject(m.scotusAutomatic),c=scotusObject(m.collection);
  if(row.source_key!=="us-scotus"||row.content_type!=="opinion"||typeof row.cleaned_text!=="string"||
    c.publishable!==true||scotusObject(m.review).required===true||proof.policy!==SCOTUS_AUTOMATIC_POLICY||
    !scotusSummaryEligible(row))return null;
  const verified=await scotusSourceProof(m,String(row.canonical_url),String(row.original_title),row.cleaned_text);
  return verified&&proof.docket===verified.docket&&proof.pdfHash===verified.pdfHash&&proof.bodyHash===verified.bodyHash?verified:null;
}
