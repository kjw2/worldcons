import type {D1RuntimeDatabase} from "@/lib/cloudflare/d1/runtime-binding";
import {e2eRows} from "@/lib/cloudflare/e2e/generation-state";
import type {PublishedEmbeddingResult} from "@/lib/ingest/published-embedding-repair";
import type {EmbeddingProviderDiagnostic} from "@/lib/ai/embedding-provider-diagnostic";

const MAX_NEW=320,MAX_PASSES=8,BATCH=80,PAGE=50,MAX_PAGES=8,MAX_CONFIRM_ROUNDS=3;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
export interface PublishedEmbeddingBulkCommand{
 mode:"repair-published-embeddings-bulk";maxNew:number;maxPasses:number;
}
export function parsePublishedEmbeddingBulkCommand(value:unknown):PublishedEmbeddingBulkCommand{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("embedding.invalid_bulk_contract");
 const c=value as Record<string,unknown>;
 if(Object.keys(c).sort().join(",")!=="maxNew,maxPasses,mode"||c.mode!=="repair-published-embeddings-bulk"||
   typeof c.maxNew!=="number"||!Number.isSafeInteger(c.maxNew)||c.maxNew<0||c.maxNew>MAX_NEW||
   typeof c.maxPasses!=="number"||!Number.isSafeInteger(c.maxPasses)||c.maxPasses<1||c.maxPasses>MAX_PASSES)
  throw Error("embedding.invalid_bulk_contract");
 return {mode:c.mode,maxNew:c.maxNew,maxPasses:c.maxPasses};
}
export interface PublishedEmbeddingBulkState{published:number;missing:number;pending:number;errors:number}
export async function readPublishedEmbeddingBulkState(core:D1RuntimeDatabase):Promise<PublishedEmbeddingBulkState>{
 const [row]=await e2eRows(core,`SELECT
 (SELECT COUNT(*) FROM article_publications_p3 WHERE state='published') AS published,
 (SELECT COUNT(*) FROM article_publications_p3 p WHERE p.state='published' AND NOT EXISTS(
   SELECT 1 FROM article_content_versions_p3 v JOIN article_embedding_artifacts e ON e.article_version_id=v.id
   WHERE v.id=p.version_id AND v.article_id=p.article_id AND e.article_id=p.article_id AND e.content_hash=v.content_hash
   AND e.provider='gemini' AND e.model='gemini-embedding-001' AND e.dimensions=1536
   AND length(coalesce(e.input_hash,''))=64 AND e.input_hash NOT GLOB '*[^0-9a-f]*' AND julianday(e.generated_at) IS NOT NULL)) AS missing,
 (SELECT COUNT(*) FROM published_embedding_repairs_v1 WHERE last_error='embedding.vector_pending') AS pending,
 (SELECT COUNT(*) FROM published_embedding_repairs_v1 WHERE last_error IS NOT NULL AND last_error<>'embedding.vector_pending') AS errors`);
 const n=(key:string)=>{const value=row?.[key];if(typeof value!=="number"||!Number.isSafeInteger(value)||value<0)throw Error("embedding.invalid_bulk_state");return value;};
 return {published:n("published"),missing:n("missing"),pending:n("pending"),errors:n("errors")};
}
export interface PublishedEmbeddingBulkRequest{
 selection:"missing"|"pending";limit:number;maxNew:number;afterArticleId?:string;
}
export interface PublishedEmbeddingBulkDependencies{
 repair(input:PublishedEmbeddingBulkRequest):Promise<PublishedEmbeddingResult>;
 readState():Promise<PublishedEmbeddingBulkState>;
 stateCheckpoint(name:string,run:()=>Promise<PublishedEmbeddingBulkState>):Promise<PublishedEmbeddingBulkState>;
 repairCheckpoint(name:string,run:()=>Promise<PublishedEmbeddingResult>):Promise<PublishedEmbeddingResult>;
 pause(name:string):Promise<void>;
}
type Totals={scanned:number;verified:number;coreMatched:number;publicOnly:number;embedded:number;newCalls:number;submitted:number;failed:number;skipped:number};
const totals=():Totals=>({scanned:0,verified:0,coreMatched:0,publicOnly:0,embedded:0,newCalls:0,submitted:0,failed:0,skipped:0});
function add(t:Totals,r:PublishedEmbeddingResult){for(const k of Object.keys(t) as Array<keyof Totals>)t[k]+=r[k];}
export function assertPublishedEmbeddingReceipt(r:PublishedEmbeddingResult,input:PublishedEmbeddingBulkRequest){
 const counts=[r.scanned,r.verified,r.coreMatched,r.publicOnly,r.embedded,r.newCalls,r.submitted,r.failed,r.skipped,r.awaitingVisibility];
 if(!counts.every(n=>Number.isSafeInteger(n)&&n>=0)||r.scanned>input.limit||r.newCalls>input.maxNew||
    r.verified>r.scanned||r.coreMatched+r.publicOnly!==r.verified||r.submitted>r.scanned||
    !Array.isArray(r.items)||r.items.length!==r.scanned||
    (input.selection==="pending"&&(r.newCalls!==0||r.submitted!==0||r.embedded!==0)))
  throw Error("embedding.invalid_bulk_receipt");
 if(input.selection==="pending"){
  let previous=input.afterArticleId??"";
  for(const item of r.items){
   if(!uuid.test(item.articleId)||item.articleId<=previous)throw Error("embedding.invalid_confirmation_cursor");
   previous=item.articleId;
  }
 }
}

/** Operator-only, finite sequential work. Workflow checkpoints are the durable
 * budget journal: never retry an ambiguous generation RPC, and never count
 * an accepted mutation as proof. Missing-only selection excludes pending
 * versions even after their retry deadline. Verification is readback-only. */
export async function runPublishedEmbeddingBulk(command:PublishedEmbeddingBulkCommand,d:PublishedEmbeddingBulkDependencies){
 const c=parsePublishedEmbeddingBulkCommand(command);
 const before=await d.stateCheckpoint("embedding-bulk-before",()=>d.readState());
 const generation=totals(),confirmation=totals();
 const generationReceipts:Array<{pass:number;scanned:number;newCalls:number;submitted:number;verified:number;failed:number;stoppedReason?:string;providerDiagnostic?:EmbeddingProviderDiagnostic}>=[];
 const confirmationReceipts:Array<{round:string;scanned:number;verified:number;awaitingVisibility:number;failed:number;pages:number;pageCap:boolean}>=[];
 let generationStop:string|undefined,confirmationStop:string|undefined;
 const call=async(name:string,input:PublishedEmbeddingBulkRequest)=>{
  const result=await d.repairCheckpoint(name,()=>d.repair(input));
  assertPublishedEmbeddingReceipt(result,input);return result;
 };
 const sweep=async(round:string)=>{
  let cursor:string|undefined,scanned=0,verified=0,awaiting=0,failed=0,pages=0,pageCap=false;
  for(let page=0;page<MAX_PAGES;page++){
   const input:PublishedEmbeddingBulkRequest={selection:"pending",limit:PAGE,maxNew:0,...(cursor?{afterArticleId:cursor}:{})};
   const r=await call("embedding-bulk-confirm-"+round+"-"+page,input);
   add(confirmation,r);pages++;scanned+=r.scanned;verified+=r.verified;awaiting+=r.awaitingVisibility;failed+=r.failed;
   if(r.status==="unavailable"||r.failed>0){confirmationStop=r.stoppedReason??"embedding.confirmation_failed";break;}
   if(r.scanned<PAGE&&r.stoppedReason!=="embedding.bounded_runtime")break;
   const last=r.items.at(-1)?.articleId;
   if(!last||!uuid.test(last)||(cursor&&last<=cursor))throw Error("embedding.invalid_confirmation_cursor");
   cursor=last;
   if(page===MAX_PAGES-1)pageCap=true;
  }
  confirmationReceipts.push({round,scanned,verified,awaitingVisibility:awaiting,failed,pages,pageCap});
  return {scanned,verified,awaiting,pageCap};
 };
 const initial=before.pending>0?await sweep("initial"):null;
 const pendingHeadroom=MAX_PAGES*PAGE-Math.max(0,before.pending-(initial?.verified??0));
 if(confirmationStop)generationStop=confirmationStop;
 if(!generationStop&&before.pending>MAX_PAGES*PAGE)generationStop="embedding.pending_page_budget";
 if(!generationStop&&before.missing>0){
  for(let pass=0;pass<c.maxPasses;pass++){
   const remaining=c.maxNew-generation.newCalls;
   if(remaining<=0){generationStop="embedding.global_new_budget";break;}
   const limit=Math.min(BATCH,remaining,pendingHeadroom-generation.submitted);
   if(limit<=0){generationStop="embedding.pending_page_budget";break;}
   const r=await call("embedding-bulk-generate-"+pass,{selection:"missing",limit,maxNew:limit});
   add(generation,r);
   generationReceipts.push({pass:pass+1,scanned:r.scanned,newCalls:r.newCalls,submitted:r.submitted,verified:r.verified,failed:r.failed,...(r.stoppedReason?{stoppedReason:r.stoppedReason}:{}),...(r.providerDiagnostic?{providerDiagnostic:r.providerDiagnostic}:{})});
   if(r.status==="unavailable"||r.failed>0||r.stoppedReason==="embedding.provider_wait"){
    generationStop=r.stoppedReason??"embedding.generation_failed";break;
   }
   if(generation.newCalls>=c.maxNew){generationStop="embedding.global_new_budget";break;}
   if(r.scanned===0||r.verified+r.submitted===0){generationStop="embedding.no_eligible_progress";break;}
   if(r.scanned<limit&&r.stoppedReason!=="embedding.bounded_runtime"){generationStop="embedding.eligible_batch_exhausted";break;}
   if(pass===c.maxPasses-1)generationStop="embedding.generation_pass_budget";
  }
 }
 if(!confirmationStop&&(before.pending>0||generation.submitted>0)){
  for(let round=0;round<MAX_CONFIRM_ROUNDS;round++){
   const r=await sweep(String(round));
   if(confirmationStop||(!r.awaiting&&!r.pageCap)||round===MAX_CONFIRM_ROUNDS-1)break;
   // Workflow sleep, not a Worker polling loop. No provider calls while waiting.
   await d.pause("embedding-bulk-visibility-wait-"+round);
  }
 }
 const after=await d.stateCheckpoint("embedding-bulk-after",()=>d.readState());
 return {status:after.missing===0&&after.pending===0&&after.errors===0&&!generation.failed&&!confirmation.failed&&!confirmationStop?"completed" as const:"deferred" as const,
  budget:{maxNew:c.maxNew,maxPasses:c.maxPasses},before,after,generation,confirmation,generationReceipts,confirmationReceipts,
  ...(generationStop?{generationStop}:{}),...(confirmationStop?{confirmationStop}:{})};
}
