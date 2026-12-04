import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createHash } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { sha256Canonical } from "../lib/cloudflare/e2e/contracts";
import { SqliteD1, articleId } from "./helpers/e2e-core-fixture";
import {
  crawlNativeStageCandidate,
  normalizeNativeSourceText,
  persistNativeStageRecord,
  type NativeCrawlerBindings,
  type NativeStageCandidate,
} from "../workers/async-pipeline/src/native-crawler";

const officialUrl = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32148";
const oldFetch = "2026-12-03T08:00:00.000Z";
const freshFetch = "2026-12-03T09:00:00.000Z";
const newerFetch = "2026-12-03T10:00:00.000Z";
const strictReview = { required: true, reason: "strict_source_text_gate_failed" };
const oldText = "AUTO 55/2026\n" + officialUrl;

function hash(text: string) {
  return createHash("sha256").update(normalizeNativeSourceText(text).replace(/\s+/g, " ").trim()).digest("hex");
}

function sourceMetadata() {
  return {
    hjId: "32148",
    caseNumber: "55/2026",
    resolutionType: "AUTO",
    dateValidation: { ok: true, decisionDate: "2026-09-22" },
    decisionDate: "2026-09-22",
    officialDecisionDate: "2026-09-22",
    review: { ...strictReview },
    collection: {
      publishable: false,
      sourceTextAvailable: false,
      sourceUrlVerified: true,
      strictSourceTextAvailable: true,
      reason: "Official source text is intentionally unavailable in the old metadata-only snapshot.",
    },
    collectionSafety: { contenidoIrrelevanteParaInternet: false, publishable: false },
    sourceTextAvailable: false,
    sourceTextStatus: "unavailable",
    sourceTextQuality: { cleanedTextLength: oldText.length, minLength: 2000 },
    cleanedTextSha256: "obsolete-metadata-only-cleaned-hash",
    rawTextSha256: "obsolete-metadata-only-raw-hash",
  };
}

function update(db: SqliteD1, values: Record<string, SQLInputValue>) {
  db.db.prepare("UPDATE articles SET " + Object.keys(values).map((key) => key + "=?").join(",") + " WHERE id=?")
    .run(...Object.values(values), articleId);
}

function seed(db: SqliteD1, overrides: Record<string, SQLInputValue> = {}) {
  update(db, {
    source_key: "es-tribunal-constitucional",
    jurisdiction: "Spain",
    institution_name: "Tribunal Constitucional de España",
    content_type: "order",
    original_url: officialUrl,
    canonical_url: officialUrl,
    original_language: "es",
    original_title: "AUTO 55/2026",
    original_published_at: "2026-09-22T00:00:00.000Z",
    fetched_at: oldFetch,
    updated_at: oldFetch,
    status: "metadata_only",
    cleaned_text: oldText,
    content_hash: hash(oldText),
    source_metadata: JSON.stringify(sourceMetadata()),
    korean_title: null,
    summary_json: null,
    summarized_at: null,
    translation_status: "not_required",
    review_state: "needs_triage",
    lifecycle_revision: "5",
    lifecycle_collection_state: "metadata_only",
    lifecycle_processing_state: "not_ready",
    lifecycle_review_state: "needs_review",
    lifecycle_attention_state: "active",
    lifecycle_attention_code: "collection.metadata_only",
    lifecycle_attention_retryable: 1,
    lifecycle_attention_severity: "low",
    lifecycle_attention_source: "collection",
    ...overrides,
  });
}

function fixture(t: TestContext) {
  const db = new SqliteD1();
  t.after(() => db.close());
  const rawWrites: Array<{ key: string; bytes: Uint8Array }> = [];
  const bindings = {
    WORLDCONS_CORE: db,
    WORLDCONS_INGEST: db,
    WORLDCONS_RAW: {
      async put(key: string, value: Uint8Array) {
        rawWrites.push({ key, bytes: value.slice() });
        return {};
      },
    },
  } as NativeCrawlerBindings;
  seed(db);
  return { db, bindings, rawWrites };
}

function article(db: SqliteD1) {
  const row = db.db.prepare("SELECT * FROM articles WHERE id=?").get(articleId);
  assert.ok(row);
  return row;
}

function metadata(db: SqliteD1): Record<string, unknown> {
  return JSON.parse(String(article(db).source_metadata)) as Record<string, unknown>;
}

function object(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function snapshot(db: SqliteD1) {
  return {
    article: article(db),
    lifecycle: db.rows("article_lifecycle_events_p2"),
    publications: db.rows("article_publications_p3"),
    versions: db.rows("article_content_versions_p3"),
    publicationHistory: db.rows("article_publication_history_p3"),
    publicationRequests: db.rows("article_publication_requests_p3"),
    publicOutbox: db.rows("article_cache_outbox_p3"),
  };
}

// Synthetic Spanish prose only: the real HJ judgment body is never copied.
async function refreshedSource(bindings: NativeCrawlerBindings, options: { literalNbsp?: boolean; revised?: boolean } = {}) {
  const payload = {
    ID: 32148,
    TIPO_RESOLUCION: "AUTO",
    NUMERO_RESOLUCION: 55,
    ANNO_RESOLUCION: 2026,
    FECHA_REGISTRO: "22/09/2026 0:00:00",
    FECHA_FIRMA: "22 de septiembre de 2026",
    CONTENIDO_IRRELEVANTE_PARA_INTERNET: false,
    ECLI: null,
    RESOLUCIONES_ANTECEDENTES: [{
      TEXTO: "<p>La parte solicitante presentó un escrito identificado en el expediente de prueba y fue emplazada para aportar sus observaciones. La documentación recibida describe los antecedentes necesarios para resolver la petición.</p>",
    }],
    RESOLUCIONES_FUNDAMENTOS: [{
      TEXTO: "<p>La sala examina los antecedentes incorporados al expediente y expresa las razones procesales que sustentan la decisión. La motivación se conserva íntegramente en esta sección de la resolución.</p>",
    }],
    RESOLUCIONES_DICTAMEN: [{
      TEXTO: "<p>La sala acuerda archivar la petición descrita en los antecedentes y comunicar la resolución a las partes personadas. Incorpórese la constancia de comunicación al expediente.</p>",
    }],
  };
  if (options.literalNbsp) {
    payload.RESOLUCIONES_ANTECEDENTES[0].TEXTO = payload.RESOLUCIONES_ANTECEDENTES[0].TEXTO
      .replace("La parte", "La\u00a0\u00a0parte");
  }
  if (options.revised) {
    payload.RESOLUCIONES_FUNDAMENTOS[0].TEXTO = payload.RESOLUCIONES_FUNDAMENTOS[0].TEXTO
      .replace("examina", "analiza");
  }
  const candidate: NativeStageCandidate = {
    sourceKey: "es-tribunal-constitucional",
    url: officialUrl,
    title: "AUTO 55/2026",
    publishedAt: "2026-09-22T00:00:00.000Z",
    contentType: "order",
    metadata: {
      hjId: "32148",
      caseNumber: "55/2026",
      resolutionType: "AUTO",
      collection: {},
      review: { ...strictReview },
    },
  };
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(freshFetch) + tick++ * 10_000;
  try {
    const result = await crawlNativeStageCandidate(candidate, bindings, {
      now: new Date(freshFetch),
      fetch: async (input) => {
        const url = String(input);
        if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\nCrawl-delay: 0");
        if (/\/(?:HJ\/)?Resolucion\/Api\/json\/32148$/.test(url)) {
          return new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } });
        }
        throw new Error("Unexpected source request: " + url);
      },
    });
    assert.equal(result.fetched, true);
    assert.ok(result.text.length >= 500 && result.text.length < 2_000);
    assert.equal(result.candidate.metadata.review, undefined);
    assert.equal(object(result.candidate.metadata.sourceTextQuality).accepted, true);
    return result;
  } finally {
    Date.now = originalNow;
  }
}

type FreshSource = Awaited<ReturnType<typeof refreshedSource>>;

async function persist(source: FreshSource, bindings: NativeCrawlerBindings, runId = "short-source-recovery", fetchedAt = freshFetch) {
  return persistNativeStageRecord(structuredClone(source.candidate), source.text, bindings, { runId, fetchedAt });
}

async function targetedSource(bindings: NativeCrawlerBindings, commandOverrides: Record<string, string> = {}) {
  const source = await refreshedSource(bindings);
  const policy = "spain-short-source-refresh-v1";
  const command = {
    mode: "refresh-short-source",
    sourceKey: "es-tribunal-constitucional",
    articleId,
    hjId: "32148",
    expectedContentHash: hash(oldText),
    operatorId: "fixture-operator",
    requestId: "fixture-short-source-request",
    ...commandOverrides,
  };
  source.candidate.metadata.sourceRefresh = {
    policy,
    command,
    requestedAt: freshFetch,
    requestHash: await sha256Canonical({ policy, command }),
  };
  return source;
}

function addPublication(db: SqliteD1, state: "draft" | "in_review" | "published" | "withdrawn") {
  db.db.prepare(
    "INSERT INTO article_publications_p3 (id,article_id,state,version_id,revision,decided_by_type,reason,published_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
  ).run("protected-publication", articleId, state, "protected-version", "1", "human",
    "Existing editorial publication decision", state === "published" ? oldFetch : null, oldFetch, oldFetch);
}

function addVersion(db: SqliteD1) {
  db.db.prepare(
    "INSERT INTO article_content_versions_p3 (id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,created_at) "
      + "SELECT ?,id,?,?,?,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,created_at FROM articles WHERE id=?",
  ).run("protected-version", "1", "protected-version-hash", "import", articleId);
}

test("pending HJ body recheck corrects a private date and preserves metadata-only, then recovers the actual long decision", async t => {
  const {db,bindings,rawWrites}=fixture(t);
  const missing={...sourceMetadata(),resolutionType:"SENTENCIA",sourceTextStatus:"awaiting_hj_full_text",
    review:{required:true,reason:"official_source_body_and_date_mismatch"}};
  const oldTitle="SENTENCIA 55/2026, 2026-09-23";
  const oldPlaceholder=oldTitle+"\n"+officialUrl;
  seed(db,{content_type:"decision",original_title:oldTitle,original_published_at:"2026-09-23T00:00:00.000Z",
    source_metadata:JSON.stringify(missing),cleaned_text:oldPlaceholder,content_hash:hash(oldPlaceholder)});
  const candidate:NativeStageCandidate={sourceKey:"es-tribunal-constitucional",url:officialUrl,title:oldTitle,
    publishedAt:"2026-09-23T00:00:00.000Z",contentType:"decision",metadata:{hjId:"32148",review:missing.review,collection:{}}};
  const payload={TIPO_RESOLUCION:"SENTENCIA",NUMERO_RESOLUCION:55,ANNO_RESOLUCION:2026,
    FECHA_REGISTRO:"22/09/2026 0:00:00",CONTENIDO_IRRELEVANTE_PARA_INTERNET:false,
    AVISO:"Este auto no incorpora doctrina constitucional."};
  const crawl=async (fields:Record<string,unknown>={})=>crawlNativeStageCandidate(structuredClone(candidate),bindings,{
    fetch:async input=>String(input).endsWith("/robots.txt")?new Response("User-agent: *\nAllow: /\nCrawl-delay: 0"):
      new Response(JSON.stringify({...payload,...fields}),{headers:{"content-type":"application/json"}})});
  const empty=await crawl();
  assert.equal(object(empty.candidate.metadata.review).reason,"official_source_body_unavailable");
  assert.equal(object(empty.candidate.metadata.officialHjBodySnapshot).bodyAvailable,false);
  assert.equal(object(empty.candidate.metadata.officialHjBodySnapshot).identityBasis,"official_metadata_endpoint");
  const wrong=await crawl({ID:99999});
  assert.equal(wrong.candidate.metadata.officialHjBodySnapshot,undefined);
  assert.equal((await persist(wrong,bindings,"wrong-pending-identity",freshFetch)).outcome,"preserved");
  assert.equal((await persist(empty,bindings,"pending-date-recheck",freshFetch)).status,"needs_review");
  const corrected=article(db);
  assert.equal(corrected.original_published_at,"2026-09-22T00:00:00.000Z");
  assert.equal(corrected.original_title,"SENTENCIA 55/2026, 2026-09-22");
  assert.equal(corrected.status,"metadata_only");
  assert.equal(corrected.summary_json,null);
  assert.equal(corrected.lifecycle_review_state,"needs_review");
  assert.equal(object(metadata(db).review).reason,"official_source_body_unavailable");
  assert.equal(rawWrites.length,1);
  assert.equal(JSON.parse(new TextDecoder().decode(rawWrites[0].bytes)),empty.text);
  const complete=await crawl({ID:32148,RESOLUCIONES_ANTECEDENTES:[{TEXTO:"Antecedentes de la sentencia. ".repeat(70)}],
    RESOLUCIONES_FUNDAMENTOS:[{TEXTO:"Fundamentos jurídicos de la decisión. ".repeat(80)}],
    RESOLUCIONES_DICTAMEN:[{TEXTO:"Fallo: se resuelve el recurso."}]});
  assert.equal(complete.candidate.metadata.review,undefined);
  assert.equal(object(complete.candidate.metadata.officialHjBodySnapshot).bodyAvailable,true);
  assert.equal(object(complete.candidate.metadata.officialHjBodySnapshot).identityBasis,"response_id");
  const recovered=await persist(complete,bindings,"pending-full-body-recheck",newerFetch);
  assert.equal(recovered.status,"cleaned");
  assert.equal(article(db).status,"cleaned");
  assert.equal(article(db).translation_status,"pending");
  assert.equal(article(db).lifecycle_review_state,"unreviewed");
  assert.equal(article(db).lifecycle_attention_state,"clear");
  assert.equal(metadata(db).review,undefined);
  assert.equal(metadata(db).sourceTextStatus,"available");
  assert.equal(db.rows("article_publications_p3").length,0);
  assert.equal(db.rows("article_lifecycle_events_p2").at(-1)?.reason_code,"spain_pending_body_gate_resolved");
});

test("pending HJ recheck cannot change a different identity or an independent publication",async t=>{
  const {db,bindings}=fixture(t);
  const source=await refreshedSource(bindings);
  seed(db,{source_metadata:JSON.stringify({...sourceMetadata(),review:{required:true,reason:"official_source_body_unavailable"},sourceTextStatus:"awaiting_hj_full_text"})});
  const before=snapshot(db);
  // A previously valid short-body proof alone is not a fresh pending-body snapshot.
  delete source.candidate.metadata.officialHjBodySnapshot;
  assert.equal((await persist(source,bindings,"no-fresh-pending-proof")).outcome,"preserved");
  assert.deepEqual(snapshot(db),before);
});

test("verified short AUTO persistence resolves only the mechanical source gate across metadata and both review stores", async (t) => {
  const { db, bindings, rawWrites } = fixture(t);
  const source = await refreshedSource(bindings);
  const result = await persist(source, bindings);
  assert.equal(result.outcome, "refreshed");
  assert.equal(result.articleId, articleId);
  assert.equal(result.status, "cleaned");
  const row = article(db);
  assert.equal(row.cleaned_text, normalizeNativeSourceText(source.text));
  assert.equal(row.content_hash, hash(source.text));
  assert.equal(row.fetched_at, freshFetch);
  assert.equal(row.review_state, null);
  assert.equal(row.lifecycle_collection_state, "source_text_ready");
  assert.equal(row.lifecycle_processing_state, "ready");
  assert.equal(row.lifecycle_review_state, "unreviewed");
  assert.equal(row.lifecycle_attention_state, "clear");
  assert.equal(row.lifecycle_attention_code, null);
  assert.equal(Number(row.lifecycle_revision), 6);
  assert.equal(row.status, "cleaned");
  assert.equal(row.translation_status, "pending");
  assert.equal(row.summary_json, null);
  assert.equal(row.korean_title, null);
  const saved = metadata(db);
  assert.equal(saved.review, undefined, "the old persisted review must not reappear in a shallow metadata merge");
  assert.equal(saved.sourceTextAvailable, true);
  assert.equal(saved.sourceTextStatus, "available");
  assert.equal(object(saved.collection).publishable, true);
  assert.equal(object(saved.collection).reason, undefined);
  assert.equal(object(saved.collectionSafety).publishable, true);
  assert.equal(saved.cleanedTextSha256, undefined);
  assert.equal(saved.rawTextSha256, undefined);
  const quality = object(saved.sourceTextQuality);
  assert.equal(quality.policy, "spain-hj-short-auto-v1");
  assert.equal(quality.accepted, true);
  assert.equal(quality.cleanedTextLength, source.text.length);
  assert.equal(quality.minLength, 500);
  assert.equal("text" in quality, false);
  assert.equal(rawWrites.length, 1);
  assert.match(rawWrites[0].key, /^artifacts\/article_raw\/es-tribunal-constitucional\//);
  assert.equal(JSON.parse(new TextDecoder().decode(rawWrites[0].bytes)), source.text);
  const events = db.rows("article_lifecycle_events_p2");
  assert.equal(events.length, 1);
  assert.equal(events[0].actor_type, "ingestion");
  assert.equal(events[0].transition_source, "ingestion.refresh");
  assert.equal(events[0].reason_code, "spain_short_source_gate_resolved");
  assert.equal(events[0].review_state, "unreviewed");
  assert.equal(Number(events[0].from_revision), 5);
  assert.equal(Number(events[0].to_revision), 6);
  assert.equal(db.rows("article_publications_p3").length, 0);
  assert.equal(db.rows("article_content_versions_p3").length, 0);
  assert.equal(db.rows("article_cache_outbox_p3").length, 0);

  await persist(source, bindings);
  assert.equal(article(db).review_state, null);
  assert.equal(article(db).lifecycle_review_state, "unreviewed");
  assert.equal(Number(article(db).lifecycle_revision), 6);
  assert.equal(db.rows("article_lifecycle_events_p2").length, 1, "a replay must not create a second recovery event");
});

test("literal consecutive NBSP in official short sections keeps collection evidence aligned with persisted cleanup", async (t) => {
  const { db, bindings } = fixture(t);
  const source = await refreshedSource(bindings, { literalNbsp: true });
  const clean = normalizeNativeSourceText(source.text);
  assert.equal(source.text, clean);
  assert.doesNotMatch(source.text, /\u00a0/);
  assert.equal(object(source.candidate.metadata.sourceTextQuality).cleanedTextLength, clean.length);
  const result = await persist(source, bindings);
  assert.equal(result.outcome, "refreshed");
  assert.equal(result.status, "cleaned");
  assert.equal(article(db).cleaned_text, clean);
  assert.equal(object(metadata(db).sourceTextQuality).cleanedTextLength, clean.length);
  assert.equal(article(db).review_state, null);
  assert.equal(article(db).lifecycle_review_state, "unreviewed");
});

test("same-hash short source recovery repairs stale review stores instead of taking the metadata-only fast path", async (t) => {
  const { db, bindings } = fixture(t);
  const source = await refreshedSource(bindings);
  seed(db, { cleaned_text: source.text, content_hash: hash(source.text) });
  const result = await persist(source, bindings);
  assert.equal(result.outcome, "refreshed");
  assert.equal(article(db).review_state, null);
  assert.equal(article(db).lifecycle_review_state, "unreviewed");
  assert.equal(article(db).lifecycle_collection_state, "source_text_ready");
  assert.equal(article(db).lifecycle_processing_state, "ready");
  assert.equal(metadata(db).review, undefined);
  assert.equal(db.rows("article_lifecycle_events_p2").length, 1);
});

test("short text without matching current source evidence cannot resolve the persisted strict review", async (t) => {
  for (const variant of ["missing evidence", "incomplete accepted proof", "mismatched cleaned length"] as const) {
    await t.test(variant, async (subtest) => {
      const { db, bindings } = fixture(subtest);
      const source = await refreshedSource(bindings);
      if (variant === "missing evidence") delete source.candidate.metadata.sourceTextQuality;
      else if (variant === "incomplete accepted proof") {
        source.candidate.metadata.sourceTextQuality = { accepted: true, policy: "spain-hj-short-auto-v1", cleanedTextLength: source.text.length };
      } else object(source.candidate.metadata.sourceTextQuality).cleanedTextLength = source.text.length + 1;
      await persist(source, bindings);
      assert.equal(article(db).review_state, "needs_triage");
      assert.equal(article(db).lifecycle_review_state, "needs_review");
      assert.notEqual(article(db).status, "cleaned");
      assert.equal(object(metadata(db).review).required, true);
      assert.equal(db.rows("article_lifecycle_events_p2").some((event) => event.reason_code === "spain_short_source_gate_resolved"), false);
    });
  }
});

test("short source recovery preserves existing editorial decisions and rows outside the exact mechanical gate", async (t) => {
  const cases: Array<{ name: string; values: Record<string, SQLInputValue> }> = [
    { name: "operator review", values: { source_metadata: JSON.stringify({ ...sourceMetadata(), review: { required: true, reason: "operator_review_required" } }) } },
    { name: "strict review carrying an editorial note", values: { source_metadata: JSON.stringify({ ...sourceMetadata(), review: { ...strictReview, note: "Keep this independent review decision." } }) } },
    { name: "physical closed-private decision", values: { review_state: "closed_private" } },
    { name: "physical approved decision", values: { review_state: "approved" } },
    { name: "lifecycle closed-private decision", values: { lifecycle_review_state: "closed_private" } },
    { name: "lifecycle approved decision", values: { lifecycle_review_state: "approved" } },
    { name: "lifecycle approval for processing", values: { lifecycle_review_state: "approved_for_processing" } },
    { name: "existing summary", values: { summary_json: JSON.stringify({ summary: "A previously reviewed synthetic summary." }) } },
    { name: "non-null empty summary object", values: { summary_json: "{}" } },
    { name: "legacy summarized row", values: { status: "summarized", summarized_at: oldFetch } },
    { name: "different attention reason", values: { lifecycle_attention_code: "operator.manual_review" } },
    { name: "already-running processing", values: { lifecycle_processing_state: "running" } },
  ];
  for (const entry of cases) {
    await t.test(entry.name, async (subtest) => {
      const { db, bindings } = fixture(subtest);
      update(db, entry.values);
      const before = snapshot(db);
      const source = await refreshedSource(bindings);
      const result = await persist(source, bindings);
      assert.equal(result.outcome, "preserved");
      assert.deepEqual(snapshot(db), before);
    });
  }
});

test("every existing P3 publication state and a version-only record prevent automatic short-source review release", async (t) => {
  for (const state of ["draft", "in_review", "published", "withdrawn"] as const) {
    await t.test(state, async (subtest) => {
      const { db, bindings } = fixture(subtest);
      addPublication(db, state);
      const before = snapshot(db);
      const source = await refreshedSource(bindings);
      assert.equal((await persist(source, bindings)).outcome, "preserved");
      assert.deepEqual(snapshot(db), before);
    });
  }
  await t.test("content version without a publication", async (subtest) => {
    const { db, bindings } = fixture(subtest);
    addVersion(db);
    const before = snapshot(db);
    const source = await refreshedSource(bindings);
    assert.equal((await persist(source, bindings)).outcome, "preserved");
    assert.deepEqual(snapshot(db), before);
  });
});

test("an older fetched short source leaves the newer Core snapshot and lifecycle unchanged", async (t) => {
  const { db, bindings, rawWrites } = fixture(t);
  update(db, { fetched_at: newerFetch, updated_at: newerFetch });
  const before = snapshot(db);
  const source = await refreshedSource(bindings);
  const result = await persist(source, bindings, "old-short-worker");
  assert.equal(result.outcome, "preserved");
  assert.equal(result.contentHash, before.article.content_hash);
  assert.deepEqual(snapshot(db), before);
  assert.equal(rawWrites.length, 0);
});

test("targeted short refresh accepts the expected Core hash and replays only the same committed request", async (t) => {
  const { db, bindings } = fixture(t);
  const source = await targetedSource(bindings);
  const marker = object(source.candidate.metadata.sourceRefresh);
  assert.equal(object(marker.command).expectedContentHash, article(db).content_hash);
  const first = await persist(source, bindings, "targeted-short-request");
  assert.equal(first.outcome, "refreshed");
  assert.equal(article(db).content_hash, hash(source.text));
  assert.notEqual(article(db).content_hash, object(marker.command).expectedContentHash);
  assert.deepEqual(metadata(db).sourceRefresh, marker);
  const revision = article(db).lifecycle_revision;
  const eventCount = db.rows("article_lifecycle_events_p2").length;
  const replay = await persist(source, bindings, "targeted-short-request");
  assert.equal(replay.outcome, "unchanged");
  assert.equal(article(db).content_hash, first.contentHash);
  assert.equal(article(db).lifecycle_revision, revision);
  assert.equal(db.rows("article_lifecycle_events_p2").length, eventCount);
  assert.deepEqual(metadata(db).sourceRefresh, marker);
});

test("targeted short refresh rejects changed snapshots, wrong or missing Core owners and command hash tampering", async (t) => {
  const cases: Array<{
    name: string;
    command?: Record<string, string>;
    mutate?: (db: SqliteD1, source: FreshSource) => void;
  }> = [
    {
      name: "expected hash no longer matches Core after the request was seeded",
      mutate: (db) => {
        const text = "A newer synthetic source was captured after this request was seeded. ".repeat(10);
        update(db, { cleaned_text: text, content_hash: hash(text), fetched_at: newerFetch, updated_at: newerFetch });
      },
    },
    { name: "wrong Core article owner", command: { articleId: "22222222-2222-4222-a222-222222222222" } },
    { name: "the Core owner was removed after seed", mutate: (db) => { db.db.prepare("DELETE FROM articles WHERE id=?").run(articleId); } },
    {
      name: "command changed without updating its canonical payload hash",
      mutate: (_db, source) => {
        object(object(source.candidate.metadata.sourceRefresh).command).operatorId = "tampered-operator";
      },
    },
  ];
  for (const entry of cases) {
    await t.test(entry.name, async (subtest) => {
      const { db, bindings, rawWrites } = fixture(subtest);
      const source = await targetedSource(bindings, entry.command);
      entry.mutate?.(db, source);
      const state = () => ({
        articles: db.rows("articles"),
        lifecycle: db.rows("article_lifecycle_events_p2"),
        publications: db.rows("article_publications_p3"),
        versions: db.rows("article_content_versions_p3"),
      });
      const before = state();
      await assert.rejects(persist(source, bindings, "invalid-targeted-request"), /crawler\.spain_refresh_precondition_failed/);
      assert.deepEqual(state(), before);
      assert.equal(rawWrites.length, 0);
    });
  }
});

test("a later short-source refresh preserves a concurrent summary after the mechanical review was already resolved", async (t) => {
  const { db, bindings } = fixture(t);
  const first = await refreshedSource(bindings);
  await persist(first, bindings);
  assert.equal(article(db).lifecycle_review_state, "unreviewed");
  const source = await refreshedSource(bindings, { revised: true });
  assert.notEqual(hash(source.text), article(db).content_hash);
  let injected = false;
  let winningSnapshot: ReturnType<typeof snapshot> | undefined;
  db.beforeBatch = () => {
    if (injected) return;
    injected = true;
    update(db, { summary_json: JSON.stringify({ summary: "A concurrent summary of the already recovered source." }) });
    winningSnapshot = snapshot(db);
  };
  const result = await persist(source, bindings, "later-short-source", newerFetch);
  assert.equal(injected, true);
  assert.ok(winningSnapshot);
  assert.equal(result.outcome, "preserved");
  assert.deepEqual(snapshot(db), winningSnapshot);
  assert.equal(db.rows("article_lifecycle_events_p2").length, 1);
});

test("source CAS rolls back raced short-source and same-hash gate recovery without lifecycle side effects", async (t) => {
  for (const sameHash of [false, true]) {
    await t.test(sameHash ? "same-hash repair" : "changed source", async (subtest) => {
      const { db, bindings } = fixture(subtest);
      const source = await refreshedSource(bindings);
      if (sameHash) seed(db, { cleaned_text: source.text, content_hash: hash(source.text) });
      let injected = false;
      let winningSnapshot: ReturnType<typeof snapshot> | undefined;
      db.beforeBatch = () => {
        if (injected) return;
        injected = true;
        const text = sameHash ? source.text : "A newer complete synthetic source has already been captured. ".repeat(12);
        update(db, {
          fetched_at: newerFetch,
          updated_at: newerFetch,
          original_title: "Newer source snapshot",
          cleaned_text: text,
          content_hash: hash(text),
          source_metadata: JSON.stringify({ ...sourceMetadata(), ingestion: { runId: "newer-source-worker" } }),
        });
        winningSnapshot = snapshot(db);
      };
      const result = await persist(source, bindings, "losing-short-worker");
      assert.equal(injected, true);
      assert.ok(winningSnapshot);
      assert.equal(result.outcome, "preserved");
      assert.equal(result.contentHash, winningSnapshot.article.content_hash);
      assert.deepEqual(snapshot(db), winningSnapshot);
      assert.equal(db.rows("article_lifecycle_events_p2").length, 0);
    });
  }
});

test("review, summary, publication and version races fence short-source gate release atomically", async (t) => {
  const races: Array<{ name: string; mutate: (db: SqliteD1) => void }> = [
    { name: "manual private decision and lifecycle revision", mutate: (db) => update(db, { review_state: "closed_private", lifecycle_review_state: "closed_private", lifecycle_revision: "6" }) },
    { name: "summary arrives without a source timestamp change", mutate: (db) => update(db, { summary_json: JSON.stringify({ summary: "A concurrent summary must survive." }) }) },
    { name: "publication arrives without a source row change", mutate: (db) => addPublication(db, "published") },
    { name: "content version arrives without a source row change", mutate: (db) => addVersion(db) },
  ];
  for (const entry of races) {
    await t.test(entry.name, async (subtest) => {
      const { db, bindings } = fixture(subtest);
      const source = await refreshedSource(bindings);
      let injected = false;
      let winningSnapshot: ReturnType<typeof snapshot> | undefined;
      db.beforeBatch = () => {
        if (injected) return;
        injected = true;
        entry.mutate(db);
        winningSnapshot = snapshot(db);
      };
      const result = await persist(source, bindings, "raced-short-recovery");
      assert.equal(injected, true);
      assert.ok(winningSnapshot);
      assert.equal(result.outcome, "preserved");
      assert.deepEqual(snapshot(db), winningSnapshot);
      assert.equal(db.rows("article_lifecycle_events_p2").length, 0);
    });
  }
});

test("reserved short-source recovery cannot be requested without internal proof or through quarantine", async (t) => {
  const { transitionArticleLifecycleInD1 } = await import("../lib/cloudflare/core-write/authority");
  for (const operation of ["clear", "quarantine"] as const) {
    await t.test(operation, async (subtest) => {
      const { db } = fixture(subtest);
      const binding = db as unknown as Parameters<typeof transitionArticleLifecycleInD1>[0];
      const before = snapshot(db);
      const input: Parameters<typeof transitionArticleLifecycleInD1>[1] = {
        articleId,
        expectedRevision: 5,
        idempotencyKey: `external-short-source-${operation}-two-arguments`,
        actorType: "ingestion",
        actorId: "worldcons-ingest-native-v1",
        source: "ingestion.refresh",
        reasonCode: "spain_short_source_gate_resolved",
        collectionState: "source_text_ready",
        processingState: "ready",
        reviewState: "unreviewed",
        attention: operation === "clear"
          ? { operation, resolvesCodes: ["collection.metadata_only"] }
          : { operation, code: "collection.metadata_only", retryable: true, severity: "low", source: "collection" },
      };
      const ordinary = await transitionArticleLifecycleInD1(binding, input);
      assert.ok(!ordinary.ok);
      assert.equal(ordinary.error.code, "illegal_transition");
      assert.deepEqual(snapshot(db), before);

      // Supplying two atomic statements still cannot substitute for the
      // separately held internal proof. Neither statement may execute.
      const atomicBefore = [
        binding.prepare("UPDATE articles SET original_title=? WHERE id=?").bind("Unverified source must not write", articleId),
        binding.prepare("SELECT 1 AS unverified_source_marker"),
      ];
      const batched = await transitionArticleLifecycleInD1(binding, {
        ...input, idempotencyKey: `external-short-source-${operation}-three-arguments`,
      }, atomicBefore);
      assert.ok(!batched.ok);
      assert.equal(batched.error.code, "illegal_transition");
      assert.deepEqual(snapshot(db), before);
    });
  }
});
