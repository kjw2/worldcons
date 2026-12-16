import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { snapshot, reviews } from "../scripts/capture-m7-reviewed-releases";
import { execFileSync } from "node:child_process";
import { select } from "../scripts/audit-germany-published-sources";
import { commitReviewedPublication } from "@/lib/cloudflare/core-write/authority";
import { releaseTarget, RELEASE_SEAL } from "@/lib/cloudflare/e2e/reviewed-release-policy";
import { normalizeCaseNumber } from "@/lib/search/case-number";
import { primaryCaseReference } from "@/lib/cloudflare/search-ranked/reference";
import { extractHtmlMetadata } from "@/lib/crawler/extract-metadata";
import { spainSnapshotTables, type SpainSnapshot, type SpainSnapshotRow } from "@/lib/cloudflare/core-write/spain-remaining-snapshots";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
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
    apiBaseUrl, deploymentRef: "fixture:reviewed-release",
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

test("identity manifest rejects an unlisted case and another seal",async()=>{
  await assert.rejects(releaseTarget("another",RELEASE_SEAL),/target/);
  await assert.rejects(releaseTarget(reviews[0].id,"a".repeat(64)),/manifest/);
  for(const row of reviews) {
    assert.equal((await releaseTarget(row.id,RELEASE_SEAL)).version,row.version);
    if(row.context) {
      assert.equal(normalizeCaseNumber("fr-conseil-constitutionnel",row.number.toLowerCase()),row.number);
      assert.equal(primaryCaseReference("Décision n° "+row.number)?.caseNumber,row.number);
    }
  }
});

test("the French decision date precedes unrelated timestamps and preserves the incident number",()=>{
  const html='<h1>Décision n° 2026-910-1 DR DC du 1er octobre 2026</h1><time datetime="2026-10-08"></time>';
  const row=extractHtmlMetadata(html);
  assert.equal(row.publishedAt,"1 octobre 2026");
  assert.equal(row.decisionNumber,"Décision n° 2026-910-1 DR DC");
});

// Explicit preflight. Read original snapshots, archive bytes and immutable
// event evidence only. The publication transaction runs in isolated SQLite.
for(const row of reviews) test("preflight "+row.number,{skip:!process.env.WORLDCONS_TEST_REVIEW_REMOTE},async t=>{
  const {id,version}=row;
  const snap=snapshot(id,version);
  const core=new SqliteD1(),search=new SqliteD1("search"),ingest=new SqliteD1("ingest");
  t.after(()=>{core.close();search.close();ingest.close();});
  core.db.exec("ALTER TABLE articles ADD COLUMN raw_text TEXT");
  core.db.exec("ALTER TABLE article_content_versions_p3 ADD COLUMN raw_text TEXT");
  seedSnapshot(core,snap);
  for(const h of await select<SpainSnapshotRow>("SELECT * FROM article_publication_history_p3 WHERE article_id='"+id+"' AND to_version_id='"+version+"'"))
    insert(core,"article_publication_history_p3",h);
  for (const file of ["0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql"])
    core.db.exec(readFileSync(new URL(`../d1/worldcons_core/${file}`,import.meta.url),"utf8"));
  core.db.exec("UPDATE e2e_source_policies_v1 SET required=1");
  if(row.search) {
    for(const f of await select<SpainSnapshotRow>("SELECT * FROM legacy_version_freshness_classifications_v4 WHERE version_id='"+version+"'"))
      insert(core,"legacy_version_freshness_classifications_v4",f);
    const job=row.search.job;
    for(const [table,where] of [["ingest_stage_jobs","id"],["ingest_stage_job_events","job_id"]]){
      for(const item of await select<SpainSnapshotRow>("SELECT * FROM "+table+" WHERE "+where+"='"+job+"'","worldcons_ingest"))
        insert(ingest,table,item);
    }
  }
  const ref=String(snap.v!.raw_text_storage_ref);
  assert.match(ref,/^artifacts\/article_raw\/(?:fr-conseil-constitutionnel|de-bverfg)\/[a-f0-9]{64}\.json$/u);
  const bytes=Uint8Array.from(execFileSync(process.execPath,["node_modules/wrangler/bin/wrangler.js","r2","object","get",
    "worldcons-artifacts/"+ref,"--remote","--pipe","--config","workers/async-pipeline/wrangler.jsonc"],{timeout:90000,windowsHide:true}));
  const bucket={get:async(key:string)=>key===ref?{arrayBuffer:async()=>bytes.buffer}:null};
  const apply=()=>commitReviewedPublication(core,ingest,bucket,id,RELEASE_SEAL);
  await assert.rejects(commitReviewedPublication(core,ingest,{get:async()=>null},id,RELEASE_SEAL),/size/);
  core.failAtEnd=true;
  await assert.rejects(apply());
  assert.equal(core.rows("article_content_versions_p3").filter(v=>v.article_id===id).length,1);
  assert.equal(core.rows("article_publications_p3").find(v=>v.article_id===id)?.version_id,version);
  core.failAtEnd=false;
  const result=await apply();
  assert.equal(result.replay,false);
  assert.equal(result.versionId===version,!!row.search);
  assert.equal((await apply()).replay,true);
  await verifyLocally({core,search,id},result.outboxId);
  const live=core.rows("article_content_versions_p3").find(v=>v.id===result.versionId)!;
  assert.equal(live.cleaned_text,snap.v!.cleaned_text);
  assert.equal(live.raw_text_blob_hash,snap.v!.raw_text_blob_hash);
  assert.equal(live.original_published_at,row.day+"T00:00:00.000Z");
  assert.equal(core.rows("articles").find(a=>a.id===id)?.cleaned_text,snap.a!.cleaned_text);
  assert.equal(String(search.rows("search_documents").find(a=>a.article_id===id)?.case_numbers).split("\n")[0],row.number);
});
