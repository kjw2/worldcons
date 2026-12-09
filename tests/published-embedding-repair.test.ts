import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {SqliteD1,articleId} from "./helpers/e2e-core-fixture";
import {repairPublishedEmbeddings,type PublishedEmbeddingOptions} from "../lib/ingest/published-embedding-repair";
import {readPublishedEmbeddingBulkState} from "../lib/cloudflare/async-pipeline/published-embedding-coordinator";
import {embeddingText,type EmbeddingArtifact} from "../lib/ai/embeddings";
import type {SummaryJson} from "../lib/db/types";
import {buildVectorRecordMetadata} from "../lib/cloudflare/search-vector/metadata";
import {EmbeddingProviderFailure} from "../lib/ai/embedding-provider-diagnostic";
const version="22222222-2222-4222-a222-222222222222",oldVersion="33333333-3333-4333-a333-333333333333",publication="44444444-4444-4444-a444-444444444444";
const currentHash="a".repeat(64),oldHash="b".repeat(64),stamp="2026-12-08T00:00:00.000Z";
const summary={koreanTitle:"판례",summary:{coreSummary:["헌법 해석"],background:"사건 배경",implications:"의의"},tags:["헌법"],entities:[{type:"court",normalizedName:"Court"}]} as unknown as SummaryJson;
const inputHash=createHash("sha256").update(embeddingText(summary)).digest("hex");
const artifact:EmbeddingArtifact={provider:"gemini",model:"gemini-embedding-001",dimensions:1536,inputHash,generatedAt:stamp,vector:Array.from({length:1536},(_,i)=>i===0?1:0)};
const metadata=(vid=version,ch=currentHash)=>buildVectorRecordMetadata({sourceKey:"fr-conseil-constitutionnel",jurisdiction:"FR",contentType:"decision",language:"fr",originalPublishedAt:stamp,articleVersionId:vid,contentHash:ch,provider:artifact.provider,model:artifact.model,dimensions:artifact.dimensions,inputHash:artifact.inputHash,generatedAt:stamp});
function fixture(t:TestContext,publishedSummary=JSON.stringify(summary)){
 const core=new SqliteD1();t.after(()=>core.close());
 core.db.exec(readFileSync(new URL("../d1/worldcons_core/0028_published_embedding_repair.sql",import.meta.url),"utf8"));
 core.db.prepare("UPDATE articles SET summary_json=?,content_hash=?,original_published_at=?,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,embedding_input_hash=NULL,embedding_generated_at=NULL WHERE id=?").run(JSON.stringify(summary),currentHash,stamp,articleId);
 const addVersion=(id:string,rev:string,hash:string)=>{
  core.db.prepare(`INSERT INTO article_content_versions_p3(id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_published_at,summary_json,created_at)
  SELECT ?,id,?,?,'import',slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_published_at,?,? FROM articles WHERE id=?`).run(id,rev,hash,publishedSummary,stamp,articleId);
  core.db.prepare("INSERT INTO legacy_version_freshness_classifications_v4(version_id,article_id,freshness,freshness_basis,classified_at,classified_by) VALUES(?,?,'current','legacy_same_version',?,'fixture')").run(id,articleId,stamp);
 };
 addVersion(version,"2",currentHash);addVersion(oldVersion,"1",oldHash);
 core.db.prepare("INSERT INTO article_publications_p3(id,article_id,state,version_id,revision,decided_by_type,reason,published_at,created_at,updated_at) VALUES(?,?,'published',?,'2','human','fixture',?,?,?)").run(publication,articleId,version,stamp,stamp,stamp);
 let now=Date.parse(stamp),calls=0,writes=0,reads=0,visible=true,stored:{id:string;values:number[];metadata:Record<string,unknown>}|null=null;
 const objects=new Map<string,Uint8Array>();
 const o:PublishedEmbeddingOptions={core,articleIds:[articleId],limit:1,maxNew:1,clock:()=>now,
  vector:{async query(){return {matches:[]};},async getByIds(){reads++;return stored&&visible?[structuredClone(stored)]:[];},
   async upsert(v){writes++;stored={...v[0],metadata:v[0].metadata!};}},
  bucket:{async get(k){const v=objects.get(k);return v?{size:v.length,arrayBuffer:async()=>new Uint8Array(v).buffer}:null;},async put(k,v){if(!objects.has(k))objects.set(k,v.slice());}},
  generate:async()=>{calls++;return structuredClone(artifact);}
 };
 return {core,o,objects,put:(vid=version,h=currentHash)=>{stored={id:articleId,values:artifact.vector,metadata:{...metadata(vid,h)}};},
  advance:(ms:number)=>{now+=ms;},setVisible:(v:boolean)=>{visible=v;},calls:()=>calls,writes:()=>writes,reads:()=>reads,
  run:()=>repairPublishedEmbeddings(o),versions:()=>core.rows("article_content_versions_p3"),artifacts:()=>core.rows("article_embedding_artifacts")};
}
test("verified actual current vector repairs missing D1 evidence without model call or vector upsert",async t=>{
 const f=fixture(t);f.put();f.o.maxNew=0;const before=f.versions();
 const r=await f.run();assert.equal(r.verified,1,JSON.stringify(r));assert.equal(r.reused,1);assert.equal(f.calls(),0);assert.equal(f.writes(),0);
 assert.equal(f.artifacts()[0]?.article_version_id,version);assert.equal(f.artifacts()[0]?.input_hash,inputHash);
 assert.deepEqual(f.versions(),before);
 assert.equal((await f.run()).verified,1);assert.equal(f.writes(),0);
});
test("prior immutable version vector reused only for exact input hash and rebound to current version",async t=>{
 const f=fixture(t);f.put(oldVersion,oldHash);f.o.maxNew=0;
 const r=await f.run();assert.equal(r.verified,1,JSON.stringify(r));assert.equal(r.reused,1);assert.equal(f.calls(),0);assert.equal(f.writes(),1);
 assert.equal(f.artifacts()[0]?.article_version_id,version);assert.equal(f.artifacts()[0]?.generated_at,stamp);
});
test("rebound old vector is archived before mutation and can be retried without the old record",async t=>{
 const f=fixture(t);f.put(oldVersion,oldHash);
 const upsert=f.o.vector.upsert!;
 f.o.vector.upsert=async v=>{await upsert(v);f.setVisible(false);};
 let r=await f.run();
 assert.equal(r.submitted,1);assert.equal(r.awaitingVisibility,1);assert.equal(f.objects.size,1);
 assert.equal(f.calls(),0);assert.equal(f.writes(),1);assert.equal(f.artifacts().length,0);
 f.advance(15*60_000+1);r=await f.run();
 assert.equal(r.cached,1);assert.equal(r.submitted,1);assert.equal(f.calls(),0);assert.equal(f.writes(),2);
 f.o.maxNew=0;f.setVisible(true);r=await f.run();
 assert.equal(r.verified,1);assert.equal(f.calls(),0);assert.equal(f.writes(),2);
});
test("new vector is archived before visibility; retry uses cached bytes, never repeats generation",async t=>{
 const f=fixture(t);f.setVisible(false);
 let r=await f.run();assert.equal(r.status,"deferred");assert.equal(r.items[0]?.action,"vector_pending",JSON.stringify(r));
 assert.equal(r.submitted,1);assert.equal(r.awaitingVisibility,1);assert.equal(f.reads(),2);
 assert.equal(f.calls(),1);assert.equal(f.objects.size,1);assert.equal(f.artifacts().length,0);
 const due=f.core.rows("published_embedding_repairs_v1")[0].next_attempt_at;
 f.advance(60001);r=await f.run();assert.equal(r.skipped,1);assert.equal(f.writes(),1);
 f.o.maxNew=0;r=await f.run();assert.equal(r.awaitingVisibility,1);assert.equal(r.verified,0);
 assert.equal(f.writes(),1);assert.equal(f.calls(),1);assert.equal(f.core.rows("published_embedding_repairs_v1")[0].next_attempt_at,due);
 f.setVisible(true);r=await f.run();assert.equal(r.verified,1);assert.equal(f.calls(),1);assert.equal(f.writes(),1);
});
test("after the resubmission deadline retry uses archived bytes and fences another submission",async t=>{
 const f=fixture(t);f.setVisible(false);
 assert.equal((await f.run()).submitted,1);
 f.advance(15*60_000+1);const r=await f.run();
 assert.equal(r.cached,1);assert.equal(r.submitted,1);assert.equal(r.awaitingVisibility,1);
 assert.equal(f.calls(),1);assert.equal(f.writes(),2);
 assert.equal(f.core.rows("published_embedding_repairs_v1")[0].attempt_count,1);
 assert.equal((await f.run()).skipped,1);assert.equal(f.writes(),2);
});
test("bulk missing-only selection cannot pick a pending mutation even when due",async t=>{
 const f=fixture(t);f.setVisible(false);await f.run();
 f.advance(15*60_000+1);delete f.o.articleIds;f.o.selection="missing";
 assert.equal((await f.run()).scanned,0);assert.equal(f.calls(),1);assert.equal(f.writes(),1);
});
test("bulk pending-only confirmation ignores resubmission deadline and never submits",async t=>{
 const f=fixture(t);f.setVisible(false);await f.run();
 delete f.o.articleIds;f.o.selection="pending";f.o.maxNew=0;
 const due=f.core.rows("published_embedding_repairs_v1")[0].next_attempt_at;
 let r=await f.run();assert.equal(r.awaitingVisibility,1);assert.equal(r.submitted,0);
 assert.equal(f.core.rows("published_embedding_repairs_v1")[0].next_attempt_at,due);
 f.o.afterArticleId=articleId;assert.equal((await f.run()).scanned,0);delete f.o.afterArticleId;
 f.setVisible(true);r=await f.run();assert.equal(r.verified,1);assert.equal(r.submitted,0);
 assert.equal(f.calls(),1);assert.equal(f.writes(),1);assert.equal((await f.run()).scanned,0);
});
test("pending-only selection lost to concurrent completion cannot claim a fresh mutation",async t=>{
 const f=fixture(t);f.setVisible(false);await f.run();
 delete f.o.articleIds;f.o.selection="pending";f.o.maxNew=0;
 f.core.beforeStatement=(sql)=>{
  if(sql.startsWith("UPDATE published_embedding_repairs_v1 SET lease_token=?,lease_until=?,updated_at=?")){
   f.core.db.prepare("UPDATE published_embedding_repairs_v1 SET last_error=NULL,verified_at=? WHERE article_id=?").run(stamp,articleId);
  }
 };
 const r=await f.run();assert.equal(r.scanned,1);assert.equal(r.skipped,1);
 assert.equal(r.submitted,0);assert.equal(f.writes(),1);assert.equal(f.calls(),1);
});
test("missing-only selection does not rotate through valid existing published artifacts",async t=>{
 const f=fixture(t);await f.run();
 f.core.db.exec("DELETE FROM published_embedding_repairs_v1");
 delete f.o.articleIds;f.o.selection="missing";
 const r=await f.run();assert.equal(r.scanned,0);assert.equal(f.calls(),1);assert.equal(f.writes(),1);
});
test("bulk readiness distinguishes pending submission from actual current-version proof",async t=>{
 const f=fixture(t);
 assert.deepEqual(await readPublishedEmbeddingBulkState(f.core),{published:1,missing:1,pending:0,errors:0});
 f.setVisible(false);await f.run();
 assert.deepEqual(await readPublishedEmbeddingBulkState(f.core),{published:1,missing:1,pending:1,errors:0});
 f.setVisible(true);f.o.maxNew=0;await f.run();
 assert.deepEqual(await readPublishedEmbeddingBulkState(f.core),{published:1,missing:0,pending:0,errors:0});
});
test("an ambiguous submission response preserves the durable no-repeat fence",async t=>{
 const f=fixture(t);const upsert=f.o.vector.upsert!;
 f.o.vector.upsert=async v=>{await upsert(v);throw Error("connection lost after acceptance");};
 let r=await f.run();assert.equal(r.failed,1);assert.equal(r.awaitingVisibility,1);
 assert.equal(f.artifacts().length,0);assert.equal(f.calls(),1);assert.equal(f.writes(),1);
 assert.equal(f.core.rows("published_embedding_repairs_v1")[0].last_error,"embedding.vector_pending");
 f.o.maxNew=0;r=await f.run();assert.equal(r.verified,1);assert.equal(f.calls(),1);assert.equal(f.writes(),1);
});
test("pending confirmation rejects a vector that differs from archived bytes",async t=>{
 const f=fixture(t);f.setVisible(false);await f.run();
 f.setVisible(true);const get=f.o.vector.getByIds!;
 f.o.vector.getByIds=async ids=>(await get(ids)).map(v=>({...v,values:Array.from({length:1536},(_,i)=>i===1?1:0)}));
 f.o.maxNew=0;const r=await f.run();
 assert.equal(r.verified,0);assert.equal(r.awaitingVisibility,1);assert.equal(f.artifacts().length,0);
 assert.equal(f.calls(),1);assert.equal(f.writes(),1);
});
test("retry exhaustion prevents duplicate submissions but permits later actual confirmation",async t=>{
 const f=fixture(t);f.setVisible(false);await f.run();
 f.core.db.prepare("UPDATE published_embedding_repairs_v1 SET attempt_count=5 WHERE article_id=?").run(articleId);
 f.advance(15*60_000+1);const r=await f.run();
 assert.equal(r.failed,1);assert.equal(r.items[0]?.action,"embedding.vector_retry_exhausted");
 assert.equal(f.writes(),1);assert.equal(f.calls(),1);
 f.setVisible(true);f.o.maxNew=0;assert.equal((await f.run()).verified,1);
});
test("generation-disabled repair never manufactures evidence when vector is absent",async t=>{
 const f=fixture(t);f.o.maxNew=0;
 const r=await f.run();assert.equal(r.verified,0);assert.equal(r.items[0]?.action,"new_embedding_budget");
 assert.equal(f.calls(),0);assert.equal(f.artifacts().length,0);
});
test("publication changes between vector upsert and D1 commit fail closed",async t=>{
 const f=fixture(t);const original=f.o.vector.upsert!;
 f.o.vector.upsert=async v=>{await original(v);f.core.db.prepare("UPDATE article_publications_p3 SET state='withdrawn' WHERE id=?").run(publication);};
 const r=await f.run();assert.equal(r.verified,0);assert.equal(r.failed,1);assert.equal(f.artifacts().length,0);
 assert.equal(f.core.rows("articles")[0].embedding_provider,null);
});
test("provider rejection creates durable cooldown and cannot be retried by another repair",async t=>{
 const f=fixture(t);let count=0;f.o.generate=async()=>{count++;throw new EmbeddingProviderFailure("private response must not be recorded",{kind:"provider_http",attemptedRoutes:2,httpStatuses:[503,429,429],localLimits:[]});};
 const r=await f.run();assert.equal(r.stoppedReason,"embedding.provider_deferred");assert.equal(count,1);assert.equal(f.artifacts().length,0);
 assert.deepEqual(r.providerDiagnostic,{kind:"provider_http",attemptedRoutes:2,httpStatuses:[429,503],localLimits:[]});
 assert.ok(!JSON.stringify(r).includes("private response"));
 assert.equal((await f.run()).skipped,1);assert.equal(count,1);
 assert.ok(f.core.rows("published_embedding_provider_state_v1")[0].next_attempt_at);
});
test("structured provider retry instruction extends both durable fences beyond the one-hour minimum",async t=>{
 const f=fixture(t);let count=0;
 f.o.generate=async()=>{count++;throw new EmbeddingProviderFailure("private",{kind:"provider_http",attemptedRoutes:1,httpStatuses:[429],localLimits:[],quotaWindows:["day"],retryAfterSeconds:7200});};
 const r=await f.run();
 assert.equal(r.stoppedReason,"embedding.provider_deferred");assert.equal(r.providerDiagnostic?.retryAfterSeconds,7200);
 const expected=new Date(Date.parse(stamp)+7200000).toISOString();
 assert.equal(f.core.rows("published_embedding_provider_state_v1")[0].next_attempt_at,expected);
 assert.equal(f.core.rows("published_embedding_repairs_v1")[0].next_attempt_at,expected);
 f.advance(3600001);assert.equal((await f.run()).skipped,1);assert.equal(count,1);
 f.advance(3600000);assert.equal((await f.run()).failed,1);assert.equal(count,2);
});
test("malformed current artifact is counted and selected by the same strict proof predicate",async t=>{
 const f=fixture(t);await f.run();
 f.core.db.prepare("UPDATE article_embedding_artifacts SET input_hash=?,generated_at=? WHERE article_version_id=?").run("z".repeat(64),"bad-timestamp",version);
 assert.equal((await readPublishedEmbeddingBulkState(f.core)).missing,1);
 delete f.o.articleIds;f.o.selection="missing";
 const r=await f.run();
 assert.equal(r.verified,1);assert.equal(r.newCalls,0);assert.equal(f.calls(),1);
 assert.equal((await readPublishedEmbeddingBulkState(f.core)).missing,0);
});
test("automatic selection detects missing artifact even when article provenance is present",async t=>{
 const f=fixture(t);f.put();
 f.core.db.prepare("UPDATE articles SET embedding_provider='gemini',embedding_model='gemini-embedding-001',embedding_dimensions=1536,embedding_input_hash=?,embedding_generated_at=? WHERE id=?").run(inputHash,stamp,articleId);
 delete f.o.articleIds;f.o.maxNew=0;
 const r=await f.run();assert.equal(r.verified,1,JSON.stringify(r));assert.equal(f.calls(),0);assert.equal((await f.run()).scanned,0);
});
test("missing mutable summary permits public-only proof and does not starve automatic recovery",async t=>{
 const f=fixture(t);f.put();f.o.maxNew=0;
 f.core.db.prepare("UPDATE articles SET summary_json=NULL WHERE id=?").run(articleId);
 const before=f.core.rows("articles"),versions=f.versions(),pub=f.core.rows("article_publications_p3");
 const r=await f.run();assert.equal(r.verified,1,JSON.stringify(r));assert.equal(r.publicOnly,1);
 assert.equal(r.coreMatched,0);assert.equal(r.items[0]?.coreProvenance,"missing_summary");
 assert.equal(f.artifacts()[0]?.input_hash,inputHash);assert.equal(f.calls(),0);assert.equal(f.writes(),0);
 assert.deepEqual(f.core.rows("articles"),before);assert.deepEqual(f.versions(),versions);
 assert.deepEqual(f.core.rows("article_publications_p3"),pub);
 delete f.o.articleIds;assert.equal((await f.run()).scanned,0);
});
test("legacy Core summary missing entities never receives invented Core provenance",async t=>{
 const f=fixture(t);const legacy={...summary,entities:undefined};
 f.core.db.prepare("UPDATE articles SET summary_json=? WHERE id=?").run(JSON.stringify(legacy),articleId);
 const before=f.core.rows("articles");
 const r=await f.run();assert.equal(r.verified,1,JSON.stringify(r));assert.equal(r.publicOnly,1);
 assert.equal(r.items[0]?.coreProvenance,"invalid_summary");assert.equal(f.calls(),1);
 assert.deepEqual(f.core.rows("articles"),before);assert.equal(f.artifacts()[0]?.input_hash,inputHash);
 delete f.o.articleIds;assert.equal((await f.run()).scanned,0);
});
test("different valid mutable input keeps its own existing provenance",async t=>{
 const f=fixture(t);f.put();f.o.maxNew=0;
 const mutable={...summary,koreanTitle:"다른 미공개 요약"};
 const mutableHash=createHash("sha256").update(embeddingText(mutable)).digest("hex");
 f.core.db.prepare("UPDATE articles SET summary_json=?,embedding_provider='gemini',embedding_model='gemini-embedding-001',embedding_dimensions=1536,embedding_input_hash=?,embedding_generated_at=? WHERE id=?").run(JSON.stringify(mutable),mutableHash,stamp,articleId);
 const before=f.core.rows("articles");
 const r=await f.run();assert.equal(r.verified,1,JSON.stringify(r));assert.equal(r.items[0]?.coreProvenance,"different_input");
 assert.deepEqual(f.core.rows("articles"),before);assert.equal(f.artifacts()[0]?.input_hash,inputHash);
 delete f.o.articleIds;assert.equal((await f.run()).scanned,0);
});
test("equivalent differently serialized mutable input can receive matching proof",async t=>{
 const f=fixture(t);f.put();f.o.maxNew=0;
 f.core.db.prepare("UPDATE articles SET summary_json=? WHERE id=?").run(JSON.stringify(summary,null,2),articleId);
 const r=await f.run();assert.equal(r.verified,1,JSON.stringify(r));assert.equal(r.coreMatched,1);
 assert.equal(r.publicOnly,0);assert.equal(f.core.rows("articles")[0].embedding_input_hash,inputHash);
});
test("invalid immutable published summary fails closed even when mutable summary is valid",async t=>{
 const f=fixture(t,JSON.stringify({...summary,entities:undefined}));f.put();
 const before=f.core.rows("articles");
 const r=await f.run();assert.equal(r.verified,0);assert.equal(r.failed,1);
 assert.equal(r.items[0]?.action,"embedding.invalid_summary");assert.equal(f.calls(),0);
 assert.equal(f.writes(),0);assert.equal(f.artifacts().length,0);assert.deepEqual(f.core.rows("articles"),before);
});
test("public-only proof also fails closed when mutable snapshot changes during repair",async t=>{
 const f=fixture(t);
 f.core.db.prepare("UPDATE articles SET summary_json=NULL WHERE id=?").run(articleId);
 const upsert=f.o.vector.upsert!;
 f.o.vector.upsert=async v=>{await upsert(v);f.core.db.prepare("UPDATE articles SET summary_json=? WHERE id=?").run(JSON.stringify(summary),articleId);};
 const r=await f.run();assert.equal(r.verified,0);assert.equal(r.failed,1);assert.equal(f.artifacts().length,0);
 assert.equal(f.core.rows("articles")[0].embedding_input_hash,null);
});
