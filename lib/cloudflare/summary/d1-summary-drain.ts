import type { SummaryJson, ArticleContentType } from "@/lib/db/types";
import type { D1RuntimePreparedStatement } from "@/lib/cloudflare/d1/runtime-binding";
import { getRuntimeD1Binding } from "@/lib/cloudflare/d1/runtime-binding";
import { summarizeArticle } from "@/lib/ai/summarize";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import type { GatewaySummaryConfig } from "@/lib/ai/gateway-summary";
import { createEmbeddingArtifact, type EmbeddingArtifact } from "@/lib/ai/embeddings";
import { prepareSummaryEmbedding, type PublishedEmbeddingBucket } from "@/lib/ingest/published-embedding-repair";
import { tryPersistArticleEmbedding } from "@/lib/ingest/embedding-store";
import { canSummarizeArticle, MIN_PUBLISHABLE_TEXT_LENGTH } from "@/lib/ingest/publishability";
import { orderSummaryCandidatesRoundRobin, isGlobalSummaryBackoff, summaryRetryDelayMs } from "@/lib/ingest/summary-batch";
import { normalizeTagForStorage } from "@/lib/ai/tags";
import { glossaryCoveredTagKeys, tagAliasKey } from "@/lib/glossary/tag-aliases";
import type { GlossaryTerm, TagType } from "@/lib/db/types";
import { classifySummaryError, ARTICLE_ERROR_CLASS, ARTICLE_REVIEW_STATE } from "@/lib/db/article-triage";
import { ARTICLE_LIFECYCLE_SUMMARY_ATTENTION_CODES } from "@/lib/article-lifecycle/compatibility";
import { articleLifecycleService } from "@/lib/article-lifecycle/service";
import { boundedInteger } from "@/lib/utils/numbers";
import { refreshD1TagCountMetrics } from "./d1-tag-count-refresh";
import type { ArticleLifecycleTransitionInput } from "@/lib/article-lifecycle/types";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";

/** Exact snapshot guard for the existing IAM Spanish summary recovery. */
export interface SpainResummarySnapshotGuard {
  contentHash: string;
  summaryHash: string;
  metadataHash: string;
  updatedAt: string;
}

interface SummaryCandidateRow {
  id: string;
  slug: string;
  source_key: string;
  jurisdiction: string;
  institution_name: string;
  content_type: ArticleContentType;
  original_url: string;
  canonical_url: string;
  original_language: string;
  original_title: string | null;
  original_published_at: string | null;
  cleaned_text: string | null;
  summary_json: string | null;
  korean_title?: string | null;
  status: string;
  content_hash?: string | null;
  source_metadata: unknown;
  error_class: string | null;
  error_context: unknown;
  review_state: string | null;
  created_at: string;
  updated_at: string;
  translation_status?: string | null;
  translation_started_at?: string | null;
  translation_provider?: string | null;
  translation_model?: string | null;
  translation_attempt_count?: number | null;
}

/**
 * Bounded retry budget for retryable summary failures. Without a cap a
 * permanently failing provider/article pair is re-attempted every 15 minutes
 * forever. An exhausted row is excluded from automatic selection; an explicit
 * admin targeted retry clears the budget and is the audited recovery path.
 */
export const SUMMARY_RETRY_MAX_ATTEMPTS = 8;
export const SUMMARY_RETRY_EXHAUSTED_CODE = "summary.retry_exhausted";

const SUMMARY_CANDIDATE_COLUMNS = "id,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,original_published_at,cleaned_text,summary_json,korean_title,status,content_hash,source_metadata,error_class,error_context,review_state,created_at,updated_at,translation_status,translation_started_at,translation_provider,translation_model,translation_attempt_count";
const SUMMARY_SUCCESS_WRITE_MAX_ATTEMPTS = 3;

type SummarySuccessWriteFailure =
  | "summary_d1.success_write_cas_conflict"
  | "summary_d1.success_write_stale"
  | "summary_d1.success_write_not_eligible"
  | "summary_d1.success_write_transient";

function summaryWriteError(code: SummarySuccessWriteFailure): Error {
  return new Error(code);
}

function changes(result: { meta?: Record<string, unknown> }): number | null {
  const value = result.meta?.changes;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function readSummaryCandidate(core: ReturnType<typeof d1>, articleId: string): Promise<SummaryCandidateRow | null> {
  const rows = ensureSuccess(await core.prepare(
    `SELECT ${SUMMARY_CANDIDATE_COLUMNS} FROM articles WHERE id=? LIMIT 1`,
  ).bind(articleId).all<SummaryCandidateRow>());
  return rows[0] ?? null;
}

function durableSummary(row: SummaryCandidateRow | null): SummaryJson | null {
  if (!row || row.status !== "summarized" || typeof row.korean_title !== "string" || !row.korean_title.trim()) return null;
  const translationReady = row.original_language.trim().toLowerCase() === "ko"
    ? row.translation_status === "translated" || row.translation_status === "not_required"
    : row.translation_status === "translated";
  if (!translationReady || typeof row.summary_json !== "string" || !row.summary_json.trim()) return null;
  try {
    const parsed = JSON.parse(row.summary_json) as SummaryJson;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function classifySuccessWriteConflict(
  current: SummaryCandidateRow | null,
  expected: { contentHash: string | null; claimedStatus: string; claimUpdatedAt: string },
): SummarySuccessWriteFailure {
  if (!current) return "summary_d1.success_write_not_eligible";
  if ((current.content_hash ?? null) !== expected.contentHash) return "summary_d1.success_write_stale";
  if (current.status === expected.claimedStatus && current.updated_at === expected.claimUpdatedAt) {
    return "summary_d1.success_write_transient";
  }
  const sourceMetadata = normalizeSourceMetadata(current.source_metadata);
  const collection = sourceCollection(sourceMetadata);
  const resummaryEligible = current.status === "summarized"
    && typeof current.cleaned_text === "string"
    && current.cleaned_text.trim().length >= MIN_PUBLISHABLE_TEXT_LENGTH
    && collection.publishable === true;
  if (!canSummarizeArticle({ ...current, source_metadata: sourceMetadata }) && !resummaryEligible) {
    return "summary_d1.success_write_not_eligible";
  }
  return "summary_d1.success_write_cas_conflict";
}

function ensureSuccess<T>(result: { success?: boolean; error?: string | null; results?: T[] }) {
  if (result.success === false || result.error) throw new Error("summary_d1.query_failed");
  return result.results ?? [];
}

function statementRun(statement: D1RuntimePreparedStatement) {
  if (!statement.run) throw new Error("summary_d1.write_unavailable");
  return statement.run();
}

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return value && typeof value === "object" ? value as Record<string, unknown> : {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function normalizeSourceMetadata(value: unknown) {
  const source = parseJson(value);
  if (Object.keys(parseJson(source.collection)).length > 0) return source;
  const nestedCase = parseJson(source.case);
  const nestedCollection = parseJson(nestedCase.collection);
  if (Object.keys(nestedCollection).length === 0) return source;
  return { ...nestedCase, ...source, collection: nestedCollection };
}

function sourceCollection(value: unknown) {
  const source = normalizeSourceMetadata(value);
  return parseJson(source.collection);
}

function ingestionRunIdFromSourceMetadata(value: unknown) {
  const id = sourceCollection(value).diagnosticsId;
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)
    ? id
    : undefined;
}

function staleMinutes() {
  const parsed = Number(process.env.STALE_SUMMARIZING_MINUTES ?? 30);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
}

function d1(core = getRuntimeD1Binding("worldcons_core")) {
  if (!core) throw new Error("summary_d1.core_binding_missing");
  return core;
}

function transitionKey(articleId: string, operation: string, revision: number) {
  return `summary:${operation}:${articleId}:${revision}`;
}

async function lifecycle(articleId: string, input: Omit<ArticleLifecycleTransitionInput, "articleId" | "expectedRevision" | "idempotencyKey" | "actorType" | "actorId">) {
  let lastFailure = "unavailable";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = await articleLifecycleService.get(articleId);
    if (!current.ok) {
      lastFailure = `read:${current.error.code}`;
      if (current.error.retryable) continue;
      throw new Error(`summary_lifecycle_${lastFailure}`);
    }
    // Backfill-staged articles created before the translation/publication split can
    // legitimately have no P2 lifecycle axes yet. Summary work is only selected
    // for source-text-ready rows, so hydrate the missing axes on first transition
    // instead of attempting an incomplete processing-only transition.
    const hydratedInput = {
      ...input,
      ...(current.data.collectionState === null && input.collectionState === undefined
        ? { collectionState: "source_text_ready" as const }
        : {}),
      ...(current.data.processingState === null && input.processingState === undefined
        ? { processingState: "ready" as const }
        : {}),
      ...(current.data.reviewState === null && input.reviewState === undefined
        ? { reviewState: "unreviewed" as const }
        : {}),
    };
    const result = await articleLifecycleService.transition({
      ...hydratedInput,
      articleId,
      expectedRevision: current.data.revision,
      idempotencyKey: transitionKey(articleId, input.reasonCode, current.data.revision),
      actorType: "summary_worker",
      actorId: "m8-summary-drain",
    });
    if (result.ok) return result.data;
    lastFailure = `transition:${result.error.code}`;
    if (!result.error.retryable) throw new Error(`summary_lifecycle_${lastFailure}`);
  }
  throw new Error(`summary_lifecycle_${lastFailure}`);
}

async function recoverStaleSummarizing(options: { limit: number; sourceKey?: string }, now = Date.now()) {
  const core = d1();
  const cutoff = new Date(now - staleMinutes() * 60_000).toISOString();
  const sourceFilter = options.sourceKey ? " AND source_key = ?" : "";
  const rows = ensureSuccess(await core.prepare(
    `SELECT id FROM articles WHERE status='summarizing' AND updated_at < ?${sourceFilter} ORDER BY updated_at ASC, id ASC LIMIT ?`,
  ).bind(...(options.sourceKey ? [cutoff, options.sourceKey, options.limit] : [cutoff, options.limit])).all<{ id: string }>()).map((row) => row.id);
  if (rows.length === 0) return { mode: "database" as const, recoveredCount: 0, cutoff };
  const nowIso = new Date(now).toISOString();
  const statements = rows.map((id) => core.prepare(
    "UPDATE articles SET status='failed_summary',translation_status='pending',translation_error_code='job.stale_running',translation_error_summary=?,translation_next_attempt_at=?, error_metadata=?, error_class=?, error_context=?, review_state=?, updated_at=? WHERE id=? AND status='summarizing' AND updated_at < ?",
  ).bind(
    `Stale translation/enrichment state recovered after ${staleMinutes()} minutes.`,
    nowIso,
    JSON.stringify({ message: `Stale summarizing state recovered after ${staleMinutes()} minutes.` }),
    ARTICLE_ERROR_CLASS.JOB_STALE_RUNNING,
    JSON.stringify({ message: `Stale summarizing state recovered after ${staleMinutes()} minutes.` }),
    ARTICLE_REVIEW_STATE.NEEDS_TRIAGE,
    nowIso,
    id,
    cutoff,
  ));
  const results = core.batch ? await core.batch(statements) : await Promise.all(statements.map(statementRun));
  if (Array.isArray(results) && results.some((result) => result.success === false || result.error)) throw new Error("summary_d1.recovery_write_failed");
  for (const id of rows) {
    await lifecycle(id, {
      source: "summary.recovery",
      reasonCode: "legacy.summary.stale_recovered",
      processingState: "ready",
      reviewState: "needs_review",
      attention: { operation: "raise", code: "job.stale_running", retryable: true, severity: "high", source: "processing" },
    });
  }
  return { mode: "database" as const, recoveredCount: rows.length, cutoff };
}

async function selectCandidates(options: { limit: number; sourceKey?: string; fetchLimit: number }) {
  const sourceFilter = options.sourceKey ? " AND source_key = ?" : "";
  const rows = ensureSuccess(await d1().prepare(
    `SELECT ${SUMMARY_CANDIDATE_COLUMNS} FROM articles WHERE status IN ('cleaned','failed_summary') AND summarized_at IS NULL AND translation_status IN ('pending','failed') AND COALESCE(error_class,'') NOT IN ('summary_gateway.legal_evidence_review_required','${SUMMARY_RETRY_EXHAUSTED_CODE}') AND (translation_next_attempt_at IS NULL OR translation_next_attempt_at<=?) AND json_valid(source_metadata) AND COALESCE(json_extract(source_metadata,'$.collection.publishable'),json_extract(source_metadata,'$.case.collection.publishable'))=1${sourceFilter} ORDER BY CASE WHEN COALESCE(json_extract(source_metadata,'$.catalog.sourceOnly'),0)=1 THEN 1 ELSE 0 END ASC,created_at ASC,id ASC LIMIT ?`,
  ).bind(...(options.sourceKey ? [new Date().toISOString(), options.sourceKey, options.fetchLimit] : [new Date().toISOString(), options.fetchLimit])).all<SummaryCandidateRow>());
  return orderSummaryCandidatesRoundRobin(rows);
}

async function syncTags(articleId: string, summary: SummaryJson, originalPublishedAt: string | null, replace = true) {
  const core = d1();
  const inputs = [
    ...summary.entities.map((entity) => ({ name: entity.name, normalizedName: entity.normalizedName, type: entity.type })),
    ...summary.tags.map((name) => ({ name, normalizedName: name, type: "topic" as const })),
  ];
  const seen = new Set<string>();
  const unique = inputs.map((input) => normalizeTagForStorage(input.name, input.normalizedName, input.type)).filter((tag) => {
    if (seen.has(tag.slug)) return false;
    seen.add(tag.slug);
    return true;
  });
  const now = new Date().toISOString();
  const desiredIds: string[] = [];
  // Shared labels are created once. A translation may attach an existing tag,
  // but must not rename it across every linked article without a reviewed
  // metadata change and corresponding Search invalidation. Count/date metrics
  // are refreshed separately by refreshD1TagCountMetrics.
  for (const tag of unique) {
    const result = await core.prepare(
      "INSERT INTO tags (id,slug,name,normalized_name,type,article_count,latest_article_at,created_at,updated_at) VALUES (?,?,?,?,?,0,?,?,?) ON CONFLICT(slug) DO UPDATE SET id=tags.id RETURNING id",
    ).bind(crypto.randomUUID(), tag.slug, tag.name, tag.normalizedName, tag.type, originalPublishedAt, now, now).all<{ id: string }>();
    desiredIds.push(...ensureSuccess(result).map((row) => row.id));
  }
  const statements = desiredIds.map((tagId) => core.prepare(
    "INSERT INTO article_tags (article_id,tag_id,confidence,created_at) VALUES (?,?,0.8,?) ON CONFLICT(article_id,tag_id) DO UPDATE SET confidence=excluded.confidence",
  ).bind(articleId, tagId, now));
  if (replace) {
    const exclusion = desiredIds.length ? `AND tag_id NOT IN (${desiredIds.map(() => "?").join(",")})` : "";
    statements.push(core.prepare(`DELETE FROM article_tags WHERE article_id=? ${exclusion}`).bind(articleId, ...desiredIds));
  }
  if (statements.length) {
    if (!core.batch) throw new Error("summary_d1.batch_unavailable");
    const results = await core.batch(statements);
    if (results.some((result) => result.success === false || result.error)) throw new Error("summary_d1.tag_write_failed");
  }
  return { upsertedTags: desiredIds.length };
}

export async function runD1SyncSummaryTags(
  articleId: string,
  summary: SummaryJson,
  originalPublishedAt?: string | null,
  options: { replace?: boolean } = {},
) {
  return syncTags(articleId, summary, originalPublishedAt ?? null, options.replace !== false);
}

async function refreshTagCounts() {
  const core = d1();
  const updatedTags = await refreshD1TagCountMetrics(core);
  const minCount = boundedInteger(process.env.GLOSSARY_CANDIDATE_MIN_COUNT, 5, { min: 1, max: 1000 });
  const limit = boundedInteger(process.env.GLOSSARY_CANDIDATE_LIMIT, 50, { min: 1, max: 500 });
  const [termsResult, existingResult, tagsResult] = await Promise.all([
    core.prepare("SELECT slug,term,korean_term,related_tags FROM glossary_terms").all<{ slug: string; term: string; korean_term: string | null; related_tags: string | null }>(),
    core.prepare("SELECT tag_slug,status FROM glossary_candidates").all<{ tag_slug: string; status: string }>(),
    core.prepare("SELECT id,slug,name,type,article_count FROM tags WHERE article_count>=? ORDER BY article_count DESC LIMIT ?").bind(minCount, limit * 4).all<{ id: string; slug: string; name: string; type: string; article_count: number }>(),
  ]);
  const terms: GlossaryTerm[] = ensureSuccess(termsResult).map((term) => ({
    slug: term.slug,
    term: term.term,
    koreanTerm: term.korean_term,
    definition: "",
    relatedTags: (() => { try { const parsed: unknown = JSON.parse(term.related_tags ?? "[]"); return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : []; } catch { return []; } })(),
  }));
  const covered = glossaryCoveredTagKeys(terms);
  const terminal = new Set(ensureSuccess(existingResult).filter((row) => row.status === "approved" || row.status === "ignored").map((row) => row.tag_slug));
  const candidateTags = ensureSuccess(tagsResult);
  const candidateTypes = new Set<TagType>(["article", "right", "topic", "doctrine", "procedure", "law", "case_type"]);
  const seen = new Set<string>();
  const candidates = [] as Array<{ slug: string; name: string; type: string; count: number; languages: string[] }>;
  for (const tag of candidateTags) {
    if (!candidateTypes.has(tag.type as TagType) || terminal.has(tag.slug) || covered.has(tagAliasKey(tag.name)) || seen.has(tagAliasKey(tag.name))) continue;
    const languagesResult = await core.prepare(
      "SELECT a.original_language,COUNT(*) AS count FROM article_tags at JOIN articles a ON a.id=at.article_id WHERE at.tag_id=? GROUP BY a.original_language ORDER BY count DESC LIMIT 30",
    ).bind(tag.id).all<{ original_language: string; count: number }>();
    candidates.push({ slug: tag.slug, name: tag.name, type: tag.type, count: tag.article_count, languages: ensureSuccess(languagesResult).map((row) => row.original_language) });
    seen.add(tagAliasKey(tag.name));
    if (candidates.length >= limit) break;
  }
  if (candidates.length > 0) {
    const now = new Date().toISOString();
    const statements = candidates.map((candidate) => {
      const suggestedSlug = normalizeTagForStorage(candidate.name).slug;
      return core.prepare(
        "INSERT INTO glossary_candidates (id,tag_slug,tag_name,tag_type,article_count,suggested_slug,source_languages,status,generated_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,'pending',?,?,?) ON CONFLICT(tag_slug) DO UPDATE SET tag_name=excluded.tag_name,tag_type=excluded.tag_type,article_count=excluded.article_count,suggested_slug=excluded.suggested_slug,source_languages=excluded.source_languages,generated_at=excluded.generated_at,updated_at=excluded.updated_at WHERE glossary_candidates.status='pending'",
      ).bind(crypto.randomUUID(), candidate.slug, candidate.name, candidate.type, candidate.count, suggestedSlug, JSON.stringify(candidate.languages), now, now, now);
    });
    if (!core.batch) throw new Error("summary_d1.batch_unavailable");
    const writes = await core.batch(statements);
    if (writes.some((write) => write.success === false || write.error)) throw new Error("summary_d1.glossary_candidate_write_failed");
  }
  return { refreshed: true, updatedTags, glossaryCandidates: candidates.length };
}

export async function runD1RefreshTagCounts() {
  return refreshTagCounts();
}

export async function runD1SummarizeArticle(input: {
  articleId?: string;
  slug?: string;
  /** Ingest replays must not force a second LLM request; admin retries may. */
  source?: "ingest" | "admin";
  expectedSpainResummary?: SpainResummarySnapshotGuard;
  expectedFranceAuditRetry?: SpainResummarySnapshotGuard;
  expectedGermanTerminologyRetry?: SpainResummarySnapshotGuard;
  apiKeys: string[];
  model?: string;
  gateway?: GatewaySummaryConfig;
  summarize?: typeof summarizeArticle;
  createEmbedding?: typeof createEmbeddingArtifact;
  embeddingBucket?: PublishedEmbeddingBucket;
}) {
  const articleId = input.articleId?.trim();
  const slug = input.slug?.trim();
  if (!articleId && !slug) throw new Error("summary_d1.article_identifier_required");
  const core = d1();
  const where = articleId ? "id = ?" : "slug = ?";
  const value = articleId ?? slug!;
  const rows = ensureSuccess(await core.prepare(
    `SELECT ${SUMMARY_CANDIDATE_COLUMNS} FROM articles WHERE ${where} LIMIT 1`,
  ).bind(value).all<SummaryCandidateRow>());
  let row = rows[0];
  if (!row) throw new Error("summary_d1.article_not_found");
  if (input.expectedSpainResummary) {
    const expected = input.expectedSpainResummary;
    if (input.source !== "admin" || !input.gateway ||
        row.source_key !== "es-tribunal-constitucional" || row.status !== "summarized" ||
        row.content_hash !== expected.contentHash || row.updated_at !== expected.updatedAt ||
        await sha256Canonical(row.summary_json) !== expected.summaryHash ||
        await sha256Canonical(row.source_metadata) !== expected.metadataHash) {
      throw new Error("summary_d1.spain_resummary_snapshot_changed");
    }
  }
  if (input.expectedGermanTerminologyRetry) {
    const expected = input.expectedGermanTerminologyRetry;
    const error = normalizeSourceMetadata(row.error_context);
    if (input.source !== "admin" || !input.gateway || input.expectedFranceAuditRetry || input.expectedSpainResummary ||
        row.source_key !== "de-bverfg" || row.status !== "failed_summary" ||
        row.translation_status !== "failed" || row.review_state !== "needs_triage" ||
        row.error_class !== "summary_gateway.legal_evidence_review_required" ||
        error.message !== "summary_gateway.legal_evidence_review_required:unreliable_legal_terminology" ||
        row.summary_json != null || row.content_hash !== expected.contentHash || row.updated_at !== expected.updatedAt ||
        await sha256Canonical(row.summary_json) !== expected.summaryHash ||
        await sha256Canonical(row.source_metadata) !== expected.metadataHash) {
      throw new Error("summary_d1.german_terminology_snapshot_changed");
    }
  }
  if (input.expectedFranceAuditRetry) {
    const expected = input.expectedFranceAuditRetry;
    const error = normalizeSourceMetadata(row.error_context);
    if (input.source !== "admin" || !input.gateway ||
        row.source_key !== "fr-conseil-constitutionnel" || row.status !== "failed_summary" ||
        row.translation_status !== "failed" || row.review_state !== "needs_triage" ||
        row.error_class !== "summary_gateway.legal_evidence_review_required" ||
        error.message !== "summary_gateway.legal_evidence_review_required:unsubstantiated_child_claim" ||
        row.summary_json != null || row.content_hash !== expected.contentHash || row.updated_at !== expected.updatedAt ||
        await sha256Canonical(row.summary_json) !== expected.summaryHash ||
        await sha256Canonical(row.source_metadata) !== expected.metadataHash) {
      throw new Error("summary_d1.france_audit_retry_snapshot_changed");
    }
  }
  // An explicit operator (admin) retry is the audited recovery path for an
  // exhausted automatic retry budget. It clears only the retry bookkeeping; the
  // provider call, legal-evidence gate and publication gates still run.
  if (input.source === "admin" && row.error_class === SUMMARY_RETRY_EXHAUSTED_CODE) {
    const resetAt = new Date().toISOString();
    const reset = await statementRun(core.prepare(
      "UPDATE articles SET translation_attempt_count=0,translation_status='pending',translation_error_code=NULL,translation_error_summary=NULL,translation_next_attempt_at=NULL,error_metadata=NULL,error_class=NULL,error_context=NULL,updated_at=? WHERE id=? AND updated_at=?",
    ).bind(resetAt, row.id, row.updated_at));
    if (reset.success === false || reset.error || changes(reset) !== 1) throw new Error("summary_d1.retry_reset_conflict");
    const refreshed = await readSummaryCandidate(core, row.id);
    if (!refreshed) throw new Error("summary_d1.article_not_found");
    row = refreshed;
  }
  if (input.source === "ingest" && row.status === "summarized" && durableSummary(row)) {
    return {
      mode: "database" as const, articleId: row.id, slug: row.slug,
      result: { status: "skipped" as const, reason: "Article already has a valid durable summary." },
      ingestionRunSummaryCounts: {}, tagRefresh: undefined,
    };
  }
  const keys = input.apiKeys.map((key) => key.trim()).filter(Boolean);
  if (keys.length === 0 && !input.gateway) throw new Error("summary_d1.api_key_missing");
  const result = await summarizeCandidate(row, {
    apiKeys: keys,
    model: input.model,
    gateway: input.gateway,
    summarize: input.summarize,
    createEmbedding: input.createEmbedding,
    embeddingBucket: input.embeddingBucket,
  });
  if (result.status === "failed") throw new Error(result.errorMessage);
  const runId = ingestionRunIdFromSourceMetadata(row.source_metadata);
  const ingestionRunSummaryCounts = runId ? await syncIngestionRunCounts([runId]) : {};
  const tagRefresh = result.status === "summarized" ? await refreshTagCounts() : undefined;
  return { mode: "database" as const, articleId: row.id, slug: row.slug, result, ingestionRunSummaryCounts, tagRefresh };
}

async function syncIngestionRunCounts(runIds: Iterable<string>) {
  const core = d1();
  const ingest = getRuntimeD1Binding("worldcons_ingest");
  if (!ingest) throw new Error("summary_d1.ingest_binding_missing");
  const counts: Record<string, number> = {};
  for (const id of new Set(runIds)) {
    const countResult = ensureSuccess(await core.prepare(
      "SELECT COUNT(*) AS count FROM articles WHERE status='summarized' AND json_valid(source_metadata) AND json_extract(source_metadata,'$.collection.diagnosticsId')=?",
    ).bind(id).all<{ count: number }>());
    const count = Number(countResult[0]?.count ?? 0);
    const update = await statementRun(ingest.prepare("UPDATE ingestion_runs SET summarized_count=? WHERE id=?").bind(count, id));
    if (update.success === false || update.error || Number(update.meta?.changes ?? 0) !== 1) throw new Error("summary_d1.ingestion_run_sync_failed");
    counts[id] = count;
  }
  return counts;
}

interface SummaryWriteClaim {
  claimedStatus: string;
  claimUpdatedAt: string;
  contentHash: string | null;
}

type SummaryClaimResult =
  | { kind: "owned"; claim: SummaryWriteClaim }
  | { kind: "already_summarized"; row: SummaryCandidateRow; summary: SummaryJson };

async function claimSummaryWrite(core: ReturnType<typeof d1>, row: SummaryCandidateRow, forceAllowed: boolean): Promise<SummaryClaimResult> {
  const claimUpdatedAt = new Date().toISOString();
  let started;
  try {
    started = await statementRun(core.prepare(
      "UPDATE articles SET status=CASE WHEN ? THEN status ELSE 'summarizing' END,translation_status=CASE WHEN ? THEN translation_status ELSE 'running' END,translation_started_at=CASE WHEN ? THEN translation_started_at ELSE ? END,translation_attempt_count=translation_attempt_count+CASE WHEN ? THEN 0 ELSE 1 END,translation_error_code=NULL,translation_error_summary=NULL,translation_next_attempt_at=NULL,error_metadata=NULL,error_class=NULL,error_context=NULL,updated_at=? WHERE id=? AND status=? AND updated_at=? AND content_hash IS ? AND summary_json IS ?",
    ).bind(
      forceAllowed ? 1 : 0,
      forceAllowed ? 1 : 0,
      forceAllowed ? 1 : 0,
      claimUpdatedAt,
      forceAllowed ? 1 : 0,
      claimUpdatedAt,
      row.id,
      row.status,
      row.updated_at,
      row.content_hash ?? null,
      row.summary_json,
    ));
  } catch {
    throw new Error("summary_d1.start_write_transient");
  }
  if (started.success === false || started.error) throw new Error("summary_d1.start_write_transient");
  const claimedStatus = forceAllowed ? row.status : "summarizing";
  if (changes(started) === 1) {
    return { kind: "owned", claim: { claimedStatus, claimUpdatedAt, contentHash: row.content_hash ?? null } };
  }

  // D1 may return an ambiguous/missing change count, and a competing writer may
  // have completed between our initial read and claim. Re-read before deciding:
  // never launch another provider call or overwrite a valid existing summary.
  let current: SummaryCandidateRow | null;
  try {
    current = await readSummaryCandidate(core, row.id);
  } catch {
    throw new Error("summary_d1.start_write_transient");
  }
  const existing = durableSummary(current);
  if (current && existing && (current.content_hash ?? null) === (row.content_hash ?? null)) {
    return { kind: "already_summarized", row: current, summary: existing };
  }
  if (current && current.status === claimedStatus && current.updated_at === claimUpdatedAt
    && (current.content_hash ?? null) === (row.content_hash ?? null)) {
    return { kind: "owned", claim: { claimedStatus, claimUpdatedAt, contentHash: row.content_hash ?? null } };
  }
  if (!current) throw new Error("summary_d1.start_write_not_eligible");
  if ((current.content_hash ?? null) !== (row.content_hash ?? null)) throw new Error("summary_d1.start_write_stale");
  const currentMetadata = normalizeSourceMetadata(current.source_metadata);
  const currentCollection = sourceCollection(currentMetadata);
  const resummaryEligible = current.status === "summarized"
    && typeof current.cleaned_text === "string"
    && current.cleaned_text.trim().length >= MIN_PUBLISHABLE_TEXT_LENGTH
    && currentCollection.publishable === true;
  if (!canSummarizeArticle({ ...current, source_metadata: currentMetadata }) && !resummaryEligible && current.status !== "summarizing") {
    throw new Error("summary_d1.start_write_not_eligible");
  }
  throw new Error("summary_d1.start_write_cas_conflict");
}

type SummarySuccessWriteResult =
  | { disposition: "written"; row: SummaryCandidateRow | null; summary: SummaryJson }
  | { disposition: "already_summarized"; row: SummaryCandidateRow; summary: SummaryJson };

async function persistSummarySuccess(
  core: ReturnType<typeof d1>,
  row: SummaryCandidateRow,
  claim: SummaryWriteClaim,
  summary: SummaryJson,
  provider: string,
  model: string | null,
  embedding?: EmbeddingArtifact | null,
): Promise<SummarySuccessWriteResult> {
  const serializedSummary = JSON.stringify(summary);
  const now = new Date().toISOString();
  let lastFailure: SummarySuccessWriteFailure = "summary_d1.success_write_transient";
  for (let attempt = 0; attempt < SUMMARY_SUCCESS_WRITE_MAX_ATTEMPTS; attempt += 1) {
    let saved: Awaited<ReturnType<typeof statementRun>> | null = null;
    let storageFailed = false;
    try {
      saved = await statementRun(core.prepare(
        "UPDATE articles SET status='summarized',translation_status=CASE WHEN lower(COALESCE(original_language,''))='ko' THEN 'not_required' ELSE 'translated' END,translated_at=?,translation_provider=?,translation_model=?,translation_error_code=NULL,translation_error_summary=NULL,translation_next_attempt_at=NULL,translation_attempt_count=0,summarized_at=?,summary_json=?,korean_title=?,error_metadata=NULL,error_class=NULL,error_context=NULL,review_state=?,embedding_provider=?,embedding_model=?,embedding_dimensions=?,embedding_input_hash=?,embedding_generated_at=?,updated_at=? WHERE id=? AND status=? AND updated_at=? AND content_hash IS ?",
      ).bind(
        now,
        provider,
        model,
        now,
        serializedSummary,
        summary.koreanTitle,
        ARTICLE_REVIEW_STATE.SUMMARIZED,
        embedding?.provider ?? null, embedding?.model ?? null, embedding?.dimensions ?? null,
        embedding?.inputHash ?? null, embedding?.generatedAt ?? null,
        now,
        row.id,
        claim.claimedStatus,
        claim.claimUpdatedAt,
        claim.contentHash,
      ));
      storageFailed = saved.success === false || Boolean(saved.error);
      if (!storageFailed && changes(saved) === 1) {
        return { disposition: "written", row: null, summary };
      }
    } catch {
      storageFailed = true;
    }

    let current: SummaryCandidateRow | null = null;
    try {
      current = await readSummaryCandidate(core, row.id);
    } catch {
      storageFailed = true;
    }
    const existing = durableSummary(current);
    if (current && existing && (current.content_hash ?? null) === claim.contentHash) {
      return { disposition: "already_summarized", row: current, summary: existing };
    }
    lastFailure = storageFailed
      ? "summary_d1.success_write_transient"
      : classifySuccessWriteConflict(current, claim);
    if (lastFailure !== "summary_d1.success_write_transient" || attempt + 1 >= SUMMARY_SUCCESS_WRITE_MAX_ATTEMPTS) {
      throw summaryWriteError(lastFailure);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
  }
  throw summaryWriteError(lastFailure);
}

async function summarizeCandidate(row: SummaryCandidateRow, options: { apiKeys: string[]; model?: string; gateway?: GatewaySummaryConfig; summarize?: typeof summarizeArticle; createEmbedding?: typeof createEmbeddingArtifact; embeddingBucket?: PublishedEmbeddingBucket }) {
  const sourceMetadata = normalizeSourceMetadata(row.source_metadata);
  if (sourceMetadata.neurisPromotion) return { status: "skipped" as const, reason: "NeuRIS requires scoped AI approval." };
  const collection = sourceCollection(sourceMetadata);
  const forceAllowed = row.status === "summarized"
    && typeof row.cleaned_text === "string"
    && row.cleaned_text.trim().length >= MIN_PUBLISHABLE_TEXT_LENGTH
    && collection.publishable === true;
  if (!canSummarizeArticle({ ...row, source_metadata: sourceMetadata }) && !forceAllowed) {
    // A targeted staged call can arrive after the legacy drain has already
    // claimed the same article. That is live ownership contention, not a
    // permanent policy failure: use the same retryable CAS signal emitted when
    // the competing claim lands between our initial read and conditional write.
    if (row.status === "summarizing" && row.translation_status === "running") {
      throw new Error("summary_d1.start_write_cas_conflict");
    }
    return { status: "skipped" as const, reason: "Article is not eligible for summarization." };
  }
  const core = d1();
  const claimed = await claimSummaryWrite(core, row, forceAllowed);
  if (claimed.kind === "already_summarized") {
    await lifecycle(row.id, {
      source: "summary.generate",
      reasonCode: "legacy.summary.completed",
      collectionState: "source_text_ready",
      processingState: "complete",
      attention: { operation: "clear", resolvesCodes: [...ARTICLE_LIFECYCLE_SUMMARY_ATTENTION_CODES] },
    });
    const tagResult = await syncTags(row.id, claimed.summary, claimed.row.original_published_at);
    return {
      status: "summarized" as const,
      summary: claimed.summary,
      provider: claimed.row.translation_provider ?? "existing",
      model: claimed.row.translation_model ?? null,
      tagResult,
      writeDisposition: "already_summarized" as const,
    };
  }
  await lifecycle(row.id, {
    source: forceAllowed ? "summary.resummary" : "summary.generate",
    reasonCode: forceAllowed ? "legacy.summary.resummary_started" : "legacy.summary.started",
    processingState: "running",
  });
  const summarize = options.summarize ?? summarizeArticle;
  let summary: SummaryJson;
  let embedding;
  try {
    summary = await summarize({
      sourceKey: row.source_key,
      jurisdiction: row.jurisdiction,
      institutionName: row.institution_name,
      contentType: row.content_type,
      originalUrl: row.original_url,
      canonicalUrl: row.canonical_url,
      originalLanguage: row.original_language,
      originalTitle: row.original_title ?? undefined,
      originalPublishedAt: row.original_published_at ?? undefined,
      cleanedText: row.cleaned_text ?? undefined,
      metadata: sourceMetadata,
    }, options.gateway
      ? { gateway: options.gateway, allowProviderFallback: false }
      : { provider: "gemini", model: options.model, providerApiKeys: { gemini: options.apiKeys }, allowProviderFallback: true });
    if (options.gateway) {
      const audit = auditLegalEvidence({
        sourceKey: row.source_key,
        originalTitle: row.original_title,
        cleanedText: row.cleaned_text,
      }, summary);
      // Hold risky Gateway output before durable summary/publication writes.
      // Only safe finding codes enter failure metadata, never raw text.
      if (audit.status !== "pass") {
        throw new Error("summary_gateway.legal_evidence_review_required:"
          + audit.findings.map(f => f.code).join(","));
      }
    }
    const createEmbedding = options.createEmbedding ?? createEmbeddingArtifact;
    embedding = options.embeddingBucket
      ? await prepareSummaryEmbedding({ core, bucket: options.embeddingBucket,
        generate: s => createEmbedding(s, { apiKeys: options.apiKeys, provider: "gemini", signal: AbortSignal.timeout(25000) }),
      }, row.id, summary).catch(() => null)
      : await createEmbedding(summary, { apiKeys: options.apiKeys, provider: "gemini" }).catch(() => null);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const retryable = isGlobalSummaryBackoff(message)
      || /timeout|temporar| 5\d\d\b/i.test(message)
      || /^summary_gateway\.(?:empty_response|request_failed(?:$| (?:408|429|5\d\d)\b))/.test(message);
    const errorClass = message.startsWith("summary_gateway.legal_evidence_review_required:")
      ? "summary_gateway.legal_evidence_review_required"
      : classifySummaryError(message, retryable);
    const errorMetadata = { message, retryable, requestedProvider: options.gateway ? "cloudflare-ai-gateway" : "gemini", requestedModel: options.gateway ? `dynamic/${options.gateway.route}` : options.model ?? null };
    const attemptsUsed = (Number(row.translation_attempt_count) || 0) + (forceAllowed ? 0 : 1);
    const budgetExhausted = !forceAllowed && retryable && attemptsUsed >= SUMMARY_RETRY_MAX_ATTEMPTS;
    const effectiveRetryable = retryable && !budgetExhausted;
    const effectiveErrorClass = budgetExhausted ? SUMMARY_RETRY_EXHAUSTED_CODE : errorClass;
    const effectiveMetadata = budgetExhausted
      ? { ...errorMetadata, retryable: false, attempts: attemptsUsed, retryBudget: SUMMARY_RETRY_MAX_ATTEMPTS, exhausted: true }
      : { ...errorMetadata, attempts: attemptsUsed, retryBudget: SUMMARY_RETRY_MAX_ATTEMPTS };
    const status = forceAllowed || effectiveRetryable ? row.status : "failed_summary";
    const now = new Date().toISOString();
    const translationStatus = forceAllowed ? row.translation_status ?? "translated" : effectiveRetryable ? "pending" : "failed";
    const nextAttemptAt = effectiveRetryable ? new Date(Date.now() + 15 * 60_000).toISOString() : null;
    const saved = await statementRun(core.prepare(
      "UPDATE articles SET status=?,translation_status=?,translation_error_code=?,translation_error_summary=?,translation_next_attempt_at=?,error_metadata=?,error_class=?,error_context=?,review_state=?,updated_at=? WHERE id=? AND status=? AND updated_at=? AND content_hash IS ?",
    ).bind(status, translationStatus, effectiveErrorClass, message.slice(0,500), nextAttemptAt, JSON.stringify(effectiveMetadata), effectiveErrorClass, JSON.stringify(effectiveMetadata), effectiveRetryable ? ARTICLE_REVIEW_STATE.RETRY_LATER : ARTICLE_REVIEW_STATE.NEEDS_TRIAGE, now, row.id, claimed.claim.claimedStatus, claimed.claim.claimUpdatedAt, claimed.claim.contentHash));
    if (saved.success === false || saved.error) throw new Error("summary_d1.failure_write_failed");
    if (changes(saved) !== 1) {
      const current = await readSummaryCandidate(core, row.id);
      const existing = durableSummary(current);
      if (current && existing && (current.content_hash ?? null) === claimed.claim.contentHash) {
        await lifecycle(row.id, {
          source: "summary.generate",
          reasonCode: "legacy.summary.completed",
          collectionState: "source_text_ready",
          processingState: "complete",
          attention: { operation: "clear", resolvesCodes: [...ARTICLE_LIFECYCLE_SUMMARY_ATTENTION_CODES] },
        });
        const tagResult = await syncTags(row.id, existing, current.original_published_at);
        return { status: "summarized" as const, summary: existing, provider: current.translation_provider ?? "existing", model: current.translation_model ?? null, tagResult, writeDisposition: "already_summarized" as const };
      }
      throw new Error("summary_d1.failure_write_cas_conflict");
    }
    await lifecycle(row.id, {
      source: forceAllowed ? "summary.resummary" : "summary.generate",
      reasonCode: "legacy.summary.failed",
      processingState: forceAllowed ? "complete" : "ready",
      ...(effectiveRetryable ? {} : { reviewState: "needs_review" as const }),
      attention: { operation: "raise", code: effectiveErrorClass, retryable: effectiveRetryable, severity: "high", source: "processing" },
    });
    return { status: "failed" as const, errorMessage: message, retryable: effectiveRetryable };
  }
  const provider = summary.aiMetadata?.provider ?? "gemini";
  const model = summary.aiMetadata?.model ?? options.model ?? null;
  // Bind private provenance to the summary CAS. Only the publication repair
  // may promote these archived bytes after current-version vector readback.
  const persisted = await persistSummarySuccess(core, row, claimed.claim, summary, provider, model,
    options.embeddingBucket ? embedding : null);
  if (!options.embeddingBucket && persisted.disposition === "written") await tryPersistArticleEmbedding(row.id, embedding);
  await lifecycle(row.id, {
    source: forceAllowed ? "summary.resummary" : "summary.generate",
    reasonCode: forceAllowed ? "legacy.summary.resummary_completed" : "legacy.summary.completed",
    collectionState: "source_text_ready",
    processingState: "complete",
    attention: { operation: "clear", resolvesCodes: [...ARTICLE_LIFECYCLE_SUMMARY_ATTENTION_CODES] },
  });
  const effectiveRow = persisted.row;
  const effectiveSummary = persisted.summary;
  const tagResult = await syncTags(row.id, effectiveSummary, effectiveRow?.original_published_at ?? row.original_published_at);
  return {
    status: "summarized" as const,
    summary: effectiveSummary,
    provider: effectiveRow?.translation_provider ?? provider,
    model: effectiveRow?.translation_model ?? model,
    tagResult,
    writeDisposition: persisted.disposition,
  };
}

export async function runD1SummaryDrain(input: {
  limit?: number;
  maxPasses?: number;
  sourceKey?: string;
  retryAttempts?: number;
  retryDelayMs?: number;
  apiKeys: string[];
  model?: string;
  gateway?: GatewaySummaryConfig;
  summarize?: typeof summarizeArticle;
  createEmbedding?: typeof createEmbeddingArtifact;
  embeddingBucket?: PublishedEmbeddingBucket;
}) {
  const limit = boundedInteger(input.limit, 60, { min: 1, max: 100 });
  const maxPasses = boundedInteger(input.maxPasses, 6, { min: 1, max: 10 });
  const retryAttempts = boundedInteger(input.retryAttempts, 0, { min: 0, max: 3 });
  const retryDelayMs = boundedInteger(input.retryDelayMs, 65_000, { min: 1_000, max: 5 * 60 * 1000 });
  const recoveryLimit = Math.max(limit, 20);
  const recoveredStale = await recoverStaleSummarizing({ limit: recoveryLimit, sourceKey: input.sourceKey });
  const candidateFetchLimit = input.sourceKey ? Math.max(limit * 3, limit) : Math.min(500, Math.max(limit * 10, 100));
  const candidates = await selectCandidates({ limit, sourceKey: input.sourceKey, fetchLimit: candidateFetchLimit });
  let summarizedCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let deferredCount = 0;
  let attemptedCount = 0;
  let retryCount = 0;
  let passes = 0;
  let stoppedReason: string | undefined;
  let limitReached = false;
  const summarizedBySource: Record<string, number> = {};
  const deferredBySource: Record<string, number> = {};
  const runIds = new Set<string>();
  const keys = input.apiKeys.map((key) => key.trim()).filter(Boolean);
  if (keys.length === 0 && !input.gateway) {
    return { mode: "database" as const, status: "unavailable" as const, summarizedCount, failedCount, skippedCount, deferredCount, candidateCount: candidates.length, attemptedCount, retryCount, passes, limitReached: candidates.length > 0, stoppedReason: "Gemini API key is not configured.", recoveredStale };
  }
  let exhaustedPasses = true;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    passes += 1;
    let passSummarized = 0;
    let passAttempted = 0;
    const passCandidates = await selectCandidates({ limit, sourceKey: input.sourceKey, fetchLimit: candidateFetchLimit });
    if (passCandidates.length === 0) {
      exhaustedPasses = false;
      break;
    }
    for (const row of passCandidates) {
      if (passSummarized >= limit) {
        limitReached = true;
        break;
      }
      attemptedCount += 1;
      passAttempted += 1;
      const options = { apiKeys: keys, model: input.model, gateway: input.gateway, summarize: input.summarize, createEmbedding: input.createEmbedding, embeddingBucket: input.embeddingBucket };
      let result = await summarizeCandidate(row, options);
      for (let retryIndex = 0; result.status === "failed" && result.retryable && retryIndex < retryAttempts; retryIndex += 1) {
        await new Promise<void>((resolve) => setTimeout(resolve, summaryRetryDelayMs(result.errorMessage, retryIndex, retryDelayMs)));
        retryCount += 1;
        const retryRow = await readSummaryCandidate(d1(), row.id);
        if (!retryRow) break;
        result = await summarizeCandidate(retryRow, options);
      }
      if (result.status === "skipped") {
        skippedCount += 1;
      } else if (result.status === "summarized") {
        summarizedCount += 1;
        passSummarized += 1;
        summarizedBySource[row.source_key] = (summarizedBySource[row.source_key] ?? 0) + 1;
        const runId = ingestionRunIdFromSourceMetadata(row.source_metadata);
        if (runId) runIds.add(runId);
      } else {
        failedCount += 1;
        if (result.retryable) {
          deferredCount += 1;
          deferredBySource[row.source_key] = (deferredBySource[row.source_key] ?? 0) + 1;
          stoppedReason = result.errorMessage;
          exhaustedPasses = false;
          break;
        }
      }
    }
    if (stoppedReason || passSummarized === 0 || passAttempted < passCandidates.length) {
      exhaustedPasses = false;
      break;
    }
  }
  const ingestionRunSummaryCounts = await syncIngestionRunCounts(runIds);
  const tagRefresh = summarizedCount > 0 ? await refreshTagCounts() : undefined;
  if (exhaustedPasses && summarizedCount && passes >= maxPasses) {
    const remaining = await selectCandidates({ limit, sourceKey: input.sourceKey, fetchLimit: candidateFetchLimit });
    if (remaining.length > 0) stoppedReason = "Summary drain reached its maximum pass count.";
  }
  return {
    mode: "database" as const,
    status: stoppedReason ? "deferred" as const : failedCount > 0 ? "failed" as const : "completed" as const,
    summarizedCount,
    failedCount,
    skippedCount,
    deferredCount,
    candidateCount: candidates.length,
    attemptedCount,
    retryCount,
    passes,
    limitReached,
    stoppedReason,
    summarizedBySource,
    deferredBySource,
    ingestionRunSummaryCounts,
    recoveredStale,
    tagRefresh,
  };
}
