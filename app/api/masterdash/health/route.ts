import { NextResponse } from "next/server";
import { getRuntimeD1Binding, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { readNativeWorkflowHealth } from "@/lib/cloudflare/ops-write/native-workflow-runs";
import { getSourceUrlCandidateHealthMetrics } from "@/lib/db/source-url-candidates";
import { getEmbeddingReadiness, hasIncompleteEmbeddingReadiness } from "@/lib/ingest/embedding-backlog";
import {
  collectionHealthMetrics,
  SUMMARY_BACKLOG_STATUSES,
  summaryBacklogIsStale,
} from "@/lib/masterdash/health";
import { readEmbeddingAdmission } from "@/lib/ingest/published-embedding-incremental";
import { readOperationalHealth } from "@/lib/masterdash/operational-health";
import { healthTimestamp } from "@/lib/ops/watchdog-staged";
import { getCollectionControlState } from "@/lib/masterdash/store";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const HEALTH_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const VERSION = process.env.WORLDCONS_VERSION?.slice(0, 12) || "0.1.0";
const COLLECTOR_WORKFLOWS = {
  collection: "crawler-daily",
  summary: "translation-drain",
  embedding: "embedding-backfill",
  watchdog: "watchdog",
  adminHealth: "admin-health",
} as const;
type CollectorWorkflowKey = keyof typeof COLLECTOR_WORKFLOWS;

function degradedHealth(message: string) {
  return NextResponse.json(
    {
      schemaVersion: 1,
      systemId: "worldcons",
      status: "degraded",
      message,
      version: VERSION,
      metrics: {
        lastCollectionAt: null,
        lastSuccessfulCollectionAt: null,
        freshnessSeconds: null,
        checkpoint: null,
        lastRunStatus: null,
        recordsCollected: null,
        recordsAdded: null,
        pendingItems: null,
        pendingAdminJobs: null,
        openCandidateCount: null,
        retryableCandidateCount: null,
        exhaustedCandidateCount: null,
        oldestOpenCandidateAt: null,
        missingEmbeddingCount: null,
        publishedEmbeddingVersionCount: null,
        missingPublishedEmbeddingArtifactCount: null,
        summaryBacklogCount: null,
        oldestSummaryBacklogAt: null,
        errorCount: null,
        failureReason: null,
        failureTarget: null,
        failureObservedAt: null,
        runId: null,
        durationMs: null,
        collectionPaused: false,
        controlUpdatedAt: null,
        collectionWorkflowLastRunAt: null,
        collectionWorkflowLastStatus: null,
        summaryWorkflowLastRunAt: null,
        summaryWorkflowLastStatus: null,
        embeddingWorkflowLastRunAt: null,
        embeddingWorkflowLastStatus: null,
        watchdogWorkflowLastRunAt: null,
        watchdogWorkflowLastStatus: null,
        adminHealthWorkflowLastRunAt: null,
        adminHealthWorkflowLastStatus: null,
        incrementalEmbedding: null,
        verifiedPublicOnlyEmbeddingCount: null,
        unresolvedEmbeddingCount: null,
        pendingPublishedEmbeddingRepairCount: null,
        failedPublishedEmbeddingRepairCount: null,
        stageQueue: null,
        collectionIssues: null,
        deadLetters: null,
        stalledWorkflows: [],
        bySource: [],
      },
    },
    { status: 200, headers: HEALTH_HEADERS },
  );
}

async function queryRows<T extends Record<string, unknown>>(binding: D1RuntimeDatabase, sql: string, values: unknown[] = []) {
  const statement = binding.prepare(sql).bind(...values);
  if (!statement.all) throw new Error("masterdash_health_d1.read_unavailable");
  const result = await statement.all<T>();
  if (!result || result.success === false || result.error || !Array.isArray(result.results)) {
    throw new Error(result?.error || "masterdash_health_d1.read_failed");
  }
  return result.results;
}

// Admission is a read-only, capped 72-hour preview, never proof of a tick.
async function incrementalEmbedding(now: Date) {
  const core = getRuntimeD1Binding("worldcons_core");
  if (!core) return null;
  const candidates = await readEmbeddingAdmission(core, now.getTime(), true);
  return { windowHours: 72, admittedMissing: candidates.missing.length, admittedPending: candidates.pending.length,
    lastRunAt: null };
}

async function loadAdminJobCounts() {
  const ops = getRuntimeD1Binding("worldcons_ops");
  if (!ops) return null;
  const [row] = await queryRows<Record<string, unknown>>(
    ops,
    [
      "SELECT",
      "SUM(CASE WHEN status IN ('queued','running','cancel_requested') THEN 1 ELSE 0 END) AS pending_count,",
      "SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_count",
      "FROM admin_jobs",
    ].join(" "),
  );
  if (!row) return null;
  return {
    pending: Number(row?.pending_count ?? 0),
    failed: Number(row?.failed_count ?? 0),
  };
}

async function loadSummaryBacklog() {
  const core = getRuntimeD1Binding("worldcons_core");
  if (!core) return null;
  const [row] = await queryRows<Record<string, unknown>>(
    core,
    [
      "SELECT COUNT(*) AS count, MIN(created_at) AS oldest_created_at",
      "FROM articles",
      "WHERE status IN (?, ?)",
      "AND json_type(CASE WHEN json_valid(source_metadata) THEN source_metadata END, '$.collection.publishable')='true'",
    ].join(" "),
    [...SUMMARY_BACKLOG_STATUSES],
  );
  const count = Number(row?.count);
  if (!Number.isSafeInteger(count) || count < 0) return null;
  return {
    count,
    oldestAt: healthTimestamp(row.oldest_created_at),
  };
}

async function loadWorkflowHeartbeats(now: Date) {
  const ops = getRuntimeD1Binding("worldcons_ops");
  return ops ? readNativeWorkflowHealth(ops, Object.values(COLLECTOR_WORKFLOWS), now) : null;
}

export async function GET() {
  try {
    const now = new Date();
    const control = await getCollectionControlState();
    const paused = control.available && control.paused;
    const [collection, jobs, candidateMetrics, summaryBacklog, embeddingReadiness, heartbeats, incremental] = await Promise.all([
      readOperationalHealth(now, paused).catch(() => null),
      loadAdminJobCounts().catch(() => null),
      getSourceUrlCandidateHealthMetrics().catch(() => null),
      loadSummaryBacklog().catch(() => null),
      getEmbeddingReadiness().catch(() => null),
      loadWorkflowHeartbeats(now).catch(() => null),
      incrementalEmbedding(now).catch(() => null),
    ]);
    const queryFailed = collection === null || jobs === null || candidateMetrics === null || summaryBacklog === null || embeddingReadiness === null || heartbeats === null || incremental === null;
    const metrics = collectionHealthMetrics({
      now: now.getTime(),
      latest: collection?.latest ?? null,
      successful: collection?.successful ?? null,
      recentRuns: collection?.recent ?? [],
      pendingItems: jobs && candidateMetrics ? jobs.pending + candidateMetrics.openCandidateCount : null,
      pendingAdminJobs: jobs?.pending ?? null,
      openCandidateCount: candidateMetrics?.openCandidateCount ?? null,
      retryableCandidateCount: candidateMetrics?.retryableCandidateCount ?? null,
      exhaustedCandidateCount: candidateMetrics?.exhaustedCandidateCount ?? null,
      oldestOpenCandidateAt: healthTimestamp(candidateMetrics?.oldestOpenCandidateAt),
      summaryBacklogCount: summaryBacklog?.count ?? null,
      oldestSummaryBacklogAt: summaryBacklog?.oldestAt ?? null,
      failedJobCount: jobs?.failed ?? null,
    });
    const sourceUnhealthy = collection?.degraded === true;
    const summaryStalled = summaryBacklogIsStale(metrics.summaryBacklogCount, metrics.oldestSummaryBacklogAt);
    const heartbeatByKey = new Map((heartbeats ?? []).map((heartbeat) => [heartbeat.kind, heartbeat]));
    const embeddingIncomplete = embeddingReadiness !== null && hasIncompleteEmbeddingReadiness(embeddingReadiness);
    const stalledWorkflows = ([
      ["collection", !paused],
      ["summary", (metrics.summaryBacklogCount ?? 0) > 0],
      ["embedding", true],
      ["adminHealth", true],
      ["watchdog", true],
    ] as const)
      .filter(([key, required]) => required && heartbeats !== null && heartbeatByKey.get(COLLECTOR_WORKFLOWS[key])?.issue !== null)
      .map(([key]) => key);
    const workflowStalled = stalledWorkflows.length > 0;
    const degraded = queryFailed || !control.available || sourceUnhealthy || summaryStalled || workflowStalled || embeddingIncomplete;
    const lastSuccessAt = metrics.lastSuccessfulCollectionAt;
    const lastSuccessMs = lastSuccessAt ? Date.parse(lastSuccessAt) : Number.NaN;
    const freshnessSeconds = Number.isFinite(lastSuccessMs)
      ? Math.max(0, Math.floor((Date.now() - lastSuccessMs) / 1000))
      : null;

    return NextResponse.json(
      {
        schemaVersion: 1,
        systemId: "worldcons",
        status: degraded ? "degraded" : "healthy",
        message: queryFailed || !control.available
          ? "Collector metrics or control state are unavailable."
          : sourceUnhealthy
            ? "Collection, staged processing or terminal failures require review."
            : summaryStalled
              ? "Collection is running, but summarization is behind, so verified material is not reaching the public listing."
              : workflowStalled
                ? `Scheduled workflow heartbeat is stale or missing: ${stalledWorkflows.join(", ")}.`
                : embeddingIncomplete
                  ? "Gemini embedding corpus or published P3 artifact coverage is incomplete."
                  : paused
                    ? "Collector is ready; new collection starts are paused."
                    : "Collector is ready.",
        version: VERSION,
        metrics: {
          ...metrics,
          bySource: collection?.bySource ?? [],
          deadLetters: collection?.deadLetters ?? null,
          stageQueue: collection?.stageQueue ?? null,
          collectionIssues: collection?.issues ?? null,
          incrementalEmbedding: incremental,
          freshnessSeconds,
          missingEmbeddingCount: embeddingReadiness?.missingArticleCount ?? null,
          verifiedPublicOnlyEmbeddingCount: embeddingReadiness?.verifiedPublicOnlyArticleCount ?? null,
          unresolvedEmbeddingCount: embeddingReadiness?.unresolvedArticleCount ?? null,
          publishedEmbeddingVersionCount: embeddingReadiness?.publishedVersionCount ?? null,
          missingPublishedEmbeddingArtifactCount: embeddingReadiness?.missingPublishedArtifactCount ?? null,
          pendingPublishedEmbeddingRepairCount: embeddingReadiness?.pendingPublishedRepairCount ?? null,
          failedPublishedEmbeddingRepairCount: embeddingReadiness?.failedPublishedRepairCount ?? null,
          collectionPaused: paused,
          controlUpdatedAt: healthTimestamp(control.updatedAt),
          ...workflowHealthFields(heartbeatByKey, stalledWorkflows),
        },
      },
      { status: 200, headers: HEALTH_HEADERS },
    );
  } catch {
    return degradedHealth("Collector metrics are temporarily unavailable.");
  }
}

function workflowHealthFields(
  heartbeats: ReadonlyMap<string, Awaited<ReturnType<typeof readNativeWorkflowHealth>>[number]>,
  stalledWorkflows: CollectorWorkflowKey[],
) {
  const value = (key: CollectorWorkflowKey) => heartbeats.get(COLLECTOR_WORKFLOWS[key])?.latest;
  const observedAt = (key: CollectorWorkflowKey) => healthTimestamp(value(key)?.completed_at ?? value(key)?.started_at);
  return {
    collectionWorkflowLastRunAt: observedAt("collection"),
    collectionWorkflowLastStatus: value("collection")?.status ?? null,
    summaryWorkflowLastRunAt: observedAt("summary"),
    summaryWorkflowLastStatus: value("summary")?.status ?? null,
    embeddingWorkflowLastRunAt: observedAt("embedding"),
    embeddingWorkflowLastStatus: value("embedding")?.status ?? null,
    adminHealthWorkflowLastRunAt: observedAt("adminHealth"),
    adminHealthWorkflowLastStatus: value("adminHealth")?.status ?? null,
    watchdogWorkflowLastRunAt: observedAt("watchdog"),
    watchdogWorkflowLastStatus: value("watchdog")?.status ?? null,
    stalledWorkflows,
  };
}
