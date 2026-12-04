import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { readFileSync } from "node:fs";
import { setRuntimeD1Bindings, type D1RuntimeDatabase, type D1RuntimePreparedStatement } from "@/lib/cloudflare/d1/runtime-binding";
import { runD1SummaryDrain, runD1SummarizeArticle, runD1SyncSummaryTags, SUMMARY_RETRY_EXHAUSTED_CODE, SUMMARY_RETRY_MAX_ATTEMPTS } from "@/lib/cloudflare/summary/d1-summary-drain";
import type { GatewaySummaryConfig } from "@/lib/ai/gateway-summary";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { runD1PublicationDrain, runD1PublishArticle } from "@/lib/cloudflare/publication/d1-publication-drain";

const goodSummary = {
  koreanTitle: "결정 요약",
  originalTitle: "Decision",
  summary: {
    coreSummary: ["핵심 내용"],
    referencedProvisions: [],
    background: "배경",
    caseStructure: "구조",
    implications: "의미",
    practicalNotes: "참고",
  },
  entities: [{ name: "헌법재판소", normalizedName: "헌법재판소", type: "court" }],
  tags: ["표현의 자유"],
  categories: [],
  riskFlags: [],
  aiMetadata: { provider: "gemini", model: "gemini-test-model", generatedAt: "2026-09-29T00:00:00.000Z" },
};

function setup(options: {
  status?: string;
  metadata?: unknown;
  createdAt?: string;
  updatedAt?: string;
  lifecycleMissing?: boolean;
  wrapCoreBinding?: (binding: D1RuntimeDatabase, database: DatabaseSync) => D1RuntimeDatabase;
} = {}) {
  const core = new DatabaseSync(":memory:");
  const ingest = new DatabaseSync(":memory:");
  core.exec(`
    CREATE TABLE articles (
      id TEXT PRIMARY KEY, slug TEXT NOT NULL, source_key TEXT NOT NULL, jurisdiction TEXT NOT NULL,
      institution_name TEXT NOT NULL, content_type TEXT NOT NULL, original_url TEXT NOT NULL,
      canonical_url TEXT NOT NULL, original_language TEXT NOT NULL, original_title TEXT,
      korean_title TEXT, original_published_at TEXT, discovered_at TEXT NOT NULL, fetched_at TEXT,
      summarized_at TEXT, status TEXT NOT NULL, cleaned_text TEXT, summary_json TEXT,
      translation_status TEXT NOT NULL DEFAULT 'pending', translation_started_at TEXT, translated_at TEXT,
      translation_provider TEXT, translation_model TEXT, translation_attempt_count INTEGER NOT NULL DEFAULT 0,
      translation_error_code TEXT, translation_error_summary TEXT, translation_next_attempt_at TEXT,
      content_hash TEXT, source_metadata TEXT, error_metadata TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, error_class TEXT, error_context TEXT, review_state TEXT,
      lifecycle_collection_state TEXT, lifecycle_processing_state TEXT, lifecycle_review_state TEXT,
      lifecycle_attention_state TEXT, lifecycle_attention_code TEXT, lifecycle_attention_retryable INTEGER,
      lifecycle_attention_severity TEXT, lifecycle_attention_source TEXT, lifecycle_attention_raised_at TEXT,
      lifecycle_attention_cleared_at TEXT, lifecycle_revision TEXT NOT NULL DEFAULT '0', lifecycle_changed_at TEXT,
      lifecycle_collection_changed_at TEXT, lifecycle_processing_changed_at TEXT, lifecycle_review_changed_at TEXT,
      lifecycle_attention_changed_at TEXT, case_key TEXT, embedding_provider TEXT, embedding_model TEXT,
      embedding_dimensions INTEGER, embedding_input_hash TEXT, embedding_generated_at TEXT,
      raw_text_storage_ref TEXT, raw_text_blob_hash TEXT, raw_text_blob_size TEXT, raw_text_externalized_at TEXT,
      raw_text_blob_contract_version TEXT
    );
    CREATE TABLE tags (id TEXT PRIMARY KEY, slug TEXT UNIQUE, name TEXT, normalized_name TEXT, type TEXT, description TEXT, article_count INTEGER NOT NULL DEFAULT 0, latest_article_at TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE article_tags (article_id TEXT, tag_id TEXT, confidence REAL, created_at TEXT, PRIMARY KEY(article_id,tag_id));
    CREATE TABLE article_lifecycle_events_p2 (id TEXT PRIMARY KEY, article_id TEXT, idempotency_key TEXT, from_revision TEXT, to_revision TEXT, actor_type TEXT, actor_id TEXT, transition_source TEXT, reason_code TEXT, applied INTEGER, collection_state TEXT, processing_state TEXT, review_state TEXT, attention_state TEXT, attention_code TEXT, attention_retryable INTEGER, attention_severity TEXT, attention_source TEXT, occurred_at TEXT, UNIQUE(article_id,idempotency_key));
    CREATE TABLE article_version_heads_p3 (article_id TEXT PRIMARY KEY, current_version_id TEXT, current_revision TEXT, updated_at TEXT);
    CREATE TABLE article_revision_heads_v4 (article_id TEXT PRIMARY KEY, current_version_id TEXT, current_revision TEXT, updated_at TEXT);
    CREATE TABLE article_content_versions_p3 (id TEXT PRIMARY KEY, article_id TEXT, revision TEXT, parent_version_id TEXT, content_hash TEXT, provenance_actor_type TEXT, provenance_actor_id TEXT, model_ref TEXT, prompt_ref TEXT, slug TEXT, source_key TEXT, jurisdiction TEXT, institution_name TEXT, content_type TEXT, original_url TEXT, canonical_url TEXT, original_language TEXT, original_title TEXT, korean_title TEXT, original_published_at TEXT, discovered_at TEXT, fetched_at TEXT, summarized_at TEXT, cleaned_text TEXT, summary_json TEXT, source_metadata TEXT, error_metadata TEXT, created_at TEXT, case_key TEXT, version_document_schema TEXT, version_role TEXT, raw_text_storage_ref TEXT, raw_text_blob_hash TEXT, raw_text_blob_size TEXT, raw_text_externalized_at TEXT, raw_text_blob_contract_version TEXT);
    CREATE TABLE article_publications_p3 (id TEXT PRIMARY KEY, article_id TEXT UNIQUE, state TEXT, version_id TEXT, revision TEXT, decided_by_type TEXT, decided_by_id TEXT, reason TEXT, published_at TEXT, withdrawn_at TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE article_publication_requests_p3 (id TEXT PRIMARY KEY, article_id TEXT, idempotency_key TEXT, publication_id TEXT, publication_revision TEXT, version_id TEXT, version_revision TEXT, state TEXT, version_created INTEGER, publication_applied INTEGER, created_at TEXT, UNIQUE(article_id,idempotency_key));
    CREATE TABLE article_publication_history_p3 (id TEXT PRIMARY KEY, publication_id TEXT, article_id TEXT, publication_revision TEXT, from_state TEXT, to_state TEXT, from_version_id TEXT, to_version_id TEXT, idempotency_key TEXT, actor_type TEXT, actor_id TEXT, reason TEXT, request_id TEXT, correlation_id TEXT, occurred_at TEXT, UNIQUE(article_id,idempotency_key));
    CREATE TABLE article_audit_ledger_p3 (id TEXT PRIMARY KEY, article_id TEXT, ledger_revision TEXT, event_type TEXT, article_version_id TEXT, publication_id TEXT, publication_revision TEXT, actor_type TEXT, actor_id TEXT, reason TEXT, request_id TEXT, correlation_id TEXT, safe_metadata TEXT, previous_entry_hash TEXT, entry_hash TEXT, occurred_at TEXT, UNIQUE(article_id,ledger_revision));
    CREATE TABLE article_cache_outbox_p3 (id TEXT PRIMARY KEY, event_key TEXT UNIQUE, event_type TEXT, article_id TEXT, publication_id TEXT, publication_revision TEXT, version_id TEXT, publication_state TEXT, article_slug TEXT, status TEXT, attempt_count INTEGER, max_attempts INTEGER, available_at TEXT, created_at TEXT, updated_at TEXT, UNIQUE(publication_id,publication_revision));
    CREATE TABLE legacy_version_freshness_classifications_v4 (version_id TEXT PRIMARY KEY, article_id TEXT, freshness TEXT, freshness_basis TEXT, source_anchor_version_id TEXT, source_content_hash TEXT, evidence TEXT, classified_at TEXT, classified_by TEXT);
    CREATE TABLE article_embedding_artifacts (article_version_id TEXT PRIMARY KEY, article_id TEXT, content_hash TEXT, provider TEXT, model TEXT, dimensions INTEGER, input_hash TEXT, generated_at TEXT, updated_at TEXT);
    CREATE TABLE glossary_terms (id TEXT PRIMARY KEY, slug TEXT, term TEXT, korean_term TEXT, definition TEXT, jurisdiction TEXT, related_tags TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE glossary_candidates (id TEXT PRIMARY KEY, tag_slug TEXT UNIQUE, tag_name TEXT, tag_type TEXT, article_count INTEGER, suggested_slug TEXT, source_languages TEXT, status TEXT, generated_at TEXT, reviewed_at TEXT, created_at TEXT, updated_at TEXT);
  `);
  // The automatic publication transaction uses the same checked guard as the deployed Core schema.
  core.exec(readFileSync(new URL("../d1/worldcons_core/0004_e2e_generations.sql", import.meta.url), "utf8"));
  const metadata = JSON.stringify(options.metadata ?? { collection: { publishable: true, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "fetch" } });
  const insert = core.prepare(`INSERT INTO articles (id,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,original_published_at,discovered_at,summarized_at,status,cleaned_text,source_metadata,created_at,updated_at,lifecycle_collection_state,lifecycle_processing_state,lifecycle_review_state,lifecycle_attention_state) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    insert.run("11111111-1111-4111-8111-111111111111", "article-1", "scotus", "United States", "Supreme Court", "opinion", "https://example.test/1", "https://example.test/1", "en", "Decision", "2026-09-01T00:00:00.000Z", "2026-09-01T00:00:00.000Z", null, options.status ?? "cleaned", "x".repeat(600), metadata, options.createdAt ?? "2026-09-01T00:00:00.000Z", options.updatedAt ?? "2026-09-01T00:00:00.000Z", options.lifecycleMissing ? null : "source_text_ready", options.lifecycleMissing ? null : "ready", options.lifecycleMissing ? null : "unreviewed", options.lifecycleMissing ? null : "clear");
  const tag = core.prepare("INSERT INTO tags VALUES ('tag-1','existing','Existing','Existing','topic',NULL,1,NULL,'now','now')");
  tag.run();
  core.prepare("INSERT INTO article_tags VALUES ('11111111-1111-4111-8111-111111111111','tag-1',0.8,'now')").run();
  ingest.exec("CREATE TABLE ingestion_runs (id TEXT PRIMARY KEY, summarized_count INTEGER NOT NULL DEFAULT 0)");
  ingest.prepare("INSERT INTO ingestion_runs VALUES ('11111111-1111-4111-8111-111111111111',0)").run();
  ingest.exec("CREATE TABLE source_backfill_items (id TEXT PRIMARY KEY,article_id TEXT,status TEXT,verified_normalization_artifact_id TEXT,published_normalization_artifact_id TEXT,updated_at TEXT)");
  ingest.prepare("INSERT INTO source_backfill_items VALUES ('backfill-1','11111111-1111-4111-8111-111111111111','verified','artifact-1',NULL,'now')").run();
  const toBinding = (database: DatabaseSync): D1RuntimeDatabase => ({
    prepare(sql) {
      const statement = database.prepare(sql);
      let values: SQLInputValue[] = [];
      const chain: D1RuntimePreparedStatement = {
        bind(...args) { values = args as SQLInputValue[]; return chain; },
        async all<T>() { return { success: true, results: statement.all(...values) as unknown as T[] }; },
        async run() { const result = statement.run(...values); return { success: true, meta: { changes: Number(result.changes) } }; },
      };
      return chain;
    },
    async batch(statements) {
      database.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run?.() ?? { success: false });
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  });
  const coreBinding = toBinding(core);
  setRuntimeD1Bindings({ worldcons_core: options.wrapCoreBinding?.(coreBinding, core) ?? coreBinding, worldcons_ingest: toBinding(ingest) });
  return { core, ingest };
}

function close({ core, ingest }: { core: DatabaseSync; ingest: DatabaseSync }) {
  core.close();
  ingest.close();
}

const p1Gateway: GatewaySummaryConfig = {
  ai: { async run() { throw new Error("No external Gateway call should be made by D1 fixture"); } },
  gatewayId: "default",
  route: "gemini-flash-fallback",
};

test("Spain IAM resummary guard refuses a changed snapshot before any paid call", async () => {
  const db = setup({status:"summarized"});
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    db.core.prepare("UPDATE articles SET source_key='es-tribunal-constitucional',translation_status='translated',content_hash=?,summary_json=?,korean_title=? WHERE id=?")
      .run("a".repeat(64),JSON.stringify({...goodSummary,riskFlags:["source_text_incomplete"]}),goodSummary.koreanTitle,id);
    const row=db.core.prepare("SELECT * FROM articles WHERE id=?").get(id)!;
    const guard={contentHash:String(row.content_hash),updatedAt:String(row.updated_at),
      summaryHash:await sha256Canonical(row.summary_json),metadataHash:await sha256Canonical(row.source_metadata)};
    let calls=0;
    const input={articleId:id,source:"admin" as const,apiKeys:[],gateway:p1Gateway,
      summarize:async()=>{calls++;return goodSummary as never;}};
    await assert.rejects(runD1SummarizeArticle({...input,expectedSpainResummary:{...guard,summaryHash:"b".repeat(64)}}),/spain_resummary_snapshot_changed/);
    await assert.rejects(runD1SummarizeArticle({...input,source:"ingest",expectedSpainResummary:guard}),/spain_resummary_snapshot_changed/);
    assert.equal(calls,0);
    assert.deepEqual(db.core.prepare("SELECT * FROM articles WHERE id=?").get(id),row);
  } finally { close(db); }
});

test("P1 G1 single-article path allows Gateway without direct Gemini key and retains private publication gate", async () => {
  const db = setup();
  try {
    let called = 0;
    const result = await runD1SummarizeArticle({
      articleId: "11111111-1111-4111-8111-111111111111",
      apiKeys: [],
      gateway: p1Gateway,
      summarize: async (_article, options) => {
        called++;
        assert.equal(options?.gateway, p1Gateway);
        assert.equal(options?.allowProviderFallback, false);
        assert.equal(options?.model, undefined);
        return { ...goodSummary, aiMetadata: { provider: "cloudflare-ai-gateway", model: "gemini-3.1-flash-lite" } } as never;
      },
      createEmbedding: async () => null,
    });
    assert.equal(called, 1);
    assert.equal(result.result.status, "summarized");
    const saved = db.core.prepare("SELECT translation_provider,translation_model FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get();
    assert.equal(saved?.translation_provider, "cloudflare-ai-gateway");
    assert.equal(saved?.translation_model, "gemini-3.1-flash-lite");
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_publications_p3 WHERE state='published'").get()?.count, 0);
  } finally {
    close(db);
  }
});

test("P4 Gateway legal evidence BLOCK holds the summary, records safe review codes and prevents automatic retry", async () => {
  const db = setup();
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    db.core.prepare("UPDATE articles SET source_key='de-bverfg',cleaned_text=?,original_title='Decision' WHERE id=?")
      .run(("Die Abschiebung der Beschwerdeführerin wird längstens für die Dauer von sechs Monaten untersagt. ").repeat(11), id);
    let calls = 0;
    await assert.rejects(runD1SummarizeArticle({
      articleId: id,
      source: "ingest",
      apiKeys: [],
      gateway: p1Gateway,
      summarize: async () => {
        calls++;
        return {
          ...goodSummary,
          koreanTitle: "독일로의 송환을 금지한 사건",
          aiMetadata: { provider: "cloudflare-ai-gateway", model: "gemini-3.5-flash-lite" },
        } as never;
      },
      createEmbedding: async () => null,
    }), /summary_gateway\.legal_evidence_review_required/);
    assert.equal(calls, 1);
    const row = db.core.prepare("SELECT status,summary_json,translation_status,review_state,error_class,error_context FROM articles WHERE id=?").get(id) as Record<string, unknown>;
    assert.equal(row.status, "failed_summary");
    assert.equal(row.summary_json, null, "unreviewed model text must never be stored as a durable summary");
    assert.equal(row.translation_status, "failed");
    assert.equal(row.review_state, "needs_triage");
    assert.equal(row.error_class, "summary_gateway.legal_evidence_review_required");
    assert.match(String(row.error_context), /unsupported_deportation_direction/);
    assert(!String(row.error_context).includes("Die Abschiebung"), "do not log original court text");
    const backlog = await runD1SummaryDrain({ limit: 1, maxPasses: 1, apiKeys: [], gateway: p1Gateway,
      summarize: async () => { calls++; return goodSummary as never; } });
    assert.equal(backlog.candidateCount, 0, "held legal-risk article must not be automatically billed a second time");
    assert.equal(calls, 1);
    assert.equal(db.core.prepare("SELECT COUNT(*) n FROM article_publications_p3").get()?.n, 0);
  } finally { close(db); }
});

test("P4 the batch and targeted publication gates refuse legal review holds", async () => {
  for (const heldState of ["needs_triage", "needs_review", "blocked"]) {
    const db = setup();
    try {
      const id = "11111111-1111-4111-8111-111111111111";
      const result = await runD1SummarizeArticle({
        articleId: id, apiKeys: ["test-key"],
        summarize: async () => goodSummary as never, createEmbedding: async () => null,
      });
      assert.equal(result.result.status, "summarized");
      db.core.prepare("UPDATE articles SET review_state=? WHERE id=?").run(heldState, id);
      const batch = await runD1PublicationDrain({ limit: 1 });
      assert.equal(batch.selectedCount, 0, heldState);
      assert.equal(batch.publishedCount, 0, heldState);
      const targeted = await runD1PublishArticle({ articleId: id });
      assert.equal(targeted.published, false, heldState);
      assert.equal(targeted.skippedReason, "ineligible", heldState);
      assert.equal(db.core.prepare("SELECT COUNT(*) n FROM article_publications_p3").get()?.n, 0);
    } finally { close(db); }
  }
});

test("P4 Gateway legal evidence REVIEW holds unqualified nationality without storing or publishing it", async () => {
  const db = setup();
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    db.core.prepare("UPDATE articles SET source_key='de-bverfg',cleaned_text=? WHERE id=?")
      .run(("Die Beschwerdeführerin ist nach ihren Angaben somalische Staatsangehörige. ").repeat(11), id);
    await assert.rejects(runD1SummarizeArticle({
      articleId: id, source: "ingest", apiKeys: [], gateway: p1Gateway,
      summarize: async () => ({
        ...goodSummary,
        koreanTitle: "소말리아 국적 신청인의 헌법소원",
        aiMetadata: {provider: "cloudflare-ai-gateway", model: "gemini-3.5-flash-lite"},
      }) as never,
      createEmbedding: async () => null,
    }), /summary_gateway\.legal_evidence_review_required/);
    const held = db.core.prepare("SELECT status,summary_json,review_state,error_class,error_context FROM articles WHERE id=?").get(id) as Record<string, unknown>;
    assert.equal(held.status, "failed_summary");
    assert.equal(held.summary_json, null);
    assert.equal(held.review_state, "needs_triage");
    assert.equal(held.error_class, "summary_gateway.legal_evidence_review_required");
    assert.match(String(held.error_context), /applicant_nationality_attribution_review/);
    assert.equal(db.core.prepare("SELECT COUNT(*) n FROM article_publications_p3").get()?.n, 0);
  } finally { close(db); }
});

test("P1 G2 scheduled backlog uses same Gateway without direct Gemini key and does not auto-publish", async () => {
  const db = setup();
  try {
    let called = 0;
    const result = await runD1SummaryDrain({
      limit: 1,
      maxPasses: 1,
      apiKeys: [],
      gateway: p1Gateway,
      summarize: async (_article, options) => {
        called++;
        assert.equal(options?.gateway, p1Gateway);
        assert.equal(options?.allowProviderFallback, false);
        return { ...goodSummary, aiMetadata: { provider: "cloudflare-ai-gateway", model: "gemini-3.5-flash-lite" } } as never;
      },
      createEmbedding: async () => null,
    });
    assert.equal(called, 1);
    assert.equal(result.summarizedCount, 1);
    assert.equal(result.status, "completed");
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_publications_p3 WHERE state='published'").get()?.count, 0);
    assert.equal(db.core.prepare("SELECT translation_model FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get()?.translation_model, "gemini-3.5-flash-lite");
  } finally {
    close(db);
  }
});

test("P1 Gateway eligibility denies AI invocation for metadata-only/non-publishable articles", async () => {
  const db = setup({ metadata: { collection: { publishable: false, sourceTextAvailable: false, sourceUrlVerified: false, strategy: "metadata_only" } } });
  try {
    let called = 0;
    const result = await runD1SummarizeArticle({
      articleId: "11111111-1111-4111-8111-111111111111",
      apiKeys: [],
      gateway: p1Gateway,
      summarize: async () => { called++; return goodSummary as never; },
      createEmbedding: async () => null,
    });
    assert.equal(result.result.status, "skipped");
    assert.equal(called, 0);
  } finally {
    close(db);
  }
});

test("D1 summary candidate selection enforces publishability, source, and round-robin ordering", async () => {
  const db = setup();
  db.core.prepare("INSERT INTO articles (id,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,discovered_at,status,cleaned_text,source_metadata,created_at,updated_at) VALUES ('not-publishable','not-publishable','scotus','US','Court','opinion','u','u2','en','now','cleaned',?,'{}','2026-01-01','2026-01-01')").run("x".repeat(600));
  const selected = await runD1SummaryDrain({ limit: 1, maxPasses: 1, sourceKey: "scotus", apiKeys: [] });
  assert.equal(selected.candidateCount, 1, "only publishable rows are selected");
  assert.equal(selected.status, "unavailable");
  close(db);
});

test("D1 summary candidate selection accepts legacy backfill metadata nested under case.collection", async () => {
  const db = setup({
    metadata: {
      catalog: { sourceOnly: true },
      case: { collection: { publishable: true, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "fetch" } },
    },
  });
  const selected = await runD1SummaryDrain({ limit: 1, maxPasses: 1, apiKeys: [] });
  assert.equal(selected.candidateCount, 1);
  assert.equal(selected.status, "unavailable");
  close(db);
});

test("D1 translation drain hydrates missing lifecycle axes on legacy backfill rows", async () => {
  const db = setup({
    lifecycleMissing: true,
    metadata: {
      catalog: { sourceOnly: true },
      case: { collection: { publishable: true, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "fetch" } },
    },
  });
  try {
    const result = await runD1SummaryDrain({
      limit: 1,
      maxPasses: 1,
      apiKeys: ["test-key"],
      summarize: async () => goodSummary as never,
      createEmbedding: async () => null,
    });
    assert.equal(result.summarizedCount, 1);
    assert.equal(result.failedCount, 0);
    assert.deepEqual(
      { ...db.core.prepare("SELECT lifecycle_collection_state,lifecycle_processing_state,lifecycle_review_state,lifecycle_attention_state FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get() as Record<string, unknown> },
      {
        lifecycle_collection_state: "source_text_ready",
        lifecycle_processing_state: "complete",
        lifecycle_review_state: "unreviewed",
        lifecycle_attention_state: "clear",
      },
    );
  } finally {
    close(db);
  }
});

test("D1 stale summary recovery persists failure triage and lifecycle attention", async () => {
  const db = setup({ status: "summarizing", updatedAt: "2000-01-01T00:00:00.000Z" });
  const result = await runD1SummaryDrain({ limit: 1, maxPasses: 1, apiKeys: [] });
  assert.equal(result.recoveredStale.recoveredCount, 1);
  const article = db.core.prepare("SELECT status,error_class,review_state FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get();
  assert.deepEqual({ ...article }, { status: "failed_summary", error_class: "job.stale_running", review_state: "needs_triage" });
  assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_lifecycle_events_p2 WHERE reason_code='legacy.summary.stale_recovered'").get()?.count, 1);
  close(db);
});

test("D1 targeted summary reports an active competing summary owner as retryable CAS contention", async () => {
  const db = setup({ status: "summarizing" });
  db.core.prepare("UPDATE articles SET translation_status='running' WHERE id='11111111-1111-4111-8111-111111111111'").run();
  try {
    let providerCalls = 0;
    await assert.rejects(
      runD1SummarizeArticle({
        articleId: "11111111-1111-4111-8111-111111111111",
        apiKeys: ["test-key"],
        summarize: async () => {
          providerCalls += 1;
          return goodSummary as never;
        },
      }),
      /summary_d1\.start_write_cas_conflict/,
    );
    assert.equal(providerCalls, 0, "a competing owner must not launch a duplicate paid summary call");
  } finally {
    close(db);
  }
});

test("D1 targeted summary keeps a genuinely policy-ineligible article terminal instead of retrying", async () => {
  const db = setup({
    status: "cleaned",
    metadata: { collection: { publishable: false, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "fetch" } },
  });
  try {
    let providerCalls = 0;
    const result = await runD1SummarizeArticle({
      articleId: "11111111-1111-4111-8111-111111111111",
      apiKeys: ["test-key"],
      summarize: async () => {
        providerCalls += 1;
        return goodSummary as never;
      },
    });
    assert.equal(result.result.status, "skipped");
    assert.equal(providerCalls, 0, "an ineligible article must not launch a provider call");
    const row = db.core.prepare("SELECT status,translation_status FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get() as Record<string, unknown>;
    assert.deepEqual({ ...row }, { status: "cleaned", translation_status: "pending" });
  } finally {
    close(db);
  }
});

test("D1 translation/enrichment completion stays private until the separate publication drain runs", async () => {
  const db = setup({ metadata: { collection: { diagnosticsId: "11111111-1111-4111-8111-111111111111", publishable: true, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "fetch" } } });
  try {
    let summaryCalls = 0;
    const result = await runD1SummaryDrain({
      limit: 1,
      maxPasses: 1,
      retryAttempts: 1,
      retryDelayMs: 1_000,
      apiKeys: ["test-key"],
      summarize: async () => {
        summaryCalls += 1;
        if (summaryCalls === 1) throw new Error("Gemini 429 quota; retry after 0 ms");
        return goodSummary as never;
      },
      createEmbedding: async () => null,
    });
    assert.equal(summaryCalls, 2);
    assert.equal(result.retryCount, 1);
    assert.equal(result.summarizedCount, 1);
    assert.equal(result.status, "completed");
    assert.deepEqual(
      { ...db.core.prepare("SELECT status,translation_status FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get() as Record<string, unknown> },
      { status: "summarized", translation_status: "translated" },
    );
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_tags WHERE article_id='11111111-1111-4111-8111-111111111111'").get()?.count, 2);
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM tags t JOIN article_tags at ON at.tag_id=t.id WHERE at.article_id='11111111-1111-4111-8111-111111111111' AND t.article_count=1").get()?.count, 2);
    assert.equal(db.core.prepare("SELECT article_count FROM tags WHERE slug='existing'").get()?.article_count, 0);
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_publications_p3 WHERE state='published'").get()?.count, 0, "translation completion alone must not publish");
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_cache_outbox_p3 WHERE status='pending'").get()?.count, 0, "translation completion must not emit a public outbox event");
    assert.equal(db.ingest.prepare("SELECT summarized_count FROM ingestion_runs WHERE id='11111111-1111-4111-8111-111111111111'").get()?.summarized_count, 1);
    assert.deepEqual(
      { ...db.ingest.prepare("SELECT status,published_normalization_artifact_id FROM source_backfill_items WHERE id='backfill-1'").get() as Record<string, unknown> },
      { status: "verified", published_normalization_artifact_id: null },
    );

    const publication = await runD1PublicationDrain({ limit: 10 });
    assert.equal(publication.publishedCount, 1, JSON.stringify(publication));
    assert.equal(publication.failedCount, 0);
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_publications_p3 WHERE state='published'").get()?.count, 1);
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_cache_outbox_p3 WHERE status='pending'").get()?.count, 1);
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM legacy_version_freshness_classifications_v4 WHERE freshness='current'").get()?.count, 1);
    assert.deepEqual(
      { ...db.ingest.prepare("SELECT status,published_normalization_artifact_id FROM source_backfill_items WHERE id='backfill-1'").get() as Record<string, unknown> },
      { status: "published", published_normalization_artifact_id: "artifact-1" },
    );
  } finally {
    close(db);
  }
});

test("summary success write retries bounded transient D1 failures without repeating the provider call", async () => {
  let successWriteAttempts = 0;
  let summaryCalls = 0;
  const db = setup({
    wrapCoreBinding(binding) {
      return {
        ...binding,
        prepare(sql) {
          const statement = binding.prepare(sql);
          if (!sql.startsWith("UPDATE articles SET status='summarized'")) return statement;
          let wrapped: D1RuntimePreparedStatement;
          wrapped = {
            bind(...values) { statement.bind(...values); return wrapped; },
            all: <T>() => statement.all<T>(),
            async run() {
              successWriteAttempts += 1;
              if (successWriteAttempts < 3) return { success: false, error: "transient D1 storage failure" };
              return statement.run!();
            },
          };
          return wrapped;
        },
      };
    },
  });
  try {
    const result = await runD1SummarizeArticle({
      articleId: "11111111-1111-4111-8111-111111111111",
      apiKeys: ["test-key"],
      summarize: async () => { summaryCalls += 1; return goodSummary as never; },
      createEmbedding: async () => null,
    });
    assert.equal(result.result.status, "summarized");
    assert.equal(result.result.writeDisposition, "written");
    assert.equal(successWriteAttempts, 3);
    assert.equal(summaryCalls, 1, "storage retry must reuse the generated summary");
  } finally {
    close(db);
  }
});

test("summary success CAS preserves a competing durable summary and converges lifecycle state", async () => {
  const competingSummary = { ...goodSummary, koreanTitle: "경합에서 먼저 저장된 요약" };
  let injected = false;
  const db = setup({
    wrapCoreBinding(binding, database) {
      return {
        ...binding,
        prepare(sql) {
          const statement = binding.prepare(sql);
          if (!sql.startsWith("UPDATE articles SET status='summarized'")) return statement;
          let wrapped: D1RuntimePreparedStatement;
          wrapped = {
            bind(...values) { statement.bind(...values); return wrapped; },
            all: <T>() => statement.all<T>(),
            async run() {
              if (!injected) {
                injected = true;
                database.prepare("UPDATE articles SET status='summarized',translation_status='translated',summary_json=?,korean_title=?,summarized_at=?,translated_at=?,updated_at=? WHERE id=?")
                  .run(JSON.stringify(competingSummary), competingSummary.koreanTitle, "2026-10-12T00:00:01.000Z", "2026-10-12T00:00:01.000Z", "2026-10-12T00:00:01.000Z", "11111111-1111-4111-8111-111111111111");
              }
              return statement.run!();
            },
          };
          return wrapped;
        },
      };
    },
  });
  try {
    const result = await runD1SummarizeArticle({
      articleId: "11111111-1111-4111-8111-111111111111",
      apiKeys: ["test-key"],
      summarize: async () => goodSummary as never,
      createEmbedding: async () => null,
    });
    assert.equal(result.result.status, "summarized");
    assert.equal(result.result.writeDisposition, "already_summarized");
    const row = db.core.prepare("SELECT summary_json,korean_title,lifecycle_processing_state FROM articles WHERE id=?")
      .get("11111111-1111-4111-8111-111111111111") as Record<string, unknown>;
    assert.equal(row.summary_json, JSON.stringify(competingSummary));
    assert.equal(row.korean_title, competingSummary.koreanTitle);
    assert.equal(row.lifecycle_processing_state, "complete");
  } finally {
    close(db);
  }
});

test("one fake collected item can traverse D1 translation then P3 publication after two separate scheduler actions", async () => {
  const db = setup({status:"metadata_only",metadata:{collection:{publishable:false,sourceTextAvailable:false,sourceUrlVerified:false,strategy:"fetch"}}});
  try {
    // This is the sole synthetic collection request's completed D1 write.
    // No real network, Gemini API, R2, or production/public DB is touched.
    db.core.prepare("UPDATE articles SET status='cleaned',translation_status='pending',source_metadata=?,updated_at=? WHERE id=?")
      .run(JSON.stringify({collection:{publishable:true,sourceTextAvailable:true,sourceUrlVerified:true,strategy:"fetch"}}),
        "2026-10-08T00:00:00.000Z","11111111-1111-4111-8111-111111111111");
    assert.equal(db.core.prepare("SELECT COUNT(*) AS n FROM article_publications_p3").get()?.n,0,
      "ingest is not an event-driven translation or publication trigger");
    const translation=await runD1SummaryDrain({limit:1,maxPasses:1,apiKeys:["synthetic-test-key"],
      summarize:async()=>goodSummary as never,createEmbedding:async()=>null});
    assert.equal(translation.summarizedCount,1);
    assert.equal(db.core.prepare("SELECT translation_status FROM articles").get()?.translation_status,"translated");
    assert.equal(db.core.prepare("SELECT COUNT(*) AS n FROM article_publications_p3").get()?.n,0,
      "translation requires a separate publication step to make data public");
    const publication=await runD1PublicationDrain({limit:1});
    assert.equal(publication.publishedCount,1);
    assert.equal(publication.failedCount,0);
    assert.equal(db.core.prepare("SELECT COUNT(*) AS n FROM article_publications_p3 WHERE state='published'").get()?.n,1);
    assert.equal(db.core.prepare("SELECT COUNT(*) AS n FROM article_cache_outbox_p3 WHERE status='pending'").get()?.n,1);
  } finally {close(db);}
});

test("D1 publication allocates enrichment after an authoritative v4 source revision", async () => {
  const db = setup({ metadata: { collection: { diagnosticsId: "11111111-1111-4111-8111-111111111111", publishable: true, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "fetch" } } });
  try {
    await runD1SummaryDrain({
      limit: 1,
      maxPasses: 1,
      apiKeys: ["test-key"],
      summarize: async () => goodSummary as never,
      createEmbedding: async () => null,
    });
    db.core.prepare(`INSERT INTO article_content_versions_p3
      (id,article_id,revision,parent_version_id,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,discovered_at,cleaned_text,summary_json,source_metadata,error_metadata,created_at,version_document_schema,version_role)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      "22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111", "1", null, "a".repeat(64), "import",
      "article-1", "scotus", "United States", "Supreme Court", "opinion", "https://example.test/1", "https://example.test/1", "en", "Decision",
      "2026-09-01T00:00:00.000Z", "x".repeat(600), null, JSON.stringify({ collection: { publishable: true, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "fetch" } }), "{}",
      "2026-09-01T00:00:00.000Z", "v4.article-case.v1", "authoritative_source",
    );
    db.core.prepare("INSERT INTO article_revision_heads_v4 VALUES (?,?,?,?)").run(
      "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "1", "2026-09-01T00:00:00.000Z",
    );

    const publication = await runD1PublicationDrain({ limit: 10 });
    assert.equal(publication.publishedCount, 1);
    assert.equal(publication.failedCount, 0);
    const versions = db.core.prepare("SELECT revision,parent_version_id,version_role FROM article_content_versions_p3 WHERE article_id=? ORDER BY CAST(revision AS INTEGER)").all("11111111-1111-4111-8111-111111111111") as Array<Record<string, unknown>>;
    assert.equal(versions.length, 2);
    assert.equal(versions[1].revision, "2");
    assert.equal(versions[1].parent_version_id, "22222222-2222-4222-8222-222222222222");
    const p3Head = db.core.prepare("SELECT current_revision FROM article_version_heads_p3 WHERE article_id=?").get("11111111-1111-4111-8111-111111111111") as Record<string, unknown>;
    const v4Head = db.core.prepare("SELECT current_revision FROM article_revision_heads_v4 WHERE article_id=?").get("11111111-1111-4111-8111-111111111111") as Record<string, unknown>;
    assert.equal(p3Head.current_revision, "2");
    assert.equal(v4Head.current_revision, "2");
  } finally {
    close(db);
  }
});

test("D1 summary failure persists status, structured triage, and lifecycle attention", async () => {
  const db = setup();
  try {
    const result = await runD1SummaryDrain({
      limit: 1,
      maxPasses: 1,
      apiKeys: ["test-key"],
      summarize: async () => { throw new Error("model returned invalid content"); },
    });
    assert.equal(result.failedCount, 1);
    assert.equal(result.status, "failed");
    const article = db.core.prepare("SELECT status,translation_status,error_class,review_state FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get();
    assert.deepEqual({ ...article }, { status: "failed_summary", translation_status: "failed", error_class: "summary.model_error", review_state: "needs_triage" });
    assert.equal(db.core.prepare("SELECT COUNT(*) count FROM article_lifecycle_events_p2 WHERE reason_code='legacy.summary.failed'").get()?.count, 1);
  } finally {
    close(db);
  }
});

test("a retryable summary failure is bounded and becomes an explicit operator-visible exhaustion", async () => {
  const db = setup();
  try {
    db.core.prepare("UPDATE articles SET translation_attempt_count=?,translation_status='pending' WHERE id='11111111-1111-4111-8111-111111111111'").run(SUMMARY_RETRY_MAX_ATTEMPTS - 1);
    let calls = 0;
    const first = await runD1SummaryDrain({
      limit: 1, maxPasses: 1, apiKeys: ["test-key"],
      summarize: async () => { calls += 1; throw new Error("provider timeout"); },
    });
    assert.equal(calls, 1);
    assert.equal(first.failedCount, 1);
    assert.equal(first.status, "failed", "an exhausted retry is a terminal failure, not an endless deferral");
    const exhausted = db.core.prepare("SELECT status,translation_status,error_class,translation_next_attempt_at,translation_attempt_count FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get();
    assert.deepEqual({ ...exhausted }, {
      status: "failed_summary", translation_status: "failed", error_class: SUMMARY_RETRY_EXHAUSTED_CODE,
      translation_next_attempt_at: null, translation_attempt_count: SUMMARY_RETRY_MAX_ATTEMPTS,
    });
    const second = await runD1SummaryDrain({
      limit: 1, maxPasses: 1, apiKeys: ["test-key"],
      summarize: async () => { calls += 1; throw new Error("provider timeout"); },
    });
    assert.equal(calls, 1, "an exhausted row is excluded from automatic selection");
    assert.equal(second.candidateCount + second.attemptedCount, 0);
    // The audited operator recovery is an explicit admin targeted retry.
    const recovered = await runD1SummarizeArticle({
      articleId: "11111111-1111-4111-8111-111111111111", source: "admin", apiKeys: ["test-key"],
      summarize: async () => goodSummary as never, createEmbedding: async () => null,
    });
    assert.equal(recovered.result.status, "summarized");
    const reset = db.core.prepare("SELECT status,error_class,translation_attempt_count FROM articles WHERE id='11111111-1111-4111-8111-111111111111'").get();
    assert.deepEqual({ ...reset }, { status: "summarized", error_class: null, translation_attempt_count: 0 });
  } finally {
    close(db);
  }
});

test("summary tag collisions preserve shared display fields and other article links", async () => {
  const db = setup();
  try {
    db.core.prepare("INSERT INTO article_tags VALUES ('other-article','tag-1',0.9,'original')").run();
    const before = { ...db.core.prepare("SELECT * FROM tags WHERE id='tag-1'").get() };
    const summary = { ...goodSummary, entities: [{ name: "Nombre cambiado", normalizedName: "existing", type: "law" }], tags: [] };
    for (const date of ["2030-01-01", "2020-01-01", null]) {
      await runD1SyncSummaryTags("11111111-1111-4111-8111-111111111111", summary as never, date);
      assert.deepEqual({ ...db.core.prepare("SELECT * FROM tags WHERE id='tag-1'").get() }, before);
    }
    assert.equal(db.core.prepare("SELECT COUNT(*) n FROM tags WHERE slug='existing'").get()?.n, 1);
    assert.deepEqual({ ...db.core.prepare("SELECT * FROM article_tags WHERE article_id='other-article'").get() }, { article_id: "other-article", tag_id: "tag-1", confidence: 0.9, created_at: "original" });
    assert.equal(db.core.prepare("SELECT tag_id FROM article_tags WHERE article_id='11111111-1111-4111-8111-111111111111'").get()?.tag_id, "tag-1");
    await runD1SyncSummaryTags("11111111-1111-4111-8111-111111111111", goodSummary as never);
    assert.equal(db.core.prepare("SELECT COUNT(*) n FROM tags WHERE name='헌법재판소'").get()?.n, 1, "new tag creation still works");
  } finally { close(db); }
});
