/** Read-only 117-case P3-3 cohort collection. Full bodies stay outside Git. */
import { mkdir, writeFile, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import audit from "../docs/operations/worldcons-spain-p3-3-disposition-audit-20261204.json";
import b1 from "../docs/operations/worldcons-spain-p3-3-batch1-source-recheck-20261204.json";
import b2 from "../docs/operations/worldcons-spain-p3-3-batch2-source-recheck-20261205.json";
import six from "../docs/operations/worldcons-spain-p3-3-priority-six-evidence-20261205.json";
import { readCore } from "./audit-spain-long-dispositions";
import { readSpainOfficialAdvisorySnapshot } from "../workers/async-pipeline/src/native-crawler";
import { spainCorrectionSha, compactSpanish, cleanSpainStructuredOrder, spainArchivedSections } from "@/lib/ingest/spain-published-correction";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
type Row=Record<string,any>;
const q=(v:string)=>"'"+v.replaceAll("'","''")+"'";
const inList=(a:string[])=>a.map(q).join(",");
const done=new Set([...b1.records,...b2.records,...six.records].map(x=>x.id));
const cohort=audit.rows.filter(x=>!done.has(x.id)).sort((a,b)=>Number(a.hj)-Number(b.hj));
const configuredDir=process.env.WORLDCONS_SPAIN_REMAINING_DIR;
if(!configuredDir)throw Error("WORLDCONS_SPAIN_REMAINING_DIR required");
const dir:string=configuredDir;
const save=async(name:string,data:unknown)=>{const p=join(dir,name+".json");await writeFile(p+".tmp",JSON.stringify(data,null,2)+"\n");await rename(p+".tmp",p);};
const read=async(name:string)=>JSON.parse(await readFile(join(dir,name+".json"),"utf8"));
const fetchRows=async(table:string,key:string,values:string[])=>values.length?readCore("SELECT * FROM "+table+" WHERE "+key+" IN ("+inList(values)+")"):[] as Row[];
const idx=(r:Row[],key:string)=>new Map(r.map(x=>[String(x[key]),x]));
async function main(){
  if(cohort.length!==117||new Set(cohort.map(x=>x.hj)).size!==117)throw Error("cohort_mismatch");
  await mkdir(dir,{recursive:true});
  const allOwners=await readCore("SELECT a.id,a.canonical_url,a.original_url,CAST(json_extract(a.source_metadata,'$.hjId') AS TEXT) hj,a.content_hash,p.state,p.version_id,p.revision FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id WHERE a.source_key='es-tribunal-constitucional'");
  const ownerHj=(r:Row)=>String(r.hj??String(r.canonical_url).match(/\/resolucion\/show\/(\d+)/i)?.[1]??"");
  const groups:Row[]=[];
  for(let i=0;i<cohort.length;i+=5){
    const chunk=cohort.slice(i,i+5);
    const ids=chunk.map(x=>x.id);
    const p=idx(await fetchRows("article_publications_p3","article_id",ids),"article_id");
    const versionIds=chunk.map(x=>String(p.get(x.id)?.version_id??""));
    const [aa,vv,h3,h4,gh,cat]=await Promise.all([
      fetchRows("articles","id",ids),fetchRows("article_content_versions_p3","id",versionIds),
      fetchRows("article_version_heads_p3","article_id",ids),fetchRows("article_revision_heads_v4","article_id",ids),
      fetchRows("e2e_generation_heads_v1","article_id",ids),fetchRows("case_catalog_publications_v1","article_id",ids)
    ]);
    const g=await fetchRows("e2e_generations_v1","generation_id",gh.map(x=>String(x.generation_id)));
    const [pr,ev,out]=await Promise.all([fetchRows("e2e_generation_progress_v1","generation_id",g.map(x=>String(x.generation_id))),fetchRows("e2e_approval_evidence_v1","approval_key",g.map(x=>String(x.approval_key))),fetchRows("e2e_search_repair_outbox_v1","generation_id",g.map(x=>String(x.generation_id)))]);
    const amap=idx(aa,"id"),vmap=idx(vv,"id"),p3map=idx(h3,"article_id"),v4map=idx(h4,"article_id"),ghmap=idx(gh,"article_id"),gmap=idx(g,"generation_id"),prmap=idx(pr,"generation_id"),evmap=idx(ev,"approval_key"),outmap=idx(out,"generation_id"),catmap=idx(cat,"article_id");
    for(const x of chunk){
      const a=amap.get(x.id),pub=p.get(x.id),v=vmap.get(String(pub?.version_id)),h=p3map.get(x.id),h4=v4map.get(x.id),gh=ghmap.get(x.id)??null,g=gh?gmap.get(String(gh.generation_id))??null:null;
      const owners=allOwners.filter(r=>ownerHj(r)===String(x.hj)||[r.original_url,r.canonical_url].some(u=>String(u).match(/\/resolucion\/show\/(\d+)/i)?.[1]===String(x.hj)));
      const record={audit:x,a:a??null,p:pub??null,v:v??null,h:h??null,h4:h4??null,gh,g,pr:g?prmap.get(String(g.generation_id))??null:null,ev:g?evmap.get(String(g.approval_key))??null:null,out:g?outmap.get(String(g.generation_id))??null:null,catalog:catmap.get(x.id)??null,owners};
      await save("core-"+x.hj,record);
      groups.push({hj:Number(x.hj),id:x.id,title:v?.original_title,versionId:v?.id,priority:x.priorPriority,signals:x.signals,chars:typeof v?.cleaned_text==="string"?v.cleaned_text.length:0,bodySame:a?.cleaned_text===v?.cleaned_text,summarySame:a?.summary_json===v?.summary_json,managed:!!gh,priorPolicy:g?.policy_version??null,priorState:g?prmap.get(String(g.generation_id))?.state:null,owners:owners.length,published:pub?.state==="published",currentHeads:!!v&&h?.current_version_id===v.id&&h4?.current_version_id===v.id});
    }
    console.log(JSON.stringify({phase:"core",done:groups.length,total:117}));
  }
  await save("cohort",groups);
  const pacing={robotsCache:new Map<string,string>(),lastRequest:new Map<string,number>()};
  const results:Row[]=[];
  for(const x of groups){
    try{
      let o;
      try{o=await read("official-"+x.hj);}catch{
        o=await readSpainOfficialAdvisorySnapshot(x.hj,{} as never,{requestPacing:pacing,includeDetailIdentity:true});
        await save("official-"+x.hj,o);
      }
      const s=await read("core-"+x.hj);
      const body=String(s.v?.cleaned_text??""),current=String(s.a?.cleaned_text??"");
      const order=compactSpanish(cleanSpainStructuredOrder(o.sections.disposition));
      let archiveOrder=false,format="api";
      try{const p=spainArchivedSections(body,true);archiveOrder=compactSpanish(p.order)===order;format="html";}catch{archiveOrder=!!order&&compactSpanish(body).includes(order);}
      const coreCase=String(s.a?.original_title??"").match(/^(?:SENTENCIA|AUTO|DECLARACI[ÓO]N)\s+\d+\/\d{4}/iu)?.[0].normalize("NFKD").replace(/\p{M}/gu,"").toUpperCase();
      const offCase=String(o.candidate.title).match(/^(?:SENTENCIA|AUTO|DECLARACI[ÓO]N)\s+\d+\/\d{4}/iu)?.[0].normalize("NFKD").replace(/\p{M}/gu,"").toUpperCase();
      const oldCase=String(s.v?.original_title??"").match(/^(?:SENTENCIA|AUTO|DECLARACI[ÓO]N)\s+\d+\/\d{4}/iu)?.[0].normalize("NFKD").replace(/\p{M}/gu,"").toUpperCase();
      const sourceIdentity=!!coreCase&&coreCase===offCase&&oldCase===offCase&&o.candidate.publishedAt===s.a?.original_published_at&&o.candidate.publishedAt===s.v?.original_published_at&&!!o.detailIdentity&&o.hjId===String(x.hj);
      const record={...x,state:"fetched",officialTitle:o.candidate.title,officialDate:o.candidate.publishedAt,ecli:o.detailIdentity?.ecli,restricted:o.explicitlyRestricted,sourceIdentity,archiveOrder,format,currentExact:current===o.text,archivedExact:body===o.text,bodyHash:await spainCorrectionSha(body),coreBodyHash:await spainCorrectionSha(current),officialBodyHash:await spainCorrectionSha(o.text),summaryHash:await spainCorrectionSha(String(s.v?.summary_json??"")),coreSummaryHash:await spainCorrectionSha(String(s.a?.summary_json??"")),officialOrderHash:await spainCorrectionSha(order),officialSectionChars:{antecedents:o.sections.antecedents.length,reasons:o.sections.reasons.length,disposition:o.sections.disposition.length,opinions:o.sections.opinions.length},coreRiskFlags:JSON.parse(s.a?.summary_json??"{}").riskFlags??[],publishedRiskFlags:JSON.parse(s.v?.summary_json??"{}").riskFlags??[]};
      results.push(record);
    }catch(e){results.push({...x,state:"error",error:e instanceof Error?e.message.slice(0,200):String(e)});}
    await save("source-progress",results);
    if(results.length%5===0||results.length===117)console.log(JSON.stringify({phase:"official",done:results.length,total:117,fetched:results.filter(x=>x.state==="fetched").length,errors:results.filter(x=>x.state!=="fetched").map(x=>({hj:x.hj,error:x.error}))}));
  }
  await save("source-index",results);
  console.log(JSON.stringify({phase:"finished",total:results.length,fetched:results.filter(x=>x.state==="fetched").length,identity:results.filter(x=>x.sourceIdentity).length,order:results.filter(x=>x.archiveOrder).length,exactCore:results.filter(x=>x.currentExact).length,errors:results.filter(x=>x.state==="error").map(x=>({hj:x.hj,error:x.error}))}));
}
main().catch(e=>{console.error(e instanceof Error?e.message:String(e));process.exitCode=1;});
