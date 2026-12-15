import { resolveP5OperationalPolicy } from "@/lib/admin/p5/policy";
import { getP5HealthEvidenceFromD1 } from "@/lib/admin/p5/d1-health-repository";
import { evaluateP5Slas } from "@/lib/admin/p5/evaluator";
import type { P5HealthEvidence } from "@/lib/admin/p5/types";
import { INCREMENTAL_SOURCE_KEYS } from "@/lib/ingest/incremental";
import { getRuntimeD1Binding } from "@/lib/cloudflare/d1/runtime-binding";
import {
  ADMIN_OPS_EVENTS_CANARY_DETAIL_KEY,
  ADMIN_OPS_EVENTS_MAX_DETAIL_BYTES,
  insertAdminOpsEventToD1,
  listAdminOpsEventsFromD1,
  pruneAdminOpsEventsInD1,
  readLatestAdminOpsEventFromD1,
  resolveAdminOpsEventsCanaryMarker,
  type AdminOpsEventRecord,
  type AdminOpsEventType as CloudflareAdminOpsEventType,
  type AdminOpsEventSeverity as CloudflareAdminOpsEventSeverity,
  type AdminOpsEventWriteRow,
} from "@/lib/cloudflare/ops-write/admin-ops-events";
import {
  listAdminOpsEventsViaBoundary,
  pruneAdminOpsEventsViaBoundary,
  readLatestAdminOpsEventViaBoundary,
  writeAdminOpsEventViaBoundary,
} from "@/lib/cloudflare/ops-write/admin-ops-events-client";
import { latestM8ScheduledSlot } from "@/lib/cloudflare/async-pipeline/contracts";
import { enabledNativeWorkflowKinds, readNativeWorkflowIssues } from "@/lib/cloudflare/ops-write/native-workflow-runs";
import { readStageFailureReview } from "./stage-evidence";
import { getCollectionControlState } from "@/lib/masterdash/store";
import {
  discoveryObservedCount, readNativeScheduledCollection, readWatchdogDiscovery, readWatchdogStageBacklog, resolveCollectionOwners,
  type WatchdogStageBacklog,
} from "./watchdog-staged";

export const OPS_EVENT_RETENTION_DAYS = 30;
const MISSED_WINDOW_HOURS = 26;
const CANDIDATE_BACKLOG_WARNING_DAYS = 7;
const LOOKBACK_HOURS = 48;
const P5_OBSERVATION_HOURS = 24;
// Source text can be collected successfully while summarization stays behind, and that
// gap is what keeps an article out of the public listing. Watch it per source so a single
// backlogged jurisdiction cannot hide behind a healthy total.
const SUMMARY_BACKLOG_WARNING_COUNT = 40;
const SUMMARY_BACKLOG_CRITICAL_COUNT = 120;
const SUMMARY_BACKLOG_WARNING_AGE_HOURS = 72;
const SUMMARY_BACKLOG_STATUSES = ["cleaned", "failed_summary"] as const;
const P5_SLA_KEYS: Record<string, true> = {
  "queue.latency": true,
  "queue.heartbeat": true,
  "queue.abort": true,
  "queue.retry": true,
  "lifecycle.backlog": true,
  "lifecycle.review": true,
  "publication.parity": true,
  "outbox.delivery": true,
  "outbox.dead_letter": true,
};

export type WatchdogSeverity = "info" | "warning" | "critical";

export type AdminOpsEventType =
  | "watchdog_ok"
  | "watchdog_violation"
  | "watchdog_compensation"
  | "watchdog_issue_filed"
  | "watchdog_issue_updated"
  | "watchdog_issue_closed"
  | "watchdog_error";

export interface AdminOpsEvent {
  id: string;
  event_type: AdminOpsEventType;
  severity: WatchdogSeverity;
  source_key: string | null;
  summary: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface WatchdogViolation {
  key: string;
  severity: "warning" | "critical";
  sourceKey?: string;
  summary: string;
}

export interface WatchdogSourceStatus {
  sourceKey: string;
  collectionPath: "native" | "staged" | "unassigned";
  collectionState: "completed" | "failed" | "running" | "missing" | "unavailable" | "paused" | "unassigned";
  discoveredCount: number | null;
  stagedBacklog: WatchdogStageBacklog[] | null;
  lastRunStatus: string | null;
  lastRunOutcome: string | null;
  lastRunStartedAt: string | null;
  lastCompletedStartedAt: string | null;
  freshnessSeconds: number | null;
  addedCount: number | null;
  refreshedCount: number | null;
  uncollectedCount: number | null;
  summaryBacklogCount: number | null;
  oldestSummaryBacklogAt: string | null;
  healthy: boolean;
}

export interface WatchdogEvaluation {
  ok: boolean;
  generatedAt: string;
  paused: boolean;
  controlAvailable: boolean;
  violations: WatchdogViolation[];
  publicationParity?: Omit<P5HealthEvidence["publication"], "legacyIdentityDigest" | "explicitIdentityDigest"> | { status: "unavailable" };
  sources: WatchdogSourceStatus[];
  lastCompletedRunAt: string | null;
  pendingCandidateCount: number;
  oldestOpenCandidateAt: string | null;
  freshnessWarningSeconds: number;
  freshnessCriticalSeconds: number;
}

interface IngestionRunRow {
  source_key: string;
  status: string | null;
  started_at: string | null;
  scheduled_at: string;
  finished_at: string | null;
  discovered_count: number | null;
  fetched_count: number | null;
  metadata: unknown;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nullableNumberValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function hoursLabel(hours: number | null) {
  return hours === null ? "-" : `${hours.toFixed(1)}h`;
}

export function evaluationViolationSignature(evaluation: WatchdogEvaluation) {
  if (evaluation.violations.length === 0) return "ok";
  return evaluation.violations.map((violation) => violation.key).sort().join("|");
}

export interface SummaryBacklogStatus {
  count: number;
  oldestCreatedAt: string | null;
}

// Articles whose source text is verified publishable but whose summary has not landed yet.
// These rows are collected but invisible to the public listing, so they measure the real
// gap between ingestion and publication.
async function getSummaryBacklogBySource(): Promise<Map<string, SummaryBacklogStatus>> {
  const backlog = new Map<string, SummaryBacklogStatus>();
  const coreBinding = getRuntimeD1Binding("worldcons_core");
  if (coreBinding) {
    const statement = coreBinding.prepare(`SELECT source_key, COUNT(*) AS count, MIN(created_at) AS oldest_created_at FROM articles WHERE status IN (?, ?) AND json_type(CASE WHEN json_valid(source_metadata) THEN source_metadata END,'$.collection.publishable')='true' GROUP BY source_key`).bind(...SUMMARY_BACKLOG_STATUSES);
    if (!statement.all) throw new Error("watchdog_summary_backlog_d1.unavailable");
    const result = await statement.all<Record<string, unknown>>();
    if (!result || result.success === false || result.error || !Array.isArray(result.results)) throw new Error("watchdog_summary_backlog_d1.failed");
    for (const row of result.results) {
      const sourceKey = textValue(row.source_key);
      if (sourceKey && INCREMENTAL_SOURCE_KEYS.includes(sourceKey as (typeof INCREMENTAL_SOURCE_KEYS)[number])) {
        backlog.set(sourceKey, { count: nullableNumberValue(row.count) ?? 0, oldestCreatedAt: textValue(row.oldest_created_at) });
      }
    }
    return backlog;
  }
  return backlog;
}

export function summaryBacklogViolation(sourceKey: string, status: SummaryBacklogStatus, now: Date): WatchdogViolation | null {
  if (status.count <= 0) return null;

  const oldestMs = parseTimestamp(status.oldestCreatedAt);
  const waitingHours = oldestMs === null ? null : Math.max(0, (now.getTime() - oldestMs) / 3_600_000);
  const waitingLabel = waitingHours === null ? "" : `, 최고령 ${hoursLabel(waitingHours)} 전`;

  if (status.count >= SUMMARY_BACKLOG_CRITICAL_COUNT) {
    return {
      key: `summary-backlog:${sourceKey}`,
      severity: "critical",
      sourceKey,
      summary: `원문은 확보됐지만 요약 대기 ${status.count}건${waitingLabel} (치명 임계 ${SUMMARY_BACKLOG_CRITICAL_COUNT}건). 해당 자료는 공개 목록에 보이지 않습니다.`,
    };
  }

  const staleBeyondWindow = waitingHours !== null && waitingHours > SUMMARY_BACKLOG_WARNING_AGE_HOURS;
  if (status.count >= SUMMARY_BACKLOG_WARNING_COUNT || staleBeyondWindow) {
    return {
      key: `summary-backlog:${sourceKey}`,
      severity: "warning",
      sourceKey,
      summary: `원문은 확보됐지만 요약 대기 ${status.count}건${waitingLabel} (경고 임계 ${SUMMARY_BACKLOG_WARNING_COUNT}건 또는 ${SUMMARY_BACKLOG_WARNING_AGE_HOURS}h 초과).`,
    };
  }

  return null;
}

async function watchdogD1Rows(binding: NonNullable<ReturnType<typeof getRuntimeD1Binding>>, sql: string, values: unknown[] = []) {
  const statement = binding.prepare(sql).bind(...values);
  if (!statement.all) throw new Error("watchdog_d1.read_unavailable");
  const result = await statement.all<Record<string, unknown>>();
  if (!result || result.success === false || result.error || !Array.isArray(result.results)) throw new Error("watchdog_d1.read_failed");
  return result.results;
}

export async function evaluateWatchdog(
  now = new Date(),
  environment: Record<string, string | undefined> = process.env,
): Promise<WatchdogEvaluation> {
  const ingestBinding = getRuntimeD1Binding("worldcons_ingest");
  const opsBinding = getRuntimeD1Binding("worldcons_ops");
  const nativeD1 = ingestBinding && opsBinding && getRuntimeD1Binding("worldcons_core");
  const generatedAt = now.toISOString();
  const policy = resolveP5OperationalPolicy(environment);
  const freshnessWarningSeconds = policy.sourceFreshnessSeconds.warning;
  const freshnessCriticalSeconds = policy.sourceFreshnessSeconds.critical;

  const violations: WatchdogViolation[] = [];
  if (!nativeD1) {
    return {
      ok: false,
      generatedAt,
      paused: false,
      controlAvailable: false,
      violations: [{ key: "watchdog-unavailable", severity: "critical", summary: "Cloudflare D1 바인딩이 없어 수집 운영 상태를 평가할 수 없습니다." }],
      sources: [],
      lastCompletedRunAt: null,
      pendingCandidateCount: 0,
      oldestOpenCandidateAt: null,
      freshnessWarningSeconds,
      freshnessCriticalSeconds,
    };
  }

  const control = await getCollectionControlState();
  const paused = control.available && control.paused;
  if (!control.available) {
    violations.push({ key: "collection-control-unavailable", severity: "warning", summary: "수집 일시 정지 상태를 조회할 수 없습니다." });
  }

  const nativeKinds = enabledNativeWorkflowKinds(environment);
  const { nativeSources, stagedSources } = resolveCollectionOwners(environment);
  const lookbackStart = new Date(now.getTime() - LOOKBACK_HOURS * 3_600_000).toISOString();
  const dueCollectionSlot = new Date(latestM8ScheduledSlot("crawler-daily", now.getTime() - 2 * 3_600_000)!).toISOString();
  const summaryBacklog = await getSummaryBacklogBySource().catch(() => null);
  if (!summaryBacklog) {
    violations.push({ key: "summary-backlog-unavailable", severity: "warning", summary: "요약 대기열을 조회할 수 없습니다." });
  }

  const review = stagedSources.length ? await readStageFailureReview({
    ingest: ingestBinding, core: nativeD1, search: getRuntimeD1Binding("worldcons_search"),
  }, generatedAt).catch(() => null) : null;
  if (stagedSources.length && (!review?.summary.currentSignals || review.summary.currentSignals.unknown > 0
    || review.summary.bySource?.some(s => s.count && !stagedSources.includes(s.sourceKey)))) {
    violations.push({ key: "staged-review-unavailable", severity: "warning", summary: "종료 작업의 현재 상태를 일부 확인할 수 없습니다." });
  }

  const sources: WatchdogSourceStatus[] = [];
  let lastCompletedRunAt: string | null = null;
  for (const sourceKey of INCREMENTAL_SOURCE_KEYS) {
    const sourceViolations: WatchdogViolation[] = [];
    const report = (key: string, severity: "warning" | "critical", summary: string) =>
      sourceViolations.push({ key: `${key}:${sourceKey}`, severity, sourceKey, summary });
    const native = nativeSources.includes(sourceKey);
    const staged = stagedSources.includes(sourceKey);
    const collectionPath = native === staged ? "unassigned" : native ? "native" : "staged";
    let latest: IngestionRunRow | undefined;
    let completed: IngestionRunRow | undefined;
    let collectionState: WatchdogSourceStatus["collectionState"] = "unassigned";
    let stagedBacklog: WatchdogStageBacklog[] | null = null;

    if (collectionPath === "unassigned") {
      report("source-ownership", "critical", native ? "예약 수집 경로가 중복 설정되었습니다." : "예약 수집 경로가 설정되지 않았습니다.");
    } else {
      try {
        let rows: IngestionRunRow[];
        if (collectionPath === "staged") {
          const discovery = await readWatchdogDiscovery(ingestBinding, sourceKey, lookbackStart, generatedAt);
          rows = discovery.map((row) => ({
            source_key: sourceKey,
            status: row.status === "succeeded" ? "completed"
              : ["pending", "leased", "failed"].includes(row.status) && (row.status !== "failed" || !row.completed_at)
                ? "running" : "failed",
            started_at: row.created_at,
            scheduled_at: row.created_at,
            finished_at: row.completed_at,
            discovered_count: discoveryObservedCount(row),
            fetched_count: null,
            metadata: { outcome: row.coverage === "website-fallback" || row.coverage === "unverified" ? "degraded"
              : row.status === "succeeded" ? "success" : row.status },
          }));
        } else {
          rows = await readNativeScheduledCollection<IngestionRunRow>(ingestBinding, sourceKey, lookbackStart, generatedAt);
        }
        latest = rows[0];
        completed = rows.find((row) => row.status === "completed" &&
          (collectionPath !== "staged" || (row.discovered_count !== null && record(jsonValue(row.metadata))?.outcome === "success"))
          && row.finished_at && (parseTimestamp(row.finished_at) ?? Infinity) <= now.getTime());
        const outcome = record(jsonValue(latest?.metadata))?.outcome;
        const failed = latest?.status === "failed" || outcome === "failed" || outcome === "degraded";
        if (failed) {
          report("source-outcome", "critical", "마지막 예약 수집 실행이 실패했습니다.");
        } else if (outcome === "partial") {
          report("source-outcome", "warning", "마지막 예약 수집 실행이 일부 실패했습니다.");
        }
        if (!paused && (!latest || latest.scheduled_at < dueCollectionSlot)) {
          collectionState = "missing";
          report("source-silent", "critical", `예약 수집 실행 기록이 없습니다 (${dueCollectionSlot}).`);
        } else if (failed || outcome === "partial") {
          collectionState = "failed";
        } else if (paused) {
          collectionState = "paused";
        } else if (collectionPath === "staged" && latest?.status === "completed" && latest.discovered_count === null) {
          collectionState = "unavailable";
          report("source-evidence-unavailable", "warning", "Completed discovery is missing its observed count.");
        } else if (latest && completed !== latest) {
          collectionState = "running";
          if (now.getTime() - (parseTimestamp(latest.started_at) ?? now.getTime()) > 2 * 3_600_000) {
            report("source-running-overdue", "critical", "예약 수집 실행이 2시간 내 완료되지 않았습니다.");
          }
        } else if (latest) {
          collectionState = "completed";
        }
      } catch {
        collectionState = "unavailable";
        report("source-evidence-unavailable", "critical", "예약 수집 실행 기록을 조회할 수 없습니다.");
      }
    }

    if (staged) {
      stagedBacklog = await readWatchdogStageBacklog(ingestBinding, sourceKey, now, review?.reviewed).catch(() => null);
      if (!stagedBacklog) report("staged-backlog-unavailable", "warning", "단계별 후속 처리 상태를 조회할 수 없습니다.");
      for (const stage of stagedBacklog ?? []) {
        if (stage.alertCount > 0) report(`staged-failure:${stage.stage}`, "warning", `${stage.stage} 누적 종료 ${stage.terminalCount}건 중 확인 필요 ${stage.alertCount}건.`);
        if (stage.stalledCount > 0) report(`staged-backlog:${stage.stage}`, "warning", `${stage.stage} 처리 기한을 2시간 이상 넘긴 작업 ${stage.stalledCount}건.`);
      }
    }

    const lastCompletedStartedAt = completed?.started_at ?? null;
    const completedMs = parseTimestamp(lastCompletedStartedAt);
    const freshnessSeconds = completedMs === null ? null : Math.max(0, Math.floor((now.getTime() - completedMs) / 1000));
    if (completedMs !== null && completedMs > (parseTimestamp(lastCompletedRunAt) ?? -Infinity)) {
      lastCompletedRunAt = lastCompletedStartedAt;
    }
    const thresholds = policy.sourceFreshnessOverrides[sourceKey] ?? policy.sourceFreshnessSeconds;
    if (!paused && freshnessSeconds !== null && freshnessSeconds > thresholds.warning) {
      report("source-freshness", freshnessSeconds > thresholds.critical ? "critical" : "warning",
        `마지막 완료 실행이 ${hoursLabel(freshnessSeconds / 3600)} 전입니다.`);
    }

    const backlogStatus = summaryBacklog?.get(sourceKey);
    if (backlogStatus) {
      const violation = summaryBacklogViolation(sourceKey, backlogStatus, now);
      if (violation) sourceViolations.push(violation);
    }
    const completedMetadata = record(jsonValue(completed?.metadata));
    sources.push({
      sourceKey, collectionPath, collectionState, stagedBacklog,
      discoveredCount: nullableNumberValue(latest?.discovered_count),
      lastRunStatus: latest?.status ?? null,
      lastRunOutcome: textValue(record(jsonValue(latest?.metadata))?.outcome),
      lastRunStartedAt: latest?.started_at ?? null,
      lastCompletedStartedAt, freshnessSeconds,
      addedCount: numberValue(completedMetadata?.recordsAdded ?? completedMetadata?.insertedCount),
      refreshedCount: numberValue(completedMetadata?.refreshedCount),
      uncollectedCount: numberValue(completedMetadata?.uncollectedCandidateCount ?? completedMetadata?.uncollectedCount),
      summaryBacklogCount: summaryBacklog ? backlogStatus?.count ?? 0 : null,
      oldestSummaryBacklogAt: backlogStatus?.oldestCreatedAt ?? null,
      healthy: sourceViolations.length === 0,
    });
    violations.push(...sourceViolations);
  }

  if (!paused && !sources.some((source) => source.collectionState === "unavailable")) {
    const lastCompletedMs = parseTimestamp(lastCompletedRunAt);
    if (lastCompletedMs === null || now.getTime() - lastCompletedMs > MISSED_WINDOW_HOURS * 3_600_000) {
      violations.push({ key: "missed-window", severity: "critical", summary: `${MISSED_WINDOW_HOURS}시간 내 완료된 예약 수집 실행이 없습니다.` });
    }
  }

  const heartbeatIssues = await readNativeWorkflowIssues(opsBinding, nativeKinds.filter((kind) => !paused || kind !== "crawler-daily"), now).catch(() => null);
  if (heartbeatIssues === null) {
    violations.push({ key: "workflow-heartbeat-unavailable", severity: "warning", summary: "예약 워크플로 heartbeat를 조회할 수 없습니다." });
  } else {
    for (const issue of heartbeatIssues) {
      violations.push({
        key: `workflow-heartbeat:${issue.kind}:${issue.reason}`,
        severity: issue.reason === "deferred" ? "warning" : "critical",
        summary: `${issue.kind} 예약 워크플로 상태 ${issue.reason} (${issue.scheduledAt}).`,
      });
    }
  }

  const evidence = await getP5HealthEvidenceFromD1({
    observationStart: new Date(now.getTime() - P5_OBSERVATION_HOURS * 3_600_000).toISOString(),
    observationEnd: generatedAt,
    now,
    policy,
    scope: "operational",
    environment,
  });
  if (!evidence.available) {
    violations.push({
      key: "p5-evidence-unavailable",
      severity: "warning",
      summary: "P5 운영 지표(명령 큐/수명주기/아웃박스)를 조회할 수 없어 해당 SLA 평가를 생략했습니다.",
    });
  }
  let publicationParity: WatchdogEvaluation["publicationParity"];
  if (!evidence.publication.snapshot) {
    publicationParity = { status: "unavailable" };
    violations.push({ key: "p5:publication.parity", severity: "critical", summary: "공개 데이터 일치·격리 지표를 확인할 수 없습니다." });
  } else {
    for (const sla of evaluateP5Slas(evidence, policy)) {
      if (!evidence.available && sla.key !== "publication.parity") continue;
      if (!P5_SLA_KEYS[sla.key]) continue;
      if (sla.status === "critical" && sla.value !== null) {
        if (sla.key === "publication.parity") {
          const p = evidence.publication;
          publicationParity = {
            legacyPublicCount: p.legacyPublicCount, explicitPublicCount: p.explicitPublicCount,
            parityMismatchCount: p.parityMismatchCount, quarantineCount: p.quarantineCount,
            explainedLegacyOnlyCount: p.explainedLegacyOnlyCount, exclusionReasons: p.exclusionReasons,
            unexplainedParityMismatchCount: p.unexplainedParityMismatchCount ?? p.parityMismatchCount,
            snapshot: p.snapshot,
          };
        }
        const unit = sla.unit === "seconds" ? "초" : sla.unit === "count" ? "건" : sla.unit;
        violations.push({
          key: `p5:${sla.key}`,
          severity: "critical",
          summary: `${sla.label}: ${sla.value}${unit} (치명 임계 ${sla.criticalThreshold}${unit}).`,
        });
      } else if (sla.status === "unknown") {
        violations.push({
          key: `p5:${sla.key}`,
          severity: "warning",
          summary: `${sla.label}을(를) 평가할 수 없습니다.`,
        });
      }
    }
  }

  let pendingCandidateCount = 0;
  let oldestOpenCandidateAt: string | null = null;
  try {
    if (ingestBinding) {
      const [counts] = await watchdogD1Rows(ingestBinding, "SELECT COUNT(*) AS count, MIN(created_at) AS oldest_created_at FROM source_url_candidates WHERE status IN ('pending', 'retrying')");
      pendingCandidateCount = nullableNumberValue(counts?.count) ?? 0;
      oldestOpenCandidateAt = textValue(counts?.oldest_created_at);
    }
  } catch {
    violations.push({ key: "candidate-backlog-unavailable", severity: "warning", summary: "미수집 URL 후보 대기열을 조회할 수 없습니다." });
  }

  if (oldestOpenCandidateAt && pendingCandidateCount > 0) {
    const oldestHours = oldestOpenCandidateAt
      ? Math.max(0, (now.getTime() - (parseTimestamp(oldestOpenCandidateAt) ?? now.getTime())) / 3_600_000)
      : null;
    if (oldestHours !== null && oldestHours > CANDIDATE_BACKLOG_WARNING_DAYS * 24) {
      violations.push({
        key: "candidate-backlog",
        severity: "warning",
        summary: `미수집 URL 후보 ${pendingCandidateCount}건, 최고령 ${hoursLabel(oldestHours)} 전부터 대기 중입니다.`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    generatedAt,
    paused,
    controlAvailable: control.available,
    violations,
    ...(publicationParity ? { publicationParity } : {}),
    sources,
    lastCompletedRunAt,
    pendingCandidateCount,
    oldestOpenCandidateAt,
    freshnessWarningSeconds,
    freshnessCriticalSeconds,
  };
}

export async function listAdminOpsEvents(limit = 20): Promise<AdminOpsEvent[]> {
  const binding = getRuntimeD1Binding("worldcons_ops");
  const records: AdminOpsEventRecord[] = binding
    ? await listAdminOpsEventsFromD1(binding, limit)
    : await (async () => {
      const listed = await listAdminOpsEventsViaBoundary(limit);
      if (listed === null) throw new Error("admin_ops_events_read_boundary.not_enabled");
      return listed;
    })();
  return records.map((entry) => ({
    id: entry.id,
    event_type: entry.event_type as AdminOpsEventType,
    severity: entry.severity as WatchdogSeverity,
    source_key: entry.source_key,
    summary: entry.summary,
    detail: entry.detail,
    created_at: entry.created_at,
  }));
}

/** The write route: runtime D1 binding or the authenticated Cloudflare boundary. */
function adminOpsEventsWriteRoute(): "d1-runtime" | "d1-boundary" {
  return getRuntimeD1Binding("worldcons_ops") ? "d1-runtime" : "d1-boundary";
}

function adminOpsEventRow(
  input: {
    eventType: AdminOpsEventType;
    severity: WatchdogSeverity;
    sourceKey?: string | null;
    summary: string;
    detail?: Record<string, unknown>;
  },
  createdAt: string,
): AdminOpsEventWriteRow {
  const detail = { ...(input.detail ?? {}) };
  // M11.4 canary: only in a deliberate canary window, and only outside the
  // resting authority, add the bounded marker so the boundary's `d1-canary`
  // selector can pick this run. Ordinary events are byte-for-byte unchanged.
  if (
    resolveAdminOpsEventsCanaryMarker(process.env as Record<string, string | undefined>)
  ) {
    detail[ADMIN_OPS_EVENTS_CANARY_DETAIL_KEY] = true;
  }
  return {
    event_type: input.eventType as CloudflareAdminOpsEventType,
    severity: input.severity as CloudflareAdminOpsEventSeverity,
    source_key: input.sourceKey ?? null,
    summary: input.summary,
    detail,
    created_at: createdAt,
  };
}

async function pruneAdminOpsEvents(now: Date) {
  const route = adminOpsEventsWriteRoute();
  const cutoff = new Date(now.getTime() - OPS_EVENT_RETENTION_DAYS * 86_400_000).toISOString();
  if (route === "d1-runtime") {
    const binding = getRuntimeD1Binding("worldcons_ops");
    if (!binding) throw new Error("admin_ops_events_d1_authority.binding_unavailable");
    await pruneAdminOpsEventsInD1(binding, cutoff);
    return;
  }
  if (route === "d1-boundary") {
    await pruneAdminOpsEventsViaBoundary(cutoff);
    return;
  }
}

export async function recordAdminOpsEvent(input: {
  eventType: AdminOpsEventType;
  severity: WatchdogSeverity;
  sourceKey?: string | null;
  summary: string;
  detail?: Record<string, unknown>;
}) {
  const route = adminOpsEventsWriteRoute();
  const row = adminOpsEventRow(input, new Date().toISOString());

  if (route === "d1-runtime") {
    const binding = getRuntimeD1Binding("worldcons_ops");
    if (!binding) throw new Error("admin_ops_events_d1_authority.binding_unavailable");
    await insertAdminOpsEventToD1(binding, row, crypto.randomUUID());
    return;
  }
  if (route === "d1-boundary") {
    await writeAdminOpsEventViaBoundary(row);
    return;
  }
}

/**
 * The dedupe read: the latest event's `detail`, or `null` when none exists.
 * D1/boundary failures fail closed instead of being treated as "no latest".
 */
async function readLatestAdminOpsEventDetail(): Promise<Record<string, unknown> | null> {
  const route = adminOpsEventsWriteRoute();
  if (route === "d1-runtime") {
    const binding = getRuntimeD1Binding("worldcons_ops");
    if (!binding) throw new Error("admin_ops_events_d1_authority.binding_unavailable");
    const latest = await readLatestAdminOpsEventFromD1(binding);
    return latest?.detail ?? null;
  }
  if (route === "d1-boundary") {
    const latest = await readLatestAdminOpsEventViaBoundary();
    return latest.enabled ? latest.event?.detail ?? null : null;
  }
  return null;
}

// A key-only signature can stay unchanged while an entirely different set of
// articles rotates through the pipeline. Preserve each distinct parity read.
function duplicateEvaluation(latest: Record<string, unknown> | null, signature: string, evaluation: WatchdogEvaluation) {
  return latest?.signature === signature && (!evaluation.publicationParity ||
    (latest.generatedAt === evaluation.generatedAt &&
      JSON.stringify(latest.publicationParity) === JSON.stringify(evaluation.publicationParity)));
}

function watchdogDetail(evaluation: WatchdogEvaluation, signature: string) {
  const detail = { signature, generatedAt: evaluation.generatedAt,
    ...(evaluation.ok ? {} : { violations: evaluation.violations }),
    ...(evaluation.publicationParity ? { publicationParity: evaluation.publicationParity } : {}) };
  if (evaluation.publicationParity && new TextEncoder().encode(JSON.stringify(detail)).length > ADMIN_OPS_EVENTS_MAX_DETAIL_BYTES - 128) {
    return { ...detail, violations: evaluation.violations.filter(v => v.key === "p5:publication.parity"),
      omittedOtherViolations: true };
  }
  return detail;
}

/** Writes a state-change event or a distinct parity alert and prunes old events. */
export async function recordWatchdogEventsToD1(evaluation: WatchdogEvaluation, now = new Date()) {
  const binding = getRuntimeD1Binding("worldcons_ops");
  if (!binding) throw new Error("watchdog_admin_ops_events_d1.binding_unavailable");
  const [latest] = await watchdogD1Rows(binding, "SELECT detail FROM admin_ops_events ORDER BY created_at DESC LIMIT 1");
  const latestDetail = jsonValue(latest?.detail);
  const signature = evaluationViolationSignature(evaluation);
  if (duplicateEvaluation(record(latestDetail), signature, evaluation)) {
    const cutoff = new Date(now.getTime() - OPS_EVENT_RETENTION_DAYS * 86_400_000).toISOString();
    const statement = binding.prepare("DELETE FROM admin_ops_events WHERE created_at < ?").bind(cutoff);
    if (!statement.run) throw new Error("watchdog_admin_ops_events_d1.write_unavailable");
    await statement.run();
    return;
  }
  const worst = evaluation.violations.reduce<"warning" | "critical">((current, violation) => violation.severity === "critical" ? "critical" : current, "warning");
  const row = evaluation.ok
    ? { eventType: "watchdog_ok", severity: "info", summary: "수집 운영이 정상입니다. 소스별 신선도와 실행 상태에 이상이 없습니다." }
    : { eventType: "watchdog_violation", severity: worst, summary: `${evaluation.violations.length}건 위반 감지: ${evaluation.violations.map((violation) => violation.key).join(", ")}` };
  const createdAt = now.toISOString();
  const detail = JSON.stringify(watchdogDetail(evaluation, signature));
  const insert = binding.prepare("INSERT INTO admin_ops_events (id, event_type, severity, source_key, summary, detail, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)").bind(globalThis.crypto.randomUUID(), row.eventType, row.severity, row.summary, detail, createdAt);
  if (!insert.run) throw new Error("watchdog_admin_ops_events_d1.write_unavailable");
  const result = await insert.run();
  if (result.success === false || result.error || result.meta?.changes !== 1) throw new Error("watchdog_admin_ops_events_d1.write_failed");
  const cutoff = new Date(now.getTime() - OPS_EVENT_RETENTION_DAYS * 86_400_000).toISOString();
  const prune = binding.prepare("DELETE FROM admin_ops_events WHERE created_at < ?").bind(cutoff);
  if (!prune.run) throw new Error("watchdog_admin_ops_events_d1.write_unavailable");
  await prune.run();
}

export async function recordWatchdogEvents(evaluation: WatchdogEvaluation, now = new Date()) {
  const signature = evaluationViolationSignature(evaluation);
  const latestDetail = await readLatestAdminOpsEventDetail();
  if (duplicateEvaluation(latestDetail, signature, evaluation)) {
    await pruneAdminOpsEvents(now);
    return;
  }
  if (evaluation.ok) {
    await recordAdminOpsEvent({
      eventType: "watchdog_ok",
      severity: "info",
      summary: "수집 운영이 정상입니다. 소스별 신선도와 실행 상태에 이상이 없습니다.",
      detail: { signature, generatedAt: evaluation.generatedAt },
    });
  } else {
    const worst = evaluation.violations.reduce<"warning" | "critical">((current, violation) =>
      violation.severity === "critical" ? "critical" : current, "warning");
    await recordAdminOpsEvent({
      eventType: "watchdog_violation",
      severity: worst,
      summary: `${evaluation.violations.length}건 위반 감지: ${evaluation.violations.map((v) => v.key).join(", ")}`,
      detail: watchdogDetail(evaluation, signature),
    });
  }
  await pruneAdminOpsEvents(now);
}
