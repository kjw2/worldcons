import assert from "node:assert/strict";
import test from "node:test";
import {parsePublishedEmbeddingBulkCommand,runPublishedEmbeddingBulk,type PublishedEmbeddingBulkDependencies,type PublishedEmbeddingBulkRequest,type PublishedEmbeddingBulkState} from "../lib/cloudflare/async-pipeline/published-embedding-coordinator";
import type {PublishedEmbeddingResult} from "../lib/ingest/published-embedding-repair";
const command=(maxNew:number,maxPasses=8)=>({mode:"repair-published-embeddings-bulk" as const,maxNew,maxPasses});
const id=(i:number)=>i.toString(16).padStart(8,"0")+"-1111-4111-a111-111111111111";
function receipt(ids:string[],patch:Partial<PublishedEmbeddingResult>={}):PublishedEmbeddingResult{
 return {status:"completed",scanned:ids.length,embedded:0,reused:0,cached:0,verified:0,coreMatched:0,publicOnly:0,skipped:0,failed:0,newCalls:0,submitted:0,awaitingVisibility:0,
  items:ids.map(articleId=>({articleId,versionId:id(9999),state:"deferred",action:"vector_pending"})),...patch};
}
function harness(missing:number,pendingCount=0,visible=false){
 let next=1,remaining=missing;
 const pending=new Set<string>(),calls:PublishedEmbeddingBulkRequest[]=[],pauses=new Set<string>(),checkpoints=new Map<string,unknown>();
 for(let i=0;i<pendingCount;i++)pending.add(id(next++));
 let unsubmitted=missing-pendingCount;
 const checkpoint=async<T>(name:string,run:()=>Promise<T>):Promise<T>=>{
  if(checkpoints.has(name))return structuredClone(checkpoints.get(name)) as T;
  const result=await run();checkpoints.set(name,structuredClone(result));return result;
 };
 const deps:PublishedEmbeddingBulkDependencies={
  stateCheckpoint:checkpoint,repairCheckpoint:checkpoint,
  readState:async()=>({published:5000,missing:remaining,pending:pending.size,errors:0}),
  pause:async name=>{pauses.add(name);visible=true;},
  repair:async input=>{
   calls.push(input);
   if(input.selection==="missing"){
    const n=Math.min(input.limit,input.maxNew,unsubmitted),ids=Array.from({length:n},()=>id(next++));
    unsubmitted-=n;ids.forEach(x=>pending.add(x));
    return receipt(ids,{status:n?"deferred":"completed",embedded:n,newCalls:n,submitted:n,awaitingVisibility:n});
   }
   const ids=[...pending].sort().filter(x=>!input.afterArticleId||x>input.afterArticleId).slice(0,input.limit);
   if(!visible)return receipt(ids,{status:ids.length?"deferred":"completed",awaitingVisibility:ids.length});
   for(const x of ids){pending.delete(x);remaining--;}
   return receipt(ids,{verified:ids.length,coreMatched:ids.length,reused:ids.length});
  }
 };
 return {deps,calls,pauses,checkpoints,pending};
}
test("bulk command is strict and rejects excess budget or invented scope",()=>{
 assert.deepEqual(parsePublishedEmbeddingBulkCommand(command(320)),command(320));
 for(const value of [null,{},command(321),command(-1),command(1.5),command(1,0),command(1,9),{...command(1),sourceKey:"all"}])
  assert.throws(()=>parsePublishedEmbeddingBulkCommand(value),/invalid_bulk_contract/);
});
test("sequential passes respect global budget, sweep all pending pages, and replay durable checkpoints",async()=>{
 const h=harness(180),c=command(160,2);
 const r=await runPublishedEmbeddingBulk(c,h.deps);
 assert.equal(r.generation.newCalls,160);assert.equal(r.generation.submitted,160);assert.equal(r.generationReceipts.length,2);
 assert.equal(r.confirmation.verified,160);assert.equal(r.confirmation.newCalls,0);assert.equal(r.confirmation.submitted,0);
 assert.equal(r.after.missing,20);assert.equal(r.after.pending,0);assert.equal(r.status,"deferred");
 assert.deepEqual(h.calls.filter(x=>x.selection==="missing").map(x=>x.maxNew),[80,80]);
 assert.equal(h.pauses.size,1);
 assert.deepEqual(r.confirmationReceipts.map(x=>x.pages),[4,4]);
 const callCount=h.calls.length,checkpointCount=h.checkpoints.size;
 const replay=await runPublishedEmbeddingBulk(c,h.deps);
 assert.deepEqual(replay,r);assert.equal(h.calls.length,callCount);assert.equal(h.checkpoints.size,checkpointCount);
});
test("zero-new budget only confirms prior pending and can complete",async()=>{
 const h=harness(3,3,true);
 const r=await runPublishedEmbeddingBulk(command(0,1),h.deps);
 assert.equal(r.status,"completed");assert.equal(r.confirmation.verified,3);
 assert.equal(r.generation.newCalls,0);assert.ok(h.calls.every(x=>x.selection==="pending"&&x.maxNew===0));
 assert.equal(h.pauses.size,0);
});
test("provider failure stops subsequent generation but retains confirmation",async()=>{
 const h=harness(4,1,false),original=h.deps.repair;
 h.deps.repair=async input=>input.selection==="missing"
  ?receipt([id(100)],{status:"deferred",newCalls:1,failed:1,stoppedReason:"embedding.provider_deferred",providerDiagnostic:{kind:"provider_http",attemptedRoutes:1,httpStatuses:[429],localLimits:[]}})
  :original(input);
 const r=await runPublishedEmbeddingBulk(command(160),h.deps);
 assert.equal(r.generationReceipts.length,1);assert.equal(r.generation.newCalls,1);
 assert.equal(r.generationStop,"embedding.provider_deferred");assert.equal(r.confirmation.verified,1);
 assert.deepEqual(r.generationReceipts[0].providerDiagnostic,{kind:"provider_http",attemptedRoutes:1,httpStatuses:[429],localLimits:[]});
 assert.equal(r.after.pending,0);assert.equal(r.status,"deferred");
});
test("confirmation does not exceed the pending page budget or start generation over backlog headroom",async()=>{
 const h=harness(450,400,false);
 const r=await runPublishedEmbeddingBulk(command(80,2),h.deps);
 assert.equal(r.generationStop,"embedding.pending_page_budget");
 assert.equal(r.generation.newCalls,0);assert.ok(h.calls.every(x=>x.selection==="pending"));
 assert.equal(r.confirmation.verified,400);assert.equal(r.after.missing,50);assert.equal(r.after.pending,0);
});
test("invalid receipts cannot widen the global generation budget or write in confirmation mode",async()=>{
 const h=harness(1);h.deps.repair=async()=>receipt([id(1)],{newCalls:2});
 await assert.rejects(runPublishedEmbeddingBulk(command(1,1),h.deps),/invalid_bulk_receipt/);
 const v=harness(1,1,true);v.deps.repair=async()=>receipt([id(1)],{submitted:1});
 await assert.rejects(runPublishedEmbeddingBulk(command(0,1),v.deps),/invalid_bulk_receipt/);
});
test("ambiguous generation RPC is not retried or followed by another generation step",async()=>{
 const h=harness(100);let attempts=0;
 h.deps.repair=async()=>{attempts++;throw Error("transport lost");};
 await assert.rejects(runPublishedEmbeddingBulk(command(160,2),h.deps),/transport lost/);
 assert.equal(attempts,1);
});
