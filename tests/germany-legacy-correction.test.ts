import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { publishGermanLegacyCorrectionInD1, transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { GERMANY_LEGACY_POLICY, germanManifest, germanSnapshotTables, type GermanRow, type GermanTarget } from "@/lib/ingest/germany-legacy-correction";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { approval, input, SqliteD1 } from "./helpers/e2e-core-fixture";

const dir = ".wrangler/germany-legacy-corrections";
const hasCapture = existsSync(join(dir, "rows.json"));

test("the fixed German website policy is private and carries ten exact targets", async t => {
  const core = new SqliteD1();
  t.after(() => core.close());
  assert.equal(germanManifest.targets.length, 10);
  assert.equal(germanManifest.targets.filter(row => row.kind === "date").length, 7);
  const result = await transitionArticlePublicationInD1(core, input(core, "german-unauthorized", {
    e2eApproval: { ...approval, policyVersion: GERMANY_LEGACY_POLICY },
  }));
  assert.equal(result.ok, false);
  assert.equal(core.batches, 0);
  await assert.rejects(publishGermanLegacyCorrectionInD1(core, {} as never, "unknown-id"), /target_not_allowed/);
});

const migrations = [
  "0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql", "0010_e2e_verification_redrive.sql",
  "0011_search_metadata_repair.sql", "0015_public_tag_order_indexes.sql", "0016_public_tag_lookup_indexes.sql",
  "0017_bverfg_neuris_private_ownership.sql", "0018_bverfg_neuris_restricted_release.sql",
  "0019_bverfg_neuris_single_operator.sql", "0020_bverfg_neuris_ai_retry.sql", "0021_bverfg_neuris_operator_publication.sql",
  "0022_bverfg_neuris_automatic_release.sql", "0023_bverfg_neuris_ai_recovery.sql",
  "0024_bverfg_neuris_dissent_supplement.sql", "0025_bverfg_neuris_dissent_balanced_guards.sql",
];
function applyMigrations(db: SqliteD1, database: "core" | "search", files: string[]) {
  for (const file of files) db.db.exec(readFileSync(new URL(`../d1/worldcons_${database}/${file}`, import.meta.url), "utf8"));
}

function insert(db: SqliteD1, table: string, row: GermanRow) {
  const columns = Object.keys(row);
  db.db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .run(...columns.map(key => row[key]) as never[]);
}

function fixture(t: test.TestContext, target: GermanTarget) {
  const core = new SqliteD1(), search = new SqliteD1("search"), ingest = new SqliteD1("ingest");
  t.after(() => { core.close(); search.close(); ingest.close(); });
  core.db.exec("ALTER TABLE articles ADD COLUMN raw_text TEXT");
  core.db.exec("ALTER TABLE article_content_versions_p3 ADD COLUMN raw_text TEXT");
  applyMigrations(core, "core", migrations);
  applyMigrations(search, "search", ["0003_metadata_projection_guards.sql"]);
  const { rows } = JSON.parse(readFileSync(join(dir, "rows.json"), "utf8")) as { rows: Record<string, GermanRow[]> };
  const byTarget = (key: string) => rows[key].filter(row => (key === "article" ? row.id : row.article_id) === target.id);
  for (const [key, [table]] of Object.entries(germanSnapshotTables)) {
    for (const row of byTarget(key)) insert(core, table, row);
  }
  const [oldArticle] = byTarget("article");
  const oldVersions = byTarget("version");
  const oldVersion = oldVersions.find(row => row.id === target.versionId)!;
  for (const job of rows.stage.filter(row => row.id === target.stage?.id)) insert(ingest, "ingest_stage_jobs", job);
  const evidence = {
    ingest, bucket: { async get(key: string) {
      const expected = target.archives.find(row => row.ref === key);
      if (!expected) return null;
      return { async arrayBuffer() { return new Uint8Array(readFileSync(join(dir, expected.sha256 + ".json"))).buffer; } };
    } },
  };
  return { core, search, evidence, oldArticle, oldVersion, oldVersions, catalog: byTarget("catalog"),
    apply: () => publishGermanLegacyCorrectionInD1(core, evidence, target.id) };
}

function verificationOptions(core: SqliteD1, search: SqliteD1) {
  const apiBaseUrl = "https://fixture.example/api";
  return {
    apiBaseUrl, deploymentRef: "local:german-legacy-corrections",
    fetch: (async url => handleWorldconsSearchRequest(new Request(String(url)),
      { ENVIRONMENT: "test", PUBLIC_BASE_URL: apiBaseUrl }, { coreBinding: core, searchBinding: search })) as typeof fetch,
  };
}

test("the ten captured decisions reach verified Search through the public API", { skip: !hasCapture }, async t => {
  for (const target of germanManifest.targets) await t.test(target.dockets[0], async t => {
    const f = fixture(t, target);
    const result = await f.apply();
    assert.equal(result.replay, false);
    assert.equal(result.publicationRevision, target.publicationRevision + 1);
    const a = f.core.rows("articles").find(row => row.id === target.id)!;
    const versions = f.core.rows("article_content_versions_p3");
    const v = versions.find(row => row.id === result.versionId)!;
    assert.equal(v.revision, String(target.versionRevision + 1));
    for (const old of f.oldVersions) assert.deepEqual({ ...versions.find(row => row.id === old.id) }, old);
    assert.equal(a.content_hash, f.oldArticle.content_hash);
    assert.equal(a.cleaned_text, f.oldArticle.cleaned_text);
    assert.equal(v.cleaned_text, a.cleaned_text);
    assert.equal(v.raw_text_storage_ref, a.raw_text_storage_ref);
    assert.equal(v.original_published_at, target.date + "T00:00:00.000Z");
    assert.equal(a.original_published_at, v.original_published_at);
    assert.deepEqual(f.core.rows("case_catalog_publications_v1").map(row => ({ ...row })), f.catalog);
    if (target.kind === "date" || target.kind === "docket") assert.equal(v.summary_json, f.oldVersion.summary_json);
    if (target.kind === "pepp") {
      assert.notEqual(v.raw_text_storage_ref, f.oldVersion.raw_text_storage_ref);
      assert.match(String(v.cleaned_text), /2 BvE 5\/26/u);
      assert.match(String(v.summary_json), /부적법 각하/u);
      assert.match(String(v.summary_json), /비용 상환/u);
    }
    if (target.kind === "dissent") {
      assert.match(String(v.summary_json), /오트·아이페르트·메슬링.*별개의견/u);
      assert.deepEqual(JSON.parse(String(v.summary_json)).riskFlags, []);
      assert.equal(JSON.parse(String(a.source_metadata)).catalog.sourceOnly, true);
      assert.equal(a.content_hash, null);
    }
    assert.deepEqual(await f.apply(), { ...result, replay: true });
    const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
    assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
    const verified = await verifySearchRepair(f.core, f.search, message, verificationOptions(f.core, f.search));
    assert.equal(verified.status, "completed_verified", JSON.stringify(verified));
    assert.deepEqual(await f.apply(), { ...result, replay: true });
    const docs = f.search.rows("search_documents").filter(row => row.article_id === target.id);
    assert.equal(docs.length, 1);
    assert.equal(docs[0].original_published_at, v.original_published_at);
    if (target.kind === "docket") {
      assert.match(String(docs[0].case_numbers), /1 BvR 2098\/26/u);
      assert.doesNotMatch(String(docs[0].case_numbers), /1090/u);
    }
    if (target.kind === "pepp") assert.match(String(docs[0].case_numbers), /2 BvR 420\/21/u);
    assert.equal(f.search.rows("search_fts").filter(row => row.article_id === target.id).length, 1);
  });
});

test("German guards reject drift, missing R2, raced catalog authority and duplicate ownership atomically", { skip: !hasCapture }, async t => {
  const date = germanManifest.targets.find(row => row.kind === "date")!;
  const dissent = germanManifest.targets.find(row => row.kind === "dissent")!;
  const docket = germanManifest.targets.find(row => row.kind === "docket")!;
  const cases = [
    ["Core hash drift", date, /snapshot_changed:article/, (f: ReturnType<typeof fixture>) =>
      f.core.db.prepare("UPDATE articles SET content_hash=NULL WHERE id=?").run(date.id)],
    ["raw object unavailable", date, /archive_integrity/, (f: ReturnType<typeof fixture>) =>
      { f.evidence.bucket.get = async () => null; }],
    ["staged evidence drift", docket, /staged_job_changed/, (f: ReturnType<typeof fixture>) =>
      f.evidence.ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref=NULL WHERE id=?").run(docket.stage!.id)],
    ["catalog republished during commit", dissent, /stale_revision/, (f: ReturnType<typeof fixture>) =>
      { f.core.beforeBatch = () => { f.core.db.prepare("UPDATE case_catalog_publications_v1 SET state='published' WHERE article_id=?").run(dissent.id); }; }],
    ["unexpected owner during commit", docket, /stale_revision/, (f: ReturnType<typeof fixture>) => {
      f.core.beforeBatch = () => { f.core.db.prepare("UPDATE articles SET original_url=? WHERE slug='m1-fixture'")
        .run(docket.url.replace("?nn=68112", "?other=1#identity")); };
    }],
    ["last write fails", date, /stale_revision/, (f: ReturnType<typeof fixture>) => { f.core.failAtEnd = true; }],
  ] as const;
  for (const [name, target, error, mutate] of cases) await t.test(name, async t => {
    const f = fixture(t, target);
    mutate(f);
    await assert.rejects(f.apply(), error);
    const [publication] = f.core.rows("article_publications_p3");
    assert.equal(publication.version_id, target.versionId);
    assert.equal(f.core.rows("article_content_versions_p3").length, f.oldVersions.length);
    assert.equal(f.core.rows("e2e_approval_evidence_v1").length, 0);
    assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, 0);
  });
});

test("German verifier and replay reject tampered evidence", { skip: !hasCapture }, async t => {
  const f = fixture(t, germanManifest.targets.find(row => row.kind === "docket")!);
  const result = await f.apply();
  const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
  assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
  f.core.db.exec("UPDATE e2e_approval_evidence_v1 SET evidence_document=json_set(evidence_document,'$.sourceArtifact.humanApproval',true)");
  await assert.rejects(f.apply(), /replay_changed/);
  assert.deepEqual(await verifySearchRepair(f.core, f.search, message, verificationOptions(f.core, f.search)),
    { status: "retry", errorCode: "e2e.approval_evidence_mismatch" });
});

test("concurrent German commands create one successor and one search outbox", { skip: !hasCapture }, async t => {
  const f = fixture(t, germanManifest.targets.find(row => row.kind === "date")!);
  const results = await Promise.all([f.apply(), f.apply()]);
  assert.deepEqual(results.map(row => row.replay).sort(), [false, true]);
  assert.equal(results[0].versionId, results[1].versionId);
  assert.equal(results[0].outboxId, results[1].outboxId);
  assert.equal(f.core.rows("article_content_versions_p3").length, f.oldVersions.length + 1);
  assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, 1);
});
