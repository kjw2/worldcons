import {readSpainOfficialAdvisorySnapshot} from "../workers/async-pipeline/src/native-crawler";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {writeFileSync} from "node:fs";
const ids=[31575,31997,31404,31974,31971];
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
export const compactSpanish=(s:string)=>s.normalize("NFKC").replace(/[\u2018\u2019\u201a\u201b]/gu,"'").replace(/[\u201c\u201d\u201e\u201f]/gu,'"').replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/\s+/gu,"").trim();
async function main(){
 const all=[];
 for(const id of ids){
  const sql="SELECT a.id,p.version_id,v.cleaned_text,v.summary_json,v.original_title,v.content_hash FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id JOIN article_content_versions_p3 v ON v.id=p.version_id WHERE a.source_key='es-tribunal-constitucional' AND p.state='published' AND CAST(json_extract(a.source_metadata,'$.hjId') AS INTEGER)="+id;
  const out=execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","worldcons_core","--remote","--yes","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql],{encoding:"utf8",maxBuffer:16*1024*1024,windowsHide:true});
  const rows=JSON.parse(out)[0].results;
  if(rows.length!==1)throw Error("ambiguous "+id);
  const row=rows[0],old=String(row.cleaned_text);
  const pos=old.indexOf("\nFALLO\n"),end=old.indexOf("\n---\n",pos);
  if(pos<0||end<0)throw Error("order missing "+id);
  const order=old.slice(pos+7,end).trim();
  const o=await readSpainOfficialAdvisorySnapshot(id,{} as never);
  const normalized=compactSpanish(o.text);
  const noHead=old.slice(old.indexOf("\nAntecedentes\n")+14).split(/\n---\n/).map(s=>s.replace(/^\s*(?:Antecedentes|Fundamentos jur[ií]dicos|FALLO|Votos particulares|Pie)\s*\n/iu,"")).join("\n");
  const normalizedOld=compactSpanish(noHead);
  const normOrder=compactSpanish(order);
  const marker=normalized.indexOf("Enatenciónatodoloexpuesto,elTribunalConstitucional");
  const fragments=order.split("\n").filter(x=>x.trim()).map(x=>({chars:x.length,matches:normalized.includes(compactSpanish(x)),hash:sha(compactSpanish(x))}));
  const record={id:row.id,hj:id,title:row.original_title,versionId:row.version_id,versionHash:row.content_hash,archivedBodyHash:sha(old),oldSummaryHash:sha(row.summary_json),archivedChars:old.length,officialBodyHash:sha(o.text),officialChars:o.text.length,decisionDate:o.candidate.publishedAt,url:o.candidate.url,officialTitle:o.candidate.title,restricted:o.explicitlyRestricted,orderHash:sha(normOrder),orderExact:normalized.includes(normOrder),orderFragments:fragments,normalizedOldLength:normalizedOld.length,normalizedFreshLength:normalized.length};
  console.log(JSON.stringify({...record,officialOrderSample:marker>=0?normalized.slice(marker,marker+1200):null}));
  all.push(record);
  if(id!==ids.at(-1))await new Promise(r=>setTimeout(r,2500));
 }
 writeFileSync("docs/operations/worldcons-spain-five-source-recheck-20261204.json",JSON.stringify({readOnly:true,checkedAt:new Date().toISOString(),records:all},null,2)+"\n");
}
if(process.argv.includes("--remote"))main().catch(e=>{console.error(e.message);process.exitCode=1;});
