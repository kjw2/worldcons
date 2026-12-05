import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { publishSpainPriorityCorrectionInD1, transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { checkSpainPrioritySource, SPAIN_PRIORITY_CORRECTION_POLICY, spainPriorityTarget, verifySpainPriorityVersion, type SpainPriorityOfficial } from "@/lib/ingest/spain-priority-correction";
import { compactSpanish, spainCorrectionSha, spainCoverage } from "@/lib/ingest/spain-published-correction";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { SqliteD1, approval, input } from "./helpers/e2e-core-fixture";
import evidence from "../docs/operations/worldcons-spain-p3-3-priority-six-evidence-20261205.json";

type Row = Record<string, unknown>;

test("only the six pinned HJ targets may use the priority publication entry point", async (t) => {
  assert.deepEqual(evidence.records.map(source => source.hj), [32085, 32092, 32093, 32100, 32101, 32120]);
  for (const { id, hj } of evidence.records) assert.equal(spainPriorityTarget(id)?.source.hj, hj);
  const alias = "5f158de3-8033-4a79-b59a-d89452063bee";
  assert.equal(spainPriorityTarget(alias), null);
  await assert.rejects(publishSpainPriorityCorrectionInD1({} as never, {} as never, alias, {} as never), /target_not_allowed/);
  const core = new SqliteD1();
  t.after(() => core.close());
  const rejected = await transitionArticlePublicationInD1(core, input(core, "try-priority", {
    e2eApproval: { ...approval, policyVersion: SPAIN_PRIORITY_CORRECTION_POLICY },
  }));
  assert.equal(rejected.ok, false);
  assert.equal(core.batches, 0);
});

test("source checks bind the current bytes, archived order, heading and section anchors", async () => {
  const target = structuredClone(spainPriorityTarget(evidence.records[1].id)!);
  const { source, draft } = target;
  const sections = { antecedents: "Antecedentes", reasons: "Razón del tribunal.", disposition: "Desestimar el recurso.", opinions: "Discrepamos." };
  const body = Object.values(sections).join("\n\n");
  const archived = "Antecedentes\n---\nFundamentos jurídicos\nRazón del tribunal.\n---\nFallo/Dictamen\n"
    + "Desestimar el recurso.\n---\nVotos particulares\nDiscrepamos.";
  const hash = spainCorrectionSha;
  const normalizedHash = await hash(body.replace(/\s+/gu, " "));
  const sectionHashes = {
    order: await hash(compactSpanish(sections.disposition)),
    reasons: await hash(compactSpanish(sections.reasons)),
    opinions: await hash(compactSpanish(sections.opinions)),
  };
  draft.reasonAnchors = ["Razón del tribunal"];
  draft.opinionAnchors = ["Discrepamos"];
  Object.assign(source, {
    coreBodyHash: await hash(body), officialBodyHash: await hash(body),
    coreContentHash: normalizedHash, officialNormalizedWhitespaceHash: normalizedHash,
    officialCoverage: await spainCoverage(body), archivedCoverage: await spainCoverage(archived),
    archivedBodyHash: await hash(archived), archivedSectionHashes: sectionHashes,
    officialSectionHashes: { ...sectionHashes, antecedents: await hash(sections.antecedents) },
    anchorsHash: await sha256Canonical({ reasons: draft.reasonAnchors, opinions: draft.opinionAnchors }),
  });
  const official = {
    hjId: String(source.hj), candidate: { url: source.url, title: source.officialTitle,
      publishedAt: source.date, metadata: { caseNumber: source.caseNumber } },
    text: body, contentHash: normalizedHash, sections, explicitlyRestricted: false,
    detailIdentity: source.officialDetailIdentity,
  };
  await checkSpainPrioritySource(target, body, archived, official);
  await assert.rejects(checkSpainPrioritySource(target, archived, archived, official), /core_or_official_source_changed/);
  await assert.rejects(checkSpainPrioritySource(target, body, archived + " changed", official), /archived_body_changed/);
  await assert.rejects(checkSpainPrioritySource(target, body, archived, { ...official, detailIdentity: undefined }), /core_or_official_source_changed/);
  await assert.rejects(checkSpainPrioritySource(target, body, archived, {
    ...official, sections: { ...sections, opinions: sections.reasons },
  }), /official_sections_changed/);
});

const fixtureDir = process.env.WORLDCONS_SPAIN_PRIORITY_SNAPSHOT_DIR;
function fixtureInput(name: string) {
  return JSON.parse(readFileSync(join(fixtureDir!, name + ".json"), "utf8").replace(/^\uFEFF/u, ""));
}

function insert(core: SqliteD1, table: string, row: Row) {
  const columns = Object.keys(row);
  core.db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .run(...Object.values(row) as never[]);
}

const duplicateId = "5f158de3-8033-4a79-b59a-d89452063bee";
function fixture(t: test.TestContext, hj: number) {
  const core = new SqliteD1();
  const search = new SqliteD1("search");
  t.after(() => { core.close(); search.close(); });
  const source = evidence.records.find(row => row.hj === hj)!;
  const official = fixtureInput("official-" + hj) as SpainPriorityOfficial;
  const snapshots = fixtureInput("core-" + hj);
  const progress = fixtureInput("progress")[0].results as Row[];
  const alias = hj === 32085 ? fixtureInput("core-32085-duplicate") : null;
  // The captured production schema still has nullable legacy inline raw text.
  core.db.exec("ALTER TABLE articles ADD COLUMN raw_text TEXT");
  core.db.exec("ALTER TABLE article_content_versions_p3 ADD COLUMN raw_text TEXT");
  for (const { a, v, p, h, h4, gh, g, ev, out } of [snapshots, ...(alias ? [alias] : [])]) {
    for (const [name, row] of [
      ["articles", a], ["article_content_versions_p3", v], ["article_publications_p3", p], ["article_version_heads_p3", h],
      ["article_revision_heads_v4", h4], ["e2e_generations_v1", g], ["e2e_generation_heads_v1", gh],
      ["e2e_approval_evidence_v1", ev], ["e2e_search_repair_outbox_v1", out],
      ["e2e_generation_progress_v1", progress.find(row => row.generation_id === gh?.generation_id)],
    ] as const) {
      if (row) insert(core, name, row);
    }
  }
  for (const file of ["0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql"]) {
    core.db.exec(readFileSync(new URL(`../d1/worldcons_core/${file}`, import.meta.url), "utf8"));
  }
  core.db.exec("UPDATE e2e_source_policies_v1 SET required=1");
  if (alias) {
    insert(search, "search_documents", { article_id: source.id, updated_at: source.date });
    insert(search, "search_fts", { article_id: source.id, title: snapshots.v.korean_title });
  }
  return { core, search, source, official, snapshots, alias,
    apply: (snapshot = official) => publishSpainPriorityCorrectionInD1(core, search, source.id, snapshot) };
}

test("all six observed snapshots use the atomic version, approval and Search path", { skip: !fixtureDir }, async t => {
  for (const { hj } of evidence.records) await t.test("HJ " + hj, async t => {
    const f = fixture(t, hj);
    const receipt = await f.apply();
    assert.equal(receipt.replay, false);
    assert.equal(receipt.publicationRevision, f.source.publicationRevision + 1);
    const old = f.core.rows("article_content_versions_p3").find(row => row.id === f.source.archivedVersionId)!;
    const version = f.core.rows("article_content_versions_p3").find(row => row.id === receipt.versionId)!;
    const revised = f.core.rows("articles").find(row => row.id === f.source.id)!;
    assert.equal(revised.cleaned_text, f.snapshots.a.cleaned_text);
    assert.equal(revised.content_hash, f.snapshots.a.content_hash);
    assert.equal(revised.original_title, f.snapshots.a.original_title);
    assert.equal(revised.original_published_at, f.snapshots.a.original_published_at);
    assert.equal(version.cleaned_text, revised.cleaned_text);
    assert.deepEqual({ ...old }, f.snapshots.v);
    assert.ok(await verifySpainPriorityVersion(spainPriorityTarget(f.source.id)!, version, old));
    const replay = await f.apply();
    assert.deepEqual(replay, { ...receipt, replay: true });
    await assert.rejects(f.apply({ ...f.official, explicitlyRestricted: true }), /core_or_official_source_changed/);
    if (f.alias) for (const [name, key, col] of [
      ["articles", "a", "id"], ["article_publications_p3", "p", "article_id"], ["article_version_heads_p3", "h", "article_id"],
      ["article_revision_heads_v4", "h4", "article_id"], ["e2e_generation_heads_v1", "gh", "article_id"],
    ] as const) assert.deepEqual({ ...f.core.rows(name).find(row => row[col] === duplicateId) }, f.alias[key]);
    if (f.source.priorGeneration) {
      const prior = f.source.priorGeneration;
      assert.deepEqual({ ...f.core.rows("e2e_generations_v1").find(row => row.generation_id === prior.id) }, f.snapshots.g);
      assert.deepEqual({ ...f.core.rows("e2e_search_repair_outbox_v1").find(row => row.outbox_id === prior.outboxId) }, f.snapshots.out);
      assert.equal(f.core.rows("e2e_generation_progress_v1").find(row => row.generation_id === prior.id)?.state, "completed_verified");
    }
    const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: receipt.outboxId };
    const projected = await consumeSearchRepair(f.core, f.search, message);
    assert.equal(projected.status, "awaiting_verification", JSON.stringify(projected));
    const apiBaseUrl = "https://fixture.example/api";
    const result = await verifySearchRepair(f.core, f.search, message, {
      apiBaseUrl, deploymentRef: "fixture:local-priority-correction",
      fetch: async url => handleWorldconsSearchRequest(new Request(String(url)), {
        ENVIRONMENT: "test", PUBLIC_BASE_URL: apiBaseUrl,
      }, { coreBinding: f.core, searchBinding: f.search }),
    });
    assert.equal(result.status, "completed_verified", JSON.stringify(result));
    assert.equal(f.search.rows("search_documents").filter(row => row.article_id === f.source.id).length, 1);
    assert.equal(f.search.rows("search_fts").filter(row => row.article_id === f.source.id).length, 1);
  });
});

test("source or archive mutations and concurrent Core/publication/owner changes fail closed", { skip: !fixtureDir }, async t => {
  const cases = [
    ["Core body mutation", 32092, "UPDATE articles SET cleaned_text=cleaned_text||' altered' WHERE id=?", /core_snapshot_changed/, false],
    ["Core metadata mutation at commit", 32092, "UPDATE articles SET source_metadata=json_set(source_metadata,'$.probe',1) WHERE id=?", /stale_revision/, true],
    ["archived body mutation at commit", 32092, "UPDATE article_content_versions_p3 SET cleaned_text=cleaned_text||' altered' WHERE article_id=?", /stale_revision/, true],
    ["published metadata mutation at commit", 32092, "UPDATE article_publications_p3 SET reason='changed' WHERE article_id=?", /stale_revision/, true],
    ["prior generation status mutation", 32120, "UPDATE e2e_generation_progress_v1 SET state='blocked' WHERE generation_id=(SELECT generation_id FROM e2e_generation_heads_v1 WHERE article_id=?)", /prior_date_generation_changed/, false],
    ["prior generation status mutation at commit", 32120, "UPDATE e2e_generation_progress_v1 SET state='blocked' WHERE generation_id=(SELECT generation_id FROM e2e_generation_heads_v1 WHERE article_id=?)", /stale_revision/, true],
    ["unknown alias at commit", 32092, "UPDATE articles SET source_key='es-tribunal-constitucional',original_url=(SELECT replace(canonical_url,'/HJ/es/','/en/')||'/?new=1#fragment' FROM articles WHERE id=?) WHERE slug='m1-fixture'", /stale_revision/, true],
    ["known alias state mutation at commit", 32085, "UPDATE e2e_generation_progress_v1 SET state='publication_committed' WHERE generation_id=(SELECT generation_id FROM e2e_generation_heads_v1 WHERE article_id=?)", /stale_revision/, true],
  ] as const;
  for (const [name, hj, sql, expected, concurrent] of cases) await t.test(name, async t => {
    const f = fixture(t, hj);
    // Simulate an independent writer on tables that already have guards by
    // changing only fields that the general-purpose guards allow to change.
    if (name.startsWith("archived")) {
      f.core.db.exec("DROP TRIGGER e2e_source_version_update_guard");
    }
    if (name.startsWith("published")) {
      f.core.db.exec("DROP TRIGGER e2e_source_article_publications_p3_update_guard");
    }
    if (name.startsWith("unknown")) {
      f.core.db.exec("DROP TRIGGER e2e_source_identity_guard");
    }
    const mutate = () => { f.core.db.prepare(sql).run(name.startsWith("known") ? duplicateId : f.source.id); };
    if (concurrent) f.core.beforeBatch = mutate;
    else mutate();
    const versions = f.core.rows("article_content_versions_p3").length;
    const approvals = f.core.rows("e2e_approval_evidence_v1").length;
    const outbox = f.core.rows("e2e_search_repair_outbox_v1").length;
    await assert.rejects(f.apply(), expected);
    assert.equal(f.core.rows("article_content_versions_p3").length, versions);
    assert.equal(f.core.rows("e2e_approval_evidence_v1").length, approvals);
    assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, outbox);
    assert.equal(f.core.rows("articles").find(row => row.id === f.source.id)?.summary_json, f.snapshots.a.summary_json);
  });
  await t.test("mutated official reasons with identical body bytes", async t => {
    const f = fixture(t, 32093);
    await assert.rejects(f.apply({ ...f.official, sections: { ...f.official.sections, reasons: "changed" } }), /official_sections_changed/);
    assert.equal(f.core.batches, 0);
  });
  await t.test("known alias unexpectedly appears in Search", async t => {
    const f = fixture(t, 32085);
    insert(f.search, "search_fts", { article_id: duplicateId, title: "unexpected" });
    await assert.rejects(f.apply(), /known_alias_search_changed/);
    assert.equal(f.core.batches, 0);
  });
  await t.test("archived source can never be substituted for newer Core source", async t => {
    const f = fixture(t, 32101);
    const target = spainPriorityTarget(f.source.id)!;
    await assert.rejects(checkSpainPrioritySource(target, f.snapshots.v.cleaned_text, f.snapshots.v.cleaned_text, f.official),
      /core_or_official_source_changed/);
    assert.equal(f.core.batches, 0);
  });
});
