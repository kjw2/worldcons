import { createHash } from "node:crypto";
import type { Client } from "./cloudflare";
import { schedule, checkUs, release, staged, us, type Row } from "./gate";
import { readWatchdogDiscovery, discoverySuccessful, watchdogRows } from "../../lib/ops/watchdog-staged";
import { readStageCohort } from "../../lib/ops/stage-cohort";
import { readStageExceptionRegister, readStageFailureReview, readStageReceipts } from "../../lib/ops/stage-evidence";
import { slots } from "../audit-m7-scheduled";

export const hash=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const rows=watchdogRows<Row>;
const same=(a:string[],b:string[])=>a.length===new Set(a).size && b.length===new Set(b).size && hash([...a].sort())===hash([...b].sort());
export async function deployment(c:Client) {
  const versions=[];
  for(const name of ["worldcons","worldcons-ingest"]) {
    const path="/workers/scripts/"+name;
    const {result:{deployments:[head]}}=await c.request<{deployments:{id:string;created_on:string;
      versions:{version_id:string;percentage:number}[]}[]}>(path+"/deployments");
    if(head.versions.length!==1 || head.versions[0].percentage!==100)throw Error("audit.split_deployment");
    const {result:config}=await c.request<{bindings:Row[];compatibility_date:string;compatibility_flags:string[]}>(path+"/settings");
    const bindings=config.bindings.map(b=>Object.fromEntries(Object.entries(b).sort(([a],[b])=>a.localeCompare(b))))
      .sort((a,b)=>String(a.name).localeCompare(String(b.name)));
    const reference=bindings.find(x=>x.name==="WORLDCONS_E2E_DEPLOYMENT_REF")?.text;
    versions.push({name,id:head.versions[0].version_id,at:head.created_on,deploy:head.id,
      config:hash([config.compatibility_date,config.compatibility_flags,bindings]),reference});
  }
  return versions;
}

type Instance={status:string;success:boolean;start:string;end:string;versionId:string;trigger:{source:string};
  params:{kind:string;trigger:string;scheduledFor:string;idempotencyKey:string};
  steps:{type:string;name:string;success:boolean;attempts?:unknown[]}[];
  output:{available?:boolean;hardViolationKeys?:string[];sourceConfigValid?:boolean;effectiveSources?:string[];crawlers?:Row[]}};
export async function workflows(c:Client,day:string,at:string,baseline:boolean,problems:string[]) {
  const t=slots(day);
  const required=[["crawler-daily",t.start],["admin-health",baseline?t.health:t.nextHealth]];
  const embedding=new Date(Date.parse(t.start)+270*60000).toISOString();
  if(!baseline || at>=embedding)required.push(["embedding-backfill",embedding]);
  const flows=[];
  let crawler:Row|undefined;
  for(const [kind,stamp] of required) {
    const ops=await rows(c.db.ops,`SELECT instance_id,scheduled_at,status,completed_at FROM ops_native_workflow_runs_v1
      WHERE kind=? AND scheduled_at=? LIMIT 2`,kind,stamp);
    const id="m8-"+kind+"-"+stamp.replace(/[:.]/g,"-");
    if(ops.length!==1||ops[0].status!=="success"||ops[0].instance_id!==id) {
      problems.push("ops:"+kind);continue;
    }
    const {result:w}=await c.request<Instance>("/workflows/worldcons-async-v1/instances/"+id);
    const ok=w.status==="complete" && w.success===true && w.trigger?.source==="binding" &&
      w.params?.trigger==="cron" && w.params.kind===kind && w.params.scheduledFor===stamp &&
      w.params.idempotencyKey==="m8:"+kind+":"+stamp && !!w.versionId &&
      Date.parse(w.start)>=Date.parse(stamp) && Date.parse(w.start)<=Date.parse(String(ops[0].completed_at)) &&
      Date.parse(w.end)>=Date.parse(String(ops[0].completed_at)) && Date.parse(w.end)<=Date.parse(at);
    if(!ok)problems.push("workflow:"+kind);
    if(kind==="admin-health" && (w.output.available!==true || w.output.hardViolationKeys?.length!==0))problems.push("health");
    if(kind==="crawler-daily" && ok && w.output.sourceConfigValid && w.output.effectiveSources?.join()===us &&
      w.output.crawlers?.length===1) crawler=w.output.crawlers[0];
    flows.push({kind,id,version:w.versionId,start:w.start,end:w.end,opsEnd:ops[0].completed_at,ok,
      retries:w.steps.filter(s=>(s.attempts?.length??0)>1 || s.type==="sleep" || s.name?.includes("scotus"))
        .map(s=>({name:s.name,type:s.type,attempts:s.attempts?.length,ok:s.success}))});
  }
  return {flows,crawler};
}

export async function inventory(c:Client,problems:string[]) {
  const query=`SELECT p.article_id,p.version_id FROM article_publications_p3 p JOIN article_content_versions_p3 v
    ON p.version_id=v.id AND p.article_id=v.article_id WHERE p.state='published' ORDER BY p.article_id LIMIT 10001`;
  const published=await rows(c.db.core,query);
  const docs=await rows(c.db.search,"SELECT article_id FROM search_documents WHERE publication_state='published' ORDER BY article_id LIMIT 10001");
  const fts=await rows(c.db.search,"SELECT article_id FROM search_fts ORDER BY article_id LIMIT 10001");
  const vec:string[]=[];
  let cursor="";
  for(let i=0;i<20;i++) {
    const {result:page}=await c.request<{vectors:{id:string}[];isTruncated:boolean;totalCount:number;nextCursor?:string}>(
      "/vectorize/v2/indexes/worldcons-search/list?count=1000"+(cursor?"&cursor="+encodeURIComponent(cursor):""));
    vec.push(...page.vectors.map(v=>v.id));
    if(page.isTruncated===false && page.totalCount===vec.length)break;
    if(!page.nextCursor||cursor===page.nextCursor||i===19)throw Error("audit.vector_cursor");
    cursor=page.nextCursor;
  }
  const ids=published.map(x=>String(x.article_id));
  const valid=ids.length>0 && ids.length<=10000 && [docs,fts].every(list=>same(ids,list.map(x=>String(x.article_id)))) &&
    same(ids,vec) && hash(published)===hash(await rows(c.db.core,query));
  if(!valid)problems.push("index_mismatch");
  return {published:ids.length,documents:docs.length,fts:fts.length,vectors:vec.length,valid,versionsHash:hash(published)};
}

export async function lanes(c:Client,start:string,end:string,at:string,usRun:Row|undefined,problems:string[]) {
  const {db}=c, register=await readStageExceptionRegister(db,at);
  const {reviewed,summary}=await readStageFailureReview(db,at);
  if(hash(summary)!==hash(register.summary) || register.requiresAttention)problems.push("exceptions");
  const result=[];
  for(const source of staged) {
    const matches=await readWatchdogDiscovery(db.ingest,source,start,end);
    const d=matches[0];
    if(matches.length!==1 || !discoverySuccessful(d,end) || d.created_at!==start) {
      result.push({source,observed:d?.observed_count??-1,accounted:0,complete:false});continue;
    }
    const details=await readStageCohort(db,d,at,reviewed);
    const items=await rows(db.ingest,`SELECT candidate_id,snapshot_hash,status,existing_article_id,crawl_job_id
      FROM ingest_discovery_items_v1 WHERE job_id=? ORDER BY candidate_id LIMIT 129`,d.job_id);
    const covered=items.filter(x=>x.status==="covered_existing");
    const owners=covered.map(x=>x.existing_article_id);
    const found=owners.length?await rows(db.core,`SELECT id FROM articles WHERE source_key=? AND id IN
      (SELECT value FROM json_each(?))`,source,JSON.stringify(owners)):[];
    const accounted=details.covered+details.existingOwner+details.awaitingSource+details.trackedTerminals+(details.currentSearch??0);
    const complete=details.status==="complete" && d.scan_status==="reserved" && d.observed_count===accounted &&
      items.length===new Set(items.map(i=>i.candidate_id)).size && covered.every(x=>found.some(r=>r.id===x.existing_article_id));
    result.push({source,observed:d.observed_count??-1,accounted,complete,discovery:d.job_id,attempts:d.attempt_count,
      details,items});
  }
  const runs=await rows(db.ingest,`SELECT id,source_key,started_at,finished_at,status,discovered_count,fetched_count,failed_count,
    json_extract(metadata,'$.idempotencyKey') key,json_extract(metadata,'$.outcome') outcome,json_extract(metadata,'$.receipts') receipts FROM ingestion_runs
    WHERE source_key=? AND started_at>=? AND started_at<=? LIMIT 3`,us,start,end);
  const run=runs[0];
  const proof: {articleId:string|null;contentHash:string;outcome:string}[]|null=run?.receipts?JSON.parse(String(run.receipts)):null;
  const own=run?await rows(db.core,`SELECT a.id,a.content_hash,p.state,p.version_id,a.lifecycle_review_state review
    FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id
    WHERE a.source_key=? AND ${proof?"a.id IN (SELECT value FROM json_each(?))":"json_extract(a.source_metadata,'$.ingestion.runId')=?"}
    ORDER BY a.id LIMIT 129`,us,proof?JSON.stringify(proof.map(x=>x.articleId)):run.id):[];
  const resolved=own.filter(x=>x.state==="published" || (!x.state && x.review==="closed_private"));
  const accounted=proof?proof.filter(p=>resolved.some(x=>x.id===p.articleId && x.content_hash===p.contentHash)).length:resolved.length;
  const proofOk=!proof || (proof.length===run.discovered_count &&
    ["inserted","refreshed","preserved","unchanged","duplicate","provenance_attached"].every(o=>
      proof.filter(x=>x.outcome===o).length===usRun?.[(o==="provenance_attached"?"provenanceAttached":o)+"Count"]));
  result.push({source:us,observed:Number(run?.discovered_count??-1),accounted,complete:runs.length===1 && proofOk &&
    checkUs(run,usRun,start) && accounted===run.discovered_count && own.length<=128,run,items:own});
  return {lanes:result,register,usRunId:run?.id,usOwners:proof?.map(x=>x.articleId)??[]};
}

export async function publications(c:Client,start:string,end:string,usRunId:unknown,usOwners:(string|null)[]) {
  const {db}=c;
  const releases=await rows(db.core,`SELECT p.article_id,p.to_version_id version_id,p.from_version_id,p.from_state,p.publication_revision,
    p.actor_id,p.occurred_at,a.source_key,a.translation_status,v.summary_json IS NOT NULL has_summary,
    b.policy_version,b.created_at approved_at,b.evidence_ref,b.pipeline_run_id,b.source_content_hash,
    json_extract(b.evidence_document,'$.humanApproval') human,g.generation_id,e.verified_at,r.verified_at embedded_at,
    ((json_extract(a.source_metadata,'$.ingestion.runId')=? OR a.id IN (SELECT value FROM json_each(?)))
      AND a.source_key='us-scotus') us_link,
    (e.result='completed_verified' AND g.source_key=a.source_key AND g.expected_publication_state='published'
      AND g.expected_version_id=p.to_version_id AND g.expected_publication_id=p.publication_id
      AND g.expected_publication_revision=CAST(p.publication_revision AS INTEGER)
      AND json_extract(e.evidence_document,'$.approvalKey')=b.approval_key
      AND json_extract(e.evidence_document,'$.generationId')=g.generation_id) linked
    FROM article_publication_history_p3 p JOIN articles a ON a.id=p.article_id
    LEFT JOIN article_content_versions_p3 v ON v.id=p.to_version_id AND v.article_id=p.article_id
    LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=p.article_id
    LEFT JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.article_id=p.article_id
    LEFT JOIN e2e_approval_evidence_v1 b ON b.approval_key=g.approval_key AND b.article_id=p.article_id
    LEFT JOIN e2e_verification_evidence_v1 e ON e.generation_id=g.generation_id
    LEFT JOIN published_embedding_repairs_v1 r ON r.article_id=p.article_id AND r.version_id=p.to_version_id
    WHERE p.occurred_at>=? AND p.occurred_at<=? AND p.to_state='published' ORDER BY p.occurred_at LIMIT 101`,
    usRunId??null,JSON.stringify(usOwners),start,end);
  if(!releases.length)return [];
  const ids=releases.map(p=>String(p.article_id));
  const jobs=await rows(db.ingest,`SELECT j.id,j.claimed_by,j.source_version,j.article_id,j.stage,j.source_key,j.completed_at,j.result_ref,n.id next_id,
    (j.status='succeeded' AND j.completed_at=j.updated_at AND j.lease_expires_at IS NULL
      AND j.claimed_fencing_token=CAST(j.attempt_count AS TEXT) AND j.attempt_count>0 AND e.job_id=j.id
      AND e.stage=j.stage AND e.fencing_token=j.claimed_fencing_token AND e.occurred_at=j.completed_at
      AND e.event_type='job_succeeded') confirmed
    FROM ingest_stage_jobs j LEFT JOIN ingest_stage_job_events e ON e.id='job-succeeded:'||j.id||':'||j.claimed_fencing_token
    LEFT JOIN ingest_stage_job_events v ON v.id='job-advanced:'||j.id||':'||j.claimed_fencing_token AND v.job_id=j.id
      AND v.stage=j.stage AND v.fencing_token=j.claimed_fencing_token AND v.event_type='job_stage_advanced' AND v.occurred_at=j.completed_at
    LEFT JOIN ingest_stage_jobs n ON n.idempotency_key=json_extract(v.safe_details,'$.nextKey')
      AND n.stage=json_extract(v.safe_details,'$.nextStage') AND n.created_at<=j.completed_at
    WHERE j.article_id IN (SELECT value FROM json_each(?))
      AND j.stage IN ('public-judgment','publish','search') AND j.completed_at>=? AND j.completed_at<=? LIMIT 401`,JSON.stringify(ids),start,end);
  if(releases.length>100||jobs.length>400)throw Error("audit.release_overflow");
  const receipts=await readStageReceipts(db,ids,end);
  const vectors=new Map<string,string>();
  for(let i=0;i<ids.length;i+=20) {
    const {result}=await c.request<{id:string;metadata:{articleVersionId:string}}[]>(
      "/vectorize/v2/indexes/worldcons-search/get_by_ids",{ids:ids.slice(i,i+20)});
    for(const v of result)vectors.set(v.id,v.metadata?.articleVersionId);
  }
  return releases.map(p=>{
    const receipt=receipts.get(String(p.article_id));
    return release({...p,vector:Number(vectors.get(String(p.article_id))===p.version_id),
      search:Number(receipt?.generation_id===p.generation_id && receipt?.expected_version_id===p.version_id)},jobs,start);
  });
}

async function workflowInventory(c:Client,start:string,end:string,problems:string[]) {
  const expected=schedule(start,end);
  const ops=await rows(c.db.ops,`SELECT instance_id id,kind,scheduled_at,status FROM ops_native_workflow_runs_v1
    WHERE scheduled_at BETWEEN ? AND ? ORDER BY instance_id LIMIT 301`,start,end);
  const instances:Row[]=[];
  // Offset pages can repeat or skip instances even for a closed day.
  // Each fixed six-hour window has at most 53 normal runs. Fail closed
  // on overflow, an incomplete list, duplicates or unknown triggers.
  for(let from=Date.parse(start);from<=Date.parse(end);from+=21600000){
    const to=Math.min(from+21600000-1,Date.parse(end));
    const response=await c.request<Row[]>("/workflows/worldcons-async-v1/instances?"+
      new URLSearchParams({date_start:new Date(from).toISOString(),date_end:new Date(to).toISOString(),per_page:"100"}));
    if(response.result.length!==response.result_info?.total_count || response.result.length>=100)
      throw Error("audit.workflow_inventory");
    instances.push(...response.result);
  }
  const completed=instances.filter(x=>x.status==="complete" && x.trigger_source==="binding" && x.version_id).map(x=>String(x.id));
  const confirmed=ops.filter(x=>x.status==="success" && x.id==="m8-"+x.kind+"-"+String(x.scheduled_at).replace(/[:.]/g,"-")).map(x=>String(x.id));
  const versions=[...new Set(instances.map(x=>x.version_id))];
  if(!same(expected,completed)||!same(expected,confirmed)||instances.length!==expected.length||ops.length!==expected.length||versions.length!==1)
    problems.push("schedule_incomplete");
  return {expected:expected.length,matched:expected.filter(id=>confirmed.includes(id)&&completed.includes(id)).length,
    versions,unmatched:expected.filter(id=>!confirmed.includes(id)||!completed.includes(id)),
    unexpected:instances.map(x=>x.id).filter(x=>!expected.includes(String(x))),runIds:confirmed};
}

export async function operations(c:Client,start:string,end:string,problems:string[]) {
  const {db}=c;
  const scheduleEvidence=await workflowInventory(c,start,end,problems);
  const range=[start,end];
  const commands=await rows(db.ops,`SELECT 'command' kind,id FROM admin_commands WHERE created_at BETWEEN ? AND ?
    UNION ALL SELECT 'run',id FROM admin_command_runs WHERE started_at BETWEEN ? AND ?
    UNION ALL SELECT 'edit',id FROM admin_article_edit_history WHERE edited_at BETWEEN ? AND ?
    UNION ALL SELECT 'audit',id FROM admin_audit_logs WHERE occurred_at BETWEEN ? AND ?
      AND result NOT IN ('denied','failed') LIMIT 101`,...range,...range,...range,...range);
  const writes=await rows(db.core,`SELECT 'ledger' kind,id FROM article_audit_ledger_p3 WHERE occurred_at BETWEEN ? AND ?
    AND (actor_type IN ('human','import') OR actor_id IS NULL OR actor_id NOT IN
      ('ingest-stage-e2e','worldcons-neuris-scheduled-pipeline','worldcons-scotus-automatic','cloudflare-ai-gateway','summary-worker'))
    UNION ALL SELECT 'verification',id FROM e2e_verification_redrive_v1 WHERE created_at BETWEEN ? AND ? LIMIT 101`,
    ...range,...range);
  const redrives=await rows(db.ingest,`SELECT id,stage,job_id,outcome,created_at,operator_id IN
    ('discovery-reservation:transient-crawl','discovery-reservation:downstream-resume') automated
    FROM ingest_stage_redrive_records WHERE created_at BETWEEN ? AND ?
    UNION ALL SELECT id,'canary',job_id,outcome,created_at,0 FROM ingest_stage_canary_records_v1
    WHERE created_at BETWEEN ? AND ? LIMIT 101`,...range,...range);
  const jobs=await rows(db.ingest,`SELECT j.id,j.stage,j.status,j.source_key,j.attempt_count,j.created_at,j.completed_at,
    j.last_error_code,j.claimed_by LIKE 'worldcons-ingest:%' scheduled,
    (SELECT count(*) FROM ingest_stage_job_events e WHERE e.job_id=j.id AND e.event_type='job_leased') leases,
    (SELECT min(e.occurred_at) FROM ingest_stage_job_events e WHERE e.job_id=j.id AND e.event_type='job_retry_scheduled') retry_at,
    (SELECT max(e.occurred_at) FROM ingest_stage_job_events e WHERE e.job_id=j.id AND e.event_type='job_leased') last_lease,
    (SELECT count(*) FROM ingest_stage_job_events e WHERE e.job_id=j.id AND e.event_type='job_succeeded'
      AND e.occurred_at=j.completed_at AND e.fencing_token=j.claimed_fencing_token) successes
    FROM ingest_stage_jobs j WHERE (j.created_at BETWEEN ? AND ? OR j.updated_at BETWEEN ? AND ?
      OR (j.created_at<=? AND j.status IN ('pending','leased','failed')))
    ORDER BY j.created_at,j.id LIMIT 1001`,...range,...range,end);
  const exceptions=jobs.filter(j=>j.status!=="succeeded" || j.scheduled!==1 || j.successes!==1 ||
    j.leases!==j.attempt_count || !(Date.parse(String(j.completed_at))<=Date.parse(end)));
  const alerts=await rows(db.ops,`SELECT id,created_at,event_type,severity FROM admin_ops_events
    WHERE created_at BETWEEN ? AND ? AND severity='critical' ORDER BY created_at LIMIT 101`,...range);
  const failed=await rows(db.ops,`SELECT instance_id,kind,status FROM ops_native_workflow_runs_v1
    WHERE scheduled_at BETWEEN ? AND ? AND status<>'success' LIMIT 101`,...range);
  if(commands.length||writes.length||redrives.some(x=>x.automated!==1))problems.push("intervention_or_unattributed");
  if(jobs.length>1000||redrives.length>100)problems.push("inventory_limit");
  if(exceptions.length)problems.push("stage_evidence");
  if(alerts.length)problems.push("critical_history");
  if(failed.length)problems.push("workflow_unsettled");
  return {scheduleEvidence,commands,writes,redrives,alerts,failed,attempts:jobs.length,exceptions,
    retries:jobs.filter(j=>Number(j.attempt_count)>1),jobsHash:hash(jobs)};
}
