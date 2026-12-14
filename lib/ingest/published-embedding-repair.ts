import {createHash} from "node:crypto";
import type {SummaryJson} from "@/lib/db/types";
import {embeddingText,type EmbeddingArtifact} from "@/lib/ai/embeddings";
import {safeEmbeddingProviderDiagnostic,type EmbeddingProviderDiagnostic,embeddingProviderRetryDelayMs} from "@/lib/ai/embedding-provider-diagnostic";
import {approvalIdentity,sha256Canonical} from "@/lib/cloudflare/e2e/contracts";
import {e2eRows,type GenerationRow} from "@/lib/cloudflare/e2e/generation-state";
import type {D1RuntimeDatabase} from "@/lib/cloudflare/d1/runtime-binding";
import {authorizedPublication,eligiblePublishedEmbedding as eligible,incrementalLimits,missingPublishedEmbedding as publicMissing,
 ownerJoins,ownerSnapshot,type EmbeddingTarget,type IncrementalEmbeddingRequest} from "./published-embedding-incremental";
import {buildVectorRecordMetadata} from "@/lib/cloudflare/search-vector/metadata";
import type {VectorizeIndexBinding,VectorizeRecordMetadata} from "@/lib/cloudflare/search-vector/types";

const MODEL="gemini-embedding-001",DIMS=1536,PROVIDER="gemini";
const VECTOR_PENDING="embedding.vector_pending",VECTOR_RETRY_MS=15*60_000,VECTOR_RETRY_CAP=5;
const hex=/^[a-f0-9]{64}$/u,uuid=/^[a-f0-9-]{36}$/u;
const iso=(ms:number)=>new Date(ms).toISOString(),hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const same=async(a:unknown,b:unknown)=>await sha256Canonical(a)===await sha256Canonical(b);
const obj=(x:unknown)=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
const validTime=(x:unknown)=>typeof x==="string"&&Number.isFinite(Date.parse(x));
type Vector=Awaited<ReturnType<NonNullable<VectorizeIndexBinding["getByIds"]>>>[number];
export interface PublishedEmbeddingBucket{
 get(key:string):Promise<{size:number;arrayBuffer():Promise<ArrayBuffer>}|null>;
 put(key:string,bytes:Uint8Array,options?:{httpMetadata?:{contentType:string};onlyIf?:{etagDoesNotMatch:string}}):Promise<unknown>;
}
export interface PublishedEmbeddingOptions{
 core:D1RuntimeDatabase;vector:VectorizeIndexBinding;bucket:PublishedEmbeddingBucket;
 articleIds?:readonly string[];limit:number;maxNew:number;generate:(s:SummaryJson)=>Promise<EmbeddingArtifact|null>;
 selection?:"missing"|"pending";afterArticleId?:string;
 targets?:readonly EmbeddingTarget[];
 clock?:()=>number;maxWallMs?:number;
}
type CoreProvenance="matched"|"missing_summary"|"invalid_summary"|"different_input";
export interface PublishedEmbeddingResult{
 status:"completed"|"deferred"|"unavailable";scanned:number;embedded:number;reused:number;cached:number;verified:number;coreMatched:number;publicOnly:number;skipped:number;failed:number;newCalls:number;submitted:number;awaitingVisibility:number;
 items:Array<{articleId:string;versionId:string;state:string;action:string;inputHash?:string;coreProvenance?:CoreProvenance}>;stoppedReason?:string;
 providerDiagnostic?:EmbeddingProviderDiagnostic;
}
function summary(raw:unknown){
 let parsed:unknown;
 try{parsed=typeof raw==="string"?JSON.parse(raw):raw;}catch{throw Error("embedding.invalid_summary");}
 const s=obj(parsed),p=obj(s.summary);
 if(typeof s.koreanTitle!=="string"||!Array.isArray(p.coreSummary)||!p.coreSummary.every(v=>typeof v==="string")||
   typeof p.background!=="string"||typeof p.implications!=="string"||!Array.isArray(s.tags)||!s.tags.every(v=>typeof v==="string")||
   !Array.isArray(s.entities)||!s.entities.every(e=>typeof obj(e).type==="string"&&typeof obj(e).normalizedName==="string"))
   throw Error("embedding.invalid_summary");
 return s as unknown as SummaryJson;
}
// Public content comes from the selected immutable version. A mutable draft can
// be absent, malformed or different without authorizing a Core embedding write.
function coreProvenance(raw:unknown,inputHash:string):CoreProvenance{
 if(raw==null)return "missing_summary";
 try{return hash(embeddingText(summary(raw)))===inputHash?"matched":"different_input";}
 catch{return "invalid_summary";}
}
function values(raw:unknown):number[]{
 const x=Array.isArray(raw)||raw instanceof Float32Array||raw instanceof Float64Array?Array.from(raw as number[]):[];
 if(x.length!==DIMS||x.some(v=>typeof v!=="number"||!Number.isFinite(v))||Math.abs(Math.sqrt(x.reduce((n,v)=>n+v*v,0))-1)>0.001)
  throw Error("embedding.invalid_vector");
 return x;
}
function validArtifact(a:EmbeddingArtifact,inputHash:string):EmbeddingArtifact{
 if(!a||a.provider!==PROVIDER||a.model!==MODEL||a.dimensions!==DIMS||a.inputHash!==inputHash||!validTime(a.generatedAt))throw Error("embedding.invalid_artifact");
 return {...a,vector:values(a.vector),generatedAt:iso(Date.parse(a.generatedAt))};
}
const FROM=" FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id";
const fields=`SELECT a.id AS article_id,a.summary_json AS article_summary,a.content_hash AS article_hash,
 p.id AS publication_id,p.revision AS publication_revision,v.id AS version_id,v.content_hash AS version_hash,
 v.summary_json AS version_summary,v.source_key,v.jurisdiction,v.content_type,v.original_language,v.original_published_at,
 a.embedding_provider,a.embedding_model,a.embedding_dimensions,a.embedding_input_hash,a.embedding_generated_at,
 e.provider AS artifact_provider,e.model AS artifact_model,e.dimensions AS artifact_dimensions,e.input_hash AS artifact_input_hash,
 e.content_hash AS artifact_content_hash,e.generated_at AS artifact_generated_at,e.article_id AS artifact_article_id`;
const artifactJoin=" LEFT JOIN article_embedding_artifacts e ON e.article_version_id=v.id";
const repairJoin=" LEFT JOIN published_embedding_repairs_v1 r ON r.article_id=a.id";
const SELECT=fields+FROM+artifactJoin+repairJoin;
const provenance=`json_array(a.embedding_provider,a.embedding_model,a.embedding_dimensions,a.embedding_input_hash,
 a.embedding_generated_at,e.article_id,e.content_hash,e.provider,e.model,e.dimensions,e.input_hash,e.generated_at)`;
// Exact JSON equality is a cheap sufficient condition for prioritizing missing
// Core proof; equivalent differently serialized inputs are checked on periodic
// re-verification. Never repeatedly select public-only repairs just because
// unrelated mutable provenance is missing.
const coreMissing="(a.summary_json IS NOT NULL AND a.summary_json=v.summary_json AND (a.embedding_provider IS NOT 'gemini' OR a.embedding_model IS NOT 'gemini-embedding-001' OR a.embedding_dimensions IS NOT 1536 OR a.embedding_input_hash IS NOT e.input_hash OR a.embedding_generated_at IS NOT e.generated_at))";
export async function publishedEmbeddingCandidates(o:PublishedEmbeddingOptions,now:number){
 if(o.targets){
  const pending=o.selection==="pending";
  if(!o.selection||o.articleIds||o.afterArticleId!==undefined||!o.targets.length||o.targets.length>incrementalLimits[o.selection]||
    o.targets.length!==o.limit||o.maxNew!==(pending?0:o.limit))throw Error("embedding.invalid_incremental_scope");
  // Bind the exact admission snapshot across RPC. A republish must wait for
  // its own tick, even if it reuses the same article id.
  return e2eRows(o.core,fields+`,${ownerSnapshot} AS owner,ev.evidence_document AS evidence,${provenance} AS provenance,
    g.approval_key,g.policy_version,g.approval_hash_schema
   FROM json_each(?) x CROSS JOIN articles a ON a.id=json_extract(x.value,'$.articleId')
   CROSS JOIN article_publications_p3 p ON p.article_id=a.id
   CROSS JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id
   ${artifactJoin}${repairJoin}${ownerJoins}
   WHERE v.id=json_extract(x.value,'$.versionId') AND v.content_hash=json_extract(x.value,'$.contentHash')
    AND p.id=json_extract(x.value,'$.publicationId') AND p.revision=json_extract(x.value,'$.revision')
    AND ${ownerSnapshot}=json_extract(x.value,'$.owner') AND ${authorizedPublication} AND ${eligible}
    AND ${pending?"r.version_id=v.id AND r.last_error='embedding.vector_pending'":publicMissing}
   ORDER BY x.key`,JSON.stringify(o.targets));
 }
 if(o.selection==="pending"){
  if(o.articleIds||o.maxNew!==0||(o.afterArticleId!==undefined&&!uuid.test(o.afterArticleId)))throw Error("embedding.invalid_confirmation_scope");
  return e2eRows(o.core,SELECT+" WHERE "+eligible+
   " AND r.version_id=v.id AND r.last_error='embedding.vector_pending' AND (r.lease_token IS NULL OR r.lease_until<=?) AND r.article_id>? ORDER BY r.article_id LIMIT ?",
   iso(now),o.afterArticleId??"",Math.max(1,Math.min(50,Math.trunc(o.limit))));
 }
 if(o.selection==="missing"){
  if(o.articleIds||o.afterArticleId!==undefined||o.maxNew<=0)throw Error("embedding.invalid_generation_scope");
  return e2eRows(o.core,SELECT+" WHERE "+eligible+
   " AND "+publicMissing+" AND (r.lease_token IS NULL OR r.lease_until<=?) AND (r.version_id IS NULL OR r.version_id<>v.id OR (r.last_error IS NOT 'embedding.vector_pending' AND r.attempt_count<5 AND (r.next_attempt_at IS NULL OR r.next_attempt_at<=?))) ORDER BY a.id LIMIT ?",
   iso(now),iso(now),Math.max(1,Math.min(80,Math.trunc(o.limit))));
 }
 if(o.afterArticleId!==undefined)throw Error("embedding.invalid_selection_cursor");
 if(o.articleIds){
  if(!o.articleIds.length||o.articleIds.length>50||new Set(o.articleIds).size!==o.articleIds.length||o.articleIds.some(id=>!uuid.test(id)))throw Error("embedding.invalid_targets");
  const rows=await e2eRows(o.core,SELECT+" WHERE "+eligible+" AND a.id IN ("+o.articleIds.map(()=>"?").join(",")+")",...o.articleIds);
  const byId=new Map(rows.map(r=>[String(r.article_id),r]));
  return o.articleIds.map(id=>byId.get(id)).filter((r):r is GenerationRow=>!!r);
 }
 return e2eRows(o.core,SELECT+" WHERE "+eligible+
 " AND (r.lease_token IS NULL OR r.lease_until<=?) AND (r.version_id IS NULL OR r.version_id<>v.id OR ((r.attempt_count<5 OR r.last_error='embedding.vector_pending') AND (r.next_attempt_at IS NULL OR r.next_attempt_at<=?))) AND ("+publicMissing+" OR "+coreMissing+" OR r.version_id IS NOT v.id OR r.verified_at IS NULL OR r.verified_at<? OR r.last_error='embedding.vector_pending') ORDER BY CASE WHEN r.version_id=v.id AND r.last_error='embedding.vector_pending' THEN 0 WHEN "+publicMissing+" THEN 1 WHEN "+coreMissing+" THEN 2 ELSE 3 END,CASE WHEN a.embedding_provider IS NULL THEN 0 ELSE 1 END,coalesce(r.verified_at,''),a.id LIMIT ?",
 iso(now),iso(now),iso(now-7*86400_000),Math.max(1,Math.min(160,Math.trunc(o.limit))));
}
// The claim itself must not replace a newer version's ledger. Reuse the
// snapshot predicate for admission, external effects and the atomic D1 commit.
function snapshot(o:PublishedEmbeddingOptions,r:GenerationRow,lease?:{token:string;now:number}){
 let sql="SELECT 1"+FROM+(lease?repairJoin:"")+(o.targets?artifactJoin+ownerJoins:"")+
  " WHERE a.id=? AND p.id=? AND p.revision IS ? AND v.id=? AND v.content_hash IS ? AND v.summary_json IS ? AND a.content_hash IS ? AND a.summary_json IS ? AND "+eligible;
 const values=[r.article_id,r.publication_id,r.publication_revision,r.version_id,r.version_hash,r.version_summary,r.article_hash,r.article_summary];
 if(o.targets){
  sql+=` AND ${authorizedPublication} AND ${ownerSnapshot}=? AND ev.evidence_document IS ? AND ${provenance}=?`;
  values.push(r.owner,r.evidence,r.provenance);
 }
 if(lease){
  sql+=" AND r.version_id=v.id AND r.lease_token=? AND r.lease_until>?";
  values.push(lease.token,iso(lease.now));
 }
 return {sql,values};
}
async function claim(o:PublishedEmbeddingOptions,r:GenerationRow,token:string,now:number){
 const current=snapshot(o,r);
 if(o.selection==="pending"){
  // Confirmation claims only an already-pending current version. A concurrent
  // successful confirmation cannot turn this readback into a fresh submission.
  const rows=await e2eRows(o.core,`UPDATE published_embedding_repairs_v1 SET lease_token=?,lease_until=?,updated_at=?
   WHERE article_id=? AND version_id=? AND last_error='embedding.vector_pending' AND (lease_token IS NULL OR lease_until<=?)
   AND EXISTS(${current.sql}) RETURNING article_id,last_error,next_attempt_at,attempt_count`,
   token,iso(now+120000),iso(now),r.article_id,r.version_id,iso(now),...current.values);
  return rows.length===1?rows[0]:null;
 }
 // An explicit no-generation pass may confirm a submitted mutation before
 // its resubmission deadline, but cannot bypass other errors or active leases.
 const confirmationOnly=Boolean(o.articleIds)&&o.maxNew===0;
 const rows=await e2eRows(o.core,`INSERT INTO published_embedding_repairs_v1(article_id,version_id,lease_token,lease_until,attempt_count,updated_at)
 SELECT ?,?,?,?,0,? WHERE EXISTS(${current.sql})
 ON CONFLICT(article_id) DO UPDATE SET version_id=excluded.version_id,lease_token=excluded.lease_token,lease_until=excluded.lease_until,
 attempt_count=CASE WHEN published_embedding_repairs_v1.version_id=excluded.version_id THEN published_embedding_repairs_v1.attempt_count ELSE 0 END,
 next_attempt_at=CASE WHEN published_embedding_repairs_v1.version_id=excluded.version_id AND published_embedding_repairs_v1.last_error='embedding.vector_pending' THEN published_embedding_repairs_v1.next_attempt_at END,
 last_error=CASE WHEN published_embedding_repairs_v1.version_id=excluded.version_id AND published_embedding_repairs_v1.last_error='embedding.vector_pending' THEN published_embedding_repairs_v1.last_error END,
 verified_at=CASE WHEN published_embedding_repairs_v1.version_id=excluded.version_id THEN published_embedding_repairs_v1.verified_at END,updated_at=excluded.updated_at
 WHERE (published_embedding_repairs_v1.lease_token IS NULL OR published_embedding_repairs_v1.lease_until<=excluded.updated_at)
 AND (published_embedding_repairs_v1.version_id<>excluded.version_id OR ((published_embedding_repairs_v1.attempt_count<5 OR published_embedding_repairs_v1.last_error='embedding.vector_pending') AND (published_embedding_repairs_v1.next_attempt_at IS NULL OR published_embedding_repairs_v1.next_attempt_at<=excluded.updated_at)) OR (?=1 AND published_embedding_repairs_v1.last_error='embedding.vector_pending'))
 AND (?=0 OR published_embedding_repairs_v1.version_id<>excluded.version_id OR published_embedding_repairs_v1.last_error IS NOT 'embedding.vector_pending')
 RETURNING article_id,last_error,next_attempt_at,attempt_count`,
 r.article_id,r.version_id,token,iso(now+120000),iso(now),...current.values,confirmationOnly?1:0,o.selection==="missing"?1:0);
 return rows.length===1?rows[0]:null;
}
async function check(o:PublishedEmbeddingOptions,r:GenerationRow,token:string,now:number,provider=false){
 const guard=snapshot(o,r,{token,now});
 if(provider){
  guard.sql+=" AND EXISTS(SELECT 1 FROM published_embedding_provider_state_v1 WHERE provider_key=? AND lease_token=? AND lease_until>? AND (next_attempt_at IS NULL OR next_attempt_at<=?))";
  guard.values.push(MODEL,token,iso(now),iso(now));
 }
 if((await e2eRows(o.core,guard.sql,...guard.values)).length!==1)throw Error("embedding.snapshot_changed");
}
async function release(o:PublishedEmbeddingOptions,r:GenerationRow,t:string,now:number,code:string|null,delay:number,failed:boolean,nextAt?:string|null){
 const x=await o.core.prepare("UPDATE published_embedding_repairs_v1 SET lease_token=NULL,lease_until=NULL,attempt_count=attempt_count+?,next_attempt_at=?,last_error=?,updated_at=? WHERE article_id=? AND version_id=? AND lease_token=? AND lease_until>?")
 .bind(failed?1:0,nextAt===undefined?(delay?iso(now+delay):null):nextAt,code,iso(now),r.article_id,r.version_id,t,iso(now)).run?.();
 if(!x||x.success===false||x.error||Number(x.meta?.changes)!==1)throw Error("embedding.lease_release_failed");
}
// Persist the submission intent before the non-transactional Vectorize write.
// A transport failure can mean the mutation was accepted; do not immediately
// repeat it or discard the archived artifact.
async function markPending(o:PublishedEmbeddingOptions,r:GenerationRow,t:string,now:number,retry:boolean){
 const due=iso(now+VECTOR_RETRY_MS);
 const x=await o.core.prepare("UPDATE published_embedding_repairs_v1 SET last_error=?,next_attempt_at=?,attempt_count=attempt_count+?,updated_at=? WHERE article_id=? AND version_id=? AND lease_token=? AND lease_until>?")
 .bind(VECTOR_PENDING,due,retry?1:0,iso(now),r.article_id,r.version_id,t,iso(now)).run?.();
 if(!x||x.success===false||x.error||Number(x.meta?.changes)!==1)throw Error("embedding.submission_intent_failed");
 return due;
}
async function claimProvider(o:Pick<PublishedEmbeddingOptions,"core">,t:string,now:number){
 const rows=await e2eRows(o.core,`INSERT INTO published_embedding_provider_state_v1(provider_key,lease_token,lease_until,updated_at) VALUES(?,?,?,?)
 ON CONFLICT(provider_key) DO UPDATE SET lease_token=excluded.lease_token,lease_until=excluded.lease_until,updated_at=excluded.updated_at
 WHERE (published_embedding_provider_state_v1.lease_token IS NULL OR published_embedding_provider_state_v1.lease_until<=excluded.updated_at)
 AND (published_embedding_provider_state_v1.next_attempt_at IS NULL OR published_embedding_provider_state_v1.next_attempt_at<=excluded.updated_at)
 RETURNING provider_key`,MODEL,t,iso(now+60000),iso(now));
 return rows.length===1;
}
async function releaseProvider(o:Pick<PublishedEmbeddingOptions,"core">,t:string,now:number,failed:boolean,diagnostic?:EmbeddingProviderDiagnostic){
 const r=await o.core.prepare(`UPDATE published_embedding_provider_state_v1 SET lease_token=NULL,lease_until=NULL,
  next_attempt_at=nullif(max(CASE WHEN next_attempt_at>? THEN next_attempt_at ELSE '' END,?),''),updated_at=?
  WHERE provider_key=? AND lease_token=? AND lease_until>?`)
 .bind(iso(now),failed?iso(now+embeddingProviderRetryDelayMs(diagnostic)):"",iso(now),MODEL,t,iso(now)).run?.();
 if(!r||r.success===false||r.error||Number(r.meta?.changes)!==1)throw Error("embedding.provider_lease_lost");
}
async function read(o:PublishedEmbeddingOptions,id:string){
 const got=await o.vector.getByIds!([id]);if(!Array.isArray(got)||got.length>1||got.some(v=>v.id!==id||v.namespace))throw Error("embedding.vector_response_invalid");
 return got[0]??null;
}
async function reusable(o:PublishedEmbeddingOptions,r:GenerationRow,v:Vector|null,inputHash:string){
 if(!v)return null;const m=obj(v.metadata);
 if(m.provider!==PROVIDER||m.model!==MODEL||Number(m.dimensions)!==DIMS||m.inputHash!==inputHash||m.projectionVersion!==1||m.sourceKey!==r.source_key||!validTime(m.generatedAt)||typeof m.articleVersionId!=="string"||!uuid.test(m.articleVersionId)||typeof m.contentHash!=="string"||!hex.test(m.contentHash))return null;
 if(m.articleVersionId!==r.version_id||m.contentHash!==r.version_hash){
  const [p]=await e2eRows(o.core,"SELECT summary_json,content_hash FROM article_content_versions_p3 WHERE id=? AND article_id=?",m.articleVersionId,r.article_id);
  if(!p||p.content_hash!==m.contentHash)return null;
  try{if(hash(embeddingText(summary(p.summary_json)))!==inputHash)return null;}catch{return null;}
 }
 try{return validArtifact({vector:values(v.values),provider:PROVIDER,model:MODEL,dimensions:DIMS,inputHash,generatedAt:String(m.generatedAt)},inputHash);}catch{return null;}
}
const ref=(id:string,h:string)=>"stages/private-embedding-repair-v1/"+id+"/"+h+".json";
async function cached(o:Pick<PublishedEmbeddingOptions,"bucket">,id:string,h:string){
 const b=await o.bucket.get(ref(id,h));if(!b)return null;
 if(b.size<=0||b.size>128*1024)throw Error("embedding.cache_size");
 const bytes=await b.arrayBuffer();if(bytes.byteLength!==b.size)throw Error("embedding.cache_size");
 const x=obj(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))),a=x.artifact as EmbeddingArtifact;
 if(x.schema!=="worldcons.embedding-repair.v1"||x.articleId!==id||x.taskType!=="RETRIEVAL_DOCUMENT"||x.artifactHash!==await sha256Canonical(a))throw Error("embedding.cache_integrity");
 return validArtifact(a,h);
}
async function save(o:Pick<PublishedEmbeddingOptions,"bucket">,id:string,a:EmbeddingArtifact){
 const x={schema:"worldcons.embedding-repair.v1",articleId:id,taskType:"RETRIEVAL_DOCUMENT",artifact:a,artifactHash:await sha256Canonical(a)};
 await o.bucket.put(ref(id,a.inputHash),new TextEncoder().encode(JSON.stringify(x)),{httpMetadata:{contentType:"application/json"},onlyIf:{etagDoesNotMatch:"*"}});
 const saved=await cached(o,id,a.inputHash);if(!saved)throw Error("embedding.cache_not_persisted");return saved;
}
// The D1 summary path already computes a document embedding before publication.
// Preserve its bytes privately so publishing later need not pay for it again.
export async function prepareSummaryEmbedding(o:Pick<PublishedEmbeddingOptions,"core"|"bucket"|"generate">,id:string,s:SummaryJson){
 const h=hash(embeddingText(s)),existing=await cached(o,id,h);
 if(existing)return existing;
 const token=crypto.randomUUID();
 if(!await claimProvider(o,token,Date.now()))return null;
 let a:EmbeddingArtifact|undefined,diagnostic:EmbeddingProviderDiagnostic|undefined;
 try{
  const fresh=await o.generate(s);
  if(!fresh)throw Error("embedding.provider_unavailable");
  a=validArtifact(fresh,h);
 }catch(error){
  diagnostic=safeEmbeddingProviderDiagnostic(error);
  throw error;
 }finally{await releaseProvider(o,token,Date.now(),!a,diagnostic);}
 return save(o,id,a);
}
function meta(r:GenerationRow,a:EmbeddingArtifact){return buildVectorRecordMetadata({sourceKey:r.source_key,jurisdiction:r.jurisdiction,contentType:r.content_type,language:r.original_language,originalPublishedAt:r.original_published_at,articleVersionId:String(r.version_id),contentHash:String(r.version_hash),provider:PROVIDER,model:MODEL,dimensions:DIMS,inputHash:a.inputHash,generatedAt:a.generatedAt});}
async function exact(v:Vector|null,want:VectorizeRecordMetadata,a:EmbeddingArtifact){
 if(!v||!await same(v.metadata,want))return false;
 try{return values(v.values).every((n,i)=>Math.fround(n)===Math.fround(a.vector[i]));}catch{return false;}
}
async function commit(o:PublishedEmbeddingOptions,r:GenerationRow,t:string,a:EmbeddingArtifact,coreScope:CoreProvenance,now:number){
 const stamp=iso(now);
 const guard=snapshot(o,r,{token:t,now});
 const statements=[o.core.prepare("INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES(?,CASE WHEN EXISTS("+guard.sql+") THEN 1 ELSE 0 END)").bind(t,...guard.values)];
 const coreMatched=r.embedding_provider===PROVIDER&&r.embedding_model===MODEL&&Number(r.embedding_dimensions)===DIMS&&r.embedding_input_hash===a.inputHash&&r.embedding_generated_at===a.generatedAt;
 const publicMatched=r.artifact_provider===PROVIDER&&r.artifact_model===MODEL&&Number(r.artifact_dimensions)===DIMS&&r.artifact_input_hash===a.inputHash&&r.artifact_content_hash===r.version_hash&&r.artifact_generated_at===a.generatedAt&&r.artifact_article_id===r.article_id;
 if(coreScope==="matched"&&!coreMatched){
  statements.push(o.core.prepare("UPDATE articles SET embedding_provider=?,embedding_model=?,embedding_dimensions=?,embedding_input_hash=?,embedding_generated_at=? WHERE id=?").bind(PROVIDER,MODEL,DIMS,a.inputHash,a.generatedAt,r.article_id));
 }
 if(!publicMatched){
  statements.push(o.core.prepare(`INSERT INTO article_embedding_artifacts(article_version_id,article_id,content_hash,provider,model,dimensions,input_hash,generated_at,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(article_version_id) DO UPDATE SET article_id=excluded.article_id,content_hash=excluded.content_hash,provider=excluded.provider,model=excluded.model,dimensions=excluded.dimensions,input_hash=excluded.input_hash,generated_at=excluded.generated_at,updated_at=excluded.updated_at`).bind(r.version_id,r.article_id,r.version_hash,PROVIDER,MODEL,DIMS,a.inputHash,a.generatedAt,stamp));
 }
 statements.push(o.core.prepare("UPDATE published_embedding_repairs_v1 SET lease_token=NULL,lease_until=NULL,attempt_count=0,next_attempt_at=NULL,last_error=NULL,verified_at=?,updated_at=? WHERE article_id=? AND version_id=? AND lease_token=?").bind(stamp,stamp,r.article_id,r.version_id,t));
 statements.push(o.core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=?").bind(t));
 const results=await o.core.batch!(statements);if(results.length!==statements.length||results.some(x=>x.success===false||x.error||Number(x.meta?.changes)!==1))throw Error("embedding.commit_failed");
}
export function repairIncrementalEmbeddings(
 o:Pick<PublishedEmbeddingOptions,"core"|"vector"|"bucket"|"generate"|"clock">,input:IncrementalEmbeddingRequest,
){
 if(!input||(input.selection!=="missing"&&input.selection!=="pending")||!Array.isArray(input.targets)||
    !input.targets.length||input.targets.length>incrementalLimits[input.selection]||
    input.targets.some(x=>!x||!uuid.test(x.articleId)||!uuid.test(x.versionId)||!hex.test(x.contentHash)||
      typeof x.publicationId!=="string"||typeof x.revision!=="string"||typeof x.owner!=="string")||
    new Set(input.targets.map(x=>x.articleId)).size!==input.targets.length)throw Error("embedding.invalid_incremental_scope");
 const limit=input.targets.length;
 return repairPublishedEmbeddings({...o,targets:input.targets,selection:input.selection,limit,
  maxNew:input.selection==="pending"?0:limit,maxWallMs:45000});
}
export async function repairPublishedEmbeddings(o:PublishedEmbeddingOptions):Promise<PublishedEmbeddingResult>{
 const out:PublishedEmbeddingResult={status:"completed",scanned:0,embedded:0,reused:0,cached:0,verified:0,coreMatched:0,publicOnly:0,skipped:0,failed:0,newCalls:0,submitted:0,awaitingVisibility:0,items:[]};
 const clock=o.clock??Date.now,start=clock();
 if(!o.core.batch||!o.vector?.getByIds||!o.vector.upsert||!o.bucket)return {...out,status:"unavailable",stoppedReason:"embedding.repair_bindings_missing"};
 const rows=await publishedEmbeddingCandidates(o,start);
 if(o.targets&&rows.length!==o.targets.length){out.status="deferred";out.stoppedReason="embedding.snapshot_changed";}
 if(o.articleIds&&rows.length!==o.articleIds.length)return {...out,status:"unavailable",stoppedReason:"embedding.target_not_current_public"};
 for(const r of rows){
  if(clock()-start>Math.min(240000,o.maxWallMs??240000)){out.status="deferred";out.stoppedReason="embedding.bounded_runtime";break;}
  const id=String(r.article_id),version=String(r.version_id),t=crypto.randomUUID();
  out.scanned++;
  if(!uuid.test(id)||!uuid.test(version)||!hex.test(String(r.version_hash))){out.failed++;out.items.push({articleId:id,versionId:version,state:"failed",action:"invalid_identity"});continue;}
  const claimed=await claim(o,r,t,clock());
  if(!claimed){out.skipped++;out.items.push({articleId:id,versionId:version,state:"skipped",action:"not_due_or_leased"});continue;}
  const pending=claimed.last_error===VECTOR_PENDING;
  const pendingDue=typeof claimed.next_attempt_at==="string"?claimed.next_attempt_at:null;
  const pendingExhausted=pending&&Number(claimed.attempt_count)>=VECTOR_RETRY_CAP;
  let submissionDue:string|null=null;
  let providerFailure=false;
  let providerDiagnostic:EmbeddingProviderDiagnostic|undefined;
  try{
   if(o.targets&&r.approval_key){
    const [v]=await e2eRows(o.core,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=? AND content_hash=?",version,id,r.version_hash);
    if(!v||(await approvalIdentity(id,v,String(r.policy_version),String(r.approval_hash_schema))).approvalKey!==r.approval_key)
     throw Error("embedding.approval_changed");
   }
   const s=summary(r.version_summary),h=hash(embeddingText(s));
   const coreScope=coreProvenance(r.article_summary,h);
   await check(o,r,t,clock());
   const existing=await read(o,id);
   let a=await reusable(o,r,existing,h),action="reused";
   // If a generated artifact was archived before submission, verify the actual
   // readback against those archived bytes rather than a self-comparison.
   if(pending){
    const archived=await cached(o,id,h);
    if(archived){
     if(!a||!await exact(existing,meta(r,archived),archived))action="cached";
     a=archived;
    }
    if(!a){
     if(o.maxNew===0){
      await release(o,r,t,clock(),VECTOR_PENDING,0,false,pendingDue);
      out.awaitingVisibility++;out.status="deferred";out.items.push({articleId:id,versionId:version,state:"deferred",action:"vector_pending",inputHash:h});continue;
     }
     // A pending mutation must not silently generate the same embedding again.
     throw Error(pendingExhausted?"embedding.vector_retry_exhausted":"embedding.pending_artifact_missing");
    }
   }
   if(!a){
    a=await cached(o,id,h);action="cached";
    if(!a){
     if(out.newCalls>=Math.max(0,Math.min(160,o.maxNew))){await release(o,r,t,clock(),null,0,false);out.skipped++;out.status="deferred";out.items.push({articleId:id,versionId:version,state:"deferred",action:"new_embedding_budget",inputHash:h});continue;}
     if(!await claimProvider(o,t,clock())){
      // Don't keep probing an uncached article every tick during a long hold.
      const [hold]=await e2eRows(o.core,"SELECT next_attempt_at FROM published_embedding_provider_state_v1 WHERE provider_key=?",MODEL);
      const retry=validTime(hold?.next_attempt_at)?Math.max(60000,Date.parse(String(hold.next_attempt_at))-clock()):60000;
      await release(o,r,t,clock(),"embedding.provider_wait",retry,false);out.skipped++;out.status="deferred";
      out.items.push({articleId:id,versionId:version,state:"deferred",action:"provider_wait",inputHash:h});
      out.stoppedReason="embedding.provider_wait";break;
     }
     try{
      await check(o,r,t,clock(),true);
      out.newCalls++;providerFailure=true;
      const fresh=await o.generate(s);if(!fresh)throw Error("embedding.provider_unavailable");
      a=validArtifact(fresh,h);providerFailure=false;
     }catch(error){
      providerDiagnostic=safeEmbeddingProviderDiagnostic(error);
      throw error;
     }finally{await releaseProvider(o,t,clock(),providerFailure,providerDiagnostic);}
     a=await save(o,id,a);action="generated";
    }
   }
   if(action==="generated")out.embedded++;else if(action==="cached")out.cached++;else out.reused++;
   let want=meta(r,a);
   if(!await exact(existing,want,a)){
    if(pending&&o.maxNew===0){
     await release(o,r,t,clock(),VECTOR_PENDING,0,false,pendingDue);
     out.awaitingVisibility++;out.status="deferred";out.items.push({articleId:id,versionId:version,state:"deferred",action:"vector_pending",inputHash:h});continue;
    }
    if(pendingExhausted)throw Error("embedding.vector_retry_exhausted");
    // An old-version vector reused for a new version is also a submission
    // source. Archive it before mutation so loss of the old record cannot
    // force a second model call or leave pending verification without bytes.
    if(action==="reused"){
     a=await save(o,id,a);
     want=meta(r,a);
    }
    await check(o,r,t,clock());
    submissionDue=await markPending(o,r,t,clock(),pending);
    await check(o,r,t,clock());
    await o.vector.upsert([{id,values:a.vector,metadata:{...want}}]);
    out.submitted++;
    // Fast ticks leave readback to a separate, generation-disabled tick.
    // Periodic maintenance retains its single immediate probe.
    if(o.targets||!await exact(await read(o,id),want,a)){
     await release(o,r,t,clock(),VECTOR_PENDING,0,false,submissionDue);
     out.awaitingVisibility++;out.status="deferred";out.items.push({articleId:id,versionId:version,state:"deferred",action:"vector_pending",inputHash:h});continue;
    }
   }
   await commit(o,r,t,a,coreScope,clock());out.verified++;
   if(coreScope==="matched")out.coreMatched++;else out.publicOnly++;
   out.items.push({articleId:id,versionId:version,state:"verified",action,inputHash:h,coreProvenance:coreScope});
  }catch(error){
   const msg=error instanceof Error?error.message:String(error),code=providerFailure?"embedding.provider_deferred":/^embedding\.[a-z_]+$/u.test(msg)?msg:"embedding.repair_failed";
   if(providerFailure)out.providerDiagnostic=providerDiagnostic??safeEmbeddingProviderDiagnostic(error);
   if(submissionDue||pending){
    // Keep pending identity and the resubmission fence even on an ambiguous
    // transport/readback failure. A later pass checks visibility before retry.
    const due=submissionDue??(o.maxNew===0?pendingDue:iso(clock()+(pendingExhausted?86400_000:VECTOR_RETRY_MS)));
    await release(o,r,t,clock(),VECTOR_PENDING,0,!submissionDue&&o.maxNew!==0&&!pendingExhausted,due);
    out.awaitingVisibility++;
   }else await release(o,r,t,clock(),code,providerFailure?embeddingProviderRetryDelayMs(out.providerDiagnostic):900000,!providerFailure);
   out.failed++;out.status="deferred";out.items.push({articleId:id,versionId:version,state:"failed",action:code});
   if(providerFailure||out.failed>=3){out.stoppedReason=code;break;}
  }
 }
 if(out.skipped||out.failed||out.verified<out.scanned)out.status="deferred";
 return out;
}
