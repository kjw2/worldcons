import {hasVerifiedSpainPendingBodySnapshot} from "@/lib/ingest/spain-short-source";
import type {P5HealthEvidence} from "./types";
type Row=Record<string,unknown>;
const limit=100;
export const P5_RAW_LIFECYCLE_SQL=`SELECT COUNT(*) AS backlog_count,
 (julianday(?) - julianday(MIN(COALESCE(lifecycle_attention_raised_at, lifecycle_review_changed_at)))) * 86400 AS oldest_review_age,
 (SELECT COUNT(*) FROM article_lifecycle_anomalies_p2 WHERE resolved_at IS NULL) AS unresolved_anomaly_count
 FROM articles WHERE lifecycle_attention_state IN ('active','anomaly') OR lifecycle_review_state='needs_review'`;

// A single bounded snapshot of the same backlog universe as the raw metric.
// Sensitive/full decision text is never returned: only a possible short HJ
// metadata placeholder and its bounded provenance are inspected in-process.
export const P5_OPERATIONAL_LIFECYCLE_SQL=`WITH backlog AS MATERIALIZED (
 SELECT a.id,a.source_key,a.canonical_url,a.original_title,a.original_published_at,a.content_hash,a.fetched_at,
 (julianday(?) - julianday(COALESCE(a.lifecycle_attention_raised_at,a.lifecycle_review_changed_at)))*86400 AS age,
 CASE WHEN a.source_key='es-tribunal-constitucional' AND a.status='metadata_only' AND a.review_state='needs_triage'
 AND a.lifecycle_collection_state='metadata_only' AND a.lifecycle_processing_state='not_ready' AND a.lifecycle_review_state='needs_review'
 AND a.lifecycle_attention_state='active' AND a.lifecycle_attention_code='collection.metadata_only'
 AND a.lifecycle_attention_source='collection' AND a.lifecycle_attention_severity='low' AND a.lifecycle_attention_retryable=1
 AND a.translation_status='not_required' AND a.summary_json IS NULL AND length(a.cleaned_text)<=1000 AND length(a.source_metadata)<=32768
 AND NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)
 AND NOT EXISTS(SELECT 1 FROM article_lifecycle_events_p2 e WHERE e.article_id=a.id AND e.applied=1 AND e.actor_type NOT IN ('ingestion','summary_worker'))
 THEN a.source_metadata END AS wait_metadata,
 CASE WHEN a.source_key='es-tribunal-constitucional' AND a.status='metadata_only' AND length(a.cleaned_text)<=1000 THEN a.cleaned_text END AS wait_text
 FROM articles a WHERE a.lifecycle_attention_state IN ('active','anomaly') OR a.lifecycle_review_state='needs_review' LIMIT 101
 )
 SELECT COUNT(*) AS backlog_count,MAX(age) AS oldest_review_age,
 (SELECT COUNT(*) FROM article_lifecycle_anomalies_p2 WHERE resolved_at IS NULL) AS unresolved_anomaly_count,
 json_group_array(json_object('id',id,'sourceKey',source_key,'url',canonical_url,'title',original_title,
 'date',original_published_at,'hash',content_hash,'fetchedAt',fetched_at,'age',age,'metadata',wait_metadata,
 'text',CASE WHEN wait_metadata IS NOT NULL THEN wait_text END)) AS backlog_details FROM backlog`;
type Lifecycle=P5HealthEvidence["lifecycle"];
function n(value:unknown){return typeof value==="number"&&Number.isFinite(value)?Math.max(0,value):null;}
function record(value:unknown):Row{return value&&typeof value==="object"&&!Array.isArray(value)?value as Row:{};}
function maxAge(values:(number|null)[]){return !values.length?null:values.some(v=>v===null)?null:Math.max(...values as number[]);}
export async function classifyP5Lifecycle(row:Row,now:Date):Promise<Lifecycle|null>{
 const count=Number(row.backlog_count),anomaly=Number(row.unresolved_anomaly_count);
 if(!Number.isSafeInteger(count)||count<0||count>limit||!Number.isSafeInteger(anomaly)||anomaly<0||typeof row.backlog_details!=="string")return null;
 const details:unknown=JSON.parse(row.backlog_details);
 if(!Array.isArray(details)||details.length!==count||new Set(details.map(d=>record(d).id)).size!==count)return null;
 const actionable:(number|null)[]=[],wait:(number|null)[]=[],rechecks:number[]=[];
 for(const d of details){
   const item=record(d),age=n(item.age);let waiting=false;
   if(item.sourceKey==="es-tribunal-constitucional"&&typeof item.metadata==="string"&&typeof item.text==="string"&&typeof item.url==="string"){
     try{
       const m=record(JSON.parse(item.metadata)),proof=record(m.officialHjBodySnapshot),ingestion=record(m.ingestion),review=record(m.review);
       const fetched=Date.parse(String(item.fetchedAt)),delta=(now.getTime()-fetched)/1000;
       waiting=review.reason==="official_source_body_unavailable"&&proof.bodyAvailable===false&&proof.internetRestricted===false&&
         proof.title===item.title&&String(proof.decisionDate)+"T00:00:00.000Z"===item.date&&proof.contentHash===item.hash&&
         typeof ingestion.runId==="string"&&/^ingest-stage:[a-f0-9-]{36}$/u.test(ingestion.runId)&&
         ingestion.crawler==="worldcons-ingest-native-v1"&&ingestion.fetchedAt===item.fetchedAt&&
         Number.isFinite(delta)&&delta>=0&&age!==null&&await hasVerifiedSpainPendingBodySnapshot(m,item.text,item.url,false,m);
       if(waiting)rechecks.push(delta);
     }catch{waiting=false;}
   }
   (waiting?wait:actionable).push(age);
 }
 return {backlogCount:count,oldestReviewAgeSeconds:n(row.oldest_review_age),unresolvedAnomalyCount:anomaly,
   sourceWaiting:{policy:"verified-hj-body-wait-v1",count:wait.length,oldestWaitAgeSeconds:maxAge(wait),
      oldestRecheckAgeSeconds:rechecks.length?Math.max(...rechecks):null,
      actionableCount:actionable.length,oldestActionableReviewAgeSeconds:maxAge(actionable)}};
}
