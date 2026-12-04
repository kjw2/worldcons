import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import type { SpainResummarySnapshotGuard } from "@/lib/cloudflare/summary/d1-summary-drain";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { SummarySchema, applicableSummaryRiskFlags } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { franceRecord, franceConstitUrlId, franceLegifranceEvidenceMatches, FRANCE_LEGIFRANCE_SOURCE } from "@/lib/ingest/france-legifrance-identity";
import { transitionArticleLifecycleInD1 } from "@/lib/cloudflare/core-write/authority";
import { redriveIngestStageDeadLetter } from "@/lib/cloudflare/ingest-stages/redrive";

const SOURCE=FRANCE_LEGIFRANCE_SOURCE;
const CODE="summary_gateway.legal_evidence_review_required";
const ERROR=CODE+":unsubstantiated_child_claim";
const POLICY="france-enfance-audit-retry-v1";
type Row=Record<string,unknown>;
type Context={coreDb:D1RuntimeDatabase;ingestDb:D1RuntimeDatabase};
export type FranceAuditRetryCommand={schemaVersion:1;mode:"retry-lexical-audit";articleId:string;expectedContentHash:string};
export function parseFranceAuditRetryCommand(value:unknown):FranceAuditRetryCommand|null {
  const v=franceRecord(value);
  if(Object.keys(v).sort().join(",")!=="articleId,expectedContentHash,mode,schemaVersion"||
    v.schemaVersion!==1||v.mode!=="retry-lexical-audit"||
    typeof v.articleId!=="string"||!/^[0-9a-f-]{36}$/i.test(v.articleId)||
    typeof v.expectedContentHash!=="string"||!/^[a-f0-9]{64}$/.test(v.expectedContentHash))return null;
  return {schemaVersion:1,mode:v.mode,articleId:v.articleId,expectedContentHash:v.expectedContentHash};
}
async function rows(db:D1RuntimeDatabase,sql:string,...args:unknown[]){
  const r=await db.prepare(sql).bind(...args).all<Row>();
  if(r.success===false||r.error||!r.results)throw Error("france_audit_retry.read_failed");
  return r.results;
}
const noPublication="NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)";
async function read(ctx:Context,id:string){
  return (await rows(ctx.coreDb,"SELECT a.* FROM articles a WHERE a.id=? AND "+noPublication,id))[0];
}
async function isOfficial(a:Row){
  const m=franceRecord(a.source_metadata);
  return a.source_key===SOURCE&&!!franceConstitUrlId(a.canonical_url)&&
    typeof a.cleaned_text==="string"&&/\benfance\b/i.test(a.cleaned_text)&&
    m.review==null&&(m.reviewHistory==null||Array.isArray(m.reviewHistory)&&m.reviewHistory.length===0)&&
    franceRecord(m.collectionSafety).publishable!==false&&![true,1,"1"].includes(franceRecord(m.catalog).sourceOnly as never)&&
    await franceLegifranceEvidenceMatches({url:String(a.canonical_url),title:String(a.original_title),
      publishedAt:a.original_published_at,text:a.cleaned_text,metadata:m});
}
function machineHold(a:Row){
  return a.lifecycle_collection_state==="source_text_ready"&&a.lifecycle_review_state==="needs_review"&&
    a.lifecycle_attention_state==="active"&&a.lifecycle_attention_source==="processing"&&a.lifecycle_attention_code===CODE;
}
function failed(a:Row){
  return machineHold(a)&&a.lifecycle_processing_state==="ready"&&a.status==="failed_summary"&&a.translation_status==="failed"&&
    a.summary_json==null&&a.review_state==="needs_triage"&&a.error_class===CODE&&franceRecord(a.error_context).message===ERROR;
}
async function history(ctx:Context,id:string,revision:number){
  return rows(ctx.coreDb,"SELECT * FROM article_lifecycle_events_p2 WHERE article_id=? AND applied=1 AND CAST(to_revision AS INTEGER)>=? ORDER BY CAST(to_revision AS INTEGER)",id,revision);
}
function workerEvent(e:Row|undefined,reason:string){
  return !!e&&e.actor_type==="summary_worker"&&e.actor_id==="m8-summary-drain"&&e.reason_code===reason&&e.transition_source==="summary.generate";
}
export interface PreparedFranceAuditRetry {
  articleId:string;constitId:string;decisionDate:string;guard:SpainResummarySnapshotGuard;bodyHash:string;
  revision:number;jobId:string;fencing:string;preparedAt:string;
}
export async function prepareFranceAuditRetry(ctx:Context,cmd:FranceAuditRetryCommand):Promise<PreparedFranceAuditRetry>{
  const a=await read(ctx,cmd.articleId);
  if(!a||!failed(a)||a.content_hash!==cmd.expectedContentHash||!await isOfficial(a))
    throw Error("france_audit_retry.protected_or_changed");
  const revision=Number(a.lifecycle_revision);
  const events=await history(ctx,cmd.articleId,revision-1);
  if(events.length!==2||!workerEvent(events[0],"legacy.summary.started")||events[0].review_state!=="unreviewed"||
    !workerEvent(events[1],"legacy.summary.failed")||events[1].attention_code!==CODE||Number(events[1].to_revision)!==revision)
    throw Error("france_audit_retry.not_machine_origin");
  const jobs=await rows(ctx.ingestDb,"SELECT id,claimed_fencing_token FROM ingest_stage_jobs WHERE article_id=? AND source_key=? AND stage='translate' AND content_hash=? AND status='dead_letter' AND last_error_code='ingest_stage.translate_call_failed' AND last_error_summary=? AND payload_ref LIKE 'stages/ingest-crawl/%' LIMIT 2",cmd.articleId,SOURCE,a.content_hash,ERROR);
  if(jobs.length!==1||jobs[0].claimed_fencing_token==null)throw Error("france_audit_retry.job_not_unique");
  return {articleId:cmd.articleId,constitId:franceConstitUrlId(a.canonical_url)!,decisionDate:String(a.original_published_at).slice(0,10),
    guard:{contentHash:cmd.expectedContentHash,summaryHash:await sha256Canonical(a.summary_json),
      metadataHash:await sha256Canonical(a.source_metadata),updatedAt:String(a.updated_at)},
    revision,bodyHash:await sha256Canonical(a.cleaned_text),jobId:String(jobs[0].id),
    fencing:String(jobs[0].claimed_fencing_token),preparedAt:new Date().toISOString()};
}
export async function applyFranceAuditRetry(ctx:Context,p:PreparedFranceAuditRetry,summarize:(guard:SpainResummarySnapshotGuard)=>Promise<unknown>){
  const {articleId,guard}=p;
  const same=async(a:Row|undefined)=>!!a&&a.content_hash===guard.contentHash&&
    await sha256Canonical(a.source_metadata)===guard.metadataHash&&await sha256Canonical(a.cleaned_text)===p.bodyHash&&await isOfficial(a);
  let a=await read(ctx,articleId);
  if(!a||!failed(a)||a.updated_at!==guard.updatedAt||Number(a.lifecycle_revision)!==p.revision||!await same(a))
    throw Error("france_audit_retry.snapshot_changed");
  try {await summarize(guard);}catch{/* read durable result, never issue a second paid request on ambiguous RPC */}
  a=await read(ctx,articleId);
  if(!a||!await same(a)||!machineHold(a)||Number(a.lifecycle_revision)!==p.revision+2||
    a.status!=="summarized"||a.translation_status!=="translated"||a.translation_provider!=="cloudflare-ai-gateway"||
    a.review_state!=="summarized"||a.lifecycle_processing_state!=="complete"||a.error_class!=null)
    return {state:"summary_not_verified",articleId,redrive:null};
  const events=await history(ctx,articleId,p.revision+1);
  if(events.length!==2||!workerEvent(events[0],"legacy.summary.started")||!workerEvent(events[1],"legacy.summary.completed")||
    events.some(e=>e.review_state!=="needs_review"||e.attention_code!==CODE))throw Error("france_audit_retry.lifecycle_changed");
  const summary=SummarySchema.safeParse(franceRecord(a.summary_json));
  if(!summary.success||summary.data.aiMetadata?.provider!=="cloudflare-ai-gateway"||
    !(Date.parse(summary.data.aiMetadata?.generatedAt??"")>=Date.parse(p.preparedAt))||
    applicableSummaryRiskFlags(SOURCE,summary.data.riskFlags).length||
    auditLegalEvidence({sourceKey:SOURCE,originalTitle:String(a.original_title),cleanedText:String(a.cleaned_text)},summary.data).status!=="pass")
    return {state:"fresh_summary_audit_failed",articleId,redrive:null};
  const meta={...franceRecord(a.source_metadata),summaryAuditRecheck:{policy:POLICY,priorFinding:"unsubstantiated_child_claim",
    sourceHash:guard.contentHash,newSummaryHash:await sha256Canonical(a.summary_json),verifiedAt:new Date().toISOString(),humanApproval:false}};
  const result=await transitionArticleLifecycleInD1(ctx.coreDb,{
    articleId,expectedRevision:Number(a.lifecycle_revision),idempotencyKey:POLICY+":"+articleId+":"+guard.contentHash,
    actorType:"ingestion",actorId:POLICY,source:"backfill.reconcile",reasonCode:"france_enfance_audit_reverified",
    reviewState:"unreviewed",attention:{operation:"clear",resolvesCodes:[CODE]},
  },[
    ctx.coreDb.prepare("SELECT CASE WHEN EXISTS(SELECT 1 FROM articles a WHERE a.id=? AND a.content_hash=? AND a.source_metadata IS ? AND a.cleaned_text IS ? AND a.summary_json IS ? AND a.updated_at=? AND CAST(a.lifecycle_revision AS INTEGER)=? AND a.status='summarized' AND a.review_state='summarized' AND a.lifecycle_review_state='needs_review' AND a.lifecycle_attention_state='active' AND a.lifecycle_attention_code=? AND "+noPublication+") THEN 1 ELSE json('france_audit_retry_stale') END assertion")
      .bind(articleId,guard.contentHash,a.source_metadata,a.cleaned_text,a.summary_json,a.updated_at,Number(a.lifecycle_revision),CODE),
    ctx.coreDb.prepare("UPDATE articles SET source_metadata=?,updated_at=? WHERE id=? AND source_metadata IS ?")
      .bind(JSON.stringify(meta),new Date().toISOString(),articleId,a.source_metadata),
  ]);
  if(!result.ok)throw Error("france_audit_retry.release_failed:"+result.error.code);
  const saved=await read(ctx,articleId);
  if(!saved||saved.lifecycle_review_state!=="unreviewed"||saved.lifecycle_attention_state!=="clear"||
    saved.summary_json!==a.summary_json||saved.content_hash!==guard.contentHash||franceRecord(saved.source_metadata).summaryAuditRecheck==null)
    throw Error("france_audit_retry.release_not_verified");
  const jobs=await rows(ctx.ingestDb,"SELECT * FROM ingest_stage_jobs WHERE id=? AND article_id=? AND source_key=? AND stage='translate' AND content_hash=? AND status='dead_letter' AND last_error_summary=?",p.jobId,articleId,SOURCE,guard.contentHash,ERROR);
  if(jobs.length!==1||String(jobs[0].claimed_fencing_token)!==p.fencing)throw Error("france_audit_retry.job_changed");
  const redrive=await redriveIngestStageDeadLetter(ctx.ingestDb,{jobId:p.jobId,stage:"translate",expectedFencingToken:p.fencing,
    operatorId:"operator:cloudflare-iam-france-recovery",reason:"French enfance evidence matcher corrected; fresh Gateway summary passed on the same verified source",
    now:new Date().toISOString()});
  return {state:"summary_verified",articleId,redrive:redrive.outcome};
}
