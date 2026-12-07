/** Read only the three final German source predecessors. */
import assert from "node:assert/strict";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { germanSnapshotTables,type GermanRow } from "../lib/ingest/germany-legacy-correction";
import { sha } from "./lib/germany-audit-official";
const run=promisify(execFile);
const dir=".wrangler/germany-final-source";
const ids=["07dfc3d3-f8ec-41ec-bd32-e522f09ccbbb","bd30fb13-7825-4335-9181-a0fdcf976653","c7b91f03-e835-489e-b2f9-1a646214d227"];
const quote=(v:string)=>{assert.match(v,/^[a-z0-9-]+$/u);return "'"+v+"'";};
const rows:Record<string,GermanRow[]>={};let reads=0;
async function query(key:string,sql:string,search=false){
 const {stdout}=await run(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute",search?"worldcons_search":"worldcons_core","--remote","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql],{encoding:"utf8",windowsHide:true,timeout:60000,maxBuffer:16*1024*1024,env:{...process.env,WRANGLER_SEND_METRICS:"false"}});
 const result=JSON.parse(stdout.slice(stdout.indexOf("[")))[0];assert.equal(result.success,true);assert.equal(result.meta.changes,0);
 assert.ok(Number.isFinite(result.meta.rows_read)&&result.meta.rows_read<5000,"read budget: "+key+" "+result.meta.rows_read);
 reads+=result.meta.rows_read; rows[key]=result.results;console.log(JSON.stringify({key,count:rows[key].length,reads:result.meta.rows_read}));
}
async function main(){
 assert.deepEqual(process.argv.slice(2),["--remote"]);
 const prior=JSON.parse(await readFile(".wrangler/germany-source-completeness/current-snapshots.json","utf8"));
 const list=ids.map(quote).join(",");
 const tables={...germanSnapshotTables,approval:["e2e_approval_evidence_v1","article_id"],publicationHistory:["article_publication_history_p3","article_id"],outbox:["e2e_search_repair_outbox_v1","article_id"],search:["search_documents","article_id"],searchFts:["search_fts","article_id"],searchGuard:["e2e_search_generation_guards_v1","article_id"]};
 const jobs=Object.entries(tables).map(([key,[table,col]])=>()=>query(key,`SELECT * FROM ${table} WHERE ${key==="sourcePolicy"?"source_key='de-bverfg'":col+" IN ("+list+")"}`,key.startsWith("search")));
 for(let i=0;i<jobs.length;i+=3)await Promise.all(jobs.slice(i,i+3).map(f=>f()));
 const gens=rows.generation.map(r=>quote(String(r.generation_id))).join(",");assert.ok(gens);
 await Promise.all([query("progress",`SELECT * FROM e2e_generation_progress_v1 WHERE generation_id IN (${gens})`),query("verification",`SELECT * FROM e2e_verification_evidence_v1 WHERE generation_id IN (${gens})`)]);
 await query("pins",`SELECT a.id,a.updated_at,p.version_id,p.revision FROM articles a INDEXED BY articles_id_source_key_v4_key JOIN article_publications_p3 p ON p.article_id=a.id WHERE a.id IN (${list}) AND a.source_key='de-bverfg' AND p.state='published'`);
 for(const id of ids){
  const a=rows.article.find(r=>r.id===id),p=rows.publication.find(r=>r.article_id===id),v=rows.version.find(r=>r.id===p?.version_id),pin=rows.pins.find(r=>r.id===id),old=prior.rows.find((r:GermanRow)=>r.id===id);
  assert.ok(a&&p&&v&&pin&&old);assert.equal(pin.updated_at,a.updated_at);assert.equal(pin.version_id,p.version_id);assert.equal(pin.revision,p.revision);assert.equal(v.id,id.startsWith("bd30fb13")?"97f622b9-400a-5b89-a7d9-cb72967b51cd":old.version_id);
  assert.equal(v.cleaned_text,old.body);if(id.startsWith("bd30fb13"))assert.equal(sha(String(v.summary_json)),"bce357327486e666c51e40a61f118087e5f453a2963d58df110b6a77b508b5c0");else assert.equal(v.summary_json,old.summary);
  console.log(JSON.stringify({id,revision:p.revision,versionRole:v.version_role,coreBodyEqual:a.cleaned_text===v.cleaned_text,coreSummaryEqual:a.summary_json===v.summary_json,rawRef:v.raw_text_storage_ref,coreRawRef:a.raw_text_storage_ref,catalog:rows.catalog.filter(r=>r.article_id===id).map(r=>({state:r.state,anchor:r.source_anchor_version_id})),generation:rows.generation.filter(r=>r.article_id===id).map(r=>({id:r.generation_id,policy:r.policy_version})),identifiers:rows.identifiers.filter(r=>r.article_id===id).map(r=>({type:r.identifier_type,raw:r.raw_value,primary:r.is_primary})),bodyHash:sha(String(v.cleaned_text)),summaryHash:sha(String(v.summary_json))}));
 }
 await mkdir(dir,{recursive:true});await writeFile(dir+"/rows.json",JSON.stringify({capturedAt:new Date().toISOString(),reads,auditSha256:prior.auditSha256,rows}));console.log("Total D1 rows read: "+reads);
}
main().catch(e=>{console.error(e instanceof Error?e.message:"capture_failed");process.exitCode=1});
