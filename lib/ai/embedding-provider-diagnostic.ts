/** Operator-safe diagnostic. Never include credentials, request text, raw
 * provider responses, route labels, or exception messages in a receipt. */
export type EmbeddingProviderFailureKind =
  "no_credentials"|"local_router_unavailable"|"provider_http"|"transport_or_response"|"timeout"|"aborted"|"invalid_artifact"|"no_vector"|"unknown";
export type EmbeddingLocalLimit = "daily_quota_marker"|"local_rpd_limit"|"local_rpm_limit"|"local_cooldown"|"no_route";
export type EmbeddingQuotaWindow = "minute"|"day"|"other";
export interface EmbeddingQuotaHints {
  quotaWindows?:EmbeddingQuotaWindow[];
  retryAfterSeconds?:number;
  zeroQuota?:true;
}
export interface EmbeddingProviderDiagnostic extends EmbeddingQuotaHints {
  kind:EmbeddingProviderFailureKind;
  attemptedRoutes:number;
  httpStatuses:number[];
  localLimits:EmbeddingLocalLimit[];
}
export class EmbeddingProviderFailure extends Error {
  readonly diagnostic:EmbeddingProviderDiagnostic;
  constructor(message:string,diagnostic:EmbeddingProviderDiagnostic) {
    super(message);
    this.name="EmbeddingProviderFailure";
    this.diagnostic=diagnostic;
  }
}
const kinds:readonly EmbeddingProviderFailureKind[]=["no_credentials","local_router_unavailable","provider_http","transport_or_response","timeout","aborted","invalid_artifact","no_vector","unknown"];
const limits:readonly EmbeddingLocalLimit[]=["daily_quota_marker","local_rpd_limit","local_rpm_limit","local_cooldown","no_route"];
const windows:readonly EmbeddingQuotaWindow[]=["minute","day","other"];
const object=(x:unknown):Record<string,unknown>=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
// Numeric durations only; never persist quota IDs, project IDs, provider
// messages, descriptions, or response bodies. Reject nonsensical durations.
const safeDelay=(n:unknown):number|undefined=>typeof n==="number"&&Number.isFinite(n)&&n>0&&n<=31*86400?Math.ceil(n):undefined;
export function mergeEmbeddingQuotaHints(hints:readonly EmbeddingQuotaHints[]):EmbeddingQuotaHints{
  const quotaWindows=[...new Set(hints.flatMap(h=>Array.isArray(h.quotaWindows)?h.quotaWindows.filter(x=>windows.includes(x)):[]))].sort();
  const retryAfterSeconds=Math.max(0,...hints.map(h=>safeDelay(h.retryAfterSeconds)??0));
  return {...(quotaWindows.length?{quotaWindows}:{}),...(retryAfterSeconds?{retryAfterSeconds}:{}),
    ...(hints.some(h=>h.zeroQuota===true)?{zeroQuota:true as const}:{})};
}

/** Read only structured google.rpc details and the standard Retry-After
 * header. Do not infer a quota window from a generic 429 or error prose. */
export function readEmbeddingQuotaHints(payload:unknown,retryAfter:string|null,now=Date.now()):EmbeddingQuotaHints{
  const hints:EmbeddingQuotaHints[]=[];
  if(retryAfter&&retryAfter.length<=128){
    const value=retryAfter.trim();
    const seconds=/^\d+$/u.test(value)?Number(value):
      /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/u.test(value)?(Date.parse(value)-now)/1000:NaN;
    const delay=safeDelay(seconds);
    if(delay)hints.push({retryAfterSeconds:delay});
  }
  const details=object(object(payload).error).details;
  if(Array.isArray(details))for(const raw of details){
    const d=object(raw);
    if(d["@type"]==="type.googleapis.com/google.rpc.RetryInfo"&&typeof d.retryDelay==="string"&&/^\d{1,8}(?:\.\d{1,9})?s$/u.test(d.retryDelay)){
      const delay=safeDelay(Number(d.retryDelay.slice(0,-1)));
      if(delay)hints.push({retryAfterSeconds:delay});
    }
    if(d["@type"]!=="type.googleapis.com/google.rpc.QuotaFailure"||!Array.isArray(d.violations))continue;
    for(const rawViolation of d.violations){
      const v=object(rawViolation),fields=[v.quotaId,v.quotaMetric].filter((x):x is string=>typeof x==="string"&&x.length<=512);
      const normalized=fields.join(" ").toLowerCase().replace(/[^a-z0-9]/gu,"");
      const quotaWindows:EmbeddingQuotaWindow[]=[];
      if(/perday|daily/u.test(normalized))quotaWindows.push("day");
      if(/perminute/u.test(normalized))quotaWindows.push("minute");
      if(!quotaWindows.length)quotaWindows.push("other");
      hints.push({quotaWindows,...(v.quotaValue===0||v.quotaValue==="0"?{zeroQuota:true as const}:{})});
    }
  }
  return mergeEmbeddingQuotaHints(hints);
}

export function embeddingProviderRetryDelayMs(diagnostic:EmbeddingProviderDiagnostic|undefined):number{
  return Math.max(3600,safeDelay(diagnostic?.retryAfterSeconds)??0)*1000;
}
/** Select explicit fields rather than serializing an arbitrary Error object. */
export function safeEmbeddingProviderDiagnostic(error:unknown):EmbeddingProviderDiagnostic {
  if(error instanceof EmbeddingProviderFailure){
    const d=error.diagnostic;
    return {
      kind:kinds.includes(d.kind)?d.kind:"unknown",
      attemptedRoutes:Number.isSafeInteger(d.attemptedRoutes)&&d.attemptedRoutes>=0?d.attemptedRoutes:0,
      httpStatuses:[...new Set(d.httpStatuses.filter(n=>Number.isInteger(n)&&n>=100&&n<=599))].sort((a,b)=>a-b),
      localLimits:[...new Set(d.localLimits.filter(x=>limits.includes(x)))].sort(),
      ...mergeEmbeddingQuotaHints([d]),
    };
  }
  const kind=error instanceof Error
    ? error.name==="TimeoutError"?"timeout"
    : error.name==="AbortError"?"aborted"
    : error.message==="embedding.invalid_artifact"?"invalid_artifact"
    : error.message==="embedding.provider_unavailable"?"no_vector":"unknown"
    :"unknown";
  return {kind,attemptedRoutes:0,httpStatuses:[],localLimits:[]};
}
