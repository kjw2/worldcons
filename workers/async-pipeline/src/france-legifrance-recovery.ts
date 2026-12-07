import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { canonicalJson } from "@/lib/backfill/canonical-json";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { buildIngestStageIdempotencyKey, INGEST_STAGE_NEXT, type IngestStage } from "@/lib/cloudflare/ingest-stages/contracts";
import { registerIngestStageJob, getIngestStageJobById, getIngestStageJobByIdempotencyKey, type IngestStageJobRow } from "@/lib/cloudflare/ingest-stages/repository";
import { dispatchIngestStagePass, type IngestStageQueueSender } from "@/lib/cloudflare/ingest-stages/dispatcher";
import { franceConstitId, franceConstitUrl, franceDateOnly, FRANCE_LEGIFRANCE_SOURCE } from "@/lib/ingest/france-legifrance-identity";
import { createFranceLegifranceClient, franceApiCandidate, franceCollectionMode, franceLegifranceOwners, matchFranceLegifranceOwner } from "./france-legifrance";
import { nativeStageCandidateId, type NativeCrawlerBindings } from "./native-crawler";
import type { IngestStageRawBucket } from "./ingest-stage-handlers";

/** Account-IAM-only expedited recovery, not a publication approval. Only actual
 * official CONSTIT search results may seed ordinary crawl jobs. The candidate
 * artifact and idempotency contract are identical to daily discovery. */
export interface FranceRecoveryCommand {
  schemaVersion: 1;
  mode: "recover-missing";
  decisionDate: string;
  ids: string[];
}
export function parseFranceRecoveryCommand(value: unknown): FranceRecoveryCommand | null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const p=value as Record<string,unknown>;
  if(Object.keys(p).sort().join(",")!=="decisionDate,ids,mode,schemaVersion"||
    p.schemaVersion!==1||p.mode!=="recover-missing"||typeof p.decisionDate!=="string"||
    franceDateOnly(p.decisionDate)!==p.decisionDate||!Array.isArray(p.ids)||p.ids.length<1||
    p.ids.length>10||p.ids.some(id=>!franceConstitId(id))||new Set(p.ids).size!==p.ids.length)return null;
  return {schemaVersion:1,mode:"recover-missing",decisionDate:p.decisionDate,ids:[...p.ids] as string[]};
}
function rows<T>(result:{success?:boolean;error?:string|null;results?:T[]}):T[] {
  if(result.success===false||result.error||!Array.isArray(result.results))throw Error("france_recovery.read_failed");
  return result.results;
}
export type FranceRecoverySeed = {
  id:string;caseNumber:string;decisionDate:string;canonicalUrl:string;candidateId:string;
  rootJobId:string|null;articleId:string|null;candidateHash:string;
};

export async function seedFranceRecovery(input:{
  command:FranceRecoveryCommand;bindings:NativeCrawlerBindings;ingestDb:D1RuntimeDatabase;
  rawBucket:IngestStageRawBucket;now:string;fetch?:typeof fetch;pace?:()=>Promise<void>;
}) {
  const command=parseFranceRecoveryCommand(input.command);
  if(!command||!Number.isFinite(Date.parse(input.now))||franceCollectionMode(input.bindings)!=="api")
    throw Error("france_recovery.invalid_command_or_mode");
  const client=createFranceLegifranceClient(input.bindings,input.fetch,undefined,{db:input.ingestDb});
  const inventory=await client.discover(command.decisionDate,command.decisionDate);
  const selected=command.ids.map(id=>inventory.items.find(item=>item.id===id));
  if(selected.some(item=>!item))throw Error("france_recovery.not_in_official_inventory");
  const owners=await franceLegifranceOwners(input.bindings);
  const seeds:FranceRecoverySeed[]=[];
  for(const item of selected) {
    if(!item)throw Error("france_recovery.inventory_mismatch");
    const owner=matchFranceLegifranceOwner(owners,item);
    const candidate=franceApiCandidate(item,null);
    const candidateHash=await sha256Canonical(candidate);
    const candidateId=await nativeStageCandidateId(candidate.sourceKey,candidate.url);
    const sourceVersion="discovery-snapshot-v1:"+candidateHash;
    const payloadRef="stages/ingest-discovery/"+candidate.sourceKey+"/"+candidateHash+".json";
    const key=buildIngestStageIdempotencyKey({articleId:candidateId,stage:"crawl",sourceVersion,contentHash:candidateHash});
    const previous=await getIngestStageJobByIdempotencyKey(input.ingestDb,key);
    const seed:FranceRecoverySeed={id:item.id,caseNumber:item.caseNumber,decisionDate:item.date,canonicalUrl:candidate.url,
      candidateId,candidateHash,rootJobId:previous?.id??null,articleId:owner?.id??null};
    // Never seed a second owner or overwrite a published legacy article.
    if(owner&&!previous) {seed.canonicalUrl=owner.canonical_url;seeds.push(seed);continue;}
    if(owner&&owner.canonical_url!==candidate.url)throw Error("france_recovery.owner_changed");
    if(!previous) {
      const other=rows(await input.ingestDb.prepare(
        "SELECT id FROM ingest_stage_jobs WHERE source_key=? AND article_id=? AND stage='crawl' LIMIT 1"
      ).bind(candidate.sourceKey,candidateId).all<{id:string}>());
      if(other.length)throw Error("france_recovery.existing_crawl_requires_reconciliation");
    }
    await input.rawBucket.put(payloadRef,new TextEncoder().encode(canonicalJson(candidate)),{httpMetadata:{contentType:"application/json"}});
    const {job}=await registerIngestStageJob(input.ingestDb,{stage:"crawl",articleId:candidateId,
      sourceKey:candidate.sourceKey,sourceVersion,contentHash:candidateHash,payloadRef,priority:50,now:input.now});
    if(job.idempotency_key!==key||job.source_key!==FRANCE_LEGIFRANCE_SOURCE||job.stage!=="crawl"||
        job.article_id!==candidateId||job.payload_ref!==payloadRef||job.content_hash!==candidateHash||
        job.source_version!==sourceVersion)throw Error("france_recovery.root_binding_mismatch");
    seed.rootJobId=job.id;seeds.push(seed);
  }
  return {observed:inventory.total,seeds};
}

type LineageEvent={id:string;event_type:string;stage:IngestStage;attempt_id:string|null;fencing_token:string|null;safe_details:string};
export type FranceRecoveryProgress={id:string;caseNumber:string;articleId:string|null;stage:string;status:string;
  jobId:string|null;errorCode:string|null;enqueued:number;terminal:boolean};
function assertJob(job:IngestStageJobRow,expectedStage:IngestStage,articleId:string) {
  if(job.source_key!==FRANCE_LEGIFRANCE_SOURCE||job.stage!==expectedStage||job.article_id!==articleId||
    job.idempotency_key!==buildIngestStageIdempotencyKey({articleId,stage:job.stage,sourceVersion:job.source_version,contentHash:job.content_hash}))
    throw Error("france_recovery.lineage_binding_mismatch");
}
async function readCoreIdentity(db:D1RuntimeDatabase,id:string,seed:FranceRecoverySeed) {
  const r=rows(await db.prepare("SELECT id,source_key,canonical_url,json_extract(source_metadata,'$.legifrance.id') api_id FROM articles WHERE id=?")
    .bind(id).all<{id:string;source_key:string;canonical_url:string;api_id:string}>())[0];
  if(!r||r.source_key!==FRANCE_LEGIFRANCE_SOURCE||r.canonical_url!==franceConstitUrl(seed.id)||r.api_id!==seed.id)
    throw Error("france_recovery.normalized_identity_mismatch");
}
/** Follow only the durable parent/child completion events produced by the
 * normal consumer; never fabricate children, complete stages or release holds. */
export async function advanceFranceRecovery(input:{
  seed:FranceRecoverySeed;ingestDb:D1RuntimeDatabase;coreDb:D1RuntimeDatabase;
  queueFor:(stage:IngestStage)=>IngestStageQueueSender;stageEnabled:(stage:IngestStage)=>boolean;
  workerId:string;now:string;
}):Promise<FranceRecoveryProgress> {
  const {seed,ingestDb,coreDb}=input;
  if(!seed.rootJobId)return {id:seed.id,caseNumber:seed.caseNumber,articleId:seed.articleId,stage:"existing",
    status:"already_present",jobId:null,errorCode:null,enqueued:0,terminal:true};
  let job=await getIngestStageJobById(ingestDb,seed.rootJobId);
  if(!job)throw Error("france_recovery.root_missing");
  assertJob(job,"crawl",seed.candidateId);
  if(job.content_hash!==seed.candidateHash||job.source_version!=="discovery-snapshot-v1:"+seed.candidateHash)
    throw Error("france_recovery.root_hash_mismatch");
  let articleId:string|null=null;
  for(let i=0;i<6;i++){
    const current=job;
    const state=(status:string,terminal:boolean,enqueued=0,errorCode:string|null=current.last_error_code):FranceRecoveryProgress=>({
      id:seed.id,caseNumber:seed.caseNumber,articleId,stage:current.stage,status,jobId:current.id,errorCode,enqueued,terminal,
    });
    if(current.status==="succeeded") {
      if(!current.claimed_fencing_token||!current.claimed_attempt_id)throw Error("france_recovery.completion_fence_missing");
      const events=rows(await ingestDb.prepare(
        "SELECT id,event_type,stage,attempt_id,fencing_token,safe_details FROM ingest_stage_job_events WHERE job_id=? AND event_type IN ('job_succeeded','job_stage_advanced')"
      ).bind(current.id).all<LineageEvent>());
      const matches=(e:LineageEvent,prefix:string)=>e.id===prefix+":"+current.id+":"+current.claimed_fencing_token&&
        e.stage===current.stage&&e.fencing_token===current.claimed_fencing_token&&e.attempt_id===current.claimed_attempt_id;
      const completed=events.filter(e=>e.event_type==="job_succeeded"&&matches(e,"job-succeeded"));
      const advanced=events.filter(e=>e.event_type==="job_stage_advanced"&&matches(e,"job-advanced"));
      if(completed.length!==1||advanced.length>1)throw Error("france_recovery.completion_event_invalid");
      if(current.stage==="normalize"){
        if(typeof current.result_ref!=="string"||!current.result_ref)throw Error("france_recovery.normalized_id_missing");
        await readCoreIdentity(coreDb,current.result_ref,seed);articleId=current.result_ref;
      }
      if(!advanced.length)return state(current.stage==="search"?"succeeded":"stopped_without_child",true,0,null);
      const nextStage=INGEST_STAGE_NEXT[current.stage];
      const details=JSON.parse(advanced[0].safe_details) as Record<string,unknown>;
      if(!nextStage||details.nextStage!==nextStage||typeof details.nextKey!=="string"||
        (current.stage==="normalize"&&(details.fromArticleId!==seed.candidateId||details.resolvedArticleId!==articleId)))
        throw Error("france_recovery.advance_event_invalid");
      const next=await getIngestStageJobByIdempotencyKey(ingestDb,details.nextKey);
      if(!next)throw Error("france_recovery.child_missing");
      assertJob(next,nextStage,articleId??seed.candidateId);
      job=next;continue;
    }
    if(!["pending","leased"].includes(current.status))return state(current.status,true);
    if(!input.stageEnabled(current.stage))return state("stage_disabled",true,0,null);
    const pass=await dispatchIngestStagePass({ingestDb,queue:input.queueFor(current.stage),stage:current.stage,
      workerId:input.workerId,limit:1,leaseSeconds:300,now:input.now,jobId:current.id});
    return state(pass.enqueued?"dispatched":current.status,false,pass.enqueued);
  }
  throw Error("france_recovery.lineage_limit");
}
