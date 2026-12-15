import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { getObject } from "../scripts/audit-germany-published-sources";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { historic, historicalSnapshot, verifyHistoricalSearch } from "@/lib/cloudflare/e2e/german-publication-snapshot";
import { historyCommand, inspectArchive, restorePublishedSearch } from "@/lib/cloudflare/core-write/german-publication-search";
import { reviewDeadLetter } from "@/lib/cloudflare/ingest-stages/dead-letter-review";
import { readStageFailureReview } from "@/lib/ops/stage-evidence";
type Row=Record<string,unknown>;
function migrate(db:SqliteD1){
  const applied=new Set([1,2,3,4,5,6,7,12,13,14]);
  for(const file of readdirSync(new URL("../d1/worldcons_core",import.meta.url)).filter(x=>/^\d{4}_.+\.sql$/.test(x)).sort())
    if(!applied.has(Number(file.slice(0,4))))db.db.exec(readFileSync(new URL("../d1/worldcons_core/"+file,import.meta.url),"utf8"));
}


test("only an exact, sealed job can request restoration", async () => {
  const jobId = historic.job, mode = "restore-de-publication-search", seal = "e".repeat(64);
  assert.equal(historyCommand({ mode: "noop" }), null);
  assert.deepEqual(historyCommand({ jobId, mode: "inspect-de-publication-search" }), { seal: null });
  assert.deepEqual(historyCommand({ jobId, mode, seal }), { seal });
  for (const bad of [{ mode, jobId }, { mode, jobId: "*", seal }, { mode, jobId, seal: "a" },
    { mode, jobId, seal, summary: "change" }, { mode: "inspect-de-publication-search", jobId, seal }])
    assert.throws(() => historyCommand(bad), /invalid_command/);
  await assert.rejects(inspectArchive({ get: async () => null }, {}, historic.archive), /archive_reference/);
});

test("unrelated publications cannot enter the historical path", async t => {
  const db = new SqliteD1();
  t.after(() => db.close());
  await assert.rejects(historicalSnapshot(db), /ambiguous_history/);
  assert.equal(await verifyHistoricalSearch(db, {}, {}), false);
});

function fixtures(db: SqliteD1, source: "core" | "ingest", sql: Record<string, string>) {
  const queries = Object.values(sql);
  assert.ok(queries.every(q => /^SELECT /.test(q) && !q.includes(";")));
  const data = JSON.parse(execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute",
    "worldcons_" + source, "--remote", "--yes", "--json", "--config", "workers/async-pipeline/wrangler.jsonc",
    "--command", queries.join(";")], { windowsHide: true, maxBuffer: 8*1024*1024, timeout: 90000 }).toString("utf8"));
  assert.equal(data.length, queries.length);
  // Load only the original article and terminal into isolated SQLite. No remote writes.
  const triggers = db.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger'").all();
  db.db.exec("PRAGMA foreign_keys=OFF");
  for (const t of triggers) db.db.exec('DROP TRIGGER "' + t.name + '"');
  for (const [i, table] of Object.keys(sql).entries()) {
    assert.ok(data[i].success && data[i].meta.changes === 0);
    const columns = db.db.prepare("PRAGMA table_xinfo(" + table + ")").all().filter(x => Number(x.hidden) === 0);
    for (const row of data[i].results as Row[]) {
      const keys = columns.map(c => String(c.name)).filter(k => Object.hasOwn(row,k));
      db.db.prepare("INSERT OR IGNORE INTO " + table + "(" + keys.join(",") + ") VALUES(" + keys.map(()=>"?").join(",") + ")")
        .run(...keys.map(k=>row[k]??null) as never[]);
      if (["articles","article_content_versions_p3","article_publications_p3","article_publication_history_p3"].includes(table)) {
        const copy=db.db.prepare("SELECT * FROM "+table+" WHERE id=?").get(String(row.id))!;
        const diff=Array.from(new Set([...Object.keys(row),...Object.keys(copy)])).filter(k=>(k!=="raw_text" || row[k]!==null || copy[k]!==undefined) && copy[k]!==row[k]);
        assert.deepEqual(diff,[],table+" changed fields: "+diff.map(k=>[k,typeof copy[k],typeof row[k]].join("/")).join(","));
      }
    }
  }
  for (const t of triggers) db.db.exec(String(t.sql));
  db.db.exec("PRAGMA foreign_keys=ON");
}

test("restore only the existing release, rollback, API verification, replay and drift", {
  skip: !process.env.WORLDCONS_TEST_DE_HISTORY_REMOTE,
}, async t => {
  const core=new SqliteD1(), search=new SqliteD1("search"), ingest=new SqliteD1("ingest");
  t.after(() => {core.close(); search.close(); ingest.close();});
  migrate(core);
  const aid = "'" + historic.article + "'", jid = "'" + historic.job + "'";
  const tables = ["article_content_versions_p3","article_publications_p3","article_publication_history_p3",
    "article_version_heads_p3","article_revision_heads_v4","article_embedding_artifacts","published_embedding_repairs_v1",
    "legacy_version_freshness_classifications_v4","article_tags"];
  fixtures(core, "core", {
    sources: "SELECT * FROM sources WHERE id=(SELECT source_id FROM articles WHERE id=" + aid + ")",
    articles: "SELECT * FROM articles WHERE id=" + aid,
    tags: "SELECT t.* FROM tags t JOIN article_tags a ON a.tag_id=t.id WHERE a.article_id=" + aid,
    ...Object.fromEntries(tables.map(k => [k, "SELECT * FROM " + k + " WHERE article_id=" + aid])),
  });
  fixtures(ingest, "ingest", {
    ingest_stage_jobs: "SELECT * FROM ingest_stage_jobs WHERE id=" + jid,
    ingest_stage_job_events: "SELECT * FROM ingest_stage_job_events WHERE job_id=" + jid,
    ingest_stage_dispatch_outbox: "SELECT * FROM ingest_stage_dispatch_outbox WHERE job_id=" + jid,
  });
  const cache=new Map<string,Buffer>();
  const bucket={async get(ref:string) {
    if(!cache.has(ref))cache.set(ref,Buffer.from(await getObject(ref)));
    return {arrayBuffer:async()=>new Uint8Array(cache.get(ref)!).buffer};
  }};
  const run=(seal:string|null)=>restorePublishedSearch(core,ingest,bucket,seal);
  const review=()=>reviewDeadLetter({core,search,ingest},"publish",historic.job,new Date().toISOString());
  const alerts=async()=> (await readStageFailureReview({core,search,ingest},new Date().toISOString())).summary.alerting;
  const seen = await run(null);
  assert.equal(seen.state,"verified_for_search_only");
  assert.equal((await review()).resolved,false);
  assert.equal(await alerts(),1);
  await assert.rejects(run("a".repeat(64)),/seal_changed/);
  const snap = await historicalSnapshot(core);
  assert.equal(seen.seal,"ea02fb9e72a636af51f16744bbcd066bf9403601fa8bbd1f3fed77f88f6d81cc");
  const bad={get:async()=>({arrayBuffer:async()=>new Uint8Array(Number(snap.a.raw_text_blob_size)).buffer})};
  await assert.rejects(inspectArchive(bad,snap.a,historic.laterArchive),/archive_digest/);
  core.failAtEnd=true;
  await assert.rejects(run(seen.seal));
  core.failAtEnd=false;
  assert.equal(core.db.prepare("SELECT count(*) n FROM e2e_approval_evidence_v1 WHERE article_id=?").get(historic.article)!.n,0);
  const recorded=await run(seen.seal);
  if(!("outboxId" in recorded) || !recorded.outboxId) throw Error("no outbox");
  assert.equal(recorded.state,"recorded");
  assert.equal(await alerts(),1);
  const message={schemaVersion:1 as const,type:"e2e-search-repair" as const,outboxId:recorded.outboxId};
  assert.equal((await consumeSearchRepair(core,search,message)).status,"awaiting_verification");
  const apiBaseUrl="https://fixture.example/api",fetcher:typeof fetch=async input=>handleWorldconsSearchRequest(
    new Request(String(input)),{ENVIRONMENT:"test",PUBLIC_BASE_URL:apiBaseUrl},{coreBinding:core,searchBinding:search});
  const vr=await verifySearchRepair(core,search,message,{apiBaseUrl,fetch:fetcher,deploymentRef:"fixture:history"});
  assert.equal(vr.status,"completed_verified",JSON.stringify(vr));
  assert.equal((await run(seen.seal)).state,"already_recorded");
  assert.equal((await historicalSnapshot(core)).seal,seen.seal);
  assert.equal((await review()).disposition,"duplicate");
  assert.equal(await alerts(),0);
  assert.equal(ingest.db.prepare("SELECT status FROM ingest_stage_jobs WHERE id=?").get(historic.job)!.status,"dead_letter");
  core.db.prepare("UPDATE e2e_approval_evidence_v1 SET source_artifact_hash=? WHERE article_id=?")
    .run("a".repeat(64),historic.article);
  assert.equal((await review()).resolved,false);
  assert.equal(await alerts(),1);
});
