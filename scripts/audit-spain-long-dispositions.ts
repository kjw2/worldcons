/**
 * P3-3 read-only comparison of the original audit cohort with the actual
 * currently published snapshot. Do not save case text or PDF. The JSON
 * report contains identifiers, content hashes, exact-section offsets and
 * diagnostic codes only. Diagnostic codes are NOT legal accuracy verdicts.
 */
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {SummarySchema,applicableSummaryRiskFlags} from "@/lib/ai/schema";
import {auditLegalEvidence} from "@/lib/ai/legal-evidence-audit";
import {compactSpanish} from "@/lib/ingest/spain-published-correction";
import baseline from "../docs/operations/worldcons-spain-long-source-audit-20261204.json";
import corrected from "../docs/operations/worldcons-spain-five-source-recheck-20261204.json";
const run=promisify(execFile);
const SOURCE="es-tribunal-constitucional";
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const quote=(s:string)=>"'"+s.replaceAll("'","''")+"'";
type Row=Record<string,unknown>;
export function cohort() {
 const done=new Set(corrected.records.map(r=>r.id));
 return baseline.rows.filter(r=>!done.has(r.id));
}
export async function readCore(sql:string):Promise<Row[]> {
 if(!/^SELECT\s/i.test(sql.trim()))throw Error("spain_disposition.read_only");
 const {stdout}=await run(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","worldcons_core","--remote","--yes","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql],{encoding:"utf8",timeout:60000,maxBuffer:24*1024*1024,windowsHide:true});
 for(const x of stdout.matchAll(/^[\[{]/gm))try{
   const v=JSON.parse(stdout.slice(x.index));
   if(Array.isArray(v)&&v.length===1&&v[0].success===true&&Array.isArray(v[0].results))return v[0].results;
 }catch{}
 throw Error("spain_disposition.read_failed");
}
const orderPatterns=[
 ["partial_grant",/\bestimar\s+(?:en\s+parte|parcialmente)|\botorgar\s+parcialmente/iu,/일부.{0,15}(?:인용|위헌|무효|받아들|수용)|부분.{0,10}(?:인용|위헌|무효)/u],
 ["grant",/\b(?:estimar|otorgar)\b/iu,/인용|구제(?:를|의)?\s*(?:허용|인정)|(?:헌법소원|청구).{0,12}받아들/u],
 ["dismiss",/\bdesestimar\b/iu,/기각|배척|받아들이지\s*않|인용하지\s*않/u],
 ["inadmissible",/\binadmitir\b|declarar\s+inadmisible/iu,/각하|부적법|수리하지|적법하지|심리하지\s*않/u],
 ["loss_of_object",/\b(?:p[eé]rdida|desaparici[oó]n)\s+(?:sobrevenida\s+)?(?:de|del|de su)\s+(?:su\s+)?objeto|\bextinci[oó]n\s+del\s+(?:recurso|proceso)/iu,/(?:심판|소송|청구).{0,25}(?:대상|목적|이익).{0,20}(?:소멸|상실|없|종료)|대상.{0,12}소멸|소송.{0,12}종료/u],
 ["unconstitutional",/\bdeclarar\b[^.;\n]{0,250}\binconstitucional(?:idad|es)?\b/iu,/위헌|헌법불합치/u],
 ["nullity",/\bdeclarar\b[^.;\n]{0,250}\b(?:nulidad|nulo|nulos|nula|nulas)\b|\banular\b/iu,/무효|취소|효력.{0,10}상실/u],
 ["constitutional_interpretation",/\bno\s+(?:es|son)\s+inconstitucional(?:es)?\b[^.]{0,160}\b(?:interpret|entiend)/iu,/합헌.{0,25}해석|해석.{0,25}합헌|한정합헌/u],
 ["deny_suspension",/\bdenegar\b[^.]{0,160}\bsuspensi[oó]n\b/iu,/(?:정지|중지).{0,25}(?:기각|거부|불허)|(?:기각|거부|불허).{0,25}(?:정지|중지)/u],
 ["maintain_suspension",/\bmantener\s+la\s+suspensi[oó]n\b/iu,/(?:정지|중지).{0,18}유지/u],
 ["lift_suspension",/\blevantar\s+la\s+suspensi[oó]n\b/iu,/(?:정지|중지).{0,18}(?:해제|취소|철회)/u],
 ["suspend",/^\s*(?:\d+[ºo.]\s*)?(?:suspender|acordar\s+la\s+suspensi[oó]n)\b/imu,/(?:효력|집행|절차).{0,10}(?:정지|중지)/u],
 ["remand",/\bretrotraer\b|\bretroacci[oó]n\b/iu,/환송|소급|다시.{0,20}(?:심리|판단|결정|진행)/u],
 ["rights_violation",/\bdeclarar\b[^.;\n]{0,150}\b(?:vulnerado|vulnerados|vulnerada|vulneradas|vulneraci[oó]n)\b/iu,/권.{0,30}침해|침해.{0,18}권/u],
 ["withdrawal",/\btener\s+por\s+desistid|\baceptar\s+el\s+desistimiento/iu,/취하|철회/u],
 ["recusal",/\b(?:estimar|desestimar|inadmitir|rechazar)\b[^.]{0,160}\brecusaci[oó]n\b/iu,/기피/u]
] as const;
export type OrderKind=typeof orderPatterns[number][0];
export function extractArchivedOrder(body:string) {
 // Legacy HJ HTML archive preserves the Fallo/Dictamen container even where
 // AUTO has no FALLO or ACUERDA heading. Do not search litigant arguments.
 const tagged=[...body.matchAll(/(?:^|\n---\n)\s*Fallo\/Dictamen[ \t]*\r?\n/giu)];
 if(tagged.length===1){
   const start=tagged[0].index!+tagged[0][0].length;
   const end=body.indexOf("\n---\n",start);
   if(end<0)return null;
   const raw=body.slice(start,end);
   const order=raw.replace(/^\s*(?:FALLO|ACUERDA|ACUERDO|PARTE DISPOSITIVA)\s*[:.]?\s*\n/iu,"").trim();
   if(!order||order.length>20000)return null;
   const opinionSection=/\n---\n\s*Votos particulares\s*\n/iu.test(body.slice(end));
   return {order,offset:start,kind:"tagged_hj_disposition",opinionSection};
 }
 // API-formatted archival text lacks explicit disposition boundaries.
 // A separate exact source-API dictamen lookup is required, not guessing a
 // final sentence by keywords in majority or dissent.
 return null;
}
export function compareOrder(order:string,summary:ReturnType<typeof SummarySchema.parse>) {
 const narrative=[summary.koreanTitle,...summary.summary.coreSummary,summary.summary.caseStructure,summary.summary.implications,summary.summary.practicalNotes].join(" ");
 const kinds=orderPatterns.filter(([,es])=>es.test(order)).map(([k])=>k);
 const missing=kinds.filter(k=>!orderPatterns.find(([name])=>name===k)![2].test(narrative));
 const pending=/(?:현재\s*심리\s*중|심리(?:하고|가)\s*있(?:음|다)|아직.{0,22}(?:선고|결정|판결).{0,20}(?:없|내려지지|하지\s*않)|최종\s*(?:판결|결정|주문)(?:문|의?\s*내용)?[^.!?]{0,55}(?:포함되지|제공되지|없(?:음|다)|확인할\s*수\s*없)|(?:판결|결정|심리)\s*결과[^.!?]{0,40}(?:포함되지|제공되지|확인할\s*수\s*없)|원문.{0,30}(?:잘려|잘렸|일부만|누락|불완전))/u.test(narrative);
 return {kinds,missing,pending,separateMention:/(?:별개\s*의견|반대\s*의견|소수\s*의견|개별\s*의견|보충\s*의견|voto\s+particular)/iu.test(narrative)};
}
const selectIds=cohort().map(r=>quote(r.id)).join(",");
const inventorySQL="SELECT a.id,a.original_title title,a.canonical_url url,a.original_published_at date,CAST(json_extract(a.source_metadata,'$.hjId') AS TEXT) hj,p.version_id,p.revision pub_revision,v.content_hash version_hash,length(v.cleaned_text) chars,a.cleaned_text IS v.cleaned_text body_same,a.summary_json IS v.summary_json summary_same,h.current_version_id p3_head,h4.current_version_id v4_head,g.generation_id,cat.state catalog_state,p.decided_by_type,a.lifecycle_review_state,a.lifecycle_attention_state,a.status,a.translation_status FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id AND p.state='published' JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id LEFT JOIN article_version_heads_p3 h ON h.article_id=a.id LEFT JOIN article_revision_heads_v4 h4 ON h4.article_id=a.id LEFT JOIN e2e_generation_heads_v1 g ON g.article_id=a.id LEFT JOIN case_catalog_publications_v1 cat ON cat.article_id=a.id WHERE a.source_key='"+SOURCE+"' AND a.id IN ("+selectIds+") ORDER BY a.id";
export async function readCohort(){
 const inv=await readCore(inventorySQL);
 if(inv.length!==cohort().length)throw Error("spain_disposition.cohort_incomplete");
 return inv;
}
async function main(){
 const inv=await readCohort(),out:Row[]=[],base=new Map(cohort().map(x=>[x.id,x]));
 for(let i=0;i<inv.length;){
   let j=i,n=0;
   while(j<inv.length&&j-i<10&&(j===i||n+Number(inv[j].chars)<=850000)){n+=Number(inv[j].chars);j++;}
   const batch=inv.slice(i,j);
   const rows=await readCore("SELECT id,article_id,original_title,original_published_at,cleaned_text,summary_json,source_metadata,length(cleaned_text) chars FROM article_content_versions_p3 WHERE id IN ("+batch.map(x=>quote(String(x.version_id))).join(",")+")");
   if(rows.length!==batch.length)throw Error("spain_disposition.batch_incomplete");
   for(const item of batch){
     const v=rows.find(r=>r.id===item.version_id),prior=base.get(String(item.id));
     if(!v||v.article_id!==item.id||[...String(v.cleaned_text)].length!==Number(item.chars))throw Error("spain_disposition.body_incomplete");
     const text=String(v.cleaned_text),summary=SummarySchema.safeParse(JSON.parse(String(v.summary_json))),section=extractArchivedOrder(text);
     const comparison=section&&summary.success?compareOrder(section.order,summary.data):null;
     const flags=summary.success?applicableSummaryRiskFlags(SOURCE,summary.data.riskFlags):[];
     const signals:string[]=[];
     if(!summary.success)signals.push("invalid_summary");
     if(flags.includes("source_text_incomplete"))signals.push("source_incomplete_flag");
     if(!section)signals.push("official_dictamen_lookup_required");
     if(comparison?.missing.length)signals.push("operative_category_not_explicit");
     if(comparison?.pending)signals.push("possible_missing_order_assertion");
     if(section?.opinionSection&&!comparison?.separateMention)signals.push("separate_opinion_not_explicit");
     if(summary.success)signals.push(...auditLegalEvidence({sourceKey:SOURCE,originalTitle:String(v.original_title),cleanedText:text},summary.data).findings.map(x=>"legal:"+x.code));
     out.push({...item,priorPriority:prior?.priority,priorVersion:prior?.version_id,versionChanged:prior?.version_id!==item.version_id,
       originalTitle:v.original_title,originalPublishedAt:v.original_published_at,bodyHash:sha(text),summaryHash:sha(String(v.summary_json)),
       flags,section:section?.kind??null,orderOffset:section?.offset??null,orderChars:section?.order.length??0,
       orderHash:section?sha(compactSpanish(section.order)):null,orderKinds:comparison?.kinds??[],missingKinds:comparison?.missing??[],
       pending:comparison?.pending??null,opinionSection:section?.opinionSection??null,separateMention:comparison?.separateMention??null,signals});
   }
   i=j;console.log(JSON.stringify({processed:i,total:inv.length}));
 }
 if(JSON.stringify(inv)!==JSON.stringify(await readCohort()))throw Error("spain_disposition.cohort_changed");
 const counts=(rows:Row[])=>({n:rows.length,section:rows.filter(x=>x.section!=null).length,lookup:rows.filter(x=>x.section==null).length,
   incomplete:rows.filter(x=>(x.flags as string[]).includes("source_text_incomplete")).length,missing:rows.filter(x=>(x.missingKinds as string[]).length>0).length,
   pending:rows.filter(x=>x.pending===true).length,dissent:rows.filter(x=>x.opinionSection&&!x.separateMention).length,
   bodyDrift:rows.filter(x=>Number(x.body_same)!==1).length,summaryDrift:rows.filter(x=>Number(x.summary_same)!==1).length,versionChanged:rows.filter(x=>x.versionChanged).length});
 const report={schema:"worldcons.spain-p3-3-disposition-audit.v1",readOnly:true,cohortStable:true,legalAccuracyVerified:false,
   observedAt:new Date().toISOString(),counts:counts(out),priorityCounts:counts(out.filter(x=>x.priorPriority==="high")),rows:out};
 await writeFile("docs/operations/worldcons-spain-p3-3-disposition-audit-20261204.json",JSON.stringify(report,null,2)+"\n");
 console.log(JSON.stringify({counts:report.counts,priority:report.priorityCounts}));
}
if(process.argv.includes("--remote"))main().catch(e=>{console.error(e.message);process.exitCode=1;});
