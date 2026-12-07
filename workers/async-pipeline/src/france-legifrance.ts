import {
  FRANCE_LEGIFRANCE_POLICY, FRANCE_LEGIFRANCE_ROOT, FRANCE_LEGIFRANCE_TOKEN, FRANCE_LEGIFRANCE_SOURCE,
  franceRecord, franceConstitId, franceConstitUrl, franceConstitUrlId, franceDateOnly, franceDecisionReference,
  franceTitleDecisionDate, franceConseilPath, franceConstitEcliMatches, franceLegifranceTextHash,
} from "../../../lib/ingest/france-legifrance-identity";
import type { NativeCrawlerBindings, NativeStageCandidate } from "./native-crawler";
import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";
import { createFranceRequestGovernor, FranceApiRequestError, franceResponseError, FRANCE_API_SPACING_MS, type FranceGovernorOptions, type FranceRequestEndpoint } from "./france-legifrance-governor";

type FranceSecretBinding = string | { get(): Promise<string> };
export interface FranceLegifranceEnvironment {
  WORLDCONS_FRANCE_LEGIFRANCE_MODE?: string;
  LEGIFRANCE_CLIENT_ID?: FranceSecretBinding;
  LEGIFRANCE_CLIENT_SECRET?: FranceSecretBinding;
}
// CONSTIT publication can lag the court website by more than two weeks.
// Retain a bounded overlapping window rather than advance a decision-date
// cursor past a decision that has not reached the API index yet.
export const FRANCE_LEGIFRANCE_RANGE_DAYS = 180;
export function franceCollectionMode(env: FranceLegifranceEnvironment): "website" | "api" {
  const mode=env.WORLDCONS_FRANCE_LEGIFRANCE_MODE ?? "website";
  if (mode !== "website" && mode !== "api") throw Error("legifrance.invalid_mode");
  return mode;
}
export function franceApiConfigured(env: FranceLegifranceEnvironment): boolean {
  const present=(value:FranceSecretBinding|undefined)=>typeof value==="string"?!!value.trim():typeof value?.get==="function";
  return present(env.LEGIFRANCE_CLIENT_ID) && present(env.LEGIFRANCE_CLIENT_SECRET);
}
async function readFranceSecret(value:FranceSecretBinding|undefined) {
  let secret:string|undefined;
  try { secret=typeof value==="string"?value:await value?.get(); }
  catch { throw Error("legifrance.secret_binding_unavailable"); }
  if(typeof secret!=="string"||!secret.trim()||/[\r\n]/u.test(secret))throw Error("legifrance.credentials_missing");
  return secret;
}
const PAGE_SIZE=100;
const MAX_PAGES=20;
const MAX_BYTES=8*1024*1024;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
type Row=Record<string,unknown>;

async function boundedJson(fetcher:typeof fetch,url:string,init:RequestInit,endpoint:FranceRequestEndpoint,clock:()=>number) {
  const signal=AbortSignal.timeout(20_000);
  let response:Response;
  try { response=await fetcher(url,{...init,redirect:"manual",signal}); }
  catch { throw new FranceApiRequestError("legifrance.transport_unavailable",endpoint,clock()+60_000); }
  if (!response.ok) {
    const status=response.status;
    await response.body?.cancel().catch(()=>undefined);
    throw franceResponseError(status,endpoint,response.headers.get("retry-after"),clock());
  }
  if (!response.body) throw Error("legifrance.invalid_response");
  const len=response.headers.get("content-length");
  if(len!==null&&(!/^\d+$/u.test(len)||Number(len)>MAX_BYTES)) { await response.body.cancel().catch(()=>undefined);throw Error("legifrance.response_limit"); }
  const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
  const cancel=()=>{void reader.cancel().catch(()=>undefined);};
  signal.addEventListener("abort",cancel,{once:true});
  let bytes=0,raw="";
  try {
    for (;;) {
      signal.throwIfAborted();
      const next=await reader.read();
      signal.throwIfAborted();
      if(next.done)break;
      bytes+=next.value.byteLength;
      if(bytes>MAX_BYTES)throw Error("legifrance.response_limit");
      raw+=decoder.decode(next.value,{stream:true});
    }
    raw+=decoder.decode();
    const parsed:unknown=JSON.parse(raw);
    if (!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("legifrance.invalid_response");
    return parsed as Row;
  } catch(error) {
    if(signal.aborted)throw new FranceApiRequestError("legifrance.transport_unavailable",endpoint,clock()+60_000);
    if(error instanceof Error&&error.message==="legifrance.response_limit")throw error;
    throw Error("legifrance.invalid_response");
  } finally { signal.removeEventListener("abort",cancel);await reader.cancel().catch(()=>undefined);reader.releaseLock(); }
}

export function buildFranceConstitSearch(from:string,to:string,page:number) {
  if(franceDateOnly(from)!==from||franceDateOnly(to)!==to||from>to||!Number.isInteger(page)||page<1||page>MAX_PAGES)throw Error("legifrance.invalid_search");
  return {fond:"CONSTIT",recherche:{
    // The provider's documented all-items wildcard, not a relevance keyword.
    champs:[{typeChamp:"ALL",operateur:"ET",criteres:[{typeRecherche:"UN_DES_MOTS",valeur:"*",operateur:"ET",proximite:2}]}],
    filtres:[{facette:"DATE_DECISION",dates:{start:from,end:to}}],
    fromAdvancedRecherche:false,pageNumber:page,pageSize:PAGE_SIZE,
    operateur:"ET",sort:"DATE_DESC",secondSort:"ID",typePagination:"DEFAUT",
  }};
}

export interface FranceLegifranceIdentity {
  id:string; title:string; date:string; caseNumber:string; referenceStem:string;
  ecli?:string;
}
export interface FranceLegifranceOwner {
  id:string; canonical_url:string; original_title:string|null; original_published_at:string|null;
  content_hash:string|null; status:string; api_id?:string|null; api_ecli?:string|null;
}
function titleValue(value:unknown):string {
  return typeof value==="string"?value.replace(/<\/?(?:em|mark|strong|b)\b[^>]*>/giu,"").trim():"";
}
function identity(id:unknown,title:unknown,date:unknown,ecli?:unknown):FranceLegifranceIdentity {
  const text=titleValue(title),ref=franceDecisionReference(text),d=franceDateOnly(date),sid=franceConstitId(id);
  if(!sid||!ref||!d||!text||!franceConstitEcliMatches(ecli,ref,d))throw Error("legifrance.invalid_decision_identity");
  const headingDate=franceTitleDecisionDate(text);
  if(headingDate&&headingDate!==d)throw Error("legifrance.decision_date_mismatch");
  return {id:sid,title:text,date:d,caseNumber:ref.caseNumber,referenceStem:ref.stem,
    ...(typeof ecli==="string"&&ecli?{ecli}:{})};
}
export function parseFranceConstitSearchPage(payload:unknown,from:string,to:string) {
  const r=franceRecord(payload);
  if(!Number.isSafeInteger(r.totalResultNumber)||Number(r.totalResultNumber)<0||!Array.isArray(r.results))throw Error("legifrance.invalid_search_response");
  const rows:FranceLegifranceIdentity[]=[];
  for(const item of r.results) {
    const hit=franceRecord(item);
    if(!Array.isArray(hit.titles)||!hit.titles.length)throw Error("legifrance.invalid_search_identity");
    const titles=hit.titles.map(franceRecord);
    const ids=new Set(titles.flatMap(t=>[t.id,t.cid].filter(franceConstitId) as string[]));
    if(ids.size!==1||titles.some(t=>[t.id,t.cid].some(v=>typeof v==="string"&&/^(?:JURITEXT|CETATEXT|LEGITEXT)/u.test(v))))throw Error("legifrance.invalid_search_identity");
    const id=[...ids][0];
    const matches=titles.filter(t=>t.id===id||t.cid===id);
    const title=matches.find(t=>franceDecisionReference(titleValue(t.title)))?.title;
    // Observed in the live CONSTIT response: date=null, and the date is
    // embedded in the official title. Only use that exact heading format
    // when structured decision date is absent, not a date in the subject.
    const structuredDate=hit.dateDecision??hit.date;
    const parsed=identity(id,title,structuredDate??franceTitleDecisionDate(titleValue(title)),hit.ecli);
    if(parsed.date<from||parsed.date>to)throw Error("legifrance.search_date_outside_window");
    rows.push(parsed);
  }
  return {total:Number(r.totalResultNumber),rows};
}
export function parseFranceConstitDetail(payload:unknown,expected:FranceLegifranceIdentity,cleanHtml:(text:string)=>string) {
  const r=franceRecord(payload),text=franceRecord(r.text);
  if(text.juridiction!==undefined&&text.juridiction!==null&&String(text.juridiction).trim().toLowerCase()!=="conseil constitutionnel")throw Error("legifrance.detail_court_mismatch");
  const got=identity(text.id,text.titre,text.dateTexte??text.dateDecision,text.ecli);
  if(got.id!==expected.id||got.referenceStem!==expected.referenceStem||got.date!==expected.date||
     (got.ecli&&expected.ecli&&got.ecli.toUpperCase()!==expected.ecli.toUpperCase()))throw Error("legifrance.detail_identity_mismatch");
  const body=typeof text.texte==="string"&&text.texte.trim()?cleanHtml(text.texte):typeof text.texteHtml==="string"?cleanHtml(text.texteHtml):"";
  if(!body.trim())throw Error("legifrance.official_body_unavailable");
  // Dereferencing is not a doctrinal-relevance signal. Retain the provider's
  // field as provenance, without equating it to a legal publication ban.
  return {identity:got,text:body, ...(typeof r.dereferenced==="boolean"?{dereferenced:r.dereferenced}:{}),
    ...(typeof text.nature==="string"?{nature:text.nature}:{}),
    ...(typeof text.nor==="string"&&text.nor?{nor:text.nor}:{})};
}
export function createFranceLegifranceClient(env:FranceLegifranceEnvironment,fetcher:typeof fetch=fetch,pace?:()=>Promise<void>,
  governor?:FranceGovernorOptions&{db:D1RuntimeDatabase}) {
  if(!franceApiConfigured(env))throw Error("legifrance.credentials_missing");
  const clock=governor?.clock??Date.now;
  const governed=governor?createFranceRequestGovernor(governor.db,governor):null;
  const request=async(url:string,init:RequestInit,endpoint:FranceRequestEndpoint)=>{
    const run=()=>boundedJson(fetcher,url,init,endpoint,clock);
    if(governed)return governed(endpoint,run);
    // Only standalone parser fixtures use an injected pace without a D1
    // binding. All production entry points pass the shared governor.
    await (pace??(()=>sleep(FRANCE_API_SPACING_MS)))();
    return run();
  };
  let token:string|null=null;
  async function getToken(){
    if(token)return token;
    const clientId=await readFranceSecret(env.LEGIFRANCE_CLIENT_ID);
    const clientSecret=await readFranceSecret(env.LEGIFRANCE_CLIENT_SECRET);
    const data=await request(FRANCE_LEGIFRANCE_TOKEN,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded","accept":"application/json","user-agent":"WorldCons/1.0"},
      body:new URLSearchParams({grant_type:"client_credentials",client_id:clientId,client_secret:clientSecret,scope:"openid"})},"oauth");
    if(typeof data.access_token!=="string"||!data.access_token||/[\r\n]/u.test(data.access_token)||
        (typeof data.token_type==="string"&&data.token_type.toLowerCase()!=="bearer"))throw Error("legifrance.invalid_token");
    token=data.access_token;return token;
  }
  async function post(path:"/search"|"/consult/juri",body:unknown){
    const auth=await getToken();
    return request(FRANCE_LEGIFRANCE_ROOT+path,{method:"POST",
      headers:{authorization:"Bearer "+auth,"content-type":"application/json","accept":"application/json","user-agent":"WorldCons/1.0"},
      body:JSON.stringify(body)},path==="/search"?"search":"detail");
  }
  return {
    // Only the account-IAM read-only probe calls this. Never return tokens,
    // provider errors, full judgment text or unrestricted response fields.
    async inspectContract(from:string,to:string) {
      const response=await post("/search",buildFranceConstitSearch(from,to,1));
      const safe=(v:unknown)=>typeof v==="string"?v.slice(0,320):typeof v==="number"||typeof v==="boolean"?v:null;
      const fields=(r:Row)=>Object.fromEntries(Object.entries(r).filter(([k])=>/^(?:id|cid|titre|title|date|dateDecision|dateTexte|ecli|nature|num|numero|nor|juridiction|typeDecision|url|urlCc)$/i.test(k)).map(([k,v])=>[k,safe(v)]));
      const rows=Array.isArray(response.results)?response.results.map(franceRecord):[];
      const describe=(row:Row)=>({keys:Object.keys(row),fields:fields(row),titles:Array.isArray(row.titles)?row.titles.slice(0,4).map(t=>({keys:Object.keys(franceRecord(t)),fields:fields(franceRecord(t))})):null});
      const sample=rows.slice(0,5).map(describe);
      const failures: Array<{error:string;row:ReturnType<typeof describe>}>= [];
      let observed=0;
      const inspectRows=(items:Row[])=>{
        observed+=items.length;
        for(const row of items) {
          try {parseFranceConstitSearchPage({totalResultNumber:1,results:[row]},from,to);}
          catch(e) {if(failures.length<20)failures.push({error:e instanceof Error?e.message:"invalid",row:describe(row)});}
        }
      };
      inspectRows(rows);
      if(typeof response.totalResultNumber==="number"&&response.totalResultNumber<=PAGE_SIZE*MAX_PAGES)
        for(let page=2;page<=Math.ceil(response.totalResultNumber/PAGE_SIZE);page++) {
          const next=await post("/search",buildFranceConstitSearch(from,to,page));
          if(Array.isArray(next.results))inspectRows(next.results.map(franceRecord));
        }
      const firstId=rows.flatMap(r=>Array.isArray(r.titles)?r.titles.flatMap(t=>[franceRecord(t).id,franceRecord(t).cid]):[]).find(franceConstitId);
      let detail:unknown=null;
      if(typeof firstId==="string") {
        try {
          const raw=await post("/consult/juri",{textId:firstId});
          detail={keys:Object.keys(raw),fields:fields(raw),children:Object.entries(raw).filter(([,v])=>v&&typeof v==="object"&&!Array.isArray(v)).slice(0,8).map(([key,value])=>({key,keys:Object.keys(franceRecord(value)),fields:fields(franceRecord(value)),bodyLengths:Object.fromEntries(Object.entries(franceRecord(value)).filter(([k,v])=>/texte|text|content/i.test(k)&&typeof v==="string").map(([k,v])=>[k,(v as string).length]))}))};
        } catch(e) {detail={error:e instanceof Error&&/^legifrance\.[a-z0-9_]+$/u.test(e.message)?e.message:"legifrance.probe_failed"};}
      }
      return {keys:Object.keys(response),total:safe(response.totalResultNumber),observed,sample,failures,detail};
    },
    async discover(from:string,to:string) {
      const found=new Map<string,FranceLegifranceIdentity>();
      let requests=0;
      const read=async(start:string,end:string,page:number)=>{
        if(++requests>64)throw Error("legifrance.search_request_limit");
        return parseFranceConstitSearchPage(await post("/search",buildFranceConstitSearch(start,end,page)),start,end);
      };
      const add=(rows:FranceLegifranceIdentity[])=>{
        for(const row of rows) {
          if(found.has(row.id))throw Error("legifrance.search_duplicate_id");
          found.set(row.id,row);
        }
      };
      // DATE_DESC can reorder equal-date results between requests. Partition
      // inclusive date windows into disjoint ranges before using pagination.
      const scan=async(start:string,end:string):Promise<number>=>{
        const first=await read(start,end,1);
        if(first.total>PAGE_SIZE&&start<end) {
          const day=86_400_000;
          const middle=Date.parse(start)+Math.floor((Date.parse(end)-Date.parse(start))/day/2)*day;
          const left=await scan(start,new Date(middle).toISOString().slice(0,10));
          const right=await scan(new Date(middle+day).toISOString().slice(0,10),end);
          if(left+right!==first.total)throw Error("legifrance.search_count_changed");
          return first.total;
        }
        if(first.total>PAGE_SIZE*MAX_PAGES||first.rows.length>PAGE_SIZE||first.rows.length>first.total)throw Error("legifrance.search_page_limit");
        add(first.rows);
        let seen=first.rows.length,last=first.rows.length;
        for(let page=2;seen<first.total&&page<=MAX_PAGES;page++) {
          if(last!==PAGE_SIZE)throw Error("legifrance.search_incomplete");
          const data=await read(start,end,page);
          if(data.total!==first.total)throw Error("legifrance.search_count_changed");
          if(data.rows.length>PAGE_SIZE||seen+data.rows.length>first.total)throw Error("legifrance.search_page_limit");
          add(data.rows);seen+=data.rows.length;last=data.rows.length;
        }
        if(seen!==first.total)throw Error("legifrance.search_incomplete");
        return first.total;
      };
      const total=await scan(from,to);
      if(found.size!==total)throw Error("legifrance.search_incomplete");
      return {total,pages:requests,items:[...found.values()].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id))};
    },
    async detail(expected:FranceLegifranceIdentity,cleanHtml:(text:string)=>string) {
      return parseFranceConstitDetail(await post("/consult/juri",{textId:expected.id}),expected,cleanHtml);
    },
  };
}

/** Resolve an existing owner using the stable API ID or the exact Conseil
 * year/path stem. Never match a bare docket, case topic, or list context.
 * Wrong legacy decision dates do not create a second owner of an exact URL.
 */
export function matchFranceLegifranceOwner(rows:FranceLegifranceOwner[],item:FranceLegifranceIdentity) {
  const matching=rows.filter(row=>{
    const path=franceConseilPath(row.canonical_url);
    return franceConstitUrlId(row.canonical_url)===item.id||row.api_id===item.id||
      (path?.year===item.date.slice(0,4)&&path.stem===item.referenceStem)||
      (!!item.ecli&&row.api_ecli?.toUpperCase()===item.ecli.toUpperCase());
  });
  if(matching.length>1)throw Error("legifrance.duplicate_core_owner");
  const owner=matching[0]??null;
  if(owner) {
    const id=franceConstitUrlId(owner.canonical_url);
    if(id&&id!==item.id||owner.api_id&&owner.api_id!==item.id)throw Error("legifrance.core_identity_conflict");
    const path=franceConseilPath(owner.canonical_url);
    if(!id&&(!path||path.year!==item.date.slice(0,4)||path.stem!==item.referenceStem))throw Error("legifrance.core_identity_conflict");
  }
  return owner;
}
export async function franceLegifranceOwners(bindings:NativeCrawlerBindings) {
  const result=await bindings.WORLDCONS_CORE.prepare(
    "SELECT id,canonical_url,original_title,original_published_at,content_hash,status,"+
    "json_extract(CASE WHEN json_valid(source_metadata) THEN source_metadata ELSE '{}' END,'$.legifrance.id') api_id,"+
    "json_extract(CASE WHEN json_valid(source_metadata) THEN source_metadata ELSE '{}' END,'$.legifrance.ecli') api_ecli "+
    "FROM articles WHERE source_key=?"
  ).bind(FRANCE_LEGIFRANCE_SOURCE).all<FranceLegifranceOwner>();
  if(!Array.isArray(result.results))throw Error("legifrance.core_read_unavailable");
  return result.results;
}
export function franceApiCandidate(item:FranceLegifranceIdentity,owner:FranceLegifranceOwner|null):NativeStageCandidate {
  return {sourceKey:FRANCE_LEGIFRANCE_SOURCE,url:owner?.canonical_url??franceConstitUrl(item.id),title:item.title,
    publishedAt:item.date+"T00:00:00.000Z",contentType:"decision",metadata:{
      caseNumber:item.caseNumber,decisionNumber:item.caseNumber,decisionDate:item.date,
      discoveryIndex:"legifrance-constit",
      legifrance:{policy:FRANCE_LEGIFRANCE_POLICY,fond:"CONSTIT",id:item.id,
        publicUrl:franceConstitUrl(item.id),decisionDate:item.date,caseNumber:item.caseNumber,
        referenceStem:item.referenceStem,...(item.ecli?{ecli:item.ecli}:{})},
      collection:{strategy:"api",confidence:"high",sourceUrlVerified:false,sourceTextAvailable:false,publishable:false},
    }};
}
export function franceApiCandidateIdentity(candidate:NativeStageCandidate):FranceLegifranceIdentity {
  const p=franceRecord(candidate.metadata.legifrance);
  const item=identity(p.id,candidate.title,p.decisionDate,p.ecli);
  if(candidate.sourceKey!==FRANCE_LEGIFRANCE_SOURCE||p.policy!==FRANCE_LEGIFRANCE_POLICY||p.fond!=="CONSTIT"||
     p.publicUrl!==franceConstitUrl(item.id)||p.caseNumber!==item.caseNumber||p.referenceStem!==item.referenceStem||
     franceDateOnly(candidate.publishedAt)!==item.date)throw Error("legifrance.candidate_invalid");
  const path=franceConseilPath(candidate.url);
  if(franceConstitUrlId(candidate.url)!==item.id&&!(path?.year===item.date.slice(0,4)&&path.stem===item.referenceStem))throw Error("legifrance.candidate_url_mismatch");
  return item;
}

export async function discoverFranceLegifrance(bindings:NativeCrawlerBindings,fetcher:typeof fetch,from:string,to:string){
  const client=createFranceLegifranceClient(bindings,fetcher,undefined,{db:bindings.WORLDCONS_INGEST as unknown as D1RuntimeDatabase});
  const inventory=await client.discover(from,to);
  const owners=await franceLegifranceOwners(bindings);
  const assigned=new Set<string>();
  return inventory.items.map(item=>{
    const owner=matchFranceLegifranceOwner(owners,item);
    const candidate=franceApiCandidate(item,owner);
    if(assigned.has(candidate.url))throw Error("legifrance.search_owner_conflict");
    assigned.add(candidate.url);return candidate;
  });
}
export async function crawlFranceLegifrance(candidate:NativeStageCandidate,bindings:NativeCrawlerBindings,fetcher:typeof fetch,cleanHtml:(text:string)=>string) {
  const expected=franceApiCandidateIdentity(candidate);
  const client=createFranceLegifranceClient(bindings,fetcher,undefined,{db:bindings.WORLDCONS_INGEST as unknown as D1RuntimeDatabase});
  const result=await client.detail(expected,cleanHtml);
  const owner=matchFranceLegifranceOwner(await franceLegifranceOwners(bindings),result.identity);
  const verified=franceApiCandidate(result.identity,owner);
  if(verified.url!==candidate.url)throw Error("legifrance.core_owner_changed");
  verified.metadata.legifrance={...franceRecord(verified.metadata.legifrance),detailVerified:true,
    bodyHash:await franceLegifranceTextHash(result.text),...(result.dereferenced!==undefined?{dereferenced:result.dereferenced}:{}),
    ...(result.nor?{nor:result.nor}:{}),...(result.nature?{nature:result.nature}:{}),
    provider:"DILA Légifrance",licence:"Licence Ouverte 2.0"};
  verified.metadata.collection={strategy:"api",confidence:"high",sourceUrlVerified:true,
    sourceTextAvailable:true,strictSourceTextAvailable:true,publishable:true};
  return {candidate:verified,text:result.text,fetched:true,status:200};
}
