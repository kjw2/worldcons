import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import audit from "../docs/operations/worldcons-spain-p3-3-disposition-audit-20261204.json";
import manifest from "../docs/operations/worldcons-spain-p3-3-remaining-review.json";
import { publishSpainRemainingCorrectionInD1, transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { spainSnapshotTables, type SpainSnapshot, type SpainSnapshotRow } from "@/lib/cloudflare/core-write/spain-remaining-snapshots";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { spainRemainingTarget } from "@/lib/ingest/spain-remaining-manifest";
import { compactSpanish, spainArchivedSections, spainCorrectionSha } from "@/lib/ingest/spain-published-correction";
import type { SpainPriorityOfficial } from "@/lib/ingest/spain-priority-correction";
import {
  inspectSpainRemainingSource, SPAIN_REMAINING_BASE, SPAIN_REMAINING_BUNDLE_SCHEMA, SPAIN_REMAINING_POLICY,
  SpainRemainingReviewSchema, type SpainRemainingBundle, type SpainRemainingEntry, type SpainRemainingLedgerRow, type SpainRemainingReview,
} from "@/lib/ingest/spain-remaining-review";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { compileSpainRemainingCase, compileSpainRemainingReview } from "../scripts/compile-spain-remaining-review";
import { SqliteD1, approval, input } from "./helpers/e2e-core-fixture";

test("the ordinary publication endpoint cannot opt into the remaining review policy", async t => {
  const core = new SqliteD1();
  t.after(() => core.close());
  const result = await transitionArticlePublicationInD1(core, input(core, "remaining-unauthorized", {
    e2eApproval: { ...approval, policyVersion: SPAIN_REMAINING_POLICY },
  }));
  assert.equal(result.ok, false);
  assert.equal(core.batches, 0);
  await assert.rejects(publishSpainRemainingCorrectionInD1(core, {} as never, "unknown-id", "1".repeat(64), {} as never),
    /target_not_allowed/);
});

test("missing shards prevent any manifest from being emitted", async () => {
  const compiled = await compileSpainRemainingReview(async () => { throw Error("fixture unavailable"); });
  assert.equal(compiled.bundle, null);
  assert.equal(compiled.issues.filter(issue => issue.hj !== undefined).length, 117);
  assert.equal(compiled.issues.filter(issue => /^review-shard-/.test(issue.file) && issue.hj === undefined).length, 9);
});

test("source compares only the designated sections and never substitutes an unverified current body", async () => {
  const hj = 31383;
  const title = "SENTENCIA 6/2025";
  const date = "2025-01-13T00:00:00.000Z";
  const url = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/31383";
  const sections = {
    antecedents: "La parte presentó el recurso.",
    reasons: "La razón jurídica de la sentencia es distinta del argumento de la parte.",
    disposition: "FALLO\nEstimar el recurso.",
    opinions: "La opinión disidente se refiere al alcance de esta medida.",
  };
  const text = Object.values(sections).join("\n\n");
  const html = [
    "Antecedentes\n" + sections.antecedents,
    "Fundamentos jurídicos\n1. " + sections.reasons,
    "Fallo/Dictamen\n" + sections.disposition,
    "Votos particulares\n1. " + sections.opinions,
  ].join("\n---\n");
  const official: SpainPriorityOfficial = {
    hjId: String(hj), candidate: { url, title, publishedAt: date, metadata: { hjId: String(hj), caseNumber: "6/2025" } },
    text, sections, explicitlyRestricted: false, contentHash: await spainCorrectionSha(text.replace(/\s+/gu, " ")),
    detailIdentity: { heading: title, ecli: "ECLI:ES:TC:2025:6", decisionDate: date.slice(0, 10) },
  };
  const article = {
    original_url: url, original_title: title, original_published_at: date, cleaned_text: html,
    source_metadata: { caseNumber: "6/2025" },
  };
  const anchors = { reasonAnchors: ["La razón jurídica de la sentencia"], opinionAnchors: ["La opinión disidente se refiere"] };
  const legacy = await inspectSpainRemainingSource(hj, article, article, official, anchors);
  assert.equal(legacy.mode, "immutable-html");
  assert.equal(legacy.identity.storedEcli, null);
  assert.equal(legacy.identity.officialDetailIdentity.ecli, "ECLI:ES:TC:2025:6");
  const api = await inspectSpainRemainingSource(hj, { ...article, cleaned_text: text }, article, official, anchors);
  assert.equal(api.mode, "exact-api");
  assert.notEqual(api.coreBodyHash, api.archivedBodyHash);
  await assert.rejects(inspectSpainRemainingSource(hj, { ...article, cleaned_text: html + " extra" }, article, official, anchors),
    /core_body_unverified/);
  await assert.rejects(inspectSpainRemainingSource(hj, article, article, official, { ...anchors, reasonAnchors: anchors.opinionAnchors }),
    /reasons_anchor_mismatch:1/);
  await assert.rejects(inspectSpainRemainingSource(hj, article, article, official, { ...anchors, opinionAnchors: [] }),
    /opinions_coverage/);
  await assert.rejects(inspectSpainRemainingSource(hj, article, article, { ...official, explicitlyRestricted: true }, anchors),
    /official_identity_mismatch/);
  await assert.rejects(inspectSpainRemainingSource(hj, article, article,
    { ...official, sections: { ...sections, reasons: sections.opinions } }, anchors), /official_section_integrity/);
});

const fixtureDir = process.env.WORLDCONS_SPAIN_REMAINING_FIXTURE_DIR;
function fixtureFile(name: string) {
  return JSON.parse(readFileSync(join(fixtureDir!, name + ".json"), "utf8").replace(/^\uFEFF/u, ""));
}

function insert(db: SqliteD1, table: string, row: SpainSnapshotRow) {
  const columns = Object.keys(row);
  db.db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .run(...Object.values(row) as never[]);
}

function seedSnapshot(db: SqliteD1, snapshot: SpainSnapshot) {
  for (const key of ["a", "v", "p", "h", "h4", "ev", "g", "gh", "pr", "out", "catalog"] as const) {
    const row = snapshot[key];
    if (row) insert(db, spainSnapshotTables[key][0], row);
  }
}

function fixture(t: test.TestContext, hj: number) {
  const core = new SqliteD1();
  const search = new SqliteD1("search");
  t.after(() => { core.close(); search.close(); });
  const coreInput = fixtureFile("core-" + hj);
  const official = fixtureFile("official-" + hj) as SpainPriorityOfficial;
  const id = coreInput.a.id as string;
  const alias = coreInput.owners.length > 1 ? fixtureFile("alias-" + hj).snapshot : null;
  core.db.exec("ALTER TABLE articles ADD COLUMN raw_text TEXT");
  core.db.exec("ALTER TABLE article_content_versions_p3 ADD COLUMN raw_text TEXT");
  seedSnapshot(core, coreInput);
  if (alias) seedSnapshot(core, alias);
  for (const file of ["0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql"]) {
    core.db.exec(readFileSync(new URL(`../d1/worldcons_core/${file}`, import.meta.url), "utf8"));
  }
  core.db.exec("UPDATE e2e_source_policies_v1 SET required=1");
  return { core, search, id, coreInput, official, alias,
    apply: (ledgerHash: string, source = official) => publishSpainRemainingCorrectionInD1(core, search, id, ledgerHash, source) };
}

function localVerificationOptions(f: ReturnType<typeof fixture>) {
  const apiBaseUrl = "https://fixture.example/api";
  return {
    apiBaseUrl, deploymentRef: "fixture:spain-remaining-review",
    fetch: (async url => handleWorldconsSearchRequest(new Request(String(url)), {
      ENVIRONMENT: "test", PUBLIC_BASE_URL: apiBaseUrl,
    }, { coreBinding: f.core, searchBinding: f.search })) as typeof fetch,
  };
}

async function verifyLocally(f: ReturnType<typeof fixture>, outboxId: string) {
  const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId };
  const projected = await consumeSearchRepair(f.core, f.search, message);
  assert.equal(projected.status, "awaiting_verification", JSON.stringify(projected));
  const result = await verifySearchRepair(f.core, f.search, message, localVerificationOptions(f));
  assert.equal(result.status, "completed_verified", JSON.stringify(result));
  assert.equal(f.search.rows("search_documents").filter(row => row.article_id === f.id).length, 1);
  assert.equal(f.search.rows("search_fts").filter(row => row.article_id === f.id).length, 1);
}

function sharedAnchor(text: string, archive: string) {
  if (!text) return [];
  const other = compactSpanish(archive);
  const words = text.split(/\s+/u);
  for (const [i] of words.entries()) {
    const anchor = words.slice(i, i + 6).join(" ");
    const normalized = compactSpanish(anchor);
    if (normalized.length >= 24 && other.includes(normalized)) return [anchor];
  }
  throw Error("Test fixture has no shared anchor");
}

// A test-only editorial payload to exercise publication mechanics. It stays
// in memory, and no actual review shard or compiled artifact is changed.
async function testCorrection(f: ReturnType<typeof fixture>, hj: number) {
  const target = audit.rows.find(row => row.id === f.id)!;
  const cohort = fixtureFile("cohort");
  const index = fixtureFile("source-index").find((row: { hj: number }) => row.hj === hj);
  const row = cohort.find((row: { hj: number }) => row.hj === hj);
  let archivedReasons = f.coreInput.v.cleaned_text as string;
  let archivedOpinions = archivedReasons;
  if (index.format === "html") {
    const archive = spainArchivedSections(archivedReasons, true);
    archivedReasons = archive.reasons;
    archivedOpinions = archive.opinions;
  }
  const review: SpainRemainingReview = {
    id: f.id, hj, versionId: row.versionId, decision: "correct", findings: ["SQLite regression fixture"],
    orderKo: "회귀 시험용 문구",
    reasonAnchors: sharedAnchor(f.official.sections.reasons, archivedReasons),
    opinionAnchors: sharedAnchor(f.official.sections.opinions, archivedOpinions),
    draft: { koreanTitle: "회귀 시험용 제목", summary: {
      coreSummary: ["회귀 시험용 요약이다."], referencedProvisions: [], background: "회귀 시험용 사실관계다.",
      caseStructure: "회귀 시험용 사건 구조다.", implications: "회귀 시험용 의의다.", practicalNotes: "회귀 시험용 참고 사항이다.",
    } },
  };
  const shard = Math.floor(cohort.indexOf(row) / 13) + 1;
  const compiled = await compileSpainRemainingCase(async name => fixtureFile(name), target, row, index, review, shard);
  assert.ok(compiled.correction);
  return { ...compiled, correction: compiled.correction, cohort, review, index, target };
}

async function installTestManifest(t: test.TestContext, cohort: SpainRemainingLedgerRow[], row: SpainRemainingLedgerRow, correction: SpainRemainingEntry) {
  const ledger = {
    cohortHash: await sha256Canonical(cohort), sourceIndexHash: "a".repeat(64), shardHashes: Array<string>(9).fill("b".repeat(64)),
    rows: cohort.map((item, i) => item.id === row.id ? row : {
      id: item.id, hj: item.hj, versionId: item.versionId, decision: "blocked" as const, shard: Math.floor(i / 13) + 1,
      reviewHash: "a".repeat(64), coreHash: "a".repeat(64), officialHash: "a".repeat(64), sourceIndexHash: "a".repeat(64),
      findings: ["Outside this regression fixture"], correctionHash: null, orderKo: null, sourceProofHash: null, sourceException: null,
    }),
  };
  const ledgerHash = await sha256Canonical(ledger);
  useFixtureBundle(t, {
    schema: SPAIN_REMAINING_BUNDLE_SCHEMA, base: SPAIN_REMAINING_BASE, ledgerHash, ledger, corrections: [correction],
  });
  return ledgerHash;
}

function useFixtureBundle(t: test.TestContext, bundle: SpainRemainingBundle) {
  const previous = { ...manifest };
  t.after(() => { Object.assign(manifest, previous); });
  Object.assign(manifest, bundle);
}

test("captured legacy, API drift, date-only, staged, alias and ECLI snapshots use the atomic path", { skip: !fixtureDir }, async t => {
  for (const hj of [31383, 32082, 32086, 32088, 32095, 32119, 32141, 32151]) await t.test("HJ " + hj, async t => {
    const f = fixture(t, hj);
    const compiled = await testCorrection(f, hj);
    const ledgerHash = await installTestManifest(t, compiled.cohort, compiled.row, compiled.correction);
    const receipt = await f.apply(ledgerHash);
    assert.equal(receipt.replay, false);
    assert.equal(receipt.publicationRevision, Number(f.coreInput.p.revision) + 1);
    const revised = f.core.rows("articles").find(row => row.id === f.id)!;
    const old = f.core.rows("article_content_versions_p3").find(row => row.id === f.coreInput.v.id)!;
    const version = f.core.rows("article_content_versions_p3").find(row => row.id === receipt.versionId)!;
    assert.deepEqual({ ...old }, f.coreInput.v);
    assert.equal(revised.cleaned_text, f.coreInput.a.cleaned_text);
    assert.equal(revised.content_hash, f.coreInput.a.content_hash);
    assert.equal(revised.original_url, f.coreInput.a.original_url);
    assert.equal(version.cleaned_text, revised.cleaned_text);
    assert.equal(JSON.parse(String(version.source_metadata)).ecli, JSON.parse(f.coreInput.a.source_metadata).ecli);
    assert.equal(JSON.parse(String(revised.source_metadata)).spainRemainingCorrection.humanApproval, false);
    for (const [key, column] of [["g", "generation_id"], ["pr", "generation_id"], ["ev", "approval_key"], ["out", "outbox_id"]] as const) {
      const prior = f.coreInput[key];
      if (prior) assert.deepEqual({ ...f.core.rows(spainSnapshotTables[key][0]).find(row => row[column] === prior[column]) }, prior);
    }
    if (f.alias) for (const [key, value] of Object.entries(f.alias)) {
      if (!value) continue;
      const [table, column] = spainSnapshotTables[key as keyof SpainSnapshot];
      assert.deepEqual({ ...f.core.rows(table).find(row => row[column] === (value as SpainSnapshotRow)[column]) }, value);
    }
    assert.deepEqual(await f.apply(ledgerHash), { ...receipt, replay: true });
    await assert.rejects(f.apply(ledgerHash, { ...f.official, explicitlyRestricted: true }), /official_identity_mismatch/);
    await verifyLocally(f, receipt.outboxId);
  });
});

test("Search verification rejects altered hash-bound approval evidence", { skip: !fixtureDir }, async t => {
  const f = fixture(t, 31383);
  const compiled = await testCorrection(f, 31383);
  const ledgerHash = await installTestManifest(t, compiled.cohort, compiled.row, compiled.correction);
  const receipt = await f.apply(ledgerHash);
  const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: receipt.outboxId };
  assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
  f.core.db.prepare("UPDATE e2e_approval_evidence_v1 SET evidence_document=json_set(evidence_document,'$.sourceArtifact.humanApproval',1) WHERE article_id=?")
    .run(f.id);
  const result = await verifySearchRepair(f.core, f.search, message, localVerificationOptions(f));
  assert.deepEqual(result, { status: "retry", errorCode: "e2e.approval_evidence_mismatch" });
  assert.equal(f.core.rows("e2e_generation_progress_v1").find(row => row.generation_id === receipt.generationId)?.verified_at, null);
});

function hasReviewShard(shard: number) {
  return Boolean(fixtureDir && existsSync(join(fixtureDir, `review-shard-${shard}.json`)));
}

test("genuine keep retains its immutable review record without creating correction authority", { skip: !hasReviewShard(1) }, async () => {
  const raw = fixtureFile("review-shard-1").records.find((row: SpainRemainingReview) => row.decision === "keep");
  assert.ok(raw);
  const review = SpainRemainingReviewSchema.parse(raw);
  const target = audit.rows.find(row => row.id === review.id)!;
  const observed = (file: string) => fixtureFile(file).find((row: { hj: number }) => row.hj === review.hj);
  const read = async (name: string) => fixtureFile(name);
  const result = await compileSpainRemainingCase(read, target, observed("cohort"), observed("source-index"), review, 1);
  assert.equal(result.row.decision, "keep");
  assert.ok(result.row.sourceProofHash);
  assert.equal(result.row.correctionHash, null);
  assert.equal(result.correction, null);
  await assert.rejects(compileSpainRemainingCase(read, target, observed("cohort"), observed("source-index"),
    { ...review, versionId: review.id }, 1), /Reviewed version/);
});

test("HJ 32134 requires the recorded reconciliation of the exact competing orders", { skip: !hasReviewShard(9) }, async () => {
  const raw = fixtureFile("review-shard-9").records.find((row: SpainRemainingReview) => row.hj === 32134);
  assert.ok(raw);
  const review = SpainRemainingReviewSchema.parse(raw);
  const target = audit.rows.find(row => row.id === review.id)!;
  const observed = (file: string) => fixtureFile(file).find((row: { hj: number }) => row.hj === review.hj);
  const compile = (input: SpainRemainingReview) =>
    compileSpainRemainingCase(async name => fixtureFile(name), target, observed("cohort"), observed("source-index"), input, 9);
  const result = await compile(review);
  assert.ok(result.correction?.evidence.source.orderReconciliationHash);
  const { archivedOrderHash, officialOrderHash } = result.correction.evidence.source;
  assert.notEqual(archivedOrderHash, officialOrderHash);
  const findings = ["The operative order was reviewed."];
  await assert.rejects(compile({ ...review, findings, orderReconciliation: undefined }), /archived_order_mismatch/);
  const blocked = await compile({ ...review, decision: "blocked", findings, draft: undefined, orderReconciliation: undefined });
  assert.equal(blocked.correction, null);
  assert.match(blocked.row.sourceException!, /archived_order_mismatch/);
});

test("captured publication rejects alias, owner, approval and transaction changes", { skip: !fixtureDir }, async t => {
  const cases = [
    ["changed approval", 32141, /core_snapshot_changed:ev/, false,
      (f: ReturnType<typeof fixture>) => f.core.db.prepare("UPDATE e2e_approval_evidence_v1 SET evidence_document='{}' WHERE approval_key=?").run(f.coreInput.ev.approval_key)],
    ["unknown owner at commit", 31383, /stale_revision/, true,
      (f: ReturnType<typeof fixture>) => f.core.db.prepare("UPDATE articles SET original_url=? WHERE slug='m1-fixture'")
        .run("https://HJ.tribunalconstitucional.es:443/en/Resolucion/Show/31383/?ACTION=new#x")],
    ["previous progress at commit", 32086, /stale_revision/, true,
      (f: ReturnType<typeof fixture>) => f.core.db.prepare("UPDATE e2e_generation_progress_v1 SET state='blocked' WHERE generation_id=?").run(f.coreInput.gh.generation_id)],
    ["known alias at commit", 32095, /stale_revision/, true,
      (f: ReturnType<typeof fixture>) => f.core.db.prepare("UPDATE articles SET source_metadata=json_set(source_metadata,'$.changed',1) WHERE id=?").run(f.alias.a.id)],
    ["alias unexpectedly in Search", 32086, /alias_search_present/, false,
      (f: ReturnType<typeof fixture>) => insert(f.search, "search_fts", { article_id: f.alias.a.id, title: "unexpected" })],
    ["failed final write rolls back", 31383, /stale_revision/, false,
      (f: ReturnType<typeof fixture>) => { f.core.failAtEnd = true; }],
  ] as const;
  for (const [name, hj, error, concurrent, mutate] of cases) await t.test(name, async t => {
    const f = fixture(t, hj);
    const compiled = await testCorrection(f, hj);
    const ledgerHash = await installTestManifest(t, compiled.cohort, compiled.row, compiled.correction);
    if (concurrent) f.core.beforeBatch = () => { mutate(f); };
    else mutate(f);
    const tables = ["article_publications_p3", "article_content_versions_p3", "e2e_approval_evidence_v1", "e2e_search_repair_outbox_v1"];
    const counts = tables.map(table => f.core.rows(table).length);
    await assert.rejects(f.apply(ledgerHash), error);
    assert.deepEqual(tables.map(table => f.core.rows(table).length), counts);
    assert.equal(f.core.rows("articles").find(row => row.id === f.id)?.summary_json, f.coreInput.a.summary_json);
  });
});

test("fixture mode verifies every genuinely compiled correction through local Search and public API", {
  skip: !fixtureDir || !Array.from({ length: 9 }, (_, i) => i + 1).every(shard =>
    hasReviewShard(shard) && fixtureFile("review-shard-" + shard).records?.length === 13),
}, async t => {
  const { bundle, issues } = await compileSpainRemainingReview(async name => fixtureFile(name));
  assert.deepEqual(issues, []);
  assert.ok(bundle?.ledgerHash);
  if ((manifest as unknown as SpainRemainingBundle).ledgerHash) assert.deepEqual(bundle, manifest as unknown as SpainRemainingBundle);
  else useFixtureBundle(t, bundle);
  const { ledgerHash } = bundle;
  for (const { evidence } of bundle.corrections) await t.test("HJ " + evidence.hj, async t => {
    const f = fixture(t, evidence.hj);
    assert.ok(await spainRemainingTarget(evidence.id, ledgerHash));
    const receipt = await f.apply(ledgerHash);
    await verifyLocally(f, receipt.outboxId);
  });
});
