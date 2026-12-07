/** Exact predecessor capture for the verified source-completeness cases. */
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { germanSnapshotTables } from "../lib/ingest/germany-legacy-correction";
import { select,getObject } from "./audit-germany-published-sources";
import { sha } from "./lib/germany-audit-official";
type Row = Record<string,any>;
const dir=".wrangler/germany-source-completeness";
const ids=["14f2992d-2b99-46b8-9067-9acb165fe56d","2cce580d-5c01-4d4a-bbfe-467fe33b6fe7","982fd010-1d1a-4327-aef9-8dbe3015ef02","df55ba31-ce5b-4fb2-8822-19cae23e27d1"];
async function main(){
  assert.deepEqual(process.argv.slice(2),["--remote"]);
  const original=JSON.parse(await readFile(join(dir,"current-snapshots.json"),"utf8"));
  const rows:Record<string,Row[]>={};
  for(const [key,[table,column]] of Object.entries(germanSnapshotTables)){
    rows[key]=await select<Row>(`SELECT * FROM ${table} WHERE ${column} IN (${(key==="sourcePolicy"?["de-bverfg"]:ids).map(v=>"'"+v+"'").join(",")}) ORDER BY ${column}`);
  }
  const captures=[];
  await mkdir(join(dir,"replacement"),{recursive:true});
  for(const id of ids){
    const a=rows.article.find(r=>r.id===id),p=rows.publication.find(r=>r.article_id===id),v=rows.version.find(r=>r.id===p?.version_id);
    const prior=original.rows.find((r:Row)=>r.id===id);
    const proof=JSON.parse(await readFile(join(dir,"official",id+".proof.json"),"utf8"));
    assert.ok(a&&p&&v&&prior&&proof.status==="identity_verified"&&proof.storedReasonsExact===true);
    assert.equal(p.version_id,prior.version_id);assert.equal(a.updated_at,prior.updated_at);
    assert.equal(sha(String(v.cleaned_text)),proof.bodySha256);
    assert.equal(sha(String(v.summary_json)),proof.summarySha256);
    const ref=v.raw_text_storage_ref,hash=v.raw_text_blob_hash;
    assert.ok(typeof ref==="string"&&typeof hash==="string"&&ref.endsWith(hash+".json"));
    const bytes=await getObject(ref);
    assert.equal(sha(bytes),hash);assert.equal(bytes.length,Number(v.raw_text_blob_size));
    assert.equal(JSON.parse(bytes.toString("utf8")),v.cleaned_text);
    await writeFile(join(dir,"replacement",hash+".json"),bytes);
    const counts=Object.fromEntries(Object.entries(germanSnapshotTables).map(([key,[,col]])=>[key,rows[key].filter(r=>r[col]===(key==="sourcePolicy"?"de-bverfg":id)).length]));
    const info={id,revision:v.revision,publicationRevision:p.revision,counts,coreBodyExact:a.cleaned_text===v.cleaned_text,coreSummaryExact:a.summary_json===v.summary_json,
      rawExact:a.raw_text_storage_ref===v.raw_text_storage_ref,metadata:JSON.parse(a.source_metadata),caseKey:a.case_key,
      lifecycle:[a.lifecycle_collection_state,a.lifecycle_processing_state,a.lifecycle_review_state,a.lifecycle_attention_state],identifiers:rows.identifiers.filter(r=>r.article_id===id).map(r=>({type:r.identifier_type,raw:r.raw_value,primary:r.is_primary}))};
    captures.push(info);console.log(JSON.stringify(info));
  }
  await writeFile(join(dir,"replacement","rows.json"),JSON.stringify({capturedAt:new Date().toISOString(),auditSha256:original.auditSha256,rows},null,2));
}
main().catch(e=>{console.error(e instanceof Error?e.message:"capture_failed");process.exitCode=1});
