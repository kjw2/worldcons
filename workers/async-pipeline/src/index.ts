import { drainSearchMetadataRepairs } from "@/lib/cloudflare/search-projection/metadata-repair";
import {runDiscoveryCoverageScheduled,type DiscoveryCoverageEnvironment} from "./discovery-coverage-scheduled";
import { stagedE2EOptionsFromEnvironment } from "./staged-e2e";
import { CLOUD_IAM_OPERATOR_ACTOR, parseSpainDateOperatorCommand } from "./spain-date-operator";
import {
  pairedSpainStagedOwnership,
  parseSpainIncrementalRecoveryCommand,
  SPAIN_INCREMENTAL_RECOVERY_DAYS,
  SPAIN_INCREMENTAL_SOURCE,
} from "./spain-incremental-recovery";
import {
  dispatchSpainShortSourceRefreshContinuation,
  parseSpainShortSourceRefreshCommand,
  seedSpainShortSourceRefresh,
  SpainShortSourceRefreshRejected,
} from "./spain-short-source-refresh";
import { applySpainDateOnlyRepublication } from "@/lib/ingest/spain-date-only-apply";
import { parseSpainNoticeRecheckCommand, recheckSpanishOfficialNotice, type SpainNoticeRecheckResult } from "./spain-official-notice-recheck";
import { applySpainFullSourceResummary, isPreparedSpainResummary, parseSpainResummaryCommand, prepareSpainFullSourceResummary, type SpainResummaryResult } from "./spain-full-source-resummary";
import type { SpainResummarySnapshotGuard } from "@/lib/cloudflare/summary/d1-summary-drain";
import { redriveIngestStageDeadLetter, INGEST_STAGE_REDRIVE_MAX_PER_WINDOW } from "@/lib/cloudflare/ingest-stages/redrive";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { consumeE2ESearchRepairBatch, E2E_SEARCH_REPAIR_QUEUE_NAME, type E2ESearchConsumerEnvironment } from "./e2e-search-repair-queue";
import { runE2ESearchRepairScheduled, type E2ESearchRepairEnvironment } from "./e2e-search-repair-scheduled";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import {parsePublishedEmbeddingBulkCommand,readPublishedEmbeddingBulkState,runPublishedEmbeddingBulk,type PublishedEmbeddingBulkRequest} from "@/lib/cloudflare/async-pipeline/published-embedding-coordinator";
import {
  isM8KindEnabled,
  isM8TaskMessage,
  M8_CRAWLER_CRON,
  M8_INVALID_RETRY_DELAY_SECONDS,
  messagesForM8Cron,
  planM8QueueBatch,
  resolveM8RolloutGate,
  type M8RolloutGate,
  type M8TaskMessage,
} from "../../../lib/cloudflare/async-pipeline/contracts";
import {
  executeM8TaskNative,
  type M8NativeEnvironment,
} from "../../../lib/cloudflare/async-pipeline/native-executor";
import { resolveM8CrawlerSourcePolicy } from "../../../lib/cloudflare/async-pipeline/crawler-source-ownership";import { setRuntimeD1Bindings } from "../../../lib/cloudflare/d1/runtime-binding";
import { INGEST_STAGE_NAMES, INGEST_STAGE_QUEUES, type IngestStage } from "../../../lib/cloudflare/ingest-stages/contracts";
import { ingestStageGateFromEnvironment, isIngestStageEnabled, resolveIngestBootstrapSources } from "../../../lib/cloudflare/ingest-stages/flags";
import { dispatchIngestStagePass, reconcileIngestStageDispatch, type IngestStageQueueSender } from "../../../lib/cloudflare/ingest-stages/dispatcher";
import { countIngestCoreBridgeDeadLetters, countIngestStageDispatchDeadLetters } from "../../../lib/cloudflare/ingest-stages/outbox";
import { consumeIngestStageBatch, type IngestStageHandlerRegistry } from "./ingest-stage-consumer";
import { createIngestStageHandlers, enqueueIngestStageDiscovery, enqueueCanaryDiscovery, auditUsManualApprovalGuardOnce } from "./ingest-stage-handlers";
import { enqueueDailyStageDiscovery } from "./ingest-stage-discovery-scheduled";
import { dispatchScheduledStages } from "./ingest-stage-scheduled";
import { runPublishedEmbeddingScheduled, type EmbeddingScheduleEnvironment } from "./published-embedding-scheduled";
import { neurisMode } from "./neuris-bverfg";
import { registerCourtArchiveRecheck } from "./neuris-archive-recheck";
import { registerArchivedNeurisNormalization } from "./neuris-bverfg-stage";
import { registerArchivedNeurisDownstream, type NeurisAutoRequest } from "./neuris-auto-contract";
import type { IngestStageHandlerOutcome } from "./ingest-stage-consumer";
import { parseNeurisMetadataCommand, runNeurisMetadataOperator, parseNeurisAiOperatorCommand, assertNeurisAiOperatorAllowed, type NeurisAiOperatorCommand } from "./neuris-metadata-operator";
import type { NeurisBindings } from "./neuris-core-promotion";
import { canarySourceGateAllows, CANARY_SOURCE_KEYS } from "../../../lib/cloudflare/ingest-stages/canary";
import { canaryDiscoveryId } from "../../../lib/cloudflare/ingest-stages/canary-discovery";
import type { runD1PrivateUsSummary } from "../../../lib/cloudflare/summary/us-private-summary";
import { evaluateBootstrapDeOnePrecondition, BOOTSTRAP_DE_ONE_SOURCE_KEY } from "../../../lib/cloudflare/ingest-stages/bootstrap-de-one";
import {
  parseOperatorCanaryEvent,
  type OperatorCanaryEvent,
} from "../../../lib/cloudflare/ingest-stages/canary-workflow-payload";
import { planCanaryCase, seedCanaryCase, dispatchCanaryCase, advanceCanaryCase } from "../../../lib/cloudflare/ingest-stages/canary";
import { handleStageCanary } from "./stage-canary-route";
import type { NativeCrawlerBindings, NativeCrawlerSource } from "./native-crawler";
import { createFranceLegifranceClient, franceApiConfigured, franceCollectionMode, matchFranceLegifranceOwner, franceLegifranceOwners, type FranceLegifranceEnvironment } from "./france-legifrance";
import { FranceApiRequestError } from "./france-legifrance-governor";
import { seedSpainBodyArchiveRecovery,spainBodyArchiveTarget } from "./spain-body-archive-recovery";
import { parseFranceRecoveryCommand, seedFranceRecovery, advanceFranceRecovery, type FranceRecoveryProgress } from "./france-legifrance-recovery";
import { parseFranceAuditRetryCommand, prepareFranceAuditRetry, applyFranceAuditRetry } from "./france-enfance-audit-retry";
import { germanRetryCommand, recoverGermanTerminology } from "./german-terminology-retry";
import { parseTransportRetry, retryNeurisTransport } from "./neuris-transport-retry";
import { parseFranceWindow, runFranceWindow } from "./france-window-replay";
import { parseGermanyRecoveryCommand, recoverGermanLegacySummary } from "./germany-legacy-recovery";
import { WEBSITE_DUPLICATE_JOB,verifyKnownWebsiteDuplicate } from "./neuris-known-website-recovery";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { shortDuplicateTarget, shortOperator, shortReason, verifyShortDuplicate } from "./neuris-short-duplicate";
import { pinpointDuplicateTarget, duplicateOperator, duplicateReasonFor, verifyPinpointDuplicate } from "./neuris-pinpoint-duplicate";
import { NEURIS_DISSENT_TARGET } from "@/lib/ingest/neuris-dissent-supplement";
import { pinpointCommand, runPinpointCommand } from "./neuris-pinpoint";
import { commitReviewedPublication } from "@/lib/cloudflare/core-write/authority";
import { historyCommand, restorePublishedSearch } from "@/lib/cloudflare/core-write/german-publication-search";
import { publishNeurisDissentSupplement,verifyPublishedDissentSupplement } from "./neuris-dissent-supplement";
import {NEUBAUER_RECOVERY_ARTICLE,recoverNeubauerCatalogEnrichment} from "./german-catalog-enrichment-recovery";
import {repairPublishedSpainSummary} from "./spain-published-correction";
import {spainCorrectionTarget} from "@/lib/ingest/spain-published-correction";
import { spainPriorityTarget } from "@/lib/ingest/spain-priority-correction";
import { spainRemainingTarget } from "@/lib/ingest/spain-remaining-manifest";
import { germanJoinedTarget, germanLegacyTarget } from "@/lib/ingest/germany-legacy-correction";
import { germanCompleteTarget, germanCompleteRubrumTarget } from "@/lib/ingest/germany-complete-source";
import { germanEcliTarget } from "@/lib/ingest/germany-ecli-correction";
import { germanDissentSummaryTarget } from "@/lib/ingest/germany-dissent-summary";
import { germanSourceFlagSummaryTarget } from "@/lib/ingest/germany-source-flag-summary";
import { publishGermanCompleteSourceInD1, publishGermanCompleteRubrumInD1, publishGermanEcliCorrectionInD1, publishGermanJoinedDocketsInD1, publishGermanLegacyCorrectionInD1, publishGermanDissentSummaryInD1, publishGermanSourceFlagSummaryInD1, publishSpainPriorityCorrectionInD1, publishSpainRemainingCorrectionInD1 } from "@/lib/cloudflare/core-write/authority";
import { runNeurisCorePromotion } from "./neuris-core-promotion";
import { getIngestStageJobById } from "../../../lib/cloudflare/ingest-stages/repository";
import { handleBrowserNavigate } from "./browser-navigate";
import { runNativeAdminJobDrain } from "./admin-job-drain";
import { completeEmptyDrain } from "./empty-drain";
import { readSpainOfficialAdvisorySnapshot, runNativeSourceCollection, NATIVE_CRAWLER_SOURCES } from "./native-crawler";
import { checkScotusResponse, recoverScheduledScotus } from "./scotus-recovery";
import { runNativeSearchProjectionSync } from "./search-projection-sync";
import { runCheckpointedSearchProjectionSync, type SearchSyncCheckpointAdapter } from "./checkpointed-search-sync";
import { needsSearchSyncAfterCrawler, needsSearchSyncAfterPublication } from "../../../lib/cloudflare/async-pipeline/search-sync-gate";
import { nativeWorkflowOutcome, withNativeWorkflowHeartbeat } from "../../../lib/cloudflare/ops-write/native-workflow-runs";
import { hasPendingP3Publication } from "./publication-recovery";
import { runD1CacheOutboxDrain } from "./cache-outbox-drain";
import { launch } from "@cloudflare/playwright";
import {
  parseGermanyBackfillFetchPayload,
  planGermanyBackfillContinuation,
  recoverGermanyBackfillMissingArtifactsForRefetch,
  runGermanyBackfillFetchPass,
  type GermanyBackfillFetchPayload,
} from "./backfill-fetch";
import {
  parseGermanyBackfillNormalizePayload,
  runGermanyBackfillNormalizePass,
  type GermanyBackfillNormalizePayload,
} from "./backfill-normalize";
import {
  parseGermanyBackfillVerifyPayload,
  runGermanyBackfillVerifyPass,
  type GermanyBackfillVerifyPayload,
} from "./backfill-verify";
import {
  parseGermanyBackfillPublishPayload,
  runGermanyBackfillPublishPass,
  type GermanyBackfillPublishPayload,
} from "./backfill-publish";
import {
  discoverGermanyBackfillInventoryWithLoader,
  fetchGermanyBackfillInventoryPage,
  fetchGermanyBackfillRobots,
  openGermanyBackfillDiscoverSnapshot,
  parseGermanyBackfillDiscoverPayload,
  persistGermanyBackfillInventory,
  startGermanyBackfillDiscoverRun,
  type GermanyBackfillDiscoverPayload,
} from "./backfill-discover";

async function browserNavigate(input: { url: string; timeoutMs: number; waitUntil: "domcontentloaded"; userAgent: string }, binding: BrowserRun) {
  const browser = await launch(binding, { keep_alive: 60_000 });
  try {
    const page = await browser.newPage({ userAgent: input.userAgent });
    const response = await page.goto(input.url, { waitUntil: input.waitUntil, timeout: input.timeoutMs });
    return { html: await page.content(), finalUrl: page.url(), status: response?.status() ?? 200, headers: response?.headers() ?? {} };
  } finally {
    await browser.close();
  }
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}

function gate(env: Env): M8RolloutGate {
  return resolveM8RolloutGate(env.M8_SCHEDULER_ENABLED === "true", env.M8_ENABLED_KINDS);
}

function searchSyncCheckpointAdapter(step: WorkflowStep): SearchSyncCheckpointAdapter {
  return {
    inventory: (name, run) => step.do(name, {
      retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "2 minutes",
    }, run),
    managed: (name, run) => step.do(name, {
      retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "5 minutes",
    }, run),
    terminal: (name, run) => step.do(name, {
      retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "25 minutes",
    }, run),
  };
}

export class WorldconsAsyncWorkflow extends WorkflowEntrypoint<Env, M8TaskMessage> {
  async run(event: WorkflowEvent<M8TaskMessage>, step: WorkflowStep) {
    setRuntimeD1Bindings({
      worldcons_ops: this.env.WORLDCONS_OPS,
      worldcons_core: this.env.WORLDCONS_CORE,
      worldcons_ingest: this.env.WORLDCONS_INGEST,
      worldcons_search: this.env.WORLDCONS_SEARCH,
    });
    const policy = gate(this.env);
    if (!isM8TaskMessage(event.payload)) {
      throw new Error("m8.invalid_workflow_payload");
    }
    if (!isM8KindEnabled(policy, event.payload.kind)) {
      console.log(JSON.stringify({
        event: "m8_workflow_blocked",
        kind: event.payload.kind,
        idempotencyKey: event.payload.idempotencyKey,
        reason: policy.schedulerEnabled ? "kind_not_allowed" : "scheduler_disabled",
      }));
      return { dispatched: false, kind: event.payload.kind, idempotencyKey: event.payload.idempotencyKey };
    }
    return withNativeWorkflowHeartbeat(this.env.WORLDCONS_OPS, event.payload, event.instanceId,
      (name, run) => step.do(name, {
        retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "1 minute",
      }, async () => { await run(); return true; }),
      () => this.execute(event, step), (result) => nativeWorkflowOutcome(event.payload.kind, result));
  }

  private async execute(event: WorkflowEvent<M8TaskMessage>, step: WorkflowStep) {
    if (event.payload.kind === "admin-job-drain") {
      return step.do("native-admin-job-drain", {
        retries: { limit: 5, delay: "30 seconds", backoff: "exponential" }, timeout: "25 minutes",
      }, () => runNativeAdminJobDrain({
        env: this.env as unknown as Parameters<typeof runNativeAdminJobDrain>[0]["env"],
        idempotencyKey: event.payload.idempotencyKey,
        maxJobs: 2,
        leaseSeconds: 1200,
        browserNavigate: (input) => browserNavigate(input, this.env.BROWSER),
      }));
    }
    if (event.payload.kind === "search-projection-sync") {
      return runCheckpointedSearchProjectionSync({
        WORLDCONS_CORE: this.env.WORLDCONS_CORE,
        WORLDCONS_SEARCH: this.env.WORLDCONS_SEARCH,
      }, searchSyncCheckpointAdapter(step), "native-search-projection-sync");
    }
    if (event.payload.kind === "watchdog") {
      const watchdog = await executeM8TaskNative(this.env as unknown as M8NativeEnvironment, event.payload, step);
      const pending = await step.do("probe-unpublished-translations", {
        retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "1 minute",
      }, () => hasPendingP3Publication(this.env.WORLDCONS_CORE));
      let publication:Awaited<ReturnType<M8NativeEnvironment["WORLDCONS_APP_SERVICE"]["runPublicationDrain"]>> | null=null;
      let searchProjection:Awaited<ReturnType<typeof runNativeSearchProjectionSync>> | null=null;
      if (pending) {
      const limit = Math.max(1, Math.min(Number(this.env.PUBLICATION_DRAIN_LIMIT ?? 100) || 100, 500));
      const appService = (this.env as unknown as M8NativeEnvironment).WORLDCONS_APP_SERVICE;
      publication = await step.do("watchdog-recover-pending-publication", {
        retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "10 minutes",
      }, () => appService.runPublicationDrain({ limit }));
      if (publication.publishedCount > 0) {
        searchProjection = await runCheckpointedSearchProjectionSync({
            WORLDCONS_CORE: this.env.WORLDCONS_CORE,
            WORLDCONS_SEARCH: this.env.WORLDCONS_SEARCH,
          }, searchSyncCheckpointAdapter(step), "watchdog-sync-search-after-recovery");
      }
      }
      const outbox = await step.do("watchdog-deliver-publication-cache-outbox", {
        retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "5 minutes",
      }, () => runD1CacheOutboxDrain(this.env.WORLDCONS_CORE, () =>
        (this.env as unknown as M8NativeEnvironment).WORLDCONS_APP_SERVICE.revalidatePublicContentCache(),
        {limit:25,workerId:`watchdog:${event.payload.scheduledFor}`}
      ));
      return {kind:event.payload.kind,watchdog,publication,searchProjection,outbox};
    }
    if (event.payload.kind === "translation-drain") {
      const translation = await executeM8TaskNative(this.env as unknown as M8NativeEnvironment, event.payload, step);
      const summarizedCount = "summarizedCount" in translation ? Number(translation.summarizedCount ?? 0) : 0;
      if (summarizedCount <= 0) {
        return { kind: event.payload.kind, translation, publication: null, searchProjection: null };
      }
      const limit = Math.max(1, Math.min(Number(this.env.PUBLICATION_DRAIN_LIMIT ?? 100) || 100, 500));
      const appService = (this.env as unknown as M8NativeEnvironment).WORLDCONS_APP_SERVICE;
      const publication = await step.do("native-publication-drain-after-translation", {
        retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "10 minutes",
      }, () => appService.runPublicationDrain({ limit }));
      const searchProjection = publication.publishedCount > 0
        ? await runCheckpointedSearchProjectionSync({
            WORLDCONS_CORE: this.env.WORLDCONS_CORE,
            WORLDCONS_SEARCH: this.env.WORLDCONS_SEARCH,
          }, searchSyncCheckpointAdapter(step), "native-search-projection-sync-after-translation")
        : null;
      return { kind: event.payload.kind, translation, publication, searchProjection };
    }
    if (event.payload.kind === "publication-drain") {
      const limit = Math.max(1, Math.min(Number(this.env.PUBLICATION_DRAIN_LIMIT ?? 100) || 100, 500));
      const appService = (this.env as unknown as M8NativeEnvironment).WORLDCONS_APP_SERVICE;
      const publication = await step.do("native-publication-drain", {
        retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "10 minutes",
      }, () => appService.runPublicationDrain({ limit }));
      const searchProjection = needsSearchSyncAfterPublication(publication)
        ? await runCheckpointedSearchProjectionSync({
            WORLDCONS_CORE: this.env.WORLDCONS_CORE,
            WORLDCONS_SEARCH: this.env.WORLDCONS_SEARCH,
          }, searchSyncCheckpointAdapter(step), "native-search-projection-sync-after-publication")
        : null;
      return { kind: event.payload.kind, publication, searchProjection };
    }
    if (event.payload.kind === "crawler-daily") {
      const sourcePolicy = resolveM8CrawlerSourcePolicy(this.env.M8_CRAWLER_SOURCE_EXCLUDE, NATIVE_CRAWLER_SOURCES);
      if (!sourcePolicy.valid) {
        console.error(JSON.stringify({
          event: "m8_crawler_source_policy_invalid",
          kind: event.payload.kind,
          idempotencyKey: event.payload.idempotencyKey,
          reason: sourcePolicy.reason ?? "m8.crawler_source_exclude_invalid",
        }));
      }
      const results = [];
      for (const source of sourcePolicy.effective as readonly NativeCrawlerSource[]) {
        if (source === "us-scotus") {
          results.push(await recoverScheduledScotus({
            execute:(name,run)=>step.do(name,{
              retries:{limit:3,delay:"2 minutes",backoff:"exponential"},timeout:"25 minutes",
            },run),
            wait:async(name,until)=>{await step.sleepUntil(name,new Date(until));},
          },this.env.WORLDCONS_INGEST,(scotusPass,fetcher)=>runNativeSourceCollection(source,this.env,{
            limit:20,idempotencyKey:event.payload.idempotencyKey,scotusPass,fetch:fetcher,
            browserNavigate:async input=>{
              const result=await browserNavigate(input,this.env.BROWSER);
              await checkScotusResponse(this.env.WORLDCONS_INGEST,result.status,new Headers(result.headers).get("retry-after"),Date.now());
              if(result.status>=400)throw Error("crawler.http_"+result.status);
              return result;
            },
          })));
          continue;
        }
        results.push(await step.do(
          `native-crawler-${source}`,
          { retries: { limit: 3, delay: "2 minutes", backoff: "exponential" }, timeout: "25 minutes" },
          () => runNativeSourceCollection(source, this.env, { limit: 20, idempotencyKey: event.payload.idempotencyKey, browserNavigate: (input) => browserNavigate(input, this.env.BROWSER) }),
        ));
      }
      const searchProjection = needsSearchSyncAfterCrawler(results)
        ? await runCheckpointedSearchProjectionSync({
            WORLDCONS_CORE: this.env.WORLDCONS_CORE,
            WORLDCONS_SEARCH: this.env.WORLDCONS_SEARCH,
          }, searchSyncCheckpointAdapter(step), "native-search-projection-sync")
        : null;
      const evidence = {
        effectiveSources: [...sourcePolicy.effective],
        excludedSources: [...sourcePolicy.excluded],
        sourceConfigValid: sourcePolicy.valid,
        sourceConfigReason: sourcePolicy.reason ?? null,
      };
      console.log(JSON.stringify({ event: "m8_crawler_source_policy", kind: event.payload.kind, idempotencyKey: event.payload.idempotencyKey, ...evidence }));
      return { crawlers: results, searchProjection, ...evidence };
    }
    if (event.payload.kind === "analytics-retention") {
      return step.do("native-analytics-retention", {
        retries: { limit: 3, delay: "30 seconds", backoff: "exponential" }, timeout: "2 minutes",
      }, async () => {
        const retentionDays = Math.min(365, Math.max(30, Number.parseInt(this.env.SITE_ANALYTICS_RETENTION_DAYS ?? "90", 10) || 90));
        const cutoff = new Date(Date.parse(event.payload.scheduledFor) - retentionDays * 86_400_000).toISOString();
        const result = await this.env.WORLDCONS_OPS.prepare("DELETE FROM site_events WHERE occurred_at < ?").bind(cutoff).run();
        return { kind: event.payload.kind, retentionDays, deleted: result.meta.changes ?? 0 };
      });
    }
    return executeM8TaskNative(this.env as unknown as M8NativeEnvironment, event.payload, step);
  }
}

type BackfillWorkflowPayload = GermanyBackfillFetchPayload | string;

interface BackfillWorkflowCreateBinding {
  create(options: { id: string; params: BackfillWorkflowPayload }): Promise<unknown>;
}

type BackfillDiscoverWorkflowPayload = GermanyBackfillDiscoverPayload | string;

export class WorldconsBackfillDiscoverWorkflow extends WorkflowEntrypoint<Env, BackfillDiscoverWorkflowPayload> {
  async run(event: WorkflowEvent<BackfillDiscoverWorkflowPayload>, step: WorkflowStep) {
    const payload = parseGermanyBackfillDiscoverPayload(event.payload);
    if (!payload) throw new Error("case_backfill.invalid_discover_workflow_payload");
    const opened = await step.do(`open-or-resume-${payload.year}-snapshot`, { timeout: "2 minutes" }, () => (
      openGermanyBackfillDiscoverSnapshot(this.env as unknown as Parameters<typeof openGermanyBackfillDiscoverSnapshot>[0], payload)
    ));
    if (opened.alreadyClosed) return { schemaVersion: 1, snapshotId: opened.snapshotId, alreadyClosed: true };
    const context = await step.do("start-discovery-command", { timeout: "2 minutes" }, () => (
      startGermanyBackfillDiscoverRun(
        this.env as unknown as Parameters<typeof startGermanyBackfillDiscoverRun>[0],payload,opened.snapshotId,
      )
    ));
    const robots = await step.do("discover-robots", { timeout: "5 minutes" }, () => (
      fetchGermanyBackfillRobots(this.env as unknown as Parameters<typeof fetchGermanyBackfillRobots>[0], context)
    ));
    if (!robots.allowed) throw new NonRetryableError("case_backfill.dejure_robots_disallowed");
    const pageCalls = new Map<number, number>();
    const inventory = await discoverGermanyBackfillInventoryWithLoader(payload, async (url, page) => {
      const call = (pageCalls.get(page) ?? 0) + 1;
      pageCalls.set(page, call);
      const serialized = await step.do<string>(`discover-page-${page}-${call}`, { timeout: "5 minutes" }, async () => (
        JSON.stringify(await fetchGermanyBackfillInventoryPage(
          this.env as unknown as Parameters<typeof fetchGermanyBackfillInventoryPage>[0],context,url,page,
        ))
      ));
      return JSON.parse(serialized) as Awaited<ReturnType<typeof fetchGermanyBackfillInventoryPage>>;
    });
    const persisted = await step.do("persist-discovery-manifest", { timeout: "20 minutes" }, () => (
      persistGermanyBackfillInventory(
        this.env as unknown as Parameters<typeof persistGermanyBackfillInventory>[0],context,inventory,
      )
    ));
    return { schemaVersion: 1, ...persisted, pageCount: inventory.pageCount, requestCount: inventory.requestCount };
  }
}

export class WorldconsBackfillWorkflow extends WorkflowEntrypoint<Env, BackfillWorkflowPayload> {
  async run(event: WorkflowEvent<BackfillWorkflowPayload>, step: WorkflowStep) {
    const payload = parseGermanyBackfillFetchPayload(event.payload);
    if (!payload) throw new Error("case_backfill.invalid_workflow_payload");
    if (payload.fetchContractVersion && payload.fetchContractVersion !== "bverfg-official-fetch-v1") {
      throw new Error("case_backfill.fetch_contract_not_approved");
    }
    const recovery = payload.recoverMissingArtifacts
      ? await step.do("recover-missing-artifacts-for-refetch", {
          timeout: "10 minutes",
        }, async () => {
          try {
            return await recoverGermanyBackfillMissingArtifactsForRefetch(
              this.env as unknown as Parameters<typeof recoverGermanyBackfillMissingArtifactsForRefetch>[0],
              payload.snapshotId,
            );
          } catch (error) {
            throw new NonRetryableError(error instanceof Error ? error.message : String(error));
          }
        })
      : null;
    const maxPasses = payload.maxPasses ?? 1;
    const results: Awaited<ReturnType<typeof runGermanyBackfillFetchPass>>[] = [];
    for (let index = 0; index < maxPasses; index += 1) {
      const passNumber = payload.passNumber + index;
      const passPayload = { ...payload, passNumber, maxPasses: undefined, recoverMissingArtifacts: undefined };
      const result = await step.do(`run-bounded-backfill-pass-${passNumber}`, {
        timeout: "25 minutes",
      }, async () => {
        try {
          return await runGermanyBackfillFetchPass(
            this.env as unknown as Parameters<typeof runGermanyBackfillFetchPass>[0],
            passPayload,
          );
        } catch (error) {
          throw new NonRetryableError(error instanceof Error ? error.message : String(error));
        }
      });
      results.push(result);
      if (!result.backlogRemaining) break;
    }
    const last = results.at(-1);
    const continuation = planGermanyBackfillContinuation(
      payload,
      last?.passNumber ?? payload.passNumber,
      last?.backlogRemaining ?? true,
    );
    const scheduledContinuation = continuation
      ? await step.do(`schedule-next-fetch-chain-${continuation.payload.passNumber}`, { timeout: "2 minutes" }, async () => {
          const binding = (this.env as Env & { BACKFILL_WORKFLOW: BackfillWorkflowCreateBinding }).BACKFILL_WORKFLOW;
          try {
            await binding.create({ id: continuation.id, params: continuation.payload });
            return { created: true, id: continuation.id, passNumber: continuation.payload.passNumber };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/already exists|already_exists|instance.*exists/i.test(message)) {
              return { created: false, alreadyExists: true, id: continuation.id, passNumber: continuation.payload.passNumber };
            }
            throw error;
          }
        })
      : null;
    return {
      schemaVersion: 1,
      snapshotId: payload.snapshotId,
      recovery,
      startPassNumber: payload.passNumber,
      lastPassNumber: last?.passNumber ?? payload.passNumber,
      completedPasses: results.length,
      batchLimit: payload.batchLimit ?? 1,
      claimed: results.reduce((sum, result) => sum + result.claimed, 0),
      succeeded: results.reduce((sum, result) => sum + result.succeeded, 0),
      retryableFailed: results.reduce((sum, result) => sum + result.retryableFailed, 0),
      terminalFailed: results.reduce((sum, result) => sum + result.terminalFailed, 0),
      backlogRemaining: last?.backlogRemaining ?? true,
      autoContinueUntilPass: payload.autoContinueUntilPass ?? null,
      scheduledContinuation,
    };
  }
}

type BackfillNormalizeWorkflowPayload = GermanyBackfillNormalizePayload | string;

export class WorldconsBackfillNormalizeWorkflow extends WorkflowEntrypoint<Env, BackfillNormalizeWorkflowPayload> {
  async run(event: WorkflowEvent<BackfillNormalizeWorkflowPayload>, step: WorkflowStep) {
    const payload = parseGermanyBackfillNormalizePayload(event.payload);
    if (!payload) throw new Error("case_backfill.invalid_normalize_workflow_payload");
    const maxPasses = payload.maxPasses ?? 1;
    const results: Awaited<ReturnType<typeof runGermanyBackfillNormalizePass>>[] = [];
    for (let index = 0; index < maxPasses; index += 1) {
      const passNumber = payload.passNumber + index;
      const passPayload = { ...payload, passNumber, maxPasses: undefined };
      const result = await step.do(`run-bounded-normalize-pass-${passNumber}`, { timeout: "10 minutes" }, async () => {
        try {
          return await runGermanyBackfillNormalizePass(
            this.env as unknown as Parameters<typeof runGermanyBackfillNormalizePass>[0],
            passPayload,
          );
        } catch (error) {
          throw new NonRetryableError(error instanceof Error ? error.message : String(error));
        }
      });
      results.push(result);
      if (!result.backlogRemaining) break;
    }
    const last = results.at(-1);
    return {
      schemaVersion: 1, snapshotId: payload.snapshotId, startPassNumber: payload.passNumber,
      lastPassNumber: last?.passNumber ?? payload.passNumber, completedPasses: results.length,
      batchLimit: payload.batchLimit ?? 25,
      claimed: results.reduce((sum, result) => sum + result.claimed, 0),
      succeeded: results.reduce((sum, result) => sum + result.succeeded, 0),
      retryableFailed: results.reduce((sum, result) => sum + result.retryableFailed, 0),
      terminalFailed: results.reduce((sum, result) => sum + result.terminalFailed, 0),
      backlogRemaining: last?.backlogRemaining ?? true,
    };
  }
}

type BackfillVerifyWorkflowPayload = GermanyBackfillVerifyPayload | string;

export class WorldconsBackfillVerifyWorkflow extends WorkflowEntrypoint<Env, BackfillVerifyWorkflowPayload> {
  async run(event: WorkflowEvent<BackfillVerifyWorkflowPayload>, step: WorkflowStep) {
    const payload = parseGermanyBackfillVerifyPayload(event.payload);
    if (!payload) throw new Error("case_backfill.invalid_verify_workflow_payload");
    const maxPasses = payload.maxPasses ?? 1;
    const results: Awaited<ReturnType<typeof runGermanyBackfillVerifyPass>>[] = [];
    for (let index = 0; index < maxPasses; index += 1) {
      const passNumber = payload.passNumber + index;
      const result = await step.do(`run-bounded-verify-pass-${passNumber}`, { timeout: "10 minutes" }, async () => {
        try {
          return await runGermanyBackfillVerifyPass(
            this.env as unknown as Parameters<typeof runGermanyBackfillVerifyPass>[0],
            { ...payload, passNumber, maxPasses: undefined },
          );
        } catch (error) {
          throw new NonRetryableError(error instanceof Error ? error.message : String(error));
        }
      });
      results.push(result);
      if (!result.backlogRemaining) break;
    }
    const last = results.at(-1);
    return {
      schemaVersion: 1, snapshotId: payload.snapshotId, startPassNumber: payload.passNumber,
      lastPassNumber: last?.passNumber ?? payload.passNumber, completedPasses: results.length,
      batchLimit: payload.batchLimit ?? 25,
      claimed: results.reduce((sum, result) => sum + result.claimed, 0),
      succeeded: results.reduce((sum, result) => sum + result.succeeded, 0),
      retryableFailed: results.reduce((sum, result) => sum + result.retryableFailed, 0),
      terminalFailed: results.reduce((sum, result) => sum + result.terminalFailed, 0),
      backlogRemaining: last?.backlogRemaining ?? true,
    };
  }
}

type BackfillPublishWorkflowPayload = GermanyBackfillPublishPayload | string;

export class WorldconsBackfillPublishWorkflow extends WorkflowEntrypoint<Env, BackfillPublishWorkflowPayload> {
  async run(event: WorkflowEvent<BackfillPublishWorkflowPayload>, step: WorkflowStep) {
    const payload = parseGermanyBackfillPublishPayload(event.payload);
    if (!payload) throw new Error("case_backfill.invalid_publish_workflow_payload");
    const maxPasses = payload.maxPasses ?? 1;
    const results: Awaited<ReturnType<typeof runGermanyBackfillPublishPass>>[] = [];
    for (let index = 0; index < maxPasses; index += 1) {
      const passNumber = payload.passNumber + index;
      const result = await step.do(`run-bounded-publish-pass-${passNumber}`, { timeout: "10 minutes" }, async () => {
        try {
          return await runGermanyBackfillPublishPass(
            this.env as unknown as Parameters<typeof runGermanyBackfillPublishPass>[0],
            { ...payload, passNumber, maxPasses: undefined },
          );
        } catch (error) {
          throw new NonRetryableError(error instanceof Error ? error.message : String(error));
        }
      });
      results.push(result);
      if (!result.backlogRemaining) break;
    }
    const last = results.at(-1);
    return {
      schemaVersion: 1, snapshotId: payload.snapshotId, startPassNumber: payload.passNumber,
      lastPassNumber: last?.passNumber ?? payload.passNumber, completedPasses: results.length,
      batchLimit: payload.batchLimit ?? 10,
      claimed: results.reduce((sum, result) => sum + result.claimed, 0),
      succeeded: results.reduce((sum, result) => sum + result.succeeded, 0),
      retryableFailed: results.reduce((sum, result) => sum + result.retryableFailed, 0),
      terminalFailed: results.reduce((sum, result) => sum + result.terminalFailed, 0),
      backlogRemaining: last?.backlogRemaining ?? true,
    };
  }
}

/**
 * Operator-invokable, administratively-authenticated single-case staged canary
 * Workflow. This is an ALTERNATIVE to the bearer-token `POST /v1/stage-canary`
 * route (which stays fail-closed when `WORLDCONS_CANARY_TOKEN` is unset): it is
 * triggered with `wrangler workflows trigger`, so authorization is the operator's
 * existing Cloudflare account/OAuth scope rather than a Worker Secret.
 *
 * It seeds exactly ONE case (German `de-bverfg` or US `us-scotus`) via the same
 * canonical modules the route uses — `planCanaryCase` (official host/URL identity
 * gating), `seedCanaryCase` (per-source rate limit + immutable audit + explicit
 * `stages/canary/` payload), and `dispatchCanaryCase` (fenced single Crawl Queue
 * dispatch). It never changes source ownership, never publishes, never bypasses
 * review, and never fabricates a seven-stage lineage. Every step is idempotent
 * (`step.do` name + deterministic job key), so a retry cannot duplicate the job,
 * and the returned values are small, serializable, non-secret IDs.
 */
export class WorldconsOperatorCanaryWorkflow extends WorkflowEntrypoint<Env, OperatorCanaryEvent | string> {
  async run(event: WorkflowEvent<OperatorCanaryEvent | string>, step: WorkflowStep) {
    const embedding=event.payload as unknown as {mode?:unknown;articleIds?:unknown;maxNew?:unknown};
    if(embedding?.mode==="repair-published-embeddings-bulk"){
      let command;
      try{command=parsePublishedEmbeddingBulkCommand(event.payload);}catch{throw new NonRetryableError("embedding.invalid_bulk_contract");}
      if(this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT!=="production"||!isM8KindEnabled(gate(this.env),"embedding-backfill"))
        throw new NonRetryableError("embedding.bulk_disabled");
      const app=this.env.WORLDCONS_APP_SERVICE as unknown as {runPublishedEmbeddingRepair(input:PublishedEmbeddingBulkRequest):Promise<import("../../../lib/ingest/published-embedding-repair").PublishedEmbeddingResult>};
      return runPublishedEmbeddingBulk(command,{
        repair:input=>app.runPublishedEmbeddingRepair(input),
        readState:()=>readPublishedEmbeddingBulkState(this.env.WORLDCONS_CORE),
        stateCheckpoint:(name,run)=>step.do(name,{timeout:"1 minute",retries:{limit:0,delay:"1 second"}},run),
        repairCheckpoint:(name,run)=>step.do(name,{timeout:"6 minutes",retries:{limit:0,delay:"1 second"}},run),
        pause:async name=>{await step.sleep(name,"2 minutes");},
      });
    }
    if(embedding?.mode==="repair-published-embeddings"){
      if(Object.keys(embedding).sort().join(",")!=="articleIds,maxNew,mode"||!Array.isArray(embedding.articleIds)||
        !embedding.articleIds.length||embedding.articleIds.length>50||new Set(embedding.articleIds).size!==embedding.articleIds.length||
        embedding.articleIds.some(id=>typeof id!=="string"||!/^[a-f0-9-]{36}$/u.test(id))||
        typeof embedding.maxNew!=="number"||!Number.isSafeInteger(embedding.maxNew)||embedding.maxNew<0||embedding.maxNew>32)
        throw new NonRetryableError("embedding.invalid_operator_contract");
      const app=this.env.WORLDCONS_APP_SERVICE as unknown as {runPublishedEmbeddingRepair(input:{articleIds:string[];maxNew:number}):Promise<import("../../../lib/ingest/published-embedding-repair").PublishedEmbeddingResult>};
      return step.do("repair-exact-published-embeddings",{timeout:"6 minutes",retries:{limit:0,delay:"1 second"}},()=>
        app.runPublishedEmbeddingRepair({articleIds:embedding.articleIds as string[],maxNew:embedding.maxNew as number}));
    }
    const germanCorrection = event.payload as unknown as { mode?: unknown; articleId?: unknown };
    const completeSource = germanCorrection?.mode === "repair-german-complete-source";
    const completeRubrum = germanCorrection?.mode === "repair-german-complete-rubrum";
    const ecliCorrection = germanCorrection?.mode === "repair-german-ecli-provenance";
    const joinedDockets = germanCorrection?.mode === "repair-german-joined-dockets";
    const dissentSummary = germanCorrection?.mode === "repair-german-dissent-summary";
    const sourceFlagSummary = germanCorrection?.mode === "repair-german-source-flag-summary";
    if (completeRubrum || sourceFlagSummary || dissentSummary || joinedDockets || ecliCorrection || completeSource || germanCorrection?.mode === "repair-german-legacy-publication") {
      const lookup = completeRubrum ? germanCompleteRubrumTarget : sourceFlagSummary ? germanSourceFlagSummaryTarget : dissentSummary ? germanDissentSummaryTarget : joinedDockets ? germanJoinedTarget : ecliCorrection ? germanEcliTarget : completeSource ? germanCompleteTarget : germanLegacyTarget;
      const publish = completeRubrum ? publishGermanCompleteRubrumInD1 : sourceFlagSummary ? publishGermanSourceFlagSummaryInD1 : dissentSummary ? publishGermanDissentSummaryInD1 : joinedDockets ? publishGermanJoinedDocketsInD1 : ecliCorrection ? publishGermanEcliCorrectionInD1 :
        completeSource ? publishGermanCompleteSourceInD1 : publishGermanLegacyCorrectionInD1;
      const target = lookup(germanCorrection.articleId);
      if (!target || Object.keys(germanCorrection).sort().join(",") !== "articleId,mode" ||
          this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production") {
        throw new NonRetryableError("german_legacy.invalid_command");
      }
      const result = await step.do("correct-german-legacy-publication", { timeout: "3 minutes", retries: { limit: 0, delay: "1 second" } },
        () => publish(this.env.WORLDCONS_CORE, {
          ingest: this.env.WORLDCONS_INGEST, bucket: this.env.WORLDCONS_RAW,
        }, target.id));
      const projection = await step.do("project-german-legacy-publication", { timeout: "2 minutes", retries: { limit: 1, delay: "15 seconds" } },
        () => consumeSearchRepair(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH,
          { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId }));
      // Use the same fenced E2E verifier as the scheduled queue consumer. The
      // durable outbox remains the retry path if immediate verification cannot finish.
      if ((completeRubrum || sourceFlagSummary || dissentSummary || joinedDockets || completeSource) && projection.status === "awaiting_verification" &&
          this.env.WORLDCONS_E2E_VERIFIER_ENABLED === "true" && this.env.E2E_PUBLIC_API) {
        const verification = await step.do("verify-german-joined-dockets", { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } },
          () => verifySearchRepair(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH,
            { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId }, {
              apiBaseUrl: this.env.WORLDCONS_E2E_VERIFIER_API_BASE_URL,
              deploymentRef: this.env.WORLDCONS_E2E_DEPLOYMENT_REF,
              transport: "root-public-provider-service-binding",
              fetch: ((input, init) => {
                const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
                url.pathname = url.pathname.replace(/^\/api\/cclrag2(?=\/|$)/, "/api");
                return this.env.E2E_PUBLIC_API.fetch(new Request(url, init));
              }) as typeof fetch,
            }));
        return { result, projection, verification };
      }
      return { result, projection };
    }
    const spanish=event.payload as unknown as {mode?:unknown;articleId?:unknown};
    if(spanish?.mode==="repair-published-spain-summary"){
      if(Object.keys(spanish).sort().join(",")!=="articleId,mode"||typeof spanish.articleId!=="string"||!spainCorrectionTarget(spanish.articleId))throw new NonRetryableError("spain_correction.invalid_command");
      const id=spanish.articleId;
      const result=await step.do("correct-exact-published-summary",{timeout:"3 minutes",retries:{limit:0,delay:"1 second"}},()=>
        repairPublishedSpainSummary({coreDb:this.env.WORLDCONS_CORE,bindings:stageCrawlerBindings(this.env)},id,event.instanceId));
      const app=this.env.WORLDCONS_APP_SERVICE as unknown as WorldconsOpsStageService;
      const projection=await step.do("project-corrected-public-version",{timeout:"2 minutes",retries:{limit:1,delay:"15 seconds"}},()=>app.runProjectArticle({articleId:id}));
      return {result,projection};
    }
    if (spanish?.mode === "repair-priority-spain-snapshot") {
      const target = spainPriorityTarget(spanish.articleId);
      if (Object.keys(spanish).sort().join(",") !== "articleId,mode" || !target) {
        throw new NonRetryableError("spain_priority.invalid_command");
      }
      const { id, hj } = target.source;
      const result = await step.do("correct-exact-priority-snapshot", { timeout: "3 minutes", retries: { limit: 0, delay: "1 second" } }, async () => {
        const official = await readSpainOfficialAdvisorySnapshot(hj, stageCrawlerBindings(this.env), { includeDetailIdentity: true });
        return publishSpainPriorityCorrectionInD1(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH, id, official);
      });
      const app = this.env.WORLDCONS_APP_SERVICE as unknown as WorldconsOpsStageService;
      const projection = await step.do("project-priority-correction", { timeout: "2 minutes", retries: { limit: 1, delay: "15 seconds" } },
        () => app.runProjectArticle({ articleId: id }));
      return { result, projection };
    }
    const reviewed = event.payload as unknown as {mode?:unknown;articleId?:unknown;seal?:unknown};
    if (reviewed?.mode === "verify-reviewed-publication") {
      if (Object.keys(reviewed).sort().join(",")!=="articleId,mode,seal" ||
          typeof reviewed.articleId!=="string" || typeof reviewed.seal!=="string" ||
          this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT!=="production" ||
          this.env.WORLDCONS_E2E_VERIFIER_ENABLED!=="true" || this.env.WORLDCONS_E2E_SEARCH_DISPATCH_ENABLED!=="true" ||
          this.env.WORLDCONS_E2E_SEARCH_CONSUMER_ENABLED!=="true" || this.env.WORLDCONS_E2E_SEARCH_CONSUMER_READY!=="true")
        throw new NonRetryableError("reviewed_release.invalid_command");
      const {articleId,seal}=reviewed;
      const result=await step.do("apply-reviewed-publication",{timeout:"3 minutes",retries:{limit:0,delay:"1 second"}},
        () => commitReviewedPublication(this.env.WORLDCONS_CORE,this.env.WORLDCONS_INGEST,this.env.WORLDCONS_RAW,articleId,seal));
      if (result.replay) return {result};
      const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
      const projection = await step.do("project-reviewed-publication", { timeout: "2 minutes", retries: { limit: 1, delay: "15 seconds" } },
        () => consumeSearchRepair(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH, message));
      if (projection.status !== "awaiting_verification") return { result, projection };
      const verification = await step.do("verify-reviewed-search", { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } },
        () => verifySearchRepair(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH, message, {
          apiBaseUrl: this.env.WORLDCONS_E2E_VERIFIER_API_BASE_URL,
          deploymentRef: this.env.WORLDCONS_E2E_DEPLOYMENT_REF,
          transport: "root-public-provider-service-binding",
          fetch: ((input, init) => {
            const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
            url.pathname = url.pathname.replace(/^\/api\/cclrag2(?=\/|$)/, "/api");
            return this.env.E2E_PUBLIC_API.fetch(new Request(url, init));
          }) as typeof fetch,
        }));
      return { result, projection, verification };
    }
    const remaining = event.payload as unknown as { mode?: unknown; articleId?: unknown; ledgerHash?: unknown };
    if (remaining?.mode === "repair-remaining-spain-snapshot") {
      if (Object.keys(remaining).sort().join(",") !== "articleId,ledgerHash,mode"
        || typeof remaining.ledgerHash !== "string" || !/^[a-f0-9]{64}$/u.test(remaining.ledgerHash)) {
        throw new NonRetryableError("spain_remaining.invalid_command");
      }
      const ledgerHash = remaining.ledgerHash;
      const target = await spainRemainingTarget(remaining.articleId, ledgerHash);
      if (!target) throw new NonRetryableError("spain_remaining.target_not_allowed");
      const { id, hj } = target.evidence;
      const result = await step.do("correct-exact-remaining-snapshot", { timeout: "3 minutes", retries: { limit: 0, delay: "1 second" } }, async () => {
        const official = await readSpainOfficialAdvisorySnapshot(hj, stageCrawlerBindings(this.env), { includeDetailIdentity: true });
        return publishSpainRemainingCorrectionInD1(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH, id, ledgerHash, official);
      });
      const projection = await step.do("project-remaining-correction", { timeout: "2 minutes", retries: { limit: 1, delay: "15 seconds" } },
        () => consumeSearchRepair(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH,
          { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId }));
      return { result, projection };
    }
    const catalog=event.payload as unknown as {mode?:unknown;articleId?:unknown};
    if(catalog?.mode==="repair-neubauer-anchor"){
      if(Object.keys(catalog).sort().join(",")!=="articleId,mode"||catalog.articleId!==NEUBAUER_RECOVERY_ARTICLE)throw new NonRetryableError("neubauer_recovery.invalid_command");
      const publication=await step.do("repair-neubauer-current-anchor",{timeout:"2 minutes",retries:{limit:0,delay:"1 second"}},()=>recoverNeubauerCatalogEnrichment(this.env.WORLDCONS_CORE,NEUBAUER_RECOVERY_ARTICLE));
      const app=this.env.WORLDCONS_APP_SERVICE as unknown as WorldconsOpsStageService;
      const projection=await step.do("project-neubauer-current-version",{timeout:"2 minutes",retries:{limit:1,delay:"10 seconds"}},()=>app.runProjectArticle({articleId:NEUBAUER_RECOVERY_ARTICLE}));
      return {publication,projection};
    }
    const scotus=event.payload as unknown as {mode?:unknown;articleId?:unknown};
    if(scotus?.mode==="scotus-auto-recover-one"){
      if(Object.keys(scotus).sort().join(",")!=="articleId,mode"||typeof scotus.articleId!=="string"||!(/^[a-f0-9-]{36}$/u.test(scotus.articleId)))
        throw new NonRetryableError("scotus.recovery_invalid_command");
      const articleId=scotus.articleId;
      const app=this.env.WORLDCONS_APP_SERVICE as unknown as WorldconsOpsStageService&{runScotusAutoRecovery(input:{articleId:string}):Promise<{state:string}>};
      const prepared=await step.do("scotus-policy-migration-"+articleId,{timeout:"2 minutes",retries:{limit:0,delay:"1 second"}},()=>app.runScotusAutoRecovery({articleId}));
      const publication=await step.do("scotus-automatic-publication-"+articleId,{timeout:"2 minutes",retries:{limit:1,delay:"10 seconds"}},()=>app.runPublishArticle({articleId}));
      return {prepared,publication};
    }
    const frWindow = parseFranceWindow(event.payload);
    if (frWindow) {
      const flags = ingestStageGateFromEnvironment(this.env as unknown as Record<string,string|undefined>);
      const queue = this.env.STAGE_QUEUE_DISCOVERY as unknown as IngestStageQueueSender | undefined;
      const crawler = stageCrawlerBindings(this.env);
      if (this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production" || franceCollectionMode(crawler) !== "api" ||
          !franceApiConfigured(crawler) || !isIngestStageEnabled(flags,"discovery") || !queue ||
          !this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST?.split(",").map(s=>s.trim()).includes("fr-conseil-constitutionnel"))
        throw new NonRetryableError("france.window_disabled");
      return step.do("recheck-constit-window", {timeout:"3 minutes",retries:{limit:0,delay:"1 second"}},
        () => runFranceWindow({core:this.env.WORLDCONS_CORE,ingest:this.env.WORLDCONS_INGEST,
          search:this.env.WORLDCONS_SEARCH,bucket:this.env.WORLDCONS_RAW,crawler},frWindow,queue));
    }
    const transport = parseTransportRetry(event.payload);
    if (transport) {
      const flags = ingestStageGateFromEnvironment(this.env as unknown as Record<string,string|undefined>);
      const queue = this.env.STAGE_QUEUE_CRAWL as unknown as IngestStageQueueSender | undefined;
      if (this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production" ||
          this.env.WORLDCONS_BVERFG_NEURIS_MODE !== "primary" || this.env.WORLDCONS_NEURIS_AUTO_ENABLED !== "true" ||
          !this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST?.split(",").map(s=>s.trim()).includes("de-bverfg") ||
          !isIngestStageEnabled(flags,"crawl") || !queue) throw new NonRetryableError("neuris.transport_disabled");
      return step.do("neuris-transport-recheck", {timeout:"2 minutes",retries:{limit:0,delay:"1 second"}},
        () => retryNeurisTransport({core:this.env.WORLDCONS_CORE,ingest:this.env.WORLDCONS_INGEST,
          search:this.env.WORLDCONS_SEARCH,bucket:this.env.WORLDCONS_RAW},transport,queue));
    }
    const terminology = germanRetryCommand(event.payload);
    if (terminology) {
      if (this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production" || !this.env.WORLDCONS_APP_SERVICE)
        throw new NonRetryableError("de_terminology.disabled");
      const app = this.env.WORLDCONS_APP_SERVICE as unknown as {
        runSummaryArticle(input: {articleId:string; source:"admin"; requestedProvider:"cloudflare-ai-gateway";
          expectedGermanTerminologyRetry:import("@/lib/cloudflare/summary/d1-summary-drain").SpainResummarySnapshotGuard}): Promise<unknown>;
      };
      return await step.do(terminology.mode, {timeout:"5 minutes",retries:{limit:0,delay:"1 second"}},
        () => recoverGermanTerminology({coreDb:this.env.WORLDCONS_CORE, ingestDb:this.env.WORLDCONS_INGEST}, terminology,
          (guard,articleId) => app.runSummaryArticle({articleId, source:"admin", requestedProvider:"cloudflare-ai-gateway",
            expectedGermanTerminologyRetry:guard})));
    }
    const historical = historyCommand(event.payload);
    if (historical) {
      if (this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production" ||
          this.env.WORLDCONS_E2E_VERIFIER_ENABLED !== "true" || !this.env.E2E_PUBLIC_API ||
          this.env.WORLDCONS_E2E_SEARCH_DISPATCH_ENABLED !== "true" ||
          this.env.WORLDCONS_E2E_SEARCH_CONSUMER_READY !== "true" ||
          this.env.WORLDCONS_E2E_SEARCH_CONSUMER_ENABLED !== "true")
        throw new NonRetryableError("german_publication.disabled");
      const result = await step.do("verify-existing-de-publication", { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } },
        () => restorePublishedSearch(this.env.WORLDCONS_CORE, this.env.WORLDCONS_INGEST, this.env.WORLDCONS_RAW,
          historical.seal));
      if (!historical.seal || !("outboxId" in result) || !result.outboxId || result.state !== "recorded") return result;
      const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
      const projection = await step.do("project-existing-de-publication", { timeout: "2 minutes", retries: { limit: 1, delay: "15 seconds" } },
        () => consumeSearchRepair(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH, message));
      if (projection.status !== "awaiting_verification") return { result, projection };
      const verification = await step.do("verify-existing-de-search", { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } },
        () => verifySearchRepair(this.env.WORLDCONS_CORE, this.env.WORLDCONS_SEARCH, message, {
          apiBaseUrl: this.env.WORLDCONS_E2E_VERIFIER_API_BASE_URL,
          deploymentRef: this.env.WORLDCONS_E2E_DEPLOYMENT_REF,
          transport: "root-public-provider-service-binding",
          fetch: ((input, init) => {
            const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
            url.pathname = url.pathname.replace(/^\/api\/cclrag2(?=\/|$)/, "/api");
            return this.env.E2E_PUBLIC_API.fetch(new Request(url, init));
          }) as typeof fetch,
        }));
      return { result, projection, verification };
    }
    const pinpoint = pinpointCommand(event.payload);
    if (pinpoint) {
      if (this.env.WORLDCONS_BVERFG_NEURIS_MODE !== "primary" ||
          this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production" ||
          this.env.WORLDCONS_E2E_VERIFIER_ENABLED !== "true" ||
          this.env.WORLDCONS_E2E_SEARCH_DISPATCH_ENABLED !== "true" ||
          this.env.WORLDCONS_E2E_SEARCH_CONSUMER_READY !== "true" ||
          this.env.WORLDCONS_E2E_SEARCH_CONSUMER_ENABLED !== "true")
        throw new NonRetryableError("neuris_pinpoint.disabled");
      const bindings = {coreDb: this.env.WORLDCONS_CORE, ingestDb: this.env.WORLDCONS_INGEST, bucket: this.env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"]};
      return step.do("verified-neuris-pinpoints", {timeout:"3 minutes",retries:{limit:0,delay:"1 second"}}, () => runPinpointCommand(bindings, pinpoint, event.instanceId));
    }
    const website=event.payload as unknown as {mode?:unknown;jobId?:unknown};
    if(website?.mode==="publish-neuris-dissent-supplement"||website?.mode==="finalize-neuris-dissent-supplement"){
      if(Object.keys(website).sort().join(",")!=="jobId,mode"||website.jobId!==NEURIS_DISSENT_TARGET.websiteJobId||
        this.env.WORLDCONS_BVERFG_NEURIS_MODE!=="primary")throw new NonRetryableError("neuris_supplement.invalid_command");
      const bindings={coreDb:this.env.WORLDCONS_CORE,ingestDb:this.env.WORLDCONS_INGEST,bucket:this.env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"]};
      if(website.mode==="publish-neuris-dissent-supplement"){
        const publication=await step.do("publish-official-dissent-supplement",{timeout:"3 minutes",retries:{limit:0,delay:"1 second"}},()=>publishNeurisDissentSupplement(bindings,stageCrawlerBindings(this.env),event.instanceId));
        const app=this.env.WORLDCONS_APP_SERVICE as unknown as WorldconsOpsStageService;
        const projection=await step.do("project-official-dissent-supplement",{timeout:"2 minutes",retries:{limit:1,delay:"10 seconds"}},()=>app.runProjectArticle({articleId:NEURIS_DISSENT_TARGET.articleId}));
        return {publication,projection};
      }
      const verified=await step.do("verify-completed-dissent-supplement",{timeout:"1 minute"},async()=>{
        const job=await getIngestStageJobById(bindings.ingestDb,NEURIS_DISSENT_TARGET.websiteJobId);
        if(!job||job.status!=="dead_letter"||job.last_error_code!=="neuris.core_identity_conflict")throw new NonRetryableError("neuris_supplement.wrong_job");
        return {fence:job.claimed_fencing_token,proof:await verifyPublishedDissentSupplement(bindings,job)};
      });
      const redrive=await step.do("redrive-dissent-supplement-job",{timeout:"1 minute",retries:{limit:0,delay:"1 second"}},()=>redriveIngestStageDeadLetter(bindings.ingestDb,{
        jobId:NEURIS_DISSENT_TARGET.websiteJobId,stage:"normalize",expectedFencingToken:verified.fence,operatorId:"operator:cloudflare-iam-german-recovery",
        reason:"Official court dissent supplement published and independently verified; original NeuRIS release preserved",now:new Date().toISOString()
      }));
      if(redrive.outcome!=="redriven")return {state:redrive.outcome};
      const dispatch=await step.do("dispatch-dissent-supplement-job",{timeout:"1 minute"},()=>dispatchIngestStagePass({
        ingestDb:bindings.ingestDb,queue:stageQueueSender(this.env,"normalize"),stage:"normalize",workerId:"german-recovery:"+event.instanceId,
        limit:1,leaseSeconds:300,now:new Date().toISOString(),jobId:NEURIS_DISSENT_TARGET.websiteJobId
      }));
      return {state:"verified_supplement_redriven",proof:verified.proof,dispatch};
    }
    if (website?.mode === "inspect-neuris-pinpoint-duplicate" || website?.mode === "resolve-neuris-pinpoint-duplicate") {
      const target = pinpointDuplicateTarget(website.jobId);
      const inspect = website.mode === "inspect-neuris-pinpoint-duplicate";
      const expectedKeys = inspect ? "jobId,mode" : "jobId,mode,proofHash";
      const flags = ingestStageGateFromEnvironment(this.env as unknown as Record<string,string|undefined>);
      if (!target || !isIngestStageEnabled(flags, target.stage) ||
          this.env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production" ||
          this.env.WORLDCONS_NEURIS_AUTO_ENABLED !== "true" ||
          !resolveIngestBootstrapSources(this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,NATIVE_CRAWLER_SOURCES).includes("de-bverfg") ||
          !String(this.env.M8_CRAWLER_SOURCE_EXCLUDE ?? "").split(",").map(s => s.trim()).includes("de-bverfg") ||
          Object.keys(website).sort().join(",") !== expectedKeys ||
          this.env.WORLDCONS_BVERFG_NEURIS_MODE !== "primary" ||
          this.env.WORLDCONS_E2E_STAGED_APPROVAL_ENABLED !== "true" || this.env.WORLDCONS_E2E_VERIFIER_ENABLED !== "true")
        throw new NonRetryableError("neuris.pinpoint_duplicate_invalid_command");
      const bindings = { coreDb: this.env.WORLDCONS_CORE, ingestDb: this.env.WORLDCONS_INGEST,
        bucket: this.env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"] };
      const verified = await step.do("verify-pinpoint-duplicate", { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } }, async () => {
        const job = await getIngestStageJobById(bindings.ingestDb, target.job);
        if (job?.status !== "dead_letter") throw new NonRetryableError("neuris.pinpoint_duplicate_not_terminal");
        const proof = await verifyPinpointDuplicate(bindings, this.env.WORLDCONS_SEARCH, job);
        return { fence: job.claimed_fencing_token, proofHash: await sha256Canonical(proof), proof };
      });
      if (inspect) return { state: "verified_pinpoint_duplicate", ...verified };
      if (verified.proofHash !== (website as { proofHash?: unknown }).proofHash)
        throw new NonRetryableError("neuris.pinpoint_duplicate_proof_changed");
      const redrive = await step.do("redrive-pinpoint-duplicate", { timeout: "1 minute", retries: { limit: 0, delay: "1 second" } },
        () => redriveIngestStageDeadLetter(bindings.ingestDb, { jobId: target.job, stage: target.stage,
          expectedFencingToken: verified.fence, operatorId: duplicateOperator, reason: duplicateReasonFor(target.job) + " " + verified.proofHash, now: new Date().toISOString() }));
      if (redrive.outcome !== "redriven") return { state: redrive.outcome };
      const dispatch = await step.do("dispatch-pinpoint-duplicate", { timeout: "1 minute" }, () => dispatchIngestStagePass({
        ingestDb: bindings.ingestDb, queue: stageQueueSender(this.env, target.stage), stage: target.stage,
        workerId: "german-recovery:" + event.instanceId, limit: 1, leaseSeconds: 300,
        now: new Date().toISOString(), jobId: target.job,
      }));
      return { state: "pinpoint_duplicate_redriven", ...verified, dispatch };
    }
    if (website?.mode === "inspect-neuris-short-duplicate" || website?.mode === "resolve-neuris-short-duplicate") {
      const target = shortDuplicateTarget(website.jobId);
      const inspect = website.mode === "inspect-neuris-short-duplicate";
      const expectedKeys = inspect ? "jobId,mode" : "jobId,mode,proofHash";
      if (!target || Object.keys(website).sort().join(",") !== expectedKeys ||
          this.env.WORLDCONS_BVERFG_NEURIS_MODE !== "primary" ||
          this.env.WORLDCONS_E2E_STAGED_APPROVAL_ENABLED !== "true" || this.env.WORLDCONS_E2E_VERIFIER_ENABLED !== "true")
        throw new NonRetryableError("neuris.short_duplicate_invalid_command");
      const bindings = { coreDb: this.env.WORLDCONS_CORE, ingestDb: this.env.WORLDCONS_INGEST,
        bucket: this.env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"] };
      const verified = await step.do("verify-short-duplicate", { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } }, async () => {
        const job = await getIngestStageJobById(bindings.ingestDb, target.job);
        if (job?.status !== "dead_letter") throw new NonRetryableError("neuris.short_duplicate_not_terminal");
        const proof = await verifyShortDuplicate(bindings, this.env.WORLDCONS_SEARCH, job);
        return { fence: job.claimed_fencing_token, proofHash: await sha256Canonical(proof), proof };
      });
      if (inspect) return { state: "verified_short_duplicate", ...verified };
      if (verified.proofHash !== (website as { proofHash?: unknown }).proofHash)
        throw new NonRetryableError("neuris.short_duplicate_proof_changed");
      const redrive = await step.do("redrive-short-duplicate", { timeout: "1 minute", retries: { limit: 0, delay: "1 second" } },
        () => redriveIngestStageDeadLetter(bindings.ingestDb, { jobId: target.job, stage: "normalize",
          expectedFencingToken: verified.fence, operatorId: shortOperator, reason: shortReason + " " + verified.proofHash, now: new Date().toISOString() }));
      if (redrive.outcome !== "redriven") return { state: redrive.outcome };
      const dispatch = await step.do("dispatch-short-duplicate", { timeout: "1 minute" }, () => dispatchIngestStagePass({
        ingestDb: bindings.ingestDb, queue: stageQueueSender(this.env, "normalize"), stage: "normalize",
        workerId: "german-recovery:" + event.instanceId, limit: 1, leaseSeconds: 300,
        now: new Date().toISOString(), jobId: target.job,
      }));
      return { state: "short_duplicate_redriven", ...verified, dispatch };
    }
    if(website?.mode==="resolve-known-neuris-website-duplicate"){
      if(Object.keys(website).sort().join(",")!=="jobId,mode"||website.jobId!==WEBSITE_DUPLICATE_JOB||
        this.env.WORLDCONS_BVERFG_NEURIS_MODE!=="primary")throw new NonRetryableError("neuris.known_duplicate_invalid_command");
      const bindings={coreDb:this.env.WORLDCONS_CORE,ingestDb:this.env.WORLDCONS_INGEST,bucket:this.env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"]};
      const verified=await step.do("verify-known-website-duplicate",{timeout:"2 minutes",retries:{limit:0,delay:"1 second"}},async()=>{
        const job=await getIngestStageJobById(bindings.ingestDb,WEBSITE_DUPLICATE_JOB);
        if(!job||job.status!=="dead_letter"||job.last_error_code!=="neuris.core_identity_conflict")throw new NonRetryableError("neuris.known_duplicate_wrong_job");
        return {fence:job.claimed_fencing_token,proof:await verifyKnownWebsiteDuplicate(bindings,job)};
      });
      const redrive=await step.do("redrive-verified-duplicate",{timeout:"1 minute",retries:{limit:0,delay:"1 second"}},()=>redriveIngestStageDeadLetter(bindings.ingestDb,{
        jobId:WEBSITE_DUPLICATE_JOB,stage:"normalize",expectedFencingToken:verified.fence,operatorId:"operator:cloudflare-iam-german-recovery",
        reason:"Exact same ECLI, tenor, complete 78 numbered reasons and existing verified NeuRIS publication",
        now:new Date().toISOString()
      }));
      if(redrive.outcome!=="redriven")return {state:redrive.outcome};
      const dispatch=await step.do("dispatch-known-website-duplicate",{timeout:"1 minute"},()=>dispatchIngestStagePass({
        ingestDb:bindings.ingestDb,queue:stageQueueSender(this.env,"normalize"),stage:"normalize",workerId:"german-recovery:"+event.instanceId,
        limit:1,leaseSeconds:300,now:new Date().toISOString(),jobId:WEBSITE_DUPLICATE_JOB
      }));
      return {state:"verified_duplicate_redriven",proof:verified.proof,dispatch};
    }
    const german=parseGermanyRecoveryCommand(event.payload);
    if(german){
      const flags=ingestStageGateFromEnvironment(this.env as unknown as Record<string,string|undefined>);
      if(this.env.WORLDCONS_BVERFG_NEURIS_MODE!=="primary"||this.env.WORLDCONS_NEURIS_AUTO_ENABLED!=="true"||
        !resolveIngestBootstrapSources(this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,NATIVE_CRAWLER_SOURCES).includes("de-bverfg")||
        !String(this.env.M8_CRAWLER_SOURCE_EXCLUDE??"").split(",").map(s=>s.trim()).includes("de-bverfg")||
        !["translate","publish","search"].every(s=>isIngestStageEnabled(flags,s as IngestStage)))throw new NonRetryableError("german_recovery.staged_ownership_unavailable");
      if(german.mode==="resolve-neuris-delay-alias"){
        const bindings={coreDb:this.env.WORLDCONS_CORE,ingestDb:this.env.WORLDCONS_INGEST,bucket:this.env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"]};
        const verified=await step.do("verify-exact-vz-duplicate",{timeout:"2 minutes"},async()=>{
          const job=await getIngestStageJobById(bindings.ingestDb,german.jobId);
          if(!job||job.source_key!=="de-bverfg"||job.stage!=="translate"||job.status!=="dead_letter"||
            job.source_version!=="neuris-auto-v1:"+german.normalizeJobId||job.last_error_code!=="neuris.identity_or_source_review_required")
            throw new NonRetryableError("german_recovery.wrong_job");
          const result=await runNeurisCorePromotion(bindings,german.normalizeJobId,new Date().toISOString());
          if(result.state!=="existing_owner"||!("aliasEvidence" in result)||!result.aliasEvidence||
            result.articleIds.length!==1||result.articleIds[0]!==german.ownerId)throw new NonRetryableError("german_recovery.alias_not_verified");
          return {fence:job.claimed_fencing_token,proof:result.aliasEvidence};
        });
        const redrive=await step.do("redrive-exact-vz-alias",{timeout:"1 minute",retries:{limit:0,delay:"1 second"}},()=>redriveIngestStageDeadLetter(bindings.ingestDb,{
          jobId:german.jobId,stage:"translate",expectedFencingToken:verified.fence,operatorId:"operator:cloudflare-iam-german-recovery",
          reason:"Court Vz identity and archived NeuRIS decision have identical complete reasons and tenor; existing published owner verified",
          now:new Date().toISOString()
        }));
        if(redrive.outcome!=="redriven")return {state:redrive.outcome};
        const dispatch=await step.do("dispatch-exact-vz-alias",{timeout:"1 minute"},()=>dispatchIngestStagePass({
          ingestDb:bindings.ingestDb,queue:stageQueueSender(this.env,"translate"),stage:"translate",workerId:"german-recovery:"+event.instanceId,
          limit:1,leaseSeconds:300,now:new Date().toISOString(),jobId:german.jobId
        }));
        return {state:"verified_duplicate_redriven",proof:verified.proof,dispatch};
      }
      const repaired=await step.do("reconcile-exact-legacy-machine-hold",{timeout:"2 minutes",retries:{limit:0,delay:"1 second"}},()=>
        recoverGermanLegacySummary({coreDb:this.env.WORLDCONS_CORE,bindings:stageCrawlerBindings(this.env)},german));
      const service=this.env.WORLDCONS_APP_SERVICE as unknown as WorldconsOpsStageService;
      const publication=await step.do("publish-reconciled-legacy-article",{timeout:"2 minutes"},()=>service.runPublishArticle({articleId:german.articleId,actorId:"german-legacy-recovery"}));
      if(!publication.published)return {state:"publication_unconfirmed",repaired,publication};
      const projection=await step.do("project-published-legacy-article",{timeout:"2 minutes"},()=>service.runProjectArticle({articleId:german.articleId}));
      return {state:projection.desiredEligible?"published_projected":"search_unconfirmed",repaired,publication,projection};
    }
    const aiCommand = parseNeurisAiOperatorCommand(event.payload);
    if (aiCommand) {
      assertNeurisAiOperatorAllowed(aiCommand, {
        mode: this.env.WORLDCONS_BVERFG_NEURIS_MODE,
        allowlist: this.env.WORLDCONS_NEURIS_METADATA_ADMISSION_JOBS,
      });
      const service = this.env.WORLDCONS_APP_SERVICE as unknown as {
        runNeurisAiOperator(command: NeurisAiOperatorCommand, workflowInstanceId: string): Promise<{
          state?: string; error?: string; articleId?: string; normalizeJobId?: string; summaryHash?: string | null;
        }>;
      };
      return step.do(`neuris-ai-${aiCommand.mode}-${aiCommand.articleId}`,
        { timeout: "3 minutes", retries: { limit: 0, delay: "1 second" } }, () =>
          service.runNeurisAiOperator(aiCommand, event.instanceId));
    }
    const metadataCommand = parseNeurisMetadataCommand(event.payload);
    if (metadataCommand) {
      return step.do(`neuris-metadata-${metadataCommand.mode}-${metadataCommand.normalizeJobId}`, { timeout: "3 minutes" }, () =>
        runNeurisMetadataOperator({
          coreDb: this.env.WORLDCONS_CORE, ingestDb: this.env.WORLDCONS_INGEST,
          bucket: this.env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"],
        }, metadataCommand, {
          mode: this.env.WORLDCONS_BVERFG_NEURIS_MODE,
          allowlist: this.env.WORLDCONS_NEURIS_METADATA_ADMISSION_JOBS,
        }, event.instanceId, new Date().toISOString()));
    }
    const parsed = parseOperatorCanaryEvent(event.payload);
    if (!parsed.ok) throw new NonRetryableError(parsed.error);
    const payload = parsed.value;

    setRuntimeD1Bindings({
      worldcons_core: this.env.WORLDCONS_CORE,
      worldcons_ingest: this.env.WORLDCONS_INGEST,
      worldcons_search: this.env.WORLDCONS_SEARCH,
      worldcons_ops: this.env.WORLDCONS_OPS,
    });
    const ingestDb = this.env.WORLDCONS_INGEST as unknown as Parameters<typeof seedCanaryCase>[0];

    // ---- Discover-one branch (Germany + US; genuine seventh stage) --------
    // Seed a GENUINE `discovery` stage job that fetches the real official source
    // listing (BVerfG homepage SSR anchors, or the official suprecourt.gov
    // slip-opinion term listing) — never a caller-supplied candidate. It yields
    // exactly ONE child `crawl` job with the same `canary-owner:<canaryId>`
    // provenance. It carries no candidate URL/ECLI/docket, so it can neither
    // fabricate nor masquerade the discovery step. Continuing the chain uses the
    // existing `advance` mode.
    if (payload.payloadKind === "discover-one") {
      const discoveryBinding = (this.env.STAGE_QUEUE_DISCOVERY as unknown as IngestStageQueueSender | undefined);
      const rawBucket = this.env.WORLDCONS_RAW as unknown as Parameters<typeof enqueueCanaryDiscovery>[1];
      // Derive the canary id from the stable workflow instance seed so a replay
      // cannot seed a second case. The `now` used by the actual D1/R2 write is
      // inside the step (also replay-idempotent via the deterministic job key).
      const canaryId = await canaryDiscoveryId(payload.sourceKey, event.instanceId);
      const seeded = await step.do(`discover-one-seed-${payload.sourceKey}-${canaryId}`, { timeout: "2 minutes" }, () =>
        enqueueCanaryDiscovery(ingestDb, rawBucket, {
          sourceKey: payload.sourceKey,
          rangeDays: payload.rangeDays,
          canaryId,
          operatorId: payload.operatorId,
          now: new Date().toISOString(),
        }),
      );
      let dispatch: { dispatched: boolean; enqueued: number; reason: string } | null = null;
      if (payload.dispatch) {
        if (!discoveryBinding) throw new NonRetryableError("operator_canary.discovery_queue_binding_missing");
        dispatch = await step.do(`discover-one-dispatch-${canaryId}`, { timeout: "2 minutes" }, () =>
          dispatchCanaryCase({
            ingestDb,
            queue: discoveryBinding,
            jobId: seeded.jobId,
            canaryId,
            operatorId: payload.operatorId,
            deploymentRef: null,
            stage: "discovery",
            now: new Date().toISOString(),
          }),
        );
      }
      return {
        schemaVersion: 1,
        mode: "discover-one" as const,
        sourceKey: payload.sourceKey,
        canaryId,
        jobId: seeded.jobId,
        created: seeded.created,
        payloadRef: seeded.payloadRef,
        dispatchReason: dispatch?.reason ?? null,
        enqueued: dispatch?.enqueued ?? 0,
        note: "Seeded exactly one genuine official-listing discovery job (Germany or United States). It yields at most one child crawl job with same-case provenance; continue the chain via the advance mode. It does not publish, bypass review, or change ownership.",
      };
    }

    // ---- Read-only US guard audit branch ---------------------------------
    // A STRICTLY READ-ONLY operator probe. It accepts ONLY the exact `us-scotus`
    // source key and a validated Core UUID, calls the EXACT runtime US
    // manual-approval guard the staged public-judgment gate uses
    // (`auditUsManualApprovalGuardOnce` -> `evaluateUsManualApprovalGuard`)
    // against the live Core D1, and returns a bounded, non-secret readback. It
    // NEVER writes to any D1 database, never publishes, never seeds or dispatches
    // a job, and never echoes the Core row or PDF bytes. This provides a
    // production witness of the guard while the canary rate limit is in effect;
    // it is distinct from a real seven-stage canary block.
    if (payload.payloadKind === "audit-us-guard-one") {
      const readback = await step.do(`audit-us-guard-one-${payload.articleId}`, { timeout: "1 minute" }, () =>
        auditUsManualApprovalGuardOnce(this.env.WORLDCONS_CORE as unknown as Parameters<typeof auditUsManualApprovalGuardOnce>[0], {
          sourceKey: payload.sourceKey,
          articleId: payload.articleId,
        }),
      );
      return {
        schemaVersion: 1,
        mode: "audit-us-guard-one" as const,
        sourceKey: payload.sourceKey,
        operatorId: payload.operatorId,
        readOnly: true,
        outcome: readback.ok ? ("authenticated" as const) : readback.retry ? ("retry" as const) : ("blocked" as const),
        code: readback.code,
        blocked: readback.blocked,
        retry: readback.retry,
        receiptPresent: readback.receiptPresent,
        receiptAuthenticated: readback.receiptAuthenticated,
        officialPdfProvenancePresent: readback.officialPdfProvenancePresent,
        note: "Read-only US manual-approval guard probe. It reuses the exact staged public-judgment guard against the live Core D1 and returns only a bounded verdict. It does NOT publish, dispatch, seed, or write any D1 row, and it is NOT a seven-stage canary lineage.",
      };
    }

    // ---- Private US single-case summary branch ---------------------------
    // A bounded, owner-controlled PRIVATE processing op — NOT a human approval.
    // It accepts ONLY the exact `us-scotus` source key and a validated Core UUID,
    // and it produces a genuine Korean `summary_json`/`korean_title` for the ONE
    // named US case via the real per-item private summarizer
    // (`WorldconsOpsService.runPrivateUsSummary`, which itself uses the shared
    // Gemini `summarizeArticle`). Every precondition (source, private hold,
    // verified official-PDF provenance, cleaned text, no P3, no human receipt)
    // is enforced inside the module and fails closed with zero writes. It NEVER
    // releases the private hold, publishes, stages Search, records a human
    // receipt, or changes source ownership. The `step.do` name is keyed on the
    // exact article id and the module is idempotent, so a Workflow retry cannot
    // double-summarize.
    if (payload.payloadKind === "prepare-us-private-summary-one") {
      const appService = this.env.WORLDCONS_APP_SERVICE as unknown as {
        runPrivateUsSummary(input: { articleId: string }): Promise<Awaited<ReturnType<typeof runD1PrivateUsSummary>>>;
      };
      if (!appService || typeof appService.runPrivateUsSummary !== "function") {
        throw new NonRetryableError("operator_canary.private_us_summary_service_missing");
      }
      const outcome = await step.do(`prepare-us-private-summary-one-${payload.articleId}`, { timeout: "10 minutes" }, () =>
        appService.runPrivateUsSummary({ articleId: payload.articleId }),
      );
      return {
        schemaVersion: 1,
        mode: "prepare-us-private-summary-one" as const,
        sourceKey: payload.sourceKey,
        articleId: payload.articleId,
        operatorId: payload.operatorId,
        status: outcome.status,
        reason: outcome.reason ?? null,
        retryable: outcome.retryable ?? null,
        provider: outcome.provider ?? null,
        model: outcome.model ?? null,
        lifecycleSynced: outcome.lifecycleSynced ?? false,
        publicationUntouched: true,
        searchUntouched: true,
        reviewHoldPreserved: true,
        note: "Owner-controlled PRIVATE single-case US summary. It writes only summary_json/korean_title and preserves collection.publishable=false and review.required=true. It is NOT a human approval: it never publishes, stages Search, records a human receipt, or changes source ownership. Human publication still requires the exact snapshot-bound publish-reviewed path.",
      };
    }

    // ---- Ordinary DE bootstrap branch (Germany only; NON-canary) ----------
    // A bounded one-off that seeds the EXACT ordinary daily discovery job the
    // `0 21 * * *` scheduled bootstrap would (`enqueueIngestStageDiscovery`, the
    // regular `stages/ingest-discovery-request/de-bverfg/...` payload with no
    // canary marker). It first consults the LIVE M8 exclude and staged allowlist
    // from env and requires exact-paired ownership + an enabled Production
    // `discovery` stage; otherwise it fails closed with no side effect. It then
    // optionally dispatches the single ordinary job via the ordinary fenced
    // dispatcher (never the canary-owner path); when dispatch is false the job
    // simply waits for the normal `*/15` dispatcher.
    if (payload.payloadKind === "bootstrap-de-one") {
      const gateForPrecondition = ingestStageGateFromEnvironment(this.env as unknown as Record<string, string | undefined>);
      const precondition = evaluateBootstrapDeOnePrecondition({
        gate: gateForPrecondition,
        stagedAllowlistRaw: this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,
        m8ExcludeRaw: this.env.M8_CRAWLER_SOURCE_EXCLUDE,
        nativeSources: NATIVE_CRAWLER_SOURCES,
      });
      if (!precondition.ok) throw new NonRetryableError(precondition.reason ?? "bootstrap_de_one.precondition_failed");

      const rawBucket = this.env.WORLDCONS_RAW as unknown as Parameters<typeof enqueueIngestStageDiscovery>[1];
      // The ordinary scheduled bootstrap limit (1 in Production); never widened.
      const bootstrapLimit = boundedStageInteger(this.env.WORLDCONS_INGEST_STAGE_BOOTSTRAP_LIMIT, 1, 1, 20);
      if (bootstrapLimit !== 1) throw new NonRetryableError("bootstrap_de_one.limit_must_equal_one");
      const seeded = await step.do("bootstrap-de-one-seed-de-bverfg", { timeout: "2 minutes" }, () =>
        enqueueIngestStageDiscovery(this.env.WORLDCONS_INGEST, rawBucket, {
          sourceKey: BOOTSTRAP_DE_ONE_SOURCE_KEY,
          limit: bootstrapLimit,
          now: new Date().toISOString(),
        }),
      );
      let dispatch: { dispatched: boolean; enqueued: number; reason: string } | null = null;
      if (payload.dispatch) {
        const discoveryBinding = (this.env.STAGE_QUEUE_DISCOVERY as unknown as IngestStageQueueSender | undefined);
        if (!discoveryBinding) throw new NonRetryableError("bootstrap_de_one.discovery_queue_binding_missing");
        const leaseSeconds = boundedStageInteger(this.env.WORLDCONS_INGEST_STAGE_LEASE_SECONDS, 300, 30, 3600);
        const pass = await step.do("bootstrap-de-one-dispatch", { timeout: "2 minutes" }, () =>
          dispatchIngestStagePass({
            ingestDb: this.env.WORLDCONS_INGEST,
            queue: discoveryBinding,
            stage: "discovery",
            // Ordinary worker identity: this is NOT a canary-owner dispatch.
            workerId: `bootstrap-de-one:${event.instanceId}`,
            limit: 1,
            leaseSeconds,
            now: new Date().toISOString(),
            jobId: seeded.jobId,
          }),
        );
        dispatch = {
          dispatched: pass.enqueued === 1,
          enqueued: pass.enqueued,
          reason: pass.enqueued === 1 ? "bootstrap_de_one.dispatched" : "bootstrap_de_one.dispatch_no_change",
        };
      }
      return {
        schemaVersion: 1,
        mode: "bootstrap-de-one" as const,
        sourceKey: BOOTSTRAP_DE_ONE_SOURCE_KEY,
        jobId: seeded.jobId,
        created: seeded.created,
        limit: bootstrapLimit,
        pairedOwnership: true,
        stagedSources: precondition.stagedSources,
        effectiveM8Sources: precondition.effectiveM8Sources,
        dispatchReason: dispatch?.reason ?? null,
        enqueued: dispatch?.enqueued ?? 0,
        note: "Seeded exactly one ORDINARY staged Germany discovery job (no canary marker). The normal */15 dispatcher processes it, or an immediate one-shot dispatch was performed on request. It does not publish, bypass review, or change ownership.",
      };
    }

    // ---- Advance branch ----------------------------------------------------
    // Continue an already-seeded canary by exactly one stage. No source/URL/identity
    // is accepted here; provenance comes only from the durable job row + the
    // stage-advance event. `advanceCanaryCase` dispatches the next job to the
    // correct per-stage queue via the Worker's own bindings.
    if (payload.payloadKind === "advance") {
      const advanced = await step.do(`advance-${payload.canaryId}-${payload.jobId}`, { timeout: "2 minutes" }, () =>
        advanceCanaryCase({
          ingestDb,
          jobId: payload.jobId,
          canaryId: payload.canaryId,
          operatorId: payload.operatorId,
          deploymentRef: null,
          now: new Date().toISOString(),
          queueFor: (stage) => stageQueueSender(this.env, stage),
        }),
      );
      if (!advanced.advanced) {
        throw new NonRetryableError(advanced.reason);
      }
      return {
        schemaVersion: 1,
        mode: "advance" as const,
        jobId: payload.jobId,
        canaryId: payload.canaryId,
        fromStage: advanced.fromStage,
        nextStage: advanced.nextStage,
        nextJobId: advanced.nextJobId,
        sourceKey: advanced.sourceKey,
        dispatched: advanced.dispatched,
        enqueued: advanced.enqueued,
        reason: advanced.reason,
        note: "Advanced exactly one already-succeeded canary job to its next stage. No publish, no review bypass, no ownership change.",
      };
    }

    // ---- Seed branch -------------------------------------------------------
    const rawBucket = this.env.WORLDCONS_RAW as unknown as Parameters<typeof seedCanaryCase>[1];
    const crawlBinding = (this.env.STAGE_QUEUE_CRAWL as unknown as IngestStageQueueSender | undefined);
    if (!crawlBinding) throw new NonRetryableError("operator_canary.crawl_queue_binding_missing");

    // Deterministic step ids from the event identity keep a workflow retry from
    // re-seeding (the job key is idempotent) or double-dispatching (the fence and
    // per-source rate limit make the second attempt a no-op).
    const stepKey = `${payload.sourceKey}:${payload.ecli ?? payload.docket ?? "case"}`;
    const now = new Date().toISOString();

    // Plan and seed in ONE step so only a small, serializable result crosses the
    // step boundary (the full candidate is persisted to R2 by seedCanaryCase).
    // A denied plan is recorded by seedCanaryCase as an immutable audit row and
    // returned with `jobId: null`; it is never retried or fabricated into a job.
    const seed = await step.do(`seed-${payload.sourceKey}-${payload.ecli ?? payload.docket ?? "case"}`, { timeout: "2 minutes" }, () =>
      (async () => {
        const plan = await planCanaryCase(
          {
            sourceKey: payload.sourceKey,
            candidateUrl: payload.candidateUrl,
            identifiers: {
              ...(payload.ecli ? { ecli: payload.ecli } : {}),
              ...(payload.docket ? { docket: payload.docket } : {}),
            },
          },
          { now },
        );
        return seedCanaryCase(ingestDb, rawBucket, plan, {
          operatorId: payload.operatorId,
          deploymentRef: null,
          now,
        });
      })(),
    );
    if (!seed.jobId) {
      return {
        schemaVersion: 1,
        mode: payload.mode,
        stepKey,
        outcome: seed.outcome,
        reason: seed.reason,
        sourceKey: seed.sourceKey,
        canaryId: seed.canaryId,
        enqueued: 0,
        note: "Canary denied at the source/identity gate; an immutable audit row was recorded and no job was seeded.",
      };
    }

    let dispatch: { dispatched: boolean; enqueued: number; reason: string } | null = null;
    if (payload.mode === "seed-and-dispatch") {
      dispatch = await step.do(`dispatch-${seed.canaryId}`, { timeout: "2 minutes" }, () =>
        dispatchCanaryCase({
          ingestDb,
          queue: crawlBinding,
          jobId: seed.jobId as string,
          canaryId: seed.canaryId,
          operatorId: payload.operatorId,
          deploymentRef: null,
          stage: "crawl",
          now,
        }),
      );
    }

    // Only non-secret identifiers/status are returned; never the candidate body,
    // token, or any credential.
    return {
      schemaVersion: 1,
      mode: payload.mode,
      stepKey,
      outcome: seed.outcome,
      reason: seed.reason,
      sourceKey: seed.sourceKey,
      canaryId: seed.canaryId,
      candidateId: seed.candidateId,
      jobId: seed.jobId,
      identityEcli: seed.identityEcli,
      identityDocket: seed.identityDocket,
      enqueued: dispatch?.enqueued ?? 0,
      dispatchReason: dispatch?.reason ?? null,
      note: "Canary seeds and dispatches exactly one staged Crawl job. It does not publish, bypass review, or produce a seven-stage lineage; observe with pnpm audit:canary-lineage.",
    };
  }
}

/**
 * The control-plane trigger is Cloudflare account OAuth (wrangler workflows
 * trigger), not an HTTP endpoint. Each invocation is bound to ONE existing
 * official Spanish court article. A fresh read-only preview supplies the
 * current version and evidence-bound plan hash; apply requires both exact
 * values and re-runs the existing publication/CAS/E2E approval guards.
 */
export class WorldconsSpainDateOperatorWorkflow extends WorkflowEntrypoint<Env, unknown> {
  async run(event: WorkflowEvent<unknown>, step: WorkflowStep) {
    const validated = parseSpainDateOperatorCommand(event.payload);
    if (!validated.ok) throw new NonRetryableError(validated.reason);
    const command = validated.command;
    setRuntimeD1Bindings({
      worldcons_core: this.env.WORLDCONS_CORE,
      worldcons_search: this.env.WORLDCONS_SEARCH,
      worldcons_ingest: this.env.WORLDCONS_INGEST,
      worldcons_ops: this.env.WORLDCONS_OPS,
    });
    const actorId = CLOUD_IAM_OPERATOR_ACTOR;
    const correlationId = `cf-workflow:spain-date:${event.instanceId}`;
    const core = this.env.WORLDCONS_CORE;
    const planned = await step.do(`preview-${command.articleId}`, { timeout: "3 minutes" },
      async () => {
        const result = await applySpainDateOnlyRepublication({
          core, articleId: command.articleId, actorId, correlationId, apply: false,
        });
        if (result.status !== "planned") return { status: result.status, reason: "no_eligible_managed_correction" };
        return {
          status: result.status,
          articleId: result.articleId,
          previousVersionId: result.previousVersionId,
          correctedOriginalPublishedAt: result.correctedOriginalPublishedAt,
          decisionDate: result.decisionDate,
          evidenceSha256: result.evidenceSha256,
          authorizationBasis: result.authorizationBasis,
          planHash: result.planHash,
        };
      });
    if (planned.status !== "planned") return { mode: command.mode, ...planned };
    if (command.mode === "preview") {
      return { mode: command.mode, ...planned, readOnly: true };
    }
    // Managed E2E owners and legacy operator authorizations are distinct.
    // Cloudflare IAM triggers are independently audited by the provider; the
    // explicit legacy event carries its own record bound to plan/version/date.
    if (planned.authorizationBasis === "operator_authorization" && command.mode !== "apply-legacy") {
      return { mode: command.mode, status: "approval_required", articleId: command.articleId };
    }
    if (planned.authorizationBasis === "managed_generation" && command.mode !== "apply") {
      throw new NonRetryableError("spain_date_operator.legacy_receipt_not_applicable");
    }
    if (command.expectedVersionId !== planned.previousVersionId || command.confirmPlanHash !== planned.planHash) {
      throw new NonRetryableError("spain_date_operator.stale_preview");
    }
    if (command.mode === "apply-legacy"
      && (command.operatorAuthorization?.evidenceSha256 !== planned.evidenceSha256
        || command.operatorAuthorization?.correctedOriginalPublishedAt !== planned.correctedOriginalPublishedAt)) {
      throw new NonRetryableError("spain_date_operator.legacy_receipt_evidence_mismatch");
    }
    const applied = await step.do(`apply-${command.articleId}`, { timeout: "5 minutes" },
      () => applySpainDateOnlyRepublication({
        core, articleId: command.articleId, actorId, correlationId,
        apply: true, confirmPlanHash: command.confirmPlanHash,
        ...(command.mode === "apply-legacy" ? { operatorAuthorization: command.operatorAuthorization } : {}),
      }));
    if (applied.status !== "applied") return { mode: command.mode, ...applied };
    if (!applied.searchRepairOutboxId || !applied.generationId) {
      return { mode: command.mode, ...applied, verification: "queued_missing_outbox_receipt" };
    }
    // The E2E search outbox remains durable even if this immediate attempt
    // cannot complete; normal Queue/cron consumers retry with fenced budgets.
    const search = await step.do(`search-${command.articleId}`, { timeout: "4 minutes" }, async () => {
      const message = {
        schemaVersion: 1, type: "e2e-search-repair", outboxId: applied.searchRepairOutboxId!,
      };
      try {
        const consumed = await consumeSearchRepair(core, this.env.WORLDCONS_SEARCH, message);
        if (!["awaiting_verification", "terminal"].includes(consumed.status)) {
          return { apply: consumed.status, verify: "pending" };
        }
        const verified = await verifySearchRepair(core, this.env.WORLDCONS_SEARCH, message, {
          apiBaseUrl: this.env.WORLDCONS_E2E_VERIFIER_API_BASE_URL,
          deploymentRef: this.env.WORLDCONS_E2E_DEPLOYMENT_REF,
        });
        return { apply: consumed.status, verify: verified.status };
      } catch {
        return { apply: "retry_pending", verify: "pending" };
      }
    });
    return { mode: command.mode, ...applied, search };
  }
}

/**
 * IAM-triggered single normal discovery job; no public HTTP endpoint, direct
 * Core insert, fake approval, or alternative publication path.
 */
export class WorldconsSpainIncrementalRecoveryWorkflow extends WorkflowEntrypoint<Env, unknown> {
  async run(event: WorkflowEvent<unknown>, step: WorkflowStep) {
    const payload = event.payload;
    if (payload && typeof payload === "object" && !Array.isArray(payload)
      && (payload as Record<string, unknown>).mode === "resummarize-incomplete-source") {
      const command = parseSpainResummaryCommand(payload);
      if (!command) throw new NonRetryableError("spain_resummary.invalid_command");
      const flags = ingestStageGateFromEnvironment(this.env as unknown as Record<string, string | undefined>);
      if (!isIngestStageEnabled(flags,"public-judgment") ||
          !pairedSpainStagedOwnership(this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,this.env.M8_CRAWLER_SOURCE_EXCLUDE))
        throw new NonRetryableError("spain_resummary.staged_ownership_unavailable");
      const ctx = {coreDb:this.env.WORLDCONS_CORE,ingestDb:this.env.WORLDCONS_INGEST,bindings:stageCrawlerBindings(this.env)};
      const service = this.env.WORLDCONS_APP_SERVICE as unknown as {
        runSummaryArticle(input:{articleId:string;source:"admin";requestedProvider:"cloudflare-ai-gateway";expectedSpainResummary:SpainResummarySnapshotGuard}):Promise<unknown>
      };
      const results: SpainResummaryResult[] = [];
      for (const articleId of command.articleIds) {
        const prepared = await step.do("verify-full-source-"+articleId,{timeout:"3 minutes"},() => prepareSpainFullSourceResummary(ctx,articleId));
        if (!isPreparedSpainResummary(prepared)) {
          results.push({articleId,state:prepared.state});
          continue;
        }
        if (command.action === "preview") {
          results.push({articleId,state:"ready",hjId:prepared.hjId,sourceChars:prepared.sourceChars});
          continue;
        }
        // A resummary is a paid, mutating request. Never repeat it automatically
        // after an ambiguous service response; the helper verifies durable effects.
        const result = await step.do("resummarize-and-redrive-"+articleId,{timeout:"5 minutes",retries:{limit:0,delay:"1 second"}},() =>
          applySpainFullSourceResummary(ctx,prepared,guard => service.runSummaryArticle({articleId,source:"admin",requestedProvider:"cloudflare-ai-gateway",expectedSpainResummary:guard})));
        results.push(result);
      }
      return {mode:command.mode,action:command.action,selected:command.articleIds.length,
        verified:results.filter(x=>x.state==="summary_verified").length,redriven:results.filter(x=>x.redrive==="redriven").length,results};
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)
      && (payload as Record<string, unknown>).mode === "recheck-official-notice-batch") {
      const parsed = parseSpainNoticeRecheckCommand(payload);
      if (!parsed.ok) throw new NonRetryableError(parsed.reason);
      const command = parsed.command;
      const targets = await step.do("find-stale-official-notice-snapshots", {timeout:"2 minutes"},async()=>{
        const result = await this.env.WORLDCONS_CORE.prepare(
          "SELECT id FROM articles WHERE source_key='es-tribunal-constitucional' "+
          "AND json_extract(CASE WHEN json_valid(source_metadata) THEN source_metadata ELSE '{}' END,'$.review.reason')='official_metadata_requires_review' "+
          "ORDER BY original_published_at,id LIMIT ?"
        ).bind(command.limit).all<{id:string}>();
        if (!result.results) throw Error("spain_notice.inventory_unavailable");
        return result.results.map(x=>x.id);
      });
      const details: Array<{articleId:string;state:string;dateConflict?:boolean;redrive?:string}> = [];
      let accepted = 0;
      for(const articleId of targets) {
        const result = await step.do<SpainNoticeRecheckResult>("recheck-"+articleId,{timeout:"3 minutes",retries:{limit:2,delay:"30 seconds",backoff:"exponential"}},()=>recheckSpanishOfficialNotice({
          coreDb:this.env.WORLDCONS_CORE,
          bindings:stageCrawlerBindings(this.env),
          articleId,apply:command.action==="apply",
        }));
        const row:{articleId:string;state:string;dateConflict?:boolean;redrive?:string}={articleId,state:result.state,
          ...(result.dateConflict?{dateConflict:true}:{})};
        if (command.action === "apply" && result.state === "corrected" && accepted < INGEST_STAGE_REDRIVE_MAX_PER_WINDOW) {
          const moved=await step.do("redrive-after-recheck-"+articleId,{timeout:"2 minutes"},async()=>{
            const jobs=await this.env.WORLDCONS_INGEST.prepare(
              "SELECT id,claimed_fencing_token FROM ingest_stage_jobs WHERE stage='public-judgment' "+
              "AND status='dead_letter' AND source_key='es-tribunal-constitucional' AND article_id=? AND content_hash=? "+
              "AND last_error_code='e2e.automatic_approval_review_required' ORDER BY created_at DESC LIMIT 2"
            ).bind(articleId,result.contentHash).all<{id:string;claimed_fencing_token:string|null}>();
            if(!jobs.results) throw Error("spain_notice.redrive_lookup_unavailable");
            if(jobs.results.length!==1) return "not_exactly_one_matching_job";
            const redriven=await redriveIngestStageDeadLetter(this.env.WORLDCONS_INGEST,{
              jobId:jobs.results[0].id,stage:"public-judgment",
              expectedFencingToken:jobs.results[0].claimed_fencing_token,
              operatorId:"operator:cloudflare-iam-spain-notice",
              reason:"Official HJ source now verifies exact stored text and rescinds stale machine advisory",
              now:new Date().toISOString()
            });
            return redriven.outcome;
          });
          row.redrive=moved;
          if(moved==="redriven") accepted++;
        }
        details.push(row);
      }
      return {mode:command.mode,action:command.action,selected:targets.length,
        corrected:details.filter(x=>x.state==="corrected").length,
        riskHeld:details.filter(x=>["summary_risk_or_invalid","risk_reclassifiable","risk_reclassified"].includes(x.state)).length,
        riskReclassified:details.filter(x=>x.state==="risk_reclassified").length,
        sourceAbsentReclassified:details.filter(x=>x.state==="source_absent_classified").length,
        dateConflicts:details.filter(x=>x.dateConflict).length,
        redriven:accepted,results:details,
        note:"A no-new-doctrine advisory never excludes cases. Missing official bodies and independent summary risks remain explicitly labeled without changing stored text or summaries. Only fully verified risk-free items are redriven through ordinary fenced approval, publish and search stages."};
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)
      && (payload as Record<string, unknown>).mode === "recover-body-recheck-archive") {
      const p=payload as Record<string,unknown>,target=spainBodyArchiveTarget(p.hjId);
      const flags=ingestStageGateFromEnvironment(this.env as unknown as Record<string,string|undefined>);
      if(Object.keys(p).sort().join(",")!=="hjId,mode,schemaVersion"||p.schemaVersion!==1||!target||
        !isIngestStageEnabled(flags,"normalize")||!pairedSpainStagedOwnership(this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,this.env.M8_CRAWLER_SOURCE_EXCLUDE))
        throw new NonRetryableError("spain_body_archive.invalid_command_or_ownership");
      const seed=await step.do("seed-verified-existing-crawl-artifact",{timeout:"2 minutes",retries:{limit:0,delay:"1 second"}},()=>
        seedSpainBodyArchiveRecovery({core:this.env.WORLDCONS_CORE,ingest:this.env.WORLDCONS_INGEST,bucket:this.env.WORLDCONS_RAW,target,now:event.timestamp.toISOString()}));
      const dispatch=await step.do("dispatch-exact-body-observation-normalize",{timeout:"1 minute",retries:{limit:0,delay:"1 second"}},()=>dispatchIngestStagePass({
        ingestDb:this.env.WORLDCONS_INGEST,queue:stageQueueSender(this.env,"normalize"),stage:"normalize",
        workerId:"spain-body-archive:"+event.instanceId,limit:1,leaseSeconds:300,now:new Date().toISOString(),jobId:seed.jobId}));
      return {mode:p.mode,seed,dispatch};
    }
    if (payload && typeof payload === "object" && !Array.isArray(payload)
      && (payload as Record<string, unknown>).mode === "refresh-short-source") {
      const refresh = parseSpainShortSourceRefreshCommand(payload);
      if (!refresh.ok) throw new NonRetryableError(refresh.reason);
      const refreshFlags = ingestStageGateFromEnvironment(this.env as unknown as Record<string, string | undefined>);
      if (!isIngestStageEnabled(refreshFlags, "crawl")
        || !pairedSpainStagedOwnership(
          this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,
          this.env.M8_CRAWLER_SOURCE_EXCLUDE,
        )) throw new NonRetryableError("spain_short_refresh.staged_ownership_unavailable");
      const refreshQueue = this.env.STAGE_QUEUE_CRAWL as unknown as IngestStageQueueSender | undefined;
      if (!refreshQueue) throw new NonRetryableError("spain_short_refresh.crawl_queue_unavailable");
      const seeded = await step.do("seed-ordinary-spain-short-source-refresh", { timeout: "2 minutes" }, async () => {
        try {
          return await seedSpainShortSourceRefresh({
            coreDb: this.env.WORLDCONS_CORE, ingestDb: this.env.WORLDCONS_INGEST,
            rawBucket: this.env.WORLDCONS_RAW, command: refresh.value, now: event.timestamp.toISOString(),
          });
        } catch (error) {
          if (error instanceof SpainShortSourceRefreshRejected) throw new NonRetryableError(error.message);
          throw error;
        }
      });
      const dispatched = await step.do("dispatch-ordinary-spain-short-source-refresh", { timeout: "2 minutes" }, async () => {
        try {
          return await dispatchSpainShortSourceRefreshContinuation({
            ingestDb: this.env.WORLDCONS_INGEST, rawBucket: this.env.WORLDCONS_RAW, command: refresh.value,
            queueFor: stage => this.env[STAGE_TO_QUEUE_BINDING[stage]] as unknown as IngestStageQueueSender | undefined,
            stageEnabled: stage => isIngestStageEnabled(refreshFlags, stage),
            workerId: `spain-short-source-refresh:${event.instanceId}`, now: new Date().toISOString(),
          });
        } catch (error) {
          if (error instanceof SpainShortSourceRefreshRejected) throw new NonRetryableError(error.message);
          throw error;
        }
      });
      return { mode: refresh.value.mode, ...seeded, enqueued: dispatched.enqueued, continuation: dispatched };
    }
    const command = parseSpainIncrementalRecoveryCommand(event.payload);
    if (!command.ok) throw new NonRetryableError(command.reason);
    const flags = ingestStageGateFromEnvironment(this.env as unknown as Record<string, string | undefined>);
    if (!isIngestStageEnabled(flags, "discovery")
      || !pairedSpainStagedOwnership(
        this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,
        this.env.M8_CRAWLER_SOURCE_EXCLUDE,
      )) throw new NonRetryableError("spain_incremental.staged_ownership_unavailable");
    const queue = this.env.STAGE_QUEUE_DISCOVERY as unknown as IngestStageQueueSender | undefined;
    if (!queue) throw new NonRetryableError("spain_incremental.discovery_queue_unavailable");
    // The instance's UTC day must stay stable if Workflow retries the seed step.
    const now = event.timestamp.toISOString();
    const seeded = await step.do("seed-ordinary-spain-postfix-discovery", { timeout: "2 minutes" }, () =>
      enqueueIngestStageDiscovery(this.env.WORLDCONS_INGEST, this.env.WORLDCONS_RAW, {
        sourceKey: SPAIN_INCREMENTAL_SOURCE, limit: 1,
        rangeDays: SPAIN_INCREMENTAL_RECOVERY_DAYS, now,
      }));
    const dispatched = await step.do("dispatch-ordinary-spain-postfix-discovery", { timeout: "2 minutes" }, () =>
      dispatchIngestStagePass({
        ingestDb: this.env.WORLDCONS_INGEST, queue, stage: "discovery",
        workerId: `spain-incremental-recovery:${event.instanceId}`,
        limit: 1, leaseSeconds: 300, now: new Date().toISOString(), jobId: seeded.jobId,
      }));
    return {
      sourceKey: SPAIN_INCREMENTAL_SOURCE, jobId: seeded.jobId,
      created: seeded.created, enqueued: dispatched.enqueued,
      rangeDays: SPAIN_INCREMENTAL_RECOVERY_DAYS,
      note: "Ordinary staged discovery; final translation, approval and public release are not bypassed.",
    };
  }
}

const STAGE_QUEUE_TO_STAGE: Readonly<Record<string, IngestStage>> = Object.freeze(
  Object.fromEntries(Object.entries(INGEST_STAGE_QUEUES).map(([stage, queue]) => [queue, stage as IngestStage])),
);

const STAGE_TO_QUEUE_BINDING: Readonly<Record<IngestStage, keyof Env>> = Object.freeze({
  discovery: "STAGE_QUEUE_DISCOVERY",
  crawl: "STAGE_QUEUE_CRAWL",
  normalize: "STAGE_QUEUE_NORMALIZE",
  translate: "STAGE_QUEUE_TRANSLATE",
  "public-judgment": "STAGE_QUEUE_PUBLIC_JUDGMENT",
  publish: "STAGE_QUEUE_PUBLISH",
  search: "STAGE_QUEUE_SEARCH",
});

function stageForQueue(queue: string): IngestStage | null {
  return STAGE_QUEUE_TO_STAGE[queue] ?? null;
}

/** The physical stage queue sender for a stage, from the Worker's bindings. */
function stageQueueSender(env: Env, stage: IngestStage): IngestStageQueueSender {
  const bindingName = STAGE_TO_QUEUE_BINDING[stage];
  const binding = env[bindingName] as unknown as IngestStageQueueSender;
  if (!binding) throw new Error(`ingest_stage.queue_binding_missing:${stage}`);
  return binding;
}

function stageCrawlerBindings(env: Env): NativeCrawlerBindings {
  const france=env as Env & FranceLegifranceEnvironment;
  return {
    WORLDCONS_FRANCE_LEGIFRANCE_MODE:france.WORLDCONS_FRANCE_LEGIFRANCE_MODE,
    LEGIFRANCE_CLIENT_ID:france.LEGIFRANCE_CLIENT_ID,
    LEGIFRANCE_CLIENT_SECRET:france.LEGIFRANCE_CLIENT_SECRET,
    WORLDCONS_CORE: env.WORLDCONS_CORE as unknown as NativeCrawlerBindings["WORLDCONS_CORE"],
    WORLDCONS_INGEST: env.WORLDCONS_INGEST as unknown as NativeCrawlerBindings["WORLDCONS_INGEST"],
    WORLDCONS_RAW: env.WORLDCONS_RAW as unknown as NativeCrawlerBindings["WORLDCONS_RAW"],
  };
}

/** One-time corpus-read-only IAM Workflow for the real production API contract.
 * Uses the shared durable request governor; only request pacing state may change.
 * No secret, token, response body, or full judgment text is returned.
 * This is a smoke test, never an approval prerequisite per document. */
export class WorldconsFranceLegifranceProbeWorkflow extends WorkflowEntrypoint<Env,unknown> {
  async run(event:WorkflowEvent<unknown>,step:WorkflowStep) {
    const p=event.payload as {schemaVersion?:unknown;from?:unknown;to?:unknown;inspect?:unknown};
    if(!p||!["from,schemaVersion,to","from,inspect,schemaVersion,to"].includes(Object.keys(p).sort().join(","))||p.schemaVersion!==1||
      (p.inspect!==undefined&&typeof p.inspect!=="boolean")||
      typeof p.from!=="string"||typeof p.to!=="string"||!/^\d{4}-\d{2}-\d{2}$/u.test(p.from)||
      !/^\d{4}-\d{2}-\d{2}$/u.test(p.to)||!Number.isFinite(Date.parse(p.from))||!Number.isFinite(Date.parse(p.to))||
      Date.parse(p.to)<Date.parse(p.from)||Date.parse(p.to)-Date.parse(p.from)>730*86_400_000)
      throw new NonRetryableError("legifrance.invalid_probe");
    const from=p.from,to=p.to;
    return step.do("official-constit-read-only-probe",{retries:{limit:0,delay:"1 second"},timeout:"5 minutes"},async()=>{
      const bindings=stageCrawlerBindings(this.env);
      const mode=franceCollectionMode(bindings);
      if(!franceApiConfigured(bindings))return {state:"credentials_missing",mode,source:"CONSTIT",mutated:false};
      const client=createFranceLegifranceClient(bindings,undefined,undefined,{db:this.env.WORLDCONS_INGEST});
      try {
      if(p.inspect===true)return {state:"contract_observed",mode,source:"CONSTIT",mutated:false,contractJson:JSON.stringify(await client.inspectContract(from,to))};
      const inventory=await client.discover(from,to);
      const owners=await franceLegifranceOwners(bindings);
      let matched=0;const missing:Array<{id:string;caseNumber:string;date:string}>=[];
      for(const item of inventory.items) {
        if(matchFranceLegifranceOwner(owners,item))matched++;
        else missing.push({id:item.id,caseNumber:item.caseNumber,date:item.date});
      }
      const item=inventory.items[0];
      const detail=item?await client.detail(item,text=>text.replace(/<[^>]+>/gu," ").replace(/\s+/gu," ").trim()):null;
      const latestDecisionDate=inventory.items.reduce((latest,item)=>item.date>latest?item.date:latest,"");
      return {state:detail?"verified_search_and_detail":"verified_empty_inventory",mode,source:"CONSTIT",total:inventory.total,pages:inventory.pages,matched,missingCount:missing.length,missing:missing.slice(0,100),latestDecisionDate,
        detail:detail?{id:detail.identity.id,caseNumber:detail.identity.caseNumber,date:detail.identity.date,bodyChars:detail.text.length}:null,mutated:false};
      } catch(error) {
        if(!(error instanceof FranceApiRequestError))throw error;
        return {state:error.message==="legifrance.request_deferred"?"request_deferred":"provider_request_failed",
          mode,source:"CONSTIT",error:error.message,endpoint:error.endpoint,
          retryNotBefore:error.retryAt===undefined?null:new Date(error.retryAt).toISOString(),
          mutated:false,requestGovernorManaged:true};
      }
    });
  }
}

/** IAM-scoped recovery of exact, freshly discovered missing CONSTIT records.
 * Physical Queue delivery and ordinary fenced consumers own every mutation. */
export class WorldconsFranceLegifranceRecoveryWorkflow extends WorkflowEntrypoint<Env,unknown> {
  async run(event:WorkflowEvent<unknown>,step:WorkflowStep) {
    const retry=parseFranceAuditRetryCommand(event.payload);
    let command=parseFranceRecoveryCommand(event.payload);
    if(!command&&!retry)throw new NonRetryableError("france_recovery.invalid_command");
    const bindings=stageCrawlerBindings(this.env);
    const flags=ingestStageGateFromEnvironment(this.env as unknown as Record<string,string|undefined>);
    const lists=[this.env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,this.env.M8_CRAWLER_SOURCE_EXCLUDE,this.env.WORLDCONS_E2E_STAGED_SOURCES];
    if(franceCollectionMode(bindings)!=="api"||!franceApiConfigured(bindings)||
      this.env.WORLDCONS_E2E_STAGED_APPROVAL_ENABLED!=="true"||
      lists.some(v=>!String(v??"").split(",").map(s=>s.trim()).includes("fr-conseil-constitutionnel"))||
      !INGEST_STAGE_NAMES.every(stage=>isIngestStageEnabled(flags,stage)))throw new NonRetryableError("france_recovery.staged_ownership_unavailable");
    if(retry){
      const ctx={coreDb:this.env.WORLDCONS_CORE,ingestDb:this.env.WORLDCONS_INGEST};
      const service=this.env.WORLDCONS_APP_SERVICE as unknown as {
        runSummaryArticle(input:{articleId:string;source:"admin";requestedProvider:"cloudflare-ai-gateway";expectedFranceAuditRetry:SpainResummarySnapshotGuard}):Promise<unknown>
      };
      const prepared=await step.do("prepare-enfance-audit-retry",{timeout:"1 minute",retries:{limit:0,delay:"1 second"}},()=>prepareFranceAuditRetry(ctx,retry));
      const result=await step.do("retry-summary-and-verify-machine-hold",{timeout:"5 minutes",retries:{limit:0,delay:"1 second"}},()=>
        applyFranceAuditRetry(ctx,prepared,guard=>service.runSummaryArticle({articleId:retry.articleId,source:"admin",requestedProvider:"cloudflare-ai-gateway",expectedFranceAuditRetry:guard})));
      if(result.state!=="summary_verified"||result.redrive!=="redriven")return result;
      command={schemaVersion:1,mode:"recover-missing",decisionDate:prepared.decisionDate,ids:[prepared.constitId]};
    }
    if(!command)throw new NonRetryableError("france_recovery.invalid_command");
    const recoveryCommand=command;
    const seeded=await step.do("seed-exact-official-constit-candidates",{timeout:"2 minutes",retries:{limit:0,delay:"1 second"}},()=>
      seedFranceRecovery({command:recoveryCommand,bindings,ingestDb:this.env.WORLDCONS_INGEST,rawBucket:this.env.WORLDCONS_RAW,now:event.timestamp.toISOString()}));
    let progress:FranceRecoveryProgress[]=[];
    // A bounded operator pass does not change the ordinary scheduler budgets.
    // Pending work can always be resumed by the existing dispatcher.
    for(let round=0;round<32;round++){
      progress=await step.do("dispatch-existing-lineage-"+round,{timeout:"2 minutes",retries:{limit:1,delay:"5 seconds"}},async()=>{
        const result:FranceRecoveryProgress[]=[];
        for(const seed of seeded.seeds)result.push(await advanceFranceRecovery({seed,ingestDb:this.env.WORLDCONS_INGEST,
          coreDb:this.env.WORLDCONS_CORE,queueFor:stage=>stageQueueSender(this.env,stage),stageEnabled:stage=>isIngestStageEnabled(flags,stage),
          workerId:"france-recovery:"+event.instanceId,now:new Date().toISOString()}));
        return result;
      });
      if(progress.every(p=>p.terminal))break;
      if(round<31)await step.sleep("await-real-stage-delivery-"+round,"8 seconds");
    }
    return {sourceKey:"fr-conseil-constitutionnel",observed:seeded.observed,selected:seeded.seeds.length,
      verified:progress.filter(p=>p.stage==="search"&&p.status==="succeeded").length,progress};
  }
}

/**
 * Builds the per-stage handler registry for this Worker invocation. Only the
 * stages with a real implementation are registered; `translate`,
 * `public-judgment`, `publish` and `search` stay absent (fail closed) until a
 * real translation / publication / projection adapter is provided. The consumer
 * then blocks those stages explicitly instead of faking completion.
 */
/**
 * The `worldcons` Worker's `WorldconsOpsService` methods the staged handlers
 * call per item. Every method is scoped to exactly one article id.
 */
interface WorldconsOpsStageService {
  runNeurisAutomaticStage(input: NeurisAutoRequest): Promise<IngestStageHandlerOutcome>;
  runSummaryArticle(input: { articleId: string; model?: string; source?: "ingest" }): Promise<{
    result?: { status?: "summarized" | "failed" | "skipped"; retryable?: boolean; errorMessage?: string; reason?: string };
  }>;
  runPublishArticle(input: { articleId: string; actorId?: string }): Promise<{
    published: boolean;
    skippedReason?: "not_found" | "ineligible" | null;
    versionId?: string | null;
    state?: string | null;
  }>;
  runProjectArticle(input: { articleId: string }): Promise<{ desiredEligible: boolean; documentCount: number; ftsCount: number }>;
}

/**
 * Builds the per-stage handler registry for this Worker invocation.
 *
 * `discovery`/`crawl`/`normalize` reuse the audited native crawler path.
 * `translate`/`publish`/`search` are backed by the `worldcons` Worker service
 * binding, which runs the real per-item `runSummaryArticle`, per-article P3
 * publication and per-article search projection — never a whole-queue drain.
 * `public-judgment` is a local fail-closed authority gate over the core DB.
 * A stage whose adapter is genuinely absent stays unregistered so the consumer
 * fails closed rather than faking completion.
 */
function ingestStageHandlersFor(env: Env): IngestStageHandlerRegistry {
  const appService = env.WORLDCONS_APP_SERVICE as unknown as WorldconsOpsStageService;
  return createIngestStageHandlers({
    bverfgNeurisMode: env.WORLDCONS_BVERFG_NEURIS_MODE,
    ...(env.WORLDCONS_NEURIS_AUTO_ENABLED === "true" && neurisMode(env.WORLDCONS_BVERFG_NEURIS_MODE) === "primary"
      ? { neurisAutomatic: (input: NeurisAutoRequest) => appService.runNeurisAutomaticStage(input) } : {}),
    e2e: stagedE2EOptionsFromEnvironment(env as unknown as E2ESearchConsumerEnvironment & {WORLDCONS_SEARCH:Env["WORLDCONS_SEARCH"]}),
    // Explicit operator-canary sources carry the candidate/artifact reference
    // across stages so one German/US case can complete a seven-stage lineage.
    // They never gain FR/ES auto-approval; every gate stays fail-closed.
    canarySources: [...CANARY_SOURCE_KEYS],
    crawlerBindings: stageCrawlerBindings(env),
    rawBucket: env.WORLDCONS_RAW as unknown as Parameters<typeof createIngestStageHandlers>[0]["rawBucket"],
    browserNavigate: (input) => browserNavigate(input, env.BROWSER),
    translation: {
      async summarize(articleId) {
        const response = await appService.runSummaryArticle({ articleId, source: "ingest" });
        const result = response?.result;
        const status = result?.status;
        if (status === "summarized") return { status: "summarized" };
        if (status === "skipped") return { status: "skipped", errorCode: "ingest_stage.translate_skipped", errorSummary: result?.reason ?? null };
        if (status === "failed") return { status: "failed", retryable: result?.retryable, errorCode: "ingest_stage.translate_failed", errorSummary: result?.errorMessage ?? null };
        // An unrecognised response is treated as an unavailable service, not a
        // success; the caller then fails closed instead of fabricating work.
        return { status: "unavailable", errorCode: "ingest_stage.translate_unavailable", errorSummary: "Summary service returned no recognized result." };
      },
    },
    publication: {
      async publish(articleId) {
        const response = await appService.runPublishArticle({ articleId, actorId: "ingest-stage-publish" });
        if (!response.published) return { published: false, skippedReason: response.skippedReason ?? "ineligible" };
        return { published: true, versionId: response.versionId ?? null, state: response.state ?? null };
      },
    },
    search: {
      async project(articleId) {
        const response = await appService.runProjectArticle({ articleId });
        if (!response.desiredEligible) {
          return { projected: false, errorCode: "ingest_stage.search_article_not_eligible", errorSummary: "Article is not an eligible published search source." };
        }
        return { projected: true, documentCount: response.documentCount, ftsCount: response.ftsCount };
      },
    },
  });
}

function boundedStageInteger(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

/**
 * The staged-pipeline scheduled tick. It is a no-op unless the stage rollout
 * gate explicitly enables at least one stage (default OFF). The minute path
 * checks for new work. The quarter-hour path owns reconciliation, recovery,
 * outbox counts and the dispatch slot for each corresponding minute.
 *
 * It never completes a job and never touches the legacy M8 path.
 */
async function runIngestStageScheduled(controller: ScheduledController, env: Env): Promise<void> {
  const gate = ingestStageGateFromEnvironment(env as unknown as Record<string, string | undefined>);
  const enabled = INGEST_STAGE_NAMES.filter((stage) => isIngestStageEnabled(gate, stage));
  if (enabled.length === 0) return;
  setRuntimeD1Bindings({
    worldcons_core: env.WORLDCONS_CORE,
    worldcons_ingest: env.WORLDCONS_INGEST,
    worldcons_ops: env.WORLDCONS_OPS,
    worldcons_search: env.WORLDCONS_SEARCH,
  });
  const now = new Date().toISOString();
  const limit = boundedStageInteger(env.WORLDCONS_INGEST_STAGE_DISPATCH_LIMIT, 25, 1, 100);
  const leaseSeconds = boundedStageInteger(env.WORLDCONS_INGEST_STAGE_LEASE_SECONDS, 300, 30, 3600);
  const dispatch = () => dispatchScheduledStages(env, controller, stage => stageQueueSender(env, stage), leaseSeconds);
  try {
    if (controller.cron === "* * * * *") {
      const passes = await dispatch();
      if (passes.some(pass => pass.claimed)) {
        console.log(JSON.stringify({ event: "ingest_stage_dispatch", cron: controller.cron, passes }));
      }
      return;
    }
    if (enabled.includes("normalize") && neurisMode(env.WORLDCONS_BVERFG_NEURIS_MODE) === "primary" &&
        resolveIngestBootstrapSources(env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST, NATIVE_CRAWLER_SOURCES).includes("de-bverfg")) {
      await registerArchivedNeurisNormalization(env.WORLDCONS_INGEST, now).catch(() => {
        console.error(JSON.stringify({ event: "neuris_normalization_registration_failed" }));
      });
      if (enabled.includes("translate") && env.WORLDCONS_NEURIS_AUTO_ENABLED === "true") {
        try {
          const archive = await registerCourtArchiveRecheck({ingestDb:env.WORLDCONS_INGEST,
            coreDb:env.WORLDCONS_CORE, bucket:env.WORLDCONS_RAW as unknown as NeurisBindings["bucket"]}, now)
            .catch(() => { console.error(JSON.stringify({event:"neuris_archive_recheck_failed"})); });
          if (archive?.created) console.log(JSON.stringify({event:"neuris_archive_recheck_created",...archive}));
          const result = await registerArchivedNeurisDownstream(env.WORLDCONS_INGEST, now, limit);
          if (result.created) console.log(JSON.stringify({ event: "neuris_automatic_handoff_recovered", ...result }));
        } catch {
          console.error(JSON.stringify({ event: "neuris_automatic_handoff_failed" }));
        }
      }
    }
    const reconciliation = await reconcileIngestStageDispatch({
      ingestDb: env.WORLDCONS_INGEST,
      queueFor: (stage) => stageQueueSender(env, stage),
      limit: Math.min(limit * 4, 200),
      liveStages: enabled,
      now: new Date().toISOString(),
    });
    const passes = await dispatch();
    const [dispatchOutboxDeadLetters, bridgeOutboxDeadLetters] = await Promise.all([
      countIngestStageDispatchDeadLetters(env.WORLDCONS_INGEST).catch(() => null),
      countIngestCoreBridgeDeadLetters(env.WORLDCONS_INGEST).catch(() => null),
    ]);
    console.log(JSON.stringify({ event: "ingest_stage_dispatch", cron: controller.cron, reconciliation, passes, dispatchOutboxDeadLetters, bridgeOutboxDeadLetters }));
  } catch (error) {
    console.error(JSON.stringify({ event: "ingest_stage_dispatch_failed", cron: controller.cron, error: error instanceof Error ? error.message.slice(0, 300) : String(error) }));
  }
}

/**
 * Seeds durable discovery jobs for the configured sources. Runs only on the
 * dedicated stage-bootstrap cron and only when the `discovery` stage is enabled.
 * The dispatcher then fans the actual crawl work out; this function performs no
 * network collection itself.
 */
async function runIngestStageDiscoveryBootstrap(controller: ScheduledController, env: Env): Promise<void> {
  const gate = ingestStageGateFromEnvironment(env as unknown as Record<string, string | undefined>);
  if (!isIngestStageEnabled(gate, "discovery")) return;
  const [schedule] = messagesForM8Cron(M8_CRAWLER_CRON, controller.scheduledTime);
  const now = schedule.scheduledFor;
  try {
    const rawBucket = env.WORLDCONS_RAW as unknown as Parameters<typeof enqueueIngestStageDiscovery>[1];
    const allowedSources = resolveIngestBootstrapSources(
      env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST,
      NATIVE_CRAWLER_SOURCES,
    );
    const bootstrapLimit = boundedStageInteger(env.WORLDCONS_INGEST_STAGE_BOOTSTRAP_LIMIT, 1, 1, 20);
    const enqueued = await enqueueDailyStageDiscovery(env.WORLDCONS_INGEST, rawBucket, {
      sources: allowedSources as NativeCrawlerSource[], now, limit: bootstrapLimit, mode: env.WORLDCONS_BVERFG_NEURIS_MODE,
    });
    console.log(JSON.stringify({ event: "ingest_stage_discovery_bootstrap", cron: controller.cron, sourceAllowlistCount: allowedSources.length, bootstrapLimit, enqueued }));
  } catch (error) {
    console.error(JSON.stringify({ event: "ingest_stage_discovery_bootstrap_failed", cron: controller.cron, error: error instanceof Error ? error.message.slice(0, 300) : String(error) }));
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      const policy = gate(env);
      const stageGate = ingestStageGateFromEnvironment(env as unknown as Record<string, string | undefined>);
      const crawlerSourcePolicy = resolveM8CrawlerSourcePolicy(env.M8_CRAWLER_SOURCE_EXCLUDE, NATIVE_CRAWLER_SOURCES);
      return json({
        schemaVersion: 1,
        service: "worldcons-ingest",
        schedulerEnabled: policy.schedulerEnabled,
        enabledKinds: policy.policy.kinds,
        enabledKindsAny: policy.policy.any,
        enabledKindsValid: policy.policy.valid,
        enabledKindsReason: policy.policy.reason ?? null,
        crawlerSourceOwnership: {
          nativeSources: [...NATIVE_CRAWLER_SOURCES],
          effectiveSources: crawlerSourcePolicy.effective,
          excludedSources: crawlerSourcePolicy.excluded,
          valid: crawlerSourcePolicy.valid,
          reason: crawlerSourcePolicy.reason ?? null,
        },
        browserNavigate: true,
        browserRpc: true,
        ingestStages: {
          enabled: stageGate.masterEnabled && stageGate.productionEnvironment && stageGate.policy.valid,
          stages: stageGate.policy.valid ? stageGate.policy.stages : [],
          bootstrapSources: resolveIngestBootstrapSources(env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST, NATIVE_CRAWLER_SOURCES),
          bootstrapLimit: boundedStageInteger(env.WORLDCONS_INGEST_STAGE_BOOTSTRAP_LIMIT, 1, 1, 20),
          bverfgNeurisMode: neurisMode(env.WORLDCONS_BVERFG_NEURIS_MODE),
          neurisAutomaticEnabled: env.WORLDCONS_NEURIS_AUTO_ENABLED === "true",
          dispatchLimit: boundedStageInteger(env.WORLDCONS_INGEST_STAGE_DISPATCH_LIMIT, 25, 1, 100),
        },
      });
    }
    // Authenticated Browser Rendering transport, merged in from the retired
    // standalone `worldcons-browser-run` Worker. The existing Node/GitHub
    // crawler caller only needs this bearer-protected POST route.
    if (request.method === "POST" && url.pathname === "/v1/navigate") {
      return handleBrowserNavigate(request, env);
    }
    // Authenticated operator single-case staged canary (Germany/US). Guarded by
    // the same operator bearer secret as `/v1/navigate`; fail-closed when unset.
    if (request.method === "POST" && url.pathname === "/v1/stage-canary") {
      return handleStageCanary(
        request,
        env as unknown as Parameters<typeof handleStageCanary>[1],
      );
    }
    return json({ error: "not_found" }, 404);
  },

  async scheduled(controller: ScheduledController, env: Env) {
    // Staged-ingestion pipeline entries. These are ownership-separated from the
    // M8 gate: they are no-ops unless the stage rollout gate (default OFF)
    // enables the relevant stage, and they never complete a job or touch the
    // legacy M8 path. The frequent cron drives dispatch/reconciliation; the
    // daily crawler cron seeds discovery requests.
    if (controller.cron === "* * * * *") {
      await runE2ESearchRepairScheduled(env as unknown as E2ESearchRepairEnvironment);
      await runDiscoveryCoverageScheduled(env as unknown as DiscoveryCoverageEnvironment);
      try { console.log(JSON.stringify({event:"search_metadata_drain",...await drainSearchMetadataRepairs(env)})); }
      catch(error) { console.error(JSON.stringify({event:"search_metadata_drain_failed",error:String(error).slice(0,200)})); }
      await runIngestStageScheduled(controller, env);
      try {
        const receipts = await runPublishedEmbeddingScheduled(env as unknown as EmbeddingScheduleEnvironment, controller);
        if (receipts.length) console.log(JSON.stringify({ event: "published_embedding_incremental", receipts }));
      } catch {
        console.error(JSON.stringify({ event: "published_embedding_incremental_failed" }));
      }
      return; // Dedicated tick must never fan out legacy M8 work.
    }
    if (controller.cron === "*/15 * * * *") {
      await runIngestStageScheduled(controller, env);
    }
    if (controller.cron === M8_CRAWLER_CRON) {
      await runIngestStageDiscoveryBootstrap(controller, env);
    }
    const policy = gate(env);
    if (!policy.schedulerEnabled) {
      console.log(JSON.stringify({ event: "m8_schedule_skipped", reason: "disabled", cron: controller.cron }));
      return;
    }
    if (!policy.policy.valid) {
      console.error(JSON.stringify({
        event: "m8_schedule_skipped",
        reason: policy.policy.reason ?? "m8.enabled_kinds_invalid",
        cron: controller.cron,
      }));
      return;
    }
    const messages = messagesForM8Cron(controller.cron, controller.scheduledTime);
    if (messages.length === 0) throw new Error("m8.unknown_cron");
    const allowed = messages.filter((message) => isM8KindEnabled(policy, message.kind));
    const eligible: M8TaskMessage[] = [];
    for (const message of allowed) {
      if (message.kind === "admin-job-drain" && await completeEmptyDrain(env.WORLDCONS_OPS, message)) {
        console.info(JSON.stringify({ event: "m8_empty_drain_completed", scheduledFor: message.scheduledFor }));
      } else eligible.push(message);
    }
    if (!eligible.length && allowed.length) return;
    if (eligible.length === 0) {
      console.log(JSON.stringify({
        event: "m8_schedule_skipped",
        reason: "no_enabled_kinds",
        cron: controller.cron,
      }));
      return;
    }
    await env.ASYNC_QUEUE.sendBatch(eligible.map((body) => ({ body, contentType: "json" })));
    console.log(JSON.stringify({
      event: "m8_schedule_enqueued",
      cron: controller.cron,
      count: eligible.length,
      blocked: messages.length - allowed.length,
      empty: allowed.length - eligible.length,
    }));
  },

  async queue(batch: MessageBatch<M8TaskMessage>, env: Env) {
    if (batch.queue===E2E_SEARCH_REPAIR_QUEUE_NAME) {
      await consumeE2ESearchRepairBatch(batch.messages,env as unknown as E2ESearchConsumerEnvironment);
      return;
    }
    const stage = stageForQueue(batch.queue);
    if (stage) {
      const stagedSources = resolveIngestBootstrapSources(env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST, NATIVE_CRAWLER_SOURCES);
      await consumeIngestStageBatch(batch, {
        gate: ingestStageGateFromEnvironment(env as unknown as Record<string, string | undefined>),
        ingestDb: env.WORLDCONS_INGEST as unknown as Parameters<typeof consumeIngestStageBatch>[1]["ingestDb"],
        coreDb: env.WORLDCONS_CORE as unknown as Parameters<typeof consumeIngestStageBatch>[1]["coreDb"],
        now: new Date().toISOString(),
        handlers: ingestStageHandlersFor(env),
        clock: () => new Date().toISOString(),
        env,
        invalidRetryDelaySeconds: M8_INVALID_RETRY_DELAY_SECONDS,
        // Keep the broad source-ownership split intact: a non-staged source is
        // only fetched through the explicit single-case canary prefix.
        sourceGate: ({ stage: jobStage, sourceKey, payloadRef }) =>
          canarySourceGateAllows({ stage: jobStage, sourceKey, payloadRef, stagedSources }),
      });
      return;
    }
    const policy = gate(env);
    const reason = policy.schedulerEnabled ? (policy.policy.reason ?? "kind_not_allowed") : "scheduler_disabled";
    const plan = planM8QueueBatch<Message<M8TaskMessage>>(
      policy,
      batch.messages,
      (message) => message.body,
    );
    // Malformed payloads can never become valid; keep the bounded retry -> DLQ
    // path so poison messages are observable rather than dropped.
    for (const message of plan.invalid) {
      message.retry({ delaySeconds: M8_INVALID_RETRY_DELAY_SECONDS });
    }
    // Valid but gate-blocked (scheduler off or kind not allowlisted): ack
    // without dispatch. They must not spin forever or reach the DLQ merely
    // because a rollout gate is closed; a later eligible schedule re-enqueues
    // them. Disallowed kinds are never dispatched.
    for (const message of plan.blocked) {
      message.ack();
      console.log(JSON.stringify({
        event: "m8_queue_kind_blocked",
        kind: message.body.kind,
        idempotencyKey: message.body.idempotencyKey,
        reason,
      }));
    }
    if (plan.creates.length === 0) return;
    try {
      // `createBatch` is idempotent by instance id. `planM8QueueBatch` also
      // dedupes the batch so a redelivery after a consumer restart cannot
      // schedule two Workflows for the same deterministic identity.
      await env.ASYNC_WORKFLOW.createBatch(plan.creates);
      for (const message of plan.eligible) message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "m8_workflow_batch_failed", count: plan.creates.length }));
      for (const message of plan.eligible) message.retry();
      throw error;
    }
  },
} satisfies ExportedHandler<Env, M8TaskMessage>;
