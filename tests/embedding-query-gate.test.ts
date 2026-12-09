import assert from "node:assert/strict";
import test from "node:test";
import {DatabaseSync} from "node:sqlite";
import {readQueryEmbeddingGate,guardedQueryEmbedding} from "../lib/ai/embedding-query-gate";
import type {D1RuntimeDatabase,D1RuntimePreparedStatement} from "../lib/cloudflare/d1/runtime-binding";

const now=Date.parse("2026-12-09T06:00:00Z");
function fixture(t:test.TestContext){
  const db=new DatabaseSync(":memory:");t.after(()=>db.close());
  db.exec("CREATE TABLE published_embedding_provider_state_v1(provider_key TEXT PRIMARY KEY,next_attempt_at TEXT)");
  let reads=0;
  const core:D1RuntimeDatabase={prepare(sql){
    const stmt=db.prepare(sql);let args:unknown[]=[];
    const s:D1RuntimePreparedStatement={bind(...v){args=v;return s;},async all<T>(){reads++;return {success:true,results:stmt.all(...args as never[]) as T[]};}};
    return s;
  }};
  const set=(value:string|null)=>db.prepare("INSERT OR REPLACE INTO published_embedding_provider_state_v1 VALUES('gemini-embedding-001',?)").run(value);
  return {db,core,set,reads:()=>reads};
}
test("query gate observes current durable cooldown and exact boundary without a write",async t=>{
 const f=fixture(t);
 assert.equal(await readQueryEmbeddingGate(f.core,now),"ready");
 f.set("2026-12-09T06:00:00.001Z");assert.equal(await readQueryEmbeddingGate(f.core,now),"cooldown");
 assert.equal(await readQueryEmbeddingGate(f.core,now+1),"ready");
 f.set(null);assert.equal(await readQueryEmbeddingGate(f.core,now),"ready");
 f.set("invalid");assert.equal(await readQueryEmbeddingGate(f.core,now),"unavailable");
 f.db.exec("DROP TABLE published_embedding_provider_state_v1");assert.equal(await readQueryEmbeddingGate(f.core,now),"unavailable");
 assert.equal(await readQueryEmbeddingGate(null,now),"unavailable");
});
test("cooldown and unavailable state suppress generation, ready path tries only once",async t=>{
 const f=fixture(t);let calls=0;
 const generate=async()=>{calls++;return [1];};
 const input={core:f.core,requireGate:true,generate,now};
 f.set("2099-01-01T00:00:00Z");
 assert.deepEqual(await guardedQueryEmbedding(input),{embedding:null,reason:"embedding_cooldown"});assert.equal(calls,0);
 f.set("broken");assert.deepEqual(await guardedQueryEmbedding(input),{embedding:null,reason:"embedding_unavailable"});assert.equal(calls,0);
 f.set(null);assert.deepEqual(await guardedQueryEmbedding(input),{embedding:[1]});assert.equal(calls,1);
 assert.deepEqual(await guardedQueryEmbedding({...input,generate:async()=>{calls++;throw Error("upstream failed");}}),{embedding:null,reason:"embedding_unavailable"});
 assert.equal(calls,2);
 const reads=f.reads();assert.deepEqual(await guardedQueryEmbedding({...input,requireGate:false}),{embedding:[1]});
 assert.equal(f.reads(),reads);
});
