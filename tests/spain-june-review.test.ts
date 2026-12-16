import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import june from "../docs/operations/worldcons-spain-june-review-20261216.json";
import { captureJune, juneReviews } from "../scripts/compile-spain-june-review";
import { publishSpainRemainingCorrectionInD1 } from "@/lib/cloudflare/core-write/authority";
import { spainSnapshotTables, type SpainSnapshot, type SpainSnapshotRow } from "@/lib/cloudflare/core-write/spain-remaining-snapshots";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { spainRemainingTarget, verifySpainRemainingVersion } from "@/lib/ingest/spain-remaining-manifest";
import { juneSummaryReview } from "@/lib/ingest/spain-remaining-review";
import { select } from "../scripts/audit-germany-published-sources";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { SqliteD1 } from "./helpers/e2e-core-fixture";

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

function localVerificationOptions(f: {core: SqliteD1; search: SqliteD1; id: string}) {
  const apiBaseUrl = "https://fixture.example/api";
  return {
    apiBaseUrl, deploymentRef: "fixture:spain-remaining-review",
    fetch: (async url => handleWorldconsSearchRequest(new Request(String(url)), {
      ENVIRONMENT: "test", PUBLIC_BASE_URL: apiBaseUrl,
    }, { coreBinding: f.core, searchBinding: f.search })) as typeof fetch,
  };
}

async function verifyLocally(f: {core: SqliteD1; search: SqliteD1; id: string}, outboxId: string) {
  const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId };
  const projected = await consumeSearchRepair(f.core, f.search, message);
  assert.equal(projected.status, "awaiting_verification", JSON.stringify(projected));
  const result = await verifySearchRepair(f.core, f.search, message, localVerificationOptions(f));
  assert.equal(result.status, "completed_verified", JSON.stringify(result));
  assert.equal(f.search.rows("search_documents").filter(row => row.article_id === f.id).length, 1);
  assert.equal(f.search.rows("search_fts").filter(row => row.article_id === f.id).length, 1);
}

test("only the two pinned June orders and their exact ledger can be selected",async()=>{
  assert.equal(await sha256Canonical(june.entries),june.ledgerHash);
  assert.equal(june.entries.length,2);
  for(const row of juneReviews) {
    assert.equal(await spainRemainingTarget(row.id,"0".repeat(64)),null);
    const target=await spainRemainingTarget(row.id,june.ledgerHash);
    assert.equal(target?.evidence.hj,row.hj);
    assert.equal(target?.evidence.versionId,row.versionId);
    assert.equal(target?.evidence.reviewHash,await sha256Canonical(row));
    assert.equal(target?.draft.koreanTitle,row.draft.koreanTitle);
  }
  assert.equal(await spainRemainingTarget("1d16aaba-01d8-4be9-a6d1-638a1b974d49",june.ledgerHash),null);
});

test("the earlier processing decision cannot be reused for a different article, revision or review",()=>{
  const {id,hj,versionId}=juneReviews[0];
  const review={decision:"approved_for_summary",previousStatus:"cleaned",reviewedAt:"2026-07-15T00:40:15.395Z"};
  const row={id,lifecycle_review_state:"approved_for_processing",lifecycle_revision:4,
    source_metadata:JSON.stringify({review,reviewHistory:[review]})};
  assert.ok(juneSummaryReview(row,hj,versionId));
  for(const modified of [{id:juneReviews[1].id},{lifecycle_revision:5},{lifecycle_review_state:"approved"},
    {source_metadata:JSON.stringify({review,reviewHistory:[]})},
    {source_metadata:JSON.stringify({review,reviewHistory:[{...review,decision:"rejected"}]})}])
    assert.equal(juneSummaryReview({...row,...modified},hj,versionId),false);
  assert.equal(juneSummaryReview(row,hj,juneReviews[1].versionId),false);
});

// A separate read-only check remains usable once the preflight snapshots
// have been superseded. Validate the immutable parent as well as the live API.
for(const row of juneReviews) test("verified June release "+row.hj,
  { skip: !process.env.WORLDCONS_TEST_JUNE_RELEASE },async()=>{
  const target=await spainRemainingTarget(row.id,june.ledgerHash);
  assert.ok(target);
  const versions=await select<SpainSnapshotRow>(`SELECT v.* FROM article_content_versions_p3 v
    JOIN article_publications_p3 p ON p.article_id=v.article_id AND p.state='published'
    JOIN articles a ON a.id=p.article_id
    JOIN e2e_generation_heads_v1 h ON h.article_id=p.article_id
    JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.expected_version_id=p.version_id
    JOIN e2e_approval_evidence_v1 proof ON proof.approval_key=g.approval_key AND proof.article_id=a.id
    JOIN e2e_verification_evidence_v1 e ON e.generation_id=g.generation_id AND e.result='completed_verified'
    WHERE v.article_id='${row.id}' AND v.id IN (p.version_id,'${row.versionId}')
      AND p.revision=3 AND (v.id<>p.version_id OR (a.summary_json=v.summary_json AND a.cleaned_text=v.cleaned_text))
    ORDER BY CAST(v.revision AS INTEGER)`);
  assert.equal(versions.length,2);
  const [archive,version]=versions;
  assert.equal(archive.id,row.versionId);
  assert.ok(await verifySpainRemainingVersion(target,version,archive));
  assert.equal(await verifySpainRemainingVersion(target,version,{...archive,cleaned_text:"changed"}),null);
  assert.equal(await verifySpainRemainingVersion(target,{...version,summary_json:archive.summary_json},archive),null);
  const response=await fetch("https://worldcons.cclib.workers.dev/api/articles/"+encodeURIComponent(String(version.slug)),
    {redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000)});
  assert.equal(response.status,200);
  const item=await response.json() as {id:string;koreanTitle:string;summaryJson:unknown;originalPublishedAt:string};
  assert.equal(item.id,row.id);
  assert.equal(item.koreanTitle,row.draft.koreanTitle);
  assert.equal(item.originalPublishedAt,target.evidence.source.identity.date);
  const summary=typeof item.summaryJson==="string" ? JSON.parse(item.summaryJson) : item.summaryJson;
  assert.equal(await sha256Canonical(summary),target.evidence.correctedSummaryHash);
});

// Read the official and pre-publication snapshots only on explicit request.
// All writes, including the forced rollback and replays, are local SQLite.
for(const row of juneReviews) test("preflight June order "+row.hj,
  { skip: !process.env.WORLDCONS_TEST_JUNE_REMOTE },async t=>{
  const {entry,snap,alias,official}=await captureJune(row);
  const id=row.id;
  const target=await spainRemainingTarget(id,june.ledgerHash);
  assert.equal(await sha256Canonical(entry),target?.correctionHash);
  const core = new SqliteD1();
  const search = new SqliteD1("search");
  t.after(() => { core.close(); search.close(); });
  core.db.exec("ALTER TABLE articles ADD COLUMN raw_text TEXT");
  core.db.exec("ALTER TABLE article_content_versions_p3 ADD COLUMN raw_text TEXT");
  seedSnapshot(core, snap);
  if (alias) seedSnapshot(core, alias);
  for (const file of ["0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql"]) {
    core.db.exec(readFileSync(new URL(`../d1/worldcons_core/${file}`, import.meta.url), "utf8"));
  }
  core.db.exec("UPDATE e2e_source_policies_v1 SET required=1");
  const apply=()=>publishSpainRemainingCorrectionInD1(core,search,id,june.ledgerHash,official);
  core.failAtEnd=true;
  await assert.rejects(apply());
  assert.equal(core.rows("article_content_versions_p3").filter(v=>v.article_id===id).length,1);
  assert.equal(core.rows("article_lifecycle_events_p2").length,0);
  core.failAtEnd=false;
  const result=await apply();
  assert.equal(result.replay,false);
  assert.deepEqual(await apply(),{...result,replay:true});
  assert.equal(core.rows("article_lifecycle_events_p2").length,alias ? 1 : 0);
  await verifyLocally({core,search,id},result.outboxId);
  if(alias){
    assert.equal(core.rows("articles").find(a=>a.id===id)?.lifecycle_review_state,"approved");
    assert.ok(!core.rows("article_publications_p3").some(p=>p.article_id===alias.a?.id));
    assert.ok(!search.rows("search_documents").some(s=>s.article_id===alias.a?.id));
  }
});
