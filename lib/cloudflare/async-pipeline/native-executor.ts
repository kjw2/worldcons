import { getP5HealthEvidenceFromD1 } from "@/lib/admin/p5/d1-health-repository";
import { evaluateP5Slas } from "@/lib/admin/p5/evaluator";
import { resolveP5OperationalPolicy } from "@/lib/admin/p5/policy";
import { setRuntimeD1Bindings, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import type { M8TaskMessage } from "@/lib/cloudflare/async-pipeline/contracts";
import { assertPublishedEmbeddingReceipt, type PublishedEmbeddingBulkRequest } from "@/lib/cloudflare/async-pipeline/published-embedding-coordinator";
import { getEmbeddingReadiness, hasIncompleteEmbeddingReadiness, INCOMPLETE_EMBEDDING_READINESS, type EmbeddingReadiness } from "@/lib/ingest/embedding-backlog";
import type { PublishedEmbeddingResult } from "@/lib/ingest/published-embedding-repair";
import { evaluateWatchdog, recordWatchdogEventsToD1 } from "@/lib/ops/watchdog";

export interface M8NativeEnvironment {
  WORLDCONS_OPS: D1RuntimeDatabase;
  WORLDCONS_CORE: D1RuntimeDatabase;
  WORLDCONS_INGEST: D1RuntimeDatabase;
  WORLDCONS_SEARCH?: D1RuntimeDatabase;
  TRANSLATION_DRAIN_LIMIT?: string;
  TRANSLATION_DRAIN_MAX_PASSES?: string;
  PUBLICATION_DRAIN_LIMIT?: string;
  WORLDCONS_APP_SERVICE: {
    revalidatePublicContentCache(): Promise<{revalidated:boolean;tagCount:number;pathCount:number}>;
    runEmbeddingBackfill(input: { limit?: number; maxPasses?: number; delayMs?: number }): Promise<{
      status: "completed" | "deferred" | "unavailable";
      passes: number;
      scanned: number;
      embedded: number;
      skipped: number;
      failed: number;
      missingBefore: number | null;
      missingAfter: number | null;
      readiness: EmbeddingReadiness | null;
      publishedRepair?: Omit<PublishedEmbeddingResult, "items">;
      stoppedReason?: string;
    }>;
    runPublishedEmbeddingRepair(input: PublishedEmbeddingBulkRequest): Promise<PublishedEmbeddingResult>;
    runSummaryDrain(input: { limit?: number; maxPasses?: number; sourceKey?: string; retryAttempts?: number; retryDelayMs?: number; source?: "scheduled" | "admin" }): Promise<{
      mode: "database";
      status: "completed" | "deferred" | "failed" | "unavailable";
      summarizedCount: number;
      failedCount: number;
      skippedCount: number;
      deferredCount: number;
      candidateCount: number;
      attemptedCount: number;
      retryCount: number;
      passes: number;
      limitReached: boolean;
      stoppedReason?: string;
    }>;
    runPublicationDrain(input: { limit?: number }): Promise<{
      mode: "database";
      status: "completed" | "degraded";
      selectedCount: number;
      publishedCount: number;
      failedCount: number;
      remainingCount: number;
      failures: Array<{ articleId: string; error: string }>;
    }>;
    runSummaryArticle(input: { articleId?: string; slug?: string; model?: string }): Promise<unknown>;
    runRefreshTagCounts(): Promise<unknown>;
  };
}

interface NativeWorkflowStep {
  do<T>(name: string, options: unknown, callback: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: "2 minutes"): Promise<void>;
}

const EMBEDDING_CONFIRM_ROUNDS = 3;
const EMBEDDING_CONFIRM_PAGE_SIZE = 50;
const EMBEDDING_CONFIRM_PAGES = 4;

async function runNativeEmbeddingMaintenance(env: M8NativeEnvironment, step?: NativeWorkflowStep) {
  const app = env.WORLDCONS_APP_SERVICE;
  const maintain = () => app.runEmbeddingBackfill({ limit: 8, maxPasses: 20, delayMs: 0 });
  // A lost RPC response is ambiguous. Leave recovery to the existing repair fences.
  const initial = step ? await step.do("native-embedding-backfill", {
    retries: { limit: 0, delay: "1 second" }, timeout: "50 minutes",
  }, maintain) : await maintain();
  const kind = "embedding-backfill" as const;
  const pending = initial.readiness?.pendingPublishedRepairCount ?? 0;
  const repair = initial.publishedRepair;
  const awaiting = repair?.awaitingVisibility ?? 0;
  if (!step || (!pending && !awaiting)) return { kind, ...initial };

  const canReconcile = initial.status === "deferred" && initial.failed === 0 && initial.skipped === 0 &&
    initial.readiness && initial.readiness.failedPublishedRepairCount === 0 &&
    initial.readiness.missingPublishedArtifactCount <= pending && initial.readiness.unresolvedArticleCount <= pending &&
    repair && repair.failed === 0 && repair.skipped === 0 && !repair.stoppedReason && !repair.providerDiagnostic && (
      (repair.status === "completed" && initial.stoppedReason === INCOMPLETE_EMBEDDING_READINESS) ||
      (repair.status === "deferred" && !initial.stoppedReason && awaiting > 0 && repair.verified + awaiting === repair.scanned)
    );
  const rounds = [];
  let readiness = initial.readiness;
  let verified = 0;
  let confirmationStatus: "deferred" | "unavailable" | "failed" | undefined;
  let confirmationStop: string | undefined;
  for (let round = 1; round <= EMBEDDING_CONFIRM_ROUNDS; round++) {
    if (round > 1) await step.sleep(`native-embedding-visibility-wait-${round}`, "2 minutes");
    const receipt = { round, pages: 0, scanned: 0, verified: 0, awaitingVisibility: 0, skipped: 0, failed: 0 };
    let cursor: string | undefined;
    for (let page = 1; page <= EMBEDDING_CONFIRM_PAGES; page++) {
      const input: PublishedEmbeddingBulkRequest = {
        selection: "pending", limit: EMBEDDING_CONFIRM_PAGE_SIZE, maxNew: 0, ...(cursor ? { afterArticleId: cursor } : {}),
      };
      const result = await step.do(`native-embedding-confirm-${round}-${page}`, {
        retries: { limit: 0, delay: "1 second" }, timeout: "6 minutes",
      }, async () => {
        const result = await app.runPublishedEmbeddingRepair(input);
        assertPublishedEmbeddingReceipt(result, input);
        const { status, scanned, verified, awaitingVisibility, skipped, failed, stoppedReason } = result;
        return { status, scanned, verified, awaitingVisibility, skipped, failed, stoppedReason, lastId: result.items.at(-1)?.articleId };
      });
      receipt.pages++;
      for (const field of ["scanned", "verified", "awaitingVisibility", "skipped", "failed"] as const) receipt[field] += result[field];
      if (result.status === "unavailable" || result.failed > 0 || result.stoppedReason) {
        confirmationStatus = result.failed > 0 ? "failed" : result.status === "unavailable" ? "unavailable" : "deferred";
        confirmationStop = result.stoppedReason ?? "embedding.confirmation_failed";
        break;
      }
      if (result.scanned < input.limit) break;
      cursor = result.lastId;
      if (page === EMBEDDING_CONFIRM_PAGES) {
        confirmationStatus = "deferred";
        confirmationStop = "embedding.confirmation_page_budget";
      }
    }
    rounds.push(receipt);
    verified += receipt.verified;
    readiness = await step.do(`native-embedding-readiness-${round}`, {
      retries: { limit: 0, delay: "1 second" }, timeout: "1 minute",
    }, () => getEmbeddingReadiness(env.WORLDCONS_CORE));
    if (!readiness && confirmationStatus !== "failed") {
      confirmationStatus = "unavailable";
      confirmationStop ??= "D1 embedding readiness is unavailable.";
    } else if (readiness?.failedPublishedRepairCount && !confirmationStatus) {
      confirmationStatus = "deferred";
      confirmationStop = INCOMPLETE_EMBEDDING_READINESS;
    }
    if (confirmationStatus || !readiness?.pendingPublishedRepairCount) break;
    if (round === EMBEDDING_CONFIRM_ROUNDS) {
      confirmationStatus = "deferred";
      confirmationStop = "embedding.confirmation_round_budget";
    }
  }

  const { status: initialStatus, stoppedReason: initialStoppedReason, ...metrics } = initial;
  let status: typeof initialStatus | "failed" = initialStatus;
  let stoppedReason = initialStoppedReason;
  if (confirmationStatus === "failed" || confirmationStatus === "unavailable") {
    status = confirmationStatus;
    stoppedReason = confirmationStop;
  } else if (canReconcile && !confirmationStatus && readiness && !hasIncompleteEmbeddingReadiness(readiness) &&
    verified >= Math.max(pending, awaiting)) {
    status = "completed";
    stoppedReason = undefined;
  } else if (initialStatus === "completed" || canReconcile) {
    status = "deferred";
    stoppedReason = confirmationStop ?? INCOMPLETE_EMBEDDING_READINESS;
  }
  return { kind, ...metrics, status, ...(stoppedReason ? { stoppedReason } : {}), readiness,
    missingAfter: readiness?.missingArticleCount ?? null,
    confirmation: { initialStatus, initialStoppedReason, initialReadiness: initial.readiness, rounds,
      newCalls: 0, submitted: 0, ...(confirmationStop ? { stoppedReason: confirmationStop } : {}) } };
}

export async function executeM8TaskNative(
  env: M8NativeEnvironment,
  message: M8TaskMessage,
  step?: NativeWorkflowStep,
) {
  setRuntimeD1Bindings({
    worldcons_ops: env.WORLDCONS_OPS,
    worldcons_core: env.WORLDCONS_CORE,
    worldcons_ingest: env.WORLDCONS_INGEST,
    // The binding set replaces the entrypoint scope, including Search evidence for Watchdog.
    worldcons_search: env.WORLDCONS_SEARCH ?? null,
  });
  if (message.kind === "embedding-backfill") return runNativeEmbeddingMaintenance(env, step);
  const execute = async () => {
    if (message.kind === "translation-drain") {
      const limit = Math.max(1, Math.min(Number(env.TRANSLATION_DRAIN_LIMIT ?? 5) || 5, 50));
      const maxPasses = Math.max(1, Math.min(Number(env.TRANSLATION_DRAIN_MAX_PASSES ?? 1) || 1, 10));
      const result = await env.WORLDCONS_APP_SERVICE.runSummaryDrain({
        source: "scheduled",
        limit,
        maxPasses,
        retryAttempts: 1,
        retryDelayMs: 65_000,
      });
      return { kind: message.kind, ...result };
    }
    if (message.kind === "publication-drain") {
      const limit = Math.max(1, Math.min(Number(env.PUBLICATION_DRAIN_LIMIT ?? 100) || 100, 500));
      const result = await env.WORLDCONS_APP_SERVICE.runPublicationDrain({ limit });
      return { kind: message.kind, ...result };
    }
    if (message.kind === "watchdog") {
      const evaluation = await evaluateWatchdog(new Date(), env as unknown as Record<string, string | undefined>);
      await recordWatchdogEventsToD1(evaluation, new Date(message.scheduledFor));
      return { kind: message.kind, evaluation, issueAction: null, compensation: null };
    }
    if (message.kind === "admin-health") {
      const policy = resolveP5OperationalPolicy();
      const end = new Date(message.scheduledFor);
      const start = new Date(end.getTime() - policy.minimumObservationHours * 3_600_000);
      const evidence = await getP5HealthEvidenceFromD1({
        observationStart: start.toISOString(),
        observationEnd: end.toISOString(),
        now: end,
        scope: "operational",
        environment: env as unknown as Record<string, string | undefined>,
      });
      if (!evidence.available) throw new Error("m8.admin_health_d1_evidence_unavailable");
      const slas = evaluateP5Slas(evidence, policy);
      const hardViolations = slas.filter((item) => item.status === "critical" || item.status === "unknown");
      return {
        schemaVersion: 1,
        generatedAt: end.toISOString(),
        available: evidence.available,
        status: evidence.available && hardViolations.length === 0 ? "passing" : "failing",
        hardViolationKeys: hardViolations.map((item) => item.key),
        slas,
        evidence,
      };
    }
    throw new Error(`m8.native_kind_unsupported:${message.kind}`);
  };
  return step
    ? step.do(`native-${message.kind}`, {
      retries: { limit: 5, delay: "30 seconds", backoff: "exponential" },
      timeout: message.kind === "translation-drain" ? "50 minutes" : "2 minutes",
    }, execute)
    : execute();
}
