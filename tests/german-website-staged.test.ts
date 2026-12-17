import { createHash } from "node:crypto";
import { readStageExceptionRegister } from "@/lib/ops/stage-evidence";
import { registerIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { embeddingText, type EmbeddingArtifact } from "@/lib/ai/embeddings";
import type { VectorizeIndexBinding } from "@/lib/cloudflare/search-vector/types";
import { readEmbeddingAdmission } from "@/lib/ingest/published-embedding-incremental";
import { repairIncrementalEmbeddings, type PublishedEmbeddingBucket } from "@/lib/ingest/published-embedding-repair";
import { createIngestStageHandlers, type IngestStageRawBucket } from "../workers/async-pipeline/src/ingest-stage-handlers";
import { consumeIngestStageBatch, type IngestStageHandlerContext } from "../workers/async-pipeline/src/ingest-stage-consumer";
import { dispatchScheduledStages } from "../workers/async-pipeline/src/ingest-stage-scheduled";
import { resolveIngestStageRolloutGate } from "@/lib/cloudflare/ingest-stages/flags";
import { INGEST_STAGE_QUEUES,type IngestStage,type IngestStageQueueMessage } from "@/lib/cloudflare/ingest-stages/contracts";
import { enqueueDailyStageDiscovery } from "../workers/async-pipeline/src/ingest-stage-discovery-scheduled";
import { reserveDiscoveryCandidates } from "@/lib/cloudflare/ingest-stages/discovery-coverage";
import { nativeStageCandidateId, type NativeCrawlerBindings } from "../workers/async-pipeline/src/native-crawler";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { GERMAN_WEBSITE_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { getObject, select } from "../scripts/audit-germany-published-sources";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { SqliteD1, articleId, input, metadata } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { hasPendingP3Publication } from "@/lib/cloudflare/publication/automatic-eligibility";

const day = "2026-11-19T00:00:00.000Z";
const url = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/qk20261119_1bvq006826.html?nn=68112";
const ecli = "ECLI:DE:BVerfG:2026:qk20261119.1bvq006826";
const text = "1 BvQ 68/26\n" + "Entscheidung des Bundesverfassungsgerichts. ".repeat(45) + "\n" + ecli;
const details = { ...metadata, caseNumber: "1 BvQ 68/26", bverfgOfficialSupplement:true, ecli,
  officialIdentityVerification: "bverfg-ecli-exact-v1",
  ingestion: { crawler: "worldcons-ingest-native-v1", runId: "ingest-stage:22222222-2222-4222-a222-222222222222" } };

function setup() {
  const core = new SqliteD1();
  core.db.prepare(`UPDATE articles SET source_key='de-bverfg', jurisdiction='DE', institution_name='BVerfG',
    original_language='de', original_title='Beschluss vom 19. November 2026', original_published_at=?,
    canonical_url=?, original_url=?, cleaned_text=?, summary_json=?, korean_title=?, source_metadata=?,
    content_hash=?, review_state='summarized' WHERE id=?`)
    .run(day,url,url,text,JSON.stringify(validSummary),validSummary.koreanTitle,JSON.stringify(details),"a".repeat(64),articleId);
  for (const file of ["0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql"])
    core.db.exec(readFileSync(new URL("../d1/worldcons_core/" + file, import.meta.url), "utf8"));
  core.db.exec("UPDATE e2e_source_policies_v1 SET required=1");
  return core;
}

function watchdog(core: SqliteD1) {
  return transitionArticlePublicationInD1(core, input(core, "publication-drain:" + articleId + ":0", {
    actorId: "m8-publication-drain", e2eApproval: undefined, automaticLegacyPublication: true,
    expectedLegacyUpdatedAt: String(core.rows("articles")[0].updated_at),
  }));
}

test("a scheduled German court summary cannot be published by the watchdog before judgment", async t => {
  const core = setup();
  t.after(() => core.close());
  const pending = await hasPendingP3Publication(core);
  const outcome = await watchdog(core);
  assert.deepEqual([pending, outcome.ok, core.rows("article_publication_history_p3").length], [false,false,0]);
});

test("legacy selection is rechecked when a staged normalize takes ownership before commit", async t => {
  const core = setup();
  t.after(() => core.close());
  core.db.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify(metadata));
  assert.equal(await hasPendingP3Publication(core),true);
  core.beforeBatch = () => { core.db.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify(details)); };
  assert.equal((await watchdog(core)).ok,false);
  assert.equal(core.batches,1);
  assert.equal(core.rows("article_publication_history_p3").length,0);
  const bypass = await transitionArticlePublicationInD1(core,input(core,"compatibility", { e2eApproval:undefined }));
  assert.equal(bypass.ok,false);
});

type Row = Record<string,unknown>;
const source = "de-bverfg";
const judgmentId = "33333333-3333-4333-a333-333333333333";
const normalizeId = details.ingestion.runId.slice("ingest-stage:".length);
const now = new Date().toISOString();
const owner = "worldcons-ingest:fixture";

function insert(db:SqliteD1,table:string,row:Row) {
  const columns=Object.keys(row);
  db.db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")})`)
    .run(...Object.values(row) as never[]);
}

function fixture(t:TestContext) {
  const core=setup(), ingest=new SqliteD1("ingest"), search=new SqliteD1("search");
  t.after(()=>{core.close();ingest.close();search.close();});
  const objects = new Map<string,Uint8Array>();
  const bucket:IngestStageRawBucket = {
    async put(key,value) { objects.set(key,value); },
    async get(key) { const bytes=objects.get(key); return bytes ? {arrayBuffer:async()=>new Uint8Array(bytes).buffer} : null; },
  };
  const apiBaseUrl="https://fixture.example/api";
  const handlers=createIngestStageHandlers({
    crawlerBindings:{ WORLDCONS_CORE:core,WORLDCONS_INGEST:ingest,WORLDCONS_RAW:bucket } as unknown as NativeCrawlerBindings,
    rawBucket:bucket,bverfgNeurisMode:"primary",
    publication:{async publish(){throw Error("legacy publication must not run");}},
    e2e:{sources:["fr-conseil-constitutionnel","es-tribunal-constitucional"],search,
      verification:{apiBaseUrl,deploymentRef:"fixture:de-website",fetch:async url=>handleWorldconsSearchRequest(
        new Request(String(url)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:core,searchBinding:search})}},
  });
  async function stage(name:"public-judgment"|"publish"|"search",ref?:string|null,hash?:string) {
    const job=ingest.rows("ingest_stage_jobs").reverse().find(r=>r.stage==="public-judgment")!;
    const ctx:IngestStageHandlerContext={now,coreDb:core,ingestDb:ingest,env:{},
      job:{...job,stage:name,payload_ref:ref??job.payload_ref,content_hash:hash??job.content_hash} as IngestStageHandlerContext["job"],
      message:{schemaVersion:1,stage:name,jobId:String(job.id),articleId:String(job.article_id),sourceVersion:String(job.source_version),
        contentHash:String(job.content_hash),idempotencyKey:String(job.idempotency_key),fencingToken:"1",enqueuedAt:now}};
    return handlers[name]!(ctx);
  }
  return {core,ingest,search,bucket,objects,stage};
}

const lease={status:"leased",claimed_fencing_token:"1",lease_expires_at:new Date(Date.parse(now)+300000).toISOString()};
async function synthetic(t: TestContext) {
  const f=fixture(t);
  const artifact={text,canonicalUrl:url,fetchedAt:now,candidate:{sourceKey:source,contentType:"decision",url,title:"Beschluss vom 19. November 2026",
    publishedAt:day,metadata:details}};
  const ref=`stages/ingest-crawl/de-bverfg/${await sha256Canonical(artifact)}.json`;
  f.objects.set(ref,new TextEncoder().encode(JSON.stringify(artifact)));
  const job={source_key:source,created_at:now,updated_at:now,claimed_by:owner,payload_ref:ref,content_hash:"a".repeat(64)};
  insert(f.ingest,"ingest_stage_jobs",{...job,id:normalizeId,idempotency_key:"normalize",stage:"normalize",status:"succeeded",
    article_id:await nativeStageCandidateId(source,url),result_ref:articleId,source_version:day});
  insert(f.ingest,"ingest_stage_jobs",{...job,id:judgmentId,idempotency_key:"judgment",stage:"public-judgment",
    article_id:articleId,source_version:job.content_hash,...lease});
  return f;
}

function commitJudgment(f:ReturnType<typeof fixture>,ref?:string|null) {
  assert.ok(ref);
  f.ingest.db.prepare(`UPDATE ingest_stage_jobs SET status='succeeded',result_ref=?,completed_at=?,lease_expires_at=NULL
    WHERE stage='public-judgment' AND status='leased'`).run(ref,now);
}

async function verifyRelease(f:ReturnType<typeof fixture>) {
  const {core,search,stage}=f;
  const judgment=await stage("public-judgment");
  assert.equal(judgment.status,"succeeded",JSON.stringify(judgment));
  assert.equal(core.rows("article_publication_history_p3").length,0);
  assert.equal(core.rows("e2e_approval_evidence_v1")[0].policy_version,GERMAN_WEBSITE_POLICY);
  assert.equal((await stage("public-judgment")).nextPayloadRef,judgment.nextPayloadRef);
  assert.equal((await stage("publish",judgment.nextPayloadRef)).errorSummary,"e2e.website_judgment_not_committed");
  assert.equal(core.rows("article_publications_p3").length,0);
  commitJudgment(f,judgment.resultRef);
  const published=await stage("publish",judgment.nextPayloadRef);
  assert.equal(published.status,"succeeded",JSON.stringify(published));
  assert.equal((await stage("publish",judgment.nextPayloadRef)).nextPayloadRef,published.nextPayloadRef);
  const result=await stage("search",published.nextPayloadRef);
  assert.equal(result.status,"succeeded",JSON.stringify([result,core.rows("e2e_generation_progress_v1")]));
  assert.equal((await stage("search",published.nextPayloadRef)).status,"succeeded");
  const g=core.rows("e2e_generations_v1")[0];
  assert.equal(g.expected_version_id,core.rows("article_publications_p3")[0].version_id);
  assert.equal(g.approval_key,core.rows("e2e_approval_evidence_v1")[0].approval_key);
  assert.equal(result.resultRef,"generation:"+g.generation_id);
  assert.equal(core.rows("e2e_generation_progress_v1")[0].state,"completed_verified");
  for(const table of ["article_publication_history_p3","article_content_versions_p3","e2e_approval_evidence_v1",
    "e2e_generations_v1","e2e_search_repair_outbox_v1","e2e_verification_evidence_v1"])assert.equal(core.rows(table).length,1,table);
  assert.equal(search.rows("search_fts").length,1);
  await verifyVector(core,g.expected_version_id);
  return {judgment,published};
}

test("scheduled website judgment, publication, detail and docket search replay exactly once",async t=>{
  const f=await synthetic(t);
  const {judgment,published}=await verifyRelease(f);
  assert.equal((await watchdog(f.core)).ok,false);
  assert.notEqual((await f.stage("publish",judgment.nextPayloadRef,"b".repeat(64))).status,"succeeded");
  assert.notEqual((await f.stage("search",published.nextPayloadRef,"b".repeat(64))).status,"succeeded");
  assert.equal(f.core.rows("article_publication_history_p3").length,1);
});

test("a failed commit or a changed review state leaves no public history and retries reuse the judgment",async t=>{
  const f=await synthetic(t);
  const judgment=await f.stage("public-judgment");
  commitJudgment(f,judgment.resultRef);
  const publish=()=>f.stage("publish",judgment.nextPayloadRef);
  const empty=()=>{
    for(const table of ["article_publication_history_p3","article_publications_p3","article_content_versions_p3",
      "e2e_generations_v1","e2e_search_repair_outbox_v1"])assert.equal(f.core.rows(table).length,0,table);
  };
  f.core.failAtEnd=true;
  assert.equal((await publish()).status,"retry");
  empty();
  f.core.failAtEnd=false;
  f.core.beforeBatch=()=>{f.core.db.exec("UPDATE articles SET lifecycle_attention_state='active'");};
  assert.notEqual((await publish()).status,"succeeded");
  empty();
  f.core.beforeBatch=undefined;
  f.core.db.exec("UPDATE articles SET lifecycle_attention_state='clear'");
  assert.equal((await publish()).status,"succeeded");
  assert.equal(f.core.rows("e2e_approval_evidence_v1").length,1);
  assert.equal(f.core.rows("article_publication_history_p3").length,1);
});

test("an older judgment cannot publish a changed translation or a different source",async t=>{
  const f=await synthetic(t);
  const judgment=await f.stage("public-judgment");
  commitJudgment(f,judgment.resultRef);
  for(const change of ["korean_title='변경된 요약'","source_key='us-scotus'","content_hash='"+ "b".repeat(64)+"'",
    "lifecycle_review_state='closed_private'","source_metadata=json_set(source_metadata,'$.collection.publishable',json('false'))"]){
    f.core.db.exec("SAVEPOINT edit; UPDATE articles SET "+change);
    assert.notEqual((await f.stage("publish",judgment.nextPayloadRef)).status,"succeeded",change);
    assert.equal(f.core.rows("article_publication_history_p3").length,0);
    f.core.db.exec("ROLLBACK TO edit; RELEASE edit");
  }
});

test("a manual hold or withdrawal between judgment and publication is never reopened",async t=>{
  const f=await synthetic(t);
  const judged=await f.stage("public-judgment");
  commitJudgment(f,judged.resultRef);
  for(const targetState of ["in_review","withdrawn"] as const) {
    const decision=await transitionArticlePublicationInD1(f.core,input(f.core,"hold-"+targetState,{
      targetState,actorType:"human",actorId:"reviewer",reason:"Private review required",e2eApproval:undefined}));
    assert.equal(decision.ok,true,JSON.stringify(decision));
    assert.notEqual((await f.stage("publish",judged.nextPayloadRef)).status,"succeeded");
    assert.equal(f.core.rows("article_publications_p3")[0].state,targetState);
    assert.equal(f.core.rows("e2e_generations_v1").length,0);
  }
});

test("a revised website source needs its own judgment and supersedes the older search receipt",async t=>{
  const f=await synthetic(t);
  const previous=await verifyRelease(f);
  const hash="c".repeat(64),newText=text+" Nachtrag.";
  const meta={...details,ingestion:{...details.ingestion,runId:"ingest-stage:"+crypto.randomUUID()}};
  const artifact={text:newText,canonicalUrl:url,fetchedAt:now,candidate:{sourceKey:source,contentType:"decision",url,
    title:"Beschluss vom 19. November 2026",publishedAt:day,metadata:meta}};
  const ref=`stages/ingest-crawl/de-bverfg/${await sha256Canonical(artifact)}.json`;
  f.objects.set(ref,new TextEncoder().encode(JSON.stringify(artifact)));
  f.core.db.prepare("UPDATE articles SET source_metadata=?,cleaned_text=?,content_hash=?")
    .run(JSON.stringify(meta),newText,hash);
  const [n,j]=f.ingest.rows("ingest_stage_jobs");
  insert(f.ingest,"ingest_stage_jobs",{...n,id:meta.ingestion.runId.slice("ingest-stage:".length),idempotency_key:"n2",payload_ref:ref,content_hash:hash});
  insert(f.ingest,"ingest_stage_jobs",{...j,id:crypto.randomUUID(),idempotency_key:"j2",payload_ref:ref,
    result_ref:null,completed_at:null,content_hash:hash,source_version:hash,...lease});
  assert.equal(await hasPendingP3Publication(f.core),false);
  assert.notEqual((await f.stage("publish",previous.judgment.nextPayloadRef)).status,"succeeded");
  const judgment=await f.stage("public-judgment");
  assert.equal(judgment.status,"succeeded",JSON.stringify(judgment));
  commitJudgment(f,judgment.resultRef);
  const published=await f.stage("publish",judgment.nextPayloadRef);
  assert.equal(published.status,"succeeded",JSON.stringify(published));
  assert.equal((await f.stage("search",previous.published.nextPayloadRef)).status,"blocked");
  assert.equal((await f.stage("search",published.nextPayloadRef)).status,"succeeded");
  const heads=f.core.rows("article_publications_p3");
  assert.equal(heads.length,1);
  assert.equal(f.core.rows("article_publication_history_p3").length,2);
  assert.equal(f.core.rows("e2e_generations_v1")[1].expected_version_id,heads[0].version_id);
  assert.equal(f.search.rows("search_fts").length,1);
  const targets=await readEmbeddingAdmission(f.core,Date.now(),false);
  assert.deepEqual(targets.missing.map(m=>m.versionId),[heads[0].version_id]);
});

test("website judgment rejects a different docket, ECLI, decision date, owner, lease, artifact or review hold",async t=>{
  const f=await synthetic(t);
  for(const sql of [
    "UPDATE articles SET source_metadata=json_set(source_metadata,'$.caseNumber','1 BvQ 69/26')",
    "UPDATE articles SET source_metadata=json_set(source_metadata,'$.ecli','mismatch')",
    "UPDATE articles SET original_published_at='2026-11-20T00:00:00.000Z'",
    "UPDATE articles SET lifecycle_review_state='needs_review'",
    "UPDATE articles SET source_metadata=json_set(source_metadata,'$.neurisPromotion',1)",
    "UPDATE articles SET source_metadata=json_set(source_metadata,'$.bverfgOfficialSupplement',0)",
    "UPDATE ingest_stage_jobs SET claimed_by='canary-owner:fixture'",
    "UPDATE ingest_stage_jobs SET claimed_fencing_token='2'",
    "UPDATE ingest_stage_jobs SET result_ref='unrelated' WHERE stage='normalize'",
    "UPDATE ingest_stage_jobs SET payload_ref='missing.json' WHERE stage='public-judgment'",
  ]){
    const db=sql.includes("ingest_stage_jobs")?f.ingest:f.core;
    db.db.exec("SAVEPOINT drift;"+sql);
    assert.equal((await f.stage("public-judgment")).status,"blocked",sql);
    db.db.exec("ROLLBACK TO drift; RELEASE drift");
  }
  assert.equal(f.core.rows("e2e_approval_evidence_v1").length,0);
  assert.equal(f.core.rows("article_publication_history_p3").length,0);
});

// Explicit preflight. Read only the two production sources and their completed jobs.
// Reconstruct a leased judgment with an empty local publication ledger. All writes stay local.
for(const [id,judgmentId,normalizeId] of [
  ["10c1428f-0f4e-4656-a2fa-2fedb53bd7f2","bb804d29-af86-4596-9d5f-1e7d4882d995","e87e53e6-59a5-42e6-8ad1-f2873fd82ee9"],
  ["c89f38a4-9e43-4981-8657-68c3661d2428","71611699-cb87-4619-8d0d-f16228a107bf","64499c9a-95fe-4cb8-a30b-b378a6ab0a91"],
])test("archived website source preflight "+id,{skip:!process.env.WORLDCONS_TEST_WEBSITE_REMOTE},async t=>{
  const f=fixture(t);
  const [[row],jobs]=await Promise.all([
    select<Row>(`SELECT * FROM articles WHERE id='${id}' AND source_key='de-bverfg'`),
    select<Row>(`SELECT * FROM ingest_stage_jobs WHERE id IN ('${judgmentId}','${normalizeId}')`,"worldcons_ingest"),
  ]);
  assert.equal(jobs.length,2);
  const ref=String(jobs.find(j=>j.id===judgmentId)!.payload_ref);
  const bytes=await getObject(ref);
  assert.equal(ref,`stages/ingest-crawl/de-bverfg/${await sha256Canonical(JSON.parse(bytes.toString("utf8")))}.json`);
  f.objects.set(ref,bytes);
  f.core.db.exec("ALTER TABLE articles ADD COLUMN raw_text TEXT;ALTER TABLE article_content_versions_p3 ADD COLUMN raw_text TEXT");
  const fields=Object.keys(f.core.rows("articles")[0]);
  f.core.db.exec("DELETE FROM articles");
  insert(f.core,"articles",Object.fromEntries(fields.map(k=>[k,row[k]??null])));
  for(const job of jobs) {
    assert.equal(job.status,"succeeded");
    insert(f.ingest,"ingest_stage_jobs",job.id===judgmentId ? {...job,...lease,completed_at:null,result_ref:null} : job);
  }
  await verifyRelease(f);
  const proof=JSON.parse(String(f.core.rows("e2e_approval_evidence_v1")[0].evidence_document));
  assert.equal(proof.listingDocketDiffered,id.startsWith("c89f38a4"));
});

// Production admission and repair SQL with isolated object, vector and model transports.
async function verifyVector(core:SqliteD1, version: unknown) {
  const versions=(Array.isArray(version)?version:[version]).sort();
  core.db.exec(readFileSync("d1/worldcons_core/0028_published_embedding_repair.sql","utf8"));
  const clock = Date.now();
  const stored = new Map<string,Uint8Array>();
  const bucket:PublishedEmbeddingBucket = {
    async get(key) { const value=stored.get(key);return value?{size:value.length,arrayBuffer:async()=>new Uint8Array(value).buffer}:null; },
    async put(key,value){stored.set(key,value.slice());},
  };
  let visible = false, calls = 0;
  const vectors = new Map<string,Parameters<NonNullable<VectorizeIndexBinding["upsert"]>>[0][number]>();
  const vector:VectorizeIndexBinding = {
    async query(){throw Error("unexpected query");},
    async upsert([v]){vectors.set(v.id,structuredClone(v));},
    async getByIds([id]){return visible&&vectors.has(id)?[vectors.get(id)!]:[];},
  };
  const options:Parameters<typeof repairIncrementalEmbeddings>[0] = {
    core,bucket,vector,clock:()=>clock,
    async generate(summary):Promise<EmbeddingArtifact>{
      calls++;
      return {provider:"gemini",model:"gemini-embedding-001",dimensions:1536,
        inputHash:createHash("sha256").update(embeddingText(summary)).digest("hex"),
        generatedAt:new Date(clock).toISOString(),vector:[1,...Array<number>(1535).fill(0)]};
    },
  };
  const {missing}=await readEmbeddingAdmission(core,clock,false);
  assert.deepEqual(missing.map(m=>m.versionId).sort(),versions);
  const first=await repairIncrementalEmbeddings(options,{selection:"missing",targets:missing});
  assert.equal(first.awaitingVisibility,versions.length);
  assert.equal(first.verified,0);
  assert.equal(first.newCalls,versions.length);
  visible=true;
  const next=clock+16*60000;
  const {pending}=await readEmbeddingAdmission(core,next,false);
  assert.deepEqual(pending.map(p=>p.versionId).sort(),versions);
  const check=await repairIncrementalEmbeddings({...options,clock:()=>next},{selection:"pending",targets:pending});
  assert.equal(check.verified,versions.length);
  assert.equal(check.newCalls,0);
  assert.equal(calls,versions.length);
  assert.deepEqual(core.rows("article_embedding_artifacts").map(r=>r.article_version_id).sort(),versions);
  assert.deepEqual(await readEmbeddingAdmission(core,next,false),{missing:[],pending:[]});
}

test("scheduled FR A, invalid B, valid C and Spanish D isolate B through publication, search and embeddings",async t=>{
  const {core,ingest,search,bucket,objects}=fixture(t);
  const seed=core.rows("articles")[0];
  core.db.exec("DELETE FROM articles");
  const fr="fr-conseil-constitutionnel",es="es-tribunal-constitucional";
  const when0=Date.parse("2026-12-14T21:00:00Z");
  let time=when0;
  const clock=()=>new Date(time).toISOString();
  const ids=Array.from({length:4},()=>crypto.randomUUID());
  for(const [i,id] of ids.entries()){
    const spanish=i===3, sourceKey=spanish?es:fr;
    const no=spanish?"34/2026":"2026-"+(912+i)+" QPC";
    const title=(spanish?"SENTENCIA ":"Décision n° ")+no;
    const address=spanish?"https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32114":
      "https://www.conseil-constitutionnel.fr/decision/2026/2026"+(912+i)+"QPC.htm";
    const body=("official decision "+no+" ").repeat(80).trim();
    const hash=await sha256Canonical(body);
    const candidate={sourceKey,url:address,contentType:"decision",title,metadata:{...metadata,caseNumber:no,
      ...(spanish?{hjId:"32114"}:{})}};
    const artifact={candidate,text:body,canonicalUrl:address,fetchedAt:clock()};
    const payloadRef="stages/ingest-crawl/"+sourceKey+"/"+await sha256Canonical(artifact)+".json";
    objects.set(payloadRef,new TextEncoder().encode(JSON.stringify(artifact)));
    insert(core,"articles",{...seed,id,source_key:sourceKey,jurisdiction:spanish?"ES":"FR",
      institution_name:spanish?"Tribunal Constitucional":"Conseil constitutionnel",
      original_language:spanish?"es":"fr",original_title:title,original_url:address,canonical_url:address,
      cleaned_text:body,status:"cleaned",translation_status:"pending",lifecycle_processing_state:"ready",
      summary_json:null,review_state:null,korean_title:null,slug:"case-"+i,content_hash:hash,
      source_metadata:JSON.stringify(candidate.metadata)});
    await registerIngestStageJob(ingest,{stage:"translate",sourceKey,articleId:id,sourceVersion:hash,
      contentHash:hash,payloadRef,priority:10-i,now:clock()});
  }
  const calls:string[]=[];
  const apiBaseUrl="https://fixture.example/api";
  const handlers=createIngestStageHandlers({
    crawlerBindings:{WORLDCONS_CORE:core,WORLDCONS_INGEST:ingest,WORLDCONS_RAW:bucket} as unknown as NativeCrawlerBindings,
    rawBucket:bucket,now:clock,
    translation:{async summarize(id){
      calls.push(id);
      if(id===ids[1]){
        core.db.prepare("UPDATE articles SET error_class='summary_gateway.legal_evidence_review_required' WHERE id=?").run(id);
        return {status:"failed",retryable:false};
      }
      const title="검증 판례 "+calls.length;
      core.db.prepare(`UPDATE articles SET status='summarized',translation_status='translated',lifecycle_processing_state='complete',
        summary_json=?,korean_title=?,summarized_at=?,review_state='summarized' WHERE id=?`)
        .run(JSON.stringify({...validSummary,koreanTitle:title}),title,clock(),id);
      return {status:"summarized"};
    }},
    e2e:{sources:[fr,es],search,verification:{apiBaseUrl,deploymentRef:"fixture:isolated",
      fetch:async url=>handleWorldconsSearchRequest(new Request(String(url)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},
        {coreBinding:core,searchBinding:search})}},
  });
  const config=JSON.parse(readFileSync("workers/async-pipeline/wrangler.jsonc","utf8"));
  const env={...config.vars,WORLDCONS_INGEST:ingest,WORLDCONS_SEARCH:search};
  const gate=resolveIngestStageRolloutGate(true,"production",Object.keys(INGEST_STAGE_QUEUES).join(","));
  for(let minute=1;minute<=15;minute++){
    time=when0+minute*60_000;
    const sent:IngestStageQueueMessage[]=[];
    await dispatchScheduledStages(env,{cron:minute%15?"* * * * *":"*/15 * * * *",scheduledTime:time},
      ()=>({async send(body){sent.push(body);}}),300,clock);
    for(const body of sent){
      const deliver=()=>consumeIngestStageBatch({queue:INGEST_STAGE_QUEUES[body.stage],
        messages:[{body,ack(){},retry(){throw Error("unexpected retry");}}]},
        {gate,ingestDb:ingest,coreDb:core,now:clock(),handlers,env,invalidRetryDelaySeconds:60});
      const result=await deliver();
      const why=ingest.rows("ingest_stage_jobs").find(x=>x.id===body.jobId)?.last_error_code;
      if(body.articleId===ids[1]){
        assert.equal(result.blockedJobs,1);
        assert.equal((await deliver()).ignored,1);
      }else assert.equal(result.completed,1,body.stage+" "+String(why));
    }
  }
  assert.equal(calls.length,4);
  assert.deepEqual(calls.filter(id=>id!==ids[3]),ids.slice(0,3));
  const successful=ids.filter(id=>id!==ids[1]).sort();
  for(const table of ["article_publication_history_p3","e2e_approval_evidence_v1","article_publications_p3"])
    assert.deepEqual(core.rows(table).map(x=>x.article_id).sort(),successful,table);
  assert.deepEqual(search.rows("search_documents").map(x=>x.article_id).sort(),successful);
  assert.equal(core.rows("e2e_generation_progress_v1").filter(x=>x.state==="completed_verified").length,3);
  const register=await readStageExceptionRegister({ingest,core,search},clock());
  assert.equal(register.records.length,1);
  assert.equal(register.records[0].articleId,ids[1]);
  assert.equal(register.records[0].kind,"quality");
  assert.equal(register.records[0].action,"quarantine_version");
  assert.equal(register.summary.alerting,1);
  await verifyVector(core,core.rows("article_publications_p3").map(x=>x.version_id));
});

for (const faults of [false,true]) test(faults
  ? "scheduled clock recovers rate limit, 525, lost delivery, summary crash, publication response loss and search outage"
  : "primary German discovery to vector includes verified website supplements without a canary",async t=>{
  const {core,ingest,search,bucket}=fixture(t);
  core.db.exec("DELETE FROM articles");
  let when="2026-12-01T21:00:00.000Z";
  const start=Date.parse(when), searchStart=Date.now()+60_000;
  let time=start,calls=0,fetches=0,probes=0,lostReceipt=false;
  const put=bucket.put.bind(bucket);
  bucket.put=async(key,value,options)=>{
    if(faults && key.startsWith("stages/e2e-publication/") && !lostReceipt){
      lostReceipt=true;
      assert.equal(core.rows("article_publication_history_p3").length,1);
      throw Error("simulated receipt write timeout");
    }
    return put(key,value,options);
  };
  const apiBaseUrl="https://fixture.example/api";
  const handlers=createIngestStageHandlers({
    crawlerBindings:{WORLDCONS_CORE:core,WORLDCONS_INGEST:ingest,WORLDCONS_RAW:bucket} as unknown as NativeCrawlerBindings,
    rawBucket:bucket,now:()=>when,bverfgNeurisMode:"primary",
    neurisTransport:{clock:()=>time,sleep:async ms=>{time+=ms;}},
    async fetch(input) {
      const target=new URL(String(input));
      if(target.hostname==="testphase.rechtsinformationen.bund.de")return Response.json({member:[],totalItems:0,view:{next:null}});
      assert.equal(target.hostname,"www.bundesverfassungsgericht.de");
      if(target.pathname==="/robots.txt")return new Response("User-agent: *\nAllow: /\nCrawl-delay: 0");
      if(target.pathname==="/")return new Response(`<a href="${url}">1 BvQ 68/26</a>`);
      assert.equal(target.pathname,new URL(url).pathname);
      fetches++;
      if(faults && fetches===1)return new Response("",{status:429,headers:{"Retry-After":"1200"}});
      if(faults && fetches===2)return new Response("",{status:525});
      return new Response("<main>"+text+"</main>");
    },
    translation:{async summarize(id) {
      calls++;
      core.db.prepare(`UPDATE articles SET status='summarized',translation_status='translated',lifecycle_processing_state='complete',
        summary_json=?,korean_title=?,summarized_at=?,review_state='summarized' WHERE id=?`)
        .run(JSON.stringify(validSummary),validSummary.koreanTitle,when,id);
      return {status:"summarized"};
    }},
    e2e:{sources:["fr-conseil-constitutionnel","es-tribunal-constitucional"],search,
      verification:{apiBaseUrl,deploymentRef:"fixture:scheduled",clock:()=>new Date(searchStart+time-start).toISOString(),
        fetch:async url=>{
          probes++;
          if(faults && probes===1)return new Response("unavailable",{status:503});
          return handleWorldconsSearchRequest(new Request(String(url)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},
            {coreBinding:core,searchBinding:search});
        }}},
  });
  const stages:IngestStage[]=["discovery","crawl","normalize","translate","public-judgment","publish","search"];
  const gate=resolveIngestStageRolloutGate(true,"production",stages.join(","));
  await enqueueDailyStageDiscovery(ingest,bucket,{sources:[source],now:when,limit:1,mode:"primary"});
  const config=JSON.parse(readFileSync("workers/async-pipeline/wrangler.jsonc","utf8"));
  const env={...config.vars,WORLDCONS_INGEST:ingest,WORLDCONS_SEARCH:search};
  const originalTranslate=handlers.translate!;
  handlers.translate=async context=>{
    const result=await originalTranslate(context);
    if(faults && context.job.attempt_count===1){
      assert.equal(result.status,"succeeded");
      assert.equal(core.rows("articles")[0].status,"summarized");
      throw Error("process terminated before handoff");
    }
    return result;
  };
  const deliver=(body:IngestStageQueueMessage)=>consumeIngestStageBatch({
    queue:INGEST_STAGE_QUEUES[body.stage],messages:[{body,ack(){},retry(){throw Error("unexpected physical retry");}}],
  },{gate,ingestDb:ingest,coreDb:core,now:when,handlers,env,invalidRetryDelaySeconds:60});
  const history:string[]=[];
  let lost:IngestStageQueueMessage|undefined;
  for(let minute=1;minute<=120;minute++){
    time=start+minute*60_000;
    when=new Date(time).toISOString();
    const sent:IngestStageQueueMessage[]=[];
    const cron=minute%15?"* * * * *":"*/15 * * * *";
    await dispatchScheduledStages(env,{cron,scheduledTime:time},()=>({async send(body){sent.push(body);}}),
      Number(env.WORLDCONS_INGEST_STAGE_LEASE_SECONDS),()=>when);
    for(const body of sent){
      const stage=body.stage;
      history.push(stage+"@"+minute);
      if(faults&&stage==="normalize"){
        if(!lost){lost=body;continue;}
        assert.equal(body.fencingToken,"2");
        assert.equal((await deliver(lost)).stale,1);
      }
      if(faults&&stage==="translate"&&body.fencingToken==="1"){
        await assert.rejects(deliver(body),/process terminated before handoff/);
        continue;
      }
      const result=await deliver(body);
      const job=ingest.rows("ingest_stage_jobs").find(j=>j.id===body.jobId)!;
      assert.equal(result.completed+result.retried,1,JSON.stringify([history,job.last_error_code,job.last_error_summary]));
      if(result.retried){
        assert.ok(faults);
        assert.ok((await deliver(body)).stale);
        continue;
      }
      assert.equal((await deliver(body)).ignored,1);
      if(stage==="discovery")await reserveDiscoveryCandidates(ingest,bucket,{sources:[source],now:when,owner:"fixture-reservation",limit:20});
      if(stage==="translate"||stage==="public-judgment"){
        assert.equal(await hasPendingP3Publication(core),false);
        assert.equal(core.rows("article_publications_p3").length,0);
      }
    }
    if(ingest.rows("ingest_stage_jobs").some(j=>j.stage==="search"&&j.status==="succeeded"))break;
  }
  assert.deepEqual(history,faults?["discovery@1","crawl@2","crawl@30","crawl@45","normalize@46","normalize@60",
    "translate@61","translate@75","public-judgment@76","publish@77","publish@90","search@91","search@105"]:
    stages.map((stage,i)=>stage+"@"+(i+1)));
  assert.equal(fetches,faults?3:1);
  assert.equal(lostReceipt,faults);
  assert.equal(ingest.rows("ingest_stage_jobs").filter(j=>j.status==="succeeded").length,7);
  for(const table of ["e2e_approval_evidence_v1","e2e_generations_v1","e2e_search_apply_receipts_v1","e2e_verification_evidence_v1"])
    assert.equal(core.rows(table).length,1,table);
  assert.equal(search.rows("search_fts").length,1);
  assert.equal(calls,1);
  assert.equal(core.rows("article_publication_history_p3").length,1);
  assert.equal(core.rows("e2e_generation_progress_v1")[0]?.state,"completed_verified");
  await verifyVector(core,core.rows("article_publications_p3")[0].version_id);
});
