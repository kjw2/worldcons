import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync,readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { NEURIS_DISSENT_TARGET as T,NEURIS_DISSENT_SUPPLEMENT_POLICY as POLICY,correctedNeurisDissentSummary,dissentSupplementProof,extractVerifiedDissentAppendix,verifyNeurisDissentSupplementSnapshot,supplementObject,verifyOriginalNeurisDissentVersion } from "@/lib/ingest/neuris-dissent-supplement";
import { approvalSourceMetadata,transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { approvalIdentity,APPROVAL_HASH_SCHEMA,sha256Canonical,type E2EApprovalContext } from "@/lib/cloudflare/e2e/contracts";
import { canonicalJson } from "@/lib/backfill/canonical-json";
import { currentGenerations } from "@/lib/cloudflare/e2e/generation-state";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { screenNeurisPrivateAiSource } from "../workers/async-pipeline/src/neuris-downstream";
import type { ArticlePublicationTransitionInput } from "@/lib/article-publication/types";
type Row=Record<string,unknown>;
function migrate(db:SqliteD1){
  const applied=new Set([1,2,3,4,5,6,7,12,13,14]);
  for(const file of readdirSync(new URL("../d1/worldcons_core",import.meta.url)).filter(x=>/^\d{4}_.+\.sql$/.test(x)).sort())
    if(!applied.has(Number(file.slice(0,4))))db.db.exec(readFileSync(new URL("../d1/worldcons_core/"+file,import.meta.url),"utf8"));
}
test("supplement migration keeps first-release and immutable-row protections",()=>{
 const db=new SqliteD1();
 try{migrate(db);for(const name of ["bverfg_neuris_version_insert_v1","bverfg_neuris_publication_update_v2","bverfg_neuris_article_columns_v1","bverfg_neuris_version_update_v1","bverfg_neuris_version_delete_v1","bverfg_neuris_releases_update_v1"])
   assert.ok(db.db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name),name);
   assert.match(String(db.db.prepare("SELECT sql FROM sqlite_master WHERE name='bverfg_neuris_version_insert_v1'").get()!.sql),/bverfg_neuris_active_release_v1/);
 }finally{db.close();}
});
test("editorial correction separates procedural dismissal from dissent",async()=>{
 const s=correctedNeurisDissentSummary(validSummary);
 assert.match(s.summary.coreSummary[0],/각하/);assert.match(s.summary.coreSummary[2],/적법성을 확정한 것이 아니다/);
 assert.match(s.summary.coreSummary[3],/별개의견/);assert.equal(s.aiMetadata,undefined);
 await assert.rejects(extractVerifiedDissentAppendix("altered"),/official_identity/);
 assert.equal(await verifyNeurisDissentSupplementSnapshot({},{}),null);
});
test("actual archived dissent is appended by a guarded transaction and verified in search",{skip:!process.env.WORLDCONS_TEST_NEURIS_SUPPLEMENT_REMOTE},async()=>{
 const aid="'"+T.articleId+"'",tables=["articles","article_content_versions_p3","article_publications_p3","article_version_heads_p3","article_revision_heads_v4","bverfg_neuris_promotions_v1","bverfg_neuris_releases_v1","bverfg_neuris_ai_claims_v1","bverfg_neuris_ai_results_v1","e2e_generations_v1","e2e_generation_heads_v1","e2e_approval_evidence_v1","article_audit_ledger_p3","article_publication_history_p3","legacy_version_freshness_classifications_v4","article_tags"];
 const sql=tables.map(t=>"SELECT * FROM "+t+" WHERE "+(t==="articles"?"id":"article_id")+"="+aid);
 tables.push("e2e_generation_progress_v1","sources","tags");
 sql.push("SELECT * FROM e2e_generation_progress_v1 WHERE generation_id='"+T.generationId+"'","SELECT * FROM sources WHERE id=(SELECT source_id FROM articles WHERE id="+aid+")","SELECT t.* FROM tags t JOIN article_tags a ON a.tag_id=t.id WHERE a.article_id="+aid);
 const opts={windowsHide:true,maxBuffer:20*1024*1024,timeout:90000};
 const res=JSON.parse(execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","d1","execute","worldcons_core","--remote","--yes","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",sql.join(";")],opts).toString("utf8"));
 assert.equal(res.length,tables.length);
 const data=Object.fromEntries(tables.map((t,i)=>{assert.equal(res[i].success,true,t);return [t,res[i].results as Row[]]}));
 const a=data.articles[0],previous=await verifyOriginalNeurisDissentVersion(data.article_content_versions_p3.find(x=>x.id===T.versionId)!);
 const archived=JSON.parse(execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","r2","object","get","worldcons-artifacts/"+T.archiveRef,"--remote","--pipe","--config","workers/async-pipeline/wrangler.jsonc"],opts).toString("utf8"));
 assert.equal(await sha256Canonical(archived),T.archiveHash);
 const appendix=await extractVerifiedDissentAppendix(archived.text);
 assert.equal(appendix.length,13162);assert.ok(Object.values(screenNeurisPrivateAiSource(appendix)).every(n=>n===0));
 const summary=correctedNeurisDissentSummary(previous.summary_json),now="2026-12-05T04:00:00.000Z",actor="worldcons-neuris-official-dissent-repair";
 const metadata=approvalSourceMetadata({...supplementObject(previous.source_metadata),neurisDissentSupplement:dissentSupplementProof()},true);
 const reviewed={...a,cleaned_text:previous.cleaned_text+"\n\n"+appendix,summary_json:JSON.stringify(summary),korean_title:summary.koreanTitle,source_metadata:metadata,summarized_at:now};
 assert.ok(await verifyNeurisDissentSupplementSnapshot(reviewed,previous));
 assert.equal(await verifyNeurisDissentSupplementSnapshot({...reviewed,cleaned_text:reviewed.cleaned_text+"altered"},previous),null);
 // The live publication has already advanced. Verify its actual supplement
 // before reconstructing revision one from immutable history in the test DB.
 const first=data.article_publication_history_p3.find(x=>Number(x.publication_revision)===1);
 const generation=data.e2e_generations_v1.find(x=>x.generation_id===T.generationId);
 const publication=data.article_publications_p3[0];
 assert.ok(first && generation && first.to_version_id===T.versionId && first.to_state==="published");
 assert.equal(generation.expected_version_id,T.versionId);
 assert.equal(generation.expected_publication_id,first.publication_id);
 assert.equal(publication.id,first.publication_id);
 if(Number(publication.revision)===2){
   const live=data.article_content_versions_p3.find(x=>x.id===publication.version_id);
   assert.ok(live && Number(live.revision)===2 && await verifyNeurisDissentSupplementSnapshot(live,previous));
   assert.equal(live.cleaned_text,reviewed.cleaned_text);
   assert.ok(data.e2e_generations_v1.some(x=>x.generation_id===data.e2e_generation_heads_v1[0].generation_id &&
     x.expected_version_id===live.id && x.policy_version===POLICY));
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
 Object.assign(data.e2e_generation_heads_v1[0],{generation_id:T.generationId,generation_seq:generation.generation_seq,
   updated_at:generation.created_at});
 const db=new SqliteD1(),search=new SqliteD1("search");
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
  const id=await approvalIdentity(T.articleId,reviewed,POLICY);
  const artifact={proof:dissentSupplementProof(),appendix,summaryJson:reviewed.summary_json,versionMetadata:JSON.stringify(metadata)},artifactHash=await sha256Canonical(artifact);
  const approval:E2EApprovalContext={hashSchema:APPROVAL_HASH_SCHEMA,mode:"automatic",policyVersion:POLICY,evidenceRef:"core:e2e-approval:"+id.approvalKey,sourceEvidenceRef:"core:neuris-dissent-supplement:"+artifactHash,pipelineRunId:"test:repair",discoveryCandidateId:"native:6c5617659ac24ba0d71237c3bae310b3"};
  const input:ArticlePublicationTransitionInput={articleId:T.articleId,expectedVersionRevision:1,expectedPublicationRevision:1,expectedLegacyUpdatedAt:String(a.updated_at),idempotencyKey:"test:"+id.approvalKey,targetState:"published",captureLegacy:true,actorType:"system",actorId:actor,provenanceActorType:"import",provenanceActorId:actor,promptRef:POLICY,reason:"Verified official dissent supplement.",e2eApproval:approval};
  const options={reviewedArticle:reviewed,async approvalEvidence(version:Row){
    assert.ok(await verifyNeurisDissentSupplementSnapshot(version,previous));assert.deepEqual(await approvalIdentity(T.articleId,version,POLICY),id);
    const proof={schema:"worldcons.neuris-dissent-supplement-approval.v1",...id,articleId:T.articleId,policyVersion:POLICY,actorId:actor,versionId:version.id,versionHash:version.content_hash,sourceArtifact:artifact,sourceArtifactHash:artifactHash,sourceArtifactRef:approval.sourceEvidenceRef,candidateId:approval.discoveryCandidateId,pipelineRunId:approval.pipelineRunId,observedAt:now,humanApproval:false,legalAccuracyVerified:false,checks:{officialIdentity:true,officialOrder:true,archivedApiIntegrity:true,fullDissent:true,previousReleasePreserved:true,summarySchema:true,automatedLegalAuditPassed:true,directIdentifierScreenPassed:true}};
    return db.prepare("INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(id.approvalKey,T.articleId,id.approvalSnapshotHash,id.sourceContentHash,POLICY,approval.evidenceRef,approval.sourceEvidenceRef,artifactHash,approval.discoveryCandidateId,approval.pipelineRunId,canonicalJson(proof),now);
  }};
  assert.equal((await transitionArticlePublicationInD1(db,input)).ok,false);
  assert.throws(()=>db.db.prepare("UPDATE article_content_versions_p3 SET cleaned_text='corrupt' WHERE id=?").run(T.versionId),/immutable/);
  assert.throws(()=>db.db.prepare("UPDATE articles SET cleaned_text='corrupt' WHERE id=?").run(T.articleId),/private_hold/);
  db.failAtEnd=true;assert.equal((await transitionArticlePublicationInD1(db,input,undefined,options)).ok,false);
  assert.equal(db.db.prepare("SELECT version_id FROM article_publications_p3 WHERE article_id=?").get(T.articleId)!.version_id,T.versionId);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM e2e_approval_evidence_v1 WHERE policy_version=?").get(POLICY)!.n,0);
  db.failAtEnd=false;
  const result=await transitionArticlePublicationInD1(db,input,undefined,options);
  assert.equal(result.ok,true,JSON.stringify(result));if(!result.ok)throw Error("publish failed");
  assert.equal(result.data.versionRevision,2);assert.equal(result.data.publicationRevision,2);
  assert.equal(db.db.prepare("SELECT cleaned_text FROM article_content_versions_p3 WHERE id=?").get(T.versionId)!.cleaned_text,previous.cleaned_text);
  assert.equal(db.db.prepare("SELECT version_id FROM bverfg_neuris_releases_v1 WHERE article_id=?").get(T.articleId)!.version_id,T.versionId);
  assert.equal(db.db.prepare("SELECT cleaned_text FROM articles WHERE id=?").get(T.articleId)!.cleaned_text,null);
  assert.equal((await currentGenerations(db,[T.articleId])).get(T.articleId)?.input_current,true);
  const message={schemaVersion:1 as const,type:"e2e-search-repair" as const,outboxId:result.data.generation!.searchRepairOutboxId!};
  assert.equal((await consumeSearchRepair(db,search,message)).status,"awaiting_verification");
  const apiBaseUrl="https://fixture.example/api",fetcher:typeof fetch=async input=>handleWorldconsSearchRequest(new Request(String(input)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:db,searchBinding:search});
  assert.equal((await verifySearchRepair(db,search,message,{apiBaseUrl,fetch:fetcher,deploymentRef:"fixture:neuris-supplement"})).status,"completed_verified");
 }finally{db.close();search.close();}
});
