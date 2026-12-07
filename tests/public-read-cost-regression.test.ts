import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createD1ArticleReadRepository } from "../lib/article-reads/d1-repository";
import type { D1RuntimeDatabase, D1RuntimePreparedStatement } from "../lib/cloudflare/d1/runtime-binding";
import { runWithRequestLocalTagCandidates } from "../lib/cloudflare/d1/request-local-tag-cache";
import { createD1ReadCost, wrapD1BindingWithReadCost } from "../lib/cloudflare/d1/read-cost";
import { createD1ReferenceReadRepository } from "../lib/reference-reads/d1-repository";

/**
 * Regression gate for the 2026-11-22 public `/list` cost spike.
 *
 * The measured incident scanned ~10k article rows per request with a per-row
 * `json_extract(source_metadata, '$.collection.publishable')`. These tests fail
 * if:
 *
 *  - the public candidate SQL goes back to parsing JSON per row;
 *  - a deep page falls back to materializing the bounded legacy corpus;
 *  - the query plan stops using an index;
 *  - D1 `meta.rows_read` accounting silently stops being exposed.
 */

interface Captured {
  sql: string;
  params: unknown[];
}

function binding(sqlite: DatabaseSync, captured?: Captured[]): D1RuntimeDatabase {
  return {
    prepare(sql: string): D1RuntimePreparedStatement {
      const statement = sqlite.prepare(sql);
      let params: unknown[] = [];
      return {
        bind(...values: unknown[]) {
          params = values;
          return this;
        },
        async all<T>() {
          captured?.push({ sql, params });
          const results = statement.all(...(params as SQLInputValue[])) as T[];
          return { success: true, results, meta: { rows_read: results.length } };
        },
      };
    },
  };
}

function createCore() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../d1/worldcons_core/0001_init.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../d1/worldcons_core/0013_public_list_publishable.sql", import.meta.url), "utf8"));
  sqlite.exec(readFileSync(new URL("../d1/worldcons_core/0014_public_list_publishable_sync.sql", import.meta.url), "utf8"));
  return sqlite;
}

function seed(sqlite: DatabaseSync, count = 600) {
  const insertArticle = sqlite.prepare(`INSERT INTO articles(
    id,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,
    original_title,original_published_at,discovered_at,fetched_at,summarized_at,status,slug,source_metadata,created_at,updated_at
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertVersion = sqlite.prepare(`INSERT INTO article_content_versions_p3(
    id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,
    content_type,original_url,canonical_url,original_language,original_published_at,created_at,
    version_role,source_anchor_version_id,enrichment_source_content_hash
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertPublication = sqlite.prepare(`INSERT INTO article_publications_p3(
    id,article_id,state,version_id,revision,decided_by_type,reason,created_at,updated_at
  ) VALUES (?,?,?,?,?,?,?,?,?)`);
  for (let index = 0; index < count; index += 1) {
    const id = `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`;
    const slug = `case-${index}`;
    const publishedAt = new Date(Date.UTC(2026, 0, 1, 0, 0, count - index)).toISOString();
    insertArticle.run(
      id,
      index % 2 === 0 ? "us-scotus" : "de-bverfg",
      index % 2 === 0 ? "United States" : "Germany",
      index % 2 === 0 ? "SCOTUS" : "BVerfG",
      "decision",
      `https://example.test/${slug}`,
      `https://example.test/${slug}`,
      "en",
      `Title ${index}`,
      publishedAt,
      publishedAt,
      publishedAt,
      publishedAt,
      "summarized",
      slug,
      JSON.stringify({ collection: { publishable: true } }),
      publishedAt,
      publishedAt,
    );
    insertVersion.run(
      `version-${index}`,
      id,
      "1",
      `hash-${index}`,
      "import",
      slug,
      index % 2 === 0 ? "us-scotus" : "de-bverfg",
      index % 2 === 0 ? "United States" : "Germany",
      index % 2 === 0 ? "SCOTUS" : "BVerfG",
      "decision",
      `https://example.test/${slug}`,
      `https://example.test/${slug}`,
      "en",
      publishedAt,
      publishedAt,
      "enrichment_full",
      null,
      null,
    );
    insertPublication.run(`publication-${index}`, id, "published", `version-${index}`, "1", "system", "fixture", publishedAt, publishedAt);
  }
}

function tagLookupCount(captured: Captured[]): number {
  return captured.filter((entry) => entry.sql.includes("select id from tags where slug = ? or name = ?")).length;
}

function tagArticleIdLookupCount(captured: Captured[]): number {
  return captured.filter((entry) => entry.sql.includes("from article_tags where tag_id in")).length;
}

function nowIso() {
  return new Date().toISOString();
}

function seedTag(sqlite: DatabaseSync, articleIndexes: number[]) {
  sqlite
    .prepare("INSERT INTO tags(id,slug,name,normalized_name,type,article_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run("tag-1", "first-amendment", "First Amendment", "First Amendment", "article", articleIndexes.length, nowIso(), nowIso());
  const insert = sqlite.prepare("INSERT INTO article_tags(article_id,tag_id,confidence,created_at) VALUES(?,?,?,?)");
  for (const index of articleIndexes) {
    insert.run(`00000000-0000-4000-a000-${String(index).padStart(12, "0")}`, "tag-1", 0.9, nowIso());
  }
}

test("public list candidate SQL uses the materialized predicate and a bounded window", async () => {
  const sqlite = createCore();
  seed(sqlite);
  const captured: Captured[] = [];
  const cost = createD1ReadCost();
  const repository = createD1ArticleReadRepository({
    binding: wrapD1BindingWithReadCost(binding(sqlite, captured), cost),
    fastList: true,
    maxRows: 10_000,
  });

  const firstPage = await repository.listArticles({ page: 1, pageSize: 10, count: "none" });
  assert.equal(firstPage.items.length, 10);
  assert.equal(firstPage.pageInfo.totalIsExact, false);
  assert.equal(cost.rowsReadAvailable, true);
  assert.ok(cost.rowsRead <= 2 * (10 + 60 + 60 + 1), `one page must stay below the window budget, read ${cost.rowsRead} rows`);

  const candidate = captured.find((entry) => entry.sql.includes("from articles a indexed by articles_public_list_idx"));
  assert.ok(candidate, "the bounded public candidate SQL must be issued");
  assert.match(candidate.sql, /a\.collection_publishable = 1/);
  assert.doesNotMatch(candidate.sql, /json_extract|json_type/, "the public list path must not parse JSON per row");
  assert.match(candidate.sql, /limit \? offset \?/);

  const [windowSize, windowOffset] = candidate.params.slice(-2) as [number, number];
  assert.equal(windowOffset, 0, "the first page reads from the beginning");
  assert.ok(windowSize <= 10 + 60 + 60 + 1, `first page window must stay page-sized, got ${windowSize}`);

  const sqliteRows = sqlite.prepare(candidate.sql).all(...(candidate.params as SQLInputValue[]));
  assert.ok(sqliteRows.length <= windowSize, "the authored window must bound the rows materialized in JS");

  const plan = sqlite
    .prepare(`EXPLAIN QUERY PLAN ${candidate.sql}`)
    .all(...(candidate.params as SQLInputValue[]))
    .map((row) => String((row as { detail?: unknown }).detail ?? ""))
    .join("\n");
  assert.match(plan, /USING (COVERING )?INDEX/i, `the public list candidate read must use an index, plan was:\n${plan}`);
});

test("deep public list pages stay page-sized instead of loading the bounded corpus", async () => {
  const sqlite = createCore();
  seed(sqlite);
  const captured: Captured[] = [];
  const repository = createD1ArticleReadRepository({ binding: binding(sqlite, captured), fastList: true, maxRows: 10_000 });

  const result = await repository.listArticles({ page: 50, pageSize: 10, count: "none" });
  assert.equal(result.items.length, 10);

  const candidate = captured.find((entry) => entry.sql.includes("from articles a indexed by articles_public_list_idx"));
  assert.ok(candidate);
  const [windowSize, windowOffset] = candidate.params.slice(-2) as [number, number];
  assert.equal(windowOffset, (50 - 1) * 10 - 60, "the SQL offset is the requested page minus the bounded lookbehind");
  assert.ok(windowSize <= 10 + 60 + 60 + 1, "deep pages must not request the whole corpus");
  const sqliteRows = sqlite.prepare(candidate.sql).all(...(candidate.params as SQLInputValue[]));
  assert.ok(sqliteRows.length <= windowSize);
});

test("legacy exact-count list reads push the materialized publishability predicate into SQL", async () => {
  const sqlite = createCore();
  seed(sqlite);
  const captured: Captured[] = [];
  const repository = createD1ArticleReadRepository({ binding: binding(sqlite, captured), maxRows: 10_000 });

  await repository.listArticles({ source: "us-scotus", pageSize: 10, count: "exact" });
  const read = captured.find((entry) => entry.sql.includes("from articles where") && entry.sql.includes("source_key = ?"));
  assert.ok(read, "the legacy exact read must be issued");
  assert.ok(read.params.includes(1), "collection_publishable = 1 must be a bound SQL predicate");
});

test("production source-filtered exact reads do not enumerate all publication heads, and ID hydration stays indexed", async () => {
  const sqlite = createCore();
  seed(sqlite, 600);
  const captured: Captured[] = [];
  const production = createD1ArticleReadRepository({ binding: binding(sqlite, captured), fastList: true, maxRows: 10_000 });
  const legacy = createD1ArticleReadRepository({ binding: binding(sqlite), fastList: false, maxRows: 10_000 });
  const filters = { source: "de-bverfg", page: 2, pageSize: 10, count: "exact" as const, includeViewCounts: false };
  assert.deepEqual(await production.listArticles(filters), await legacy.listArticles(filters));
  assert.ok(captured.some(entry => entry.sql.includes("from article_publications_p3 p") &&
    entry.sql.includes("a.source_key = ?") && entry.sql.includes("a.collection_publishable = 1")));
  assert.ok(!captured.some(entry => entry.sql.includes("from article_publications_p3 where") &&
    !entry.sql.includes("article_id in")), "source filter must not enumerate the full published corpus");
  assert.ok(!captured.some(entry => entry.sql.includes("from articles where") && entry.sql.includes("id in")));
  captured.length = 0;
  const ids = Array.from({ length: 60 }, (_, index) =>
    `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`);
  const constrained = { ...filters, ids };
  assert.deepEqual(await production.listArticles(constrained), await legacy.listArticles(constrained));
  const probes = captured.filter(entry => entry.sql.includes("from articles indexed by articles_id_source_key_v4_key"));
  assert.ok(probes.length > 0, "ID batches must use the exact identity index");
  for (const probe of probes) {
    const details = sqlite.prepare("EXPLAIN QUERY PLAN " + probe.sql).all(...(probe.params as SQLInputValue[]))
      .map(row => String(row.detail));
    assert.ok(details.some(detail => /SEARCH articles USING INDEX articles_id_source_key_v4_key.*id=\?/.test(detail)), details.join("\n"));
  }
  sqlite.close();
});

test("D1 read-cost probe accumulates result.meta.rows_read and flags missing metadata", async () => {
  const cost = createD1ReadCost();
  const fake = {
    prepare() {
      return {
        bind() {
          return this;
        },
        async all() {
          return { success: true, results: [], meta: { rows_read: 7 } };
        },
      };
    },
  } as unknown as D1RuntimeDatabase;
  const wrapped = wrapD1BindingWithReadCost(fake, cost);
  await wrapped.prepare("select 1").bind(1).all();
  await wrapped.prepare("select 2").bind(2).all();
  assert.equal(cost.rowsRead, 14);
  assert.equal(cost.queries, 2);
  assert.equal(cost.rowsReadAvailable, true);

  const missing = createD1ReadCost();
  const noMeta = {
    prepare() {
      return {
        bind() {
          return this;
        },
        async all() {
          return { success: true, results: [] };
        },
      };
    },
  } as unknown as D1RuntimeDatabase;
  await wrapD1BindingWithReadCost(noMeta, missing).prepare("select 1").bind().all();
  assert.equal(missing.rowsReadAvailable, false);
});

test("query-only public list reads stay on the bounded candidate window", async () => {
  const sqlite = createCore();
  seed(sqlite);
  const captured: Captured[] = [];
  const repository = createD1ArticleReadRepository({
    binding: binding(sqlite, captured),
    fastList: true,
    maxRows: 10_000,
  });

  const result = await repository.listArticles({
    q: "unused list query",
    page: 1,
    pageSize: 10,
    count: "none",
    includeViewCounts: false,
  });
  assert.equal(result.items.length, 10);
  assert.equal(result.pageInfo.totalIsExact, false);

  assert.ok(
    captured.some((entry) => entry.sql.includes("from articles a indexed by articles_public_list_idx")),
    "q on the crawlable list must use the bounded candidate query",
  );
  assert.ok(
    !captured.some((entry) => entry.sql.includes("from articles where")),
    "q must not materialize the full public candidate corpus",
  );
  assert.ok(
    !captured.some((entry) => entry.sql.includes("from article_publications_p3 where")),
    "q must not read every published P3 head through the legacy composition",
  );

  const [windowSize, windowOffset] = captured
    .find((entry) => entry.sql.includes("from articles a indexed by articles_public_list_idx"))!
    .params as [number, number];
  assert.equal(windowOffset, 0);
  assert.ok(windowSize <= 10 + 60 + 60 + 1, `the q window must stay page-sized, got ${windowSize}`);

  const exactCaptured: Captured[] = [];
  const exactRepository = createD1ArticleReadRepository({
    binding: binding(sqlite, exactCaptured),
    fastList: true,
    maxRows: 10_000,
  });
  const exact = await exactRepository.listArticles({ q: "unused list query", pageSize: 10, count: "exact" });
  assert.equal(exact.pageInfo.totalIsExact, true);
  assert.ok(
    !exactCaptured.some((entry) => entry.sql.includes("from articles a indexed by articles_public_list_idx")),
    "an explicit exact count keeps the legacy composition",
  );
});

test("the crawlable /list surface never requests a full exact count and keeps filter data on a plain cache", () => {
  const listPage = readFileSync(new URL("../app/list/page.tsx", import.meta.url), "utf8");
  assert.match(listPage, /getListFilterData = plainUnstableCache\(/);
  assert.match(listPage, /getListArticles = freshnessAwarePublicCache\(/);
  assert.match(listPage, /count: "none" as const/);
  assert.match(
    listPage,
    /jsonGuardBatching: process\.env\.WORLDCONS_LIST_JSON_GUARD_BATCHING_ENABLED === "true"/,
    "the JSON1 guard opt-in must stay scoped to the /list surface and default off",
  );
  assert.doesNotMatch(listPage, /count: countFromJurisdictions \? "none" : "exact"/);
  const homeRange = readFileSync(new URL("../app/api/home/range/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(homeRange, /count: "exact"/);
  assert.match(homeRange, /getHomeRangeJurisdictionCounts = plainUnstableCache\(/);
  assert.match(homeRange, /tags: \[PUBLIC_ARTICLE_COUNTS_CACHE_TAG\]/);
  assert.doesNotMatch(homeRange, /listJurisdictionArticleCounts\(\[\], \{ range: filters\.range \}\)/);
  const homePage = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(homePage, /getHomeJurisdictionArticleCounts = plainUnstableCache\(/);
  assert.match(homePage, /tags: \[PUBLIC_ARTICLE_COUNTS_CACHE_TAG\]/);
  assert.doesNotMatch(homePage, /listJurisdictionArticleCounts\(jurisdictions\)/);
});

test("tag-filter resolution uses one bounded tags lookup instead of slug+name scans", async () => {
  const sqlite = createCore();
  const captured: Captured[] = [];
  const repository = createD1ArticleReadRepository({
    binding: binding(sqlite, captured),
    maxRows: 10_000,
  });

  const result = await repository.listArticles({ tag: "missing-tag", count: "none" });
  assert.deepEqual(result.items, []);
  assert.equal(captured.length, 1, "an absent tag must stop after one lookup");
  assert.match(captured[0].sql, /select id from tags where slug = \? or name = \? order by id limit \?/);
  assert.deepEqual(captured[0].params, ["missing-tag", "missing-tag", 10_001]);
});

test("simultaneous list and popular tag reads share one request-local candidate lookup", async () => {
  const sqlite = createCore();
  try {
    seed(sqlite, 12);
    seedTag(sqlite, [0, 1, 2, 3, 4, 5, 6, 7]);
    const captured: Captured[] = [];
    const repository = createD1ArticleReadRepository({
      binding: binding(sqlite, captured),
      fastList: true,
      maxRows: 10_000,
    });

    const [listed, popular] = await runWithRequestLocalTagCandidates(() =>
      Promise.all([
        repository.listArticles({ tag: "first-amendment", pageSize: 10, count: "none" }),
        repository.listTopViewedArticles(5, { tag: "first-amendment" }),
      ]),
    );

    assert.equal(listed.items.length, 8);
    assert.deepEqual(popular.map((item) => item.slug), listed.items.slice(0, 5).map((item) => item.slug));
    assert.equal(tagLookupCount(captured), 1, "the tag alias must be resolved once per request");
    assert.equal(tagArticleIdLookupCount(captured), 1, "the tag article ids must be read once per request");
  } finally {
    sqlite.close();
  }
});

test("scoped tag candidates use name aliases, cache empty results, and clean up rejections", async () => {
  const sqlite = createCore();
  try {
    seed(sqlite, 12);
    seedTag(sqlite, [0, 1, 2, 3, 4, 5]);
    const captured: Captured[] = [];
    const repository = createD1ArticleReadRepository({
      binding: binding(sqlite, captured),
      fastList: true,
      maxRows: 10_000,
    });

    const [aliasList, aliasPopular] = await runWithRequestLocalTagCandidates(() =>
      Promise.all([
        repository.listArticles({ tag: "First Amendment", pageSize: 10, count: "none" }),
        repository.listTopViewedArticles(5, { tag: "First Amendment" }),
      ]),
    );
    assert.equal(aliasList.items.length, 6);
    assert.deepEqual(aliasPopular.map((item) => item.slug), aliasList.items.slice(0, 5).map((item) => item.slug));
    assert.equal(tagLookupCount(captured), 1);
    assert.equal(tagArticleIdLookupCount(captured), 1);

    captured.length = 0;
    const [emptyList, emptyPopular] = await runWithRequestLocalTagCandidates(() =>
      Promise.all([
        repository.listArticles({ tag: "missing-tag", pageSize: 10, count: "none" }),
        repository.listTopViewedArticles(5, { tag: "missing-tag" }),
      ]),
    );
    assert.deepEqual(emptyList.items, []);
    assert.deepEqual(emptyPopular, []);
    assert.equal(tagLookupCount(captured), 1, "an empty tag result must still be cached within the scope");
    assert.equal(tagArticleIdLookupCount(captured), 0);

    const base = binding(sqlite);
    let tagAttempts = 0;
    const flaky = {
      prepare(sql: string): D1RuntimePreparedStatement {
        if (sql.includes("select id from tags where slug = ? or name = ?")) {
          tagAttempts += 1;
          if (tagAttempts === 1) {
            return {
              bind() {
                return this;
              },
              async all() {
                throw new Error("transient_tag_lookup");
              },
            };
          }
        }
        return base.prepare(sql);
      },
    } as D1RuntimeDatabase;
    const retrying = createD1ArticleReadRepository({ binding: flaky, fastList: true, maxRows: 10_000 });
    await runWithRequestLocalTagCandidates(async () => {
      await assert.rejects(retrying.listArticles({ tag: "first-amendment", count: "none" }), /transient_tag_lookup/);
      const recovered = await retrying.listArticles({ tag: "first-amendment", count: "none" });
      assert.equal(recovered.items.length, 6, "a rejected lookup must not poison the rest of the request");
    });
    assert.equal(tagAttempts, 2, "the failed promise must be removed so the next read retries");
  } finally {
    sqlite.close();
  }
});

test("tag pagination preflight uses the raw slug/name membership upper bound", async () => {
  const sqlite = createCore();
  try {
    seed(sqlite, 12);
    seedTag(sqlite, [0, 1, 2, 3, 4, 5]);
    const captured: Captured[] = [];
    const repository = createD1ArticleReadRepository({
      binding: binding(sqlite, captured),
      fastList: true,
      maxRows: 10_000,
    });
    const probe = repository.tagHasMembershipAtOffset;
    assert.equal(typeof probe, "function");

    sqlite
      .prepare("INSERT INTO tags(id,slug,name,normalized_name,type,article_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
      .run("tag-empty", "empty-tag", "Empty Tag", "Empty Tag", "article", 0, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");

    assert.equal(await probe!("first-amendment", 5), true, "the last raw member is still in range");
    assert.equal(await probe!("first-amendment", 6), false, "offset == raw membership is out of range");
    assert.equal(await probe!("First Amendment", 5), true, "the name alias must share the slug union");
    assert.equal(await probe!("missing-tag", 0), false, "a missing tag has an empty membership bound");
    assert.equal(await probe!("empty-tag", 0), false, "an existing tag with zero members has an empty bound");
    assert.ok(
      !captured.some((entry) => entry.sql.includes("from articles where")),
      "the upper-bound probe must not read the article corpus",
    );
  } finally {
    sqlite.close();
  }
});

test("tag pagination preflight bounds deep offsets with one indexed membership probe", async () => {
  const sqlite = createCore();
  try {
    seed(sqlite, 12);
    seedTag(sqlite, [0, 1, 2, 3, 4, 5]);
    const captured: Captured[] = [];
    const repository = createD1ArticleReadRepository({
      binding: binding(sqlite, captured),
      fastList: true,
      maxRows: 4,
    });

    assert.equal(await repository.tagHasMembershipAtOffset!("first-amendment", 5), true);
    const deepRead = captured.find((entry) => entry.sql.includes("from article_tags where tag_id in"));
    assert.ok(deepRead, "deep offsets must use one bounded membership probe");
    assert.match(deepRead.sql, /limit 1 offset \?$/);
    assert.deepEqual(deepRead.params.slice(-1), [5]);

    captured.length = 0;
    assert.equal(await repository.tagHasMembershipAtOffset!("first-amendment", 6), false);
  } finally {
    sqlite.close();
  }
});

test("empty list pages never report the requested offset as a lower-bound total", async () => {
  const sqlite = createCore();
  try {
    seed(sqlite, 12);
    seedTag(sqlite, [0, 1, 2, 3, 4, 5]);
    const repository = createD1ArticleReadRepository({
      binding: binding(sqlite),
      fastList: true,
      maxRows: 10_000,
    });

    const tagged = await repository.listArticles({
      tag: "first-amendment",
      page: 5,
      pageSize: 10,
      count: "none",
      includeViewCounts: false,
    });
    assert.deepEqual(tagged.items, []);
    assert.equal(tagged.pageInfo.total, 0, "an empty tag page must not claim 40 rows");
    assert.equal(tagged.pageInfo.hasMore, false);

    const unfiltered = await repository.listArticles({
      page: 5,
      pageSize: 10,
      count: "none",
      includeViewCounts: false,
    });
    assert.deepEqual(unfiltered.items, []);
    assert.equal(unfiltered.pageInfo.total, 0, "an empty fast-path page must not claim 40 rows");
    assert.equal(unfiltered.pageInfo.hasMore, false);
  } finally {
    sqlite.close();
  }
});

test("tag candidate reuse never crosses request scopes or runs without a scope", async () => {
  const sqlite = createCore();
  try {
    seed(sqlite, 12);
    seedTag(sqlite, [0, 1, 2, 3, 4, 5]);
    const captured: Captured[] = [];
    const repository = createD1ArticleReadRepository({
      binding: binding(sqlite, captured),
      fastList: true,
      maxRows: 10_000,
    });

    await repository.listArticles({ tag: "first-amendment", count: "none" });
    await repository.listArticles({ tag: "first-amendment", count: "none" });
    assert.equal(tagLookupCount(captured), 2, "no implicit global cache may exist outside a request scope");

    captured.length = 0;
    await Promise.all([
      runWithRequestLocalTagCandidates(() => repository.listArticles({ tag: "first-amendment", count: "none" })),
      runWithRequestLocalTagCandidates(() => repository.listArticles({ tag: "first-amendment", count: "none" })),
    ]);
    assert.equal(tagLookupCount(captured), 2, "independent request scopes must not share tag candidates");
    assert.equal(tagArticleIdLookupCount(captured), 2);
  } finally {
    sqlite.close();
  }
});

test("jurisdiction counts use the materialized publishable predicate with JSON parity", async () => {
  const sqlite = createCore();
  seed(sqlite);
  const update = sqlite.prepare("update articles set source_metadata = ? where id = ?");
  const idFor = (index: number) => `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`;
  const variants: Array<string | null> = [
    JSON.stringify({ collection: { publishable: true } }),
    JSON.stringify({ collection: { publishable: "true" } }),
    JSON.stringify({ collection: { publishable: false } }),
    JSON.stringify({ collection: { publishable: 1 } }),
    JSON.stringify({ collection: { publishable: 0 } }),
    JSON.stringify({ collection: {} }),
    JSON.stringify({}),
    null,
  ];
  variants.forEach((value, index) => update.run(value, idFor(index)));

  const jsonPredicate = `(
    json_type(source_metadata, '$.collection.publishable') = 'true'
    OR (
      json_type(source_metadata, '$.collection.publishable') = 'text'
      AND json_extract(source_metadata, '$.collection.publishable') = 'true'
    )
  )`;
  const legacy = (sqlite.prepare(`select count(*) as n from articles where ${jsonPredicate}`).get() as { n: number }).n;
  const materialized = (sqlite.prepare("select count(*) as n from articles where collection_publishable = 1").get() as { n: number }).n;
  assert.equal(materialized, legacy, "the stored flag must match the JSON1 predicate for every valid JSON shape");

  const malformedId = idFor(variants.length);
  update.run("not json", malformedId);
  const malformedFlag = sqlite.prepare("select collection_publishable as flag from articles where id = ?").get(malformedId) as { flag: number };
  assert.equal(malformedFlag.flag, 0, "malformed metadata is conservatively unpublishable");
  assert.throws(
    () => sqlite.prepare(`select count(*) from articles where ${jsonPredicate}`).get(),
    /malformed JSON/i,
    "the legacy JSON predicate raises on malformed metadata; the materialized flag does not",
  );

  const captured: Captured[] = [];
  const repository = createD1ReferenceReadRepository({ binding: binding(sqlite, captured) });
  const counts = await repository.listJurisdictionArticleCounts(["United States"]);
  assert.equal(typeof counts["United States"], "number");
  const countSql = captured.find((entry) => /with eligible/i.test(entry.sql));
  assert.ok(countSql, "the jurisdiction count query must be issued");
  assert.match(countSql.sql, /a\.collection_publishable/);
  assert.match(countSql.sql, /collection_publishable = 1/);
  assert.doesNotMatch(countSql.sql, /json_extract|json_type/, "the aggregate must not parse JSON per row");
});
