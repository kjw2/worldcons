import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import type { D1RuntimeDatabase } from "../lib/cloudflare/d1/runtime-binding";
import { runWithRuntimeD1Bindings } from "../lib/cloudflare/d1/runtime-binding";
import { runD1SummaryDrain, runD1SummarizeArticle } from "../lib/cloudflare/summary/d1-summary-drain";
import { runD1PublishArticle } from "../lib/cloudflare/publication/d1-publication-drain";
import { readDiscoverySnapshot } from "../lib/cloudflare/ingest-stages/discovery-coverage";
import { courtWaits } from "../lib/cloudflare/ingest-stages/official-wait";
import { readStageExceptionRegister } from "../lib/ops/stage-evidence";
import { INGEST_STAGE_QUEUES, type IngestStage, type IngestStageQueueMessage } from "../lib/cloudflare/ingest-stages/contracts";
import { dispatchIngestStagePass } from "../lib/cloudflare/ingest-stages/dispatcher";
import { ingestStageGateFromEnvironment } from "../lib/cloudflare/ingest-stages/flags";
import { getIngestStageJobById, registerIngestStageJob } from "../lib/cloudflare/ingest-stages/repository";
import { NEURIS_TEXT_POLICY } from "../workers/async-pipeline/src/neuris-text";
import { runDiscoveryCoverageScheduled } from "../workers/async-pipeline/src/discovery-coverage-scheduled";
import { consumeIngestStageBatch } from "../workers/async-pipeline/src/ingest-stage-consumer";
import { enqueueDailyStageDiscovery } from "../workers/async-pipeline/src/ingest-stage-discovery-scheduled";
import { createIngestStageHandlers, type IngestStageRawBucket } from "../workers/async-pipeline/src/ingest-stage-handlers";
import { persistNativeStageRecord, normalizeNativeSourceText, verifyBverfgOfficialText, type NativeCrawlerBindings } from "../workers/async-pipeline/src/native-crawler";
import { NEURIS_CORE_POLICY, runNeurisCorePromotion } from "../workers/async-pipeline/src/neuris-core-promotion";
import { parseNeurisMetadataCommand, runNeurisMetadataOperator } from "../workers/async-pipeline/src/neuris-metadata-operator";
import { handleStageCanary } from "../workers/async-pipeline/src/stage-canary-route";
import {
  createNeurisBverfgClient, NEURIS_MAX_BYTES, NEURIS_ORIGIN, NEURIS_POLICY, NeurisRequestError,
  neurisDailyWindow, neurisDetailUrl, neurisMode, parseNeurisDetail, parseNeurisSearchPage,
} from "../workers/async-pipeline/src/neuris-bverfg";
import {
  resumeNeurisDetail, archiveNeuris, compareNeurisCore, compareNeurisInventory, NEURIS_PROCESSING_POLICY, neurisStageCandidate, sha256Bytes,
  readBverfgCoreIdentities, registerArchivedNeurisNormalization, verifyArchivedNeuris,
} from "../workers/async-pipeline/src/neuris-bverfg-stage";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { neurisOfficialFixture } from "./helpers/neuris-official-fixture";
import { bverfgOfficialDecisionUrl } from "../lib/ingest/official-source-verify";
import { canonicalJson } from "@/lib/backfill/canonical-json";
import { transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { HUMAN_APPROVAL_POLICY, NEURIS_OPERATOR_APPROVAL_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { runNeurisDownstream, NEURIS_DOWNSTREAM_POLICY, screenNeurisPrivateAiSource, automaticNeurisSummaryIssue } from "../workers/async-pipeline/src/neuris-downstream";
import { SummarySchema } from "@/lib/ai/schema";
import { parseNeurisAiOperatorCommand, assertNeurisAiOperatorAllowed } from "../workers/async-pipeline/src/neuris-metadata-operator";
import { readNeurisAutoStage, registerArchivedNeurisDownstream, neurisAutoVersion } from "../workers/async-pipeline/src/neuris-auto-contract";
import { runNeurisAutomaticStage } from "../workers/async-pipeline/src/neuris-auto-stage";
import { runNeurisRecoverableAi } from "../workers/async-pipeline/src/neuris-ai-recovery";
import { validSummary } from "./helpers/e2e-m4-summary";
import { buildNeurisSummaryUserPrompt, buildSummaryUserPrompt, NEURIS_FULL_SOURCE_MAX_CHARS, NEURIS_FULL_SOURCE_MAX_BYTES } from "../lib/ai/prompts";
import type { NormalizedArticle } from "../lib/sources/types";

const source = "de-bverfg";
const firstDate = "2026-11-16";
const firstId = "KVRE467482601";
const firstEcli = "ECLI:DE:BVerfG:2026:rs20261116.1bvr180322";
const dockets = ["1 BvR 2234/22", "1 BvR 2058/22", "1 BvR 1803/22"];
const websiteUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/rk20261126_1bvr006626.html";
const online = {
  WORLDCONS_INGEST_STAGES_ENABLED: "true",
  WORLDCONS_INGEST_STAGE_ENVIRONMENT: "production",
  WORLDCONS_INGEST_STAGE_ALLOWLIST: "discovery,crawl,normalize,translate,public-judgment,publish,search",
  WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST: source,
};
const window = neurisDailyWindow("2026-12-01");
const now = "2026-12-01T21:00:00.000Z";

test("IAM private AI operator command accepts only one exact evidence-bound case and screens direct identifiers", () => {
  const articleId = crypto.randomUUID(), normalizeJobId = crypto.randomUUID();
  const payload = { mode: "summarize-neuris-ai-one", articleId, normalizeJobId,
    evidenceHash: "a".repeat(64), bodySha256: "b".repeat(64), sourceReviewNote: "Official source checked." };
  const parsed = parseNeurisAiOperatorCommand(payload)!;
  assert.equal(parsed.mode, payload.mode);
  assertNeurisAiOperatorAllowed(parsed, { mode: "primary", allowlist: normalizeJobId });
  assert.throws(() => assertNeurisAiOperatorAllowed(parsed, { mode: "primary", allowlist: crypto.randomUUID() }), /not_enabled/);
  assert.throws(() => parseNeurisAiOperatorCommand({ ...payload, publicationAuthorized: true }), /invalid_iam_ai_command/);
  assert.throws(() => parseNeurisAiOperatorCommand({ ...payload, mode: "publish-neuris-one" }), /invalid_iam_ai_command/);
  assert.equal(parseNeurisAiOperatorCommand({ ...payload, mode: "publish-neuris-one",
    privateSummaryHash: "c".repeat(64), publicationSummary: validSummary })?.mode, "publish-neuris-one");
  assert.throws(() => parseNeurisAiOperatorCommand({ ...payload, bodySha256: "wrong" }), /invalid_iam_ai_command/);
  assert.equal(screenNeurisPrivateAiSource("Der Antrag ist unzulässig.").email, 0);
  assert.equal(screenNeurisPrivateAiSource("Kontakt: fixture@example.invalid").email, 1);
  assert.equal(screenNeurisPrivateAiSource("geboren am 01.01.2000").birthDate, 1);
});

function searchItem(overrides: Record<string, unknown> = {}) {
  return { item: { documentNumber: firstId, decisionDate: firstDate, ecli: firstEcli, fileNumbers: dockets,
    documentType: "Urteil", courtType: "BVerfG", courtName: "BVerfG", ...overrides } };
}

function searchPage(member = [searchItem()], totalItems = member.length, next: string | null = null) {
  return { member, totalItems, view: { next } };
}

function detail(overrides: Record<string, unknown> = {}) {
  return { dokumentNummer: firstId, datum: firstDate, ecli: firstEcli, aktenzeichenListe: dockets, dokumenttyp: "Urteil",
    gericht: "BVerfG", courtName: "BVerfG", vorabdokument: false, tenor: "<p>Der Antrag wird abgelehnt.</p>",
    title: "untrusted search title", ...overrides };
}

function firstIdentity() {
  return parseNeurisSearchPage(searchPage(), window, 0, 50).rows[0];
}

test("NeuRIS preserves literal legal pinpoints without retaining tags or script content", () => {
  const refs = ["<255>", "<66>", "<238>", "<219 f.>", "<337 f. Rn. 4>", "<C>", "<13 ff.>", "<101 Rn. 2>",
    "<288ff.>", "<368, 379>", "<3, 45>", "<102 f.Rn. 206 ff.>"];
  const gruende = "<p>" + refs.join(" ") + " &lt;42&gt; <strong>Text</strong></p><script>private <15></script>";
  const raw = detail({ tenor: null, gruende });
  for (const normalize of [false, true]) {
    const current = parseNeurisDetail(raw, firstIdentity(), normalize);
    assert.equal(current.body, refs.join(" ") + " <42> Text");
    assert.equal(parseNeurisDetail(raw, firstIdentity(), normalize, "legacy").body, "<42> Text");
  }
  const columns = detail({ tenor: null, gruende: "Plenarprotokoll S. 22284 <B>) und S. 53 <C>." });
  assert.equal(parseNeurisDetail(columns, firstIdentity(), true).body, "Plenarprotokoll S. 22284 <B>) und S. 53 <C>.");
  const bold = detail({ tenor: null, gruende: "S. 22284 <B>Text</B> <a href='/'>Link</a>" });
  assert.equal(parseNeurisDetail(bold, firstIdentity(), true).body, "S. 22284 Text Link");
  const special = detail({ tenor: null, gruende: "<p>A <C> &amp; &lt;66&gt;</p><iframe>discard <42></iframe>" });
  assert.equal(parseNeurisDetail(special, firstIdentity(), true).body, "A <C> & <66>");
  assert.equal(parseNeurisDetail(detail({ tenor: "<p>Tenor <17></p>" }), firstIdentity(), true).content, "order_only");
});

function fixture(t: { after(callback: () => void): void }) {
  const ingest = new SqliteD1("ingest");
  const core = new SqliteD1();
  t.after(() => { ingest.close(); core.close(); });
  let time = Date.parse(now);
  const transport = { clock: () => time, sleep: async (ms: number) => { time += ms; } };
  const values = new Map<string, Uint8Array>();
  const conditionalPuts: string[] = [];
  const bucket: IngestStageRawBucket = {
    async put(key, value, options) {
      const condition = (options as { onlyIf?: { etagDoesNotMatch?: string } } | undefined)?.onlyIf;
      if (condition?.etagDoesNotMatch === "*") {
        conditionalPuts.push(key);
        // R2 returns null, not an exception, when a conditional write loses.
        if (values.has(key)) return null;
      }
      values.set(key, new Uint8Array(value));
      return { key, etag: "fixture-" + crypto.randomUUID() };
    },
    async get(key) {
      const value = values.get(key);
      return value ? { size: value.byteLength, arrayBuffer: async () => new Uint8Array(value).buffer } : null;
    },
  };
  const bindings = { WORLDCONS_INGEST: ingest, WORLDCONS_CORE: core, WORLDCONS_RAW: bucket } as unknown as NativeCrawlerBindings;
  const getJson = (key: string) => JSON.parse(new TextDecoder().decode(values.get(key)));
  return { ingest, core, bucket, transport, getJson, values, conditionalPuts, bindings };
}

function website(input: RequestInfo | URL) {
  const url = new URL(String(input));
  assert.equal(url.hostname, "www.bundesverfassungsgericht.de");
  if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\nCrawl-delay: 30");
  if (url.pathname === "/") return new Response('<a href="' + websiteUrl + '">1 BvR 66/26</a>');
  assert.equal(String(input), websiteUrl);
  return new Response("<main>ECLI:DE:BVerfG:2026:rk20261126.1bvr006626 " + "Gerichtliche Entscheidungsgründe. ".repeat(100) + "</main>");
}

function registry(f: ReturnType<typeof fixture>, mode: string, fetcher: typeof fetch,
  neurisAutomatic?: Parameters<typeof createIngestStageHandlers>[0]["neurisAutomatic"],
  courtResponse?: (url: string, init?: RequestInit) => Response, stamp = now) {
  let apiDetail: Record<string, unknown>;
  const fetchWithCourtFixture: typeof fetch = async (input, init) => {
    const url = String(input);
    const accept = new Headers(init?.headers).get("accept");
    if (!url.startsWith(NEURIS_ORIGIN) && init?.redirect === "manual" &&
        (accept === "text/plain" || accept === "text/html,application/xhtml+xml")) {
      if (courtResponse) return courtResponse(url, init);
      if (accept === "text/plain") return new Response("User-agent: *\nAllow: /\nCrawl-delay: 30");
      const html = neurisOfficialFixture({
        ecli: String(apiDetail.ecli), dockets: apiDetail.aktenzeichenListe as string[],
        tenor: String(apiDetail.tenor ?? ""), reasons: String(apiDetail.gruende ?? ""),
        leitsatz: String(apiDetail.leitsatz ?? ""),
      });
      return new Response(html, { headers: { "content-type": "text/html" } });
    }
    const response = await fetcher(input, init);
    if (url.startsWith(NEURIS_ORIGIN + "/v1/rechtsprechung/") && response.ok) apiDetail = await response.clone().json();
    return response;
  };
  return createIngestStageHandlers({ crawlerBindings: f.bindings, rawBucket: f.bucket, bverfgNeurisMode: mode,
    fetch: fetchWithCourtFixture, now: () => stamp, neurisTransport: f.transport, neurisAutomatic,
    translation: { async summarize() { throw Error("AI must stay closed"); } },
    publication: { async publish() { throw Error("publication must stay closed"); } } });
}

async function runStage(f: ReturnType<typeof fixture>, stage: IngestStage, handlers: ReturnType<typeof registry>,
  coreDb: D1RuntimeDatabase = f.core, stamp = now) {
  const messages: IngestStageQueueMessage[] = [];
  await dispatchIngestStagePass({ ingestDb: f.ingest, queue: { async send(body) { messages.push(body); return { ok: true }; } },
    stage, workerId: "test", limit: 20, leaseSeconds: 300, now:stamp });
  const acked: string[] = [];
  const result = await consumeIngestStageBatch({
    queue: INGEST_STAGE_QUEUES[stage],
    messages: messages.map(body => ({ body, ack: () => acked.push(body.jobId), retry: () => assert.fail("unexpected transport retry") })),
  }, { gate: ingestStageGateFromEnvironment(online), ingestDb: f.ingest, coreDb, handlers, now:stamp, env: {}, invalidRetryDelaySeconds: 300 });
  assert.equal(acked.length, messages.length);
  return result;
}

test("NeuRIS bounded full-source prompt preserves all 69326 characters and legacy prompt stays unchanged", () => {
  const suffix = " ECLI:DE:BVerfG:2026:rk20261008.2bvr052424. Ende der Entscheidungsgründe.";
  const body = "A".repeat(69_326 - suffix.length) + suffix;
  const article: NormalizedArticle = {
    sourceKey: source, jurisdiction: "Germany", institutionName: "Federal Constitutional Court of Germany",
    contentType: "decision", originalLanguage: "de", originalTitle: "2 BvR 524/24",
    originalUrl: neurisDetailUrl(firstId), canonicalUrl: neurisDetailUrl(firstId),
    originalPublishedAt: firstDate, cleanedText: body,
  };
  const prompt = buildNeurisSummaryUserPrompt(article);
  assert.equal(body.length, 69_326);
  assert.ok(prompt.includes(body));
  assert.ok(prompt.includes(suffix));
  assert.ok(!buildSummaryUserPrompt(article).includes(suffix));
  assert.throws(() => buildNeurisSummaryUserPrompt({ ...article, cleanedText: "A".repeat(NEURIS_FULL_SOURCE_MAX_CHARS + 1) }), /source_exceeds_summary_limit/);
  assert.throws(() => buildNeurisSummaryUserPrompt({ ...article, cleanedText: "漢".repeat(NEURIS_FULL_SOURCE_MAX_BYTES / 3) + "x" }), /source_exceeds_summary_limit/);
  assert.throws(() => buildNeurisSummaryUserPrompt({ ...article, cleanedText: "" }), /source_exceeds_summary_limit/);
});

test("strict BVerfG identity and inclusive daily window", () => {
  assert.deepEqual(window, { from: "2026-10-03", to: "2026-12-01" });
  assert.equal(firstIdentity().ecli, firstEcli.toLowerCase());
  for (const [input, error] of [
    [searchItem({ courtType: "BGH" }), /wrong_search_court/],
    [searchItem({ courtName: "BGH" }), /wrong_search_court/],
    [searchItem({ decisionDate: "2026-02-30" }), /invalid_date/],
    [searchItem({ decisionDate: "2026-11-15" }), /invalid_ecli/],
    [searchItem({ ecli: firstEcli.replace(":2026:", ":2025:") }), /invalid_ecli/],
    [searchItem({ documentNumber: "../decision" }), /invalid_document_number/],
    [searchItem({ ecli: null, decisionDate: "2026-10-02" }), /outside_window/],
    [searchItem({ vorabdokument: true }), /provisional/],
  ] as const) assert.throws(() => parseNeurisSearchPage(searchPage([input]), window, 0, 50), error);
  const expected = firstIdentity();
  for (const [changes, error] of [
    [{ gericht: "BGH" }, /wrong_detail_court/], [{ courtName: "BGH" }, /wrong_detail_court/],
    [{ dokumentNummer: "KVRE467492601" }, /detail_identity_mismatch/], [{ vorabdokument: true }, /provisional/],
    [{ dokumenttyp: "Beschluss" }, /detail_identity_mismatch/],
    [{ aktenzeichenListe: dockets.slice(1) }, /detail_identity_mismatch/],
    [{ datum: "2026-11-15", ecli: firstEcli.replace("20261116", "20261115") }, /detail_identity_mismatch/],
    [{ ecli: null }, /detail_identity_mismatch/],
  ] as const) assert.throws(() => parseNeurisDetail(detail(changes), expected), error);
  assert.equal(parseNeurisDetail(detail({ aktenzeichenListe: [...dockets].reverse() }), expected).identityVerified, true);
});

test("order-only, short and empty authoritative text remain unpadded", () => {
  const expected = firstIdentity();
  const oneOrder = parseNeurisDetail(detail(), expected);
  assert.equal(oneOrder.content, "order_only");
  assert.equal(oneOrder.body, "Der Antrag wird abgelehnt.");
  const short = parseNeurisDetail(detail({ tenor: null, gruende: "<p>&Uuml;ber § 5.</p><script>ignore</script>" }), expected);
  assert.deepEqual([short.content, short.body], ["short", "Über § 5."]);
  const empty = parseNeurisDetail(detail({ tenor: null, ecli: null }), { ...expected, ecli: null });
  assert.deepEqual([empty.content, empty.body, empty.identityVerified], ["missing", "", false]);
  assert.throws(() => parseNeurisDetail(detail({ gruende: { html: "unknown" } }), expected), /invalid_body_field/);
});

test("search validates count, continuity, page budget and pagination", () => {
  const prior = parseNeurisSearchPage(searchPage([searchItem()], 2, "/view?omits=filters"), window, 0, 1);
  assert.equal(prior.more, true);
  assert.throws(() => parseNeurisSearchPage(searchPage(), window, 1, 1, prior), /page_count/);
  assert.throws(() => parseNeurisSearchPage(searchPage([searchItem()], 2), window, 1, 1, prior), /search_order/);
  assert.throws(() => parseNeurisSearchPage(searchPage([searchItem()], 2), window, 0, 1), /pagination/);
  assert.throws(() => parseNeurisSearchPage(searchPage([], 201), window, 0, 50), /page_budget/);
  assert.throws(() => parseNeurisSearchPage(searchPage([], 1), window, 0, 50), /page_count/);
  assert.equal(parseNeurisSearchPage(searchPage([]), window, 0, 50).total, 0);
});

test("HTTP reconstructs fixed, filtered URLs and spaces multiple pages and details", async t => {
  const f = fixture(t);
  const calls: number[] = [];
  const list = Array.from({ length: 51 }, (_, i) => searchItem({ documentNumber: "KVRE" + String(467482600 + i) }));
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push(f.transport.clock());
    assert.equal(url.origin, NEURIS_ORIGIN);
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "manual", "compatible with production workerd; never follow redirects");
    assert.ok(init.signal);
    if (url.pathname === "/v1/rechtsprechung") {
      const page = calls.length - 1;
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        court: "BVerfG", dateFrom: window.from, dateTo: window.to, sort: "documentNumber", size: "50", pageIndex: String(page),
      });
      return Response.json(page === 0 ? searchPage(list.slice(0, 50), 51, "https://untrusted.invalid/wrong")
        : searchPage(list.slice(50), 51));
    }
    assert.equal(url.href, neurisDetailUrl(firstId));
    return Response.json(detail());
  };
  const client = createNeurisBverfgClient(f.ingest, { ...f.transport, fetch: fetcher });
  const result = await client.search(window, async bytes => String(bytes.length));
  assert.equal(result.total, 51);
  assert.equal(result.rows.length, 51);
  assert.equal(result.pageRefs.length, 2);
  assert.equal((await client.detail(firstIdentity())).document.identityVerified, true);
  assert.deepEqual(calls.map(value => value - calls[0]), [0, 10_000, 20_000]);
});

test("HTTP rejects redirect and streamed overflow", async t => {
  const f = fixture(t);
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(NEURIS_MAX_BYTES)); controller.enqueue(Uint8Array.of(123)); controller.close(); },
  }), { headers: { "Content-Type": "application/json" } });
  const replies = [Response.redirect("https://another.invalid/"), response, new Response("not JSON")];
  const client = createNeurisBverfgClient(f.ingest, { ...f.transport, fetch: async () => replies.shift()! });
  await assert.rejects(client.detail(firstIdentity()), /unexpected_response_url/);
  await assert.rejects(client.detail(firstIdentity()), /response_too_large/);
  await assert.rejects(client.detail(firstIdentity()), /expected_json/);
});

test("provider Retry-After persists across separate discovery and crawl clients", async t => {
  const f = fixture(t);
  const requests: number[] = [];
  const date = new Date(Date.parse(now) + 300_000);
  const fetcher: typeof fetch = async () => {
    requests.push(f.transport.clock());
    return new Response(null, { status: 503, headers: { "Retry-After": date.toUTCString() } });
  };
  const client = () => createNeurisBverfgClient(f.ingest, { ...f.transport, fetch: fetcher });
  const expected = (error: unknown) => error instanceof NeurisRequestError && error.retryAt === date.getTime();
  await assert.rejects(client().search(window, async () => "never"), expected);
  await assert.rejects(client().detail(firstIdentity()), expected);
  assert.equal(requests.length, 1);
  const state = f.ingest.rows("source_request_governor_states")[0];
  assert.equal(state.next_request_not_before, date.toISOString());
});

test("Core match requires ECLI and date and collisions retain review identities", async t => {
  const f = fixture(t);
  const row = firstIdentity();
  const legacy = "https://www.bverfg.de/SharedDocs/Entscheidungen/DE/2026/11/rs20261116_1bvr180322.html?nn=68112";
  f.core.db.prepare("UPDATE articles SET source_key=?,canonical_url=?,original_url=?,original_published_at=?,source_metadata=?")
    .run(source, legacy, legacy, firstDate, JSON.stringify({ collection: { sourceUrlVerified: true } }));
  const identities = await readBverfgCoreIdentities(f.core);
  assert.equal(compareNeurisCore(row, identities).status, "existing");
  assert.equal(compareNeurisCore({ ...row, ecli: null }, identities).status, "review");
  const differentEcli = firstEcli.toLowerCase().replace(":rs", ":rk");
  assert.equal(compareNeurisCore({ ...row, ecli: differentEcli }, identities).status, "review");
  const anotherDay = { ...row, decisionDate: "2026-11-17", ecli: row.ecli!.replace("20261116", "20261117") };
  assert.equal(compareNeurisCore(anotherDay, identities).status, "additional_candidate");
  const anotherId = { ...row, documentNumber: "KVRE467492601" };
  assert.deepEqual(compareNeurisInventory(row, [row, anotherId, anotherDay]), [anotherId.documentNumber]);
  assert.equal(compareNeurisCore(row, [{ ...identities[0], date: "2026-11-17" }]).status, "review");
  assert.equal(compareNeurisCore(row, [{ ...identities[0], providerUrl: neurisDetailUrl(anotherId.documentNumber) }]).status, "review");
  f.core.db.prepare("UPDATE articles SET source_metadata='{}'").run();
  assert.equal(compareNeurisCore(row, await readBverfgCoreIdentities(f.core)).status, "review", "unverified URL cannot supply ECLI");
});

test("shadow daily seed dispatches legacy and private probe once with recorded R2 evidence", async t => {
  const f = fixture(t);
  let apiCalls = 0;
  const fetcher: typeof fetch = async input => {
    if (!String(input).startsWith(NEURIS_ORIGIN)) return website(input);
    apiCalls++;
    return Response.json(String(input).includes("?") ? searchPage() : detail());
  };
  const request = { sources: [source], now, limit: 1, mode: "shadow" } as const;
  assert.deepEqual((await enqueueDailyStageDiscovery(f.ingest, f.bucket, request)).map(job => job.created), [true, true]);
  assert.deepEqual((await enqueueDailyStageDiscovery(f.ingest, f.bucket, request)).map(job => job.created), [false, false]);
  const coreBefore = f.core.rows("articles");
  assert.equal((await runStage(f, "discovery", registry(f, "shadow", fetcher))).completed, 2);
  assert.equal(apiCalls, 2);
  const jobs = f.ingest.rows("ingest_stage_jobs");
  assert.equal(jobs.filter(job => job.stage === "crawl").length, 1, "legacy lane still fans out");
  const probe = jobs.find(job => String(job.article_id).startsWith("scheduled-neuris-shadow:"))!;
  const manifest = f.getJson(String(probe.result_ref));
  assert.equal(manifest.policy, NEURIS_POLICY);
  assert.equal(manifest.inventoryComplete, true);
  assert.equal(manifest.total, 1);
  assert.equal(manifest.countryCorpusComplete, false);
  assert.equal(manifest.pageRefs.length, 1);
  const receipt = f.getJson(manifest.shadowSample);
  assert.equal(receipt.identityVerified, true);
  assert.equal(receipt.content, "order_only");
  assert.equal(receipt.reviewRequired, true);
  assert.deepEqual(f.values.get(receipt.rawRef), new TextEncoder().encode(JSON.stringify(detail())));
  const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(f.values.get(receipt.rawRef)!))).toString("hex");
  assert.ok(receipt.rawRef.endsWith(hash + ".json"));
  assert.deepEqual(f.core.rows("articles"), coreBefore);
});

test("primary snapshot pins all candidate IDs and acquires privately through bounded reservation", async t => {
  const f = fixture(t);
  const secondId = "KVRE467492601";
  const fetcher: typeof fetch = async input => {
    const url = String(input);
    if (url.includes("?")) return Response.json(searchPage([searchItem(), searchItem({ documentNumber: secondId })]));
    if (url.startsWith(NEURIS_ORIGIN)) return Response.json(detail({ dokumentNummer: url.split("/").at(-1) }));
    return website(input);
  };
  await enqueueDailyStageDiscovery(f.ingest, f.bucket, { sources: [source], now, limit: 1, mode: "primary" });
  const handlers = registry(f, "primary", fetcher);
  assert.equal((await runStage(f, "discovery", handlers)).completed, 1);
  const discovery = f.ingest.rows("ingest_stage_jobs")[0];
  const snapshot = await readDiscoverySnapshot(f.ingest, f.bucket, String(discovery.id));
  assert.equal(snapshot?.items.length, 3);
  assert.equal(snapshot?.scope.coverage, "api-window");
  assert.equal(discovery.result_ref, `neuris:api-window:${snapshot?.scope.evidenceRef}`);
  assert.equal(f.ingest.rows("ingest_stage_jobs").length, 1, "no direct discovery fanout");
  // A legacy Core decision appears after discovery and before API acquisition.
  const legacy = "https://www.bverfg.de/SharedDocs/Entscheidungen/DE/2026/11/rs20261116_1bvr180322.html";
  f.core.db.prepare("UPDATE articles SET source_key=?,canonical_url=?,original_url=?,original_published_at=?,source_metadata=?")
    .run(source, legacy, legacy, firstDate, JSON.stringify({ ecli: firstEcli }));
  const coreBefore = f.core.rows("articles");
  const reserved = await runDiscoveryCoverageScheduled({ ...online, WORLDCONS_BVERFG_NEURIS_MODE: "primary", WORLDCONS_INGEST: f.ingest, WORLDCONS_RAW: f.bucket }, () => now);
  assert.equal("reserved" in reserved && reserved.reserved, 3);
  assert.equal((await runStage(f, "crawl", handlers)).completed, 3);
  const jobs = f.ingest.rows("ingest_stage_jobs");
  assert.equal(jobs.filter(job => job.stage === "normalize").length, 3);
  assert.equal(jobs.filter(job => ["translate", "public-judgment", "publish", "search"].includes(String(job.stage))).length, 0);
  const receipts = jobs.filter(job => String(job.result_ref).includes("/receipt/")).map(job => f.getJson(String(job.result_ref)));
  assert.equal(receipts.length, 2);
  for (const receipt of receipts) {
    assert.equal(receipt.core.status, "existing");
    assert.equal(receipt.inventoryConflicts.length, 1);
    assert.equal(receipt.reviewRequired, true);
  }
  assert.deepEqual(f.core.rows("articles"), coreBefore);
});

test("archived and new receipts enter the same bounded private normalize lane without refetch", async t => {
  const reasons = "<p>" + "Das Gericht hat den Vortrag des Beschwerdeführers umfassend geprüft. ".repeat(12) + "</p>";
  const scenarios = [
    { name: "archived", document: detail({ gruende: reasons }), state: "held_for_approval", archived: true },
    { name: "current", document: detail({ gruende: reasons }), state: "held_for_approval" },
    { name: "interim order", document: detail({ gruende: reasons, dokumenttyp: "Einstweilige Anordnung" }), state: "held_for_approval" },
    { name: "non-admission", document: detail({ gruende: reasons, dokumenttyp: "Nichtannahmebeschluss" }), state: "held_for_approval" },
    { name: "cost order", document: detail({ gruende: reasons, dokumenttyp: "Gegenstandswertfestsetzung im verfassungsgerichtlichen Verfahren" }), state: "held_for_approval" },
    { name: "unknown document type", document: detail({ gruende: reasons, dokumenttyp: "Unbekannter Dokumenttyp" }), state: "needs_review", reason: "document_type" },
    { name: "exact owner", document: detail({ gruende: reasons }), state: "existing_owner", ownerEcli: firstEcli },
    { name: "ambiguous owner", document: detail({ gruende: reasons }), state: "needs_review", ownerEcli: firstEcli.replace("180322", "111122"), reason: "core_identity_conflict" },
    { name: "ancillary-only padding", document: detail({ orientierungssatz: reasons, sonstigerLangtext: reasons }), state: "needs_review", reason: "order_only" },
    { name: "short reasons", document: detail({ gruende: "<p>Die Klage ist unbegründet.</p>", leitsatz: reasons }), state: "needs_review", reason: "short" },
    { name: "corrupt raw", document: detail({ gruende: reasons }), error: "neuris.invalid_archive_digest", corrupt: "raw" },
    { name: "corrupt receipt", document: detail({ gruende: reasons }), error: "neuris.invalid_archive_digest", corrupt: "receipt" },
    { name: "corrupt pinned candidate", document: detail({ gruende: reasons }), error: "neuris.invalid_pinned_candidate", corrupt: "candidate" },
  ];
  for (const scenario of scenarios) await t.test(scenario.name, async sub => {
    const f = fixture(sub);
    const fetcher: typeof fetch = async input => {
      const url = String(input);
      if (!url.startsWith(NEURIS_ORIGIN)) {
        assert.ok(url.endsWith("/robots.txt"));
        return new Response("User-agent: *\nDisallow: /");
      }
      if (url.includes("?")) return Response.json(searchPage([searchItem({ documentType: scenario.document.dokumenttyp })]));
      return Response.json({ ...scenario.document, sonstigerOrientierungssatz: "excluded ancillary field" });
    };
    const handlers = registry(f, "primary", fetcher);
    await enqueueDailyStageDiscovery(f.ingest, f.bucket, { sources: [source], now, limit: 1, mode: "primary" });
    assert.equal((await runStage(f, "discovery", handlers)).completed, 1);
    await runDiscoveryCoverageScheduled({ ...online, WORLDCONS_BVERFG_NEURIS_MODE: "primary", WORLDCONS_INGEST: f.ingest, WORLDCONS_RAW: f.bucket }, () => now);
    const crawlHandlers = scenario.archived ? { ...handlers, normalize: undefined } : handlers;
    assert.equal((await runStage(f, "crawl", crawlHandlers)).completed, 1);
    const crawl = f.ingest.rows("ingest_stage_jobs").find(job => job.stage === "crawl")!;
    const receiptRef = String(crawl.result_ref);
    assert.equal(f.ingest.rows("ingest_stage_jobs").filter(job => job.stage === "normalize").length, scenario.archived ? 0 : 1);
    await registerArchivedNeurisNormalization(f.ingest, now);
    await registerArchivedNeurisNormalization(f.ingest, now);
    assert.equal(f.ingest.rows("ingest_stage_jobs").filter(job => job.stage === "normalize").length, 1);
    if (scenario.ownerEcli) {
      f.core.db.prepare("UPDATE articles SET source_key=?,original_published_at=?,source_metadata=?")
        .run(source, firstDate, JSON.stringify({ ecli: scenario.ownerEcli, dockets }));
    }
    const coreBefore = f.core.rows("articles");
    const tamperRef = scenario.corrupt === "raw" ? f.getJson(receiptRef).rawRef :
      scenario.corrupt === "receipt" ? receiptRef : scenario.corrupt === "candidate" ? String(crawl.payload_ref) : null;
    if (tamperRef) {
      const json = f.getJson(tamperRef);
      f.values.set(tamperRef, new TextEncoder().encode(JSON.stringify({ ...json, tampersPinnedBytes: true })));
    }
    const result = await runStage(f, "normalize", registry(f, "primary", async () => assert.fail("normalize must not fetch")));
    const normalized = f.ingest.rows("ingest_stage_jobs").find(job => job.stage === "normalize")!;
    assert.equal(normalized.source_version, NEURIS_PROCESSING_POLICY);
    if (scenario.error) {
      assert.equal(result.blockedJobs, 1);
      assert.equal(normalized.last_error_code, scenario.error);
    } else {
      assert.equal(result.completed, 1);
      const artifact = f.getJson(String(normalized.result_ref));
      assert.equal(artifact.state, scenario.state);
      assert.equal(artifact.canonicalUrl, neurisDetailUrl(firstId));
      assert.equal(artifact.originalPublishedAt, firstDate);
      assert.deepEqual(artifact.identity.dockets, dockets);
      assert.equal(artifact.receiptRef, receiptRef);
      assert.equal(artifact.receiptHash, normalized.content_hash);
      assert.equal(artifact.collectionPublishable, false);
      if (scenario.reason) assert.ok(artifact.reviewReasons.includes(scenario.reason));
      if (scenario.state === "held_for_approval") {
        assert.equal(artifact.collectionState, "source_text_ready");
        assert.match(artifact.body, /Beschwerdeführers/);
        assert.doesNotMatch(artifact.body, /excluded ancillary field/);
      } else {
        assert.equal(artifact.body, undefined);
      }
    }
    assert.deepEqual(f.core.rows("articles"), coreBefore);
    assert.deepEqual(f.ingest.rows("ingest_stage_jobs").map(job => job.stage).sort(), ["crawl", "discovery", "normalize"]);
  });
});

test("private receipts pin the parser and unmarked historical receipts replay their exact previous digest", async t => {
  const f = fixture(t);
  const gruende = "Das Gericht hat den Vortrag geprüft <219 f.> <337 f. Rn. 4>. ".repeat(18).trim();
  const api = detail({ gruende });
  const handlers = registry(f, "primary", async input => {
    const url = String(input);
    if (!url.startsWith(NEURIS_ORIGIN)) return new Response("User-agent: *\nDisallow: /");
    return Response.json(url.includes("?") ? searchPage() : api);
  });
  await enqueueDailyStageDiscovery(f.ingest, f.bucket, { sources: [source], now, limit: 1, mode: "primary" });
  await runStage(f, "discovery", handlers);
  await runDiscoveryCoverageScheduled({ ...online, WORLDCONS_BVERFG_NEURIS_MODE: "primary", WORLDCONS_INGEST: f.ingest,
    WORLDCONS_RAW: f.bucket }, () => now);
  assert.equal((await runStage(f, "crawl", handlers)).completed, 1);
  const crawl = f.ingest.rows("ingest_stage_jobs").find(row => row.stage === "crawl")!;
  const id = String(f.ingest.rows("ingest_stage_jobs").find(row => row.stage === "normalize")!.id);
  const job = await getIngestStageJobById(f.ingest, id);
  assert.ok(job);
  const receipt = f.getJson(String(crawl.result_ref));
  assert.equal(receipt.textPolicy, NEURIS_TEXT_POLICY);
  const verify = () => verifyArchivedNeuris({ job, ingestDb: f.ingest }, f.bucket);
  const current = await verify();
  assert.ok(current.body.endsWith(gruende));
  assert.equal(current.lineage.textPolicy, NEURIS_TEXT_POLICY);
  const previous = parseNeurisDetail(api, firstIdentity(), true, "legacy");
  assert.notEqual(previous.body, current.body);
  const replay = async (value: Record<string, unknown>) => {
    const ref = await archiveNeuris(f.bucket, "receipt", value);
    f.ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref=? WHERE id=?").run(ref, String(crawl.id));
    return verifyArchivedNeuris({ job: { ...job, payload_ref: ref, content_hash: ref.split("/").at(-1)!.slice(0,64) },
      ingestDb: f.ingest }, f.bucket);
  };
  const historical = { ...receipt, bodyLength: previous.body.length };
  delete historical.textPolicy;
  // The separate court comparison already preserved plain-text references.
  // Unmarked receipts with court evidence must still use that proof.
  const withCourt = await replay(historical);
  assert.equal(withCourt.body, current.body);
  assert.equal(Object.hasOwn(withCourt.lineage, "textPolicy"), false);
  // The earlier private receipts predate that independent court evidence.
  delete historical.officialSource;
  const legacy = await replay(historical);
  assert.equal(legacy.body, previous.body);
  assert.equal(Object.hasOwn(legacy.lineage, "textPolicy"), false);
  assert.equal(legacy.bodySha256, await sha256Bytes(new TextEncoder().encode(previous.body).buffer));
  await assert.rejects(replay({ ...historical, textPolicy: "future" }), /invalid_text_policy/);
  await assert.rejects(replay({ ...historical, textPolicy: NEURIS_TEXT_POLICY }), /invalid_receipt_content/);
});

const ownershipMigration = new URL("../d1/worldcons_core/0017_bverfg_neuris_private_ownership.sql", import.meta.url);

async function acquisitionFixture(t: { after(callback: () => void): void }, form: "body" | "short" | "order_only",
  neurisAutomatic?: Parameters<typeof registry>[3],
  sourcePair?: { api: ReturnType<typeof detail>; court: NonNullable<Parameters<typeof registry>[4]> }) {
  const f = fixture(t);
  const migration = readFileSync(ownershipMigration, "utf8");
  f.core.db.exec(migration);
  f.core.db.exec(migration);
  f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/0027_bverfg_target_conflict_lookup.sql", import.meta.url), "utf8"));
  const reasons = "<p>" + "Das Gericht hat den Vortrag umfassend geprüft. ".repeat(20) + "</p>";
  const handlers = registry(f, "primary", async input => {
    const url = String(input);
    if (!url.startsWith(NEURIS_ORIGIN)) return new Response("User-agent: *\nDisallow: /");
    return Response.json(url.includes("?") ? searchPage() : sourcePair?.api ?? detail({ gruende: form === "body" ? reasons :
      form === "short" ? "Der Antrag ist nicht begründet." : null }));
  }, neurisAutomatic, sourcePair?.court);
  await enqueueDailyStageDiscovery(f.ingest, f.bucket, { sources: [source], now, limit: 1, mode: "primary" });
  assert.equal((await runStage(f, "discovery", handlers)).completed, 1);
  await runDiscoveryCoverageScheduled({ ...online, WORLDCONS_BVERFG_NEURIS_MODE: "primary", WORLDCONS_INGEST: f.ingest,
    WORLDCONS_RAW: f.bucket }, () => now);
  assert.equal((await runStage(f, "crawl", handlers)).completed, 1);
  assert.equal((await runStage(f, "normalize", handlers)).completed, 1);
  const jobId = String(f.ingest.rows("ingest_stage_jobs").find(job => job.stage === "normalize")!.id);
  const promotionBindings = { coreDb: f.core, ingestDb: f.ingest, bucket: f.bucket };
  const inspected = await runNeurisCorePromotion(promotionBindings, jobId, now);
  return { ...f, jobId, promotionBindings, inspected };
}

async function promotionFixture(t: { after(callback: () => void): void }, form: "body" | "short" | "order_only" = "body",
  neurisAutomatic?: Parameters<typeof registry>[3]) {
  const f = await acquisitionFixture(t, form, neurisAutomatic);
  const { inspected, promotionBindings, jobId } = f;
  assert.equal(inspected.state, "held_for_approval");
  assert.ok(inspected.evidenceHash);
  if (form !== "body") assert.equal(inspected.evidence?.sourceTextKind, form);
  const approval = { policy: NEURIS_CORE_POLICY, scope: "private_core", decision: "approve", operatorId: "fixture-reviewer",
    reviewRef: "fixture:review-123", reason: "Reviewed exact fixture source and body.", evidenceHash: inspected.evidenceHash,
    piiReviewed: true, dataSafetyReviewed: true, reviewedAt: now, expiresAt: "2026-12-02T00:00:00Z" };
  return { ...f, inspected, approval,
    promote: () => runNeurisCorePromotion(promotionBindings, jobId, now, { approval, privateEnabled: true }) };
}

test("primary crawl archives independent court evidence and revalidates dissent before promotion and downstream replay", async t => {
  const order = "Der Antrag wird abgelehnt.";
  const reasons = "Das Gericht hat den gesamten Vortrag der Beschwerdeführer umfassend geprüft. ".repeat(10).trim();
  const dissent = { heading: "Abweichende Meinung der Richterin Beispiel", signer: "Beispiel",
    paragraphs: ["Ich halte den Antrag für zulässig.", "Der Antrag ist auch begründet."] };
  const api = detail({ tenor: order, gruende: reasons, abweichendeMeinung: dissent.heading });
  const html = neurisOfficialFixture({ ecli: firstEcli, dockets, tenor: order, reasons, dissent });
  const officialUrl = bverfgOfficialDecisionUrl(firstEcli, firstDate)!;
  const requests: string[] = [];
  const f = await acquisitionFixture(t, "body", undefined, { api, court(url, init) {
    requests.push(url);
    assert.equal(init?.redirect, "manual");
    return url.endsWith("/robots.txt") ? new Response("User-agent: *\nCrawl-delay: 30") :
      new Response(html, { headers: { "content-type": "text/html" } });
  } });
  assert.deepEqual(requests, ["https://www.bundesverfassungsgericht.de/robots.txt", officialUrl]);
  assert.equal(f.inspected.state, "held_for_approval");
  const { evidence, evidenceHash } = f.inspected;
  const official = evidence?.officialSource;
  assert.ok(official?.comparison === "supplemented_title_only_dissent" && official.appendixSha256);
  assert.equal(official.dissentParagraphs, 2);
  assert.deepEqual(f.values.get(evidence.rawRef), new TextEncoder().encode(JSON.stringify(api)));
  assert.deepEqual(f.values.get(official.rawRef), new TextEncoder().encode(html));
  assert.equal(official.sha256, await sha256Bytes(new TextEncoder().encode(html).buffer));
  const normalized = f.getJson(evidence.normalizedRef);
  assert.equal(normalized.body, [order, reasons, dissent.heading, ["1", dissent.paragraphs[0], "2", dissent.paragraphs[1], dissent.signer].join("\n")].join("\n\n"));

  for (const name of ["0008_e2e_core_writer_guards.sql", "0018_bverfg_neuris_restricted_release.sql"]) {
    f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/" + name, import.meta.url), "utf8"));
  }
  const approval = { policy: NEURIS_CORE_POLICY, scope: "private_core", decision: "approve", operatorId: "fixture-reviewer",
    reviewRef: "fixture:court-check", reason: "Reviewed recovered dissent.", evidenceHash,
    piiReviewed: true, dataSafetyReviewed: true, reviewedAt: now, expiresAt: "2026-12-02T00:00:00Z" };
  const promote = () => runNeurisCorePromotion(f.promotionBindings, f.jobId, now, { approval, privateEnabled: true });
  const first = await promote();
  assert.equal(first.state, "promoted_private");
  const replayed = await promote();
  assert.equal(replayed.state, "promoted_private");
  assert.equal(replayed.replay, true);
  const articleId = first.articleId!;
  const inspect = () => runNeurisDownstream(f.promotionBindings, { action: "inspect", articleId }, {}, undefined, () => now);
  assert.equal((await inspect()).bodySha256, evidence.bodySha256);

  const original = f.values.get(official.rawRef)!;
  f.values.set(official.rawRef, new TextEncoder().encode(html.replace("zulässig", "unzulässig")));
  await assert.rejects(promote, /invalid_archive_digest/);
  await assert.rejects(inspect, /invalid_archive_digest/);
  await assert.rejects(runNeurisDownstream(f.promotionBindings, { action: "ai", articleId }, {}, undefined, () => now),
    /invalid_archive_digest/);
  f.values.delete(official.rawRef);
  await assert.rejects(inspect, /archive_missing/);
  f.values.set(official.rawRef, original);
  assert.equal((await inspect()).bodySha256, evidence.bodySha256);
  assert.equal(requests.length, 2, "replay must only use pinned bytes");
  assert.equal(f.core.rows("bverfg_neuris_ai_claims_v1").length, 0);
});

test("scheduled NeuRIS rechecks only an evidenced 404 and resumes the same candidate on availability", async t => {
  const api = detail({ gruende:"<p>" + "Das Gericht hat den Vortrag umfassend geprüft. ".repeat(20) + "</p>" });
  const f = await acquisitionFixture(t, "body", async () => { throw Error("not translating at acquisition"); },
    { api, court(url) { return url.endsWith("/robots.txt") ? new Response("User-agent: *\nAllow: /") : new Response(null,{ status:404 }); } });
  assert.equal(f.inspected.state,"conflict");
  assert.deepEqual(f.inspected.reviewReasons, ["official_source_unavailable"]);
  const first = registry(f,"primary",async () => { throw Error("unexpected fetch"); }, input =>
    runNeurisAutomaticStage(f.promotionBindings,input,{ WORLDCONS_NEURIS_AUTO_ENABLED:"true" },undefined,() => now));
  assert.equal((await runStage(f,"translate",first)).blockedJobs,1);
  const [wait] = (await courtWaits(f.ingest)).values();
  assert.equal(wait?.next,"2026-12-08T21:00:00.000Z");
  const reason = f.ingest.db.prepare("UPDATE ingest_stage_jobs SET last_error_summary=? WHERE id=?");
  reason.run("official_identity",wait.job);
  assert.equal((await courtWaits(f.ingest)).size,0);
  reason.run("official_source_unavailable",wait.job);
  for (const days of [6,7]) {
    const stamp = new Date(Date.parse(now)+days*86400000).toISOString();
    await f.transport.sleep(Date.parse(stamp)-f.transport.clock());
    const next = registry(f,"primary",async input => {
      const url = String(input);
      if (!url.startsWith(NEURIS_ORIGIN)) return new Response("User-agent: *\nDisallow: /");
      return Response.json(url.includes("?") ? searchPage() : api);
    },async () => { throw Error("not needed"); },undefined,stamp);
    await enqueueDailyStageDiscovery(f.ingest,f.bucket,{ sources:[source], now:stamp, limit:1, mode:"primary" });
    assert.equal((await runStage(f,"discovery",next,f.core,stamp)).completed,1);
    await runDiscoveryCoverageScheduled({ ...online, WORLDCONS_BVERFG_NEURIS_MODE:"primary",
      WORLDCONS_INGEST:f.ingest, WORLDCONS_RAW:f.bucket },() => stamp);
    const crawls = f.ingest.rows("ingest_stage_jobs").filter(j => j.stage === "crawl");
    assert.equal(crawls.length,days === 6 ? 1 : 2);
    if (days === 6) continue;
    const newCrawl = crawls.find(j => j.id !== wait.crawl)!;
    assert.equal(newCrawl.article_id,wait.candidate);
    assert.match(String(newCrawl.source_version),/:recheck:2026-12-08$/);
    assert.equal((await runStage(f,"crawl",next,f.core,stamp)).completed,1);
    assert.equal((await runStage(f,"normalize",next,f.core,stamp)).completed,1);
    const jobs = f.ingest.rows("ingest_stage_jobs");
    const fresh = jobs.find(j => j.stage === "normalize" && j.id !== f.jobId)!;
    assert.equal((await runNeurisCorePromotion(f.promotionBindings,String(fresh.id),stamp)).state,"held_for_approval");
    assert.equal(jobs.filter(j => j.stage === "translate" && j.status === "pending").length,1);
    assert.equal(jobs.find(j => j.id === wait.job)?.status,"dead_letter");
    assert.equal((await courtWaits(f.ingest)).size,0);
    const db = await automaticRelease(t,f,stamp,true);
    const report = await readStageExceptionRegister(db,stamp);
    assert.equal(report.records[0].jobId,wait.job);
    assert.equal(report.records[0].kind,"superseded");
    assert.equal(report.records[0].evidence.normalizeId,fresh.id);
    assert.equal(report.summary.alerting,0);
    const emptySearch = new SqliteD1("search");
    t.after(() => emptySearch.close());
    assert.equal((await readStageExceptionRegister({...db,search:emptySearch},stamp)).summary.alerting,1);
  }
});

test("missing, robots-blocked and identity-mismatched court sources reach private review before admission", async t => {
  const api = detail({ gruende: "Das Gericht hat den Vortrag umfassend geprüft. ".repeat(20) });
  const cases = [
    { reason: "official_source_unavailable", status: 404, robots: "Allow: /", calls: 2 },
    { reason: "official_robots_disallowed", status: 200, robots: "Disallow: /SharedDocs/", calls: 1 },
    { reason: "official_identity", status: 200, robots: "Allow: /", calls: 2 },
  ];
  for (const item of cases) await t.test(item.reason, async sub => {
    let calls = 0;
    const f = await acquisitionFixture(sub, "body", async()=>{throw Error("unexpected translation");}, { api, court(url) {
      calls++;
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\n" + item.robots);
      return new Response(item.status === 200 ? neurisOfficialFixture({ ecli: firstEcli.replace("1803", "1804"),
        dockets, tenor: api.tenor }) : null, { status: item.status, headers: { "content-type": "text/html" } });
    } });
    assert.equal(calls, item.calls);
    assert.equal(f.inspected.state, "conflict");
    assert.deepEqual(f.inspected.reviewReasons, [item.reason]);
    if (item.reason==="official_identity") {
      const handlers=registry(f,"primary",async()=>{throw Error("unexpected fetch");},input=>
        runNeurisAutomaticStage(f.promotionBindings,input,{WORLDCONS_NEURIS_AUTO_ENABLED:"true"},undefined,()=>now));
      assert.equal((await runStage(f,"translate",handlers)).blockedJobs,1);
      const search=new SqliteD1("search");
      sub.after(()=>search.close());
      const report=()=>readStageExceptionRegister({core:f.core,ingest:f.ingest,search},now);
      const [held]=(await report()).records;
      assert.equal(held.kind,"courtIdentity");
      assert.equal(held.action,"quarantine_version");
      assert.equal(held.alert,true);
      assert.equal(held.evidence.normalizeId,f.jobId);
      assert.ok(held.evidence.crawlId);
      assert.equal((await courtWaits(f.ingest)).size,0);
      f.ingest.db.exec("DELETE FROM ingest_stage_job_events WHERE stage='normalize' AND event_type='job_stage_advanced'");
      const [unconfirmed]=(await report()).records;
      assert.equal(unconfirmed.kind,"quality");
      assert.equal(unconfirmed.alert,true);
    }
    assert.equal(f.core.rows("bverfg_neuris_promotions_v1").length, 0);
  });
});

test("API and court TLS errors retain their phase and reject wrong archived bodies",async t=>{
  const f=fixture(t);
  for(const phase of ["api_detail","court_robots","court_html"]){
    const client=createNeurisBverfgClient(f.ingest,{...f.transport,fetch:async input=>
      phase==="court_html" && String(input).endsWith("/robots.txt")
        ? new Response("User-agent: *\nAllow: /") : new Response(null,{status:525})});
    await assert.rejects(phase==="api_detail"?client.detail(firstIdentity()):client.official(firstIdentity()),
      (e:unknown)=>e instanceof NeurisRequestError && e.message==="neuris."+phase+"_http_525" && !!e.retryAt);
    await f.transport.sleep(90_000);
  }
  const key=await archiveNeuris(f.bucket,"detail",detail());
  const job={source_version:"v1",last_error_code:"neuris.court_html_http_525",
    last_error_summary:"neuris-detail-v1:"+key.slice(-69,-5)};
  assert.equal((await resumeNeurisDetail(f.bucket,firstIdentity(),job))?.rawRef,key);
  assert.equal(await resumeNeurisDetail(f.bucket,firstIdentity(),{...job,last_error_code:"neuris.api_detail_http_525"}),undefined);
  await assert.rejects(resumeNeurisDetail(f.bucket,{...firstIdentity(),documentNumber:"KVRE999999999"},job),/identity_mismatch/);
  await f.bucket.put(key,new Uint8Array([1]));
  await assert.rejects(resumeNeurisDetail(f.bucket,firstIdentity(),job),/invalid_archive_digest/);
});

test("court acquisition shares cooldown across clients and refuses to follow redirects", async t => {
  const f = fixture(t);
  const calls: string[] = [];
  let redirected = false;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(url);
    assert.equal(init?.redirect, "manual");
    assert.equal(new URL(url).origin, "https://www.bundesverfassungsgericht.de");
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nCrawl-delay: 30");
    if (redirected) return new Response(null, { status: 302, headers: { location: "https://other.invalid/" } });
    return new Response(null, { status: 429, headers: { "retry-after": "90" } });
  };
  const client = () => createNeurisBverfgClient(f.ingest, { ...f.transport, fetch });
  const deadline = f.transport.clock() + 90_000;
  await assert.rejects(client().official(firstIdentity()), (error: unknown) =>
    error instanceof NeurisRequestError && error.message === "neuris.court_html_http_429" && error.retryAt === deadline);
  await assert.rejects(client().official(firstIdentity()), (error: unknown) =>
    error instanceof NeurisRequestError && error.message === "neuris.request_deferred" && error.retryAt === deadline);
  assert.equal(calls.length, 2);
  await f.transport.sleep(90_000);
  redirected = true;
  assert.deepEqual(await client().official(firstIdentity()), { state: "unavailable", reason: "official_source_unavailable" });
  assert.equal(calls.length, 4);
});

test("IAM private AI operation is exact-evidence scoped, durable, replay-safe and never a human publication approval", async t => {
  const f = await promotionFixture(t);
  f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/0008_e2e_core_writer_guards.sql", import.meta.url), "utf8"));
  f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/0018_bverfg_neuris_restricted_release.sql", import.meta.url), "utf8"));
  f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/0019_bverfg_neuris_single_operator.sql", import.meta.url), "utf8"));
  const promoted = await f.promote();
  assert.equal(promoted.state, "promoted_private");
  const articleId = promoted.articleId!;
  const config = { WORLDCONS_NEURIS_AI_ENABLED: "true", WORLDCONS_NEURIS_PUBLIC_ENABLED: "false",
    WORLDCONS_NEURIS_AI_IAM_JOBS: f.jobId };
  const inspected = await runNeurisDownstream(f.promotionBindings, { action: "inspect", articleId }, config, undefined, () => now);
  let calls = 0;
  const gateway = { gatewayId: "test", route: "fixture", ai: { async run() {
    calls++;
    return { model: "fixture", choices: [{ message: { content: JSON.stringify(validSummary) } }] };
  } } };
  const context = { normalizeJobId: f.jobId, evidenceHash: inspected.evidenceHash, bodySha256: inspected.bodySha256,
    workflowInstanceId: "fixture-iam-ai", sourceReviewNote: "Reviewed exact synthetic fixture." };
  const execute = (ctx = context, cfg = config) => runNeurisDownstream(f.promotionBindings, { action: "ai", articleId },
    cfg, gateway, () => now, ctx);
  await assert.rejects(execute({ ...context, evidenceHash: "0".repeat(64) }), /invalid_iam_ai_authorization/);
  await assert.rejects(execute(context, { ...config, WORLDCONS_NEURIS_AI_IAM_JOBS: "" }), /invalid_iam_ai_authorization/);
  await assert.rejects(execute(context, { ...config, WORLDCONS_NEURIS_AI_ENABLED: "false" }), /ai_unavailable/);
  await assert.rejects(runNeurisDownstream(f.promotionBindings, { action: "publish", articleId }, config, gateway, () => now, context),
    /invalid_iam_ai_authorization/);
  assert.equal(calls, 0);
  assert.equal((await execute()).state, "summarized_private");
  assert.equal((await execute()).state, "summarized_private");
  await assert.rejects(execute({ ...context, workflowInstanceId: "another-instance" }), /ai_permit_consumed/);
  assert.equal(calls, 1);
  const [claim] = f.core.rows("bverfg_neuris_ai_claims_v1");
  const review = JSON.parse(String(claim.approval)).review;
  assert.equal(review.authorizationKind, "iam_workflow");
  assert.equal(review.humanApproval, false);
  assert.equal(review.publicationAuthorized, false);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_releases_v1").length, 0);
  assert.equal(f.core.rows("article_publications_p3").length, 0);
  assert.equal(f.core.rows("articles").find(row => row.id === articleId)?.review_state, "closed_private");
});

test("terminal IAM AI failure allows one audited exact-source recovery and local schema normalization", async t => {
  const f = await promotionFixture(t);
  for (const migration of ["0008_e2e_core_writer_guards.sql", "0018_bverfg_neuris_restricted_release.sql",
    "0019_bverfg_neuris_single_operator.sql", "0020_bverfg_neuris_ai_retry.sql"]) {
    f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/" + migration, import.meta.url), "utf8"));
  }
  const promoted = await f.promote();
  assert.equal(promoted.state, "promoted_private");
  const articleId = promoted.articleId!;
  const config = { WORLDCONS_NEURIS_AI_ENABLED: "true", WORLDCONS_NEURIS_PUBLIC_ENABLED: "false", WORLDCONS_NEURIS_AI_IAM_JOBS: f.jobId };
  const inspected = await runNeurisDownstream(f.promotionBindings, { action: "inspect", articleId }, config, undefined, () => now);
  let calls = 0;
  const gateway = { gatewayId: "test", route: "fixture", ai: { async run() {
    calls++;
    const content = calls === 1 ? "not JSON" : JSON.stringify({ ...validSummary, summary: {
      ...validSummary.summary, coreSummary: validSummary.summary.coreSummary.join(" ")
    } });
    return { model: "fixture", choices: [{ message: { content } }] };
  } } };
  const context = { normalizeJobId: f.jobId, evidenceHash: inspected.evidenceHash, bodySha256: inspected.bodySha256,
    workflowInstanceId: "fixture-failed-iam", sourceReviewNote: "Exact synthetic source." };
  const execute = (ctx: Parameters<typeof runNeurisDownstream>[5] = context) =>
    runNeurisDownstream(f.promotionBindings, { action: "ai", articleId }, config, gateway, () => now, ctx);
  await assert.rejects(execute(), /gateway_invalid_json/);
  assert.equal((await execute()).state, "ai_permit_consumed");
  const retry = { ...context, workflowInstanceId: "fixture-retry-iam", retry: {
    priorWorkflowInstanceId: context.workflowInstanceId, gatewayLogId: crypto.randomUUID() } };
  await assert.rejects(execute({ ...retry, retry: { ...retry.retry, priorWorkflowInstanceId: "wrong" } }), /invalid_ai_recovery/);
  assert.equal((await execute(retry)).state, "summarized_private");
  assert.equal((await execute(retry)).state, "summarized_private");
  await assert.rejects(execute({ ...retry, workflowInstanceId: "fixture-second-retry" }), /ai_retry_consumed/);
  assert.equal(calls, 2);
  assert.equal(f.core.rows("bverfg_neuris_ai_claims_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_retries_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_releases_v1").length, 0);
  assert.equal(f.core.rows("article_publications_p3").length, 0);
});

function writeWebsite(f: Awaited<ReturnType<typeof promotionFixture>>, day: number, prefix = "rs", verified = true) {
  const date = `2026-11-${day}`;
  const url = `https://www.bverfg.de/SharedDocs/Entscheidungen/DE/2026/11/${prefix}202611${day}_1bvr180322.html?nn=68112`;
  return persistNativeStageRecord({ sourceKey: source, url, publishedAt: date + "T00:00:00.000Z",
    title: "1 BvR 1803/22", contentType: "decision", metadata: {
      caseNumber: "1 BvR 1803/22",
      collection: { strategy: "official-listing", confidence: "high", sourceUrlVerified: verified, sourceTextAvailable: true, publishable: true },
    } }, "Amtlicher Entscheidungstext. ".repeat(120), f.bindings, { runId: `website-${day}`, fetchedAt: now });
}

test("operator canary verifies archived evidence, requires exact private approval, and keeps the approved article private", async t => {
  const f = await promotionFixture(t);
  const before = f.core.rows("articles");
  const route = (token: string) => handleStageCanary(new Request("https://ingest.invalid/v1/stage-canary", {
    method: "POST", headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ neurisPromotion: true, jobId: f.jobId }),
  }), { WORLDCONS_CORE: f.core, WORLDCONS_INGEST: f.ingest, WORLDCONS_RAW: f.bucket,
    STAGE_QUEUE_CRAWL: {}, WORLDCONS_NEURIS_OPERATOR_TOKEN: "fixture-token" });
  assert.equal((await route("")).status, 401);
  const inspected = await (await route("fixture-token")).json();
  assert.equal(inspected.evidenceHash, f.inspected.evidenceHash);
  assert.equal(inspected.evidence.body, undefined);
  await assert.rejects(runNeurisCorePromotion(f.promotionBindings, f.jobId, now, { approval: f.approval }), /private_promotion_disabled/);
  for (const invalid of [{ piiReviewed: false }, { dataSafetyReviewed: false }, { scope: "public" },
    { evidenceHash: "f".repeat(64) }, { expiresAt: now }, { reason: "" }, { reviewRef: "" }]) {
    await assert.rejects(runNeurisCorePromotion(f.promotionBindings, f.jobId, now, {
      approval: { ...f.approval, ...invalid }, privateEnabled: true,
    }), /invalid_private_approval/);
  }
  assert.deepEqual(f.core.rows("articles"), before);
  const promoted = await f.promote();
  assert.equal(promoted.state, "promoted_private");
  const articleId = promoted.articleId!;
  assert.equal(promoted.replay, false);
  assert.deepEqual(await f.promote(), { ...promoted, replay: true });
  const article = f.core.rows("articles").find(row => row.id === articleId)!;
  assert.equal(article.cleaned_text, null);
  assert.equal(article.collection_publishable, 0);
  assert.equal(article.status, "metadata_only");
  assert.equal(article.review_state, "closed_private");
  assert.equal(JSON.parse(String(article.source_metadata)).neurisPromotion.normalizedRef, f.inspected.evidence.normalizedRef);
  const [audit] = f.core.rows("bverfg_neuris_promotions_v1");
  assert.equal(audit.normalize_job_id, f.jobId);
  assert.equal(JSON.parse(String(audit.approval)).operatorId, f.approval.operatorId);
  assert.equal(audit.evidence_hash, f.inspected.evidenceHash);
  assert.deepEqual(f.ingest.rows("ingest_stage_jobs").map(job => job.stage).sort(), ["crawl", "discovery", "normalize"]);
  const noAi = async () => assert.fail("private NeuRIS must not be sent to AI");
  await runWithRuntimeD1Bindings({ worldcons_core: f.core, worldcons_ingest: f.ingest }, async () => {
    const drain = await runD1SummaryDrain({ sourceKey: source, apiKeys: ["fixture"], summarize: noAi });
    assert.equal(drain.attemptedCount, 0);
    assert.equal((await runD1SummarizeArticle({ articleId, apiKeys: ["fixture"], summarize: noAi })).result.status, "skipped");
    assert.equal((await runD1PublishArticle({ articleId })).published, false);
  });
  const downstream = createIngestStageHandlers({ crawlerBindings: f.bindings, rawBucket: f.bucket,
    translation: { summarize: noAi }, publication: { publish: noAi }, search: { project: noAi } });
  for (const stage of ["translate", "public-judgment", "publish", "search"] as const) {
    await registerIngestStageJob(f.ingest, { stage, articleId, sourceKey: source, sourceVersion: "fixture",
      contentHash: String(article.content_hash), now });
    assert.equal((await runStage(f, stage, downstream)).blockedJobs, 1);
  }
  assert.equal(f.core.rows("article_publications_p3").length, 0);
  assert.equal(f.core.rows("case_catalog_publications_v1").length, 0);
  assert.throws(() => f.core.db.prepare("UPDATE articles SET status='cleaned' WHERE id=?").run(articleId), /private_hold/);
});

test("IAM technical metadata admission is explicitly allowlisted, exact-evidence bound, private and idempotent", async t => {
  const f = await promotionFixture(t);
  const before = f.core.rows("articles");
  const preview = parseNeurisMetadataCommand({ mode: "inspect-neuris-metadata-one", normalizeJobId: f.jobId })!;
  const command = parseNeurisMetadataCommand({ mode: "admit-neuris-metadata-one", normalizeJobId: f.jobId, evidenceHash: f.inspected.evidenceHash })!;
  const config = { mode: "primary", allowlist: f.jobId };
  const run = (input: typeof command | typeof preview, policy = config) =>
    runNeurisMetadataOperator(f.promotionBindings, input, policy, "fixture-iam-workflow", now);
  assert.throws(() => parseNeurisMetadataCommand({ ...command, approval: true }), /invalid_metadata_operator_command/);
  assert.throws(() => parseNeurisMetadataCommand({ ...command, evidenceHash: "bad" }), /invalid_metadata_operator_command/);
  await assert.rejects(run(command, { mode: "legacy", allowlist: f.jobId }), /metadata_operator_not_enabled/);
  await assert.rejects(run(command, { mode: "primary", allowlist: "" }), /metadata_operator_not_enabled/);
  await assert.rejects(run(parseNeurisMetadataCommand({ mode: "admit-neuris-metadata-one", normalizeJobId: f.jobId, evidenceHash: "0".repeat(64) })!), /technical_admission_evidence_mismatch/);
  assert.equal((await run(preview)).state, "held_for_approval");
  assert.deepEqual(f.core.rows("articles"), before);
  const admitted = await run(command);
  assert.equal(admitted.state, "promoted_private");
  assert.equal((await run(command)).state, "promoted_private");
  const [receipt] = f.core.rows("bverfg_neuris_promotions_v1");
  const article = f.core.rows("articles").find(row => row.id === receipt.article_id)!;
  const audit = JSON.parse(String(receipt.approval));
  assert.equal(audit.decision, "admit_metadata");
  assert.equal(audit.humanApproval, false);
  assert.equal(audit.piiReviewed, false);
  assert.equal(audit.dataSafetyReviewed, false);
  assert.equal(audit.aiAuthorized, false);
  assert.equal(audit.publicationAuthorized, false);
  assert.equal(article.cleaned_text, null);
  assert.equal(article.summary_json, null);
  assert.equal(article.collection_publishable, 0);
  assert.equal(article.review_state, "closed_private");
  assert.equal(article.translation_status, "not_required");
  const noAi = async () => assert.fail("metadata admission cannot invoke AI");
  await runWithRuntimeD1Bindings({ worldcons_core: f.core, worldcons_ingest: f.ingest }, async () => {
    assert.equal((await runD1SummaryDrain({ sourceKey: source, apiKeys: ["fixture"], summarize: noAi })).attemptedCount, 0);
    assert.equal((await runD1SummarizeArticle({ articleId: String(article.id), apiKeys: ["fixture"], summarize: noAi })).result.status, "skipped");
    assert.equal((await runD1PublishArticle({ articleId: String(article.id) })).published, false);
  });
  assert.equal(f.core.rows("article_publications_p3").length, 0);
  assert.equal(f.core.rows("case_catalog_publications_v1").length, 0);
  assert.deepEqual(f.ingest.rows("ingest_stage_jobs").map(job => job.stage).sort(), ["crawl", "discovery", "normalize"]);
});

test("promotion rejects changed normalized, receipt, raw, manifest, and search-page bytes", async t => {
  const f = await promotionFixture(t);
  const evidence = f.inspected.evidence;
  for (const ref of [evidence.normalizedRef, evidence.receiptRef, evidence.rawRef, evidence.manifestRef,
    ...f.getJson(evidence.manifestRef).pageRefs]) {
    const bytes = f.values.get(ref)!;
    f.values.set(ref, new TextEncoder().encode("{}"));
    await assert.rejects(f.promote(), /invalid_archive_digest/);
    f.values.set(ref, bytes);
  }
  const original = f.getJson(evidence.normalizedRef);
  const alteredRef = await archiveNeuris(f.bucket, "normalized", { ...original, body: original.body + "\nAltered." });
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref=? WHERE id=?").run(alteredRef, f.jobId);
  await assert.rejects(f.promote(), /invalid_normalized_content/);
  assert.equal(f.core.rows("bverfg_neuris_promotions_v1").length, 0);
});

for (const mismatch of [true,false]) test("verified German website rendering " +
  (mismatch ? "quarantines an altered version" : "links the unchanged version without republishing"), async t => {
  const reasons="Das Gericht hat den gesamten Vortrag der Beschwerdeführer umfassend geprüft. ".repeat(14).trim();
  const tenor="Der Antrag wird abgelehnt.";
  const html=neurisOfficialFixture({ ecli:firstEcli,dockets,tenor,reasons });
  const url=bverfgOfficialDecisionUrl(firstEcli,firstDate)!;
  const text=normalizeNativeSourceText(verifyBverfgOfficialText(html,url,url).text);
  const f=await acquisitionFixture(t,"body",async()=>{ throw Error("unexpected translation"); },{
    api:detail({tenor,gruende:reasons}),court(input) {
      return input.endsWith("/robots.txt") ? new Response("User-agent: *\nAllow: /") :
        new Response(html,{headers:{"content-type":"text/html"}});
    },
  });
  assert.equal(f.inspected.state,"held_for_approval");
  const website=await persistNativeStageRecord({sourceKey:source,url,publishedAt:firstDate+"T00:00:00.000Z",
    title:"1 BvR 1803/22",contentType:"decision",metadata:{
      caseNumber:"1 BvR 1803/22",ecli:firstEcli,officialIdentityVerification:"bverfg-ecli-exact-v1",
      collection:{strategy:"fetch",confidence:"high",publishable:true,sourceUrlVerified:true,sourceTextAvailable:true},
    }},text,f.bindings,{runId:"website-render",fetchedAt:now});
  const versionId = crypto.randomUUID();
  f.core.db.prepare(`INSERT INTO article_content_versions_p3
    (id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,
      content_type,original_url,canonical_url,original_language,original_published_at,cleaned_text,created_at)
    SELECT ?,id,'1',content_hash,'import',slug,source_key,jurisdiction,institution_name,content_type,
      original_url,canonical_url,original_language,original_published_at,cleaned_text,? FROM articles WHERE id=?`).run(versionId, now, website.articleId);
  f.core.db.prepare(`INSERT INTO article_publications_p3
    (id,article_id,state,version_id,revision,decided_by_type,reason,published_at,created_at,updated_at)
    VALUES (?,?,'published',?,'1','backfill','fixture historical version',?,?,?)`).run(crypto.randomUUID(), website.articleId, versionId, now, now, now);
  const inspect=()=>runNeurisCorePromotion(f.promotionBindings,f.jobId,now);
  const matched=await inspect();
  assert.equal(matched.state,"existing_owner");
  assert.ok("websiteOwner" in matched && matched.websiteOwner?.version===versionId);
  const before=f.core.rows("article_publications_p3");
  f.core.db.prepare("UPDATE article_content_versions_p3 SET cleaned_text=cleaned_text||'!' WHERE id=?").run(versionId);
  assert.equal((await inspect()).state,"conflict");
  const handlers=registry(f,"primary",async()=>{throw Error("unexpected fetch");},input=>
    runNeurisAutomaticStage(f.promotionBindings,input,{WORLDCONS_NEURIS_AUTO_ENABLED:"true"},undefined,()=>now));
  if (mismatch) {
    assert.equal((await runStage(f,"translate",handlers)).blockedJobs,1);
    const search=new SqliteD1("search");
    t.after(()=>search.close());
    const report=await readStageExceptionRegister({core:f.core,ingest:f.ingest,search},now);
    assert.equal(report.records[0].kind,"ownerMismatch");
    assert.equal(report.records[0].alert,true);
    assert.equal(report.records[0].evidence.normalizeId,f.jobId);
    assert.deepEqual(f.core.rows("article_publications_p3"),before);
    return;
  }
  f.core.db.prepare("UPDATE article_content_versions_p3 SET cleaned_text=? WHERE id=?").run(text,versionId);
  assert.equal((await runStage(f,"translate",handlers)).completed,1);
  const jobs=f.ingest.rows("ingest_stage_jobs");
  const job=jobs.find(j=>j.stage==="translate")!;
  assert.match(String(job.result_ref),/^existing_owner:[a-f0-9-]{36}:court-v1:[a-f0-9]{64}$/);
  assert.equal(jobs.some(j=>j.stage==="public-judgment"),false);
  assert.deepEqual(f.core.rows("article_publications_p3"),before);
  assert.equal(f.core.rows("bverfg_neuris_promotions_v1").length,0);
});

test("an existing published German owner with different source text is preserved and held for review", async t => {
  const f = await promotionFixture(t);
  const website = await writeWebsite(f, 16);
  f.core.db.prepare("UPDATE articles SET source_metadata=? WHERE id=?").run(
    JSON.stringify({ collection: { sourceUrlVerified: true, publishable: true } }), website.articleId);
  const versionId = crypto.randomUUID();
  f.core.db.prepare(`INSERT INTO article_content_versions_p3
    (id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,
      content_type,original_url,canonical_url,original_language,cleaned_text,created_at)
    SELECT ?,id,'1',content_hash,'import',slug,source_key,jurisdiction,institution_name,content_type,
      original_url,canonical_url,original_language,cleaned_text,? FROM articles WHERE id=?`).run(versionId, now, website.articleId);
  f.core.db.prepare(`INSERT INTO article_publications_p3
    (id,article_id,state,version_id,revision,decided_by_type,reason,published_at,created_at,updated_at)
    VALUES (?,?,'published',?,'1','backfill','fixture historical version',?,?,?)`).run(crypto.randomUUID(), website.articleId, versionId, now, now, now);
  const before = f.core.rows("articles");
  const releases = f.core.rows("article_publications_p3");
  const versions = f.core.rows("article_content_versions_p3");
  assert.deepEqual(await f.promote(), { state: "conflict", articleIds: [website.articleId], reviewReasons: ["existing_owner_source_mismatch"] });
  assert.deepEqual(f.core.rows("articles"), before);
  assert.deepEqual(f.core.rows("article_publications_p3"), releases);
  assert.deepEqual(f.core.rows("article_content_versions_p3"), versions);
  assert.equal(f.core.rows("bverfg_neuris_promotions_v1").length, 0);
});

test("same-date missing or divergent website ECLI requires review", async t => {
  const f = await promotionFixture(t);
  const website = await writeWebsite(f, 16, "rk", false);
  assert.deepEqual(await f.promote(), { state: "conflict", articleIds: [website.articleId] });
});

test("NeuRIS ownership wins first against website and catalog aliases, but leaves another date independent", async t => {
  const f = await promotionFixture(t);
  const otherDay = await writeWebsite(f, 17);
  const promoted = await f.promote();
  assert.equal(promoted.state, "promoted_private");
  const before = f.core.rows("articles");
  await assert.rejects(writeWebsite(f, 16), /bverfg_neuris_identity_conflict/);
  await assert.rejects(writeWebsite(f, 16, "rk", false), /bverfg_neuris_identity_conflict/);
  assert.throws(() => f.core.db.prepare("UPDATE articles SET original_published_at=? WHERE id=?")
    .run(firstDate, otherDay.articleId), /bverfg_neuris_identity_conflict/);
  assert.deepEqual(f.core.rows("articles"), before);
  const thirdDate = await writeWebsite(f, 18);
  assert.equal(thirdDate.outcome, "inserted", "same website text must not merge across distinct dates");
  const targetPlan = f.core.db.prepare(
    "EXPLAIN QUERY PLAN SELECT 1 FROM bverfg_neuris_target_conflicts_v2 WHERE id=?"
  ).all(thirdDate.articleId).map(row => String(row.detail));
  assert.ok(targetPlan.some(detail => /SEARCH owner USING .*\(id=\?/.test(detail)), targetPlan.join("\n"));
  assert.ok(!targetPlan.some(detail => /^SCAN (articles|owner|ci)\b/.test(detail)), targetPlan.join("\n"));
  const otherUrl = "https://www.bverfg.de/SharedDocs/Entscheidungen/DE/2026/11/rk20261116_1bvr009922.html";
  f.core.db.prepare("UPDATE articles SET original_published_at=?,canonical_url=?,original_url=?,source_metadata='{}' WHERE id=?")
    .run(firstDate, otherUrl, otherUrl, thirdDate.articleId);
  assert.throws(() => f.core.db.prepare(`INSERT INTO case_identifiers_v1
    (id,article_id,source_key,identifier_type,identifier_scope,raw_value,normalized_value,created_at)
    VALUES ('crossed-catalog-docket',?,?,'docket','decision','Az. 1 BvR 2234/2022','1bvr223422',?)`)
    .run(thirdDate.articleId, source, now), /bverfg_neuris_identity_conflict/);
  f.core.db.prepare(`INSERT INTO case_identifiers_v1
    (id,article_id,source_key,identifier_type,identifier_scope,raw_value,normalized_value,created_at)
    VALUES ('safe-catalog-docket',?,?,'docket','decision','1 BvR 999/22','1bvr99922',?)`)
    .run(thirdDate.articleId, source, now);
  assert.throws(() => f.core.db.prepare(
    "UPDATE case_identifiers_v1 SET raw_value='1 BvR 2234/2022',normalized_value='1bvr223422' WHERE id='safe-catalog-docket'"
  ).run(), /bverfg_neuris_identity_conflict/);
  // Compare the old global guard and the new per-article guard against the same
  // hypothetical colliding catalog row. The test-only trigger removal is rolled back.
  f.core.db.exec("SAVEPOINT conflict_parity; DROP TRIGGER bverfg_neuris_catalog_update_v1;");
  try {
    f.core.db.prepare("UPDATE case_identifiers_v1 SET raw_value='1 BvR 2234/2022',normalized_value='1bvr223422' WHERE id='safe-catalog-docket'").run();
    const original = f.core.db.prepare("SELECT DISTINCT id FROM bverfg_neuris_conflicts_v1 ORDER BY id").all();
    const scoped = f.core.db.prepare("SELECT DISTINCT id FROM bverfg_neuris_target_conflicts_v2 ORDER BY id").all();
    assert.deepEqual(scoped, original);
    assert.ok(scoped.some(row => row.id === thirdDate.articleId));
  } finally {
    f.core.db.exec("ROLLBACK TO conflict_parity; RELEASE conflict_parity;");
  }
});

test("German ownership remains atomic across interleaved writes, concurrent replays, and failed batches", async t => {
  const f = await promotionFixture(t);
  f.core.failAtEnd = true;
  const original = f.core.rows("articles");
  await assert.rejects(f.promote(), /core_batch_failed/);
  assert.deepEqual(f.core.rows("articles"), original);
  assert.equal(f.core.rows("bverfg_neuris_promotions_v1").length, 0);
  f.core.failAtEnd = false;
  const [one, two] = await Promise.all([f.promote(), f.promote()]);
  assert.equal(one.state, "promoted_private");
  assert.equal(two.state, "promoted_private");
  assert.equal(one.articleId, two.articleId);
  assert.deepEqual([one.replay, two.replay].sort(), [false, true]);
  assert.equal(f.core.rows("bverfg_neuris_promotions_v1").length, 1);

  const racing = await promotionFixture(t);
  racing.core.beforeBatch = async () => {
    racing.core.beforeBatch = undefined;
    await writeWebsite(racing, 16);
  };
  assert.equal((await racing.promote()).state, "conflict");
  assert.equal(racing.core.rows("bverfg_neuris_promotions_v1").length, 0);
});

test("local Workerd D1 executes the ownership migration and rejects a later website collision", async t => {
  const f = await promotionFixture(t);
  const require = createRequire(import.meta.url);
  const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve("wrangler/package.json"))("miniflare");
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-09-20", d1Databases: { CORE: "neuris-promotion-core" },
    cf: false, unsafeRegisterWorker: false,
  }));
  t.after(() => runtime.dispose());
  const db: D1RuntimeDatabase = await runtime.getD1Database("CORE");
  // sqlite_master preserves complete CREATE TRIGGER statements with their
  // internal semicolons. Apply the migration's objects to the actual D1 API.
  const schema = f.core.db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all();
  for (const row of schema) await db.prepare(String(row.sql)).run!();
  await db.prepare("INSERT INTO bverfg_identity_epoch_v1 VALUES (1,0)").run!();
  const promoted = await runNeurisCorePromotion({ ...f.promotionBindings, coreDb: db }, f.jobId, now,
    { approval: f.approval, privateEnabled: true });
  assert.equal(promoted.state, "promoted_private");
  const bindings = { ...f.bindings, WORLDCONS_CORE: db } as typeof f.bindings;
  await assert.rejects(writeWebsite({ ...f, bindings }, 16, "rk", false), /bverfg_neuris_identity_conflict/);
  const unrelated = await writeWebsite({ ...f, bindings }, 17);
  assert.equal(unrelated.outcome, "inserted");
  const { results } = await db.prepare("SELECT id FROM articles ORDER BY id").all<{ id: string }>();
  assert.deepEqual(results?.map(row => row.id), [promoted.articleId, unrelated.articleId].sort());
});

test("primary provider outage retains court website fallback and auditable cooldown", async t => {
  const f = fixture(t);
  const fetcher: typeof fetch = async input => String(input).startsWith(NEURIS_ORIGIN)
    ? new Response(null, { status: 503, headers: { "Retry-After": "600" } }) : website(input);
  await enqueueDailyStageDiscovery(f.ingest, f.bucket, { sources: [source], now, limit: 1, mode: "primary" });
  assert.equal((await runStage(f, "discovery", registry(f, "primary", fetcher))).completed, 1);
  const job = f.ingest.rows("ingest_stage_jobs")[0];
  const snapshot = await readDiscoverySnapshot(f.ingest, f.bucket, String(job.id));
  assert.equal(snapshot?.scope.coverage, "website-fallback");
  assert.equal(job.result_ref, `neuris:website-fallback:${snapshot?.scope.evidenceRef}`);
  const manifest = f.getJson(snapshot!.scope.evidenceRef!);
  assert.equal(manifest.inventoryComplete, false);
  assert.equal(manifest.inventoryError, "neuris.api_search_http_503");
  assert.equal(manifest.retryNotBefore, Date.parse(now) + 600_000);
  assert.equal(manifest.websiteCount, 1);
  assert.equal(snapshot?.items[0].url, websiteUrl);
});

test("primary outage plus an empty court listing must retry, never seal an empty success", async t => {
  const f = fixture(t);
  const fetcher: typeof fetch = async (input, init) => {
    if (String(input).startsWith(NEURIS_ORIGIN)) {
      assert.equal(init?.redirect, "manual");
      throw new TypeError("network unavailable");
    }
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
    return new Response("<main>No decision links exposed</main>");
  };
  await enqueueDailyStageDiscovery(f.ingest, f.bucket, { sources: [source], now, limit: 1, mode: "primary" });
  const result = await runStage(f, "discovery", registry(f, "primary", fetcher));
  assert.equal(result.completed, 0);
  assert.equal(result.retried, 1);
  const job = f.ingest.rows("ingest_stage_jobs")[0];
  assert.equal(job.status, "pending");
  assert.equal(job.last_error_code, "neuris.api_search_transport");
  const evidence = f.getJson(String(job.last_error_summary));
  assert.equal(evidence.inventoryComplete, false);
  assert.equal(evidence.total, null);
  assert.equal(evidence.websiteCount, 0);
  assert.equal(await readDiscoverySnapshot(f.ingest, f.bucket, String(job.id)), null);
});

test("shadow Retry-After schedules a durable retry while the legacy discovery completes", async t => {
  const f = fixture(t);
  const fetcher: typeof fetch = async input => String(input).startsWith(NEURIS_ORIGIN)
    ? new Response(null, { status: 429, headers: { "Retry-After": "1200" } }) : website(input);
  await enqueueDailyStageDiscovery(f.ingest, f.bucket, { sources: [source], now, limit: 1, mode: "shadow" });
  const result = await runStage(f, "discovery", registry(f, "shadow", fetcher));
  assert.equal(result.completed, 1);
  assert.equal(result.retried, 1);
  const probe = f.ingest.rows("ingest_stage_jobs").find(job => String(job.article_id).startsWith("scheduled-neuris-shadow:"))!;
  assert.equal(probe.status, "pending");
  assert.equal(probe.next_attempt_at, "2026-12-01T21:20:00.000Z");
  const manifest = f.getJson(String(probe.last_error_summary));
  assert.equal(manifest.inventoryError, "neuris.api_search_http_429");
  assert.equal(manifest.inventoryComplete, false);
});

test("invalid mode fails closed and API normalize payloads cannot write to Core", async t => {
  const f = fixture(t);
  assert.equal(neurisMode(undefined), "legacy");
  assert.equal(neurisMode("PRIMARY"), "invalid");
  assert.equal(neurisMode(""), "invalid");
  const request = { sources: [source], now, limit: 1 } as const;
  assert.equal((await enqueueDailyStageDiscovery(f.ingest, f.bucket, { ...request, mode: "bad" })).length, 0);
  await enqueueDailyStageDiscovery(f.ingest, f.bucket, request);
  const noNetwork: typeof fetch = async () => { assert.fail("not authorized to fetch"); };
  assert.equal((await runStage(f, "discovery", registry(f, "bad", noNetwork))).blockedJobs, 1);
  const candidate = neurisStageCandidate(firstIdentity(), []);
  const payloadRef = "test-neuris-normalize";
  await f.bucket.put(payloadRef, new TextEncoder().encode(JSON.stringify({ candidate, text: "sample text" })));
  await registerIngestStageJob(f.ingest, { stage: "normalize", articleId: "native:unapproved", sourceKey: source,
    sourceVersion: "review", contentHash: "test", payloadRef, now });
  const coreBefore = f.core.rows("articles");
  assert.equal((await runStage(f, "normalize", registry(f, "primary", noNetwork))).blockedJobs, 1);
  assert.equal(f.ingest.rows("ingest_stage_jobs").at(-1)?.last_error_code, "neuris.source_approval_required");
  assert.deepEqual(f.core.rows("articles"), coreBefore);
});

test("real Worker scheduled entry creates the German shadow and legacy discovery jobs in local D1 and R2", async t => {
  const f = fixture(t);
  const require = createRequire(import.meta.url);
  const wranglerRequire = createRequire(require.resolve("wrangler/package.json"));
  const { Miniflare, convertV4MiniflareOptions } = wranglerRequire("miniflare");
  const root = path.resolve(import.meta.dirname, "..");
  const parent = path.join(root, ".wrangler");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(path.join(parent, "worldcons-neuris-local-"));
  t.after(() => {
    const target = path.resolve(dir);
    assert.equal(path.dirname(target), parent);
    assert.ok(path.basename(target).startsWith("worldcons-neuris-local-"));
    rmSync(target, { recursive: true, force: true });
  });
  const config = path.join(root, `.neuris-scheduler-${crypto.randomUUID()}.json`);
  t.after(() => rmSync(config, { force: true }));
  const output = path.join(dir, "bundle");
  writeFileSync(path.join(dir, "fixture.ts"), `import worker from "../../workers/async-pipeline/src/index";
    export default { async fetch(request, env) {
      await worker.scheduled(await request.json(), env);
      return new Response("ok");
    } };`);
  writeFileSync(config, JSON.stringify({ name: "worldcons-neuris-local", main: `./.wrangler/${path.basename(dir)}/fixture.ts`,
    compatibility_date: "2026-09-20", compatibility_flags: ["nodejs_compat"], tsconfig: "./tsconfig.json" }));
  execFileSync(process.execPath, [path.join(root, "node_modules/wrangler/bin/wrangler.js"), "deploy", "--dry-run",
    "--config", config, "--outdir", output], {
    cwd: root, stdio: "pipe", timeout: 60_000, windowsHide: true, env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  const script = path.join(output, readdirSync(output).find(name => name.endsWith(".js"))!);
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: readFileSync(script, "utf8"),
    compatibilityDate: "2026-09-20", compatibilityFlags: ["nodejs_compat"],
    bindings: { ...online, M8_SCHEDULER_ENABLED: "false", WORLDCONS_BVERFG_NEURIS_MODE: "shadow" },
    d1Databases: { WORLDCONS_INGEST: "neuris-scheduled-ingest" },
    r2Buckets: { WORLDCONS_RAW: "neuris-scheduled-private" }, cf: false, unsafeRegisterWorker: false,
  }));
  t.after(() => runtime.dispose());
  const db: D1RuntimeDatabase = await runtime.getD1Database("WORLDCONS_INGEST");
  for (const row of f.ingest.db.prepare(
    "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name LIKE 'ingest_stage_job%' ORDER BY rowid",
  ).all()) await db.prepare(String(row.sql)).run!();
  for (let i = 0; i < 2; i++) {
    const response = await runtime.dispatchFetch("https://local.test/run-daily", {
      method: "POST", body: JSON.stringify({ cron: "0 21 * * *", scheduledTime: Date.parse(now) }),
    });
    assert.equal(response.status, 200, await response.text());
  }
  const { results: jobs } = await db.prepare("SELECT article_id,source_key,status,payload_ref FROM ingest_stage_jobs ORDER BY article_id")
    .all<{ article_id: string; source_key: string; status: string; payload_ref: string }>();
  assert.ok(jobs);
  assert.deepEqual(jobs.map(job => [job.article_id, job.source_key, job.status]), [
    ["scheduled-discovery:de-bverfg:1:default", source, "pending"],
    ["scheduled-neuris-shadow:de-bverfg:1:default", source, "pending"],
  ]);
  const r2 = await runtime.getR2Bucket("WORLDCONS_RAW");
  const request = await r2.get(jobs[0].payload_ref);
  assert.deepEqual(await request.json(), { sourceKey: source, limit: 1 });
});
for (const form of ["body", "short", "order_only"] as const) for (const publicationMode of (form === "body" ? ["signed", "iam"] : ["iam"])) test("NeuRIS releases only the exact " + publicationMode + " " + form + " snapshot through real D1 and E2E Search", { timeout: 120_000 }, async t => {
  const f = await promotionFixture(t, form);
  const { Miniflare, convertV4MiniflareOptions } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("miniflare");
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-09-20", d1Databases: { CORE: "neuris-downstream-core", SEARCH: "neuris-downstream-search" },
    cf: false, unsafeRegisterWorker: false,
  }));
  t.after(() => runtime.dispose());
  const core: D1RuntimeDatabase = await runtime.getD1Database("CORE");
  const search: D1RuntimeDatabase = await runtime.getD1Database("SEARCH");
  const searchSeed = new SqliteD1("search");
  t.after(() => searchSeed.close());
  f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/0008_e2e_core_writer_guards.sql", import.meta.url), "utf8"));
  for (const [db, seeded] of [[core, f.core], [search, searchSeed]] as const) {
    for (const row of seeded.db.prepare("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all()) {
      if (!String(row.name).startsWith("search_fts_")) await db.prepare(String(row.sql)).run!();
    }
  }
  await core.prepare("INSERT INTO bverfg_identity_epoch_v1 VALUES (1,0)").run!();
  const bindings = { ...f.promotionBindings, coreDb: core };
  const promoted = await runNeurisCorePromotion(bindings, f.jobId, now, { approval: f.approval, privateEnabled: true });
  assert.equal(promoted.state, "promoted_private");
  const articleId = promoted.articleId!;
  const migration = readFileSync(new URL("../d1/worldcons_core/0018_bverfg_neuris_restricted_release.sql", import.meta.url), "utf8");
  const sql = migration.replace(/^\s*--.*$/gm, "").trim().split(/\n(?=(?:CREATE|DROP) )/);
  for (const statement of sql) await core.prepare(statement.trim()).all();
  for (const statement of sql) await core.prepare(statement.trim()).all();
  const policyMigration = readFileSync(new URL("../d1/worldcons_core/0019_bverfg_neuris_single_operator.sql", import.meta.url), "utf8");
  const policySql = policyMigration.replace(/^\s*--.*$/gm, "").trim().split(/\n(?=(?:CREATE|DROP) )/);
  for (const statement of policySql) await core.prepare(statement.trim()).all();
  for (const statement of policySql) await core.prepare(statement.trim()).all();
  const operatorMigration = readFileSync(new URL("../d1/worldcons_core/0021_bverfg_neuris_operator_publication.sql", import.meta.url), "utf8");
  const operatorSql = operatorMigration.replace(/^\s*--.*$/gm, "").trim().split(/\n(?=(?:CREATE|DROP) )/);
  for (const statement of operatorSql) await core.prepare(statement.trim()).all();
  for (const statement of operatorSql) await core.prepare(statement.trim()).all();
  const autoMigration = readFileSync(new URL("../d1/worldcons_core/0022_bverfg_neuris_automatic_release.sql", import.meta.url), "utf8");
  for (const statement of autoMigration.replace(/^\s*--.*$/gm, "").trim().split(/\n(?=(?:CREATE|DROP) )/))
    await core.prepare(statement.trim()).all();
  const triggers = await core.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'bverfg_neuris_release_guard_%'").all();
  assert.deepEqual(triggers.results?.map(row => row.name), ["bverfg_neuris_release_guard_v2"]);

  const keyPair = () => crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const [aiKey, publicKey] = await Promise.all([keyPair(), keyPair()]);
  const authorize = async (id: string, key: CryptoKey) => JSON.stringify({ id, publicKey: await crypto.subtle.exportKey("jwk", key) });
  const config = { WORLDCONS_NEURIS_AI_ENABLED: "true", WORLDCONS_NEURIS_PUBLIC_ENABLED: "true",
    WORLDCONS_NEURIS_REVIEWER: await authorize("operator-reviewer", aiKey.publicKey),
    WORLDCONS_NEURIS_PUBLIC_IAM_JOBS: f.jobId };
  let calls = 0;
  const gateway = { gatewayId: "test", route: "fixture", ai: {
    async run(model: string, input: { messages: { content: string }[] }, options: { extraHeaders?: Record<string, string> }) {
      calls++;
      assert.equal(model, "dynamic/fixture");
      assert.equal(options.extraHeaders?.["cf-aig-collect-log-payload"], "false");
      assert.match(input.messages[1].content, form === "body" ? /Das Gericht hat den Vortrag/ : /Der Antrag wird abgelehnt/);
      if (form !== "body") assert.match(input.messages[0].content, /never invent reasoning/);
      return { model: "fixture", choices: [{ message: { content: JSON.stringify({ ...validSummary, riskFlags: ["translation_uncertain"] }) } }] };
    },
  } };
  // Same day as first admission, with no seven-window observation evidence.
  const late = "2026-12-01T22:00:00.000Z";
  const execute = (action: "inspect" | "ai" | "publish", approval?: unknown) =>
    runNeurisDownstream(bindings, { action, articleId, approval }, config, gateway, () => late);
  const sign = async (review: Record<string, unknown>, key: CryptoKey) => ({
    review,
    signature: Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key,
      new TextEncoder().encode(canonicalJson(review)))).toString("hex"),
  });
  const rows = async (table: string) => (await core.prepare(`SELECT * FROM ${table}`).all()).results!;
  const before = (await rows("articles"))[0];
  await assert.rejects(execute("ai"), /invalid_downstream_approval/);
  const inspected = await execute("inspect");
  assert.ok("observationRequired" in inspected);
  assert.equal(inspected.observationRequired, false);
  const routeEnv = { WORLDCONS_INGEST: f.ingest, WORLDCONS_RAW: f.bucket, STAGE_QUEUE_CRAWL: null,
    WORLDCONS_NEURIS_OPERATOR_TOKEN: "fixture-route-token", WORLDCONS_APP_SERVICE: {
      async runNeurisDownstream(request: { action: "inspect" | "ai" | "publish"; approval?: unknown }, token: string) {
        assert.equal(token, "fixture-route-token");
        return execute(request.action, request.approval);
      },
    } };
  const inspectRequest = (token?: string) => new Request("http://localhost/v1/stage-canary", {
    method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify({ neurisDownstream: "inspect", articleId }),
  });
  assert.equal((await handleStageCanary(inspectRequest(), routeEnv)).status, 401);
  assert.deepEqual(await (await handleStageCanary(inspectRequest("fixture-route-token"), routeEnv)).json(), inspected);
  const genericRequest = new Request("http://localhost/v1/stage-canary", {
    method: "POST", headers: { authorization: "Bearer fixture-route-token" }, body: JSON.stringify({ operatorId: "fixture" }),
  });
  assert.equal((await handleStageCanary(genericRequest, routeEnv)).status, 401);
  const lineage = { articleId, normalizeJobId: inspected.normalizeJobId, evidenceHash: inspected.evidenceHash,
    bodySha256: inspected.bodySha256, normalizedRef: inspected.normalizedRef };
  const review = { ...lineage, policy: NEURIS_DOWNSTREAM_POLICY, scope: "ai", decision: "approve", reviewerId: "operator-reviewer",
    reviewRef: "fixture:review", note: "Fixture review", reviewedAt: late, expiresAt: "2026-12-01T23:00:00.000Z",
    piiReviewed: true, dataSafetyReviewed: true, gatewayProcessingAllowed: true };
  await assert.rejects(execute("ai", await sign(review, publicKey.privateKey)), /invalid_downstream_signature/);
  await assert.rejects(execute("ai", await sign({ ...review, evidenceHash: "0".repeat(64) }, aiKey.privateKey)), /invalid_downstream_approval/);
  await assert.rejects(execute("ai", await sign({ ...review, expiresAt: late }, aiKey.privateKey)), /invalid_downstream_approval/);
  await assert.rejects(execute("publish", await sign(review, aiKey.privateKey)), /private_summary_required/);
  assert.equal(calls, 0);
  assert.equal((await rows("bverfg_neuris_ai_claims_v1")).length, 0);
  assert.deepEqual((await rows("articles"))[0], before);

  const signed = await sign(review, aiKey.privateKey);
  const attempts = await Promise.allSettled([execute("ai", signed), execute("ai", signed)]);
  assert.ok(attempts.some(attempt => attempt.status === "fulfilled" && attempt.value.state === "summarized_private"), JSON.stringify(attempts));
  assert.equal(calls, 1);
  assert.equal((await execute("ai", signed)).state, "summarized_private");
  assert.deepEqual((await rows("articles"))[0], before);
  assert.equal((await rows("article_content_versions_p3")).length, 0);
  assert.equal((await rows("e2e_approval_evidence_v1")).length, 0);
  await assert.rejects(core.prepare("UPDATE articles SET status='summarized' WHERE id=?").bind(articleId).run!(), /bverfg_neuris_private_hold/);
  await assert.rejects(core.prepare("UPDATE bverfg_neuris_ai_results_v1 SET summary_hash='wrong'").run!(), /immutable_audit/);
  await assert.rejects(core.prepare("INSERT OR REPLACE INTO bverfg_neuris_ai_results_v1 SELECT * FROM bverfg_neuris_ai_results_v1").run!(), /private_hold/);
  const ordinary = await transitionArticlePublicationInD1(core, { articleId, targetState: "published", actorType: "compatibility",
    captureLegacy: true, automaticLegacyPublication: true, expectedVersionRevision: 0, expectedPublicationRevision: 0,
    reason: "ordinary lane", idempotencyKey: "ordinary" });
  assert.equal(ordinary.ok, false);

  const preview = await execute("inspect");
  assert.ok("approvalSnapshotHash" in preview);
  assert.deepEqual(preview.summary?.riskFlags, ["translation_uncertain"]);
  const publicReview = { ...lineage, policy: NEURIS_DOWNSTREAM_POLICY, scope: "publish", decision: "approve",
    reviewerId: "operator-reviewer", reviewRef: "fixture:public-review", note: "Reviewed the exact source and acknowledged translation uncertainty.",
    reviewedAt: late, expiresAt: review.expiresAt, piiReviewed: true, dataSafetyReviewed: true, redistributionAllowed: true,
    legalAccuracyReviewed: true, riskFlagsReviewed: true, summaryHash: preview.summaryHash, approvalSnapshotHash: preview.approvalSnapshotHash };
  await assert.rejects(execute("publish"), /invalid_downstream_approval/);
  await assert.rejects(execute("publish", signed), /invalid_downstream_approval/);
  await assert.rejects(execute("publish", await sign(publicReview, publicKey.privateKey)), /invalid_downstream_signature/);
  await assert.rejects(execute("publish", await sign({ ...publicReview, summaryHash: "0".repeat(64) }, aiKey.privateKey)), /invalid_downstream_approval/);
  await assert.rejects(execute("publish", await sign({ ...publicReview, riskFlagsReviewed: false }, aiKey.privateKey)), /invalid_downstream_approval/);
  await assert.rejects(execute("publish", await sign({ ...publicReview, expiresAt: late }, aiKey.privateKey)), /invalid_downstream_approval/);
  assert.equal((await rows("article_publications_p3")).length, 0);
  assert.equal((await rows("e2e_approval_evidence_v1")).length, 0);

  const signedPublic = await sign(publicReview, aiKey.privateKey);
  const editorial = { ...validSummary, originalTitle: String(before.original_title),
    koreanTitle: "독일 연방헌법재판소 결정: 검토된 요약", riskFlags: [], aiMetadata: undefined };
  const iamPublication = { ...lineage, privateSummaryHash: String(preview.summaryHash), publicationSummary: editorial,
    workflowInstanceId: "fixture-iam-release", sourceReviewNote: "Exact synthetic source and editorial summary checked." };
  const publishExact = (db = core) => publicationMode === "iam"
    ? runNeurisDownstream({ ...bindings, coreDb: db }, { action: "publish", articleId }, config, gateway, () => late, undefined, iamPublication)
    : runNeurisDownstream({ ...bindings, coreDb: db }, { action: "publish", articleId, approval: signedPublic }, config, gateway, () => late);
  if (publicationMode === "iam") {
    await assert.rejects(runNeurisDownstream(bindings, { action: "publish", articleId },
      config, gateway, () => late, undefined, { ...iamPublication, privateSummaryHash: "0".repeat(64) }), /invalid_iam_publication_authorization/);
    await assert.rejects(runNeurisDownstream(bindings, { action: "publish", articleId },
      { ...config, WORLDCONS_NEURIS_PUBLIC_IAM_JOBS: "" }, gateway, () => late, undefined, iamPublication), /invalid_iam_publication_authorization/);
  }
  const abortCore: D1RuntimeDatabase = { prepare: core.prepare.bind(core), batch: statements => core.batch!([
    ...statements, core.prepare("INSERT INTO e2e_commit_guards_v1 (token,assertion) VALUES ('fixture-abort',0)"),
  ]) };
  await assert.rejects(publishExact(abortCore), /release_commit_failed/);
  for (const table of ["article_publications_p3", "article_content_versions_p3", "e2e_approval_evidence_v1",
    "e2e_search_repair_outbox_v1", "bverfg_neuris_releases_v1"]) assert.equal((await rows(table)).length, 0);
  assert.deepEqual((await rows("articles"))[0], before);
  const releases = await Promise.allSettled([publishExact(), publishExact()]);
  const released = releases.find(result => result.status === "fulfilled")?.value;
  assert.ok(released && "versionId" in released, JSON.stringify(releases.map(r => r.status === "rejected" ? String(r.reason) : r.value)));
  assert.equal(released.state, "published");
  const replayed = await publishExact();
  assert.ok("versionId" in replayed);
  assert.equal(replayed.versionId, released.versionId);
  assert.equal((await rows("article_publications_p3")).length, 1);
  assert.equal((await rows("e2e_approval_evidence_v1"))[0].policy_version, publicationMode === "iam" ? NEURIS_OPERATOR_APPROVAL_POLICY : HUMAN_APPROVAL_POLICY);
  if (publicationMode === "iam") {
    const approval = JSON.parse(String((await rows("e2e_approval_evidence_v1"))[0].evidence_document));
    assert.equal(approval.humanApproval, false);
    assert.equal((await rows("article_publications_p3"))[0].decided_by_type, "system");
    assert.equal(JSON.parse(String((await rows("article_content_versions_p3"))[0].summary_json)).koreanTitle, editorial.koreanTitle);
    assert.equal(JSON.parse(String((await rows("bverfg_neuris_ai_results_v1"))[0].summary_json)).koreanTitle, validSummary.koreanTitle);
  }
  assert.equal((await rows("e2e_commit_guards_v1")).length, 0);
  assert.equal((await rows("articles"))[0].cleaned_text, null);
  assert.equal((await rows("articles"))[0].summary_json, null);
  assert.equal((await rows("case_catalog_publications_v1")).length, 0);
  const [outbox] = await rows("e2e_search_repair_outbox_v1");
  const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: outbox.outbox_id };
  const projected = await consumeSearchRepair(core, search, message, { clock: () => late });
  assert.equal(projected.status, "awaiting_verification", JSON.stringify(projected));
  const apiBaseUrl = "https://fixture.example/api";
  const verified = await verifySearchRepair(core, search, message, {
    apiBaseUrl, deploymentRef: "fixture:local-neuris", clock: () => late,
    fetch: async url => handleWorldconsSearchRequest(new Request(String(url)), {
      ENVIRONMENT: "test", PUBLIC_BASE_URL: apiBaseUrl,
    }, { coreBinding: core, searchBinding: search }),
  });
  assert.equal(verified.status, "completed_verified", JSON.stringify(verified));
  const settled = await execute("inspect");
  assert.ok("searchState" in settled);
  assert.equal(settled.searchState, "completed_verified");
  assert.equal((await search.prepare("SELECT COUNT(*) AS count FROM search_fts").all()).results![0].count, 1);
});

test("NeuRIS normalization automatically creates a durable downstream job and the recovery pass is idempotent", async t => {
  const f = await promotionFixture(t, "short", async () => { throw Error("no downstream call during normalize"); });
  const jobs = f.ingest.rows("ingest_stage_jobs").filter(row => row.stage === "translate");
  assert.equal(jobs.length, 1);
  const n = f.ingest.rows("ingest_stage_jobs").find(row => row.id === f.jobId)!;
  assert.equal(jobs[0].source_version, neurisAutoVersion(f.jobId));
  assert.equal(jobs[0].payload_ref, n.result_ref);
  assert.equal(jobs[0].content_hash, n.content_hash);
  assert.equal((await registerArchivedNeurisDownstream(f.ingest, now)).created, 0);
  assert.equal(f.core.rows("bverfg_neuris_promotions_v1").length, 0);
});

test("NeuRIS scheduled lane sends an unknown future job through real D1 publication and verified Search without IAM allowlist", { timeout: 150_000 }, async t => {
  await automaticRelease(t,await promotionFixture(t, "order_only"),now,false);
});

async function automaticRelease(t: { after(callback: () => void | Promise<void>): void },
  f: Awaited<ReturnType<typeof acquisitionFixture>>, now:string, recheck:boolean) {
  const { Miniflare, convertV4MiniflareOptions } = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("miniflare");
  const runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-09-20", d1Databases: { CORE: "neuris-auto-core", SEARCH: "neuris-auto-search" },
    cf: false, unsafeRegisterWorker: false,
  }));
  t.after(() => runtime.dispose());
  const core: D1RuntimeDatabase = await runtime.getD1Database("CORE");
  const search: D1RuntimeDatabase = await runtime.getD1Database("SEARCH");
  const searchSeed = new SqliteD1("search");
  t.after(() => searchSeed.close());
  f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/0008_e2e_core_writer_guards.sql", import.meta.url), "utf8"));
  for (const [db, seeded] of [[core, f.core], [search, searchSeed]] as const)
    for (const row of seeded.db.prepare("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid").all())
      if (!String(row.name).startsWith("search_fts_")) await db.prepare(String(row.sql)).run!();
  await core.prepare("INSERT INTO bverfg_identity_epoch_v1 VALUES (1,0)").run!();
  for (const name of ["0018_bverfg_neuris_restricted_release.sql", "0019_bverfg_neuris_single_operator.sql",
    "0021_bverfg_neuris_operator_publication.sql", "0022_bverfg_neuris_automatic_release.sql",
    "0023_bverfg_neuris_ai_recovery.sql"]) {
    const sql = readFileSync(new URL("../d1/worldcons_core/" + name, import.meta.url), "utf8");
    for (const statement of sql.replace(/^\s*--.*$/gm, "").trim().split(/\n(?=(?:CREATE|DROP) )/))
      await core.prepare(statement.trim()).all();
  }
  const rows = async (table: string) => (await core.prepare("SELECT * FROM " + table).all()).results!;
  const bindings = { ...f.promotionBindings, coreDb: core };
  const config = { WORLDCONS_NEURIS_AUTO_ENABLED: "true", WORLDCONS_NEURIS_AI_ENABLED: "true", WORLDCONS_NEURIS_PUBLIC_ENABLED: "true" };
  let calls = 0;
  const gateway = { gatewayId: "test", route: "fixture", ai: { async run(model: string, input: {messages: {content:string}[]}) {
    calls++;
    if (!recheck) {
      assert.match(input.messages[0].content, /never invent reasoning/);
      assert.match(input.messages[0].content, /constitutional_relevance_uncertain is not applicable/);
    } else assert.match(input.messages[1].content, /Vortrag umfassend/);
    assert.match(input.messages[1].content, /Der Antrag wird abgelehnt/);
    return { model: "fixture", choices: [{ message: { content: JSON.stringify({ ...validSummary,
      koreanTitle: "신청을 기각한 주문", riskFlags: recheck ? [] : ["source_text_incomplete","constitutional_relevance_uncertain"] }) } }] };
  } } };
  assert.equal((await registerArchivedNeurisDownstream(f.ingest, now)).created, recheck ? 0 : 1);
  assert.equal((await registerArchivedNeurisDownstream(f.ingest, now)).created, 0);
  const pending = f.ingest.rows("ingest_stage_jobs").find(row => row.stage === "translate" && row.status === "pending")!;
  assert.equal((await runNeurisAutomaticStage(bindings, { jobId: String(pending.id), fencingToken: "1" }, config, gateway, () => now)).status, "retry");
  assert.equal(calls, 0);
  const handlers = registry(f, "primary", async () => { throw Error("no source refetch"); },
    input => runNeurisAutomaticStage(bindings, input, config, gateway, () => now));
  for (const stage of ["translate","public-judgment","publish"] as const) {
    const result = await runStage(f, stage, handlers, core, now);
    assert.equal(result.completed, 1, JSON.stringify(f.ingest.rows("ingest_stage_jobs")));
  }
  assert.equal(calls, 1);
  const [claim] = await rows("bverfg_neuris_ai_claims_v1");
  const [saved] = await rows("bverfg_neuris_ai_results_v1");
  const [release] = await rows("bverfg_neuris_releases_v1");
  const [proofRow] = await rows("e2e_approval_evidence_v1");
  const proof = JSON.parse(String(proofRow.evidence_document));
  assert.equal(JSON.parse(String(claim.approval)).review.authorizationKind, "scheduled_pipeline");
  assert.equal(JSON.parse(String(release.approval)).review.authorizationKind, "scheduled_pipeline");
  assert.equal(proof.humanApproval, false);
  assert.equal(proof.legalAccuracyVerified, false);
  assert.equal(proof.pipelineRunId, "ingest-stage:" + proof.stageJobId);
  assert.equal(proof.candidateId, pending.article_id);
  assert.equal(proof.publicSummaryHash, saved.summary_hash);
  assert.equal((await rows("article_content_versions_p3"))[0].summary_json, saved.summary_json);
  assert.deepEqual(JSON.parse(String(saved.summary_json)).riskFlags, recheck ? [] : ["source_text_incomplete"]);
  const [outbox] = await rows("e2e_search_repair_outbox_v1");
  const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: outbox.outbox_id };
  const projected = await consumeSearchRepair(core, search, message, { clock: () => now });
  assert.equal(projected.status, "awaiting_verification", JSON.stringify(projected));
  const apiBaseUrl = "https://fixture.example/api";
  const verified = await verifySearchRepair(core, search, message, {
    apiBaseUrl, deploymentRef: "fixture:auto-neuris", clock: () => now,
    fetch: async url => handleWorldconsSearchRequest(new Request(String(url)), {
      ENVIRONMENT: "test", PUBLIC_BASE_URL: apiBaseUrl,
    }, { coreBinding: core, searchBinding: search }),
  });
  assert.equal(verified.status, "completed_verified", JSON.stringify(verified));
  assert.equal((await runStage(f, "search", handlers, core, now)).completed, 1);
  assert.equal((await search.prepare("SELECT COUNT(*) AS count FROM search_fts").all()).results![0].count, 1);
  assert.equal((await registerArchivedNeurisDownstream(f.ingest, now)).created, 0);
  assert.equal((await runStage(f, "translate", handlers, core, now)).completed, 0);
  assert.equal(calls, 1);
  assert.equal(f.ingest.rows("ingest_stage_jobs").filter(row => String(row.source_version).startsWith("neuris-auto-v1:") && row.status === "succeeded").length, 4);
  return { ingest:f.ingest, core, search };
}

test("NeuRIS scheduled publication retains actual uncertainty and blocks unsupported claims", () => {
  const summary = SummarySchema.parse(validSummary);
  assert.equal(automaticNeurisSummaryIssue(summary, "body", "pass"), null);
  assert.equal(automaticNeurisSummaryIssue({...summary, riskFlags: ["constitutional_relevance_uncertain"]}, "body", "pass"), null);
  assert.equal(automaticNeurisSummaryIssue({...summary, riskFlags: ["constitutional_relevance_uncertain","translation_uncertain"]}, "body", "pass"), "neuris.summary_risk_review_required");
  assert.equal(automaticNeurisSummaryIssue(summary, "body", "review"), "neuris.legal_evidence_blocked");
  assert.equal(automaticNeurisSummaryIssue({...summary, riskFlags: ["translation_uncertain"]}, "body", "pass"), "neuris.summary_risk_review_required");
  assert.equal(automaticNeurisSummaryIssue({...summary, riskFlags: ["source_text_incomplete"]}, "body", "pass"), "neuris.summary_risk_review_required");
  assert.equal(automaticNeurisSummaryIssue({...summary, riskFlags: ["source_text_incomplete"]}, "order_only", "pass"), null);
  assert.equal(automaticNeurisSummaryIssue({...summary, aiMetadata: undefined}, "body", "pass"), "neuris.summary_provenance_missing");
});

function recoveryCompletion(content = JSON.stringify(validSummary)) {
  return { id: "fixture-provider-request", model: "fixture",
    choices: [{ message: { content } }] };
}

function recoveryDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function recoveryFixture(t: { after(callback: () => void): void }) {
  const f = await promotionFixture(t);
  for (const name of ["0008_e2e_core_writer_guards.sql", "0018_bverfg_neuris_restricted_release.sql",
    "0019_bverfg_neuris_single_operator.sql", "0021_bverfg_neuris_operator_publication.sql",
    "0022_bverfg_neuris_automatic_release.sql", "0023_bverfg_neuris_ai_recovery.sql"]) {
    f.core.db.exec(readFileSync(new URL("../d1/worldcons_core/" + name, import.meta.url), "utf8"));
  }
  const promoted = await f.promote();
  assert.equal(promoted.state, "promoted_private");
  const articleId = promoted.articleId!;
  assert.equal((await registerArchivedNeurisDownstream(f.ingest, now)).created, 1);
  let currentTime = now;
  let coreDb: D1RuntimeDatabase = f.core;
  let calls = 0;
  let gatewayRun: () => Promise<unknown> = async () => recoveryCompletion();
  const gateway = { gatewayId: "test", route: "fixture", ai: { async run() {
    calls++;
    return gatewayRun();
  } } };
  const config = { WORLDCONS_NEURIS_AUTO_ENABLED: "true", WORLDCONS_NEURIS_AI_ENABLED: "true",
    WORLDCONS_NEURIS_PUBLIC_ENABLED: "true" };
  const bindings = () => ({ ...f.promotionBindings, coreDb });
  const clock = () => currentTime;
  const dispatch = async (stage: IngestStage = "translate") => {
    const messages: IngestStageQueueMessage[] = [];
    await dispatchIngestStagePass({ ingestDb: f.ingest,
      queue: { async send(body) { messages.push(body); return { ok: true }; } },
      stage, workerId: "recovery-fixture", limit: 20, leaseSeconds: 300, now: clock() });
    return messages;
  };
  const initialMessages = await dispatch();
  assert.equal(initialMessages.length, 1);
  const initialMessage = initialMessages[0];
  const invoke = (message = initialMessage) => runNeurisAutomaticStage(bindings(),
    { jobId: message.jobId, fencingToken: message.fencingToken }, config, gateway, clock);
  const handlers = registry(f, "primary", async () => { throw Error("recovery must not refetch the source"); },
    input => runNeurisAutomaticStage(bindings(), input, config, gateway, clock));
  const consume = (messages: IngestStageQueueMessage[]) => consumeIngestStageBatch({
    queue: INGEST_STAGE_QUEUES[messages[0].stage],
    messages: messages.map(body => ({ body, ack() {}, retry() { assert.fail("unexpected transport retry"); } })),
  }, { gate: ingestStageGateFromEnvironment(online), ingestDb: f.ingest, coreDb,
    handlers, now: clock(), env: {}, invalidRetryDelaySeconds: 300 });
  const inspect = () => runNeurisDownstream(bindings(), { action: "inspect", articleId }, config, undefined, clock);
  return { ...f, articleId, config, gateway, initialMessage, invoke, dispatch, consume, inspect,
    calls: () => calls, clock, bindings,
    setGateway(run: () => Promise<unknown>) { gatewayRun = run; },
    setCore(db: D1RuntimeDatabase) { coreDb = db; },
    advance(milliseconds: number) { currentTime = new Date(Date.parse(currentTime) + milliseconds).toISOString(); },
  };
}

/** Real SQLite executes the write; only the transport result is fault-injected. */
function failD1WriteOnce(db: SqliteD1, phase: "before" | "after",
  match = /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+bverfg_neuris_ai_results_v1/iu): D1RuntimeDatabase {
  let armed = true;
  return {
    prepare(sql) {
      const statement = db.prepare(sql);
      if (!match.test(sql)) return statement;
      return new Proxy(statement, {
        get(target, property, receiver) {
          if (property === "bind") return (...values: unknown[]) => { target.bind(...values); return receiver; };
          if (property === "all") return async <T>() => {
            if (armed && phase === "before") { armed = false; throw Error("fixture D1 unavailable before commit"); }
            const result = await target.all<T>();
            if (armed && phase === "after") { armed = false; throw Error("fixture D1 response lost after commit"); }
            return result;
          };
          return Reflect.get(target, property, receiver);
        },
      });
    },
    batch: db.batch.bind(db),
  };
}

for (const point of ["journal", "prepared"] as const)
test("NeuRIS AI recovery resumes after a pre-send " + point + " write failure", async t => {
  const f = await recoveryFixture(t);
  const statement = point === "journal" ? /INSERT\s+INTO\s+bverfg_neuris_ai_attempts_v1/iu
    : /UPDATE\s+bverfg_neuris_ai_attempts_v1\s+SET\s+state='request_started'/iu;
  f.setCore(failD1WriteOnce(f.core, "before", statement));
  assert.equal((await f.invoke()).status, "retry");
  assert.equal(f.calls(), 0);
  assert.equal(f.core.rows("bverfg_neuris_ai_claims_v1").length, 1);
  const attempts = f.core.rows("bverfg_neuris_ai_attempts_v1");
  assert.equal(attempts.length, point === "journal" ? 0 : 1);
  if (point === "prepared") {
    assert.equal(attempts[0].state, "prepared");
    assert.equal(attempts[0].request_token, null);
  }
  assert.equal((await f.invoke()).status, "succeeded");
  assert.equal(f.calls(), 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_attempts_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
});

test("NeuRIS AI recovery never resends after the request-start acknowledgement is lost", async t => {
  const f = await recoveryFixture(t);
  f.setCore(failD1WriteOnce(f.core, "after", /UPDATE\s+bverfg_neuris_ai_attempts_v1\s+SET\s+state='request_started'/iu));
  assert.equal((await f.invoke()).status, "retry");
  assert.equal(f.calls(), 0);
  assert.equal(f.core.rows("bverfg_neuris_ai_attempts_v1")[0].state, "request_started");
  assert.equal((await f.invoke()).status, "retry");
  f.advance(300_001);
  const nextLease = await f.dispatch();
  assert.equal(nextLease.length, 1);
  const result = await f.invoke(nextLease[0]);
  assert.equal(result.status, "retry");
  assert.match(result.errorCode ?? "", /ai_recovery_outcome_unknown/u);
  assert.equal(f.calls(), 0);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
});

for (const point of ["result", "archive"] as const)
test("NeuRIS AI recovery reuses the archived response after D1 " + point + " failure and publishes once", async t => {
  const f = await recoveryFixture(t);
  f.setCore(failD1WriteOnce(f.core, "before", point === "archive"
    ? /UPDATE\s+bverfg_neuris_ai_attempts_v1\s+SET\s+state='response_archived'/iu : undefined));
  const failed = await f.invoke();
  assert.equal(failed.status, "retry");
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
  assert.equal(f.calls(), 1);
  const inspected = await f.inspect();
  assert.ok("aiRecovery" in inspected);
  assert.ok(inspected.aiRecovery);
  assert.equal(inspected.aiRecovery.responseAvailable, true);
  assert.equal((await f.invoke()).status, "succeeded");
  assert.equal(f.calls(), 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_attempts_v1")[0].response_request_id, "fixture-provider-request");
  assert.equal((await f.consume([f.initialMessage])).completed, 1);
  await f.consume([f.initialMessage]);
  assert.equal(f.ingest.rows("ingest_stage_jobs").filter(row => row.stage === "public-judgment").length, 1);
  assert.equal((await f.consume(await f.dispatch("public-judgment"))).completed, 1);
  const publish = await f.dispatch("publish");
  assert.equal((await f.consume(publish)).completed, 1);
  await f.consume(publish);
  assert.equal(f.core.rows("bverfg_neuris_ai_claims_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_attempts_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_releases_v1").length, 1);
  assert.equal(f.core.rows("article_publications_p3").length, 1);
  assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, 1);
  assert.equal(f.calls(), 1);
});

test("NeuRIS AI recovery converges after a committed D1 write loses its response", async t => {
  const f = await recoveryFixture(t);
  f.setCore(failD1WriteOnce(f.core, "after"));
  await f.invoke();
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
  const before = f.core.rows("bverfg_neuris_ai_results_v1")[0];
  assert.equal((await f.invoke()).status, "succeeded");
  assert.deepEqual(f.core.rows("bverfg_neuris_ai_results_v1"), [before]);
  assert.equal(f.calls(), 1);
});

test("NeuRIS AI recovery allows only one provider request during duplicate delivery", { timeout: 10_000 }, async t => {
  const f = await recoveryFixture(t);
  const entered = recoveryDeferred<void>(), response = recoveryDeferred<unknown>();
  f.setGateway(async () => { entered.resolve(); return response.promise; });
  const simultaneous = [f.invoke(), f.invoke()];
  await entered.promise;
  assert.equal((await Promise.race(simultaneous)).status, "retry");
  assert.equal((await f.invoke()).status, "retry");
  assert.equal(f.calls(), 1);
  response.resolve(recoveryCompletion());
  assert.deepEqual((await Promise.all(simultaneous)).map(result => result.status).sort(), ["retry", "succeeded"]);
  assert.equal((await f.invoke()).status, "succeeded");
  assert.equal(f.core.rows("bverfg_neuris_ai_claims_v1").length, 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
  assert.equal(f.calls(), 1);
});

test("NeuRIS AI recovery archives a late response but only the new live fence commits it", { timeout: 10_000 }, async t => {
  const f = await recoveryFixture(t);
  const entered = recoveryDeferred<void>(), response = recoveryDeferred<unknown>();
  f.setGateway(async () => { entered.resolve(); return response.promise; });
  const original = f.invoke();
  await entered.promise;
  f.advance(300_001);
  const nextLease = await f.dispatch();
  assert.equal(nextLease.length, 1);
  assert.notEqual(nextLease[0].fencingToken, f.initialMessage.fencingToken);
  response.resolve(recoveryCompletion());
  assert.equal((await original).status, "retry");
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
  assert.equal((await f.invoke(nextLease[0])).status, "succeeded");
  assert.equal((await f.invoke()).status, "retry");
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
  assert.equal(f.calls(), 1);
});

test("NeuRIS AI recovery resumes when a new delivery probes before the late response arrives", { timeout: 10_000 }, async t => {
  const f = await recoveryFixture(t);
  const entered = recoveryDeferred<void>(), response = recoveryDeferred<unknown>();
  f.setGateway(async () => { entered.resolve(); return response.promise; });
  const original = f.invoke();
  await entered.promise;
  f.gateway.route = "changed-while-request-in-flight";
  f.advance(300_001);
  const probeLease = await f.dispatch();
  assert.equal(probeLease.length, 1);
  assert.equal((await f.consume(probeLease)).retried, 1);
  const pending = f.ingest.rows("ingest_stage_jobs").find(row => row.id === f.initialMessage.jobId)!;
  assert.equal(pending.status, "pending");
  assert.equal(pending.last_failure_retryable, 1);
  assert.equal(pending.last_error_code, "neuris.ai_recovery_outcome_unknown");
  assert.equal(f.calls(), 1);
  response.resolve(recoveryCompletion());
  assert.equal((await original).status, "retry");
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
  f.advance(Date.parse(String(pending.next_attempt_at)) - Date.parse(f.clock()) + 1);
  const recoveryLease = await f.dispatch();
  assert.equal(recoveryLease.length, 1);
  assert.notEqual(recoveryLease[0].fencingToken, probeLease[0].fencingToken);
  assert.equal((await f.consume(recoveryLease)).completed, 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
  assert.equal(f.ingest.rows("ingest_stage_jobs").filter(row => row.stage === "public-judgment").length, 1);
  assert.equal(f.calls(), 1);
});

test("NeuRIS AI recovery reuses the archived response after the configured route changes", async t => {
  const f = await recoveryFixture(t);
  f.setCore(failD1WriteOnce(f.core, "before"));
  assert.equal((await f.invoke()).status, "retry");
  f.gateway.route = "changed-route";
  assert.equal((await f.invoke()).status, "succeeded");
  assert.equal(f.calls(), 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
});

test("NeuRIS AI recovery refuses a changed exact source input even when a response exists", async t => {
  const f = await recoveryFixture(t);
  f.setCore(failD1WriteOnce(f.core, "before"));
  assert.equal((await f.invoke()).status, "retry");
  const article = f.core.rows("articles").find(row => row.id === f.articleId)!;
  assert.throws(() => f.core.db.prepare("UPDATE articles SET original_title=? WHERE id=?")
    .run("Changed synthetic source title", f.articleId), /bverfg_neuris_private_hold/u);
  const claim = f.core.rows("bverfg_neuris_ai_claims_v1")[0];
  const review = JSON.parse(String(claim.approval)).review;
  const input = { jobId: f.initialMessage.jobId, fencingToken: f.initialMessage.fencingToken };
  const job = f.ingest.rows("ingest_stage_jobs").find(row => row.id === input.jobId)!;
  await assert.rejects(runNeurisRecoverableAi({
    core: f.bindings().coreDb, bucket: f.bucket, claim,
    evidence: { articleId: f.articleId, normalizeJobId: f.jobId, evidenceHash: String(claim.evidence_hash),
      bodySha256: String(claim.body_sha256), normalizedRef: String(claim.normalized_ref) },
    requestHash: review.requestHash, sourceInputHash: "0".repeat(64), originalTitle: String(article.original_title),
    stage: { ...input, leaseExpiresAt: String(job.lease_expires_at) },
    request: async () => assert.fail("source mismatch cannot invoke the provider"),
    assertLease: () => readNeurisAutoStage(f.ingest, input, f.clock()), clock: f.clock,
  }), /ai_recovery_request_changed/u);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
  assert.equal(f.calls(), 1);
  assert.equal((await f.invoke()).status, "succeeded");
  assert.equal(f.calls(), 1);
});

test("NeuRIS AI recovery accepts R2 conditional null only after validating the existing receipt", async t => {
  const f = await recoveryFixture(t);
  const put = f.bucket.put.bind(f.bucket);
  let collisions = 0;
  f.bucket.put = async (key, value, options) => {
    const condition = (options as { onlyIf?: { etagDoesNotMatch?: string } } | undefined)?.onlyIf;
    if (condition?.etagDoesNotMatch === "*" && collisions === 0) {
      collisions++;
      await put(key, value, options);
    }
    return put(key, value, options);
  };
  assert.equal((await f.invoke()).status, "succeeded");
  assert.equal(collisions, 1);
  assert.equal(f.calls(), 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 1);
});

for (const mismatch of ["source", "completion"] as const)
test("NeuRIS AI recovery rejects a conditional R2 winner with mismatched " + mismatch + " and a valid digest", async t => {
  const f = await recoveryFixture(t);
  const put = f.bucket.put.bind(f.bucket);
  f.bucket.put = async (key, value, options) => {
    const condition = (options as { onlyIf?: { etagDoesNotMatch?: string } } | undefined)?.onlyIf;
    if (condition?.etagDoesNotMatch === "*") {
      const receipt = JSON.parse(new TextDecoder().decode(value));
      if (mismatch === "source") receipt.payload.bodySha256 = "0".repeat(64);
      else receipt.payload.completion.content = JSON.stringify({ ...validSummary, koreanTitle: "다른 요약" });
      receipt.receiptHash = await sha256Canonical(receipt.payload);
      await put(key, new TextEncoder().encode(canonicalJson(receipt)), options);
    }
    return put(key, value, options);
  };
  for (let delivery = 0; delivery < 2; delivery++) {
    const result = await f.invoke();
    assert.equal(result.status, "blocked", JSON.stringify({ mismatch, delivery, ...result }));
    assert.match(result.errorCode ?? "", /invalid_ai_recovery_receipt/u);
  }
  assert.equal(f.calls(), 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
});

for (const corruption of ["invalid-json", "source-hash"] as const)
test("NeuRIS AI recovery rejects an archived response with " + corruption + " corruption", async t => {
  const f = await recoveryFixture(t);
  const lineage = await f.inspect();
  f.setCore(failD1WriteOnce(f.core, "before"));
  assert.equal((await f.invoke()).status, "retry");
  const key = f.conditionalPuts.at(-1)!;
  assert.ok(key);
  const raw = new TextDecoder().decode(f.values.get(key));
  if (corruption === "source-hash") assert.ok(raw.includes(lineage.bodySha256));
  f.values.set(key, new TextEncoder().encode(corruption === "invalid-json" ? "{broken"
    : raw.replace(lineage.bodySha256, "0".repeat(64))));
  const result = await f.invoke();
  assert.equal(result.status, "blocked");
  assert.match(result.errorCode ?? "", /invalid_ai_recovery_receipt/u);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
  assert.equal(f.calls(), 1);
});

for (const failure of ["transport", "invalid-json", "empty-response"] as const)
test("NeuRIS AI recovery never resends a consumed request after " + failure, async t => {
  const f = await recoveryFixture(t);
  f.setGateway(async () => {
    if (failure === "transport") throw Error("fixture connection reset after provider submission");
    return recoveryCompletion(failure === "invalid-json" ? "not JSON" : "");
  });
  assert.equal((await f.invoke()).status, failure === "transport" ? "retry" : "blocked");
  const inspected = await f.inspect();
  assert.ok("aiRecovery" in inspected && inspected.aiRecovery);
  assert.equal(inspected.aiRecovery.state, failure === "transport" ? "outcome_unknown" : "response_rejected");
  assert.equal(inspected.aiRecovery.errorCode, failure === "transport" ? "neuris.ai_recovery_outcome_unknown"
    : failure === "invalid-json" ? "neuris.gateway_invalid_json" : "neuris.gateway_empty_response");
  const result = await f.invoke();
  assert.equal(result.status, failure === "transport" ? "retry" : "blocked");
  assert.match(result.errorCode ?? "",
    /ai_recovery_(?:outcome_unknown|response_rejected)/u);
  assert.equal(f.calls(), 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
  assert.equal(f.core.rows("bverfg_neuris_releases_v1").length, 0);
});

test("NeuRIS AI recovery cannot adopt an earlier IAM claim without a result", async t => {
  const f = await recoveryFixture(t);
  const lineage = await f.inspect();
  f.setGateway(async () => recoveryCompletion("not JSON"));
  const context = { normalizeJobId: f.jobId, evidenceHash: lineage.evidenceHash, bodySha256: lineage.bodySha256,
    workflowInstanceId: "fixture-legacy-iam", sourceReviewNote: "Exact synthetic source." };
  await assert.rejects(runNeurisDownstream(f.bindings(), { action: "ai", articleId: f.articleId },
    { ...f.config, WORLDCONS_NEURIS_AI_IAM_JOBS: f.jobId }, f.gateway, f.clock, context), /gateway_invalid_json/u);
  const result = await f.invoke();
  assert.equal(result.status, "blocked");
  assert.match(result.errorCode ?? "", /ai_recovery_legacy_unknown/u);
  assert.equal(f.calls(), 1);
  assert.equal(f.core.rows("bverfg_neuris_ai_attempts_v1").length, 0);
  assert.equal(f.core.rows("bverfg_neuris_ai_results_v1").length, 0);
});
