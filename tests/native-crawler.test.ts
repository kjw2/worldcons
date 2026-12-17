import assert from "node:assert/strict";
import { recoverScheduledScotus, scotusTransport } from "../workers/async-pipeline/src/scotus-recovery";
import test from "node:test";
import { SqliteD1, articleId } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { publishScotusAutomatically, scotusPublicationReplay } from "@/lib/cloudflare/publication/us-automatic-publication";
import { hasPendingP3Publication } from "@/lib/cloudflare/publication/automatic-eligibility";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { SCOTUS_AUTOMATIC_POLICY, scotusKeywordRelevant } from "@/lib/ingest/scotus-automatic-policy";
import {
  effectiveNativeRangeDays,
  normalizeNativeSourceText,
  crawlNativeStageCandidate,
  discoverNativeStageCandidates,
  parseNativeSourceListing,
  persistNativeStageRecord,
  runNativeSourceCollection,
  reconcileSpanishOfficialTextMetadata,
  selectBverfgDiscoveryCandidates,
  type NativeCrawlerBindings,
  type NativeCrawlerSource,
} from "../workers/async-pipeline/src/native-crawler";

const now = new Date("2026-09-30T00:00:00.000Z");
const robots = "User-agent: *\nAllow: /\nCrawl-delay: 0";

test("SCOTUS constitutional relevance recognizes PDF line-break hyphenation without weakening the filter",()=>{
  assert.equal(scotusKeywordRelevant("FCC v. Brown","Our system of sepa-\nration of powers"),true);
  assert.equal(scotusKeywordRelevant("Ordinary damages","Contract damages only."),false);
});

test("verified HJ full text replaces stale metadata-only safety flags without affecting unverified records", () => {
  const old = {
    collection: { reason: "Official source text is intentionally unavailable.", publishable: true, sourceTextAvailable: true, sourceUrlVerified: true },
    collectionSafety: { publishable: false, contenidoIrrelevanteParaInternet: false },
    sourceTextStatus: "not_available", sourceTextAvailable: false,
    sourceTextQuality: { cleanedTextLength: 0, hasSubstantiveSection: false },
    cleanedTextSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    rawTextSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  };
  const candidate = {
    sourceKey: "es-tribunal-constitucional" as const,
    url: "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32136",
    title: "SENTENCIA 59/2026", contentType: "decision" as const,
    metadata: { hjId: "32136", collection: { publishable: true, sourceUrlVerified: true, sourceTextAvailable: true, strictSourceTextAvailable: true } },
  };
  const verified = reconcileSpanishOfficialTextMetadata(old, candidate, "a".repeat(66_952));
  assert.equal((verified.collectionSafety as Record<string, unknown>).publishable, true);
  assert.equal(verified.sourceTextStatus, "available");
  assert.equal((verified.sourceTextQuality as Record<string, unknown>).cleanedTextLength, 66_952);
  assert.equal(verified.cleanedTextSha256, undefined);
  assert.equal(verified.rawTextSha256, undefined);
  assert.equal((verified.collection as Record<string, unknown>).reason, undefined);
  assert.deepEqual(reconcileSpanishOfficialTextMetadata(old, candidate, "a".repeat(300)), old);
  assert.deepEqual(reconcileSpanishOfficialTextMetadata(old, { ...candidate, metadata: { ...candidate.metadata, collection: { ...candidate.metadata.collection, sourceUrlVerified: false } } }, "a".repeat(66_952)), old);
});

function response(body: string, status = 200, contentType = "text/html") {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

/** Minimal self-contained text PDF; exercises real unpdf parsing without network fixtures. */
function scotusPdfFixture(docket = "26-100", paragraphs = 36): Uint8Array<ArrayBuffer> {
  const content = [
    "BT /F1 12 Tf 50 770 Td",
    `(No. ${docket}) Tj 0 -18 Td`,
    ...Array.from({ length: paragraphs }, (_, i) => `(The Court applies constitutional doctrine to the official record in paragraph ${i + 1}.) Tj 0 -18 Td`),
    "ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let data = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(data.length);
    data += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const startxref = data.length;
  data += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) data += `${String(offset).padStart(10, "0")} 00000 n \n`;
  data += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  const encoded = new TextEncoder().encode(data);
  const bytes = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  bytes.set(encoded);
  return bytes;
}

test("SCOTUS official PDF extraction preserves bytes and hash and enables automatic processing", async () => {
  const store = memoryBindings();
  const candidate = fixture("us-scotus");
  const discovered = parseNativeSourceListing("us-scotus", candidate.listing, candidate.listingUrl)[0];
  const pdf = scotusPdfFixture();
  const fetched = await crawlNativeStageCandidate(discovered, store.bindings, {
    fetch: async (input) => String(input).endsWith("/robots.txt")
      ? response(robots)
      : new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } }),
  });
  assert.equal(fetched.fetched, true, JSON.stringify(fetched.candidate.metadata));
  assert.equal(fetched.status, 200);
  assert.match(fetched.text, /No\. 26-100/);
  assert.equal((fetched.candidate.metadata.collection as Record<string, unknown>).sourceTextAvailable, true);
  assert.equal((fetched.candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified, true);
  assert.equal((fetched.candidate.metadata.collection as Record<string, unknown>).publishable, true);
  const provenance = fetched.candidate.metadata.officialPdf as Record<string, unknown>;
  assert.equal(provenance.pageCount, 1);
  assert.equal(provenance.docketVerified, true);
  const expectedSha = Buffer.from(await crypto.subtle.digest("SHA-256", pdf)).toString("hex");
  assert.equal(provenance.sha256, expectedSha);
  assert.match(String(provenance.r2Key), /^artifacts\/scotus_pdf\/[0-9a-f]{64}\.pdf$/);
  assert.deepEqual(store.blobs.get(String(provenance.r2Key)), pdf);
  const persisted = await persistNativeStageRecord(fetched.candidate, fetched.text, store.bindings, {
    runId: "scotus-p2-1-unit", fetchedAt: "2026-10-09T00:00:00.000Z",
  });
  assert.equal(persisted.status, "cleaned");
  const article = [...store.articles.values()][0];
  const savedProvenance = JSON.parse(String(article.source_metadata)) as { officialPdf: Record<string, unknown> };
  assert.equal(savedProvenance.officialPdf.sha256, expectedSha);
  assert.equal(savedProvenance.officialPdf.r2Key, provenance.r2Key);
  assert.equal(article.status, "cleaned");
  assert.equal(article.translation_status, "pending");
  assert.equal(article.lifecycle_processing_state, "ready");
  assert.equal(article.review_state, null);
  assert.equal(store.blobs.size, 2, "PDF original and raw text snapshot are separate R2 objects");
  assert.equal(store.statements.some((item) => /INSERT INTO article_publications_p3/.test(item.sql)), false);
  const failure = await crawlNativeStageCandidate(
    parseNativeSourceListing("us-scotus", candidate.listing, candidate.listingUrl)[0],
    store.bindings,
    { fetch: async (input) => String(input).endsWith("/robots.txt")
      ? response(robots)
      : new Response(scotusPdfFixture("26-999"), { status: 200, headers: { "content-type": "application/pdf" } }) },
  );
  assert.equal(failure.fetched, false);
  const preserved = await persistNativeStageRecord(failure.candidate, failure.text, store.bindings, {
    runId: "scotus-p2-1-failed-refresh", fetchedAt: "2026-10-10T00:00:00.000Z",
  });
  assert.equal(preserved.outcome, "preserved", "an unverified refresh cannot erase previously verified PDF text");
  assert.equal(store.blobs.size, 2);
  assert.equal((JSON.parse(String(article.source_metadata)) as { officialPdf: { sha256: string } }).officialPdf.sha256, expectedSha);
});

test("SCOTUS PDF verification failures stay metadata-only and never write PDF to R2", async () => {
  const listing = fixture("us-scotus");
  assert.equal(parseNativeSourceListing("us-scotus", listing.listing.replace("/opinions/25pdf/26-100.pdf", "https://evil.example/opinions/25pdf/26-100.pdf"), listing.listingUrl).length, 0);
  const checks = [
    { name: "wrong docket", body: scotusPdfFixture("26-999"), type: "application/pdf" },
    { name: "no extractable decision body", body: scotusPdfFixture("26-100", 0), type: "application/pdf" },
    { name: "corrupt PDF", body: new TextEncoder().encode("%PDF-1.4" + "not a valid xref".repeat(30)), type: "application/pdf" },
    { name: "HTML masquerading as PDF", body: new TextEncoder().encode("<html>unverified</html>"), type: "application/pdf" },
    { name: "wrong MIME", body: scotusPdfFixture(), type: "text/html" },
  ];
  for (const check of checks) {
    const store = memoryBindings();
    const candidate = parseNativeSourceListing("us-scotus", listing.listing, listing.listingUrl)[0];
    const result = await crawlNativeStageCandidate(candidate, store.bindings, {
      fetch: async (input) => String(input).endsWith("/robots.txt")
        ? response(robots)
        : new Response(check.body, { status: 200, headers: { "content-type": check.type } }),
    });
    assert.equal(result.fetched, false, check.name);
    assert.equal(result.status, 0, check.name);
    assert.equal(store.blobs.size, 0, check.name);
    assert.equal((result.candidate.metadata.collection as Record<string, unknown>).publishable, false, check.name);
    assert.equal((result.candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified, false, check.name);
    assert.equal((result.candidate.metadata.review as Record<string, unknown>).required, true, check.name);
  }
  const store = memoryBindings();
  const original = parseNativeSourceListing("us-scotus", listing.listing, listing.listingUrl)[0];
  const redirected = await crawlNativeStageCandidate(original, store.bindings, {
    fetch: async (input) => String(input).endsWith("/robots.txt")
      ? response(robots)
      : new Response(null, { status: 302, headers: { location: "https://evil.example/untrusted.pdf" } }),
  });
  assert.equal(redirected.fetched, false);
  assert.equal(store.blobs.size, 0);
  for (const failure of [
    { name: "robots blocked", robotsBody: "User-agent: *\nDisallow: /opinions/", status: 200, length: undefined },
    { name: "robots unavailable", robotsBody: "unavailable", status: 503, length: undefined },
    { name: "oversized body header", robotsBody: robots, status: 200, length: "99999999" },
  ]) {
    const current = memoryBindings();
    const candidate = parseNativeSourceListing("us-scotus", listing.listing, listing.listingUrl)[0];
    const result = await crawlNativeStageCandidate(candidate, current.bindings, {
      fetch: async (input) => String(input).endsWith("/robots.txt")
        ? response(failure.robotsBody, failure.status)
        : new Response(scotusPdfFixture(), {
          status: 200, headers: { "content-type": "application/pdf", ...(failure.length ? { "content-length": failure.length } : {}) },
        }),
    });
    assert.equal(result.fetched, false, failure.name);
    assert.equal(current.blobs.size, 0, failure.name);
    assert.equal((result.candidate.metadata.collection as Record<string, unknown>).publishable, false, failure.name);
  }
});

test("SCOTUS verified PDF and summary automatically publish and reach verified search without human receipt",async(t)=>{
  const store=memoryBindings(),core=new SqliteD1(),search=new SqliteD1("search");
  t.after(()=>{core.close();search.close();});
  const listing='<table class="table"><tr><td>Opinion</td><td>9/25/26</td><td>26A388</td><td><a href="/opinions/25pdf/26a388_q86b.pdf">Per Curiam</a></td></tr></table>';
  const candidate=parseNativeSourceListing("us-scotus",listing,"https://www.supremecourt.gov/opinions/slipopinion/25")[0];
  const pdf=scotusPdfFixture("26A388");
  const got=await crawlNativeStageCandidate(candidate,store.bindings,{fetch:async(input)=>String(input).endsWith("/robots.txt")?response(robots):new Response(pdf,{headers:{"content-type":"application/pdf"}})});
  const m=got.candidate.metadata,proof=m.scotusAutomatic as {bodyHash:string};
  const body=normalizeNativeSourceText(got.text),summary={...validSummary,originalTitle:got.candidate.title};
  core.db.prepare("UPDATE articles SET source_key='us-scotus',jurisdiction='US',institution_name='Supreme Court of the United States',content_type='opinion',original_url=?,canonical_url=?,original_title=?,original_published_at=?,original_language='en',cleaned_text=?,content_hash=?,source_metadata=?,summary_json=?,korean_title=?,review_state='summarized'").run(
    got.candidate.url,got.candidate.url,got.candidate.title,got.candidate.publishedAt!,body,proof.bodyHash,JSON.stringify(m),JSON.stringify(summary),summary.koreanTitle);
  const bucket={async get(key:string){const v=store.blobs.get(key);return v?{size:v.byteLength,arrayBuffer:async()=>new Uint8Array(v).buffer}:null;},async put(){}};
  assert.equal(await hasPendingP3Publication(core),true);
  await assert.rejects(publishScotusAutomatically(core,articleId,{...bucket,get:async()=>null}),/scotus.automatic_pdf_missing/);
  assert.equal(core.rows("article_publications_p3").length,0);
  core.db.prepare("UPDATE articles SET summary_json=?").run(JSON.stringify({...summary,riskFlags:["translation_uncertain"]}));
  assert.equal(await publishScotusAutomatically(core,articleId,bucket),null);
  core.db.prepare("UPDATE articles SET summary_json=?").run(JSON.stringify(summary));
  const result=await publishScotusAutomatically(core,articleId,bucket);
  assert.ok(result?.generation);
  const receipt=core.rows("e2e_approval_evidence_v1")[0];
  assert.equal(receipt.policy_version,SCOTUS_AUTOMATIC_POLICY);
  assert.equal(JSON.parse(String(receipt.evidence_document)).humanApproval,false);
  assert.equal(await hasPendingP3Publication(core),false);
  assert.ok(await scotusPublicationReplay(core,articleId));
  const message={schemaVersion:1,type:"e2e-search-repair",outboxId:result.generation.searchRepairOutboxId};
  assert.equal((await consumeSearchRepair(core,search,message)).status,"awaiting_verification");
  const apiBaseUrl="https://fixture.example/api";
  const fetcher:typeof fetch=async(input)=>handleWorldconsSearchRequest(new Request(String(input)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:core,searchBinding:search});
  assert.equal((await verifySearchRepair(core,search,message,{apiBaseUrl,fetch:fetcher,deploymentRef:"fixture:scotus-auto"})).status,"completed_verified");
});

test("SCOTUS application docket official PDF (letter, no hyphen) enables automatic processing", async () => {
  const store = memoryBindings();
  const listing = `<table class="table"><tr><td>Opinion</td><td>9/25/26</td><td>26A388</td><td><a href="/opinions/25pdf/26a388_q86b.pdf">Per Curiam</a></td></tr></table>`;
  const listingUrl = "https://www.supremecourt.gov/opinions/slipopinion/25";
  const discovered = parseNativeSourceListing("us-scotus", listing, listingUrl)[0];
  assert.equal(discovered.metadata.docket, "26A388");
  const pdf = scotusPdfFixture("26A388");
  const fetched = await crawlNativeStageCandidate(discovered, store.bindings, {
    fetch: async (input) => String(input).endsWith("/robots.txt")
      ? response(robots)
      : new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } }),
  });
  assert.equal(fetched.fetched, true, JSON.stringify(fetched.candidate.metadata));
  assert.equal(fetched.status, 200);
  assert.match(fetched.text, /No\. 26A388/);
  const provenance = fetched.candidate.metadata.officialPdf as Record<string, unknown>;
  assert.equal(provenance.docketVerified, true);
  assert.equal(provenance.url, "https://www.supremecourt.gov/opinions/25pdf/26a388_q86b.pdf");
  const expectedSha = Buffer.from(await crypto.subtle.digest("SHA-256", pdf)).toString("hex");
  assert.equal(provenance.sha256, expectedSha);
  assert.match(String(provenance.r2Key), /^artifacts\/scotus_pdf\/[0-9a-f]{64}\.pdf$/);
  assert.deepEqual(store.blobs.get(String(provenance.r2Key)), pdf);
  assert.equal((fetched.candidate.metadata.collection as Record<string, unknown>).publishable, true);
  assert.equal(fetched.candidate.metadata.review, undefined);
  const persisted = await persistNativeStageRecord(fetched.candidate, fetched.text, store.bindings, {
    runId: "scotus-p2-m1-application-docket", fetchedAt: "2026-10-13T00:00:00.000Z",
  });
  assert.equal(persisted.status, "cleaned");
  const article = [...store.articles.values()][0];
  const savedProvenance = JSON.parse(String(article.source_metadata)) as { officialPdf: { sha256: string; docketVerified: boolean } };
  assert.equal(savedProvenance.officialPdf.docketVerified, true);
  assert.equal(savedProvenance.officialPdf.sha256, expectedSha);
  assert.equal(store.statements.some((item) => /INSERT INTO article_publications_p3/.test(item.sql)), false);
});

test("a newly verified SCOTUS PDF attaches provenance to an existing legacy published row without touching publication or private review", async () => {
  const store = memoryBindings();
  const canonical = "https://www.supremecourt.gov/opinions/25pdf/26a388_q86b.pdf";
  const oldPdf = { url: canonical, r2Key: `artifacts/scotus_pdf/${"0".repeat(64)}.pdf`, sha256: "0".repeat(64), docketVerified: true };
  // A legacy published, summarized US row holding private review evidence.
  store.articles.set(canonical, {
    id: "4b3d5644-2681-449e-8ad5-28ee2defffe8", canonical_url: canonical, content_hash: "legacy-hash",
    status: "summarized", slug: "united-states-us-scotus-2026-09-27-legacy", translation_status: "translated",
    cleaned_text: "legacy approved opinion text ".repeat(40), summary_json: JSON.stringify({ summary: { coreSummary: ["기존 요약"] } }),
    review_state: "closed_private",
    source_metadata: JSON.stringify({ officialPdf: oldPdf, collection: { publishable: true, sourceTextAvailable: true, sourceUrlVerified: true, strategy: "official-pdf" }, review: { required: true, reason: "scotus_pdf_human_review_required" } }),
    lifecycle_revision: 3, fetched_at: "2026-09-27T00:00:00.000Z",
  });
  const listing = `<table class="table"><tr><td>Opinion</td><td>9/25/26</td><td>26A388</td><td><a href="/opinions/25pdf/26a388_q86b.pdf">Per Curiam</a></td></tr></table>`;
  const discovered = parseNativeSourceListing("us-scotus", listing, "https://www.supremecourt.gov/opinions/slipopinion/25")[0];
  const pdf = scotusPdfFixture("26A388");
  const fetched = await crawlNativeStageCandidate(discovered, store.bindings, {
    fetch: async (input) => String(input).endsWith("/robots.txt")
      ? response(robots)
      : new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } }),
  });
  assert.equal(fetched.fetched, true);
  const newSha = Buffer.from(await crypto.subtle.digest("SHA-256", pdf)).toString("hex");
  assert.notEqual(newSha, oldPdf.sha256);
  const persisted = await persistNativeStageRecord(fetched.candidate, fetched.text, store.bindings, {
    runId: "scotus-additive-provenance", fetchedAt: "2026-10-14T00:00:00.000Z",
  });
  assert.equal(persisted.outcome, "provenance_attached");
  assert.equal(persisted.articleId, "4b3d5644-2681-449e-8ad5-28ee2defffe8");
  const article = store.articles.get(canonical)!;
  const metadata = JSON.parse(String(article.source_metadata)) as {
    officialPdf: { sha256: string; r2Key: string; docketVerified: boolean };
    officialPdfProvenance: { previousSha256: string; runId: string };
    officialPdfProvenanceHistory: Array<{ sha256: string }>;
    collection: { publishable: boolean };
    review: { required: boolean };
  };
  // Additive: the new verified provenance is recorded...
  assert.equal(metadata.officialPdf.sha256, newSha);
  assert.equal(metadata.officialPdf.docketVerified, true);
  assert.equal(metadata.officialPdfProvenance.previousSha256, oldPdf.sha256);
  assert.equal(metadata.officialPdfProvenance.runId, "scotus-additive-provenance");
  assert.equal(metadata.officialPdfProvenanceHistory.at(-1)?.sha256, newSha);
  // ...but publication, private review, content and status are untouched.
  assert.equal(metadata.collection.publishable, true, "an additive provenance attach must not change collection.publishable");
  assert.equal(metadata.review.required, true, "an additive provenance attach must not erase private review");
  assert.equal(article.status, "summarized", "an additive provenance attach must not change status");
  assert.equal(article.review_state, "closed_private", "an additive provenance attach must not change review_state");
  assert.equal(article.cleaned_text, "legacy approved opinion text ".repeat(40), "legacy approved content must not be overwritten");
  assert.match(String(article.summary_json), /기존 요약/, "legacy summary must not be erased");
  assert.equal(store.statements.some((item) => /INSERT INTO article_publications_p3|UPDATE article_publications_p3/.test(item.sql)), false, "an additive provenance attach must never publish");

  // A replay of the exact same verified PDF is a clean preserved no-op.
  const replay = await persistNativeStageRecord(fetched.candidate, fetched.text, store.bindings, {
    runId: "scotus-additive-provenance-replay", fetchedAt: "2026-10-14T01:00:00.000Z",
  });
  assert.equal(replay.outcome, "preserved");
  assert.equal((JSON.parse(String(store.articles.get(canonical)!.source_metadata)) as { officialPdf: { sha256: string } }).officialPdf.sha256, newSha);
});

test("SCOTUS letter dockets never cross-match a different or hyphenated docket", async () => {
  for (const check of [
    { name: "different application number", docket: "26A388", text: "26A999" },
    { name: "hyphenated certiorari docket is not equivalent", docket: "26A388", text: "26-388" },
    { name: "docket with letter but wrong year", docket: "26A388", text: "25A388" },
  ]) {
    const store = memoryBindings();
    const listing = `<table class="table"><tr><td>Opinion</td><td>9/25/26</td><td>${check.docket}</td><td><a href="/opinions/25pdf/26a388_q86b.pdf">Per Curiam</a></td></tr></table>`;
    const discovered = parseNativeSourceListing("us-scotus", listing, "https://www.supremecourt.gov/opinions/slipopinion/25")[0];
    const result = await crawlNativeStageCandidate(discovered, store.bindings, {
      fetch: async (input) => String(input).endsWith("/robots.txt")
        ? response(robots)
        : new Response(scotusPdfFixture(check.text), { status: 200, headers: { "content-type": "application/pdf" } }),
    });
    assert.equal(result.fetched, false, check.name);
    assert.equal(store.blobs.size, 0, check.name);
    assert.equal((result.candidate.metadata.collection as Record<string, unknown>).publishable, false, check.name);
  }
});

test("scheduled SCOTUS respects a 429 and resumes only unfinished PDFs after a transient 503",async t=>{
  const store=memoryBindings();
  const governor=new SqliteD1("ingest");
  t.after(()=>governor.close());
  let at=now.getTime(),lists=0,first=0,other=0;
  const waits:number[]=[];
  const fetcher:typeof fetch=async input=>{
    const url=String(input);
    if(url.endsWith("/robots.txt"))return response(robots);
    if(url.includes("/slipopinion/")){
      if(++lists===1)return new Response("",{status:429,headers:{"Retry-After":"900"}});
      return response("<table>"+["26-100","26-101"].map(docket=>
        `<tr><td>Opinion</td><td>9/28/26</td><td>${docket}</td><td><a href="/opinions/25pdf/${docket}.pdf">Opinion ${docket}</a></td></tr>`
      ).join("")+"</table>");
    }
    const docket=url.includes("26-100.pdf")?"26-100":"26-101";
    if(docket==="26-100"){
      if(++first===1)return new Response("offline",{status:503});
      if(first===2)return new Response(new ReadableStream({start(controller){
        controller.error(new DOMException("body timed out","AbortError"));
      }}),{headers:{"content-type":"application/pdf"}});
    }else other++;
    return new Response(scotusPdfFixture(docket),{headers:{"content-type":"application/pdf"}});
  };
  const run=await recoverScheduledScotus({
    execute:async(_name,work)=>work(),
    wait:async(_name,until)=>{
      waits.push(until-at);
      if(waits.length===1){
        const fresh=scotusTransport(governor,fetcher,()=>at);
        await assert.rejects(fresh("https://www.supremecourt.gov/opinions/slipopinion/25"),/scotus.request_deferred/);
      }else assert.equal(store.articles.size,1,"the other PDF progresses before the retry");
      at=until;
    },
  },governor,(scotusPass,fetch)=>runNativeSourceCollection("us-scotus",store.bindings,{
    now,idempotencyKey:"scheduled-scotus-network",scotusPass,fetch,limit:2,
    browserNavigate:async()=>assert.fail("no fallback during 429"),
  }),fetcher,()=>at);
  assert.deepEqual(waits,[900000,240000,480000]);
  assert.deepEqual([lists,first,other],[2,3,1]);
  const saved=store.statements.filter(x=>x.sql.includes("UPDATE ingestion_runs SET finished_at")).at(-1)!;
  const receipts=JSON.parse(String(saved.values[6])).receipts;
  assert.equal(receipts.length,2);
  assert.equal(new Set(receipts.map((r:{articleId:string})=>r.articleId)).size,2);
  for(const receipt of receipts)assert.deepEqual(Object.keys(receipt).sort(),["articleId","contentHash","outcome"]);
  assert.deepEqual([run.discoveredCount,run.insertedCount,run.failedCount,run.fetchedCount],[2,2,0,2]);
  assert.equal(run.status,"completed");
  assert.ok([...store.articles.values()].every(a=>a.status==="cleaned"));
  assert.equal(store.statements.some(x=>x.sql.includes("INSERT INTO article_publications_p3")),false);
});

test("scheduled SCOTUS limits timeouts and does not shorten a hold beyond the daily window",async t=>{
  const db=new SqliteD1("ingest");
  t.after(()=>db.close());
  for(const long of [false,true]){
    let calls=0,at=now.getTime();
    const waits:number[]=[];
    await assert.rejects(recoverScheduledScotus({
      execute:async(_name,run)=>run(),wait:async(_name,until)=>{waits.push(until-at);at=until;},
    },db,async(_pass,fetcher)=>fetcher("https://www.supremecourt.gov/robots.txt"),async()=>{
      calls++;
      if(long)return new Response("",{status:503,headers:{"Retry-After":"90000"}});
      throw new DOMException("timed out","TimeoutError");
    },()=>at),/scotus.recovery_exhausted/);
    assert.equal(calls,long?1:4);
    assert.deepEqual(waits,long?[]:[120000,240000,480000]);
  }
});

test("SCOTUS October term rollover still collects a revised prior-term official opinion without publishing it", async () => {
  const store = memoryBindings();
  const october = new Date("2026-10-09T00:00:00.000Z");
  const listing26 = "https://www.supremecourt.gov/opinions/slipopinion/26";
  const listing25 = "https://www.supremecourt.gov/opinions/slipopinion/25";
  const pdfUrl = "https://www.supremecourt.gov/opinions/25pdf/26-100.pdf";
  const requested: string[] = [];
  const pdf = scotusPdfFixture();
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url.endsWith("/robots.txt")) return response(robots);
    if (url === listing26) return response("<table><tr><th>New term: no opinions yet</th></tr></table>");
    if (url === listing25) return response(`<table><tr><td>Opinion</td><td>6/25/26</td><td>26-100</td><td><a href="/opinions/25pdf/26-100.pdf">Prior term</a></td><td>Revisions: 10/08/26</td></tr></table>`);
    if (url === pdfUrl) return new Response(pdf, { status: 200, headers: { "content-type": "application/pdf" } });
    throw new Error(`unexpected official fetch ${url}`);
  };
  const run = await runNativeSourceCollection("us-scotus", store.bindings, {
    now: october, limit: 1, fetch: fetcher, idempotencyKey: "scotus-2026-rollover-revision",
  });
  assert.equal(run.discoveredCount, 1);
  assert.equal(run.fetchedCount, 1);
  assert.equal(run.insertedCount, 1);
  assert.equal(run.failedCount, 0);
  assert.deepEqual(requested.filter((url) => url.includes("/slipopinion/")), [listing26, listing25]);
  assert.ok(requested.includes(pdfUrl));
  const [article] = store.articles.values();
  assert.equal(article.status, "cleaned");
  assert.equal(article.lifecycle_review_state, "unreviewed");
  assert.equal(article.translation_status, "pending");
  const metadata = JSON.parse(String(article.source_metadata)) as { officialPdf: { url: string; r2Key: string }; collection: { publishable: boolean }; listingUrl: string };
  assert.equal(metadata.officialPdf.url, pdfUrl);
  assert.equal(metadata.listingUrl, listing25);
  assert.equal(metadata.collection.publishable, true);
  assert.ok(store.blobs.has(metadata.officialPdf.r2Key));
  assert.equal(store.statements.some((item) => /INSERT INTO article_publications_p3/.test(item.sql)), false);
});

test("SCOTUS rollover previous listing fails closed and is not fetched after the bounded overlap", async () => {
  const listing26 = "https://www.supremecourt.gov/opinions/slipopinion/26";
  const listing25 = "https://www.supremecourt.gov/opinions/slipopinion/25";
  const requested: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url.endsWith("/robots.txt")) return response(robots);
    if (url === listing26) return response("<table></table>");
    if (url === listing25) return response("unavailable", 503);
    throw new Error(`unexpected fetch ${url}`);
  };
  await assert.rejects(
    discoverNativeStageCandidates("us-scotus", memoryBindings().bindings, {
      now: new Date("2026-10-09T00:00:00.000Z"), limit: 1, fetch: fetcher,
    }),
    /crawler\.http_503/,
  );
  assert.deepEqual(requested.filter((url) => url.includes("/slipopinion/")), [listing26, listing25]);
  requested.length = 0;
  const candidates = await discoverNativeStageCandidates("us-scotus", memoryBindings().bindings, {
    now: new Date("2027-02-01T00:00:00.000Z"), limit: 1, fetch: fetcher,
  });
  assert.deepEqual(candidates, []);
  assert.deepEqual(requested.filter((url) => url.includes("/slipopinion/")), [listing26]);
});

function fixture(source: NativeCrawlerSource) {
  const decisionText = "Official judgment text on constitutional rights and the governing legal principles. ".repeat(25);
  if (source === "de-bverfg") {
    const listing = `<a href="/SharedDocs/Entscheidungen/DE/2026/09/rs20260920_2bvr123426.html">Beschluss vom 20.09.2026 - 2 BvR 1234/26</a>`;
    return {
      listingUrl: "https://www.bundesverfassungsgericht.de/DE/Entscheidungen/entscheidungen_node.html",
      listing,
      detail: `<html><main><h1>Beschluss 2 BvR 1234/26</h1><p>ECLI:DE:BVerfG:2026:rs20260920.2bvr123426</p>${decisionText}</main></html>`,
      detailPath: "/SharedDocs/Entscheidungen/DE/2026/09/rs20260920_2bvr123426.html",
    };
  }
  if (source === "fr-conseil-constitutionnel") {
    const listing = `<a href="/decision/2026/2026912QPC.htm">Décision n° 2026-912 QPC du 28 septembre 2026</a>`;
    return {
      listingUrl: "https://www.conseil-constitutionnel.fr/les-decisions",
      listing,
      detail: `<html><main><h1>Décision n° 2026-912 QPC</h1>${decisionText}</main></html>`,
      detailPath: "/decision/2026/2026912QPC.htm",
    };
  }
  if (source === "es-tribunal-constitucional") {
    return {
      listingUrl: "https://hj.tribunalconstitucional.es/HJ/es/Busqueda/Index",
      listing: `<a href="/HJ/es/Resolucion/Show/32117">SENTENCIA 4/2026 de 28 septiembre 2026</a>`,
      detail: "<html><main>Official listing record</main></html>",
      detailPath: "/HJ/es/Resolucion/Show/32117",
      apiPath: "/HJ/Resolucion/Api/json/32117",
      api: JSON.stringify({
        TIPO_RESOLUCION: "SENTENCIA",
        NUMERO_RESOLUCION: 4,
        ANNO_RESOLUCION: 2026,
        FECHA_REGISTRO: "28/09/2026",
        RESOLUCIONES_FUNDAMENTOS: [{ TEXTO: decisionText.repeat(2) }],
      }),
    };
  }
  return {
    listingUrl: "https://www.supremecourt.gov/opinions/slipopinion/25",
    listing: `<table><tr><td>Opinion</td><td>9/28/26</td><td>26-100</td><td><a href="/opinions/25pdf/26-100.pdf">Opinion of the Court</a></td></tr></table>`,
    detail: "",
    detailPath: "",
  };
}

function memoryBindings(seedTracked: Array<Record<string, unknown>> = [], options: { failBverfgLookup?: boolean } = {}) {
  const runs = new Map<string, Record<string, unknown>>();
  const articles = new Map<string, Record<string, unknown>>();
  const candidates = new Map<string, Record<string, unknown>>();
  const blobs = new Map<string, Uint8Array>();
  const tracked = new Map<string, Record<string, unknown>>();
  for (const record of seedTracked) tracked.set(String(record.url), record);
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const db = (kind: "core" | "ingest") => ({
    prepare(sql: string) {
      let values: unknown[] = [];
      return {
        query: sql,
        get values() { return values; },
        bind(...args: unknown[]) { values = args; return this; },
        async first<T>() {
          if (sql.includes("SELECT id, content_hash")) return (articles.get(String(values[0])) ?? null) as T | null;
          if (sql.includes("SELECT id,canonical_url,content_hash,status FROM articles WHERE id=?")) {
            const article = [...articles.values()].find((row) => row.id === values[0]);
            return (article ?? null) as T | null;
          }
          if (sql.includes("SELECT id FROM articles WHERE content_hash")) return null;
          if (sql.includes("SELECT id FROM sources")) return { id: "source-id" } as T;
          if (sql.includes("SELECT status, metadata FROM ingestion_runs")) return (runs.get(String(values[0])) ?? null) as T | null;
          if (sql.includes("MAX(CAST(json_extract(source_metadata,'$.hjId') AS INTEGER))")) return { max_hj_id: 32140 } as T;
          return null;
        },
        async all<T>() {
          if (kind === "core" && sql.includes("SELECT * FROM articles WHERE id = ?")) {
            const article = [...articles.values()].find((row) => row.id === values[0]);
            return { results: article ? [article as T] : [] };
          }
          if (kind === "core" && sql.includes("SELECT id,lifecycle_revision")) {
            const article = [...articles.values()].find((row) => row.id === values[0]);
            return { results: article ? [{
              id: article.id,
              lifecycle_revision: article.lifecycle_revision ?? 0,
              lifecycle_collection_state: article.lifecycle_collection_state ?? null,
              lifecycle_processing_state: article.lifecycle_processing_state ?? null,
              lifecycle_review_state: article.lifecycle_review_state ?? null,
              lifecycle_attention_state: article.lifecycle_attention_state ?? null,
              lifecycle_attention_code: article.lifecycle_attention_code ?? null,
              lifecycle_attention_retryable: article.lifecycle_attention_retryable ?? null,
              lifecycle_attention_severity: article.lifecycle_attention_severity ?? null,
              lifecycle_attention_source: article.lifecycle_attention_source ?? null,
            } as T] : [] };
          }
          if (kind === "ingest" && sql.includes("SELECT url, status, attempt_count, last_attempt_at, last_error_code FROM source_url_candidates")) {
            if (options.failBverfgLookup) throw new Error("simulated D1 read failure");
            const sourceKey = String(values[0]);
            const urls = new Set(values.slice(1).map((value) => String(value)));
            const results = [...tracked.values()].filter((row) => row.source_key === sourceKey && urls.has(String(row.url)));
            return { results: results as T[] };
          }
          return { results: [] as T[] };
        },
        async run() {
          assert.equal((sql.match(/\?/g) ?? []).length, values.length, `SQL bind count mismatch: ${sql}`);
          statements.push({ sql, values });
          if (kind === "core" && sql.includes("INSERT INTO articles")) {
            articles.set(String(values[7]), {
              id: values[0], canonical_url: values[7], content_hash: values[17], status: values[13], slug: values[14],
              translation_status: values[15], cleaned_text: values[16], source_metadata: values[18], review_state: values[21],
              lifecycle_revision: 0, raw_text_blob_size: values[24],
            });
          }
          if (kind === "core" && sql.includes("UPDATE articles SET review_state=?")) {
            const article = [...articles.values()].find((row) => row.id === values[1]);
            assert.ok(article, "legacy review state update targets the inserted article");
            article.review_state = values[0];
          }
          if (kind === "ingest" && sql.includes("INSERT INTO source_url_candidates")) {
            candidates.set(String(values[2]), { source_key: values[1], url: values[2], status: values[3], last_error_code: values[5] });
          }
          if (kind === "ingest" && sql.includes("INSERT INTO ingestion_runs")) {
            runs.set(String(values[0]), { id: values[0], source_key: values[1], started_at: values[2], status: "running", metadata: values[3] });
          }
          if (kind === "ingest" && sql.includes("UPDATE ingestion_runs SET finished_at")) {
            const current = runs.get(String(values[7]))!;
            runs.set(String(values[7]), { ...current, finished_at: values[0], status: values[1], discovered_count: values[2], fetched_count: values[3], failed_count: values[4], error_message: values[5], metadata: values[6] });
          }
          return { success: true, meta: { changes: 1 } };
        },
      };
    },
    async batch(batchStatements: Array<{ query: string; values: unknown[] }>) {
      const results = [];
      for (const statement of batchStatements) {
        const prepared = statement as unknown as { query: string; values: unknown[] };
        assert.equal((prepared.query.match(/\?/g) ?? []).length, prepared.values.length, `SQL bind count mismatch: ${prepared.query}`);
        statements.push({ sql: prepared.query, values: prepared.values });
        if (prepared.query.includes("UPDATE articles SET lifecycle_collection_state=")) {
          const values = prepared.values;
          const article = [...articles.values()].find((row) => row.id === values.at(-2));
          assert.ok(article, "lifecycle transition targets the inserted article");
          Object.assign(article, {
            lifecycle_collection_state: values[0], lifecycle_processing_state: values[1], lifecycle_review_state: values[2],
            lifecycle_attention_state: values[3], lifecycle_attention_code: values[4], lifecycle_attention_retryable: values[5],
            lifecycle_attention_severity: values[6], lifecycle_attention_source: values[7], lifecycle_revision: values[10],
          });
        }
        if (prepared.query.includes("UPDATE articles SET source_metadata=?, updated_at=? WHERE id=?")) {
          const values = prepared.values;
          const article = [...articles.values()].find((row) => row.id === values[2]);
          assert.ok(article, "additive provenance update targets an existing article");
          article.source_metadata = values[0];
          article.updated_at = values[1];
        }
        results.push({ success: true, meta: { changes: 1 } });
      }
      return results;
    },
  });
  return {
    bindings: {
      WORLDCONS_CORE: db("core"),
      WORLDCONS_INGEST: db("ingest"),
      WORLDCONS_RAW: { async put(key: string, bytes: Uint8Array) { blobs.set(key, bytes); } },
    } as unknown as NativeCrawlerBindings,
    runs,
    articles,
    candidates,
    blobs,
    statements,
    tracked,
  };
}

test("native source parser discovers only official records for all four sources", () => {
  const bverfg = parseNativeSourceListing("de-bverfg", `<a href="/SharedDocs/Entscheidungen/DE/2026/09/rs20260920_2bvr123426.html">Beschluss vom 20.09.2026 - 2 BvR 1234/26</a><a href="https://evil.example/SharedDocs/Entscheidungen/DE/2026/09/rs20260920_2bvr123426.html">external</a>`);
  assert.equal(bverfg.length, 1);
  assert.equal(bverfg[0].sourceKey, "de-bverfg");
  assert.equal(bverfg[0].metadata.caseNumber, "2 BvR 1234/26");

  const scotus = parseNativeSourceListing("us-scotus", `<table class="table"><tr><td>Opinion</td><td>9/28/26</td><td>26-100</td><td><a href="/opinions/25pdf/26-100.pdf">Opinion of the Court</a></td></tr></table>`, "https://www.supremecourt.gov/opinions/slipopinion/25");
  assert.equal(scotus.length, 1);
  assert.equal(scotus[0].contentType, "opinion");
  assert.equal(scotus[0].metadata.docket, "26-100");
  assert.equal((scotus[0].metadata.collection as Record<string, unknown>).publishable, false);
  assert.equal((scotus[0].metadata.review as Record<string, unknown>).required, true);

  const france = parseNativeSourceListing("fr-conseil-constitutionnel", `<a href="/decision/2026/2026912QPC.htm">Décision n° 2026-912 QPC du 28 septembre 2026</a><a href="https://example.net/decision/2026/2026913DC.htm">other</a>`);
  assert.equal(france.length, 1);
  assert.equal(france[0].metadata.decisionNumber, "n° 2026-912 QPC");
  const franceL = parseNativeSourceListing("fr-conseil-constitutionnel", `<a href="/decision/2026/2026335L.htm">Décision n° 2026-335 L du 8 octobre 2026</a>`);
  assert.equal(franceL.length, 1);
  assert.equal(franceL[0].metadata.decisionNumber, "n° 2026-335 L");

  const spain = parseNativeSourceListing("es-tribunal-constitucional", `<a href="/HJ/es/Resolucion/Show/32117">SENTENCIA 4/2026 de 28 septiembre 2026</a>`);
  assert.equal(spain.length, 1);
  assert.equal(spain[0].metadata.hjId, "32117");
  const spainWithPlaceholder = parseNativeSourceListing("es-tribunal-constitucional", `<a href="/HJ/es/Resolucion/Show/0">placeholder</a><a href="/HJ/es/Resolucion/Show/32117">SENTENCIA 4/2026</a>`);
  assert.equal(spainWithPlaceholder.length, 1, "Show/0 must not consume a one-item staged canary");
  assert.equal(spainWithPlaceholder[0].metadata.hjId, "32117");
});

test("Spanish discovery rejects Show/0 and canonicalizes ACTION sidebar links to one HJ identity", () => {
  const base="https://hj.tribunalconstitucional.es/HJ/es/Busqueda/Index";
  const listing=`<a href="/HJ/es/Resolucion/Show/0">Resolución</a>
    <a href="/HJ/es/Resolucion/Show/32151?ACTION=disposiciones-citadas">SENTENCIA 67/2026</a>`;
  const matches=parseNativeSourceListing("es-tribunal-constitucional",listing,base);
  assert.equal(matches.length,1);
  assert.equal(matches[0].url,"https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32151");
  assert.equal(matches[0].metadata.hjId,"32151");
});

test("targeted staged crawl preserves the actually fetched BVerfG official URL variant", async () => {
  const store = memoryBindings();
  const firstUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260917_2bvr170226.html";
  const verifiedUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260917_2bvr170226.html";
  const candidate = {
    sourceKey: "de-bverfg" as const,
    url: firstUrl,
    title: "BVerfG 2 BvR 1702/26",
    contentType: "decision" as const,
    metadata: {
      discoveryIndex: "openlegaldata",
      ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226",
      officialUrlCandidates: [firstUrl, verifiedUrl],
      collection: { strategy: "api", sourceUrlVerified: false, sourceTextAvailable: false, publishable: false },
    },
  };
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return response(robots);
    if (url === firstUrl) return response("not published", 404);
    if (url === verifiedUrl) return response(`<html><main><p>ECLI:DE:BVerfG:2026:rs20260917.2bvr170226</p>${"Official verified decision text. ".repeat(30)}</main></html>`);
    throw new Error(`unexpected fetch ${url}`);
  };
  const result = await crawlNativeStageCandidate(candidate, store.bindings, { fetch: fetcher });
  assert.equal(result.fetched, true);
  assert.equal(result.canonicalUrl, verifiedUrl);
  assert.equal(result.candidate.url, verifiedUrl);
  assert.equal((result.candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified, true);
  assert.equal(result.candidate.metadata.ecli, "ECLI:DE:BVerfG:2026:rs20260917.2bvr170226");
  assert.equal(result.candidate.metadata.discoveryEcli, "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226");
  assert.equal(result.candidate.publishedAt, "2026-09-17T00:00:00.000Z");
  assert.equal(result.candidate.metadata.officialIdentityVerification, "bverfg-ecli-exact-v1");
});

test("BVerfG staged crawl rejects HTTP 200 pages without the exact official decision ECLI", async () => {
  const store = memoryBindings();
  const url = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260901_2bvr128625.html";
  const candidate = {
    sourceKey: "de-bverfg" as const,
    url,
    title: "BVerfG 2 BvR 1286/25",
    contentType: "decision" as const,
    metadata: { discoveryIndex: "official-listing", collection: { sourceUrlVerified: false, sourceTextAvailable: false, publishable: false } },
  };
  const fetcher: typeof fetch = async (input) => {
    if (String(input).endsWith("/robots.txt")) return response(robots);
    if (String(input) === url) return response(`<html><main><p>ECLI:DE:BVerfG:2026:rk20260901.2bvr999925</p>${"Generic court navigation text. ".repeat(60)}</main></html>`);
    throw new Error(`unexpected fetch ${String(input)}`);
  };
  await assert.rejects(crawlNativeStageCandidate(candidate, store.bindings, { fetch: fetcher }), /crawler\.bverfg_official_identity_mismatch/);
  assert.equal((candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified, false);
  assert.equal(store.articles.size, 0);
  assert.equal(store.blobs.size, 0);
});

test("BVerfG official redirects retain the verified final decision URL and ECLI", async () => {
  const store = memoryBindings();
  const originalUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260901_2bvr128625.html";
  const finalUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260901_2bvr128625.html";
  const candidate = {
    sourceKey: "de-bverfg" as const,
    url: originalUrl,
    title: "BVerfG 2 BvR 1286/25",
    contentType: "decision" as const,
    metadata: { discoveryIndex: "official-listing", collection: { sourceUrlVerified: false, sourceTextAvailable: false, publishable: false } },
  };
  const fetcher: typeof fetch = async (input) => {
    if (String(input).endsWith("/robots.txt")) return response(robots);
    if (String(input) === originalUrl) {
      const result = response(`<html><main><p>ECLI:DE:BVerfG:2026:rs20260901.2bvr128625</p>${"Official court decision text. ".repeat(40)}</main></html>`);
      Object.defineProperty(result, "url", { value: finalUrl });
      return result;
    }
    throw new Error(`unexpected fetch ${String(input)}`);
  };
  const result = await crawlNativeStageCandidate(candidate, store.bindings, { fetch: fetcher });
  assert.equal(result.canonicalUrl, finalUrl);
  assert.equal(result.candidate.url, finalUrl);
  assert.equal((result.candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified, true);
});

test("targeted staged crawl carries corrected Spanish official JSON metadata into normalize", async () => {
  const store = memoryBindings();
  const candidate = parseNativeSourceListing("es-tribunal-constitucional", `<a href="/HJ/es/Resolucion/Show/32117">Undated listing</a>`)[0];
  assert.ok(candidate);
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return response(robots);
    if (/\/(?:HJ\/)?Resolucion\/Api\/json\/32117$/.test(url)) {
      return response(JSON.stringify({
        TIPO_RESOLUCION: "SENTENCIA", NUMERO_RESOLUCION: 4, ANNO_RESOLUCION: 2026,
        FECHA_REGISTRO: "28/09/2026", RESOLUCIONES_FUNDAMENTOS: [{ TEXTO: "Official court judgment text. ".repeat(120) }],
      }), 200, "application/json");
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const result = await crawlNativeStageCandidate(candidate, store.bindings, { fetch: fetcher });
  assert.equal(result.fetched, true);
  assert.match(result.candidate.title, /SENTENCIA 4\/2026/);
  assert.equal(result.candidate.publishedAt, "2026-09-28T00:00:00.000Z");
  const collection = result.candidate.metadata.collection as Record<string, unknown>;
  assert.equal(collection.sourceUrlVerified, true);
  assert.equal(collection.sourceTextAvailable, true);
});

test("native range floors and Spain cap match collection policy", () => {
  assert.equal(effectiveNativeRangeDays("de-bverfg", 14), 60);
  assert.equal(effectiveNativeRangeDays("us-scotus", 7), 14);
  assert.equal(effectiveNativeRangeDays("fr-conseil-constitutionnel", 7), 14);
  assert.equal(effectiveNativeRangeDays("es-tribunal-constitucional", 14), 180);
  assert.equal(effectiveNativeRangeDays("es-tribunal-constitucional", 900), 730);
});

test("one synthetic collection request persists one pending case but DOES NOT automatically translate or publish", async () => {
  const source = "fr-conseil-constitutionnel";
  const data = fixture(source);
  const store = memoryBindings();
  const requested: string[] = [];
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => now.getTime() + tick++ * 10_000;
  try {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (url === data.listingUrl) return response(data.listing);
      if (url.endsWith(data.detailPath)) return response(data.detail);
      throw new Error(`unexpected mocked fetch ${url}`);
    };
    const requestId = "fake-collection-one-france-20260930";
    const run = await runNativeSourceCollection(source, store.bindings, {
      now, limit: 1, fetch: fetcher, idempotencyKey: requestId,
    });
    assert.deepEqual({discovered:run.discoveredCount,fetched:run.fetchedCount,inserted:run.insertedCount,failed:run.failedCount},
      {discovered:1,fetched:1,inserted:1,failed:0});
    assert.equal(run.outcome,"success");
    assert.equal(store.articles.size,1);
    assert.equal(store.blobs.size,1,"raw source must be persisted in R2 (mock)");
    const [article] = store.articles.values();
    assert.equal(article.status,"cleaned","collection stops at cleaned");
    assert.equal(article.translation_status,"pending","separate translation cron is still required");
    assert.equal(store.statements.some(x=>/INSERT INTO article_publications_p3|UPDATE articles SET status='summarized'/u.test(x.sql)),false,
      "crawler must not secretly publish or translate via an implicit write");
    const replay = await runNativeSourceCollection(source,store.bindings,{now,limit:1,fetch:fetcher,idempotencyKey:requestId});
    assert.equal(replay.replayed,true,"same fake request must be idempotent");
    assert.equal(store.articles.size,1);
    assert.ok(requested.every(x=>x.startsWith("https://www.conseil-constitutionnel.fr/")),"fake transport must stay on the simulated official domain");
  } finally { Date.now=originalNow; }
});

test("native collection keeps source-specific publication and review gates", async () => {
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(now.toISOString()) + tick++ * 10_000;
  try {
    for (const source of ["de-bverfg", "us-scotus", "fr-conseil-constitutionnel", "es-tribunal-constitucional"] as const) {
      const data = fixture(source);
      const store = memoryBindings();
      let browserCalls = 0;
      const fetcher: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/robots.txt")) return response(robots);
        if (source === "de-bverfg" && url === "https://www.bundesverfassungsgericht.de/") return response(data.listing);
        if (source === "fr-conseil-constitutionnel" && url === data.listingUrl) return response(data.listing, 403);
        if (url === data.listingUrl) return response(data.listing);
        if ("apiPath" in data && typeof data.apiPath === "string" && typeof data.api === "string" && url.endsWith(data.apiPath)) return response(data.api, 200, "application/json");
        if (url.endsWith(data.detailPath)) return response(data.detail);
        throw new Error(`unexpected fetch ${url}`);
      };
      const browserNavigate = async ({ url }: { url: string }) => {
        browserCalls += 1;
        return { html: data.listing, finalUrl: url, status: 200, headers: { "content-type": "text/html" } };
      };
      const result = await runNativeSourceCollection(source, store.bindings, {
        now,
        limit: 20,
        fetch: fetcher,
        browserNavigate,
        idempotencyKey: `m8:crawler-daily:${source}:2026-09-30T00:00:00.000Z`,
      });
      assert.equal(result.status, "completed", source);
      assert.equal(result.failedCount, 0, `${JSON.stringify(result)} ${JSON.stringify([...store.runs.values()])}`);
      assert.equal(store.articles.size, 1, source);
      assert.equal(store.runs.size, 1, source);
      assert.equal(store.candidates.size, 1, source);
      assert.equal(store.blobs.size, 1, source);
      const article = [...store.articles.values()][0];
      const metadata = JSON.parse(String(article.source_metadata)) as { collection: { publishable: boolean; sourceTextAvailable: boolean } };
      if (source === "us-scotus") {
        assert.equal(article.status, "metadata_only");
        assert.equal(article.review_state, "needs_triage");
        assert.equal(article.lifecycle_collection_state, "metadata_only");
        assert.equal(article.lifecycle_processing_state, "not_ready");
        assert.equal(article.lifecycle_review_state, "needs_review");
        assert.equal(metadata.collection.publishable, false);
        assert.equal(browserCalls, 0);
        assert.equal([...store.candidates.values()][0].status, "retrying");
      } else {
        assert.equal(article.status, "cleaned", source);
        assert.equal(article.lifecycle_collection_state, "source_text_ready", source);
        assert.equal(article.lifecycle_processing_state, "ready", source);
        assert.equal(metadata.collection.publishable, true, source);
        assert.equal(metadata.collection.sourceTextAvailable, true, source);
        assert.equal(browserCalls, source === "fr-conseil-constitutionnel" ? 1 : 0);
        assert.equal([...store.candidates.values()][0].status, "fetched", source);
      }
      assert.equal(typeof article.raw_text_blob_size, "string", "D1 bigint values use decimal text");
    }
  } finally {
    Date.now = originalNow;
  }
});

test("BVerfG SSR homepage discovers current official decisions without forbidden search or third-party fallback", async () => {
  const store = memoryBindings();
  const seen: string[] = [];
  const detail = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260923_2bvr168126.html?nn=68112";
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    seen.push(url);
    if (url.endsWith("/robots.txt")) return response("User-agent: *\nDisallow: /SiteGlobals/\nCrawl-delay: 30");
    if (url === "https://www.bundesverfassungsgericht.de/") {
      return response(`<html><main><a href="${detail}">2 BvR 1681/26, decision of 23 September 2026</a></main></html>`);
    }
    throw new Error(`unexpected navigation ${url}`);
  };
  const found = await discoverNativeStageCandidates("de-bverfg", store.bindings, {
    now: new Date("2026-10-13T12:00:00Z"), limit: 1, rangeDays: 60, fetch: fetcher,
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].url, detail);
  assert.equal(found[0].metadata.discoveryIndex, "official-listing");
  assert.equal((found[0].metadata.collection as Record<string, unknown>).sourceUrlVerified, false);
  assert.ok(seen.includes("https://www.bundesverfassungsgericht.de/"));
  assert.ok(seen.every((url) => !url.includes("/SiteGlobals/")));
  assert.ok(seen.every((url) => !url.includes("openlegaldata")));
});

test("BVerfG native discovery falls back to OpenLegalData candidates but fetches only official source text", async () => {
  const store = memoryBindings();
  const requested: string[] = [];
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(now.toISOString()) + tick++ * 10_000;
  try {
    const firstOfficialUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260917_2bvr170226.html";
    const officialUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260917_2bvr170226.html";
    const officialText = `ECLI:DE:BVerfG:2026:rs20260917.2bvr170226\n${"Verified official BVerfG decision text on constitutional rights. ".repeat(20)}`;
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (url === "https://www.bundesverfassungsgericht.de/") return response("<html><main>Legacy fixture has no homepage decision links</main></html>");
      if (url === "https://www.bundesverfassungsgericht.de/DE/Entscheidungen/entscheidungen_node.html") return response("<html><main>No decision links on landing page</main></html>");
      if (url.startsWith("https://de.openlegaldata.io/api/cases/")) return response(JSON.stringify({ next: null, results: [{ file_number: "2 BvR 1702/26", date: "2026-09-17", type: "Einstweilige Anordnung", ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226" }] }), 200, "application/json");
      if (url === firstOfficialUrl) return response("not published", 404);
      if (url === officialUrl) return response(`<html><main>${officialText}</main></html>`);
      throw new Error(`unexpected fetch ${url}`);
    };
    const result = await runNativeSourceCollection("de-bverfg", store.bindings, { now, limit: 20, fetch: fetcher, idempotencyKey: "m8:crawler-daily:bverfg-live-fallback" });
    assert.equal(result.discoveredCount, 1);
    assert.equal(result.fetchedCount, 1);
    assert.equal(result.failedCount, 0);
    assert.ok(requested.some((url) => url.startsWith("https://de.openlegaldata.io/api/cases/")));
    assert.ok(requested.includes(firstOfficialUrl));
    assert.ok(requested.includes(officialUrl));
    const article = [...store.articles.values()][0];
    assert.equal(article.canonical_url, officialUrl);
    const metadata = JSON.parse(String(article.source_metadata)) as { discoveryIndex?: string; collection: { sourceUrlVerified: boolean; publishable: boolean } };
    assert.equal(metadata.discoveryIndex, "openlegaldata");
    assert.equal(metadata.collection.sourceUrlVerified, true);
    assert.equal(metadata.collection.publishable, true);
  } finally {
    Date.now = originalNow;
  }
});

test("BVerfG unpublished official variants remain a bounded retry candidate instead of failing the source run", async () => {
  const store = memoryBindings();
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(now.toISOString()) + tick++ * 10_000;
  try {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (url === "https://www.bundesverfassungsgericht.de/") return response("<html><main>Legacy fixture has no homepage decision links</main></html>");
      if (url === "https://www.bundesverfassungsgericht.de/DE/Entscheidungen/entscheidungen_node.html") return response("<html><main>No decision links</main></html>");
      if (url.startsWith("https://de.openlegaldata.io/api/cases/")) return response(JSON.stringify({ next: null, results: [{ file_number: "2 BvR 1702/26", date: "2026-09-17", type: "Einstweilige Anordnung", ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226" }] }), 200, "application/json");
      if (/\/SharedDocs\/Entscheidungen\/DE\/2026\/09\/(?:rk|rs)20260917_2bvr170226\.html$/.test(url)) return response("not published", 404);
      throw new Error(`unexpected fetch ${url}`);
    };
    const result = await runNativeSourceCollection("de-bverfg", store.bindings, { now, limit: 20, fetch: fetcher, idempotencyKey: "m8:crawler-daily:bverfg-unpublished" });
    assert.equal(result.status, "completed");
    assert.equal(result.discoveredCount, 1);
    assert.equal(result.fetchedCount, 0);
    assert.equal(result.uncollectedCount, 1);
    assert.equal(result.failedCount, 0);
    assert.equal(result.outcome,"degraded","a successful Workflow envelope must not conceal an official-source 404");
    assert.equal(store.articles.size, 0);
    assert.equal([...store.candidates.values()][0].last_error_code, "BVERFG_OFFICIAL_VARIANTS_404");
  } finally {
    Date.now = originalNow;
  }
});

test("BVerfG transient official 5xx falls back to discovery and remains uncollected instead of failing the source run", async () => {
  const store = memoryBindings();
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(now.toISOString()) + tick++ * 10_000;
  try {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (url === "https://www.bundesverfassungsgericht.de/") return response("<html><main>Legacy fixture has no homepage decision links</main></html>");
      if (url === "https://www.bundesverfassungsgericht.de/DE/Entscheidungen/entscheidungen_node.html") {
        return response("temporary tls/origin failure", 525);
      }
      if (url.startsWith("https://de.openlegaldata.io/api/cases/")) {
        return response(JSON.stringify({
          next: null,
          results: [{
            file_number: "2 BvR 1702/26",
            date: "2026-09-17",
            type: "Einstweilige Anordnung",
            ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226",
          }],
        }), 200, "application/json");
      }
      if (/\/SharedDocs\/Entscheidungen\/DE\/2026\/09\/(?:rk|rs)20260917_2bvr170226\.html$/.test(url)) {
        return response("temporary tls/origin failure", 525);
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    const result = await runNativeSourceCollection("de-bverfg", store.bindings, {
      now,
      limit: 20,
      fetch: fetcher,
      idempotencyKey: "m8:crawler-daily:bverfg-transient-525",
    });
    assert.equal(result.status, "completed");
    assert.equal(result.discoveredCount, 1);
    assert.equal(result.fetchedCount, 0);
    assert.equal(result.uncollectedCount, 1);
    assert.equal(result.failedCount, 0);
    assert.equal(store.articles.size, 0);
    assert.equal([...store.candidates.values()][0].last_error_code, "BVERFG_OFFICIAL_TRANSIENT_5XX");
  } finally {
    Date.now = originalNow;
  }
});

test("BVerfG OpenLegalData 429 records degraded discovery without failing the daily source step", async () => {
  const store = memoryBindings();
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(now.toISOString()) + tick++ * 10_000;
  try {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (url === "https://www.bundesverfassungsgericht.de/") return response("<html><main>Legacy fixture has no homepage decision links</main></html>");
      if (url === "https://www.bundesverfassungsgericht.de/DE/Entscheidungen/entscheidungen_node.html") {
        return response("temporary tls/origin failure", 525);
      }
      if (url.startsWith("https://de.openlegaldata.io/api/cases/")) {
        return response("rate limited", 429, "application/json");
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    const result = await runNativeSourceCollection("de-bverfg", store.bindings, {
      now,
      limit: 20,
      fetch: fetcher,
      idempotencyKey: "m8:crawler-daily:bverfg-discovery-429",
    });
    assert.equal(result.status, "completed");
    assert.equal(result.discoveredCount, 0);
    assert.equal(result.fetchedCount, 0);
    assert.equal(result.uncollectedCount, 0);
    assert.equal(result.failedCount, 0);
    const run = [...store.runs.values()][0];
    assert.equal(run.error_message, "BVERFG_DISCOVERY_RATE_LIMITED_429");
    const metadata = JSON.parse(String(run.metadata)) as { outcome?: string; discoveryUnavailableCode?: string | null };
    assert.equal(metadata.outcome, "degraded");
    assert.equal(metadata.discoveryUnavailableCode, "BVERFG_DISCOVERY_RATE_LIMITED_429");
  } finally {
    Date.now = originalNow;
  }
});

test("Spain native discovery probes official JSON ids after the D1 HJ tail and stops after three empty ids", async () => {
  const store = memoryBindings();
  const requestedIds: number[] = [];
  const browserIds: number[] = [];
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(now.toISOString()) + tick++ * 10_000;
  const substantive = "Texto oficial de la resolución constitucional. ".repeat(60);
  try {
    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (url === "https://hj.tribunalconstitucional.es/HJ/es/Busqueda/Index") return response("<html><main>search shell without result links</main></html>");
      const idMatch = url.match(/\/(?:HJ\/)?Resolucion\/Api\/json\/(\d+)$/);
      if (idMatch) {
        const id = Number(idMatch[1]);
        requestedIds.push(id);
        if (id === 32141 && url.includes("/HJ/Resolucion/")) throw new TypeError("simulated Worker fetch transport failure");
        if (id === 32141) return response(JSON.stringify({ TIPO_RESOLUCION: "SENTENCIA", NUMERO_RESOLUCION: 61, ANNO_RESOLUCION: 2026, FECHA_REGISTRO: "29/09/2026", RESOLUCIONES_FUNDAMENTOS: [{ TEXTO: substantive }] }), 200, "application/json");
        if (id === 32142) return response(JSON.stringify({ TIPO_RESOLUCION: "SENTENCIA", NUMERO_RESOLUCION: id - 32080, ANNO_RESOLUCION: 2026, FECHA_REGISTRO: "30/09/2026", RESOLUCIONES_FUNDAMENTOS: [{ TEXTO: substantive }] }), 200, "application/json");
        return response("{}", 404, "application/json");
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    const browserNavigate = async ({ url }: { url: string }) => {
      const id = Number(url.match(/\/(?:HJ\/)?Resolucion\/Api\/json\/(\d+)$/)?.[1] ?? 0);
      browserIds.push(id);
      return { html: "<html><body></body></html>", finalUrl: url, status: 404, headers: { "content-type": "text/html" } };
    };
    const result = await runNativeSourceCollection("es-tribunal-constitucional", store.bindings, { now, limit: 20, fetch: fetcher, browserNavigate, idempotencyKey: "m8:crawler-daily:spain-tail" });
    assert.equal(result.discoveredCount, 2);
    assert.equal(result.fetchedCount, 2);
    assert.equal(result.failedCount, 0);
    assert.deepEqual([...new Set(requestedIds)].slice(0, 5), [32141, 32142, 32143, 32144, 32145]);
    assert.ok(browserIds.includes(32141), "the first official API path can fall back through Browser Rendering before the alternate API path succeeds");
    assert.equal(store.articles.size, 2);
    for (const article of store.articles.values()) {
      const metadata = JSON.parse(String(article.source_metadata)) as { collection: { publishable: boolean; sourceTextAvailable: boolean } };
      assert.equal(metadata.collection.publishable, true);
      assert.equal(metadata.collection.sourceTextAvailable, true);
    }
  } finally {
    Date.now = originalNow;
  }
});

test("Spain combines the authenticated official search with a newer HJ tail even when search is non-empty", async () => {
  const store = memoryBindings();
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => Date.parse(now.toISOString()) + tick++ * 10_000;
  const token = "csrf-test-token";
  try {
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) return response(robots);
      if (url.endsWith("/HJ/es/Busqueda/Index")) return new Response(`<input name="__RequestVerificationToken" type="hidden" value="${token}" />`, { status: 200, headers: { "content-type": "text/html", "set-cookie": "ASP.NET_SessionId=session-test; Path=/; HttpOnly" } });
      if (url.endsWith("/HJ/es/Busqueda/BuscarAjax")) {
        assert.equal(init?.method, "POST");
        const headers = new Headers(init?.headers);
        assert.match(headers.get("cookie") ?? "", /ASP\.NET_SessionId=session-test/);
        assert.match(String(init?.body ?? ""), new RegExp(`__RequestVerificationToken=${token}`));
        return response('{"success":"1"}', 200, "application/json");
      }
      if (url.endsWith("/HJ/es/Resolucion/List?page=1")) return response('<a href="/HJ/es/Resolucion/Show/32141">SENTENCIA 62/2026</a>');
      if (url.endsWith("/HJ/es/Resolucion/List?page=2")) return response("<html></html>");
      if (/\/(?:HJ\/)?Resolucion\/Api\/json\/32141$/.test(url)) return response(JSON.stringify({ TIPO_RESOLUCION: "SENTENCIA", NUMERO_RESOLUCION: 62, ANNO_RESOLUCION: 2026, FECHA_REGISTRO: "22/09/2026 0:00:00", CONTENIDO_IRRELEVANTE_PARA_INTERNET: false, AVISO: "Este auto no incorpora doctrina constitucional." }), 200, "application/json");
      if (/\/(?:HJ\/)?Resolucion\/Api\/json\/32142$/.test(url)) return response(JSON.stringify({ TIPO_RESOLUCION: "SENTENCIA", NUMERO_RESOLUCION: 64, ANNO_RESOLUCION: 2026, FECHA_REGISTRO: "23/09/2026 0:00:00", RESOLUCIONES_FUNDAMENTOS: [{ TEXTO: "Official Spanish decision with verified rights analysis. ".repeat(65) }] }), 200, "application/json");
      if (url.includes("/Busqueda/BuscarAjax")) return response('{"success":"0","message":"No se han encontrado resultados"}', 200, "application/json");
      throw new Error(`unexpected fetch ${url}`);
    };
    const result = await runNativeSourceCollection("es-tribunal-constitucional", store.bindings, { now, limit: 20, fetch: fetcher, idempotencyKey: "m8:crawler-daily:spain-search-session" });
    assert.equal(result.status, "completed");
    assert.equal(result.discoveredCount, 2, "newer HJ API ids must not be starved by nonempty older search results");
    assert.equal(result.failedCount, 0);
    assert.equal(store.articles.size, 2);
    const captured = [...store.articles.values()].map((article) => JSON.parse(String(article.source_metadata)) as { discoveryIndex?: string; hjId?: string });
    assert.deepEqual(captured.map((item) => item.hjId).sort(), ["32141", "32142"]);
    assert.ok(store.articles.has("https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32142"));
    assert.ok(store.statements.some((statement) => statement.sql.includes("INSERT INTO articles") && statement.values.some((value) => value === "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32142")));
  } finally {
    Date.now = originalNow;
  }
});

function bverfgTrackedRow(input: {
  url: string;
  status?: string;
  attemptCount?: number;
  lastAttemptAt?: string | null;
  lastErrorCode?: string | null;
}) {
  return {
    source_key: "de-bverfg",
    url: input.url,
    status: input.status ?? "retrying",
    attempt_count: input.attemptCount ?? 1,
    last_attempt_at: input.lastAttemptAt ?? null,
    last_error_code: input.lastErrorCode ?? null,
  };
}

function bverfgCandidateFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    sourceKey: "de-bverfg" as const,
    url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260917_2bvr170226.html",
    title: "BVerfG decision",
    publishedAt: "2026-09-17T00:00:00.000Z",
    contentType: "decision" as const,
    metadata: { discoveryIndex: "official-listing", collection: {} },
    ...overrides,
  };
}

test("BVerfG discovery selection defers a cooldown 404 head and chooses the next eligible candidate for limit 1", () => {
  const head = bverfgCandidateFixture();
  const second = bverfgCandidateFixture({ url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260916_2bvr160226.html" });
  const tracked = new Map([[
    head.url,
    { url: head.url, status: "retrying", attemptCount: 1, lastAttemptAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(), lastErrorCode: "BVERFG_OFFICIAL_VARIANTS_404" },
  ]]);
  const selection = selectBverfgDiscoveryCandidates([head, second], tracked, 1, now);
  assert.deepEqual(selection.selected.map((item) => item.url), [second.url]);
  assert.equal(selection.deferred, 1);
  assert.equal(selection.alreadyFetched, 0);
});

test("BVerfG discovery selection defers all cooldown candidates with an honest empty selection", () => {
  const head = bverfgCandidateFixture();
  const second = bverfgCandidateFixture({ url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260916_2bvr160226.html" });
  const tracked = new Map([head, second].map((candidate) => [candidate.url, {
    url: candidate.url, status: "retrying", attemptCount: 1,
    lastAttemptAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(), lastErrorCode: "BVERFG_OFFICIAL_VARIANTS_404",
  }]));
  const selection = selectBverfgDiscoveryCandidates([head, second], tracked, 1, now);
  assert.equal(selection.selected.length, 0);
  assert.equal(selection.deferred, 2);
});

test("BVerfG discovery selection re-eligible once the retry backoff window has expired", () => {
  const head = bverfgCandidateFixture();
  const second = bverfgCandidateFixture({ url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260916_2bvr160226.html" });
  const tracked = new Map([[
    head.url,
    { url: head.url, status: "retrying", attemptCount: 1, lastAttemptAt: new Date(now.getTime() - 7 * 60 * 60 * 1000).toISOString(), lastErrorCode: "BVERFG_OFFICIAL_VARIANTS_404" },
  ]]);
  const selection = selectBverfgDiscoveryCandidates([head, second], tracked, 1, now);
  assert.deepEqual(selection.selected.map((item) => item.url), [head.url], "a due candidate is preferred over a never-seen one");
  assert.equal(selection.deferred, 0);
});

test("BVerfG discovery selection never lets already-fetched candidates starve new or due candidates", () => {
  const fetched = bverfgCandidateFixture();
  const fresh = bverfgCandidateFixture({ url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260916_2bvr160226.html" });
  const tracked = new Map([[fetched.url, { url: fetched.url, status: "fetched", attemptCount: 1, lastAttemptAt: null, lastErrorCode: null }]]);
  const selection = selectBverfgDiscoveryCandidates([fetched, fresh], tracked, 1, now);
  assert.deepEqual(selection.selected.map((item) => item.url), [fresh.url]);
  assert.equal(selection.alreadyFetched, 1);
});

test("BVerfG inferred joined-case and unavailable-reasons URLs stay excluded without suppressing actual official discovery", () => {
  const alias = bverfgCandidateFixture({metadata:{discoveryIndex:"openlegaldata",collection:{}}});
  const fresh = bverfgCandidateFixture({url:"https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260916_2bvr160226.html"});
  for(const code of ["BVERFG_JOINED_CASE_CANONICAL_OWNER","BVERFG_REASONS_SEPARATELY_TRANSMITTED"]) {
    const tracked = new Map([[alias.url,{url:alias.url,status:"ignored",attemptCount:24,lastAttemptAt:null,lastErrorCode:code}]]);
    assert.deepEqual(selectBverfgDiscoveryCandidates([alias,fresh],tracked,1,now).selected.map(x=>x.url),[fresh.url]);
    const official = {...alias,metadata:{discoveryIndex:"official-listing",collection:{}}};
    assert.deepEqual(selectBverfgDiscoveryCandidates([official],tracked,1,now).selected.map(x=>x.url),[alias.url]);
  }
  const unrelated = new Map([[alias.url,{url:alias.url,status:"ignored",attemptCount:1,lastErrorCode:"other"}]]);
  assert.equal(selectBverfgDiscoveryCandidates([alias],unrelated,1,now).selected.length,1);
});

test("BVerfG discovery selection is bounded and deterministic", () => {
  const candidates = Array.from({ length: 5 }, (_, index) => bverfgCandidateFixture({
    url: `https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs202609${String(10 + index).padStart(2, "0")}_2bvr${String(100 + index).padStart(4, "0")}26.html`,
  }));
  const first = selectBverfgDiscoveryCandidates(candidates, new Map(), 2, now);
  const second = selectBverfgDiscoveryCandidates(candidates, new Map(), 2, now);
  assert.equal(first.selected.length, 2);
  assert.deepEqual(first.selected.map((item) => item.url), second.selected.map((item) => item.url));
  assert.deepEqual(first.selected.map((item) => item.url), candidates.slice(0, 2).map((item) => item.url));
});

function bverfgOpenLegalDataFetcher(specs: Array<{ ecli: string; html?: string }>, log?: string[]): typeof fetch {
  const detailFor = (officialUrl: string) => {
    for (const spec of specs) {
      if (!spec.html) continue;
      const match = spec.ecli.match(/^ECLI:DE:BVerfG:(20\d{2}):([a-z]{2})(20\d{2})(\d{2})(\d{2})\.([a-z0-9]+)$/i);
      if (!match) continue;
      const [, , prefix, year, month, day, casePart] = match;
      const prefixes = prefix.toLowerCase() === "rk" || prefix.toLowerCase() === "rs" ? ["rk", "rs"] : [prefix.toLowerCase()];
      if (prefixes.some((variant) => officialUrl === `https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/${year}/${month}/${variant}${year}${month}${day}_${casePart.toLowerCase()}.html`)) {
        return spec.html;
      }
    }
    return null;
  };
  return async (input) => {
    const url = String(input);
    log?.push(url);
    if (url.endsWith("/robots.txt")) return response(robots);
    if (url === "https://www.bundesverfassungsgericht.de/") return response("<html><main>Legacy fixture has no homepage decision links</main></html>");
    if (url === "https://www.bundesverfassungsgericht.de/DE/Entscheidungen/entscheidungen_node.html") return response("<html><main>No decision links on landing page</main></html>");
    if (url.startsWith("https://de.openlegaldata.io/api/cases/")) {
      const results = specs.map((spec) => {
        const match = spec.ecli.match(/^ECLI:DE:BVerfG:(20\d{2}):([a-z]{2})(20\d{2})(\d{2})(\d{2})\.([a-z0-9]+)$/i);
        return { file_number: `2 BvR ${match?.[6]?.replace(/\D/g, "") || "0"}/26`, date: `${match?.[3]}-${match?.[4]}-${match?.[5]}`, type: "Beschluss", ecli: spec.ecli };
      });
      return response(JSON.stringify({ next: null, results }), 200, "application/json");
    }
    const html = detailFor(url);
    if (html) return response(html);
    if (/\/SharedDocs\/Entscheidungen\/DE\/2026\/09\/(?:rk|rs)\d{8}_[a-z0-9]+\.html$/.test(url)) return response("not published", 404);
    throw new Error(`unexpected fetch ${url}`);
  };
}

test("BVerfG daily run skips a cooldown 404 head candidate and fetches the next eligible official decision", async () => {
  const store = memoryBindings();
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => now.getTime() + tick++ * 10_000;
  try {
    const headOfficial = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260917_2bvr170226.html";
    const secondVerified = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rs20260916_2bvr160226.html";
    store.tracked.set(headOfficial, bverfgTrackedRow({ url: headOfficial, lastAttemptAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(), lastErrorCode: "BVERFG_OFFICIAL_VARIANTS_404" }));
    const log: string[] = [];
    const fetcher = bverfgOpenLegalDataFetcher([
      { ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226", html: `<html><main><p>ECLI:DE:BVerfG:2026:rs20260917.2bvr170226</p>${"Verified official head decision text. ".repeat(20)}</main></html>` },
      { ecli: "ECLI:DE:BVerfG:2026:rs20260916.2bvr160226", html: `<html><main><p>ECLI:DE:BVerfG:2026:rs20260916.2bvr160226</p>${"Verified official second decision text. ".repeat(20)}</main></html>` },
    ], log);
    const result = await runNativeSourceCollection("de-bverfg", store.bindings, { now, limit: 1, fetch: fetcher, idempotencyKey: "m8:crawler-daily:bverfg-cooldown-skip" });
    assert.equal(result.discoveredCount, 1);
    assert.equal(result.fetchedCount, 1);
    assert.equal(result.failedCount, 0);
    assert.ok(!log.some((url) => url.startsWith("https://www.bundesverfassungsgericht.de/SharedDocs/") && url.includes("20260917_2bvr170226")), "the deferred 404 head detail must never be probed");
    assert.ok(log.some((url) => url === secondVerified || url.includes("20260916_2bvr160226")), "the next eligible official decision is fetched");
    const run = [...store.runs.values()][0];
    const metadata = JSON.parse(String(run.metadata)) as { bverfgDiscovery?: { deferredCooldown: number; alreadyFetched: number } };
    assert.equal(metadata.bverfgDiscovery?.deferredCooldown, 1);
    assert.equal(metadata.bverfgDiscovery?.alreadyFetched, 0);
  } finally {
    Date.now = originalNow;
  }
});

test("BVerfG daily run reports an honest deferred-only outcome without any official detail fetch", async () => {
  const store = memoryBindings();
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => now.getTime() + tick++ * 10_000;
  try {
    const headOfficial = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260917_2bvr170226.html";
    const secondOfficial = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260916_2bvr160226.html";
    for (const url of [headOfficial, secondOfficial]) {
      store.tracked.set(url, bverfgTrackedRow({ url, lastAttemptAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(), lastErrorCode: "BVERFG_OFFICIAL_VARIANTS_404" }));
    }
    const log: string[] = [];
    const fetcher = bverfgOpenLegalDataFetcher([
      { ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226" },
      { ecli: "ECLI:DE:BVerfG:2026:rk20260916.2bvr160226" },
    ], log);
    const result = await runNativeSourceCollection("de-bverfg", store.bindings, { now, limit: 1, fetch: fetcher, idempotencyKey: "m8:crawler-daily:bverfg-all-deferred" });
    assert.equal(result.discoveredCount, 0);
    assert.equal(result.fetchedCount, 0);
    assert.equal(result.uncollectedCount, 0);
    assert.equal(result.failedCount, 0);
    assert.ok(!log.some((url) => /\/SharedDocs\/Entscheidungen\//.test(url)), "no official detail probe may occur when every candidate is deferred");
    assert.equal(result.outcome, "degraded");
    assert.equal(result.discoveryUnavailableCode, "BVERFG_CANDIDATES_DEFERRED_BACKOFF");
    const run = [...store.runs.values()][0];
    const metadata = JSON.parse(String(run.metadata)) as { bverfgDiscovery?: { deferredCooldown: number }; outcome?: string; discoveryUnavailableCode?: string };
    assert.equal(metadata.bverfgDiscovery?.deferredCooldown, 2);
    assert.equal(metadata.outcome, "degraded");
    assert.equal(metadata.discoveryUnavailableCode, "BVERFG_CANDIDATES_DEFERRED_BACKOFF");
  } finally {
    Date.now = originalNow;
  }
});

test("BVerfG daily run does not let already-fetched candidates starve new official decisions", async () => {
  const store = memoryBindings();
  const originalNow = Date.now;
  let tick = 0;
  Date.now = () => now.getTime() + tick++ * 10_000;
  try {
    const fetchedOfficial = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260917_2bvr170226.html";
    store.tracked.set(fetchedOfficial, bverfgTrackedRow({ url: fetchedOfficial, status: "fetched", lastAttemptAt: null, lastErrorCode: null }));
    const log: string[] = [];
    const fetcher = bverfgOpenLegalDataFetcher([
      { ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226" },
      { ecli: "ECLI:DE:BVerfG:2026:rs20260916.2bvr160226", html: `<html><main><p>ECLI:DE:BVerfG:2026:rs20260916.2bvr160226</p>${"Verified official decision text. ".repeat(20)}</main></html>` },
    ], log);
    const result = await runNativeSourceCollection("de-bverfg", store.bindings, { now, limit: 1, fetch: fetcher, idempotencyKey: "m8:crawler-daily:bverfg-fetched-no-starve" });
    assert.equal(result.discoveredCount, 1);
    assert.equal(result.fetchedCount, 1);
    assert.ok(log.some((url) => url.includes("20260916_2bvr160226")), "the new official decision is fetched");
    const run = [...store.runs.values()][0];
    const metadata = JSON.parse(String(run.metadata)) as { bverfgDiscovery?: { alreadyFetched: number } };
    assert.equal(metadata.bverfgDiscovery?.alreadyFetched, 1);
  } finally {
    Date.now = originalNow;
  }
});

test("BVerfG staged discovery shares the same D1-aware selection as the M8 daily run", async () => {
  const store = memoryBindings();
  const headOfficial = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260917_2bvr170226.html";
  store.tracked.set(headOfficial, bverfgTrackedRow({ url: headOfficial, lastAttemptAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(), lastErrorCode: "BVERFG_OFFICIAL_VARIANTS_404" }));
  const log: string[] = [];
  const fetcher = bverfgOpenLegalDataFetcher([
    { ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226" },
    { ecli: "ECLI:DE:BVerfG:2026:rs20260916.2bvr160226", html: "<html></html>" },
  ], log);
  const candidates = await discoverNativeStageCandidates("de-bverfg", store.bindings, { now, limit: 1, fetch: fetcher });
  assert.equal(candidates.length, 1);
  assert.ok(candidates[0].url.includes("20260916_2bvr160226"), "the staged discovery excludes the deferred head just like the daily run");
});

test("BVerfG M8 and staged discovery fail closed when durable candidate state cannot be read", async () => {
  const specs = [{ ecli: "ECLI:DE:BVerfG:2026:rk20260917.2bvr170226" }];
  for (const mode of ["m8", "staged"] as const) {
    const store = memoryBindings([], { failBverfgLookup: true });
    const requests: string[] = [];
    const fetcher = bverfgOpenLegalDataFetcher(specs, requests);
    await assert.rejects(
      mode === "m8"
        ? runNativeSourceCollection("de-bverfg", store.bindings, { now, limit: 1, fetch: fetcher, idempotencyKey: "m8:bverfg-d1-fail-closed" })
        : discoverNativeStageCandidates("de-bverfg", store.bindings, { now, limit: 1, fetch: fetcher }),
      /crawler\.bverfg_candidate_state_unavailable/,
    );
    assert.ok(!requests.some((url) => /\/SharedDocs\/Entscheidungen\//.test(url)), `${mode}: must not fetch official article when D1 is unavailable`);
    assert.equal(store.articles.size, 0);
  }
});

test("BVerfG official decision discovery accepts extensionless and .html links and rejects a zero-link/JS-only page", () => {
  const listing = [
    `<a href="/SharedDocs/Entscheidungen/DE/2026/05/rs20260521_2bvr109622">extensionless official decision</a>`,
    `<a href="/SharedDocs/Entscheidungen/DE/2026/09/rs20260920_2bvr123426.html">extension official decision</a>`,
    `<a href="https://evil.example/SharedDocs/Entscheidungen/DE/2026/09/rs20260920_2bvr123426.html">spoofed external host</a>`,
    `<a href="/DE/Entscheidungen/entscheidungen_node.html">generic listing shell (no decision)</a>`,
  ].join("");
  const candidates = parseNativeSourceListing("de-bverfg", listing);
  assert.deepEqual(candidates.map((candidate) => new URL(candidate.url).pathname), [
    "/SharedDocs/Entscheidungen/DE/2026/05/rs20260521_2bvr109622",
    "/SharedDocs/Entscheidungen/DE/2026/09/rs20260920_2bvr123426.html",
  ]);
  assert.ok(candidates.every((candidate) => candidate.sourceKey === "de-bverfg"));
  // Fail closed: mere discovery on the official listing must never advertise the
  // URL as verified. Only the crawl stage's exact-ECLI fetch may set it true.
  assert.ok(candidates.every((candidate) => (candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified === false));
  // The official generic decisions_node.html and a JS-only search shell expose no
  // static decision links: discovery must yield an honest empty set, not a guess.
  assert.deepEqual(parseNativeSourceListing("de-bverfg", "<html><main>search form only, zero links</main></html>"), []);
});

test("BVerfG extensionless official URL is verified, including a query-suffixed final URL", async () => {
  const store = memoryBindings();
  const requestedUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/05/rs20260521_2bvr109622";
  const finalUrl = `${requestedUrl}?nn=68112`;
  const candidate = {
    sourceKey: "de-bverfg" as const,
    url: requestedUrl,
    title: "BVerfG 2 BvR 1096/22",
    contentType: "decision" as const,
    metadata: { discoveryIndex: "official-listing", collection: { sourceUrlVerified: false, sourceTextAvailable: false, publishable: false } },
  };
  const fetcher: typeof fetch = async (input) => {
    if (String(input).endsWith("/robots.txt")) return response(robots);
    if (String(input) === requestedUrl) {
      const result = response(`<html><main><p>ECLI:DE:BVerfG:2026:rs20260521.2bvr109622</p>${"Official extensionless decision text on constitutional rights. ".repeat(20)}</main></html>`);
      Object.defineProperty(result, "url", { value: finalUrl });
      return result;
    }
    throw new Error(`unexpected fetch ${String(input)}`);
  };
  const result = await crawlNativeStageCandidate(candidate, store.bindings, { fetch: fetcher });
  assert.equal(result.fetched, true);
  assert.equal((result.candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified, true);
  assert.equal(result.candidate.metadata.ecli, "ECLI:DE:BVerfG:2026:rs20260521.2bvr109622");
  assert.equal(result.candidate.metadata.officialIdentityVerification, "bverfg-ecli-exact-v1");
  assert.equal(result.candidate.publishedAt, "2026-05-21T00:00:00.000Z");
});

test("BVerfG extensionless official URL rejects a mismatched body ECLI and a mismatched final URL identity", async () => {
  const requestedUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/05/rs20260521_2bvr109622";
  const candidate = {
    sourceKey: "de-bverfg" as const,
    url: requestedUrl,
    title: "BVerfG 2 BvR 1096/22",
    contentType: "decision" as const,
    metadata: { discoveryIndex: "official-listing", collection: { sourceUrlVerified: false, sourceTextAvailable: false, publishable: false } },
  };
  const bodyMismatch: typeof fetch = async (input) => {
    if (String(input).endsWith("/robots.txt")) return response(robots);
    if (String(input) === requestedUrl) return response(`<html><main><p>ECLI:DE:BVerfG:2026:rs20260521.2bvr999922</p>${"Wrong decision body. ".repeat(40)}</main></html>`);
    throw new Error(`unexpected fetch ${String(input)}`);
  };
  await assert.rejects(
    crawlNativeStageCandidate(candidate, memoryBindings().bindings, { fetch: bodyMismatch }),
    /crawler\.bverfg_official_identity_mismatch/,
  );
  const urlMismatch: typeof fetch = async (input) => {
    if (String(input).endsWith("/robots.txt")) return response(robots);
    if (String(input) === requestedUrl) {
      const result = response(`<html><main><p>ECLI:DE:BVerfG:2026:rs20260521.2bvr109699</p>${"Redirected decision body. ".repeat(40)}</main></html>`);
      Object.defineProperty(result, "url", { value: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/05/rs20260521_2bvr109699" });
      return result;
    }
    throw new Error(`unexpected fetch ${String(input)}`);
  };
  await assert.rejects(
    crawlNativeStageCandidate(candidate, memoryBindings().bindings, { fetch: urlMismatch }),
    /crawler\.bverfg_official_identity_mismatch/,
  );
});

test("BVerfG official crawl rejects an unavailable official decision page without fabricating a fetch", async () => {
  const candidate = {
    sourceKey: "de-bverfg" as const,
    url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/05/rs20260521_2bvr109622",
    title: "BVerfG unavailable",
    contentType: "decision" as const,
    metadata: { discoveryIndex: "official-listing", collection: { sourceUrlVerified: false, sourceTextAvailable: false, publishable: false } },
  };
  for (const [status, expected] of [[404, /crawler\.http_404/], [403, /crawler\.browser_navigation_unavailable/]] as const) {
    const store = memoryBindings();
    const fetcher: typeof fetch = async (input) => String(input).endsWith("/robots.txt") ? response(robots) : response("unavailable", status);
    await assert.rejects(crawlNativeStageCandidate(candidate, store.bindings, { fetch: fetcher }), expected, `status ${status}`);
    assert.equal(store.articles.size, 0);
    assert.equal((candidate.metadata.collection as Record<string, unknown>).sourceUrlVerified, false);
  }
});
