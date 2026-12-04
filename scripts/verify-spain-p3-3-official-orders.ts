/** Recheck only the priority 64 + records lacking an archival disposition
 * boundary. Respect shared HJ robots/crawl pacing. No source text is saved. */
import {writeFile} from "node:fs/promises";
import {readSpainOfficialAdvisorySnapshot} from "../workers/async-pipeline/src/native-crawler";
import {spainCorrectionSha,compactSpanish,spainCoverage} from "@/lib/ingest/spain-published-correction";
import {extractArchivedOrder,compareOrder,readCore,readCohort} from "./audit-spain-long-dispositions";
import {SummarySchema} from "@/lib/ai/schema";
import report from "../docs/operations/worldcons-spain-p3-3-disposition-audit-20261204.json";
const q=(s:string)=>"'"+s.replaceAll("'","''")+"'";
export function cleanOrder(s:string){
 return s.replace(/^\s*(?:FALLO|ACUERDA|ACUERDO|PARTE DISPOSITIVA)\s*[:.]?\s*\n/iu,"")
 .replace(/\n\s*Publíquese (?:esta|este) (?:sentencia|auto|declaración) en el [“"«]?Boletín Oficial del Estado[”"»]?\.\s*$/iu,"").trim();
}
async function main(){
 const selected=report.rows.filter(x=>x.priorPriority==="high"||!x.section);
 const inv=await readCohort(),records:Record<string,unknown>[]=[];
 const pacing={robotsCache:new Map<string,string>(),lastRequest:new Map<string,number>()};
 for(let i=0;i<selected.length;i+=8){
  const part=selected.slice(i,i+8);
  const rows=await readCore("SELECT id,article_id,original_title,original_published_at,cleaned_text,summary_json FROM article_content_versions_p3 WHERE id IN ("+part.map(x=>q(x.version_id)).join(",")+")");
  if(rows.length!==part.length)throw Error("spain_orders.read_incomplete");
  for(const x of part){
   const v=rows.find(z=>z.id===x.version_id);
   if(!v||v.article_id!==x.id)throw Error("spain_orders.identity_changed");
   const base={id:x.id,hj:Number(x.hj),versionId:x.version_id,priorPriority:x.priorPriority,title:x.originalTitle,date:x.originalPublishedAt,url:x.url,archivedBodyHash:x.bodyHash,oldSummaryHash:x.summaryHash,versionHash:x.version_hash,publicationRevision:Number(x.pub_revision),archivedChars:x.chars};
   try{
    const body=String(v.cleaned_text);
    if(await spainCorrectionSha(body)!==x.bodyHash||await spainCorrectionSha(String(v.summary_json))!==x.summaryHash)throw Error("spain_orders.archived_hash_mismatch");
    const o=await readSpainOfficialAdvisorySnapshot(Number(x.hj),{} as never,{requestPacing:pacing});
    const order=cleanOrder(o.sections.disposition);
    const archive=extractArchivedOrder(body);
    const normalized=compactSpanish(order),archivedNormalized=compactSpanish(body);
    const orderMatched=!!normalized&&(!archive?archivedNormalized.includes(normalized):compactSpanish(cleanOrder(archive.order))===normalized);
    const s=SummarySchema.safeParse(JSON.parse(String(v.summary_json)));
    const cmp=order&&s.success?compareOrder(order,s.data):null;
    const caseOf=(t:string)=>t.match(/^(?:SENTENCIA|AUTO|DECLARACI[ÓO]N)\s+\d+\/\d{4}/iu)?.[0].normalize("NFKD").replace(/\p{M}/gu,"").toUpperCase();
    const identityMatched=o.candidate.url===x.url&&caseOf(o.candidate.title)===caseOf(String(x.originalTitle))&&!!caseOf(o.candidate.title);
    const dateMatched=o.candidate.publishedAt===x.originalPublishedAt;
    const state=o.explicitlyRestricted?"restricted":!identityMatched?"identity_mismatch":!dateMatched?"date_mismatch":!orderMatched?"order_mismatch":!o.sections.reasons.trim()?"reasons_unavailable":"verified";
    records.push({...base,state,officialTitle:o.candidate.title,officialDate:o.candidate.publishedAt,restricted:o.explicitlyRestricted,identityMatched,dateMatched,orderMatched,
      officialBodyHash:await spainCorrectionSha(o.text),officialChars:o.text.length,orderHash:await spainCorrectionSha(normalized),
      officialOrderChars:order.length,officialReasonsHash:await spainCorrectionSha(o.sections.reasons),officialOpinionsHash:await spainCorrectionSha(o.sections.opinions),
      officialReasonsChars:o.sections.reasons.length,officialOpinionsChars:o.sections.opinions.length,officialCoverage:await spainCoverage(o.text),
      archivedBodyEquivalent:compactSpanish(o.text)===archivedNormalized,comparison:cmp,archivedOrderPresent:!!archive});
   }catch(e){records.push({...base,state:"error",error:e instanceof Error?e.message.slice(0,180):"unknown"});}
   if(records.length%8===0||records.length===selected.length)console.log(JSON.stringify({done:records.length,total:selected.length,verified:records.filter(x=>x.state==="verified").length}));
  }
 }
 if(JSON.stringify(inv)!==JSON.stringify(await readCohort()))throw Error("spain_orders.cohort_changed");
 const counts=Object.fromEntries([...new Set(records.map(x=>String(x.state)))].map(k=>[k,records.filter(x=>x.state===k).length]));
 await writeFile("docs/operations/worldcons-spain-p3-3-official-orders-20261204.json",JSON.stringify({schema:"worldcons.spain-p3-3-official-order-evidence.v1",readOnly:true,checkedAt:new Date().toISOString(),counts,records},null,2)+"\n");
 console.log(JSON.stringify({counts,exceptions:records.filter(x=>x.state!=="verified").map(x=>({hj:x.hj,title:x.title,state:x.state,error:x.error,officialDate:x.officialDate,date:x.date,orderMatched:x.orderMatched}))}));
}
if(process.argv.includes("--remote"))main().catch(e=>{console.error(e.message);process.exitCode=1;});
