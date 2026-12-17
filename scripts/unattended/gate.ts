import { slots, publicationOrder } from "../audit-m7-scheduled";

export const staged=["de-bverfg","fr-conseil-constitutionnel","es-tribunal-constitucional"];
export const us="us-scotus";
export const sources=[...staged,us];
export type Row=Record<string,unknown>;
export const dayMs=86400000;
const ms=(x:unknown)=>typeof x==="string"?Date.parse(x):NaN;
export const digest=/^[a-f0-9]{64}$/;
export const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const number=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>=0?Number(x):NaN;

// Operational slots are anchored at 06:00 KST. Match every run, including
// the watchdog and job drains, so a missing success cannot disappear.
export function schedule(start:string,end:string) {
  const ids:string[]=[];
  for(let offset=0;offset<1440;offset++){
    const stamp=new Date(Date.parse(start)+offset*60000).toISOString();
    if(stamp>end)break;
    const add=(kind:string)=>ids.push("m8-"+kind+"-"+stamp.replace(/[:.]/g,"-"));
    if(offset%15===0){add("watchdog");add("admin-job-drain");}
    if(offset%360===30)add("translation-drain");
    if(offset%360===50)add("publication-drain");
    if(offset===0)add("crawler-daily");
    if(offset===270)add("embedding-backfill");
    if(offset===300)add("analytics-retention");
    if(offset===1397)add("admin-health");
  }
  return ids.sort();
}

export type Trail={
  schema:string; start:string; end:string; scope:string[]; complete:boolean;
  inspected:number; reads:number; unknown:string[]; writes:string[];
};
export function controlIssues(t:Trail|undefined,start:string,end:string,ids:string[],reads:readonly string[]=[]) {
  if(!t || t.schema!=="worldcons.audit-trail.v1" || t.start!==start || t.end!==end ||
    !t.complete || !Array.isArray(t.scope) || [...t.scope].sort().join()!==[...ids].sort().join() ||
    !Array.isArray(t.unknown) || !Array.isArray(t.writes) ||
    !(number(t.inspected)===number(t.reads)+t.unknown.length+t.writes.length))return ["audit_coverage_unknown"];
  const receipts=new Set(reads);
  const ambiguous=t.unknown.some(event=>{
    const key=typeof event==="string"?event.split("|")[1]:"";
    return !key || !/^[0-9a-f-]{36}\/[a-f0-9]{16}$/.test(key) || !ids.includes(key.split("/")[0]) || !receipts.delete(key);
  });
  return [...(ambiguous?["audit_ambiguous"]:[]),...(t.writes.length?["external_change"]:[])];
}

export function checkUs(run:Row|undefined,c:Row|undefined,start:string) {
  if(!run || !c || !uuid.test(String(run.id)) || c.sourceKey!==us || run.id!==c.runId || run.source_key!==us ||
    c.status!=="completed" || run.status!=="completed" || c.outcome!=="success" ||
    run.key!=="m8:crawler-daily:"+start || run.outcome!=="success" ||
    run.discovered_count!==c.discoveredCount || run.fetched_count!==c.fetchedCount ||
    run.failed_count!==0 || c.failedCount!==0 || c.uncollectedCount!==0 ||
    !(ms(start)<=ms(run.started_at)&&ms(run.started_at)<=ms(run.finished_at)&&ms(run.finished_at)<ms(start)+dayMs))return false;
  const processed=["insertedCount","refreshedCount","preservedCount","unchangedCount","duplicateCount","provenanceAttachedCount"]
    .reduce((n,k)=>n+number(c[k]),0);
  return processed===number(c.fetchedCount) && processed===number(c.discoveredCount);
}

// Correlate one version, not the article's last publication. No elapsed
// time deduction without evidence of the actual provider wait interval.
export function release(p:Row,jobs:Row[],start:string) {
  const at=ms(p.occurred_at), verified=ms(p.verified_at), embedded=ms(p.embedded_at);
  const id=String(p.article_id), version=String(p.version_id);
  const approved=ms(p.approved_at);
  const confirmed=p.linked===1 && digest.test(String(p.generation_id)) && uuid.test(id) && uuid.test(version) &&
    approved<=at && at<=verified && p.translation_status==="translated" && p.has_summary===1 && p.human!==1;
  const same=jobs.filter(j=>j.article_id===id && j.source_key===p.source_key && j.claimed_by &&
    String(j.claimed_by).startsWith("worldcons-ingest:") && j.confirmed===1);
  const judgment=same.find(j=>j.stage==="public-judgment" &&
    "ingest-stage:"+(p.actor_id==="worldcons-neuris-scheduled-pipeline"?j.next_id:j.id)===p.pipeline_run_id);
  const publish=judgment && same.find(j=>j.stage==="publish" && j.id===judgment.next_id);
  const search=publish && same.find(j=>j.stage==="search" && j.id===publish.next_id);
  const chain=judgment && publish && search ? [judgment,publish,search] : [];
  const order=publicationOrder(p,chain);
  const scotus=p.source_key===us && p.actor_id==="worldcons-scotus-automatic" &&
    p.policy_version==="worldcons.scotus-automatic-publication.v1" && p.human===0 &&
    /^scotus-auto:[0-9a-f]{64}$/.test(String(p.pipeline_run_id)) && p.us_link===1;
  const ordinary=staged.includes(String(p.source_key)) && p.actor_id==="ingest-stage-e2e" &&
    order.evidence==="stage_linked" && chain.every(j=>j.source_version===judgment?.source_version) && digest.test(String(judgment?.source_version));
  const neuris=p.source_key==="de-bverfg" && p.actor_id==="worldcons-neuris-scheduled-pipeline" &&
    p.human===0 && p.policy_version==="worldcons.neuris-operator-publication.v1" &&
    chain.length===3 && chain.every(j=>j.source_version===judgment?.source_version) &&
    judgment?.result_ref===id && publish?.result_ref===id && search?.result_ref==="generation:"+p.generation_id &&
    ms(judgment?.completed_at)<=at && at<=ms(publish?.completed_at) && verified<=ms(search?.completed_at);
  const first=p.from_state===null && Number(p.publication_revision)===1;
  const change=p.from_state==="published" && Number(p.publication_revision)>1 &&
    uuid.test(String(p.from_version_id)) && p.from_version_id!==version;
  const elapsed=verified-ms(start);
  return {id,version,first,change,source:String(p.source_key),at:p.occurred_at,approvedAt:p.approved_at,
    generation:p.generation_id,verifiedAt:p.verified_at,embeddedAt:p.embedded_at,actor:p.actor_id,
    jobs:chain.map(j=>j.id),wallMs:elapsed,embeddingMs:embedded-at,
    ok:confirmed && (first||change) && (ordinary||neuris||scotus) && ms(start)<=at && elapsed<=7200000 &&
      at<=embedded && embedded-at<=900000 && p.vector===1 && p.search===1};
}

export type Report={
  schema:"worldcons.unattended.v1";day:string;observedAt:string;start:string;end:string;
  revision:string;mode:"baseline"|"day";problems:string[];published:ReturnType<typeof release>[];
  lanes:{source:string;observed:number;accounted:number;complete:boolean}[];
};

export function issues(d:Report) {
  const t=slots(d.day);
  const failures=new Set(d.problems);
  if(d.schema!=="worldcons.unattended.v1" || !digest.test(d.revision) ||
     d.start!==t.start || d.end!==t.end || !(ms(d.observedAt)>=ms(d.start)))failures.add("invalid_day");
  if(d.mode==="day" && !(ms(d.observedAt)>=ms(t.end)))failures.add("window_open");
  if(d.lanes.length!==4 || sources.some(s=>d.lanes.filter(x=>x.source===s).length!==1))failures.add("source_set");
  for(const lane of d.lanes)if(!lane.complete || number(lane.observed)!==number(lane.accounted))failures.add("source:"+lane.source);
  const seen=new Set<string>();
  for(const p of d.published) {
    const key=p.id+"/"+p.version;
    if(!p.ok || seen.has(key) || !sources.includes(p.source) || !(ms(t.start)<=ms(p.at)&&ms(p.at)<ms(t.end)))
      failures.add("publication:"+key);
    seen.add(key);
  }
  return [...failures].sort();
}

export function week(baseline:Report,days:Report[]) {
  const problems:string[]=[];
  if(baseline.mode!=="baseline" || issues(baseline).length || !(ms(baseline.observedAt)<ms(baseline.end)))
    problems.push("baseline");
  if(days.length!==7)problems.push("duration");
  const versions=new Set<string>(),first=new Set<string>();
  for(const [i,d] of days.entries()) {
    if(d.mode!=="day" || ms(d.start)!==ms(baseline.end)+i*dayMs || d.revision!==baseline.revision)
      problems.push("continuity:"+d.day);
    for(const issue of issues(d))problems.push(d.day+"/"+issue);
    for(const p of d.published) {
      const key=p.id+"/"+p.version;
      if(versions.has(key)|| (p.first&&first.has(p.id)))problems.push("duplicate:"+key);
      versions.add(key);
      if(p.first&&p.ok)first.add(p.id);
    }
  }
  return {start:baseline.end,end:days.at(-1)?.end,problems,first:first.size,
    result:problems.length?"blocked":first.size?"passed":"awaiting_first_publication"};
}
