import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFranceConstitSearch, createFranceLegifranceClient, franceApiCandidate, franceCollectionMode,
  matchFranceLegifranceOwner, parseFranceConstitDetail, parseFranceConstitSearchPage,
} from "../workers/async-pipeline/src/france-legifrance";
import {
  crawlNativeStageCandidate, discoverNativeStageCandidates, persistNativeStageRecord, type NativeCrawlerBindings,
} from "../workers/async-pipeline/src/native-crawler";
import {
  FRANCE_LEGIFRANCE_ROOT, FRANCE_LEGIFRANCE_TOKEN, franceConstitUrl, franceLegifranceEvidenceMatches,
} from "@/lib/ingest/france-legifrance-identity";
import { recordAutomaticApproval, AutomaticApprovalBlocked } from "@/lib/cloudflare/e2e/automatic-approval";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { SqliteD1, articleId, publish } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { parseFranceRecoveryCommand, seedFranceRecovery, advanceFranceRecovery, type FranceRecoveryCommand } from "../workers/async-pipeline/src/france-legifrance-recovery";
import { createIngestStageHandlers, enqueueIngestStageDiscovery, type IngestStageRawBucket } from "../workers/async-pipeline/src/ingest-stage-handlers";
import { consumeIngestStageBatch } from "../workers/async-pipeline/src/ingest-stage-consumer";
import { INGEST_STAGE_NAMES, INGEST_STAGE_QUEUES, buildIngestStageQueueMessage, type IngestStageQueueMessage } from "@/lib/cloudflare/ingest-stages/contracts";
import { resolveIngestStageRolloutGate } from "@/lib/cloudflare/ingest-stages/flags";
import { prepareFranceAuditRetry, applyFranceAuditRetry } from "../workers/async-pipeline/src/france-enfance-audit-retry";
import { transitionArticleLifecycleInD1 } from "@/lib/cloudflare/core-write/authority";
import { registerIngestStageJob,claimIngestStageJobs } from "@/lib/cloudflare/ingest-stages/repository";
import { createFranceRequestGovernor,FranceApiRequestError,franceRetryAfter,franceApiFailure,franceResponseError,
  FRANCE_API_GOVERNOR_KEY,FRANCE_API_SPACING_MS,FRANCE_API_RATE_LIMIT_FALLBACK_MS } from "../workers/async-pipeline/src/france-legifrance-governor";

const source = "fr-conseil-constitutionnel" as const;
const date = "2026-12-03";
const now = "2026-12-04T00:00:00.000Z";
const config = { WORLDCONS_FRANCE_LEGIFRANCE_MODE:"api", LEGIFRANCE_CLIENT_ID:"fixture-client", LEGIFRANCE_CLIENT_SECRET:"fixture-secret" };
const id = (n:number)=>"CONSTEXT"+String(n).padStart(12,"0");
function hit(n:number, type="L") {
  return {titles:[{id:id(n),cid:id(n),title:`Décision n° 2026-${n} ${type} du 3 décembre 2026`}],date:Date.parse(date),ecli:`ECLI:FR:CC:2026:2026.${n}.${type}`};
}
const body="Le Conseil constitutionnel décide. Article premier. ".repeat(25).trim();
function detail(n:number,type="L",text=body) {
  return {text:{id:id(n),titre:hit(n,type).titles[0].title,dateTexte:Date.parse(date),ecli:hit(n,type).ecli,texte:text,nature:"DECISION"},dereferenced:false};
}
function transport(items:ReturnType<typeof hit>[], calls:string[] = [], mutate?:(page:number)=>unknown) {
  return (async(input,init)=>{
    const url=String(input);
    calls.push(url);
    assert.equal(init?.redirect,"manual");
    assert.equal(init?.method,"POST");
    if(url===FRANCE_LEGIFRANCE_TOKEN) {
      const form=new URLSearchParams(String(init.body));
      assert.equal(form.get("grant_type"),"client_credentials");
      assert.equal(form.get("client_id"),config.LEGIFRANCE_CLIENT_ID);
      assert.equal(form.get("client_secret"),config.LEGIFRANCE_CLIENT_SECRET);
      assert.equal(form.get("scope"),"openid");
      return Response.json({access_token:"fixture-token",token_type:"Bearer"});
    }
    assert.equal(new Headers(init.headers).get("authorization"),"Bearer fixture-token");
    assert.ok(!String(init.body).includes(config.LEGIFRANCE_CLIENT_SECRET));
    const request=JSON.parse(String(init.body));
    if(url===FRANCE_LEGIFRANCE_ROOT+"/search"){
      assert.equal(request.fond,"CONSTIT");
      assert.deepEqual(request.recherche.filtres,[{facette:"DATE_DECISION",dates:{start:request.recherche.filtres[0].dates.start,end:request.recherche.filtres[0].dates.end}}]);
      assert.equal(request.recherche.champs[0].criteres[0].valeur,"*");
      const page=request.recherche.pageNumber;
      return Response.json(mutate?mutate(page):{totalResultNumber:items.length,results:items.slice((page-1)*100,page*100)});
    }
    assert.equal(url,FRANCE_LEGIFRANCE_ROOT+"/consult/juri");
    assert.match(request.textId,/^CONSTEXT\d{12}$/);
    const item=items.find(x=>x.titles[0].id===request.textId)!;
    return Response.json({text:{id:request.textId,titre:item.titles[0].title,dateTexte:item.date,ecli:item.ecli,texte:body},dereferenced:false});
  }) as typeof fetch;
}
function identity(n:number,type="L"){return parseFranceConstitSearchPage({totalResultNumber:1,results:[hit(n,type)]},date,date).rows[0];}
function fixture(t:test.TestContext) {
  const core=new SqliteD1(),ingest=new SqliteD1("ingest"),search=new SqliteD1("search");
  const raw=new Map<string,Uint8Array>();
  t.after(()=>{core.close();ingest.close();search.close();});
  const bindings={...config,WORLDCONS_CORE:core,WORLDCONS_INGEST:ingest,WORLDCONS_RAW:{put:async(key:string,data:Uint8Array)=>{raw.set(key,data);}}} as unknown as NativeCrawlerBindings;
  return {core,ingest,search,bindings,raw};
}

test("CONSTIT dates-only discovery exhausts provider pages with no decision-type/relevance filter",async()=>{
  const items=Array.from({length:101},(_,i)=>hit(i+200,i%2?"ORGA":"QPC")),calls:string[]=[];
  const client=createFranceLegifranceClient(config,transport(items,calls),async()=>{});
  const r=await client.discover(date,date);
  assert.equal(r.total,101);assert.equal(r.pages,2);assert.equal(r.items.length,101);
  assert.equal(r.items[1].caseNumber,"2026-201 ORGA");
  assert.equal(calls.filter(x=>x===FRANCE_LEGIFRANCE_TOKEN).length,1);
  assert.deepEqual(buildFranceConstitSearch(date,date,1).recherche.filtres,[{facette:"DATE_DECISION",dates:{start:date,end:date}}]);
});
test("Secrets Store bindings are resolved only inside the OAuth request; failure is redacted",async()=>{
  let reads=0;
  const client=createFranceLegifranceClient({
    LEGIFRANCE_CLIENT_ID:{get:async()=>{reads++;return config.LEGIFRANCE_CLIENT_ID;}},
    LEGIFRANCE_CLIENT_SECRET:{get:async()=>{reads++;return config.LEGIFRANCE_CLIENT_SECRET;}},
  },transport([hit(343)]),async()=>{});
  assert.equal(reads,0);
  assert.equal((await client.discover(date,date)).total,1);
  assert.equal(reads,2);
  const unavailable=createFranceLegifranceClient({
    LEGIFRANCE_CLIENT_ID:{get:async()=>{throw Error("private internal secret error");}},
    LEGIFRANCE_CLIENT_SECRET:{get:async()=>config.LEGIFRANCE_CLIENT_SECRET},
  },async()=>{throw Error("must not request");},async()=>{});
  await assert.rejects(unavailable.discover(date,date),/^Error: legifrance.secret_binding_unavailable$/);
});
test("PISTE Retry-After uses seconds or HTTP date and preserves a conservative 429 minimum",()=>{
  const at=Date.parse(now),hour=FRANCE_API_RATE_LIMIT_FALLBACK_MS;
  assert.equal(franceRetryAfter("7200",at),at+2*hour);
  assert.equal(franceRetryAfter(new Date(at+3*hour).toUTCString(),at),at+3*hour);
  assert.equal(franceRetryAfter("nonsense",at),undefined);
  assert.equal(franceRetryAfter(null,at),undefined);
  assert.equal(franceResponseError(429,"search","1",at).retryAt,at+hour);
  assert.equal(franceResponseError(429,"oauth","7200",at).retryAt,at+2*hour);
  assert.equal(franceResponseError(503,"detail","120",at).retryAt,at+120000);
  assert.equal(franceApiFailure(franceResponseError(401,"oauth",null,at),"discovery",3,at)?.retryNotBefore,at+4*hour);
  assert.equal(franceApiFailure(franceResponseError(403,"detail",null,at),"crawl",1,at)?.errorCode,"legifrance.auth_rejected");
  assert.deepEqual(franceApiFailure(franceResponseError(429,"search",null,at),"discovery",3,at),{
    status:"retry",errorCode:"legifrance.rate_limited",errorSummary:"legifrance.http_429 endpoint=search",retryNotBefore:at+4*hour,
  });
  assert.equal(franceApiFailure(franceResponseError(429,"detail","172800",at),"crawl",8,at)?.retryNotBefore,at+48*hour);
});
test("PISTE 429 halts inventory and shares durable cooldown with OAuth/detail and separate clients",async(t)=>{
  const f=fixture(t),calls:string[]=[];let at=Date.parse(now);
  const options={db:f.ingest,clock:()=>at,sleep:async(ms:number)=>{at+=ms;}};
  const fetcher:typeof fetch=async(input)=>{
    calls.push(String(input));
    if(String(input)===FRANCE_LEGIFRANCE_TOKEN)return Response.json({access_token:"fixture-token"});
    return new Response("untrusted provider error",{status:429,headers:{"retry-after":"7200"}});
  };
  const client=createFranceLegifranceClient(config,fetcher,undefined,options);
  await assert.rejects(client.discover(date,date),e=>e instanceof FranceApiRequestError&&e.endpoint==="search"&&e.message==="legifrance.http_429");
  assert.equal(calls.length,2);
  const until=at+7200000;
  assert.equal(f.ingest.rows("source_request_governor_states")[0].next_request_not_before,new Date(until).toISOString());
  const second=createFranceLegifranceClient(config,fetcher,undefined,options);
  await assert.rejects(second.detail(identity(343),x=>x),e=>e instanceof FranceApiRequestError&&e.endpoint==="oauth"&&e.retryAt===until&&e.message==="legifrance.request_deferred");
  assert.equal(calls.length,2);
  at=until-1;
  const good=createFranceLegifranceClient(config,async(input,init)=>{
    assert.ok(at>=until);return transport([hit(343)],calls)(input,init);
  },undefined,options);
  assert.equal((await good.discover(date,date)).total,1);
  assert.equal(calls.length,4);
  assert.ok(at>=until+FRANCE_API_SPACING_MS);
});
test("PISTE spacing tolerates an early timer but never sends before the durable deadline",async(t)=>{
  const f=fixture(t),start=Date.parse(now),waits:number[]=[],sent:number[]=[];
  let at=start;
  const govern=createFranceRequestGovernor(f.ingest,{clock:()=>at,sleep:async ms=>{
    waits.push(ms);
    if(waits.length===1)at+=ms-1;
    else if(waits.length===2)at+=ms;
    // The next request sees a clock that no longer advances.
  }});
  const send=async()=>{sent.push(at);};
  await govern("oauth",send);
  await govern("search",send);
  assert.deepEqual(waits,[FRANCE_API_SPACING_MS,1]);
  await assert.rejects(govern("detail",send),e=>e instanceof FranceApiRequestError
    &&e.message==="legifrance.request_deferred"&&e.retryAt===start+2*FRANCE_API_SPACING_MS);
  assert.deepEqual(waits,[FRANCE_API_SPACING_MS,1,FRANCE_API_SPACING_MS]);
  assert.deepEqual(sent,[start,start+FRANCE_API_SPACING_MS]);
});
test("PISTE token 429 prevents search and concurrent governors cannot shorten active request hold",async(t)=>{
  const f=fixture(t);let at=Date.parse(now),calls=0;
  const options={db:f.ingest,clock:()=>at,sleep:async(ms:number)=>{at+=ms;}};
  const client=createFranceLegifranceClient(config,async()=>{
    calls++;return new Response(null,{status:429});
  },undefined,options);
  await assert.rejects(client.discover(date,date),e=>e instanceof FranceApiRequestError&&e.endpoint==="oauth");
  assert.equal(calls,1);
  at+=FRANCE_API_RATE_LIMIT_FALLBACK_MS;
  const one=createFranceRequestGovernor(f.ingest,options),two=createFranceRequestGovernor(f.ingest,options);
  let release!:()=>void,entered!:()=>void;
  const started=new Promise<void>(r=>{entered=r;});
  const first=one("detail",async()=>{entered();await new Promise<void>(r=>{release=r;});return "done";});
  await started;
  await assert.rejects(two("search",async()=>{throw Error("must not send");}),e=>e instanceof FranceApiRequestError&&e.message==="legifrance.request_deferred");
  release();assert.equal(await first,"done");
  assert.equal(f.ingest.rows("source_request_governor_states")[0].next_request_not_before,new Date(at+FRANCE_API_SPACING_MS).toISOString());
});
test("scheduled claims skip France cooldown and old 429 but never other countries or downstream work",async(t)=>{
  const f=fixture(t);const at=Date.parse(now),hour=FRANCE_API_RATE_LIMIT_FALLBACK_MS;
  const add=async(stage:"discovery"|"crawl"|"normalize",sourceKey:string,key:string)=>{
    return (await registerIngestStageJob(f.ingest,{stage,articleId:key,sourceKey,sourceVersion:key,contentHash:key,now})).job;
  };
  const fr=await add("discovery",source,"fr-discovery"),es=await add("discovery","es-tribunal-constitucional","es-discovery");
  const frCrawl=await add("crawl",source,"fr-crawl"),deCrawl=await add("crawl","de-bverfg","de-crawl"),normal=await add("normalize",source,"fr-normalize");
  const claim=(stage:"discovery"|"crawl"|"normalize",time=now,jobId?:string)=>claimIngestStageJobs(f.ingest,{
    stage,workerId:"fixture",limit:10,leaseSeconds:300,now:time,respectFranceApiCooldown:true,...(jobId?{jobId}:{})});
  f.ingest.db.prepare("INSERT INTO source_request_governor_states(source_key,last_request_started_at,next_request_not_before,updated_at) VALUES(?,?,?,?)")
    .run(FRANCE_API_GOVERNOR_KEY,now,new Date(at+2*hour).toISOString(),now);
  assert.deepEqual((await claim("discovery")).map(x=>x.id),[es.id]);
  assert.deepEqual((await claim("crawl")).map(x=>x.id),[deCrawl.id]);
  assert.deepEqual((await claim("normalize")).map(x=>x.id),[normal.id]);
  assert.equal(f.ingest.rows("ingest_stage_jobs").find(x=>x.id===fr.id)?.attempt_count,0);
  assert.equal(f.ingest.rows("ingest_stage_jobs").find(x=>x.id===frCrawl.id)?.attempt_count,0);
  assert.equal((await claim("discovery",now,fr.id)).length,0);
  f.ingest.db.prepare("UPDATE source_request_governor_states SET next_request_not_before=?").run(now);
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET last_error_summary='legifrance.http_429',attempt_count=2 WHERE id=?").run(fr.id);
  assert.equal((await claim("discovery",new Date(at+hour-1).toISOString(),fr.id)).length,0);
  assert.equal((await claim("crawl",new Date(at+hour-1).toISOString(),frCrawl.id)).length,0);
  assert.equal((await claim("discovery",new Date(at+hour).toISOString(),fr.id))[0]?.attempt_count,3);
});
test("PISTE legacy auth rejection initializes shared cooldown before any request",async(t)=>{
  const f=fixture(t),at=Date.parse(now);
  const {job}=await registerIngestStageJob(f.ingest,{stage:"discovery",articleId:"legacy-fr",sourceKey:source,sourceVersion:"legacy",contentHash:"legacy",now});
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET last_error_summary='legifrance.http_401',attempt_count=3 WHERE id=?").run(job.id);
  const governor=createFranceRequestGovernor(f.ingest,{clock:()=>at+1000,sleep:async()=>{}});
  await assert.rejects(governor("oauth",async()=>{throw Error("must not call provider");}),
    e=>e instanceof FranceApiRequestError&&e.message==="legifrance.request_deferred"&&e.retryAt===at+FRANCE_API_RATE_LIMIT_FALLBACK_MS);
  const state=f.ingest.rows("source_request_governor_states")[0];
  assert.equal(state.last_request_started_at,null);
  assert.equal(state.next_request_not_before,new Date(at+FRANCE_API_RATE_LIMIT_FALLBACK_MS).toISOString());
  assert.equal(f.ingest.rows("ingest_stage_jobs")[0].attempt_count,3);
});
test("PISTE governor database failure never sends a provider request",async(t)=>{
  const f=fixture(t);
  f.ingest.beforeStatement=()=>{throw Error("fixture storage unavailable");};
  let calls=0;
  const client=createFranceLegifranceClient(config,async()=>{calls++;return Response.json({});},undefined,{db:f.ingest});
  await assert.rejects(client.discover(date,date),/fixture storage unavailable/);
  assert.equal(calls,0);
});
test("PISTE provider rejection is persisted as a fenced delayed retry, not a successful empty discovery",async t=>{
  for(const status of [429,401]){
    const f=fixture(t),started=new Date().toISOString();
    const bucket:IngestStageRawBucket={async put(key,value){f.raw.set(key,value);},async get(key){
      const value=f.raw.get(key);return value?{arrayBuffer:async()=>new Uint8Array(value).buffer}:null;
    }};
    await enqueueIngestStageDiscovery(f.ingest,bucket,{sourceKey:source,limit:1,now:started});
    const [job]=await claimIngestStageJobs(f.ingest,{stage:"discovery",workerId:"fixture",limit:1,leaseSeconds:300,now:started});
    assert.ok(job);
    let calls=0,acks=0,retries=0;
    const handlers=createIngestStageHandlers({crawlerBindings:f.bindings,rawBucket:bucket,
      fetch:async(input)=>{calls++;assert.equal(String(input),FRANCE_LEGIFRANCE_TOKEN);return new Response(null,{status,headers:{"retry-after":"7200"}});},
      e2e:{sources:[source],search:f.search,verification:{apiBaseUrl:"https://fixture.example/api",deploymentRef:"fixture:rate-limit"}}});
    const message=buildIngestStageQueueMessage({stage:job.stage,jobId:job.id,articleId:job.article_id,sourceVersion:job.source_version,
      contentHash:job.content_hash,fencingToken:job.claimed_fencing_token!,enqueuedAt:started});
    const result=await consumeIngestStageBatch({queue:INGEST_STAGE_QUEUES.discovery,messages:[{body:message,ack:()=>{acks++;},retry:()=>{retries++;}}]},
      {gate:resolveIngestStageRolloutGate(true,"production",INGEST_STAGE_NAMES.join(",")),ingestDb:f.ingest,coreDb:f.core,
        handlers,now:started,clock:()=>new Date().toISOString(),env:{},invalidRetryDelaySeconds:60});
    assert.equal(result.retried,1);assert.equal(result.completed,0);assert.equal(calls,1);assert.equal(acks,1);assert.equal(retries,0);
    const row=f.ingest.rows("ingest_stage_jobs")[0];
    assert.equal(row.status,"pending");assert.equal(row.attempt_count,1);
    assert.equal(row.last_failure_retryable,1);assert.equal(row.result_ref,null);
    assert.equal(row.last_error_code,status===429?"legifrance.rate_limited":"legifrance.auth_rejected");
    assert.equal(row.last_error_summary,"legifrance.http_"+status+" endpoint=oauth");
    assert.ok(Date.parse(String(row.next_attempt_at))>=Date.parse(started)+7200000);
    assert.equal(f.ingest.rows("ingest_stage_jobs").length,1);
    assert.equal(f.ingest.rows("ingest_discovery_items_v1").length,0);
  }
});
test("partition multi-date inventories before unstable equal-date pagination",async()=>{
  const days=["2026-12-02","2026-12-03"];
  const items=Array.from({length:120},(_,i)=>{
    const day=days[i%2],n=i+200;
    const row=hit(n);
    return {...row,date:Date.parse(day),titles:[{...row.titles[0],title:"Décision 2026-"+n+" L - "+(i%2?"3":"2")+" décembre 2026 - fixture"}]};
  });
  const ranges:string[]=[];
  const client=createFranceLegifranceClient(config,async(input,init)=>{
    if(String(input)===FRANCE_LEGIFRANCE_TOKEN)return Response.json({access_token:"fixture-token"});
    const req=JSON.parse(String(init?.body)).recherche;
    const {start,end}=req.filtres[0].dates;
    ranges.push(start+"/"+end);
    assert.equal(req.pageNumber,1);
    const rows=items.filter(x=>x.date>=Date.parse(start)&&x.date<=Date.parse(end));
    return Response.json({totalResultNumber:rows.length,results:rows.slice(0,100)});
  },async()=>{});
  const result=await client.discover(days[0],days[1]);
  assert.equal(result.total,120);assert.equal(new Set(result.items.map(i=>i.id)).size,120);
  assert.equal(result.pages,3);assert.deepEqual(ranges,[days.join("/"),days[0]+"/"+days[0],days[1]+"/"+days[1]]);
});
test("missing credentials, incomplete inventory, duplicate IDs, other fonds and invalid dates fail closed",async()=>{
  assert.equal(franceCollectionMode({}),"website");
  assert.throws(()=>createFranceLegifranceClient({}),/credentials_missing/);
  assert.throws(()=>buildFranceConstitSearch("2026-02-30",date,1),/invalid_search/);
  assert.throws(()=>parseFranceConstitSearchPage({totalResultNumber:1,results:[{...hit(1),titles:[{id:"JURITEXT000000000001",title:"Décision n° 2026-1 L"}]}]},date,date),/invalid_search_identity/);
  for(const results of [[hit(1)],[hit(1),hit(1)]]) {
    const client=createFranceLegifranceClient(config,transport([],[],()=>({totalResultNumber:2,results})),async()=>{});
    await assert.rejects(client.discover(date,date),/search_(incomplete|duplicate_id)/);
  }
  const redirect=createFranceLegifranceClient(config,async()=>new Response(null,{status:302,headers:{location:"https://example.com"}}),async()=>{});
  await assert.rejects(redirect.discover(date,date),/http_302/);
});
test("detail must match exact official ID, docket, date and body",()=>{
  const expected=identity(343);
  assert.equal(parseFranceConstitDetail(detail(343),expected,x=>x).text,body);
  assert.throws(()=>parseFranceConstitDetail(detail(344),expected,x=>x),/identity_mismatch/);
  assert.throws(()=>parseFranceConstitDetail(detail(343,"QPC"),expected,x=>x),/identity_mismatch/);
  assert.throws(()=>parseFranceConstitDetail({...detail(343),text:{...detail(343).text,dateTexte:Date.parse("2026-12-02")}},expected,x=>x),/date_mismatch/);
  assert.throws(()=>parseFranceConstitDetail(detail(343,"L",""),expected,x=>x),/body_unavailable/);
});
test("live CONSTIT title format supplies the decision date when search date is null",()=>{
  const title="Décision 2026-1234 QPC - 20 novembre 2026 - Validation législative - Non conformité totale";
  const rows=parseFranceConstitSearchPage({totalResultNumber:1,results:[{date:null,nature:"qpc",titles:[{id:"CONSTEXT000055127822",cid:"CONSTEXT000055127822",title}]}]},"2026-11-20","2026-12-04").rows;
  assert.equal(rows[0].date,"2026-11-20");
  assert.equal(rows[0].caseNumber,"2026-1234 QPC");
  const response={text:{id:rows[0].id,titre:title,dateTexte:1795132800000,ecli:"ECLI:FR:CC:2026:2026.1234.QPC",juridiction:"Conseil constitutionnel",texte:body}};
  assert.equal(parseFranceConstitDetail(response,rows[0],x=>x).text,body);
  assert.throws(()=>parseFranceConstitDetail({text:{...response.text,juridiction:"Cour de cassation"}},rows[0],x=>x),/detail_court_mismatch/);
  assert.throws(()=>parseFranceConstitSearchPage({totalResultNumber:1,results:[{date:null,titles:[{id:rows[0].id,title:"Décision 2026-1234 QPC - sujet du 20 novembre 2026"}]}]},"2026-11-20","2026-12-04"),/invalid_decision_identity/);
});
test("live ORGA-rapp title maps to the official ORGA decision stem",()=>{
  const title="Décision 2026-169 ORGA-rapp - 08 octobre 2026 - Nomination de rapporteurs adjoints";
  const row=parseFranceConstitSearchPage({totalResultNumber:1,results:[{date:null,nature:"orga",titles:[{id:"CONSTEXT000054998622",title}]}]},"2026-10-01","2026-12-04").rows[0];
  assert.equal(row.caseNumber,"2026-169 ORGA");
  assert.equal(row.referenceStem,"2026169orga");
  assert.equal(row.date,"2026-10-08");
});
test("live AN-CNCCFP search titles identify the existing official AN decisions",()=>{
  const examples=[
    {id:"CONSTEXT000055239471",n:6575,subject:"A.N., Français établis hors de France, 5e circ."},
    {id:"CONSTEXT000055239472",n:6576,subject:"A.N., Paris, 2e circ."},
    {id:"CONSTEXT000055239473",n:6577,subject:"A.N., Loiret, 1re circ."},
    {id:"CONSTEXT000055239474",n:6578,subject:"A.N., Haute-Savoie, 3e circ."},
  ];
  const results=examples.map(x=>({date:null,nature:"an",titles:[{id:x.id,cid:x.id,title:"Décision 2026-"+x.n+" AN-CNCCFP - 27 novembre 2026 - "+x.subject}]}));
  const rows=parseFranceConstitSearchPage({totalResultNumber:4,results},"2026-11-27","2026-12-13").rows;
  assert.equal(new Set(rows.map(x=>x.referenceStem)).size,4);
  for(const [i,row] of rows.entries()){
    const x=examples[i];
    assert.equal(row.id,x.id);assert.equal(row.caseNumber,"2026-"+x.n+" AN");
    assert.equal(row.referenceStem,"2026"+x.n+"an");assert.equal(row.date,"2026-11-27");
    const owner={id:"existing-"+x.n,canonical_url:"https://www.conseil-constitutionnel.fr/decision/2026/2026"+x.n+"AN.htm",original_title:"Décision n° 2026-"+x.n+" AN du 27 novembre 2026",original_published_at:"2026-11-27",content_hash:"existing",status:"summarized"};
    assert.equal(matchFranceLegifranceOwner([owner],row)?.id,owner.id);
    // Synthetic detail fixture exercises the unchanged ECLI/date/ID checks.
    const fixture={text:{id:x.id,titre:row.title,dateTexte:Date.parse(row.date),ecli:"ECLI:FR:CC:2026:2026."+x.n+".AN",juridiction:"Conseil constitutionnel",texte:body}};
    assert.equal(parseFranceConstitDetail(fixture,row,v=>v).identity.caseNumber,row.caseNumber);
    assert.throws(()=>parseFranceConstitDetail({text:{...fixture.text,ecli:"ECLI:FR:CC:2026:2026."+x.n+".QPC"}},row,v=>v),/invalid_decision_identity/);
    assert.throws(()=>parseFranceConstitDetail({text:{...fixture.text,id:examples[(i+1)%4].id}},row,v=>v),/detail_identity_mismatch/);
  }
  for(const heading of ["2026-6578 QPC-CNCCFP","2026-6578 AN-UNKNOWN","2026-6578 R AN-CNCCFP","2026-6577/6578 AN-CNCCFP"]){
    assert.throws(()=>parseFranceConstitSearchPage({totalResultNumber:1,results:[{date:null,titles:[{id:examples[3].id,title:"Décision "+heading+" - 27 novembre 2026 - fixture"}]}]},"2026-11-27","2026-12-13"),/invalid_decision_identity/);
  }
});
test("live recusal and rectification identities stay distinct from main judgments",()=>{
  const examples=[
    {id:"CONSTEXT000054952975",title:"Décision 2026-910-2 DC - 14 août 2026 - Demande de récusation",date:"2026-08-14",caseNumber:"2026-910-2 DR DC",stem:"20269102drdc",ecli:"ECLI:FR:CC:2026:2026.910.2.DR.DC"},
    {id:"CONSTEXT000054952974",title:"Décision 2026-910-1 DC - 14 août 2026 - Demande de récusation",date:"2026-08-14",caseNumber:"2026-910-1 DR DC",stem:"20269101drdc",ecli:"ECLI:FR:CC:2026:2026.910.1.DR.DC"},
    {id:"CONSTEXT000053378292",title:"Décision 2025-6561 R AN - 12 décembre 2025 - Rejet",date:"2025-12-12",caseNumber:"2025-6561 R AN",stem:"20256561ran",ecli:"ECLI:FR:CC:2025:2025.6561.R.AN"},
    {id:"CONSTEXT000051185642",title:"Décision 2024-6306 R AN - 13 février 2025 - Rejet",date:"2025-02-13",caseNumber:"2024-6306 R AN",stem:"20246306ran",ecli:"ECLI:FR:CC:2025:2024.6306.R.AN"},
  ];
  for(const x of examples) {
    const row=parseFranceConstitSearchPage({totalResultNumber:1,results:[{date:null,titles:[{id:x.id,title:x.title}]}]},"2025-01-01","2026-12-04").rows[0];
    assert.equal(row.caseNumber,x.caseNumber);assert.equal(row.referenceStem,x.stem);assert.equal(row.date,x.date);
    assert.equal(parseFranceConstitDetail({text:{id:x.id,titre:x.title,dateTexte:Date.parse(x.date),ecli:x.ecli,texte:body}},row,v=>v).text,body);
  }
});
test("existing Conseil URL is the same owner even with a stale date; ambiguous owner is rejected",()=>{
  const owner={id:articleId,canonical_url:"https://www.conseil-constitutionnel.fr/decision/2026/2026343L.htm",original_title:"legacy",original_published_at:"2026-12-04",content_hash:"legacy",status:"summarized"};
  assert.equal(matchFranceLegifranceOwner([owner],identity(343))?.id,articleId);
  assert.equal(franceApiCandidate(identity(343),owner).url,owner.canonical_url);
  assert.throws(()=>matchFranceLegifranceOwner([owner,{...owner,id:"duplicate"}],identity(343)),/duplicate_core_owner/);
});
test("native discovery retains all API results; new cases persist proof and distinct identical bodies",async(t)=>{
  const f=fixture(t),legacy="https://www.conseil-constitutionnel.fr/decision/2026/2026343L.htm";
  f.core.db.prepare("UPDATE articles SET canonical_url=?,original_url=?,original_published_at=?").run(legacy,legacy,"2026-12-04");
  const before=f.core.rows("articles")[0],calls:string[]=[];
  const fetcher=transport([hit(343),hit(344),hit(345)],calls);
  const found=await discoverNativeStageCandidates(source,f.bindings,{now:new Date(now),limit:1,retainAllObserved:true,fetch:fetcher});
  assert.equal(found.length,3);assert.equal(found[0].url,legacy);
  const crawl=await crawlNativeStageCandidate(found[0],f.bindings,{fetch:fetcher});
  const preserved=await persistNativeStageRecord(crawl.candidate,crawl.text,f.bindings,{runId:"legacy",fetchedAt:now});
  assert.equal(preserved.outcome,"preserved");
  assert.deepEqual(f.core.rows("articles")[0],before);
  for(const candidate of found.slice(1)){
    const got=await crawlNativeStageCandidate(candidate,f.bindings,{fetch:fetcher});
    assert.equal(got.fetched,true);
    await assert.rejects(persistNativeStageRecord(got.candidate,got.text+"different",f.bindings,{runId:"tamper",fetchedAt:now}),/detail_evidence_invalid/);
    const result=await persistNativeStageRecord(got.candidate,got.text,f.bindings,{runId:"api",fetchedAt:now});
    assert.equal(result.outcome,"inserted");
    const row=f.core.rows("articles").find(x=>x.id===result.articleId)!;
    assert.equal(row.canonical_url,candidate.url);
    assert.equal(row.original_published_at,date+"T00:00:00.000Z");
    assert.equal(row.status,"cleaned");
    assert.equal(row.lifecycle_collection_state,"source_text_ready");
    assert.equal(await franceLegifranceEvidenceMatches({url:String(row.canonical_url),title:String(row.original_title),publishedAt:row.original_published_at,text:String(row.cleaned_text),metadata:row.source_metadata}),true);
    const oldWeb={...got.candidate,url:"https://www.conseil-constitutionnel.fr/decision/2026/"+String((got.candidate.metadata.legifrance as {referenceStem:string}).referenceStem)+".htm",metadata:{collection:{publishable:true,sourceTextAvailable:true,sourceUrlVerified:true}}};
    assert.equal((await persistNativeStageRecord(oldWeb,got.text,f.bindings,{runId:"queued-web",fetchedAt:now})).outcome,"preserved");
  }
  assert.equal(f.core.rows("articles").length,3);
  assert.ok(calls.every(u=>u.startsWith(FRANCE_LEGIFRANCE_ROOT)||u===FRANCE_LEGIFRANCE_TOKEN));
});
test("verified CONSTIT proof survives automatic publication, immutable version and public search verification",async(t)=>{
  const f=fixture(t),candidate=franceApiCandidate(identity(343),null);
  const got=await crawlNativeStageCandidate(candidate,f.bindings,{fetch:transport([hit(343)])});
  const url=franceConstitUrl(id(343));
  f.core.db.prepare("UPDATE articles SET original_url=?,canonical_url=?,original_title=?,original_published_at=?,cleaned_text=?,source_metadata=?,summary_json=?,korean_title=?").run(
    url,url,got.candidate.title,got.candidate.publishedAt!,got.text,JSON.stringify(got.candidate.metadata),JSON.stringify({...validSummary,riskFlags:[]}),validSummary.koreanTitle);
  const request={articleId,sourceKey:source,candidateId:"native:fixture",pipelineRunId:"ingest-stage:fixture",
    sourceArtifactRef:"stages/ingest-crawl/fr/fixture.json",sourceArtifactHash:await sha256Canonical(got),
    cleanedSourceText:got.text,candidateUrl:url,canonicalUrl:url,candidateTitle:got.candidate.title,now};
  await assert.rejects(recordAutomaticApproval(f.core,{...request,candidateUrl:franceConstitUrl(id(344))}),AutomaticApprovalBlocked);
  f.core.db.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify({...got.candidate.metadata,legifrance:undefined}));
  await assert.rejects(recordAutomaticApproval(f.core,request),AutomaticApprovalBlocked);
  f.core.db.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify(got.candidate.metadata));
  const approval=await recordAutomaticApproval(f.core,request);
  const result=await publish(f.core,"legifrance-test",{e2eApproval:approval});
  const version=f.core.rows("article_content_versions_p3")[0];
  assert.equal(JSON.parse(String(version.source_metadata)).legifrance.id,id(343));
  const message={schemaVersion:1,type:"e2e-search-repair",outboxId:result.generation!.searchRepairOutboxId};
  assert.equal((await consumeSearchRepair(f.core,f.search,message)).status,"awaiting_verification");
  const apiBaseUrl="https://fixture.example/api";
  const fetcher:typeof fetch=async(input)=>handleWorldconsSearchRequest(new Request(String(input)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:f.core,searchBinding:f.search});
  assert.equal((await verifySearchRepair(f.core,f.search,message,{apiBaseUrl,fetch:fetcher,deploymentRef:"fixture:legifrance"})).status,"completed_verified");
});

test("exact missing CONSTIT recovery seeds idempotently and follows real fenced Queue handlers through search",async(t)=>{
  const f=fixture(t);
  const existing="https://www.conseil-constitutionnel.fr/decision/2026/2026343L.htm";
  f.core.db.prepare("UPDATE articles SET canonical_url=?,original_url=?").run(existing,existing);
  const original=f.core.rows("articles")[0];
  const bucket:IngestStageRawBucket={async put(key,value){f.raw.set(key,value);},async get(key){
    const value=f.raw.get(key);return value?{arrayBuffer:async()=>new Uint8Array(value).buffer}:null;
  }};
  const command:FranceRecoveryCommand={schemaVersion:1,mode:"recover-missing",decisionDate:date,ids:[id(343),id(344)]};
  const fetcher=transport([hit(343),hit(344),hit(345)]);
  const seed=(request=command)=>seedFranceRecovery({command:request,bindings:f.bindings,ingestDb:f.ingest,rawBucket:bucket,now,fetch:fetcher,pace:async()=>{}});
  for(const invalid of [{...command,ids:[id(344),id(344)]},{...command,decisionDate:"2026-02-30"},{...command,sourceKey:"us-scotus"}])
    assert.equal(parseFranceRecoveryCommand(invalid),null);
  await assert.rejects(seed({...command,ids:[id(999)]}),/not_in_official_inventory/);
  assert.equal(f.ingest.rows("ingest_stage_jobs").length,0);
  const seeded=await seed();assert.equal(seeded.observed,3);
  assert.equal(seeded.seeds[0].rootJobId,null);assert.equal(seeded.seeds[0].articleId,articleId);
  assert.ok(seeded.seeds[1].rootJobId);
  assert.deepEqual((await seed()).seeds,seeded.seeds);
  assert.equal(f.ingest.rows("ingest_stage_jobs").length,1);
  assert.deepEqual(f.core.rows("articles")[0],original);
  const gate=resolveIngestStageRolloutGate(true,"production",INGEST_STAGE_NAMES.join(","));
  const apiBaseUrl="https://fixture.example/api";
  const publicFetch:typeof fetch=async(input)=>handleWorldconsSearchRequest(new Request(String(input)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:f.core,searchBinding:f.search});
  const handlers=createIngestStageHandlers({crawlerBindings:f.bindings,rawBucket:bucket,fetch:fetcher,translation:{async summarize(articleId){
    f.core.db.prepare("UPDATE articles SET status='summarized',translation_status='translated',lifecycle_processing_state='complete',summary_json=?,korean_title=?,summarized_at=? WHERE id=?")
      .run(JSON.stringify(validSummary),validSummary.koreanTitle,now,articleId);return {status:"summarized"};
  }},e2e:{sources:[source],search:f.search,verification:{apiBaseUrl,fetch:publicFetch,deploymentRef:"fixture:france-recovery"}}});
  const sent:IngestStageQueueMessage[]=[];
  const advance=()=>advanceFranceRecovery({seed:seeded.seeds[1],ingestDb:f.ingest,coreDb:f.core,now,
    queueFor:()=>({send:async body=>{sent.push(body);}}),stageEnabled:()=>true,workerId:"fixture-recovery"});
  for(const stage of INGEST_STAGE_NAMES.slice(1)){
    const state=await advance();assert.equal(state.stage,stage);assert.equal(state.enqueued,1);
    assert.equal((await advance()).enqueued,0,"cannot send another current lease");
    const message=sent.shift()!;assert.equal(message.stage,stage);
    const result=await consumeIngestStageBatch({queue:INGEST_STAGE_QUEUES[stage],messages:[{body:message,ack:()=>{},retry:()=>{}}]},
      {gate,ingestDb:f.ingest,coreDb:f.core,now,handlers,env:{},invalidRetryDelaySeconds:60});
    assert.equal(result.completed,1,JSON.stringify(f.ingest.rows("ingest_stage_jobs").map(r=>({stage:r.stage,status:r.status,error:r.last_error_code,summary:r.last_error_summary}))));
  }
  const final=await advance();assert.equal(final.stage,"search");assert.equal(final.status,"succeeded");assert.equal(final.terminal,true);
  assert.equal(f.core.rows("articles").length,2);
  assert.equal(f.core.rows("article_publications_p3").filter(r=>r.state==="published").length,1);
  assert.equal(f.core.rows("e2e_generation_progress_v1")[0].state,"completed_verified");
  assert.equal(f.search.rows("search_fts").length,1);
  assert.deepEqual(f.core.rows("articles").find(r=>r.id===articleId),original);
  assert.equal(f.ingest.rows("ingest_stage_jobs").length,6);
  assert.equal((await seed()).seeds[1].rootJobId,seeded.seeds[1].rootJobId);
});

test("French enfance retry resolves only a machine hold after a fresh audited summary",async(t)=>{
  for(const risk of [false,true]){
    const f=fixture(t),candidate=franceApiCandidate(identity(344),null);
    const base=transport([hit(344)]);
    const got=await crawlNativeStageCandidate(candidate,f.bindings,{fetch:async(input,init)=>{
      const response=await base(input,init);
      if(!String(input).endsWith("/consult/juri"))return response;
      return Response.json(detail(344,"L",body+" Haut Conseil de la famille, de l'enfance et de l'âge."));
    }});
    const persisted=await persistNativeStageRecord(got.candidate,got.text,f.bindings,{runId:"audit-retry",fetchedAt:now});
    const target=persisted.articleId!;
    const row=()=>f.core.rows("articles").find(r=>r.id===target)!;
    const transition=async(reasonCode:string,extra:Record<string,unknown>)=>{
      const r=await transitionArticleLifecycleInD1(f.core,{articleId:target,expectedRevision:Number(row().lifecycle_revision),
        idempotencyKey:"fixture:"+reasonCode+":"+row().lifecycle_revision,actorType:"summary_worker",actorId:"m8-summary-drain",
        source:"summary.generate",reasonCode,...extra});
      assert.equal(r.ok,true,JSON.stringify(r));
    };
    await transition("legacy.summary.started",{processingState:"running"});
    const code="summary_gateway.legal_evidence_review_required",error=code+":unsubstantiated_child_claim";
    f.core.db.prepare("UPDATE articles SET status='failed_summary',translation_status='failed',review_state='needs_triage',summary_json=NULL,error_class=?,error_context=? WHERE id=?")
      .run(code,JSON.stringify({message:error}),target);
    await transition("legacy.summary.failed",{processingState:"ready",reviewState:"needs_review",
      attention:{operation:"raise",code,retryable:false,severity:"high",source:"processing"}});
    const hash=String(row().content_hash);
    const {job}=await registerIngestStageJob(f.ingest,{stage:"translate",articleId:target,sourceKey:source,sourceVersion:hash,
      contentHash:hash,payloadRef:"stages/ingest-crawl/fr/fixture.json",now});
    f.ingest.db.prepare("UPDATE ingest_stage_jobs SET status='dead_letter',claimed_fencing_token='1',attempt_count=1,last_error_code='ingest_stage.translate_call_failed',last_error_summary=? WHERE id=?").run(error,job.id);
    const ctx={coreDb:f.core,ingestDb:f.ingest};
    const command={schemaVersion:1 as const,mode:"retry-lexical-audit" as const,articleId:target,expectedContentHash:hash};
    await assert.rejects(prepareFranceAuditRetry(ctx,{...command,expectedContentHash:"a".repeat(64)}),/protected_or_changed/);
    const prepared=await prepareFranceAuditRetry(ctx,command);
    const result=await applyFranceAuditRetry(ctx,prepared,async()=>{
      await transition("legacy.summary.started",{processingState:"running"});
      const summary={...validSummary,originalTitle:got.candidate.title,koreanTitle:"가족·아동·고령 관련 결정",
        riskFlags:risk?["source_text_incomplete"]:[],aiMetadata:{provider:"cloudflare-ai-gateway",model:"fixture",generatedAt:new Date().toISOString()}};
      f.core.db.prepare("UPDATE articles SET status='summarized',translation_status='translated',translation_provider='cloudflare-ai-gateway',review_state='summarized',summary_json=?,korean_title=?,error_class=NULL,error_context=NULL WHERE id=?")
        .run(JSON.stringify(summary),summary.koreanTitle,target);
      await transition("legacy.summary.completed",{processingState:"complete"});
    });
    assert.equal(result.state,risk?"fresh_summary_audit_failed":"summary_verified");
    assert.equal(row().lifecycle_review_state,risk?"needs_review":"unreviewed");
    assert.equal(f.ingest.rows("ingest_stage_jobs")[0].status,risk?"dead_letter":"pending");
    assert.equal(f.core.rows("article_publications_p3").length,0);
  }
});

