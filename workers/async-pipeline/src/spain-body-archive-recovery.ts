import type {D1RuntimeDatabase} from "../../../lib/cloudflare/d1/runtime-binding";
import {e2eRows} from "../../../lib/cloudflare/e2e/generation-state";
import {sha256Canonical} from "../../../lib/cloudflare/e2e/contracts";
import {buildIngestStageIdempotencyKey} from "../../../lib/cloudflare/ingest-stages/contracts";
import {getIngestStageJobById,getIngestStageJobByIdempotencyKey,registerIngestStageJob} from "../../../lib/cloudflare/ingest-stages/repository";
import {hasVerifiedSpainPendingBodySnapshot,isSpainPendingBodyReview} from "../../../lib/ingest/spain-short-source";
import {nativeStageCandidateId,parseNativeStageCandidate,normalizeNativeSourceText} from "./native-crawler";
import type {IngestStageRawBucket} from "./ingest-stage-handlers";

const SOURCE="es-tribunal-constitucional";
export interface SpainBodyArchiveTarget{
  hjId:string;articleId:string;crawlId:string;oldNormalizeId:string;artifactHash:string;fetchedAt:string;
}
const targets:readonly SpainBodyArchiveTarget[]=[
  {hjId:"32171",articleId:"e5b35c5e-2027-4b01-aa49-9934d4660131",crawlId:"6af2d9a7-4aeb-4f54-80a1-dd8605664b72",oldNormalizeId:"4b7b6937-116e-4772-80a0-1ae10137c26e",artifactHash:"6ad6abd5dcb1bb38d7204ba9b87f596b8d641f8c18162289f0553c103f73fa37",fetchedAt:"2026-12-07T21:45:14.840Z"},
  {hjId:"32172",articleId:"c8e26e6e-4b7b-4954-ad6a-39c8c24dd5e5",crawlId:"42dc5dee-7678-440c-a02d-fc18c5ece402",oldNormalizeId:"ab7ad9ab-9ff3-4ea9-9f47-620def23464b",artifactHash:"c4f91c67b79ef2eaa7c29ea9584f4a203548fcf3baa9ee451e70476defe00f65",fetchedAt:"2026-12-07T22:15:14.523Z"},
  {hjId:"32173",articleId:"733f744a-b363-4c0a-9965-60a87472fdc2",crawlId:"32cc3a54-b38e-4710-9ca3-5237e69cb6f8",oldNormalizeId:"c710bc13-452e-4501-acf7-4256150b0777",artifactHash:"6037010dfe4f2a264ec3b70caf5bde8ba9b54520eb2d8e0c35ca1bbf27432453",fetchedAt:"2026-12-07T22:00:16.161Z"},
  {hjId:"32174",articleId:"21fb794b-98cb-453e-9feb-03117c7826a4",crawlId:"1150ea39-7392-4b91-a457-a5e9a64db343",oldNormalizeId:"a9664192-37e8-4610-a2e1-89186e751aab",artifactHash:"a1c0c0a79c824930358461a616389662397b3d0fc8f239eecdd8685db2f8bea4",fetchedAt:"2026-12-07T22:30:14.137Z"},
];
export function spainBodyArchiveTarget(hj:unknown){return targets.find(t=>t.hjId===hj);}
function fail(reason:string):never{throw Error("spain_body_archive."+reason);}
async function jsonArtifact(bucket:IngestStageRawBucket,ref:string,hash:string){
  const object=await bucket.get(ref);if(!object)fail("artifact_missing");
  const bytes=await object.arrayBuffer();if(bytes.byteLength>64*1024)fail("artifact_limit");
  const data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  if(await sha256Canonical(data)!==hash)fail("artifact_hash");
  return data as Record<string,unknown>;
}
async function textSha(text:string){
 const bytes=new TextEncoder().encode(text);
 return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(b=>b.toString(16).padStart(2,"0")).join("");
}
/** Exact operator replay of a completed ordinary crawl whose old normalize
 * child was deduplicated. Never resets the old job, calls HJ, or approves a
 * publication. The ordinary fenced normalize consumer owns Core mutations. */
export async function seedSpainBodyArchiveRecovery(input:{core:D1RuntimeDatabase;ingest:D1RuntimeDatabase;bucket:IngestStageRawBucket;target:SpainBodyArchiveTarget;now:string}){
 const {core,ingest,bucket,target:t,now}=input;
 const url="https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/"+t.hjId;
 const nativeId=await nativeStageCandidateId(SOURCE,url);
 const ref="stages/ingest-crawl/"+SOURCE+"/"+t.artifactHash+".json";
 const [crawl,old]=await Promise.all([getIngestStageJobById(ingest,t.crawlId),getIngestStageJobById(ingest,t.oldNormalizeId)]);
 if(!crawl||!old||crawl.source_key!==SOURCE||crawl.stage!=="crawl"||crawl.status!=="succeeded"||
   crawl.article_id!==nativeId||crawl.result_ref!==url||!crawl.claimed_fencing_token||!crawl.claimed_attempt_id||
   old.source_key!==SOURCE||old.stage!=="normalize"||old.status!=="succeeded"||old.article_id!==nativeId||old.result_ref!==t.articleId||
   old.payload_ref===ref||!old.completed_at||!crawl.completed_at||old.completed_at>=t.fetchedAt||
   !Number.isFinite(Date.parse(t.fetchedAt))||t.fetchedAt>crawl.completed_at||crawl.completed_at>now||
   !/^discovery-snapshot-v1:[a-f0-9]{64}:body-recheck:2026-12-07$/u.test(crawl.source_version))fail("lineage");
 const discoveryHash=crawl.source_version.split(":")[1];
 if(crawl.content_hash!==discoveryHash||crawl.payload_ref!=="stages/ingest-discovery/"+SOURCE+"/"+discoveryHash+".json")fail("discovery_binding");
 const discovery=parseNativeStageCandidate(await jsonArtifact(bucket,crawl.payload_ref,discoveryHash));
 if(!discovery||discovery.url!==url||discovery.sourceKey!==SOURCE||discovery.metadata.discoveryIndex!=="tracked-pending-body"||
   String(discovery.metadata.hjId)!==t.hjId||!isSpainPendingBodyReview(discovery.metadata.review))fail("discovery_identity");
 const events=await e2eRows(ingest,"SELECT id,event_type,attempt_id,fencing_token,occurred_at,safe_details FROM ingest_stage_job_events WHERE job_id=? AND fencing_token=? AND event_type IN ('job_leased','job_succeeded','job_stage_advanced')",crawl.id,crawl.claimed_fencing_token);
 const get=(type:string)=>events.filter(e=>e.event_type===type&&e.attempt_id===crawl.claimed_attempt_id);
 const leased=get("job_leased"),done=get("job_succeeded"),advanced=get("job_stage_advanced");
 if(leased.length!==1||done.length!==1||advanced.length!==1||String(leased[0].occurred_at)>t.fetchedAt||
    done[0].occurred_at!==crawl.completed_at||advanced[0].occurred_at!==crawl.completed_at||
    done[0].id!=="job-succeeded:"+crawl.id+":"+crawl.claimed_fencing_token||
    advanced[0].id!=="job-advanced:"+crawl.id+":"+crawl.claimed_fencing_token)fail("completion_evidence");
 const edge=JSON.parse(String(advanced[0].safe_details));
 if(edge.nextStage!=="normalize"||edge.nextKey!==old.idempotency_key)fail("old_child_binding");
 const artifact=await jsonArtifact(bucket,ref,t.artifactHash),candidate=parseNativeStageCandidate(artifact.candidate);
 if(!candidate||candidate.sourceKey!==SOURCE||candidate.url!==url||artifact.canonicalUrl!==url||
    candidate.metadata.discoveryIndex!=="tracked-pending-body"||String(candidate.metadata.hjId)!==t.hjId||
    typeof artifact.text!=="string"||artifact.fetchedAt!==t.fetchedAt||candidate.publishedAt!==old.source_version||
    normalizeNativeSourceText(artifact.text)!==artifact.text||await textSha(artifact.text)!==old.content_hash)fail("crawl_artifact");
 const contentHash=old.content_hash;
 const key=buildIngestStageIdempotencyKey({articleId:nativeId,stage:"normalize",sourceVersion:crawl.source_version,contentHash});
 const existing=await getIngestStageJobByIdempotencyKey(ingest,key);
 const checkJob=(j:typeof old)=>{
   if(!j||j.idempotency_key!==key||j.article_id!==nativeId||j.source_key!==SOURCE||j.stage!=="normalize"||
      j.source_version!==crawl.source_version||j.payload_ref!==ref||j.content_hash!==contentHash)fail("recovery_child_binding");
   return j;
 };
 if(existing){const job=checkJob(existing);return {hjId:t.hjId,articleId:t.articleId,jobId:job.id,status:job.status,created:false,fetchedAt:t.fetchedAt};}
 const [a]=await e2eRows(core,`SELECT a.id,a.source_key,a.canonical_url,a.original_title,a.original_published_at,a.status,a.review_state,
   a.lifecycle_collection_state,a.lifecycle_processing_state,a.lifecycle_review_state,a.lifecycle_attention_state,a.lifecycle_attention_code,
   a.fetched_at,a.content_hash,a.cleaned_text,a.source_metadata,a.summary_json,
   EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AS pub,
   EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id) AS vers,
   EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AS gen,
   EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id) AS cat,
   EXISTS(SELECT 1 FROM article_lifecycle_events_p2 e WHERE e.article_id=a.id AND e.applied=1 AND e.actor_type NOT IN ('ingestion','summary_worker')) AS independent_review
   FROM articles a WHERE a.id=?`,t.articleId);
 if(!a||a.source_key!==SOURCE||a.canonical_url!==url||a.original_title!==candidate.title||a.original_published_at!==candidate.publishedAt||
   a.status!=="metadata_only"||a.review_state!=="needs_triage"||a.lifecycle_collection_state!=="metadata_only"||
   a.lifecycle_processing_state!=="not_ready"||a.lifecycle_review_state!=="needs_review"||a.lifecycle_attention_state!=="active"||
   a.lifecycle_attention_code!=="collection.metadata_only"||a.summary_json!=null||[a.pub,a.vers,a.gen,a.cat,a.independent_review].some(n=>Number(n)!==0)||
   a.cleaned_text!==artifact.text||typeof a.fetched_at!=="string"||a.fetched_at>t.fetchedAt||a.content_hash!==await textSha(artifact.text.replace(/\s+/gu," ").trim()))fail("core_snapshot");
 const previous=JSON.parse(String(a.source_metadata));
 if(!isSpainPendingBodyReview(previous.review)||!await hasVerifiedSpainPendingBodySnapshot(candidate.metadata,artifact.text,url,false,previous))fail("body_evidence");
 const {job,created}=await registerIngestStageJob(ingest,{stage:"normalize",articleId:nativeId,sourceKey:SOURCE,
   sourceVersion:crawl.source_version,contentHash,payloadRef:ref,priority:30,now});
 checkJob(job);
 return {hjId:t.hjId,articleId:t.articleId,jobId:job.id,status:job.status,created,fetchedAt:t.fetchedAt};
}
