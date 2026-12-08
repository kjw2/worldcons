import type {D1RuntimeDatabase} from "@/lib/cloudflare/d1/runtime-binding";
import {e2eRows} from "../e2e/generation-state";
import {ELIGIBLE_PUBLISHED_PREDICATE} from "../search-projection/d1-sync";
import {isLowercaseHex64,isIsoTimestamp} from "./embedding";
import {vectorError} from "./errors";
import {buildVectorRecordMetadata} from "./metadata";
import {SEARCH_VECTOR_DIMENSIONS,SEARCH_VECTOR_MODEL,SEARCH_VECTOR_PROVIDER,VECTOR_METADATA_INDEX_FIELDS,VECTORIZE_QUERY_MAX_TOPK,type VectorizeIndexBinding,type VectorizeMatch,type VectorizeRecordMetadata,type VectorizeMetadataFilter} from "./types";

// Keep the authored 100-candidate indexed-metadata ranking window and read back
// the actual candidate records in bounded chunks. Never use a D1 artifact
// alone as proof that Vectorize is serving the current version.
const READBACK_BATCH=20, SCORE_TOLERANCE=0.002;
const optionalKeys=VECTOR_METADATA_INDEX_FIELDS;
type Stored=Awaited<ReturnType<NonNullable<VectorizeIndexBinding["getByIds"]>>>[number];
function matchesMetadata(actual:Record<string,unknown>|null|undefined,expected:VectorizeRecordMetadata,keys:readonly string[]){
 if(!actual||typeof actual!=="object"||Array.isArray(actual))return false;
 const want=expected as unknown as Record<string,unknown>;
 return keys.every(key=>actual[key]===want[key]);
}
function matchesFilter(expected:VectorizeRecordMetadata,filter:VectorizeMetadataFilter|null){
 const row=expected as unknown as Record<string,unknown>;
 for(const [key,condition] of Object.entries(filter??{})){
  if(typeof condition==="object"){
   // buildVectorMetadataFilter only authors the publishedEpoch $gte condition.
   if(Object.keys(condition).length!==1||typeof condition.$gte!=="number"||typeof row[key]!=="number"||(row[key] as number)<condition.$gte)return false;
  }else if(row[key]!==condition)return false;
 }
 return true;
}
function scoreMatches(record:Stored,query:readonly number[],score:number){
 const values=record.values;
 if(!values||values.length!==SEARCH_VECTOR_DIMENSIONS||query.length!==SEARCH_VECTOR_DIMENSIONS)return false;
 let dot=0,vn=0,qn=0;
 for(let i=0;i<values.length;i++){
  const v=values[i],q=query[i];
  if(typeof v!=="number"||!Number.isFinite(v)||!Number.isFinite(q))return false;
  dot+=v*q;vn+=v*v;qn+=q*q;
 }
 // Reject invalid stored values and a score inconsistent with the retrieved
 // vector (including a mutation racing the nearest-neighbor query).
 return Math.abs(Math.sqrt(vn)-1)<=0.001&&qn>0&&Math.abs(score-dot/Math.sqrt(vn*qn))<=SCORE_TOLERANCE;
}
export async function filterCurrentPublishedVectorMatches(input:{
 core:D1RuntimeDatabase;vector:VectorizeIndexBinding;matches:readonly VectorizeMatch[];
 embedding:readonly number[];filter:VectorizeMetadataFilter|null;
}):Promise<VectorizeMatch[]>{
 const {core,vector,matches,embedding,filter}=input;
 if(!matches.length)return [];
 if(matches.length>VECTORIZE_QUERY_MAX_TOPK||new Set(matches.map(m=>m.id)).size!==matches.length)throw vectorError("invalid_response","Invalid vector provenance window");
 if(!vector.getByIds)throw vectorError("vectorize_unavailable","Vectorize provenance readback is unavailable");
 const actual=new Map<string,Stored>();
 const ids=matches.map(m=>m.id);
 for(let start=0;start<ids.length;start+=READBACK_BATCH){
  const part=ids.slice(start,start+READBACK_BATCH),requested=new Set(part);
  const found=await vector.getByIds(part);
  if(!Array.isArray(found)||found.length>part.length)throw vectorError("invalid_response","Malformed vector provenance readback");
  for(const v of found){
   if(!v||!requested.has(v.id)||actual.has(v.id)||v.namespace)throw vectorError("invalid_response","Unexpected vector identity in provenance readback");
   actual.set(v.id,v);
  }
 }
 // Read authoritative publication and artifact evidence AFTER vector readback.
 // Use a parameterized, bounded indexed lookup; never scan the corpus or
 // load immutable text/summary JSON on the request path.
 const rows=await e2eRows(core,`SELECT p.article_id,v.id AS version_id,v.content_hash,v.source_key,v.jurisdiction,v.content_type,
   v.original_language,v.original_published_at,e.provider,e.model,e.dimensions,e.input_hash,e.generated_at
   FROM article_publications_p3 p
   JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
   JOIN articles a ON a.id=p.article_id
   JOIN article_embedding_artifacts e ON e.article_version_id=v.id AND e.article_id=p.article_id AND e.content_hash=v.content_hash
   WHERE p.article_id IN (SELECT value FROM json_each(?)) AND ${ELIGIBLE_PUBLISHED_PREDICATE} AND a.status='summarized'
   AND (a.review_state IS NULL OR a.review_state NOT IN ('needs_review','needs_triage','closed_private','rejected','blocked'))
   AND (a.lifecycle_review_state IS NULL OR a.lifecycle_review_state NOT IN ('needs_review','closed_private'))
   AND (a.lifecycle_attention_state IS NULL OR a.lifecycle_attention_state='clear')
   AND e.provider=? AND e.model=? AND e.dimensions=?`,JSON.stringify(ids),SEARCH_VECTOR_PROVIDER,SEARCH_VECTOR_MODEL,SEARCH_VECTOR_DIMENSIONS);
 const byId=new Map<string,VectorizeRecordMetadata>(),requested=new Set(ids);
 for(const r of rows){
  if(typeof r.article_id!=="string"||!requested.has(r.article_id)||byId.has(r.article_id))throw vectorError("invalid_response","Unexpected published vector authority identity");
  if(typeof r.version_id!=="string"||!isLowercaseHex64(r.content_hash)||!isLowercaseHex64(r.input_hash)||!isIsoTimestamp(r.generated_at))continue;
  byId.set(r.article_id,buildVectorRecordMetadata({articleVersionId:r.version_id,contentHash:r.content_hash,
   provider:SEARCH_VECTOR_PROVIDER,model:SEARCH_VECTOR_MODEL,dimensions:SEARCH_VECTOR_DIMENSIONS,inputHash:r.input_hash,generatedAt:r.generated_at,
   sourceKey:r.source_key,jurisdiction:r.jurisdiction,contentType:r.content_type,language:r.original_language,originalPublishedAt:r.original_published_at}));
 }
 const keys=["articleVersionId","contentHash","provider","model","dimensions","inputHash","generatedAt","projectionVersion",...optionalKeys];
 return matches.filter(match=>{
  const want=byId.get(match.id),record=actual.get(match.id);
  return !!want&&!!record&&matchesMetadata(record.metadata,want,keys)&&matchesMetadata(match.metadata,want,optionalKeys)&&matchesFilter(want,filter)&&scoreMatches(record,embedding,match.score);
 });
}
