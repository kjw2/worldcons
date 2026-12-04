/** Read-only audit of the CURRENT IMMUTABLE public P3 snapshots, not mutable
 * article drafts. Source text stays in process memory; only hashes, offsets and
 * diagnostic codes are written. This is triage, not a semantic accuracy seal. */
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,writeFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {SummarySchema,applicableSummaryRiskFlags} from "@/lib/ai/schema";
import {auditLegalEvidence} from "@/lib/ai/legal-evidence-audit";
const run=promisify(execFile),LIMIT=40000;
const excluded=["ea7fb8c7-22de-4d9b-9bef-9c05bb34d8dc","2ded0b10-3bd5-4d03-afca-ffbea44f37bf","0165a410-5581-466e-bd6e-16806c4590d2","f7ce44db-9d7c-48fc-8130-7098fe44b88a","0193a7ab-0ab6-440c-9675-e3b988053ce1"];
type Row=Record<string,unknown>;
const sqlString=(s:string)=>"'"+s.replaceAll("'","''")+"'";
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
async function read(sql:string):Promise<Row[]>{
  if(!/^SELECT\s/i.test(sql.trim()))throw Error("spain_long.read_only");
  const {stdout}=await run(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","worldcons_core","--remote","--yes","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql],{encoding:"utf8",timeout:60000,maxBuffer:24*1024*1024,windowsHide:true});
  for(const x of stdout.matchAll(/^[\[{]/gm))try{
    const v=JSON.parse(stdout.slice(x.index));if(Array.isArray(v)&&v.length===1&&v[0].success===true&&Array.isArray(v[0].results))return v[0].results;
  }catch{}
  throw Error("spain_long.read_incomplete");
}
const cohort="SELECT a.id,a.original_title title,a.canonical_url url,CAST(json_extract(a.source_metadata,'$.hjId') AS TEXT) hj,p.version_id,p.revision pub_revision,v.content_hash version_hash,length(a.cleaned_text) core_chars,length(v.cleaned_text) chars,a.cleaned_text IS v.cleaned_text body_same,a.summary_json IS v.summary_json summary_same FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id WHERE a.source_key='es-tribunal-constitucional' AND p.state='published' AND length(a.cleaned_text)>40000 AND a.id NOT IN ("+excluded.map(sqlString).join(",")+") ORDER BY a.id";
const groups=[
 ["partial_grant",/\bestimar\s+(?:en\s+parte|parcialmente)|\botorgar\s+parcialmente/iu,/일부.{0,12}(?:인용|위헌|무효|받아들)|부분.{0,8}(?:인용|위헌)/u],
 ["grant",/\b(?:estimar|otorgar)\b/iu,/(?:인용|구제(?:를|의)?\s*(?:허용|인정)|권리.{0,30}침해.{0,15}인정|받아들)/u],
 ["dismiss",/\bdesestimar\b/iu,/(?:기각|배척|받아들이지\s*않|인용하지\s*않)/u],
 ["inadmissible",/\binadmitir\b|declarar\s+inadmisible/iu,/(?:각하|부적법|수리하지|적법하지|심리하지\s*않)/u],
 ["loss_of_object",/\bp[eé]rdida\s+(?:sobrevenida\s+)?de\s+objeto|extinci[oó]n\s+del\s+(?:recurso|proceso)/iu,/(?:심판|소송|청구).{0,25}(?:대상|목적|이익).{0,18}(?:소멸|상실|없|종료)|대상.{0,12}소멸/u],
 ["unconstitutional",/declarar[^.;\n]{0,250}\binconstitucional(?:idad|es)?\b/iu,/위헌|헌법불합치/u],
 ["nullity",/declarar[^.;\n]{0,250}\b(?:nulidad|nulo|nulos|nula|nulas)\b|\banular\b/iu,/무효|취소|효력.{0,10}상실/u],
 ["suspend",/\bsuspender\b|\bacordar\s+la\s+suspensi[oó]n/iu,/정지|중지/u],
 ["lift_suspension",/\blevantar\s+la\s+suspensi[oó]n/iu,/(?:정지|중지).{0,12}(?:해제|취소|철회)/u],
 ["remand",/\bretrotraer\b|\bretroacci[oó]n\b/iu,/환송|소급|다시.{0,15}(?:심리|판단|결정|진행)/u],
] as const;
export function auditSpainPublicSummary(source:Row){
  const text=String(source.cleaned_text??"");
  const summary=SummarySchema.safeParse(JSON.parse(String(source.summary_json??"null")));
  const headings=[...text.matchAll(/^(?:[ \t]*)(?:III\.[ \t]*)?(FALLO|ACUERDA|PARTE DISPOSITIVA)[ \t]*\r?$/gimu)];
  const heading=headings.find(h=>h.index!>100);
  const rest=heading?text.slice(heading.index!+heading[0].length):"";
  const separate=rest.search(/^[ \t]*(?:Votos?\s+particulares?|Votos?\s+discrepantes?)[ \t]*(?:\r?$|\n)/imu);
  const order=heading?rest.slice(0,separate>=0?separate:rest.length).trim():"";
  const actualOrder=order.replace(/\s+/gu," ");
  const s=summary.success?summary.data:null;
  const narrative=s?[s.koreanTitle,...s.summary.coreSummary,s.summary.background,s.summary.caseStructure,s.summary.implications,s.summary.practicalNotes].join(" "):"";
  const operativeNarrative=s?[...s.summary.coreSummary,s.summary.caseStructure,s.summary.implications,s.summary.practicalNotes].join(" "):"";
  const orderKinds=groups.filter(([,es])=>es.test(actualOrder)).map(([name])=>name);
  const missingKinds=groups.filter(([name,,ko])=>orderKinds.includes(name)&&!ko.test(operativeNarrative)).map(([name])=>name);
  const flags=s?applicableSummaryRiskFlags("es-tribunal-constitucional",s.riskFlags):[];
  const legal=s?auditLegalEvidence({sourceKey:"es-tribunal-constitucional",originalTitle:String(source.original_title),cleanedText:text},s):null;
  const pendingAssertion=/(?:현재\s*심리\s*중|심리\s*절차를?\s*(?:진행\s*중|개시(?:함|했다|하였)|진행하고)|심리하고\s*있(?:음|다)|최종\s*(?:판결|결정)(?:문|의?\s*내용)?(?:은|이|을|를|에)?[^.!?]{0,42}(?:포함되지|제공되지|없(?:음|다)|확인할\s*수\s*없)|판결\s*결과[^.!?]{0,32}(?:포함되지|제공되지|확인할\s*수\s*없)|향후\s*(?:헌법재판소의?\s*)?최종\s*(?:판결|결정)[^.!?]{0,30}(?:예정|따라))/u.test(operativeNarrative);
  const signals:string[]=[];
  if(!s)signals.push("invalid_summary");
  if(flags.includes("source_text_incomplete"))signals.push("source_incomplete_flag");
  if(!heading)signals.push("operative_heading_unlocated");
  if(heading&&pendingAssertion)signals.push("pending_or_missing_order_assertion");
  if(heading&&missingKinds.length)signals.push("operative_category_not_explicit");
  if(separate>=0&&!/(?:반대\s*의견|별개\s*의견|소수\s*의견|보충\s*의견|개별\s*의견|voto\s+particular)/iu.test(narrative))signals.push("separate_opinion_not_explicit");
  if(legal?.status!=="pass")signals.push(...(legal?.findings.map(f=>"legal:"+f.code)??[]));
  return {sourceChars:text.length,bodyHash:sha(text),summaryHash:sha(String(source.summary_json)),generatedAt:s?.aiMetadata?.generatedAt??null,model:s?.aiMetadata?.model??null,heading:heading?.[1].toUpperCase()??null,headingOffset:heading?.index??null,headingAfterLegacyLimit:!!heading&&heading.index!>=LIMIT,headingCount:headings.length,
    orderChars:actualOrder.length,orderHash:heading?sha(actualOrder):null,orderKinds,missingKinds,separateOpinion:separate>=0,pendingAssertion,riskFlags:flags,signals,
    // Strong signals indicate review priority, not a claim of actual inaccuracy.
    priority:!s||flags.includes("source_text_incomplete")||pendingAssertion&&!!heading?"high":signals.length?"review":"no_detected_signal"};
}
async function main(){
  const startedAt=new Date().toISOString(),inventory=await read(cohort),result:Row[]=[];
  for(let i=0;i<inventory.length;){
    // Bound each response by the observed source size. The 1.34M-char case
    // is queried alone. No text is written to disk.
    let n=0,j=i;
    while(j<inventory.length&&j-i<12&&(j===i||n+Number(inventory[j].chars)<=950000)){n+=Number(inventory[j].chars);j++;}
    const part=inventory.slice(i,j),ids=part.map(x=>sqlString(String(x.version_id))).join(",");
    const rows=await read("SELECT id,article_id,original_title,cleaned_text,summary_json,length(cleaned_text) sql_chars FROM article_content_versions_p3 WHERE id IN ("+ids+")");
    if(rows.length!==part.length)throw Error("spain_long.version_read_incomplete");
    for(const item of part){
      const row=rows.find(x=>x.id===item.version_id);
      if(!row||row.article_id!==item.id||[...String(row.cleaned_text)].length!==Number(item.chars)||Number(row.sql_chars)!==Number(item.chars))throw Error("spain_long.body_incomplete:"+item.id);
      result.push({...item,...auditSpainPublicSummary(row)});
    }
    i=j;
    console.log(JSON.stringify({processed:i,total:inventory.length}));
  }
  const after=await read(cohort);
  if(JSON.stringify(inventory)!==JSON.stringify(after))throw Error("spain_long.cohort_changed");
  const count=(key:string)=>result.filter(x=>(x.signals as string[]).includes(key)).length;
  const counts={total:result.length,publicBodyAfterLimit:result.filter(x=>Number(x.chars)>LIMIT).length,bodyDrift:result.filter(x=>Number(x.body_same)!==1).length,summaryDrift:result.filter(x=>Number(x.summary_same)!==1).length,
    orderLocated:result.filter(x=>x.heading!=null).length,orderAfterLimit:result.filter(x=>x.headingAfterLegacyLimit).length,
    sourceIncomplete:count("source_incomplete_flag"),pendingAssertion:count("pending_or_missing_order_assertion"),categoryMissing:count("operative_category_not_explicit"),separateOpinionUnmentioned:count("separate_opinion_not_explicit"),
    high:result.filter(x=>x.priority==="high").length,review:result.filter(x=>x.priority==="review").length,noDetectedSignal:result.filter(x=>x.priority==="no_detected_signal").length};
  const report={schema:"worldcons.spain-public-long-source-audit.v1",startedAt,finishedAt:new Date().toISOString(),readOnly:true,cohortStable:true,semanticAccuracyVerified:false,counts,rows:result};
  await mkdir("docs/operations",{recursive:true});
  await writeFile("docs/operations/worldcons-spain-long-source-audit-20261204.json",JSON.stringify(report,null,2)+"\n","utf8");
  console.log(JSON.stringify({counts,highPriority:result.filter(x=>x.priority==="high").map(x=>({id:x.id,hj:x.hj,title:x.title,headingOffset:x.headingOffset,signals:x.signals,orderKinds:x.orderKinds}))}));
}
if(process.argv.includes("--remote"))main().catch(e=>{console.error(String(e instanceof Error?e.message:e));process.exitCode=1;});
