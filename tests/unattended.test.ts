import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { replacedSearch } from "../lib/ops/stage-reviewed-links";
import { OFFICIAL_DATE_ONLY_POLICY } from "../lib/cloudflare/e2e/contracts";
import assert from "node:assert/strict";
import { slots } from "../scripts/audit-m7-scheduled";
import { schedule, checkUs, controlIssues, issues, release, sources, us, week, type Report } from "../scripts/unattended/gate";

const id="aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", v="bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const gen="a".repeat(64), start="2026-12-16T21:00:00.000Z";
const at=(minutes:number)=>new Date(Date.parse(start)+minutes*60000).toISOString();
const p={article_id:id,source_key:us,version_id:v,occurred_at:at(10),approved_at:at(9),verified_at:at(11),
  embedded_at:at(25),actor_id:"worldcons-scotus-automatic",human:0,translation_status:"translated",
  policy_version:"worldcons.scotus-automatic-publication.v1",pipeline_run_id:"scotus-auto:"+gen,
  from_state:null,publication_revision:"1",linked:1,has_summary:1,generation_id:gen,us_link:1,search:1,vector:1};

test("US zero day needs matching successful scheduled results and the correct run",()=>{
  const run={id,source_key:us,status:"completed",key:"m8:crawler-daily:"+start,outcome:"success",
    discovered_count:0,fetched_count:0,failed_count:0,started_at:start,finished_at:at(1)};
  const result={sourceKey:us,runId:id,status:"completed",outcome:"success",discoveredCount:0,fetchedCount:0,failedCount:0,
    insertedCount:0,refreshedCount:0,preservedCount:0,unchangedCount:0,duplicateCount:0,provenanceAttachedCount:0,uncollectedCount:0};
  assert.ok(checkUs(run,result,start));
  for(const bad of [{runId:v},{uncollectedCount:1},{failedCount:1},{duplicateCount:1},{outcome:"error"}])
    assert.ok(!checkUs(run,{...result,...bad},start));
  assert.ok(!checkUs({...run,key:"manual"},result,start));
  assert.ok(!checkUs(run,undefined,start));
});

test("US release must be approved at publication with actual current search and vector in time",()=>{
  assert.ok(release(p,[],start).ok);
  for(const bad of [{us_link:0},{vector:0},{search:0},{actor_id:"manual"},{human:1},{linked:0},{approved_at:at(11)},
    {verified_at:at(121)},{embedded_at:at(25.01)},{from_state:"published"},{from_state:"withdrawn"}])
    assert.ok(!release({...p,...bad},[],start).ok);
});

test("correction follows its own fenced chain, not another generation",()=>{
  const source_key=sources[1];
  const row={...p,source_key,actor_id:"ingest-stage-e2e",pipeline_run_id:"ingest-stage:judge",evidence_ref:"proof",
    from_state:"published",from_version_id:id,publication_revision:2};
  const j={article_id:id,source_key,claimed_by:"worldcons-ingest:cron",confirmed:1,source_version:gen};
  const jobs=[{...j,id:"judge",stage:"public-judgment",completed_at:at(9),result_ref:"proof",next_id:"publish"},
    {...j,id:"publish",stage:"publish",completed_at:at(10),result_ref:"generation:"+gen,next_id:"search"},
    {...j,id:"search",stage:"search",completed_at:at(12),result_ref:"generation:"+gen}];
  const got=release(row,jobs,start);
  assert.ok(got.ok&&got.change&&!got.first);
  for(const bad of [{source_version:"b".repeat(64)},{confirmed:0},{result_ref:"other"},{claimed_by:"operator"}])
    assert.ok(!release(row,[jobs[0],jobs[1],{...jobs[2],...bad}],start).ok);
  assert.ok(!release({...row,from_version_id:v},jobs,start).ok);
  const neu={...row,source_key:sources[0],actor_id:"worldcons-neuris-scheduled-pipeline",
    pipeline_run_id:"ingest-stage:publish",policy_version:"worldcons.neuris-operator-publication.v1"};
  const chain=jobs.map(x=>({...x,source_key:sources[0],source_version:"neuris-auto-v1:"+id,result_ref:x.stage==="search"?x.result_ref:id}));
  assert.ok(release(neu,chain,start).ok);
  assert.ok(!release(neu,[chain[1],chain[2]],start).ok);
});

test("missing pages, opaque D1 responses, scope changes and direct writes all block",()=>{
  const trail={schema:"worldcons.audit-trail.v1",start,end:at(10),scope:["a"],complete:true,inspected:1,reads:1,unknown:[],writes:[]};
  assert.deepEqual(controlIssues(trail,start,at(10),["a"]),[]);
  for(const bad of [{complete:false},{end:start},{scope:[]},{unknown:["x"]},{writes:["x"]}])
    assert.ok(controlIssues({...trail,...bad},start,at(10),["a"]).length);
  assert.ok(controlIssues(undefined,start,at(10),["a"]).length);
  const ray=id+"/0000111122223333";
  const unknown={...trail,scope:[id],reads:0,unknown:["event|"+ray]};
  assert.deepEqual(controlIssues(unknown,start,at(10),[id],[ray]),[]);
  assert.ok(controlIssues(unknown,start,at(10),[id],[v+"/"+ray.split("/")[1]]).length);
  assert.ok(controlIssues({...unknown,unknown:[],writes:["event|"+ray]},start,at(10),[id],[ray]).length);
});

test("all 204 production slots fall inside one half-open KST day",()=>{
  const ids=schedule(start,at(1440));
  assert.equal(ids.length,204);
  assert.equal(new Set(ids).size,204);
  assert.ok(ids.includes("m8-admin-health-2026-12-17T20-17-00-000Z"));
  assert.ok(ids.includes("m8-embedding-backfill-2026-12-17T01-30-00-000Z"));
  assert.equal(schedule(start,at(14)).length,3);
});

function sample(i:number):Report {
  const day=at((i-1)*1440+540).slice(0,10);
  const t=slots(day);
  return {schema:"worldcons.unattended.v1",mode:i?"day":"baseline",day,start:t.start,end:t.end,
    revision:gen,observedAt:i?t.end:at(-5),problems:[],published:i===1?[release(p,[],start)]:[],
    lanes:sources.map(source=>({source,observed:1,accounted:1,complete:true}))};
}
test("only seven closed consecutive days on the pinned release count",()=>{
  const baseline=sample(0),days=Array.from({length:7},(_,i)=>sample(i+1));
  assert.equal(week(baseline,days).result,"passed");
  assert.equal(week(baseline,days.map(d=>({...d,published:[]}))).result,"awaiting_first_publication");
  for(const bad of [{revision:"b".repeat(64)},{problems:["critical"]},{observedAt:start},{lanes:[]},
    {lanes:days[0].lanes.map(l=>({...l,accounted:2}))},{published:[...days[0].published,...days[0].published]}])
    assert.equal(week(baseline,[{...days[0],...bad},...days.slice(1)]).result,"blocked");
  assert.equal(week(baseline,days.slice(0,6)).result,"blocked");
  assert.equal(week(baseline,[days[0],...days.slice(0,6)]).result,"blocked");
  assert.equal(week({...baseline,observedAt:start},days).result,"blocked");
  assert.ok(issues({...days[0],observedAt:at(1439)}).length);
});

test("only a proven direct date-only replacement explains an older successful Spanish search",async t=>{
  const d=new DatabaseSync(":memory:");
  t.after(()=>d.close());
  d.exec(`CREATE TABLE e2e_generations_v1(generation_id,article_id,source_key,expected_publication_state,
    expected_publication_id,expected_publication_revision,generation_seq,policy_version,expected_version_id,approval_key,created_at);
    CREATE TABLE e2e_verification_evidence_v1(generation_id,result,verified_at);
    CREATE TABLE e2e_generation_heads_v1(article_id,generation_id,generation_seq);
    CREATE TABLE e2e_approval_evidence_v1(approval_key,article_id,policy_version,evidence_document,created_at);
    CREATE TABLE article_content_versions_p3(id,article_id,parent_version_id,source_key,source_metadata,
      canonical_url,original_published_at,cleaned_text,summary_json,korean_title);
    INSERT INTO e2e_generations_v1 VALUES ('g1','a','es-tribunal-constitucional','published','p',31,1,'old','v1','key1','2026-10-01'),
      ('g2','a','es-tribunal-constitucional','published','p',32,2,'${OFFICIAL_DATE_ONLY_POLICY}','v2','key2','2026-11-01');
    INSERT INTO e2e_verification_evidence_v1 VALUES ('g1','completed_verified','2026-10-02');
    INSERT INTO e2e_generation_heads_v1 VALUES ('a','g2',2);
    INSERT INTO article_content_versions_p3 VALUES
      ('v1','a',NULL,'es-tribunal-constitucional','{}','https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/12',NULL,'text','{}','title'),
      ('v2','a','v1','es-tribunal-constitucional','{}','https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/12','2026-07-07','text','{}','title');`);
  d.prepare("INSERT INTO e2e_approval_evidence_v1 VALUES (?,?,?,?,'2026-10-31')").run("key2","a",OFFICIAL_DATE_ONLY_POLICY,JSON.stringify({
    schema:"worldcons.official-date-only-approval.v1",authorizationBasis:"managed_generation",previousApprovalKey:"key1",
    previousGenerationId:"g1",previousVersionId:"v1",hjId:12,correctedOriginalPublishedAt:"2026-07-07",
    checks:{dateOnlyChange:true,officialDateMatches:true}}));
  const db={prepare(sql:string){let args:unknown[]=[];return {bind(...a:unknown[]){args=a;return this;},
    async all<T>(){return {success:true,results:d.prepare(sql).all(...args as string[]) as T[]};}};}};
  const check=()=>replacedSearch(db,[{step:{id:"job",article_id:"a",created_at:"2026-10-01",completed_at:"2026-10-03",
    fence:"1",confirmed:1,result_generation:"g1",result_ref:"generation:g1",job_key:"j"},
    receipt:{generation_id:"g2",article_id:"a",source_key:"es-tribunal-constitucional",result:"completed_verified",
      policy_version:OFFICIAL_DATE_ONLY_POLICY}}],Date.parse(start));
  assert.ok((await check()).has("job"));
  for(const sql of ["UPDATE article_content_versions_p3 SET summary_json='changed' WHERE id='v2'",
    "UPDATE e2e_generations_v1 SET generation_seq=3 WHERE generation_id='g2'",
    "UPDATE e2e_generation_heads_v1 SET generation_seq=1",
    "UPDATE e2e_approval_evidence_v1 SET created_at='2026-11-02'",
    "UPDATE e2e_approval_evidence_v1 SET evidence_document='{}'","DELETE FROM e2e_verification_evidence_v1"]){
    d.exec("SAVEPOINT negative");
    d.exec(sql);
    assert.equal((await check()).size,0);
    d.exec("ROLLBACK TO negative; RELEASE negative");
  }
});
