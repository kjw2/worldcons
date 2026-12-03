import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WorldconsCaseService } from "../lib/chatgpt-plugin/case-service";
import { clearRuntimeD1Bindings, setRuntimeD1Bindings } from "../lib/cloudflare/d1/runtime-binding";
import { runVectorRankedSearchPage } from "../lib/cloudflare/search-vector/ranked";
import type { RankedSearchPageInput } from "../lib/cloudflare/search-ranked";
import { handleWorldconsSearchRequest } from "../lib/integrations/cclrag2/provider-handler";
import { normalizeEcliQuery } from "../lib/search/ecli";
import { fullTextSearch, hybridSearch, semanticSearch } from "../lib/search/vector";
import { runtimePlatform, setRuntimePlatform } from "../lib/runtime/platform";
import { SqliteD1 } from "./helpers/e2e-core-fixture";

const ECLI = "ECLI:DE:BVerfG:2026:rk20261110.2bvr219726";
const OTHER_ECLI = "ECLI:DE:BVerfG:2026:rk20261111.2bvr219726";
const NOW = "2026-12-03T07:00:00.000Z";

function insert(db: SqliteD1, table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row);
  db.db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .run(...Object.values(row) as never[]);
}

/** Actual SQLite read-path fixture. Audit rows are authored directly; the
 * production NeuRIS write/immutability guards are tested by bverfg-neuris.test.
 * Reuse the exact table definitions so joins, JSON predicates and column names
 * execute against the production schema rather than a SQL-matching fake. */
function fixture() {
  const core = new SqliteD1();
  const search = new SqliteD1("search");
  const template = { ...core.rows("articles")[0] };
  core.db.exec("DELETE FROM articles; PRAGMA foreign_keys=OFF;");
  for (const [file, table] of [
    ["0017_bverfg_neuris_private_ownership.sql", "bverfg_neuris_promotions_v1"],
    ["0018_bverfg_neuris_restricted_release.sql", "bverfg_neuris_releases_v1"],
  ]) {
    const sql = readFileSync(new URL(`../d1/worldcons_core/${file}`, import.meta.url), "utf8");
    const ddl = sql.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\n\\);`, "u"))?.[0];
    assert.ok(ddl, `authored schema for ${table}`);
    core.db.exec(ddl);
  }
  let sequence = 0;
  function seed(options: {
    ecli?: string;
    identity?: "neuris" | "metadata" | "inventory" | "snapshot" | "none";
    state?: "published" | "withdrawn" | "draft";
    includeSearch?: boolean;
    freshness?: "current" | "stale";
    sourceKey?: string;
    canonicalUrl?: string;
  } = {}) {
    sequence += 1;
    const suffix = String(sequence).padStart(12, "0");
    const articleId = `aaaaaaaa-0000-4000-8000-${suffix}`;
    const versionId = `bbbbbbbb-0000-4000-8000-${suffix}`;
    const publicationId = `cccccccc-0000-4000-8000-${suffix}`;
    const sourceKey = options.sourceKey ?? "de-bverfg";
    const ecli = options.ecli ?? ECLI;
    const identity = options.identity ?? "neuris";
    const canonicalUrl = options.canonicalUrl ?? `https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE46753${sequence}601`;
    const sourceMetadata: Record<string, unknown> = {
      caseNumber: "2 BvR 2197/26",
      collection: { strategy: "official-neuris-api", publishable: true, sourceTextAvailable: true, sourceUrlVerified: true },
    };
    if (identity === "metadata") sourceMetadata.ecli = ecli;
    if (identity === "inventory") sourceMetadata.sourceInventory = { ecli };
    const article = {
      ...template, id: articleId, source_key: sourceKey, jurisdiction: "Germany",
      institution_name: "Bundesverfassungsgericht", original_language: "de", content_type: "decision",
      slug: `germany-ecli-fixture-${sequence}`, original_title: "2 BvR 2197/26",
      original_url: canonicalUrl, canonical_url: canonicalUrl, original_published_at: "2026-11-10T00:00:00.000Z",
      case_key: "2bvr219726", source_metadata: JSON.stringify(sourceMetadata), collection_publishable: 1,
    };
    insert(core, "articles", article);
    const versionColumns = new Set(core.db.prepare("PRAGMA table_info(article_content_versions_p3)").all().map(row => String(row.name)));
    const version = Object.fromEntries(Object.entries(article).filter(([key]) => versionColumns.has(key)));
    Object.assign(version, {
      id: versionId, article_id: articleId, revision: "1", content_hash: `version-hash-${sequence}`,
      provenance_actor_type: "llm", version_document_schema: "p3.article.v1", version_role: null,
      case_metadata_snapshot: null,
      case_identifiers_snapshot: identity === "snapshot" ? JSON.stringify([{ identifier_type: "ecli", raw_value: ecli }]) : null,
    });
    insert(core, "article_content_versions_p3", version);
    insert(core, "article_publications_p3", {
      id: publicationId, article_id: articleId, version_id: versionId, state: options.state ?? "published", revision: "1",
      decided_by_type: "system", reason: "Authored search fixture", created_at: NOW, updated_at: NOW,
    });
    insert(core, "legacy_version_freshness_classifications_v4", {
      version_id: versionId, article_id: articleId, freshness: options.freshness ?? "current",
      freshness_basis: "legacy_same_version", evidence: "{}", classified_at: NOW, classified_by: "fixture",
    });
    if (identity === "neuris") {
      const normalizeJobId = `normalize-${sequence}`;
      const evidenceHash = `evidence-${sequence}`;
      insert(core, "bverfg_neuris_promotions_v1", {
        article_id: articleId, normalize_job_id: normalizeJobId, canonical_url: canonicalUrl, ecli,
        decision_date: "2026-11-10", docket_keys: JSON.stringify(["2bvr219726"]), evidence_hash: evidenceHash,
        approval: "{}", promoted_at: NOW,
      });
      insert(core, "bverfg_neuris_releases_v1", {
        article_id: articleId, version_id: versionId, version_hash: version.content_hash,
        approval_key: `approval-${sequence}`, approval_hash: `approval-hash-${sequence}`,
        approval: JSON.stringify({ review: { evidenceHash, normalizeJobId } }), observation: "{}",
        article_metadata: JSON.stringify(sourceMetadata), version_metadata: JSON.stringify(sourceMetadata), released_at: NOW,
      });
    }
    if (options.includeSearch !== false) {
      insert(search, "search_documents", {
        article_id: articleId, source_key: sourceKey, jurisdiction: "Germany", language: "de", content_type: "decision",
        publication_state: "published", original_published_at: "2026-11-10T00:00:00.000Z", display_title: "2 BvR 2197/26",
        case_numbers: "2bvr219726", search_text: "constitutional freedom unrelated lexical terms ecli bverfg 2026",
        tags_text: "\u0001equality\u0001", updated_at: NOW,
      });
      insert(search, "search_fts", {
        article_id: articleId, title: "2 BvR 2197/26", case_numbers: "2bvr219726",
        search_text: "constitutional freedom unrelated lexical terms ecli bverfg 2026", tags_text: "equality",
      });
    }
    return { articleId, versionId, publicationId, ecli, slug: String(article.slug), canonicalUrl };
  }
  return {
    core, search, seed,
    async page(overrides: Partial<RankedSearchPageInput> = {}) {
      return runVectorRankedSearchPage({ core, d1: search, input: {
        query: ECLI, mode: "hybrid", limit: 10, count: "exact", referenceNow: NOW, ...overrides,
      } });
    },
    close() { clearRuntimeD1Bindings(); core.close(); search.close(); },
  };
}

test("full ECLI normalization preserves decision identity and rejects partial or non-identifier queries", () => {
  assert.equal(normalizeEcliQuery(`  ${ECLI}  `), ECLI.toLowerCase());
  assert.equal(normalizeEcliQuery(ECLI.toLowerCase()), ECLI.toLowerCase());
  assert.equal(normalizeEcliQuery("ＥＣＬＩ:ＤＥ:ＢＶｅｒｆＧ:２０２６:rk20261110.2bvr219726"), ECLI.toLowerCase());
  assert.notEqual(normalizeEcliQuery(ECLI), normalizeEcliQuery(OTHER_ECLI));
  assert.notEqual(normalizeEcliQuery("ECLI:FR:CC:2024:2024.1115.QPC"), normalizeEcliQuery("ECLI:FR:CC:2024:20241115.QPC"));
  for (const value of [null, 42, "", "ECLI:DE:BVerfG:2026", "2 BvR 2197/26", "기후변화 기본권", `${ECLI} extra`]) {
    assert.equal(normalizeEcliQuery(value), null, String(value));
  }
});

test("NeuRIS full ECLI resolves its sealed published version even when P3 omitted ECLI metadata", async t => {
  const f = fixture(); t.after(() => f.close());
  const target = f.seed();
  const sibling = f.seed({ ecli: OTHER_ECLI });
  const version = f.core.db.prepare("SELECT source_metadata,case_identifiers_snapshot FROM article_content_versions_p3 WHERE id=?").get(target.versionId)!;
  assert.doesNotMatch(String(version.source_metadata), /ecli/iu);
  assert.equal(version.case_identifiers_snapshot, null);
  for (const query of [ECLI, ECLI.toLowerCase(), ECLI.toUpperCase()]) {
    for (const mode of ["fulltext", "hybrid", "semantic"]) {
      const page = await f.page({ query, mode });
      assert.deepEqual(page.entries.map(entry => entry.id), [target.articleId]);
      assert.equal(page.retrievalMode, "exact-case");
      assert.equal(page.total, 1);
      assert.equal(page.hasMore, false);
    }
  }
  assert.deepEqual((await f.page({ query: OTHER_ECLI })).entries.map(entry => entry.id), [sibling.articleId]);
  const docket = await f.page({ query: "2 BvR 2197/26" });
  assert.deepEqual(new Set(docket.entries.map(entry => entry.id)), new Set([target.articleId, sibling.articleId]));
});

test("ECLI identity lookup supports immutable metadata, inventory and raw snapshot identifiers without punctuation collisions", async t => {
  const f = fixture(); t.after(() => f.close());
  const values = [
    ["metadata", "ECLI:FR:CC:2024:2024.1115.QPC"],
    ["inventory", "ECLI:FR:CC:2024:20241115.QPC"],
    ["snapshot", "ECLI:ES:TC:2026:123"],
  ] as const;
  for (const [identity, ecli] of values) f.seed({ identity, ecli });
  for (const [index, [, ecli]] of values.entries()) {
    const page = await f.page({ query: ecli.toLowerCase() });
    assert.equal(page.entries.length, 1);
    assert.equal(page.entries[0].id, `aaaaaaaa-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
  }
});

test("unknown ECLI produces an exact empty page without matching generic ECLI words or the same docket", async t => {
  const f = fixture(); t.after(() => f.close());
  f.seed(); f.seed({ ecli: OTHER_ECLI });
  const page = await f.page({ query: "ECLI:DE:BVerfG:2026:rk20261112.2bvr219726" });
  assert.deepEqual(page.entries, []);
  assert.equal(page.retrievalMode, "exact-case");
  assert.equal(page.total, 0);
  assert.equal(page.hasMore, false);
  assert.equal(page.totalIsExact, true);
});

test("ECLI matches require the exact immutable promotion/release tuple", async t => {
  for (const [name, sql] of [
    ["different version", "UPDATE bverfg_neuris_releases_v1 SET version_id='another-version'"],
    ["different hash", "UPDATE bverfg_neuris_releases_v1 SET version_hash='another-hash'"],
    ["different canonical URL", "UPDATE bverfg_neuris_promotions_v1 SET canonical_url='https://example.test/other'"],
    ["different source evidence", "UPDATE bverfg_neuris_promotions_v1 SET evidence_hash='another-evidence'"],
    ["different normalization job", "UPDATE bverfg_neuris_promotions_v1 SET normalize_job_id='another-job'"],
    ["no published release", "DELETE FROM bverfg_neuris_releases_v1"],
  ]) {
    await t.test(name, async child => {
      const f = fixture(); child.after(() => f.close()); f.seed();
      f.core.db.exec(sql);
      assert.deepEqual((await f.page()).entries, []);
    });
  }
});

test("ECLI cannot expose private, withdrawn, stale, unindexed or mutable-only article identity", async t => {
  for (const [name, options] of [
    ["withdrawn", { state: "withdrawn" }], ["draft", { state: "draft" }],
    ["stale", { freshness: "stale" }], ["unindexed", { includeSearch: false }],
    ["mutable-only identity", { identity: "none" }],
  ] as const) {
    await t.test(name, async child => {
      const f = fixture(); child.after(() => f.close()); const target = f.seed(options);
      if (name === "mutable-only identity") {
        f.core.db.prepare("UPDATE articles SET source_metadata=json_set(source_metadata,'$.ecli',?) WHERE id=?").run(ECLI, target.articleId);
      }
      assert.deepEqual((await f.page()).entries, []);
    });
  }
});

test("ECLI search preserves source, jurisdiction, language, type, tag, date and offset filters", async t => {
  const f = fixture(); t.after(() => f.close()); const target = f.seed();
  const matching = await f.page({ source: "de-bverfg", jurisdiction: "Germany", language: "de", contentType: "decision", tag: "equality" });
  assert.deepEqual(matching.entries.map(entry => entry.id), [target.articleId]);
  for (const input of [
    { source: "fr-conseil-constitutionnel" }, { jurisdiction: "France" }, { language: "fr" },
    { contentType: "opinion" }, { tag: "missing" }, { range: "today" }, { offset: 1 },
  ]) {
    assert.deepEqual((await f.page(input)).entries, [], JSON.stringify(input));
  }
});

test("ECLI routing retains Core/Search generation freshness checks", async t => {
  const f = fixture(); t.after(() => f.close()); const target = f.seed();
  insert(f.search, "e2e_search_generation_guards_v1", {
    article_id: target.articleId, generation_id: "unmatched-search-generation", generation_seq: 1,
    version_id: target.versionId, version_revision: 1, publication_id: target.publicationId, publication_revision: 1,
    publication_state: "published", policy_version: "fixture", projection_input_hash: "fixture-hash", fencing_token: 1,
    tombstone: 0, document_fingerprint: "fixture-document", fts_fingerprint: "fixture-fts", updated_at: NOW,
  });
  await assert.rejects(() => f.page(), /e2e\.public_projection_pending/u);
});

test("public search wrappers and the production ChatGPT service preserve exact ECLI success and no-match", async t => {
  const f = fixture(); t.after(() => f.close()); const target = f.seed(); f.seed({ ecli: OTHER_ECLI });
  const previousPlatform = runtimePlatform();
  setRuntimePlatform("cloudflare-worker");
  t.after(() => setRuntimePlatform(previousPlatform === "node" ? null : previousPlatform));
  setRuntimeD1Bindings({ worldcons_core: f.core, worldcons_search: f.search });
  for (const search of [fullTextSearch, semanticSearch, hybridSearch]) {
    const page = await search({ q: ECLI, pageSize: 10, includeViewCounts: false });
    assert.deepEqual(page.items.map(item => item.id), [target.articleId]);
    const miss = await search({ q: "ECLI:DE:BVerfG:2026:rk20261112.2bvr219726", pageSize: 10 });
    assert.deepEqual(miss.items, []);
    assert.equal(miss.pageInfo.hasMore, false);
  }
  const api = new WorldconsCaseService({ environment: {}, siteBaseUrl: "https://worldcons.example" });
  const page = await api.searchPage({ query: ECLI });
  assert.deepEqual(page.results.map(item => item.id), [target.slug]);
  assert.equal(page.hasMore, false);
  const miss = await api.searchPage({ query: "ECLI:DE:BVerfG:2026:rk20261112.2bvr219726" });
  assert.deepEqual(miss.results, []);
});

test("provider hybrid ECLI search bypasses configured embedding HTTP and returns exact published evidence", async t => {
  const f = fixture(); t.after(() => f.close());
  // Provider source attribution has its own NeuRIS E2E approval guard. Exercise
  // its ECLI preflight with a normal official-host snapshot; historical NeuRIS
  // identity resolution is exercised separately above, without faking approval.
  const target = f.seed({ identity: "metadata", canonicalUrl:
    "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/rk20261110_2bvr219726.html" });
  let fetchCalls = 0;
  const url = new URL("https://provider.example/api/search");
  url.searchParams.set("q", ECLI); url.searchParams.set("mode", "hybrid");
  const response = await handleWorldconsSearchRequest(new Request(url), {
    ENVIRONMENT: "test", PUBLIC_BASE_URL: "https://worldcons.example/api/cclrag2",
    EMBEDDING_PROVIDER: "gemini", SEMANTIC_SEARCH_ENABLED: "true", GEMINI_API_KEY: "fixture-unused-key",
    GEMINI_EMBEDDING_MODEL: "gemini-embedding-001",
  }, {
    coreBinding: f.core, searchBinding: f.search,
    fetcher: (async () => { fetchCalls += 1; throw new Error("ECLI must not request an embedding"); }) as typeof fetch,
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(fetchCalls, 0);
  assert.equal(body.databaseRetrievalMode, "exact-case");
  assert.equal(body.degraded, false);
  assert.deepEqual(body.items.map((item: { id: string }) => item.id), [target.articleId]);
});
