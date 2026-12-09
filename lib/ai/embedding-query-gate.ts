import type {D1RuntimeDatabase} from "@/lib/cloudflare/d1/runtime-binding";
import {SEARCH_VECTOR_MODEL} from "@/lib/cloudflare/search-vector/types";

export type QueryEmbeddingDegradationReason = "embedding_cooldown"|"embedding_unavailable";
export type QueryEmbeddingGate = "ready"|"cooldown"|"unavailable";

/** Query paths share the repair provider's persisted backoff. Read-only:
 * never clear its lease, extend its budget, or retry the upstream on behalf
 * of a request. Missing or malformed authority is not permission to call. */
export async function readQueryEmbeddingGate(core:D1RuntimeDatabase|null|undefined,now=Date.now()):Promise<QueryEmbeddingGate>{
  if(!core||!Number.isFinite(now))return "unavailable";
  try{
    const result=await core.prepare("SELECT next_attempt_at FROM published_embedding_provider_state_v1 WHERE provider_key=?")
      .bind(SEARCH_VECTOR_MODEL).all<{next_attempt_at:string|null}>();
    if(result.success===false||result.error||!Array.isArray(result.results)||result.results.length>1)return "unavailable";
    if(result.results.length===0)return "ready";
    const due=result.results[0].next_attempt_at;
    if(due===null)return "ready";
    if(typeof due!=="string"||!Number.isFinite(Date.parse(due)))return "unavailable";
    return Date.parse(due)>now?"cooldown":"ready";
  }catch{return "unavailable";}
}

export async function guardedQueryEmbedding(input:{
  core:D1RuntimeDatabase|null|undefined;requireGate:boolean;generate:()=>Promise<number[]|null>;now?:number;
}):Promise<{embedding:number[];reason?:never}|{embedding:null;reason:QueryEmbeddingDegradationReason}>{
  if(input.requireGate){
    const gate=await readQueryEmbeddingGate(input.core,input.now);
    if(gate!=="ready")return {embedding:null,reason:gate==="cooldown"?"embedding_cooldown":"embedding_unavailable"};
  }
  try{
    const embedding=await input.generate();
    if(embedding?.length)return {embedding};
  }catch{/* A failed generation must not trigger a second call via fallback. */}
  return {embedding:null,reason:"embedding_unavailable"};
}
