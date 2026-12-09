import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { setRuntimeD1Bindings, setRuntimeSearchVectorBinding, type D1RuntimeDatabase, type D1RuntimePreparedStatement } from "@/lib/cloudflare/d1/runtime-binding";
import { getEmbeddingReadiness, countMissingEmbeddings, runEmbeddingBacklog, hasIncompleteEmbeddingReadiness, classifyEmbeddingBackfillCompletion, type EmbeddingReadiness } from "@/lib/ingest/embedding-backlog";
import { nativeWorkflowOutcome } from "@/lib/cloudflare/ops-write/native-workflow-runs";
import { persistArticleEmbedding } from "@/lib/ingest/embedding-store";
import type { EmbeddingArtifact } from "@/lib/ai/embeddings";
import type { VectorizeIndexBinding } from "@/lib/cloudflare/search-vector/types";

const summary = {
  koreanTitle: "판결",
  summary: { coreSummary: ["핵심"], background: "배경", implications: "의미" },
  tags: ["헌법"],
  entities: [{ type: "court", normalizedName: "Court" }],
};

const artifact: EmbeddingArtifact = {
  vector: Array.from({ length: 1536 }, (_value, index) => index === 0 ? 1 : 0),
  provider: "gemini",
  model: "gemini-embedding-001",
  dimensions: 1536,
  inputHash: "a".repeat(64),
  generatedAt: "2026-09-29T00:00:00.000Z",
};

test("completed bounded re-verification is not an incomplete recovery; real gaps and failed receipts remain visible",()=>{
  const healthy:EmbeddingReadiness={missingArticleCount:15,verifiedPublicOnlyArticleCount:15,unresolvedArticleCount:0,
    publishedVersionCount:2480,missingPublishedArtifactCount:0,pendingPublishedRepairCount:0,failedPublishedRepairCount:0};
  for(const limitReached of [false,true]){
    const completed=classifyEmbeddingBackfillCompletion("completed",healthy,undefined,limitReached);
    assert.deepEqual(completed,{status:"completed",passLimitReached:limitReached});
    assert.equal(nativeWorkflowOutcome("embedding-backfill",{...completed,failed:0}),"success");
    for(const field of ["unresolvedArticleCount","missingPublishedArtifactCount","pendingPublishedRepairCount","failedPublishedRepairCount"] as const){
      const result=classifyEmbeddingBackfillCompletion("completed",{...healthy,[field]:1},undefined,limitReached);
      assert.equal(result.status,"deferred");
      assert.equal(nativeWorkflowOutcome("embedding-backfill",result),"deferred");
    }
    const deferred=classifyEmbeddingBackfillCompletion("deferred",healthy,"embedding.provider_wait",limitReached);
    assert.equal(deferred.status,"deferred");assert.equal(deferred.stoppedReason,"embedding.provider_wait");
    assert.equal(nativeWorkflowOutcome("embedding-backfill",{...deferred,failed:1}),"failed");
    assert.equal(classifyEmbeddingBackfillCompletion("unavailable",healthy,undefined,limitReached).status,"unavailable");
    assert.equal(classifyEmbeddingBackfillCompletion("completed",null,undefined,limitReached).status,"unavailable");
  }
});

function configure(database: D1RuntimeDatabase, vector: VectorizeIndexBinding | null = null) {
  setRuntimeD1Bindings({ worldcons_core: database });
  setRuntimeSearchVectorBinding(vector);
}

test("D1 candidate selection matches summarized/provenance/source/limit semantics", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE articles (
      id TEXT, source_key TEXT, status TEXT, summary_json TEXT, created_at TEXT,
      embedding_provider TEXT, embedding_model TEXT, embedding_dimensions INTEGER, embedding_input_hash TEXT
    );
    CREATE TABLE embedding_backlog_failures_v1 (
      article_id TEXT PRIMARY KEY, attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT,
      last_error_code TEXT, last_error_summary TEXT, exhausted_at TEXT, updated_at TEXT NOT NULL
    );
    INSERT INTO articles VALUES
      ('eligible-old', 'scotus', 'summarized', '{"koreanTitle":"one"}', '2026-01-01', NULL, NULL, NULL, NULL),
      ('eligible-wrong', 'scotus', 'summarized', '{"koreanTitle":"two"}', '2026-01-02', 'openai', 'wrong', 3, 'hash'),
      ('complete', 'scotus', 'summarized', '{"koreanTitle":"three"}', '2026-01-03', 'gemini', 'gemini-embedding-001', 1536, 'hash'),
      ('other-source', 'bverfg', 'summarized', '{"koreanTitle":"four"}', '2026-01-04', NULL, NULL, NULL, NULL),
      ('not-summarized', 'scotus', 'fetched', '{"koreanTitle":"five"}', '2026-01-05', NULL, NULL, NULL, NULL);
  `);
  const binding: D1RuntimeDatabase = {
    prepare(sql) {
      const statement = database.prepare(sql);
      let values: SQLInputValue[] = [];
      const chain: D1RuntimePreparedStatement = {
        bind(...args) { values = args as SQLInputValue[]; return chain; },
        async all<T>() {
          return { success: true, results: statement.all(...values) as unknown as T[] };
        },
      };
      return chain;
    },
  };
  configure(binding);
  assert.equal(await countMissingEmbeddings("scotus"), 2);
  const selected = await runEmbeddingBacklog({ sourceKey: "scotus", limit: 1 });
  assert.equal(selected.status, "completed");
  assert.equal(selected.scanned, 1);
  assert.equal(selected.skipped, 1, "valid D1 JSON parses while unconfigured provider execution is a no-vector skip");
  database.close();
});

test("embedding candidate read uses D1 summarized provenance predicate and source filter", async () => {
  let capturedQuery = "";
  let capturedValues: unknown[] = [];
  const database: D1RuntimeDatabase = {
    prepare(query) {
      capturedQuery = query;
      let values: unknown[] = [];
      const statement: D1RuntimePreparedStatement = {
        bind(...args) { values = args; capturedValues = args; return statement; },
        async all<T>() {
          if (query.startsWith("SELECT id, source_key")) {
            return { success: true, results: [{ id: "article-1", source_key: "scotus", summary_json: "not-json" }] as T[] };
          }
          return { success: true, results: [{ count: 1 }] as T[] };
        },
      };
      return statement;
    },
  };
  configure(database);
  assert.equal(await countMissingEmbeddings("scotus"), 1);
  assert.match(capturedQuery, /status = 'summarized'/u);
  assert.match(capturedQuery, /embedding_provider IS NULL/u);
  assert.match(capturedQuery, /embedding_model != 'gemini-embedding-001'/u);
  assert.match(capturedQuery, /embedding_dimensions != 1536/u);
  assert.match(capturedQuery, /embedding_input_hash IS NULL/u);
  assert.deepEqual(capturedValues, ["scotus"]);

  const backlog = await runEmbeddingBacklog({ limit: 3, sourceKey: "scotus" });
  assert.equal(backlog.status, "completed");
  assert.equal(backlog.skipped, 1, "malformed stored summary JSON is safely skipped");
  assert.match(capturedQuery, /ORDER BY created_at ASC LIMIT \?/u);
  assert.equal(typeof capturedValues[0], "string", "the failure-ledger due filter binds the current instant");
  assert.deepEqual(capturedValues.slice(1), ["scotus", 3]);
});

test("a persisted embedding failure ledger skips backoff/exhausted rows instead of burning the run budget", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE articles (
      id TEXT, source_key TEXT, status TEXT, summary_json TEXT, created_at TEXT,
      embedding_provider TEXT, embedding_model TEXT, embedding_dimensions INTEGER, embedding_input_hash TEXT
    );
    CREATE TABLE embedding_backlog_failures_v1 (
      article_id TEXT PRIMARY KEY, attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT,
      last_error_code TEXT, last_error_summary TEXT, exhausted_at TEXT, updated_at TEXT NOT NULL
    );
    INSERT INTO articles VALUES
      ('poison-backoff', 'scotus', 'summarized', '{"koreanTitle":"one"}', '2026-01-01', NULL, NULL, NULL, NULL),
      ('poison-exhausted', 'scotus', 'summarized', '{"koreanTitle":"two"}', '2026-01-02', NULL, NULL, NULL, NULL),
      ('healthy', 'scotus', 'summarized', '{"koreanTitle":"three"}', '2026-01-03', NULL, NULL, NULL, NULL);
    INSERT INTO embedding_backlog_failures_v1 VALUES
      ('poison-backoff', 1, '2099-01-01T00:00:00.000Z', 'embedding.backlog_failed', NULL, NULL, '2026-01-01T00:00:00.000Z'),
      ('poison-exhausted', 5, NULL, 'embedding.backlog_failed', NULL, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z');
  `);
  const binding: D1RuntimeDatabase = {
    prepare(sql) {
      const statement = database.prepare(sql);
      let values: SQLInputValue[] = [];
      const chain: D1RuntimePreparedStatement = {
        bind(...args) { values = args as SQLInputValue[]; return chain; },
        async all<T>() { return { success: true, results: statement.all(...values) as unknown as T[] }; },
        async run() { return { success: true, meta: { changes: Number(statement.run(...values).changes) } }; },
      };
      return chain;
    },
  };
  configure(binding);
  const result = await runEmbeddingBacklog({ sourceKey: "scotus", limit: 10 });
  assert.equal(result.scanned, 1, "only the healthy article is selected");
  assert.equal(result.failed, 0);
  database.close();
});

test("D1 embedding persistence updates provenance, artifact readiness, and published summary guard", async () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`
    CREATE TABLE articles (id TEXT PRIMARY KEY, status TEXT, summary_json TEXT, embedding_provider TEXT, embedding_model TEXT, embedding_dimensions INTEGER, embedding_input_hash TEXT, embedding_generated_at TEXT);
    CREATE TABLE article_content_versions_p3 (id TEXT PRIMARY KEY, article_id TEXT, content_hash TEXT, source_key TEXT, jurisdiction TEXT, content_type TEXT, original_language TEXT, original_published_at TEXT, summary_json TEXT);
    CREATE TABLE article_publications_p3 (id TEXT PRIMARY KEY, article_id TEXT, state TEXT, version_id TEXT);
    CREATE TABLE article_embedding_artifacts (article_version_id TEXT PRIMARY KEY, article_id TEXT, content_hash TEXT, provider TEXT, model TEXT, dimensions INTEGER, input_hash TEXT, generated_at TEXT, updated_at TEXT);
    ALTER TABLE articles ADD COLUMN review_state TEXT;
    ALTER TABLE articles ADD COLUMN lifecycle_review_state TEXT;
    ALTER TABLE articles ADD COLUMN lifecycle_attention_state TEXT;
    ALTER TABLE article_content_versions_p3 ADD COLUMN version_role TEXT;
    ALTER TABLE article_content_versions_p3 ADD COLUMN source_anchor_version_id TEXT;
    ALTER TABLE article_content_versions_p3 ADD COLUMN enrichment_source_content_hash TEXT;
    ALTER TABLE article_content_versions_p3 ADD COLUMN source_content_hash TEXT;
    CREATE TABLE legacy_version_freshness_classifications_v4(version_id TEXT PRIMARY KEY,freshness TEXT);
    CREATE TABLE case_catalog_publications_v1(article_id TEXT,state TEXT,source_anchor_version_id TEXT);
    CREATE TABLE published_embedding_repairs_v1(article_id TEXT PRIMARY KEY,version_id TEXT,verified_at TEXT,last_error TEXT,lease_token TEXT,next_attempt_at TEXT);
  `);
  const articleSummary = { koreanTitle: "판결", nested: { a: 1, b: 2 } };
  const versionSummary = { nested: { b: 2, a: 1 }, koreanTitle: "판결" };
  database.prepare("INSERT INTO articles(id,status,summary_json,embedding_provider,embedding_model,embedding_dimensions,embedding_input_hash,embedding_generated_at) VALUES (?, 'summarized', ?, NULL, NULL, NULL, NULL, NULL)").run("article-1", JSON.stringify(articleSummary));
  database.prepare("INSERT INTO article_content_versions_p3(id,article_id,content_hash,source_key,jurisdiction,content_type,original_language,original_published_at,summary_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "version-1", "article-1", "b".repeat(64), "scotus", "United States", "opinion", "en", null, JSON.stringify(versionSummary),
  );
  database.prepare("INSERT INTO article_publications_p3 VALUES (?, ?, 'published', ?)").run("publication-1", "article-1", "version-1");
  const binding: D1RuntimeDatabase = {
    prepare(sql) {
      const statement = database.prepare(sql);
      let values: SQLInputValue[] = [];
      const chain: D1RuntimePreparedStatement = {
        bind(...args) { values = args as SQLInputValue[]; return chain; },
        async all<T>() { return { success: true, results: statement.all(...values) as unknown as T[] }; },
        async run() {
          const result = statement.run(...values);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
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
  };
  const vector = {
    async query() { return { matches: [] }; },
    async upsert() { return {}; },
  } as unknown as VectorizeIndexBinding;
  configure(binding, vector);
  await persistArticleEmbedding("article-1", artifact);
  const storedArticle = database.prepare("SELECT embedding_provider, embedding_model, embedding_dimensions, embedding_input_hash FROM articles WHERE id = ?").get("article-1");
  assert.deepEqual({ ...storedArticle }, {
    embedding_provider: "gemini", embedding_model: "gemini-embedding-001", embedding_dimensions: 1536, embedding_input_hash: "a".repeat(64),
  });
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM article_embedding_artifacts WHERE article_version_id = ? AND content_hash = ?").get("version-1", "b".repeat(64))?.count, 1);
  const readiness = await getEmbeddingReadiness();
  assert.deepEqual(readiness, { missingArticleCount: 0, verifiedPublicOnlyArticleCount:0, unresolvedArticleCount:0, publishedVersionCount: 1, missingPublishedArtifactCount: 0, pendingPublishedRepairCount:0, failedPublishedRepairCount:0 });
  // The published version may be verified even when mutable Core never had
  // a summary or provenance. Never synthesize those mutable fields.
  database.exec("INSERT INTO legacy_version_freshness_classifications_v4 VALUES ('version-1','current')");
  database.prepare("INSERT INTO published_embedding_repairs_v1 VALUES ('article-1','version-1',?,NULL,NULL,NULL)").run(artifact.generatedAt);
  database.exec("UPDATE articles SET summary_json=NULL,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,embedding_input_hash=NULL,embedding_generated_at=NULL");
  const publicOnly=await getEmbeddingReadiness();
  assert.equal(publicOnly?.missingArticleCount,1);
  assert.equal(publicOnly?.verifiedPublicOnlyArticleCount,1);
  assert.equal(publicOnly?.unresolvedArticleCount,0);
  assert.equal(hasIncompleteEmbeddingReadiness(publicOnly!),false);
  database.exec("UPDATE published_embedding_repairs_v1 SET last_error='embedding.vector_pending'");
  const pending=await getEmbeddingReadiness();
  assert.equal(pending?.verifiedPublicOnlyArticleCount,0);
  assert.equal(pending?.unresolvedArticleCount,1);
  assert.equal(pending?.pendingPublishedRepairCount,1);
  assert.equal(hasIncompleteEmbeddingReadiness(pending!),true);
  database.exec("UPDATE published_embedding_repairs_v1 SET last_error='embedding.provider_deferred'");
  const failed=await getEmbeddingReadiness();
  assert.equal(failed?.failedPublishedRepairCount,1);
  assert.equal(hasIncompleteEmbeddingReadiness(failed!),true);
  database.exec("UPDATE published_embedding_repairs_v1 SET last_error=NULL,version_id='stale-version'");
  assert.equal((await getEmbeddingReadiness())?.verifiedPublicOnlyArticleCount,0);
  database.exec("UPDATE published_embedding_repairs_v1 SET version_id='version-1'; UPDATE articles SET review_state='needs_review'");
  assert.equal((await getEmbeddingReadiness())?.verifiedPublicOnlyArticleCount,0);
  database.exec("UPDATE articles SET review_state=NULL; UPDATE article_embedding_artifacts SET input_hash='not-a-valid-hash'");
  const malformed=await getEmbeddingReadiness();
  assert.equal(malformed?.missingPublishedArtifactCount,1);
  assert.equal(malformed?.verifiedPublicOnlyArticleCount,0);
  assert.equal(hasIncompleteEmbeddingReadiness(malformed!),true);
  database.close();
});

test("embedding readiness counts D1 article candidates and published provenance parity", async () => {
  let query = "";
  const database: D1RuntimeDatabase = {
    prepare(sql) {
      query = sql;
      const statement: D1RuntimePreparedStatement = {
        bind() { return statement; },
        async all<T>() {
          return { success: true, results: [{ missingArticleCount: 3, verifiedPublicOnlyArticleCount:1, publishedVersionCount: 8, missingPublishedArtifactCount: 2, pendingPublishedRepairCount:1, failedPublishedRepairCount:0 }] as T[] };
        },
      };
      return statement;
    },
  };
  configure(database);
  assert.deepEqual(await getEmbeddingReadiness(), {
    missingArticleCount: 3,
    verifiedPublicOnlyArticleCount: 1,
    unresolvedArticleCount: 2,
    publishedVersionCount: 8,
    missingPublishedArtifactCount: 2,
    pendingPublishedRepairCount: 1,
    failedPublishedRepairCount: 0,
  });
  assert.match(query, /a\.status = 'summarized'/u);
  assert.match(query, /article_publications_p3 p WHERE p\.state = 'published'/u);
  assert.match(query, /NOT EXISTS/u);
  assert.match(query, /e\.article_version_id = v\.id AND e\.article_id = v\.article_id AND e\.content_hash = v\.content_hash/u);
  assert.match(query, /e\.provider = 'gemini' AND e\.model = \? AND e\.dimensions = \?/u);
});

test("embedding persistence upserts matching published vector metadata and provenance", async () => {
  const statements: string[] = [];
  let writtenValues: unknown[][] = [];
  const nowSummary = JSON.stringify(summary);
  const version = {
    id: "version-1",
    article_id: "article-1",
    content_hash: "b".repeat(64),
    source_key: "scotus",
    jurisdiction: "United States",
    content_type: "opinion",
    original_language: "en",
    original_published_at: "2026-09-01T00:00:00.000Z",
    summary_json: JSON.stringify({ ...summary, summary: { ...summary.summary } }),
  };
  const database: D1RuntimeDatabase = {
    prepare(query) {
      statements.push(query);
      let values: unknown[] = [];
      const statement: D1RuntimePreparedStatement = {
        bind(...args) { values = args; return statement; },
        async all<T>() {
          if (query.includes("FROM articles WHERE id")) return { success: true, results: [{ id: "article-1", summary_json: nowSummary }] as T[] };
          return { success: true, results: [version] as T[] };
        },
        async run() { writtenValues.push(values); return { success: true, meta: { changes: 1 } }; },
      };
      return statement;
    },
    async batch(batchStatements) {
      writtenValues = batchStatements.map((statement) => statement as unknown as { values: unknown[] }).map((statement) => statement.values);
      return batchStatements.map(() => ({ success: true, meta: { changes: 1 } }));
    },
  };
  let vectors: Array<{ id: string; values: number[]; metadata?: Record<string, unknown> }> = [];
  const vector = {
    async query() { return { matches: [] }; },
    async upsert(items: Array<{ id: string; values: number[]; metadata?: Record<string, unknown> }>) { vectors = items; return {}; },
  } as unknown as VectorizeIndexBinding;
  configure(database, vector);

  await persistArticleEmbedding("article-1", artifact);
  assert.equal(vectors.length, 1);
  assert.equal(vectors[0]?.id, "article-1");
  assert.deepEqual(vectors[0]?.values, artifact.vector);
  assert.deepEqual(vectors[0]?.metadata, {
    articleVersionId: "version-1",
    contentHash: "b".repeat(64),
    provider: "gemini",
    model: "gemini-embedding-001",
    dimensions: 1536,
    inputHash: "a".repeat(64),
    generatedAt: artifact.generatedAt,
    projectionVersion: 1,
    sourceKey: "scotus",
    jurisdiction: "United States",
    contentType: "opinion",
    language: "en",
    publishedEpoch: Date.parse("2026-09-01T00:00:00.000Z"),
  });
  assert.match(statements[0] ?? "", /SELECT id, summary_json FROM articles/u);
  assert.match(statements[1] ?? "", /article_publications_p3/u);
  assert.match(statements[2] ?? "", /UPDATE articles SET embedding_provider/u);
  assert.match(statements[3] ?? "", /INSERT INTO article_embedding_artifacts/u);
  assert.equal(JSON.stringify(writtenValues).includes(JSON.stringify(artifact.vector)), false, "D1 stores provenance only, never vector values");
});

test("embedding persistence does not match malformed or null-mismatched published summaries", async () => {
  for (const publishedSummary of ["not-json", null]) {
    let vectorUpserts = 0;
    const database: D1RuntimeDatabase = {
      prepare(query) {
        const statement: D1RuntimePreparedStatement = {
          bind() { return statement; },
          async all<T>() {
            if (query.includes("FROM articles WHERE id")) return { success: true, results: [{ id: "article-1", summary_json: JSON.stringify(summary) }] as T[] };
            return { success: true, results: [{
              id: "version-1", article_id: "article-1", content_hash: "b".repeat(64), source_key: "scotus",
              jurisdiction: "United States", content_type: "opinion", original_language: "en",
              original_published_at: null, summary_json: publishedSummary,
            }] as T[] };
          },
          async run() { return { success: true, meta: { changes: 1 } }; },
        };
        return statement;
      },
      async batch(statements) { return statements.map(() => ({ success: true, meta: { changes: 1 } })); },
    };
    const vector = { async query() { return { matches: [] }; }, async upsert() { vectorUpserts += 1; return {}; } } as unknown as VectorizeIndexBinding;
    configure(database, vector);
    await persistArticleEmbedding("article-1", artifact);
    assert.equal(vectorUpserts, 0);
  }
});

test("embedding persistence skips artifact/vector when published summary differs", async () => {
  let batchSize = 0;
  let vectorUpserts = 0;
  const database: D1RuntimeDatabase = {
    prepare(query) {
      const statement: D1RuntimePreparedStatement = {
        bind() { return statement; },
        async all<T>() {
          if (query.includes("FROM articles WHERE id")) return { success: true, results: [{ id: "article-1", summary_json: JSON.stringify(summary) }] as T[] };
          return { success: true, results: [{
            id: "version-1", article_id: "article-1", content_hash: "b".repeat(64), source_key: "scotus",
            jurisdiction: "United States", content_type: "opinion", original_language: "en",
            original_published_at: null, summary_json: JSON.stringify({ ...summary, koreanTitle: "old" }),
          }] as T[] };
        },
        async run() { return { success: true, meta: { changes: 1 } }; },
      };
      return statement;
    },
    async batch(statements) { batchSize = statements.length; return statements.map(() => ({ success: true, meta: { changes: 1 } })); },
  };
  const vector = { async query() { return { matches: [] }; }, async upsert() { vectorUpserts += 1; return {}; } } as unknown as VectorizeIndexBinding;
  configure(database, vector);
  await persistArticleEmbedding("article-1", artifact);
  assert.equal(batchSize, 0);
  assert.equal(vectorUpserts, 0);
});
