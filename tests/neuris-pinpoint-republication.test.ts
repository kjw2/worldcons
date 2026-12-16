import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync,readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { parseD1MigrationVerifyDirectives } from "@/lib/cloudflare/d1/remote/migration-apply";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { getObject, select } from "../scripts/audit-germany-published-sources";
import { pinpointCommand, runPinpointCommand } from "../workers/async-pipeline/src/neuris-pinpoint";
import type { NeurisBindings } from "../workers/async-pipeline/src/neuris-core-promotion";
import targets from "@/lib/ingest/neuris-pinpoint-targets.json";
import { PINPOINT_POLICY, PINPOINT_LEDGER, pinpointHash, readPinpointRelease, restorePinpoints, publicationBody, reasonReview,
  verifyPinpointRelease } from "@/lib/ingest/neuris-pinpoint";
type Row=Record<string,unknown>;
function migrate(db:SqliteD1){
  const applied=new Set([1,2,3,4,5,6,7,12,13,14]);
  for(const file of readdirSync(new URL("../d1/worldcons_core",import.meta.url)).filter(x=>/^\d{4}_.+\.sql$/.test(x)).sort())
    if(!applied.has(Number(file.slice(0,4))))db.db.exec(readFileSync(new URL("../d1/worldcons_core/"+file,import.meta.url),"utf8"));
}

const T=targets.find(x=>x.doc==="KVRE467532601")!;
test("only the reviewed ledger and the six undisputed IDs are in the publication guard",async()=>{
  const raw=readFileSync(new URL("../docs/operations/worldcons-neuris-pinpoint-candidates-20261215.jsonl",import.meta.url),"utf8").replaceAll("\r\n","\n");
  assert.equal(await pinpointHash(raw),PINPOINT_LEDGER);
  assert.equal(targets.length,8);
  const entries=raw.trim().split("\n").map(s=>JSON.parse(s));
  assert.equal(entries.length,targets.length);
  assert.equal(targets.reduce((n,t)=>n+t.references,0),254);
  assert.equal(targets.filter(t=>!t.hold).reduce((n,t)=>n+t.references,0),189);
  const db=new SqliteD1();
  try {
    migrate(db);
    const sql=String(db.db.prepare("SELECT sql FROM sqlite_master WHERE type='view' AND name='bverfg_neuris_pinpoint_authority_v1'").get()!.sql);
    const directives=parseD1MigrationVerifyDirectives(readFileSync(new URL("../d1/worldcons_core/0029_bverfg_neuris_pinpoints.sql",import.meta.url),"utf8"));
    assert.equal(directives.length,3);
    for(const rule of directives){
      const trigger=db.db.prepare("SELECT sql FROM sqlite_master WHERE name=? AND type=?").get(rule.name,rule.type);
      assert.ok(trigger && rule.sqlIncludes.every(s=>String(trigger.sql).includes(s)));
    }
    for(const [i,t] of targets.entries()){
      for(const [k,v] of Object.entries(entries[i]))assert.deepEqual((t as Row)[k],v,k);
      assert.equal(t.approved,false);
      assert.equal(t.hold,["KVRE467412601","KVRE467542601"].includes(t.doc));
      assert.equal(sql.includes(t.articleId),!t.hold);
      if(!t.hold)assert.ok(sql.includes(JSON.stringify(t.replacements)));
    }
    assert.equal(db.db.prepare("SELECT * FROM bverfg_neuris_pinpoint_authority_v1").all().length,0);
  } finally {db.close();}
});
test("commands bind one known owner and cannot override holds or supply a body",async()=>{
  const mode="publish-neuris-pinpoints",articleId=T.articleId,reviewHash="a".repeat(64);
  assert.equal(pinpointCommand({mode:"noop"}),null);
  assert.deepEqual(pinpointCommand({mode:"inspect-neuris-pinpoints",articleId}),{articleId,reviewHash:null});
  assert.deepEqual(pinpointCommand({mode,articleId,reviewHash}),{articleId,reviewHash});
  for(const cmd of [{mode,articleId},{mode,articleId,reviewHash,body:"text"},{mode,articleId:"*",reviewHash},
    {mode,articleId,reviewHash:"123"},{mode:"inspect-neuris-pinpoints",articleId,reviewHash},
    ...targets.filter(t=>t.hold).map(t=>({mode,articleId:t.articleId,reviewHash}))])
    assert.throws(()=>pinpointCommand(cmd),/neuris_pinpoint/);
  await assert.rejects(restorePinpoints(T,{}),/previous_snapshot/);
  assert.equal(await verifyPinpointRelease({}, {}, {}),false);
});
test("eight immutable P3 bodies match the ledger and SQL independently reconstructs the allowed six",
 {skip:!process.env.WORLDCONS_TEST_NEURIS_PINPOINT_REMOTE},async()=>{
  const ids=targets.map(t=>{assert.match(t.versionId,/^[a-f0-9-]{36}$/u);return "'"+t.versionId+"'";});
  const versions=await select<Row>("SELECT id,article_id,content_hash,revision,source_key,version_role,original_url,"+
    "canonical_url,original_published_at,summary_json,source_metadata,cleaned_text FROM article_content_versions_p3 "+
    "WHERE id IN ("+ids.join(",")+")");
  assert.equal(versions.length,8);
  const db=new SqliteD1();
  try {
    migrate(db);
    const view=String(db.db.prepare("SELECT sql FROM sqlite_master WHERE type='view' AND name='bverfg_neuris_pinpoint_authority_v1'").get()!.sql);
    // Exercise the SQL edit loop on these immutable texts without manufacturing any court approvals.
    const sql=view.slice(view.indexOf("WITH RECURSIVE"),view.indexOf("permissions AS ("))+
      "rebuilt(article_id,next_id,next_hash,i,edits,body) AS ("+
      "SELECT article_id,'','',json_array_length(edits),edits,? FROM pins WHERE article_id=? "+
      view.slice(view.indexOf("UNION ALL"));
    const restore=db.db.prepare(sql);
    for(const t of targets){
      const v=versions.find(x=>x.id===t.versionId)!;
      const corrected=await restorePinpoints(t,v);
      const result=restore.get(String(v.cleaned_text),t.articleId);
      if(t.hold)assert.equal(result,undefined);
      else assert.ok(result?.body===corrected,t.doc);
      await assert.rejects(restorePinpoints(t,{...v,cleaned_text:v.cleaned_text+"!"}),/previous_body/);
      await assert.rejects(restorePinpoints(t,{...v,summary_json:"{}"}),/previous_snapshot/);
      if(t.unchangedSuffixLength)assert.ok(corrected.endsWith(String(v.cleaned_text).slice(-13164)));
    }
  }finally{db.close();}
});
test("only the two independently reviewed decisions can use the reason command", () => {
 for(const t of targets){
  const cmd={mode:"publish-neuris-reasons",articleId:t.articleId,reviewHash:"a".repeat(64)};
  if(!t.hold) assert.throws(()=>pinpointCommand(cmd));
  else {
   assert.equal(pinpointCommand(cmd)?.reasons,true);
   assert.throws(()=>pinpointCommand({...cmd,mode:"publish-neuris-pinpoints"}));
   assert.throws(()=>pinpointCommand({...cmd,body:"other"}));
   assert.throws(()=>pinpointCommand({...cmd,reviewHash:""}));
  }
 }
});
for (const target of [T,...targets.filter(t=>t.hold)]) test("archived court HTML to corrected P3, rollback, public search verification and replay "+target.doc,
 {skip:!process.env.WORLDCONS_TEST_NEURIS_PINPOINT_REMOTE},async()=>{
 const T=target;
 const aid="'"+T.articleId+"'",tables=["articles","article_content_versions_p3","article_publications_p3","article_version_heads_p3","article_revision_heads_v4","bverfg_neuris_promotions_v1","bverfg_neuris_releases_v1","bverfg_neuris_ai_claims_v1","bverfg_neuris_ai_results_v1","e2e_generations_v1","e2e_generation_heads_v1","e2e_approval_evidence_v1","article_audit_ledger_p3","article_publication_history_p3","legacy_version_freshness_classifications_v4","article_tags"];
 const sql=tables.map(t=>"SELECT * FROM "+t+" WHERE "+(t==="articles"?"id":"article_id")+"="+aid);
 tables.push("e2e_generation_progress_v1","sources","tags");
 sql.push("SELECT * FROM e2e_generation_progress_v1 WHERE generation_id='"+T.generation+"'","SELECT * FROM sources WHERE id=(SELECT source_id FROM articles WHERE id="+aid+")","SELECT t.* FROM tags t JOIN article_tags a ON a.tag_id=t.id WHERE a.article_id="+aid);
 tables.push("e2e_verification_evidence_v1");
 sql.push("SELECT * FROM e2e_verification_evidence_v1 WHERE generation_id='"+T.generation+"'");
 const opts={windowsHide:true,maxBuffer:20*1024*1024,timeout:90000};
 const res=JSON.parse(execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","worldcons_core","--remote","--yes","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql.join(";")],opts).toString("utf8"));
 assert.equal(res.length,tables.length);
 const data=Object.fromEntries(tables.map((t,i)=>{assert.equal(res[i].success,true,t);return [t,res[i].results as Row[]]}));

 // Check a live successor before rebuilding the prior state only in the isolated fixture.
 const first=data.article_publication_history_p3.find(x=>Number(x.publication_revision)===1);
 const generation=data.e2e_generations_v1.find(x=>x.generation_id===T.generation);
 const publication=data.article_publications_p3[0];
 assert.ok(first && generation && first.to_version_id===T.versionId && first.to_state==="published");
 assert.equal(generation.expected_version_id,T.versionId);
 assert.equal(generation.expected_publication_id,first.publication_id);
 assert.equal(publication.id,first.publication_id);
 if(Number(publication.revision)===2){
   const live=data.article_content_versions_p3.find(x=>x.id===publication.version_id);
   const head=data.e2e_generations_v1.find(x=>x.generation_id===data.e2e_generation_heads_v1[0].generation_id);
   const approval=data.e2e_approval_evidence_v1.find(x=>x.approval_key===head?.approval_key);
   const parent=data.article_content_versions_p3.find(x=>x.id===T.versionId);
   assert.ok(live && parent && head && approval && head.expected_version_id===live.id &&
     head.policy_version===PINPOINT_POLICY && await verifyPinpointRelease(parent,live,approval));
 }else{
   assert.equal(Number(publication.revision),1);
   assert.equal(publication.version_id,T.versionId);
 }
 data.article_content_versions_p3=data.article_content_versions_p3.filter(x=>x.id===T.versionId);
 data.article_publication_history_p3=[first];
 data.article_audit_ledger_p3=data.article_audit_ledger_p3.filter(x=>x.article_version_id===T.versionId ||
   Number(x.publication_revision)===1);
 data.legacy_version_freshness_classifications_v4=data.legacy_version_freshness_classifications_v4.filter(x=>x.version_id===T.versionId);
 data.e2e_generations_v1=[generation];
 data.e2e_approval_evidence_v1=data.e2e_approval_evidence_v1.filter(x=>x.approval_key===generation.approval_key);
 assert.equal(data.e2e_approval_evidence_v1.length,1);
 Object.assign(publication,{version_id:first.to_version_id,revision:first.publication_revision,state:first.to_state,
   decided_by_type:first.actor_type,decided_by_id:first.actor_id,reason:first.reason,published_at:first.occurred_at,
   withdrawn_at:null,updated_at:first.occurred_at});
 for(const table of ["article_version_heads_p3","article_revision_heads_v4"])
   Object.assign(data[table][0],{current_version_id:T.versionId,current_revision:1,updated_at:first.occurred_at});
 Object.assign(data.e2e_generation_heads_v1[0],{generation_id:T.generation,generation_seq:generation.generation_seq,
   updated_at:generation.created_at});
 const db=new SqliteD1(),search=new SqliteD1("search"),ingest=new SqliteD1("ingest");
 try{
  migrate(db);
  // Test-only: seed the prior immutable production snapshot in memory,
  // restore every trigger before exercising the real publication authority.
  const triggers=db.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all();
  db.db.exec("PRAGMA foreign_keys=OFF");
  for(const t of triggers)db.db.exec('DROP TRIGGER "'+t.name+'"');
  for(const [table,rows] of Object.entries(data)){
   const cols=new Set(db.db.prepare("PRAGMA table_xinfo("+table+")").all().filter(x=>Number(x.hidden)===0).map(x=>x.name));
   for(const row of rows){const keys=Object.keys(row).filter(k=>cols.has(k));
    db.db.prepare("INSERT OR IGNORE INTO "+table+"("+keys.join(",")+") VALUES("+keys.map(()=>"?").join(",")+")").run(...keys.map(k=>row[k]??null) as never[]);}
  }
  for(const t of triggers)db.db.exec(String(t.sql));
  db.db.exec("PRAGMA foreign_keys=ON");

  const previous=data.article_content_versions_p3.find(row=>row.id===T.versionId)!;
  const body=await publicationBody(T,previous);
  if(T.hold){
    assert.equal(await pinpointHash(body),reasonReview(T.articleId)?.expected);
    assert.notEqual(body,await restorePinpoints(T,previous));
  }
  const cache=new Map<string,Buffer>();
  const bucket={
    async get(k:string){
      if(!cache.has(k) && !k.includes("/neuris-pinpoint-review-v1/"))cache.set(k,Buffer.from(await getObject(k)));
      const b=cache.get(k);
      return b ? {arrayBuffer:async()=>new Uint8Array(b).buffer} : null;
    },
    async put(k:string,b:Uint8Array){cache.set(k,Buffer.from(b));}
  };
  const bindings={coreDb:db,ingestDb:ingest,bucket} as unknown as NeurisBindings;
  const run=(reviewHash:string|null)=>runPinpointCommand(bindings,{articleId:T.articleId,reviewHash,...(T.hold?{reasons:true as const}:{})},"test-case");
  const ready=await run(null);
  assert.equal(ready.state,"ready_for_review",JSON.stringify(ready));
  if(!("reviewHash" in ready) || typeof ready.reviewHash!=="string")throw Error("missing seal");
  const seal=ready.reviewHash;
  assert.equal(ready.references,T.references);
  await assert.rejects(run("a".repeat(64)),/missing_artifact/);
  const receipt=[...cache.keys()].find(k=>k.endsWith(seal+".json"))!;
  const backup=cache.get(receipt)!;
  cache.set(receipt,Buffer.from(JSON.stringify({...JSON.parse(backup.toString()),references:0})));
  await assert.rejects(run(seal),/review_changed/);
  cache.set(receipt,backup);
  const html=[...cache.keys()].find(k=>k.endsWith(".html"))!, original=cache.get(html)!;
  cache.set(html,Buffer.from("changed"));
  await assert.rejects(run(seal),/court_hash/);
  cache.set(html,original);
  db.failAtEnd=true;
  await assert.rejects(run(seal),/publication_/);
  assert.equal(db.db.prepare("SELECT version_id FROM article_publications_p3 WHERE article_id=?").get(T.articleId)!.version_id,T.versionId);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM e2e_approval_evidence_v1 WHERE policy_version=?").get(PINPOINT_POLICY)!.n,0);
  db.failAtEnd=false;
  const result=await run(seal);
  assert.equal(result.state,"published_pending_verification");
  if(!("outboxId" in result) || !result.outboxId)throw Error("missing outbox");
  const version=db.db.prepare("SELECT * FROM article_content_versions_p3 WHERE id=?").get(result.versionId!)!;
  assert.equal(version.parent_version_id,T.versionId);
  assert.ok(version.cleaned_text===body);
  assert.ok(version.summary_json===previous.summary_json && version.source_metadata===previous.source_metadata);
  assert.ok(db.db.prepare("SELECT cleaned_text FROM article_content_versions_p3 WHERE id=?").get(T.versionId)!.cleaned_text===previous.cleaned_text);
  assert.equal(db.db.prepare("SELECT version_id FROM bverfg_neuris_releases_v1 WHERE article_id=?").get(T.articleId)!.version_id,T.firstVersion);
  assert.equal(db.db.prepare("SELECT cleaned_text FROM articles WHERE id=?").get(T.articleId)!.cleaned_text,null);
  const proof=db.db.prepare("SELECT * FROM e2e_approval_evidence_v1 WHERE policy_version=?").get(PINPOINT_POLICY)!;
  assert.ok(await verifyPinpointRelease(previous,version,proof));
  if(T.hold){
    const doc=JSON.parse(String(proof.evidence_document));
    doc.checks.reasonComparisonVerified=false;
    assert.equal(await verifyPinpointRelease(previous,version,{...proof,evidence_document:JSON.stringify(doc)}),false);
    assert.equal(await verifyPinpointRelease(previous,{...version,cleaned_text:await restorePinpoints(T,previous)},proof),false);
  }
  assert.equal(await verifyPinpointRelease(previous,{...version,cleaned_text:body+"X"},proof),false);
  assert.equal(await verifyPinpointRelease(previous,version,{...proof,source_artifact_hash:"X"}),false);
  assert.equal((await readPinpointRelease(db,T.articleId))?.versionId,result.versionId);
  const message={schemaVersion:1 as const,type:"e2e-search-repair" as const,outboxId:result.outboxId};
  assert.equal((await consumeSearchRepair(db,search,message)).status,"awaiting_verification");
  const apiBaseUrl="https://fixture.example/api",fetcher:typeof fetch=async input=>handleWorldconsSearchRequest(new Request(String(input)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:db,searchBinding:search});
  const vr=await verifySearchRepair(db,search,message,{apiBaseUrl,fetch:fetcher,deploymentRef:"fixture:pinpoint"});
  assert.equal(vr.status,"completed_verified",JSON.stringify(vr));
  assert.equal((await run(seal)).state,"already_published");
  await assert.rejects(run("b".repeat(64)),/replay/);
 }finally{db.close();search.close();ingest.close();}
});
