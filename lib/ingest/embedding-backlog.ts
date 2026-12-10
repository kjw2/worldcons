import {
  createEmbeddingArtifact,
  DEFAULT_GEMINI_EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
} from "@/lib/ai/embeddings";
import { getRuntimeD1Binding, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import type { SummaryJson } from "@/lib/db/types";
import { persistArticleEmbedding } from "@/lib/ingest/embedding-store";
import { isGlobalSummaryBackoff, summaryRetryDelayMs } from "@/lib/ingest/summary-batch";
import { ELIGIBLE_PUBLISHED_PREDICATE } from "@/lib/cloudflare/search-projection/d1-sync";

export interface EmbeddingBacklogOptions {
  limit?: number;
  sourceKey?: string;
  delayMs?: number;
  signal?: AbortSignal;
  apiKeys?: string[];
  model?: string;
  provider?: string;
  excludePublished?: boolean;
}

export interface EmbeddingBacklogResult {
  status: "completed" | "deferred" | "unavailable";
  scanned: number;
  embedded: number;
  skipped: number;
  failed: number;
  /** Rows that hit their persisted retry/backoff ledger during this run. */
  deferred?: number;
  stoppedReason?: string;
}

/** Bounded persistent retry budget for one embedding backlog article. */
export const EMBEDDING_BACKLOG_MAX_ATTEMPTS = 5;
const EMBEDDING_BACKLOG_BASE_DELAY_MS = 15 * 60_000;
const EMBEDDING_BACKLOG_MAX_DELAY_MS = 6 * 60 * 60_000;

function embeddingBackoffMs(attempt: number) {
  return Math.min(EMBEDDING_BACKLOG_MAX_DELAY_MS, EMBEDDING_BACKLOG_BASE_DELAY_MS * Math.max(0, attempt - 1));
}

function failureLedgerAvailable() {
  return `
    NOT EXISTS (
      SELECT 1 FROM embedding_backlog_failures_v1 f
       WHERE f.article_id = articles.id
         AND (f.exhausted_at IS NOT NULL OR (f.next_attempt_at IS NOT NULL AND f.next_attempt_at > ?))
    )`;
}

async function clearEmbeddingFailure(core: D1RuntimeDatabase, articleId: string) {
  try {
    await core.prepare("DELETE FROM embedding_backlog_failures_v1 WHERE article_id = ?").bind(articleId).run?.();
  } catch {
    // The ledger is an anti-starvation optimisation; a failed cleanup must not
    // hide a successful, already-durable embedding write.
  }
}

async function recordEmbeddingFailure(
  core: D1RuntimeDatabase,
  articleId: string,
  message: string,
  now: number,
): Promise<{ attempt: number; exhausted: boolean }> {
  let previousCount = 0;
  try {
    const previous = await core
      .prepare("SELECT attempt_count FROM embedding_backlog_failures_v1 WHERE article_id = ? LIMIT 1")
      .bind(articleId)
      .all<{ attempt_count: number | string }>();
    previousCount = Number(previous.results?.[0]?.attempt_count ?? 0);
  } catch {
    previousCount = 0;
  }
  const attempt = previousCount + 1;
  const exhausted = attempt >= EMBEDDING_BACKLOG_MAX_ATTEMPTS;
  const nextAttemptAt = exhausted ? null : new Date(now + embeddingBackoffMs(attempt)).toISOString();
  const updatedAt = new Date(now).toISOString();
  try {
    await core.prepare(
      `INSERT INTO embedding_backlog_failures_v1
         (article_id, attempt_count, next_attempt_at, last_error_code, last_error_summary, exhausted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(article_id) DO UPDATE SET
         attempt_count = excluded.attempt_count,
         next_attempt_at = excluded.next_attempt_at,
         last_error_code = excluded.last_error_code,
         last_error_summary = excluded.last_error_summary,
         exhausted_at = excluded.exhausted_at,
         updated_at = excluded.updated_at`,
    ).bind(articleId, attempt, nextAttemptAt, "embedding.backlog_failed", message.slice(0, 300), exhausted ? updatedAt : null, updatedAt).run?.();
  } catch {
    // Without a durable ledger the run still reports the failure honestly; the
    // migration/health check is the operator signal that persistence is missing.
  }
  return { attempt, exhausted };
}

/**
 * Operator recovery for rows whose automatic embedding retry budget is
 * exhausted. Passing no id clears every exhausted row.
 */
export async function resetEmbeddingBacklogFailures(articleId?: string): Promise<number> {
  const core = getRuntimeD1Binding("worldcons_core");
  if (!core) throw new Error("embedding_backlog.core_binding_missing");
  const statement = articleId
    ? core.prepare("DELETE FROM embedding_backlog_failures_v1 WHERE article_id = ?")
    : core.prepare("DELETE FROM embedding_backlog_failures_v1 WHERE exhausted_at IS NOT NULL");
  const result = await statement.bind(...(articleId ? [articleId] : [])).run?.();
  if (!result || result.success === false || result.error) throw new Error("embedding_backlog.reset_failed");
  return Number(result.meta?.changes ?? 0);
}

interface BacklogRow {
  id: string;
  source_key: string | null;
  summary_json: unknown;
}

function isSummaryJson(value: unknown): value is SummaryJson {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<SummaryJson>;
  const summary = candidate.summary;
  return typeof candidate.koreanTitle === "string"
    && typeof summary === "object"
    && summary !== null
    && Array.isArray(summary.coreSummary)
    && summary.coreSummary.every((item) => typeof item === "string")
    && typeof summary.background === "string"
    && typeof summary.implications === "string"
    && Array.isArray(candidate.tags)
    && candidate.tags.every((item) => typeof item === "string")
    && Array.isArray(candidate.entities)
    && candidate.entities.every((item) => typeof item === "object" && item !== null
      && typeof item.type === "string" && typeof item.normalizedName === "string");
}

function parseSummaryJson(value: unknown): SummaryJson | null {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isSummaryJson(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return isSummaryJson(value) ? value : null;
}

function candidatePredicate() {
  return [
    "embedding_provider IS NULL",
    "embedding_provider != 'gemini'",
    "embedding_model IS NULL",
    `embedding_model != '${DEFAULT_GEMINI_EMBEDDING_MODEL}'`,
    "embedding_dimensions IS NULL",
    `embedding_dimensions != ${EMBEDDING_DIMENSIONS}`,
    "embedding_input_hash IS NULL",
  ].join(" OR ");
}

function wait(delayMs: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, delayMs);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

/**
 * Fills missing or non-Gemini embeddings. Summary text is left untouched and the
 * provenance-locked write updates the article and its currently matching
 * published P3 derived artifact, so a partial run is safe to repeat.
 */
export async function runEmbeddingBacklog(options: EmbeddingBacklogOptions = {}): Promise<EmbeddingBacklogResult> {
  const core = getRuntimeD1Binding("worldcons_core");
  if (!core) {
    return { status: "unavailable", scanned: 0, embedded: 0, skipped: 0, failed: 0, stoppedReason: "D1 core binding is not configured." };
  }

  const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
  const delayMs = Math.max(0, options.delayMs ?? 0);
  const now = Date.now();
  const values: unknown[] = [new Date(now).toISOString()];
  let query = `SELECT id, source_key, summary_json FROM articles WHERE status = 'summarized' AND (${candidatePredicate()}) AND ${failureLedgerAvailable()}`;
  if (options.excludePublished) query += " AND NOT EXISTS (SELECT 1 FROM article_publications_p3 p WHERE p.article_id=articles.id AND p.state='published')";
  if (options.sourceKey) {
    query += " AND source_key = ?";
    values.push(options.sourceKey);
  }
  query += " ORDER BY created_at ASC LIMIT ?";
  values.push(limit);

  let result;
  try {
    result = await core.prepare(query).bind(...values).all<BacklogRow>();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: "unavailable", scanned: 0, embedded: 0, skipped: 0, failed: 0, stoppedReason: `Failed to read embedding backlog: ${message}` };
  }
  if (result.success === false || result.error) {
    return { status: "unavailable", scanned: 0, embedded: 0, skipped: 0, failed: 0, stoppedReason: `Failed to read embedding backlog: ${result.error ?? "D1 query failed"}` };
  }

  const rows = result.results ?? [];
  let embedded = 0;
  let skipped = 0;
  let failed = 0;
  let deferred = 0;

  for (const [index, row] of rows.entries()) {
    if (options.signal?.aborted) throw options.signal.reason;

    const summary = parseSummaryJson(row.summary_json);
    if (!summary) {
      skipped += 1;
      continue;
    }

    try {
      const artifact = await createEmbeddingArtifact(summary, {
        signal: options.signal,
        apiKeys: options.apiKeys,
        model: options.model,
        provider: options.provider,
      });
      if (!artifact) {
        skipped += 1;
        continue;
      }

      if (artifact.vector.length !== EMBEDDING_DIMENSIONS) {
        const outcome = await recordEmbeddingFailure(core, row.id, `dimension_mismatch:${artifact.vector.length}`, now);
        if (outcome.exhausted) deferred += 1;
        return {
          status: "deferred",
          scanned: index + 1,
          embedded,
          skipped,
          failed: failed + 1,
          deferred,
          stoppedReason: `Embedding provider returned ${artifact.vector.length} dimensions, expected ${EMBEDDING_DIMENSIONS}.`,
        };
      }

      await persistArticleEmbedding(row.id, artifact);
      await clearEmbeddingFailure(core, row.id);
      embedded += 1;
    } catch (caught) {
      if (options.signal?.aborted) throw options.signal.reason;
      const message = caught instanceof Error ? caught.message : String(caught);

      if (isGlobalSummaryBackoff(message)) {
        return {
          status: "deferred",
          scanned: index + 1,
          embedded,
          skipped,
          failed,
          stoppedReason: `Embedding provider deferred after ${embedded} vectors: ${message.slice(0, 300)}`,
        };
      }

      failed += 1;
      const failure = await recordEmbeddingFailure(core, row.id, message, now);
      if (failure.exhausted) deferred += 1;
      if (failed >= 5) {
        return {
          status: "deferred",
          scanned: index + 1,
          embedded,
          skipped,
          failed,
          deferred,
          stoppedReason: `Stopped after ${failed} consecutive embedding failures: ${message.slice(0, 300)}`,
        };
      }
      await wait(summaryRetryDelayMs(message, 0, 2_000), options.signal).catch(() => undefined);
      continue;
    }

    if (delayMs > 0 && index < rows.length - 1) {
      await wait(delayMs, options.signal);
    }
  }

  return { status: "completed", scanned: rows.length, embedded, skipped, failed, deferred };
}

export async function countMissingEmbeddings(sourceKey?: string) {
  const core = getRuntimeD1Binding("worldcons_core");
  if (!core) return null;
  const values: unknown[] = [];
  let query = `SELECT COUNT(*) AS count FROM articles WHERE status = 'summarized' AND (${candidatePredicate()})`;
  if (sourceKey) {
    query += " AND source_key = ?";
    values.push(sourceKey);
  }
  try {
    const result = await core.prepare(query).bind(...values).all<{ count: number | string }>();
    if (result.success === false || result.error) return null;
    const count = Number(result.results?.[0]?.count);
    return Number.isFinite(count) && count >= 0 ? Math.floor(count) : null;
  } catch {
    return null;
  }
}

export interface EmbeddingReadiness {
  /** Raw mutable Core provenance gaps, retained for compatibility. */
  missingArticleCount: number;
  /** Current published proof exists; immutable public summary is authoritative. */
  verifiedPublicOnlyArticleCount: number;
  unresolvedArticleCount: number;
  publishedVersionCount: number;
  missingPublishedArtifactCount: number;
  pendingPublishedRepairCount: number;
  failedPublishedRepairCount: number;
}

export async function getEmbeddingReadiness(core = getRuntimeD1Binding("worldcons_core")): Promise<EmbeddingReadiness | null> {
  if (!core) return null;
  try {
    const result = await core.prepare([
      "WITH core_gaps AS (SELECT COUNT(*) AS missingArticleCount,",
      "COALESCE(SUM(CASE WHEN a.summary_json IS NULL AND a.embedding_provider IS NULL AND a.embedding_model IS NULL",
      "AND a.embedding_dimensions IS NULL AND a.embedding_input_hash IS NULL AND a.embedding_generated_at IS NULL",
      "AND (a.review_state IS NULL OR a.review_state NOT IN ('needs_review','needs_triage','closed_private','rejected','blocked'))",
      "AND (a.lifecycle_review_state IS NULL OR a.lifecycle_review_state NOT IN ('needs_review','closed_private'))",
      "AND (a.lifecycle_attention_state IS NULL OR a.lifecycle_attention_state='clear')",
      "AND EXISTS (SELECT 1 FROM article_publications_p3 p",
      "JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id",
      "JOIN article_embedding_artifacts e ON e.article_version_id=v.id AND e.article_id=v.article_id AND e.content_hash=v.content_hash",
      "JOIN published_embedding_repairs_v1 r ON r.article_id=p.article_id AND r.version_id=v.id",
      `WHERE p.article_id=a.id AND (${ELIGIBLE_PUBLISHED_PREDICATE})`,
      "AND e.provider='gemini' AND e.model=? AND e.dimensions=?",
      "AND length(e.input_hash)=64 AND e.input_hash NOT GLOB '*[^0-9a-f]*' AND julianday(e.generated_at) IS NOT NULL",
      "AND julianday(r.verified_at) IS NOT NULL AND r.last_error IS NULL AND r.lease_token IS NULL AND r.next_attempt_at IS NULL)",
      "THEN 1 ELSE 0 END),0) AS verifiedPublicOnlyArticleCount",
      `FROM articles a WHERE a.status = 'summarized' AND (${candidatePredicate()}))`,
      "SELECT core_gaps.*,",
      "(SELECT COUNT(*) FROM article_publications_p3 p WHERE p.state = 'published') AS publishedVersionCount,",
      "(SELECT COUNT(*) FROM article_publications_p3 p",
      "WHERE p.state = 'published' AND NOT EXISTS (",
      "SELECT 1 FROM article_content_versions_p3 v JOIN article_embedding_artifacts e ON e.article_version_id=v.id",
      "WHERE e.article_version_id = v.id AND e.article_id = v.article_id AND e.content_hash = v.content_hash",
      "AND v.id=p.version_id AND v.article_id=p.article_id",
      "AND e.provider = 'gemini' AND e.model = ? AND e.dimensions = ?",
      "AND length(e.input_hash)=64 AND e.input_hash NOT GLOB '*[^0-9a-f]*' AND julianday(e.generated_at) IS NOT NULL)) AS missingPublishedArtifactCount,",
      "(SELECT COUNT(*) FROM published_embedding_repairs_v1 WHERE last_error='embedding.vector_pending') AS pendingPublishedRepairCount,",
      "(SELECT COUNT(*) FROM published_embedding_repairs_v1 WHERE last_error IS NOT NULL AND last_error<>'embedding.vector_pending') AS failedPublishedRepairCount",
      "FROM core_gaps",
    ].join(" ")).bind(DEFAULT_GEMINI_EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, DEFAULT_GEMINI_EMBEDDING_MODEL, EMBEDDING_DIMENSIONS).all<EmbeddingReadiness>();
    if (result.success === false || result.error) return null;
    const row = result.results?.[0];
    if (!row) return null;
    const number = (value: unknown) => {
      const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
      return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
    };
    const missingArticleCount = number(row.missingArticleCount);
    const verifiedPublicOnlyArticleCount = number(row.verifiedPublicOnlyArticleCount);
    const publishedVersionCount = number(row.publishedVersionCount);
    const missingPublishedArtifactCount = number(row.missingPublishedArtifactCount);
    const pendingPublishedRepairCount = number(row.pendingPublishedRepairCount);
    const failedPublishedRepairCount = number(row.failedPublishedRepairCount);
    if (missingArticleCount === null || verifiedPublicOnlyArticleCount === null || publishedVersionCount === null ||
        missingPublishedArtifactCount === null || pendingPublishedRepairCount === null || failedPublishedRepairCount === null ||
        verifiedPublicOnlyArticleCount>missingArticleCount || missingPublishedArtifactCount>publishedVersionCount) return null;
    return { missingArticleCount, verifiedPublicOnlyArticleCount, unresolvedArticleCount:missingArticleCount-verifiedPublicOnlyArticleCount,
      publishedVersionCount, missingPublishedArtifactCount, pendingPublishedRepairCount, failedPublishedRepairCount };
  } catch {
    return null;
  }
}

export function hasIncompleteEmbeddingReadiness(readiness:EmbeddingReadiness):boolean {
  return readiness.unresolvedArticleCount>0 || readiness.missingPublishedArtifactCount>0 ||
    readiness.pendingPublishedRepairCount>0 || readiness.failedPublishedRepairCount>0;
}

export const INCOMPLETE_EMBEDDING_READINESS = "Published embedding recovery remains incomplete.";

/** Completion of this bounded maintenance pass is distinct from completion
 * of a full periodic re-verification rotation. Never promote a deferred or
 * failed repair into success, or hide a real unresolved readiness gap. */
export function classifyEmbeddingBackfillCompletion(
  status:EmbeddingBacklogResult["status"],readiness:EmbeddingReadiness|null,
  stoppedReason:string|undefined,passLimitReached:boolean,
):{status:EmbeddingBacklogResult["status"];stoppedReason?:string;passLimitReached:boolean}{
  if(!readiness)return {status:"unavailable",stoppedReason:"D1 embedding readiness is unavailable.",passLimitReached};
  if(status==="completed"&&hasIncompleteEmbeddingReadiness(readiness))
    return {status:"deferred",stoppedReason:INCOMPLETE_EMBEDDING_READINESS,passLimitReached};
  return {status,...(stoppedReason?{stoppedReason}:{}),passLimitReached};
}
