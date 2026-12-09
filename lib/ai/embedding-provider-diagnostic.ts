/** Operator-safe diagnostic. Never include credentials, request text, raw
 * provider responses, route labels, or exception messages in a receipt. */
export type EmbeddingProviderFailureKind =
  "no_credentials"|"local_router_unavailable"|"provider_http"|"transport_or_response"|"timeout"|"aborted"|"invalid_artifact"|"no_vector"|"unknown";
export type EmbeddingLocalLimit = "daily_quota_marker"|"local_rpd_limit"|"local_rpm_limit"|"local_cooldown"|"no_route";
export interface EmbeddingProviderDiagnostic {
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
/** Select explicit fields rather than serializing an arbitrary Error object. */
export function safeEmbeddingProviderDiagnostic(error:unknown):EmbeddingProviderDiagnostic {
  if(error instanceof EmbeddingProviderFailure){
    const d=error.diagnostic;
    return {
      kind:kinds.includes(d.kind)?d.kind:"unknown",
      attemptedRoutes:Number.isSafeInteger(d.attemptedRoutes)&&d.attemptedRoutes>=0?d.attemptedRoutes:0,
      httpStatuses:[...new Set(d.httpStatuses.filter(n=>Number.isInteger(n)&&n>=100&&n<=599))].sort((a,b)=>a-b),
      localLimits:[...new Set(d.localLimits.filter(x=>limits.includes(x)))].sort(),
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
