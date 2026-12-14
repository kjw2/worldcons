import type {D1RuntimeDatabase} from "../../../lib/cloudflare/d1/runtime-binding";
import {e2eRows} from "../../../lib/cloudflare/e2e/generation-state";

// Distinct from website/bulk request governance. One fixed key for all
// WorldCons PISTE OAuth/search/detail clients and Worker isolates.
export const FRANCE_API_GOVERNOR_KEY="legifrance-constit-api-v1";
export const FRANCE_API_SPACING_MS=3000;
export const FRANCE_API_RATE_LIMIT_FALLBACK_MS=60*60*1000;
const legacyErrors=["legifrance.http_429","legifrance.http_401","legifrance.http_403"];
const HOLD_MS=35000;
export type FranceRequestEndpoint="oauth"|"search"|"detail";
export class FranceApiRequestError extends Error{
  constructor(message:string,readonly endpoint:FranceRequestEndpoint,readonly retryAt?:number){
    super(message);this.name="FranceApiRequestError";
  }
}
export function franceRetryAfter(value:string|null,now:number){
  if(!value?.trim())return undefined;
  const v=value.trim();
  const at=/^\d+$/u.test(v)?now+Number(v)*1000:Date.parse(v);
  return Number.isFinite(at)&&at<=Date.UTC(9999,11,31)?Math.max(now,at):undefined;
}
export function franceResponseError(status:number,endpoint:FranceRequestEndpoint,header:string|null,now:number){
  const provider=franceRetryAfter(header,now);
  const retryAt=status===429||status===401||status===403?Math.max(now+FRANCE_API_RATE_LIMIT_FALLBACK_MS,provider??0):
    status===503||status>=500?Math.max(now+60_000,provider??0):undefined;
  return new FranceApiRequestError("legifrance.http_"+status,endpoint,retryAt);
}
export function franceApiFailure(error:unknown,stage:"discovery"|"crawl",attempt:number,now:number){
  if(!(error instanceof FranceApiRequestError))return null;
  const rateLimit=error.message==="legifrance.http_429";
  const auth=error.message==="legifrance.http_401"||error.message==="legifrance.http_403";
  const retryNotBefore=rateLimit||auth?Math.max(error.retryAt??0,now+Math.min(24,2**Math.max(0,Math.min(attempt-1,5)))*FRANCE_API_RATE_LIMIT_FALLBACK_MS):error.retryAt;
  return {status:"retry" as const,errorCode:rateLimit?"legifrance.rate_limited":
    auth?"legifrance.auth_rejected":
    error.message==="legifrance.request_deferred"?"legifrance.request_deferred":
    stage==="discovery"?"ingest_stage.discovery_failed":"crawler.crawl_failed",
    errorSummary:error.message+" endpoint="+error.endpoint,
    ...(retryNotBefore!==undefined?{retryNotBefore}:{})};
}
export interface FranceGovernorOptions{clock?:()=>number;sleep?:(ms:number)=>Promise<void>}
export function createFranceRequestGovernor(db:D1RuntimeDatabase,options:FranceGovernorOptions={}){
  const now=options.clock??Date.now,sleep=options.sleep??(ms=>new Promise<void>(r=>setTimeout(r,ms)));
  const iso=(ms:number)=>new Date(ms).toISOString();
  let initialized:Promise<void>|undefined;
  async function initialize(){
    // Adopt a real recent pre-upgrade rejection without inventing a request
    // timestamp or weakening the newly installed cross-client cooldown.
    const existing=await e2eRows(db,"SELECT source_key FROM source_request_governor_states WHERE source_key=?",FRANCE_API_GOVERNOR_KEY);
    if(existing.length)return;
    const at=now();
    const [recent]=await e2eRows(db,`SELECT MAX(updated_at) AS failed_at FROM ingest_stage_jobs
      WHERE source_key='fr-conseil-constitutionnel' AND stage IN ('discovery','crawl')
      AND status IN ('pending','dead_letter') AND last_error_summary IN (?,?,?) AND updated_at>?`,
      ...legacyErrors,iso(at-FRANCE_API_RATE_LIMIT_FALLBACK_MS));
    const failedAt=Date.parse(String(recent?.failed_at));
    if(Number.isFinite(failedAt)&&failedAt+FRANCE_API_RATE_LIMIT_FALLBACK_MS>at)
      await e2eRows(db,`INSERT INTO source_request_governor_states(source_key,last_request_started_at,next_request_not_before,updated_at)
        VALUES(?,NULL,?,?) ON CONFLICT(source_key) DO NOTHING RETURNING source_key`,
        FRANCE_API_GOVERNOR_KEY,iso(failedAt+FRANCE_API_RATE_LIMIT_FALLBACK_MS),iso(at));
  }
  const available=async()=>{
    const [row]=await e2eRows(db,"SELECT next_request_not_before FROM source_request_governor_states WHERE source_key=?",FRANCE_API_GOVERNOR_KEY);
    const at=Date.parse(String(row?.next_request_not_before));
    if(!Number.isFinite(at))throw Error("legifrance.governor_unavailable");
    return at;
  };
  const claim=async()=>{
    const stamp=iso(now()),hold=iso(Date.parse(stamp)+HOLD_MS);
    const rows=await e2eRows(db,`INSERT INTO source_request_governor_states
      (source_key,last_request_started_at,next_request_not_before,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(source_key) DO UPDATE SET last_request_started_at=excluded.last_request_started_at,
        next_request_not_before=excluded.next_request_not_before,updated_at=excluded.updated_at
      WHERE source_request_governor_states.next_request_not_before<=excluded.last_request_started_at
      RETURNING source_key`,FRANCE_API_GOVERNOR_KEY,stamp,hold,stamp);
    return rows.length===1?{stamp,hold}:null;
  };
  return async function governed<T>(endpoint:FranceRequestEndpoint,operation:()=>Promise<T>):Promise<T>{
    initialized??=initialize();
    await initialized;
    let permit=await claim();
    if(!permit){
      const deadline=await available(),wait=deadline-now();
      // Never hold a Queue job asleep during a provider cooldown. Allow a
      // bounded spacing wait only, then re-acquire atomically.
      if(wait>0&&wait<=FRANCE_API_SPACING_MS){
        await sleep(wait);
        // 타이머가 일찍 깨어나면 원래 기한까지 남은 시간만 한 번 더 기다린다.
        // 시계가 멈추거나 뒤로 가면 대기를 늘리지 않고 기존 선점 조건을 적용한다.
        const remaining=deadline-now();
        if(remaining>0&&remaining<wait)await sleep(remaining);
      }
      if(wait<=FRANCE_API_SPACING_MS)permit=await claim();
      if(!permit)throw new FranceApiRequestError("legifrance.request_deferred",endpoint,await available());
    }
    let retryAt=0;
    try{return await operation();}
    catch(error){
      if(error instanceof FranceApiRequestError)retryAt=error.retryAt??0;
      throw error;
    }finally{
      // A lost lease may not shorten another client's request hold. A
      // provider Retry-After remains authoritative even if a response raced
      // a later lease; extend atomically, never overwrite with an earlier time.
      if(retryAt){
        await e2eRows(db,`UPDATE source_request_governor_states
          SET next_request_not_before=MAX(next_request_not_before,?),updated_at=?
          WHERE source_key=? RETURNING source_key`,iso(retryAt),iso(now()),FRANCE_API_GOVERNOR_KEY);
      }
      const next=iso(Math.max(now()+FRANCE_API_SPACING_MS,retryAt));
      const rows=await e2eRows(db,`UPDATE source_request_governor_states SET next_request_not_before=?,updated_at=?
        WHERE source_key=? AND last_request_started_at=? AND next_request_not_before=? RETURNING source_key`,
        next,iso(now()),FRANCE_API_GOVERNOR_KEY,permit.stamp,permit.hold);
      // Extending a cooldown changes the hold by design. The result is still
      // fail-closed for this request; the original rate-limit error is retained.
      if(rows.length!==1&&!retryAt)throw Error("legifrance.governor_lease_lost");
    }
  };
}
