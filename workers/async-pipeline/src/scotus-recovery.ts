import type { NativeArticleCandidate, NativeCrawlerBindings } from "./native-crawler";
import { franceRetryAfter } from "./france-legifrance-governor";

const KEY = "scheduled:us-scotus";
const HOUR = 3_600_000;

export class ScotusTransportFailure extends Error {
  constructor(code:string, readonly notBefore:number, readonly sourceWide:boolean) { super(code); }
}

/** Only official listing metadata, receipt IDs and counts cross a Workflow sleep.
 * Never checkpoint a PDF, translated text, Response or live database binding. */
export interface ScotusResume {
  pending: NativeArticleCandidate[];
  receipts?: {articleId:string|null;contentHash:string;outcome:string}[];
  discoveredCount:number;
  fetchedCount:number; insertedCount:number; refreshedCount:number; unchangedCount:number;
  preservedCount:number; provenanceAttachedCount:number; duplicateCount:number; uncollectedCount:number;
  lastVerifiedPublishedAt:string|null;
  failures:{url:string;code:string}[];
}
export interface ScotusPass {
  resume?:ScotusResume;
  deferred?:{code:string;notBefore:number;resume:ScotusResume};
}

type Store=Pick<NativeCrawlerBindings["WORLDCONS_INGEST"],"prepare">;
export async function checkScotusResponse(db:Store, status:number, header:string|null, now:number) {
  if(status!==429 && status!==408 && status<500)return;
  const after=franceRetryAfter(header,now);
  const wide=status===429 || after!==undefined;
  const notBefore=wide?Math.max(now+120_000,after??0):0;
  if(wide){
    try {
      await db.prepare(`INSERT INTO source_request_governor_states(source_key,next_request_not_before,updated_at)
        VALUES(?,?,?) ON CONFLICT(source_key) DO UPDATE SET
        next_request_not_before=MAX(next_request_not_before,excluded.next_request_not_before),
        updated_at=excluded.updated_at`).bind(KEY,new Date(notBefore).toISOString(),new Date(now).toISOString()).run();
    } catch {
      throw new ScotusTransportFailure("scotus.cooldown_write_failed",notBefore,true);
    }
  }
  throw new ScotusTransportFailure("crawler.http_"+status,notBefore,wide);
}
export function scotusTransport(db:Store, fetcher:typeof fetch, clock:()=>number):typeof fetch {
  return async(input,init)=>{
    const hold=await db.prepare("SELECT next_request_not_before FROM source_request_governor_states WHERE source_key=?")
      .bind(KEY).first<{next_request_not_before:string}>().catch(()=>{
        throw new ScotusTransportFailure("scotus.cooldown_unavailable",0,true);
      });
    const due=Date.parse(hold?.next_request_not_before??"");
    if(hold&&!Number.isFinite(due))throw new ScotusTransportFailure("scotus.cooldown_invalid",0,true);
    if(due>clock())throw new ScotusTransportFailure("scotus.request_deferred",due,true);
    let response:Response;
    try { response=await fetcher(input,init); }
    catch(error){
      if(init?.signal?.aborted || (error instanceof Error && (["AbortError","TimeoutError"].includes(error.name)
        || error.message==="crawler.fetch_timeout" || ("code" in error && error.code==="ETIMEDOUT"))))
        throw new ScotusTransportFailure("scotus.transport_timeout",0,false);
      if(error instanceof TypeError && /fetch failed|network|connection|socket/i.test(error.message))
        throw new ScotusTransportFailure("scotus.transport",0,false);
      throw error;
    }
    try { await checkScotusResponse(db,response.status,response.headers.get("retry-after"),clock()); }
    catch(error){ await response.body?.cancel().catch(()=>undefined); throw error; }
    return response;
  };
}

type Attempt<T>={done:true;value:T}|{done:false;code:string;due:number;start:number;resume?:ScotusResume};
interface Scheduler {
  execute(name:string,work:()=>Promise<string>):Promise<string>;
  wait(name:string,until:number):Promise<void>;
}

/** Three retries as in M8. Checkpoint the deadline inside the step so a
 * Workflow replay cannot move it forward or repeat a finished download. */
export async function recoverScheduledScotus<T>(schedule:Scheduler,db:Store,
  collect:(pass:ScotusPass,fetcher:typeof fetch)=>Promise<T>,fetcher:typeof fetch=fetch,clock:()=>number=Date.now):Promise<T>{
  let start:number|undefined, resume:ScotusResume|undefined;
  for(let i=0;i<=3;i++){
    const name="scheduled-scotus-"+(i+1);
    const state:Attempt<T>=JSON.parse(await schedule.execute(name,async()=>{
      const began=start??clock();
      if(clock()>=began+24*HOUR)throw Error("scotus.recovery_window_exhausted");
      const pass:ScotusPass={resume};
      let failure:{code:string;notBefore:number;resume?:ScotusResume};
      try {
        const value=await collect(pass,scotusTransport(db,fetcher,clock));
        if(!pass.deferred)return JSON.stringify({done:true,value});
        failure=pass.deferred;
      } catch(error){
        if(!(error instanceof ScotusTransportFailure))throw error;
        failure={code:error.message,notBefore:error.notBefore,resume};
      }
      const due=Math.max(clock()+120_000*2**i,failure.notBefore);
      return JSON.stringify({done:false,code:failure.code,start:began,due,resume:failure.resume});
    }));
    if(state.done)return state.value;
    if(i===3||state.due>=state.start+24*HOUR)throw Error("scotus.recovery_exhausted:"+state.code);
    start=state.start;
    resume=state.resume;
    await schedule.wait(name+"-wait",state.due);
  }
  throw Error("scotus.recovery_exhausted");
}
