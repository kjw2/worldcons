import { WorkerEntrypoint } from "cloudflare:workers";
import vinextHandler from "vinext/server/fetch-handler";
import type { ArtifactBlobR2Bucket } from "@/lib/storage/blob";
import { setRuntimeArtifactBlobR2Binding } from "@/lib/storage/runtime-binding";
import { createMemoryRuntimeJsonStateStore, setRuntimeJsonStateStore } from "@/lib/runtime/persistent-state";
import { setRuntimePlatform } from "@/lib/runtime/platform";
import { setRuntimeAuthEnvironment } from "@/lib/runtime/auth-environment";
import { createWaitUntilBackgroundScheduler, setRuntimeBackgroundScheduler } from "@/lib/runtime/background";
import {
  runWithRuntimeD1Bindings,
  setRuntimeD1Bindings,
  setRuntimeSearchVectorBinding,
  type D1RuntimeBindings,
  type D1RuntimeDatabase,
} from "@/lib/cloudflare/d1/runtime-binding";
import { resolveD1ShadowConfig, setRuntimeD1ShadowConfig } from "@/lib/cloudflare/d1/shadow/config";
import {
  resolveSiteEventsWriteAuthorityConfig,
  setRuntimeSiteEventsWriteAuthorityConfig,
} from "@/lib/cloudflare/d1/write-authority/site-events";
import {
  resolveAdminAuditWriteAuthorityConfig,
  setRuntimeAdminAuditWriteAuthorityConfig,
} from "@/lib/cloudflare/d1/write-authority/admin-audit";
import {
  resolveAdminArticleEditWriteAuthorityConfig,
  setRuntimeAdminArticleEditWriteAuthorityConfig,
} from "@/lib/cloudflare/d1/write-authority/admin-article-edit";
import {
  createWorldconsSearchServiceApp,
  setRuntimeWorldconsSearchServiceEnv,
  type WorldconsSearchServiceEnv,
} from "@/lib/cloudflare/services/worldcons-search-service";
import {
  dispatchWorldconsT3SearchV1,
  type WorldconsSearchV1Arg,
  type WorldconsT3BindingEnv,
} from "@/lib/integrations/cclrag2/t3-service-binding";
import {
  parseCclMetasearchSearchParams,
  type CclMetasearchSearchInput,
  type CclMetasearchSearchPage,
} from "@/lib/cclmetasearch/contract";
import { searchCclMetasearchWithEnv } from "@/lib/cclmetasearch/search";
import type { VectorizeIndexBinding } from "@/lib/cloudflare/search-vector/types";
import {
  OPS_HEARTBEAT_BOUNDARY_PATH,
  OPS_HEARTBEAT_BOUNDARY_READ_PATH,
  resolveOpsHeartbeatReadAuthorityConfig,
  setRuntimeOpsHeartbeatReadAuthorityConfig,
} from "@/lib/cloudflare/ops-write/heartbeat";
import {
  ADMIN_OPS_EVENTS_BOUNDARY_LATEST_PATH,
  ADMIN_OPS_EVENTS_BOUNDARY_LIST_PATH,
  ADMIN_OPS_EVENTS_BOUNDARY_PATH,
  ADMIN_OPS_EVENTS_BOUNDARY_PRUNE_PATH,
  resolveAdminOpsEventsReadAuthorityConfig,
  resolveAdminOpsEventsWriteAuthorityConfig,
  setRuntimeAdminOpsEventsReadAuthorityConfig,
  setRuntimeAdminOpsEventsWriteAuthorityConfig,
} from "@/lib/cloudflare/ops-write/admin-ops-events";
import {
  CORE_LIFECYCLE_BOUNDARY_PATH,
  CORE_PUBLICATION_BOUNDARY_PATH,
  resolveCoreWriteAuthorityConfig,
  setRuntimeCoreWriteAuthorityConfig,
} from "@/lib/cloudflare/core-write/authority";
import { INGEST_RUN_BOUNDARY_PATH } from "@/lib/cloudflare/ingest-write/ingestion-runs";
import { applyM13AuthorityProfileToEnvironment } from "@/lib/cloudflare/m13/authority-profile";
import {
  resolveRateLimitAuthorityConfig,
  setRuntimeRateLimitAuthorityConfig,
} from "@/lib/cloudflare/rate-limit/authority";
import {
  setRuntimeRateLimitDurableObjectBinding,
  type DurableObjectNamespaceLike,
} from "@/lib/cloudflare/rate-limit/runtime-binding";
import {
  handleOpsHeartbeatBoundary,
  type WorldconsOpsWriteWorkerEnv,
} from "../workers/ops-write/src/index";
import { getEmbeddingReadiness, runEmbeddingBacklog, classifyEmbeddingBackfillCompletion } from "@/lib/ingest/embedding-backlog";
import { createEmbeddingArtifact } from "@/lib/ai/embeddings";
import { repairIncrementalEmbeddings, repairPublishedEmbeddings, type PublishedEmbeddingBucket, type PublishedEmbeddingOptions } from "@/lib/ingest/published-embedding-repair";
import type { IncrementalEmbeddingRequest } from "@/lib/ingest/published-embedding-incremental";
import { runD1RefreshTagCounts, runD1SummarizeArticle, runD1SummaryDrain, type SpainResummarySnapshotGuard } from "@/lib/cloudflare/summary/d1-summary-drain";
import { runD1PrivateUsSummary } from "@/lib/cloudflare/summary/us-private-summary";
import { resolveSummaryGateway, type GatewaySummaryAiBinding } from "@/lib/ai/gateway-summary";
import { runNeurisDownstream, type NeurisDownstreamRequest, type NeurisReviewerConfig } from "../workers/async-pipeline/src/neuris-downstream";
import { runNeurisAutomaticStage } from "../workers/async-pipeline/src/neuris-auto-stage";
import type { NeurisAutoRequest } from "../workers/async-pipeline/src/neuris-auto-contract";
import { parseNeurisAiOperatorCommand, assertNeurisAiOperatorAllowed, type NeurisAiOperatorCommand } from "../workers/async-pipeline/src/neuris-metadata-operator";
import type { NeurisBindings } from "../workers/async-pipeline/src/neuris-core-promotion";
import { operatorNeurisTokenAuthorized } from "../workers/async-pipeline/src/worker-auth";
import { setRuntimeGatewayEnvironment } from "@/lib/ai/gateway-runtime";
import { runD1PublishArticle, runD1PublicationDrain } from "@/lib/cloudflare/publication/d1-publication-drain";
import { recoverScotusDraft } from "@/lib/cloudflare/publication/us-automatic-publication";
import { syncSearchProjectionForArticle } from "@/lib/cloudflare/search-projection/d1-sync";
import { invalidatePublicContentCaches } from "@/lib/public-content-cache";
import { createD1ReadCost, wrapD1BindingWithReadCost, type D1ReadCost } from "@/lib/cloudflare/d1/read-cost";
import { serveWithEdgeCache, type EdgeCacheStorage } from "@/lib/cloudflare/public-edge-cache-runtime";
import {
  consumeFixedWindow,
  createPublicRateLimitStore,
  pruneExpiredRateLimitEntries,
  publicRateLimitKey,
} from "@/lib/cloudflare/public-rate-limit";
import { edgeCacheKeyUrl } from "@/lib/cloudflare/public-edge-cache";
import { isStaticIndexer, validatedDetailCache, versionedCache } from "@/lib/cloudflare/render-cache";
import { getArticleDetailPageData } from "@/lib/db/queries";
import { guardPublicListRequest, type RateLimitBinding } from "@/lib/cloudflare/public-list-guard";
import { guardIndexer } from "@/lib/cloudflare/indexer-guard";
import { enableRequestTableMemo } from "@/lib/cloudflare/e2e/generation-state";

export { RateLimitBucketDurableObject } from "@/lib/cloudflare/rate-limit/durable-object";

interface WorldconsWorkerEnv extends NeurisReviewerConfig {
  WORLDCONS_WEB_VERSION?: { id: string };
  WORLDCONS_CANARY_TOKEN?: string;
  AI?: GatewaySummaryAiBinding;
  WORLDCONS_SUMMARY_BACKEND?: string;
  WORLDCONS_SUMMARY_BACKEND_G1?: string;
  WORLDCONS_SUMMARY_BACKEND_G2?: string;
  WORLDCONS_SUMMARY_BACKEND_G3?: string;
  WORLDCONS_SUMMARY_BACKEND_G4?: string;
  WORLDCONS_AI_GATEWAY_ID?: string;
  WORLDCONS_AI_GATEWAY_ROUTE?: string;
  WORLDCONS_RAW: ArtifactBlobR2Bucket;
  WORLDCONS_CORE?: D1RuntimeDatabase;
  WORLDCONS_INGEST?: D1RuntimeDatabase;
  WORLDCONS_OPS?: D1RuntimeDatabase;
  WORLDCONS_SEARCH?: D1RuntimeDatabase;
  WORLDCONS_SEARCH_VECTOR?: VectorizeIndexBinding;
  WORLDCONS_RATE_LIMIT?: DurableObjectNamespaceLike;
  WORLDCONS_LIST_MISS_LIMITER?: RateLimitBinding;
  WORLDCONS_LIST_IP_LIMITER?: RateLimitBinding;
  WORLDCONS_INDEXER_LIMITER?: RateLimitBinding;
  WORLDCONS_PUBLIC_RATE_LIMIT_DISABLED?: string;
  ENVIRONMENT?: string;
  PUBLIC_BASE_URL?: string;
  PUBLIC_SITE_BASE_URL?: string;
  EMBEDDING_PROVIDER?: string;
  SEMANTIC_SEARCH_ENABLED?: string;
  GEMINI_API_KEY?: string;
  GEMINI_API_KEYS?: string;
  GEMINI_EMBEDDING_MODEL?: string;
  GEMINI_SUMMARY_MODEL?: string;
  GEMINI_PINNED_MODEL?: string;
  CCL_METASEARCH_DB_TIMEOUT_MS?: string;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_SESSION_SECRET?: string;
  CRON_SECRET?: string;
  WORLDCONS_PORTAL_TOKEN?: string;
  MASTERDASH_ADMIN_IDENTITIES?: string;
  WORLDCONS_M13_AUTHORITY_PROFILE?: string;
  WORLDCONS_RATE_LIMIT_AUTHORITY?: string;
  WORLDCONS_SITE_EVENTS_WRITE_AUTHORITY?: string;
  WORLDCONS_ADMIN_AUDIT_WRITE_AUTHORITY?: string;
  WORLDCONS_ADMIN_ARTICLE_EDIT_WRITE_AUTHORITY?: string;
  WORLDCONS_OPS_HEARTBEAT_READ_AUTHORITY?: string;
  WORLDCONS_ADMIN_OPS_EVENTS_WRITE_AUTHORITY?: string;
  WORLDCONS_ADMIN_OPS_EVENTS_READ_AUTHORITY?: string;
  WORLDCONS_CORE_WRITE_AUTHORITY?: string;
  [key: string]: unknown;
}


interface WorkerExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

interface VinextWorkerHandler {
  fetch(
    request: Request,
    env: WorldconsWorkerEnv,
    ctx: WorkerExecutionContextLike,
  ): Response | Promise<Response>;
}

const handler = vinextHandler as unknown as VinextWorkerHandler;

const OPS_WRITE_BOUNDARY_PATHS = new Set([
  OPS_HEARTBEAT_BOUNDARY_PATH,
  OPS_HEARTBEAT_BOUNDARY_READ_PATH,
  ADMIN_OPS_EVENTS_BOUNDARY_PATH,
  ADMIN_OPS_EVENTS_BOUNDARY_LATEST_PATH,
  ADMIN_OPS_EVENTS_BOUNDARY_LIST_PATH,
  ADMIN_OPS_EVENTS_BOUNDARY_PRUNE_PATH,
  INGEST_RUN_BOUNDARY_PATH,
  CORE_LIFECYCLE_BOUNDARY_PATH,
  CORE_PUBLICATION_BOUNDARY_PATH,
]);

/** Public routes whose per-request D1 cost is logged and exposed as headers. */
const PUBLIC_READ_METERED_PATHS = new Set(["/", "/list", "/search"]);

/**
 * In-isolate fallback for the other public read surfaces. `/list` is guarded by
 * the official Cloudflare rate-limit bindings in `guardPublicListRequest`.
 */
const PUBLIC_RATE_LIMITS: Readonly<Record<string, { perClient: number; global: number }>> = {
  "/": { perClient: 120, global: 2400 },
  "/search": { perClient: 120, global: 2400 },
};
const PUBLIC_LIST_RATE_WINDOW_MS = 60_000;
const publicRateLimitStore = createPublicRateLimitStore();
const publicGlobalRateLimitStore = createPublicRateLimitStore();

interface EdgeCacheGlobal {
  caches?: { default?: EdgeCacheStorage };
}

function edgeCacheStorage(): EdgeCacheStorage | null {
  const cache = (globalThis as EdgeCacheGlobal).caches?.default;
  if (!cache || typeof cache.match !== "function" || typeof cache.put !== "function") return null;
  return cache;
}

function clientAddress(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "";
}

function publicListRateLimitResponse(request: Request, env: WorldconsWorkerEnv): Response | null {
  if (env.WORLDCONS_PUBLIC_RATE_LIMIT_DISABLED === "true") return null;
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return null;
  }
  const limits = PUBLIC_RATE_LIMITS[pathname];
  if (!limits) return null;
  // Client headers and method never bypass the budget: an authenticated or
  // non-GET request still reaches the same per-client and global counters.
  const now = Date.now();
  pruneExpiredRateLimitEntries(publicRateLimitStore, now);
  pruneExpiredRateLimitEntries(publicGlobalRateLimitStore, now);
  const clientDecision = consumeFixedWindow(
    publicRateLimitStore.get(publicRateLimitKey(pathname, clientAddress(request))),
    limits.perClient,
    PUBLIC_LIST_RATE_WINDOW_MS,
    now,
  );
  publicRateLimitStore.set(publicRateLimitKey(pathname, clientAddress(request)), clientDecision.state);
  const globalDecision = consumeFixedWindow(
    publicGlobalRateLimitStore.get(pathname),
    limits.global,
    PUBLIC_LIST_RATE_WINDOW_MS,
    now,
  );
  publicGlobalRateLimitStore.set(pathname, globalDecision.state);
  if (clientDecision.allowed && globalDecision.allowed) return null;
  const retryAfterSeconds = Math.max(clientDecision.retryAfterSeconds, globalDecision.retryAfterSeconds);
  console.log(JSON.stringify({
    event: "public_rate_limited",
    pathname,
    scope: clientDecision.allowed ? "global" : "client",
    retryAfterSeconds,
  }));
  return new Response("Too Many Requests", {
    status: 429,
    headers: {
      "retry-after": String(retryAfterSeconds),
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

// Per-isolate ordinal, not a request ID. Distinguish the first detail
// origin response from subsequent renders without logging any user data.
let detailOriginResponses = 0;

function withPublicReadObservability(
  response: Response,
  pathname: string,
  cost: D1ReadCost,
  startedMs: number,
  cacheStatus: string,
): Response {
  if (!PUBLIC_READ_METERED_PATHS.has(pathname) && !/^\/(tags|guide|sources|articles)(\/|$)/.test(pathname)) return response;
  const headers = new Headers(response.headers);
  headers.set("x-worldcons-rows-read", String(cost.rowsRead));
  headers.set("x-worldcons-rows-read-available", String(cost.rowsReadAvailable));
  headers.set("x-worldcons-read-ms", String(Date.now() - startedMs));
  if (cacheStatus === "COALESCED") headers.set("x-worldcons-list-coalesced", "1");
  console.log(JSON.stringify({
    event: "public_read_cost",
    path: pathname,
    status: response.status,
    rowsRead: cost.rowsRead,
    readQueries: cost.queries,
    rowsReadAvailable: cost.rowsReadAvailable,
    durationMs: Date.now() - startedMs,
    edgeCache: cacheStatus,
    detailRenderer: response.headers.get("x-worldcons-render") ?? undefined,
    detailOriginOrdinal: cacheStatus !== "HIT" && /^\/articles\/[a-z0-9-]+$/.test(pathname)
      ? ++detailOriginResponses : undefined,
    coalesced: cacheStatus === "COALESCED",
    topReads: cost.topReads,
  }));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: WorldconsWorkerEnv, ctx: WorkerExecutionContextLike) {
    const blocked = await guardIndexer(request, env.WORLDCONS_INDEXER_LIMITER);
    if (blocked) return blocked;
    // M13 permanent D1 authority profile. This is the single bounded switch:
    // when `WORLDCONS_M13_AUTHORITY_PROFILE=d1` the authored per-domain
    // selectors are applied together when the permanent `d1` profile is set.
    // An unset profile keeps any explicit bounded canary selector intact, while
    // an invalid profile throws here (fail closed).
    const authorityEnv = applyM13AuthorityProfileToEnvironment(
      env as Record<string, string | undefined>,
    ) as WorldconsWorkerEnv;
    const startedMs = Date.now();
    const readCost = createD1ReadCost();
    setRuntimePlatform("cloudflare-worker");
    setRuntimeGatewayEnvironment(env);
    setRuntimeAuthEnvironment({
      ADMIN_USERNAME: env.ADMIN_USERNAME,
      ADMIN_PASSWORD: env.ADMIN_PASSWORD,
      ADMIN_SESSION_SECRET: env.ADMIN_SESSION_SECRET,
      CRON_SECRET: env.CRON_SECRET,
      WORLDCONS_PORTAL_TOKEN: env.WORLDCONS_PORTAL_TOKEN,
      MASTERDASH_ADMIN_IDENTITIES: env.MASTERDASH_ADMIN_IDENTITIES,
    });
    setRuntimeJsonStateStore(createMemoryRuntimeJsonStateStore());
    setRuntimeArtifactBlobR2Binding(env.WORLDCONS_RAW);
    // Capture this request's wrapped binding set before any await. The handler
    // below runs inside the request-local scope so concurrent renders cannot
    // move this request's D1 `rows_read` accounting to another request.
    const d1Bindings: D1RuntimeBindings = {
      worldcons_core: env.WORLDCONS_CORE
        ? wrapD1BindingWithReadCost(env.WORLDCONS_CORE, readCost)
        : null,
      worldcons_ingest: env.WORLDCONS_INGEST ?? null,
      worldcons_ops: env.WORLDCONS_OPS ?? null,
      worldcons_search: env.WORLDCONS_SEARCH ?? null,
    };
    if (request.method === "GET" && d1Bindings.worldcons_core) enableRequestTableMemo(d1Bindings.worldcons_core);
    setRuntimeD1Bindings(d1Bindings);
    setRuntimeWorldconsSearchServiceEnv(env);
    setRuntimeSearchVectorBinding(env.WORLDCONS_SEARCH_VECTOR);
    setRuntimeRateLimitDurableObjectBinding(env.WORLDCONS_RATE_LIMIT);
    setRuntimeRateLimitAuthorityConfig(
      resolveRateLimitAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    setRuntimeBackgroundScheduler(createWaitUntilBackgroundScheduler(ctx));
    setRuntimeD1ShadowConfig(resolveD1ShadowConfig(authorityEnv as Record<string, string | undefined>));
    setRuntimeSiteEventsWriteAuthorityConfig(
      resolveSiteEventsWriteAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    setRuntimeAdminAuditWriteAuthorityConfig(
      resolveAdminAuditWriteAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    setRuntimeAdminArticleEditWriteAuthorityConfig(
      resolveAdminArticleEditWriteAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    setRuntimeOpsHeartbeatReadAuthorityConfig(
      resolveOpsHeartbeatReadAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    setRuntimeAdminOpsEventsWriteAuthorityConfig(
      resolveAdminOpsEventsWriteAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    setRuntimeAdminOpsEventsReadAuthorityConfig(
      resolveAdminOpsEventsReadAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    setRuntimeCoreWriteAuthorityConfig(
      resolveCoreWriteAuthorityConfig(authorityEnv as Record<string, string | undefined>),
    );
    if (OPS_WRITE_BOUNDARY_PATHS.has(new URL(request.url).pathname)) {
      return handleOpsHeartbeatBoundary(
        request,
        authorityEnv as unknown as WorldconsOpsWriteWorkerEnv,
      );
    }
    let pathname = "";
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      // A malformed URL is left to the handler's own error path.
    }
    const cache = versionedCache(edgeCacheStorage(), env.WORLDCONS_WEB_VERSION?.id);
    if (pathname === "/list") {
      const guarded = await guardPublicListRequest({
        request,
        env,
        cache,
        fetchOrigin: (canonicalRequest) =>
          runWithRuntimeD1Bindings(d1Bindings, () =>
            Promise.resolve(handler.fetch(canonicalRequest, env, ctx)),
          ),
        waitUntil: (promise) => ctx.waitUntil(promise),
      });
      return withPublicReadObservability(guarded.response, pathname, readCost, startedMs, guarded.status);
    }
    const limited = publicListRateLimitResponse(request, env);
    if (limited) return limited;
    const detail = pathname.startsWith("/articles/");
    const edge = await runWithRuntimeD1Bindings(d1Bindings, async () => {
      const storage = detail
        ? await validatedDetailCache(cache, request, getArticleDetailPageData).catch(() => null)
        : cache;
      if (detail && storage && isStaticIndexer(request)) {
        return serveWithEdgeCache({
          request, cache: storage,
          fetchOrigin: async () => {
            // The D1 scope memoizes the guarded result already used by
            // validatedDetailCache. Missing data must follow normal routing.
            const data = await getArticleDetailPageData(pathname.slice("/articles/".length));
            if (data) {
              try {
                const { renderDocument } = await import("virtual:worldcons-indexer");
                return new Response(renderDocument(data), { headers: {
                  "content-type": "text/html; charset=utf-8",
                  "x-worldcons-render": "static",
                  "x-content-type-options": "nosniff",
                } });
              } catch {
                console.warn("indexer_detail_render_fallback");
              }
            }
            return handler.fetch(request, env, ctx);
          },
          waitUntil: (promise) => ctx.waitUntil(promise),
        });
      }
      return serveWithEdgeCache({
        request, cache: storage,
        fetchOrigin: () => Promise.resolve(handler.fetch(request, env, ctx)),
        waitUntil: (promise) => ctx.waitUntil(promise),
      });
    });
    // A detail hit is valid only after current public data was checked.
    // Downstream shared caches must never bypass that check.
    if (detail && edge.status !== "BYPASS") edge.response.headers.set("cache-control", "private, no-store");
    return withPublicReadObservability(edge.response, pathname, readCost, startedMs, edge.status);
  },
};

const searchServiceApp = createWorldconsSearchServiceApp();

export class WorldconsSearchService extends WorkerEntrypoint<WorldconsSearchServiceEnv> {
  fetch(request: Request): Response | Promise<Response> {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeArtifactBlobR2Binding(env.WORLDCONS_RAW ?? null);
    setRuntimeD1Bindings({
      worldcons_core: env.WORLDCONS_CORE,
      worldcons_search: env.WORLDCONS_SEARCH,
    });
    setRuntimeWorldconsSearchServiceEnv(env);
    return searchServiceApp.fetch(request, env);
  }

  async searchCclMetasearch(input: CclMetasearchSearchInput): Promise<CclMetasearchSearchPage> {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeArtifactBlobR2Binding(env.WORLDCONS_RAW ?? null);
    setRuntimeD1Bindings({
      worldcons_core: env.WORLDCONS_CORE,
      worldcons_search: env.WORLDCONS_SEARCH,
    });
    setRuntimeWorldconsSearchServiceEnv(env);

    const params = new URLSearchParams({
      q: input?.query ?? "",
      limit: String(input?.limit ?? ""),
      offset: String(input?.offset ?? ""),
      sort: input?.sort ?? "",
    });
    const validated = parseCclMetasearchSearchParams(params);
    return searchCclMetasearchWithEnv(validated, {
      PUBLIC_SITE_BASE_URL: env.PUBLIC_SITE_BASE_URL?.trim() || "https://worldcons.cclib.workers.dev",
      CORE_BINDING: env.WORLDCONS_CORE,
      SEARCH_BINDING: env.WORLDCONS_SEARCH,
      CCL_METASEARCH_DB_TIMEOUT_MS: env.CCL_METASEARCH_DB_TIMEOUT_MS,
    });
  }

  /**
   * Versioned T3 RPC candidate. Disabled until the T1 contract is owner-signed
   * and the caller presents the dedicated S2S bearer. Same-account binding is
   * not authorization. This method is not a live Cloudflare provisioning claim.
   */
  async searchV1(arg: WorldconsSearchV1Arg): Promise<unknown> {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeArtifactBlobR2Binding(env.WORLDCONS_RAW ?? null);
    setRuntimeD1Bindings({
      worldcons_core: env.WORLDCONS_CORE,
      worldcons_search: env.WORLDCONS_SEARCH,
    });
    setRuntimeWorldconsSearchServiceEnv(env);
    const response = await dispatchWorldconsT3SearchV1({
      arg,
      env: env as WorldconsT3BindingEnv,
      dependencies: {
        coreBinding: env.WORLDCONS_CORE,
        searchBinding: env.WORLDCONS_SEARCH,
        vectorBinding: env.WORLDCONS_SEARCH_VECTOR,
      },
    });
    return response.json();
  }
}

function embeddingRuntime(env: WorldconsWorkerEnv): Pick<PublishedEmbeddingOptions, "core" | "vector" | "bucket" | "generate"> {
  setRuntimePlatform("cloudflare-worker");
  setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE });
  setRuntimeSearchVectorBinding(env.WORLDCONS_SEARCH_VECTOR);
  return {
    core: env.WORLDCONS_CORE, vector: env.WORLDCONS_SEARCH_VECTOR!,
    bucket: env.WORLDCONS_RAW as unknown as PublishedEmbeddingBucket,
    generate: summary => createEmbeddingArtifact(summary, {
      signal: AbortSignal.timeout(25000),
      apiKeys: [env.GEMINI_API_KEY, ...(env.GEMINI_API_KEYS ?? "").split(",")].map(key=>key?.trim()).filter((key):key is string=>Boolean(key)),
      model: env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-001",
      provider: env.EMBEDDING_PROVIDER?.trim() || "gemini",
    }),
  };
}

export class WorldconsOpsService extends WorkerEntrypoint<WorldconsWorkerEnv> {
  async runNeurisAutomaticStage(input: NeurisAutoRequest) {
    const env = this.env;
    if (!env.WORLDCONS_CORE || !env.WORLDCONS_INGEST || !env.WORLDCONS_RAW)
      return { status: "retry", errorCode: "neuris.downstream_bindings_unavailable" } as const;
    return runNeurisAutomaticStage({ coreDb: env.WORLDCONS_CORE, ingestDb: env.WORLDCONS_INGEST,
      bucket: env.WORLDCONS_RAW as NeurisBindings["bucket"] }, input, env,
      env.WORLDCONS_NEURIS_AUTO_ENABLED === "true" && env.WORLDCONS_NEURIS_AI_ENABLED === "true"
        ? resolveSummaryGateway(env, "ingest") : undefined);
  }
  // Private service binding entrypoint; only an account-IAM Workflow can invoke
  // this scoped operation through the configured Ingest control plane.
  async runNeurisAiOperator(input: NeurisAiOperatorCommand, workflowInstanceId: string) {
    const env = this.env;
    try {
      const command = parseNeurisAiOperatorCommand(input);
      if (!command || typeof workflowInstanceId !== "string" ||
          !/^[a-zA-Z0-9_-]{1,100}$/u.test(workflowInstanceId)) throw Error("neuris.invalid_iam_ai_command");
      assertNeurisAiOperatorAllowed(command, {
        mode: "primary", allowlist: command.mode === "publish-neuris-one" ? env.WORLDCONS_NEURIS_PUBLIC_IAM_JOBS : env.WORLDCONS_NEURIS_AI_IAM_JOBS,
      });
      if (!env.WORLDCONS_CORE || !env.WORLDCONS_INGEST || !env.WORLDCONS_RAW) {
        throw Error("neuris.downstream_bindings_unavailable");
      }
      const bindings = { coreDb: env.WORLDCONS_CORE, ingestDb: env.WORLDCONS_INGEST,
        bucket: env.WORLDCONS_RAW as NeurisBindings["bucket"] };
      if (command.mode === "inspect-neuris-ai-one") {
        const inspected = await runNeurisDownstream(bindings, { action: "inspect", articleId: command.articleId }, env);
        if (!("inputCapacity" in inspected) || inspected.normalizeJobId !== command.normalizeJobId) {
          throw Error("neuris.invalid_iam_ai_authorization");
        }
        // Do not persist original text or generated summary in Workflow logs.
        const { summary: _summary, legalFindings, ...metadata } = inspected;
        const legalFindingCount = legalFindings?.length ?? 0;
        return { ...metadata, legalFindingCount };
      }
      if (command.mode === "publish-neuris-one") {
        return await runNeurisDownstream(bindings, { action: "publish", articleId: command.articleId }, env,
          undefined, undefined, undefined, { normalizeJobId: command.normalizeJobId,
            evidenceHash: command.evidenceHash, bodySha256: command.bodySha256, privateSummaryHash: command.privateSummaryHash,
            publicationSummary: command.publicationSummary, workflowInstanceId, sourceReviewNote: command.sourceReviewNote });
      }
      if (env.WORLDCONS_NEURIS_AI_ENABLED !== "true") throw Error("neuris.ai_unavailable");
      return await runNeurisDownstream(bindings, { action: "ai", articleId: command.articleId }, env,
        resolveSummaryGateway(env, "ingest"), undefined, {
          normalizeJobId: command.normalizeJobId, evidenceHash: command.evidenceHash,
          bodySha256: command.bodySha256, workflowInstanceId, sourceReviewNote: command.sourceReviewNote,
          ...(command.mode === "retry-neuris-ai-one" ? { retry: { priorWorkflowInstanceId: command.priorWorkflowInstanceId,
            gatewayLogId: command.gatewayLogId } } : {}),
        });
    } catch (error) {
      return { error: error instanceof Error && /^neuris\.[a-z0-9_]+$/.test(error.message)
        ? error.message : "neuris.downstream_verification_failed" };
    }
  }

  async runNeurisDownstream(input: NeurisDownstreamRequest, token: string) {
    const env = this.env;
    if (typeof token !== "string" || !await operatorNeurisTokenAuthorized(token, env)) {
      return { error: "neuris.downstream_unauthorized" };
    }
    if (!env.WORLDCONS_CORE || !env.WORLDCONS_INGEST || !env.WORLDCONS_RAW) {
      return { error: "neuris.downstream_bindings_unavailable" };
    }
    try {
      const gateway = input?.action === "ai" && env.WORLDCONS_NEURIS_AI_ENABLED === "true"
        ? resolveSummaryGateway(env, "ingest") : undefined;
      return await runNeurisDownstream({
        coreDb: env.WORLDCONS_CORE, ingestDb: env.WORLDCONS_INGEST,
        bucket: env.WORLDCONS_RAW as NeurisBindings["bucket"],
      }, input, env, gateway);
    } catch (error) {
      return { error: error instanceof Error && /^neuris\.[a-z0-9_]+$/.test(error.message)
        ? error.message : "neuris.downstream_verification_failed" };
    }
  }

  async revalidatePublicContentCache() {
    const outcome = invalidatePublicContentCaches();
    const env = this.env as Record<string, string | undefined>;
    const origin = (env.APP_BASE_URL ?? env.WORLDCONS_BASE_URL ?? "").trim();
    const cache = versionedCache(edgeCacheStorage(), (this.env as unknown as WorldconsWorkerEnv).WORLDCONS_WEB_VERSION?.id);
    let purged = 0;
    if (origin && cache) {
      for (const path of ["/", "/list"]) {
        try {
          if (await cache.delete(edgeCacheKeyUrl(`${origin}${path}`))) purged += 1;
        } catch {
          // A purge miss/failure is bounded by the 60s edge TTL.
        }
      }
    }
    return {revalidated:outcome.revalidated,tagCount:outcome.tags.length,pathCount:outcome.paths.length,purged};
  }

  async runPublicationDrain(input: { limit?: number }) {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE, worldcons_ingest: env.WORLDCONS_INGEST });
    return runD1PublicationDrain({...input,rawBucket:env.WORLDCONS_RAW});
  }

  async runSummaryDrain(input: { limit?: number; maxPasses?: number; sourceKey?: string; retryAttempts?: number; retryDelayMs?: number; source?: "scheduled" | "admin" }) {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeJsonStateStore(createMemoryRuntimeJsonStateStore());
    setRuntimeD1Bindings({
      worldcons_core: env.WORLDCONS_CORE,
      worldcons_ingest: env.WORLDCONS_INGEST,
      worldcons_ops: env.WORLDCONS_OPS,
    });
    setRuntimeSearchVectorBinding(env.WORLDCONS_SEARCH_VECTOR);
    const apiKeys = [env.GEMINI_API_KEY, ...(env.GEMINI_API_KEYS ?? "").split(",")]
      .map((key) => key?.trim())
      .filter((key): key is string => Boolean(key));
    // Legacy worldcons-ingest versions omit the lane from this RPC. Infer the
    // method's scheduled lane instead of silently reverting to direct Gemini.
    const gateway = resolveSummaryGateway(env, input.source ?? "scheduled");
    return runD1SummaryDrain({
      ...input,
      embeddingBucket: env.WORLDCONS_RAW as unknown as PublishedEmbeddingBucket,
      apiKeys,
      gateway,
      // Scheduled drains should follow Gemini's live model catalog and retain
      // model failover by default. Only GEMINI_PINNED_MODEL is an explicit
      // operational override that intentionally disables automatic selection.
      model: gateway ? undefined : env.GEMINI_PINNED_MODEL?.trim() || undefined,
    });
  }

  async runSummaryArticle(input: { articleId?: string; slug?: string; model?: string; source?: "ingest" | "admin"; requestedProvider?: "gemini" | "cloudflare-ai-gateway"; expectedSpainResummary?: SpainResummarySnapshotGuard; expectedFranceAuditRetry?: SpainResummarySnapshotGuard; expectedGermanTerminologyRetry?: SpainResummarySnapshotGuard }) {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeJsonStateStore(createMemoryRuntimeJsonStateStore());
    setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE, worldcons_ingest: env.WORLDCONS_INGEST });
    setRuntimeSearchVectorBinding(env.WORLDCONS_SEARCH_VECTOR);
    const apiKeys = [env.GEMINI_API_KEY, ...(env.GEMINI_API_KEYS ?? "").split(",")]
      .map((key) => key?.trim()).filter((key): key is string => Boolean(key));
    // Legacy worldcons-ingest versions omit the lane from this RPC. Infer G1
    // only for this per-article entrypoint; the generic resolver stays strict.
    const gateway = resolveSummaryGateway(env, input.source ?? "ingest");
    if (input.requestedProvider === "cloudflare-ai-gateway" && !gateway) throw new Error("summary_gateway.not_enabled");
    if (gateway && input.model) throw new Error("summary_gateway.model_override_forbidden");
    return runD1SummarizeArticle({
      ...input,
      embeddingBucket: env.WORLDCONS_RAW as unknown as PublishedEmbeddingBucket,
      apiKeys,
      gateway,
      model: gateway ? undefined : input.model?.trim() || env.GEMINI_SUMMARY_MODEL?.trim() || env.GEMINI_PINNED_MODEL?.trim() || undefined,
    });
  }

  /**
   * Bounded, owner-controlled PRIVATE single-case US summarization. It uses the
   * same real Gemini `summarizeArticle` provider path as `runSummaryArticle`, but
   * is narrow by construction: it targets exactly ONE US `us-scotus` Core UUID,
   * preserves the private review hold (`publishable=false` / `review.required=true`),
   * and never publishes or stages Search. It is NOT a human approval and it never
   * records a human receipt. See `lib/cloudflare/summary/us-private-summary.ts`.
   */
  async runPrivateUsSummary(input: { articleId: string }) {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeJsonStateStore(createMemoryRuntimeJsonStateStore());
    setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE, worldcons_ingest: env.WORLDCONS_INGEST });
    setRuntimeSearchVectorBinding(env.WORLDCONS_SEARCH_VECTOR);
    const apiKeys = [env.GEMINI_API_KEY, ...(env.GEMINI_API_KEYS ?? "").split(",")]
      .map((key) => key?.trim()).filter((key): key is string => Boolean(key));
    const gateway = resolveSummaryGateway(env, "us-private");
    // The caller cannot inject a provider model: this op uses only the operator's
    // pinned/default Gemini selection, exactly like `runSummaryArticle`.
    return runD1PrivateUsSummary({
      articleId: input.articleId,
      apiKeys,
      gateway,
      model: gateway ? undefined : env.GEMINI_SUMMARY_MODEL?.trim() || env.GEMINI_PINNED_MODEL?.trim() || undefined,
      rawBucket: env.WORLDCONS_RAW,
    });
  }

  /**
   * Per-article publish primitive for the staged pipeline. Unlike
   * `runPublicationDrain` (an all-pending global batch), this touches exactly
   * the one article id the caller names, so unrelated pending publications are
   * never swept up. Idempotent through the P3 request ledger.
   */
  async runPublishArticle(input: { articleId: string; actorId?: string }) {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE, worldcons_ingest: env.WORLDCONS_INGEST });
    return runD1PublishArticle({ articleId: input.articleId, actorId: input.actorId,rawBucket:env.WORLDCONS_RAW });
  }
  async runScotusAutoRecovery(input:{articleId:string}) {
    const env=this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeD1Bindings({worldcons_core:env.WORLDCONS_CORE,worldcons_ingest:env.WORLDCONS_INGEST});
    return recoverScotusDraft(env.WORLDCONS_CORE,input.articleId,env.WORLDCONS_RAW);
  }

  /**
   * Per-article search projection primitive. Unlike `runSearchProjectionSync`
   * (a full-corpus scan with substantial D1 reads), this updates exactly the
   * named article's `search_documents`/`search_fts` rows using the same gate2
   * eligibility and integrity checks.
   */
  async runProjectArticle(input: { articleId: string }) {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE, worldcons_search: env.WORLDCONS_SEARCH });
    return syncSearchProjectionForArticle(
      {
        WORLDCONS_CORE: env.WORLDCONS_CORE as unknown as Parameters<typeof syncSearchProjectionForArticle>[0]["WORLDCONS_CORE"],
        WORLDCONS_SEARCH: env.WORLDCONS_SEARCH as unknown as Parameters<typeof syncSearchProjectionForArticle>[0]["WORLDCONS_SEARCH"],
      },
      input.articleId,
    );
  }

  async runRefreshTagCounts() {
    const env = this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE });
    return runD1RefreshTagCounts();
  }

  // An older Root must reject this RPC rather than interpret an unknown
  // selection as the periodic corpus rotation.
  async runIncrementalPublishedEmbeddings(input: IncrementalEmbeddingRequest) {
    setRuntimeJsonStateStore(createMemoryRuntimeJsonStateStore());
    return repairIncrementalEmbeddings(embeddingRuntime(this.env), input);
  }

  async runPublishedEmbeddingRepair(input: { articleIds?: string[]; limit?: number; maxNew?: number; selection?: "missing"|"pending"; afterArticleId?:string }) {
    const cap=(n:number|undefined,fallback:number,max:number)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0?Math.min(max,n):fallback;
    return repairPublishedEmbeddings({
      ...embeddingRuntime(this.env),
      articleIds:input.articleIds,limit:Math.max(1,cap(input.limit,8,160)),maxNew:cap(input.maxNew,8,160),
      selection:input.selection,afterArticleId:input.afterArticleId,
    });
  }

  async runEmbeddingBackfill(input: { limit?: number; maxPasses?: number; delayMs?: number }) {
    const env=this.env;
    setRuntimePlatform("cloudflare-worker");
    setRuntimeJsonStateStore(createMemoryRuntimeJsonStateStore());
    setRuntimeD1Bindings({ worldcons_core: env.WORLDCONS_CORE });
    setRuntimeSearchVectorBinding(env.WORLDCONS_SEARCH_VECTOR);
    const budget=Math.max(1,Math.min(160,Math.trunc(input.limit??8)*Math.trunc(input.maxPasses??20)));
    const before=await getEmbeddingReadiness();
    if(!before)return {status:"unavailable" as const,passes:0,scanned:0,embedded:0,skipped:0,failed:0,missingBefore:null,missingAfter:null,readiness:null,stoppedReason:"D1 embedding readiness is unavailable."};
    // Scan once per bounded run, then validate actual current-version vectors.
    const repair=await this.runPublishedEmbeddingRepair({limit:budget,maxNew:budget});
    let readiness=await getEmbeddingReadiness();
    let status=repair.status,scanned=repair.scanned,embedded=repair.embedded,skipped=repair.skipped,failed=repair.failed,passes=1;
    let stoppedReason=repair.stoppedReason;
    if(status==="completed"&&readiness&&readiness.missingPublishedArtifactCount===0&&readiness.pendingPublishedRepairCount===0&&readiness.failedPublishedRepairCount===0&&readiness.unresolvedArticleCount>0&&scanned<budget){
      const legacy=await runEmbeddingBacklog({limit:Math.min(budget-scanned,8),excludePublished:true,delayMs:Math.max(0,Math.min(input.delayMs??0,60000)),
        apiKeys: [env.GEMINI_API_KEY, ...(env.GEMINI_API_KEYS ?? "").split(",")].map(key=>key?.trim()).filter((key):key is string=>Boolean(key)),
        model: env.GEMINI_EMBEDDING_MODEL?.trim()||"gemini-embedding-001",provider: env.EMBEDDING_PROVIDER?.trim()||"gemini"});
      scanned+=legacy.scanned;embedded+=legacy.embedded;skipped+=legacy.skipped;failed+=legacy.failed;passes++;status=legacy.status;stoppedReason=legacy.stoppedReason;
      readiness=await getEmbeddingReadiness();
    }
    const outcome=classifyEmbeddingBackfillCompletion(status,readiness,stoppedReason,repair.scanned>=budget);
    return {...outcome,passes,scanned,embedded,skipped,failed,missingBefore:before.missingArticleCount,
      missingAfter:readiness?.missingArticleCount??null,readiness,publishedRepair:{...repair,items:undefined}};
  }
}
