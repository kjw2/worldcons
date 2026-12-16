import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { SqliteD1, articleId, input, metadata } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { hasPendingP3Publication } from "@/lib/cloudflare/publication/automatic-eligibility";

const day = "2026-11-19T00:00:00.000Z";
const url = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/qk20261119_1bvq006826.html?nn=68112";
const ecli = "ECLI:DE:BVerfG:2026:qk20261119.1bvq006826";
const text = "1 BvQ 68/26\n" + "Entscheidung des Bundesverfassungsgerichts. ".repeat(45) + "\n" + ecli;
const details = { ...metadata, caseNumber: "1 BvQ 68/26", bverfgOfficialSupplement:true, ecli,
  officialIdentityVerification: "bverfg-ecli-exact-v1",
  ingestion: { crawler: "worldcons-ingest-native-v1", runId: "ingest-stage:22222222-2222-4222-a222-222222222222" } };

function setup() {
  const core = new SqliteD1();
  core.db.prepare(`UPDATE articles SET source_key='de-bverfg', jurisdiction='DE', institution_name='BVerfG',
    original_language='de', original_title='Beschluss vom 19. November 2026', original_published_at=?,
    canonical_url=?, original_url=?, cleaned_text=?, summary_json=?, korean_title=?, source_metadata=?,
    content_hash=?, review_state='summarized' WHERE id=?`)
    .run(day,url,url,text,JSON.stringify(validSummary),validSummary.koreanTitle,JSON.stringify(details),"a".repeat(64),articleId);
  for (const file of ["0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql"])
    core.db.exec(readFileSync(new URL("../d1/worldcons_core/" + file, import.meta.url), "utf8"));
  core.db.exec("UPDATE e2e_source_policies_v1 SET required=1");
  return core;
}

function watchdog(core: SqliteD1) {
  return transitionArticlePublicationInD1(core, input(core, "publication-drain:" + articleId + ":0", {
    actorId: "m8-publication-drain", e2eApproval: undefined, automaticLegacyPublication: true,
    expectedLegacyUpdatedAt: String(core.rows("articles")[0].updated_at),
  }));
}

test("a scheduled German court summary cannot be published by the watchdog before judgment", async t => {
  const core = setup();
  t.after(() => core.close());
  const pending = await hasPendingP3Publication(core);
  const outcome = await watchdog(core);
  assert.deepEqual([pending, outcome.ok, core.rows("article_publication_history_p3").length], [false,false,0]);
});

test("legacy selection is rechecked when a staged normalize takes ownership before commit", async t => {
  const core = setup();
  t.after(() => core.close());
  core.db.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify(metadata));
  assert.equal(await hasPendingP3Publication(core),true);
  core.beforeBatch = () => { core.db.prepare("UPDATE articles SET source_metadata=?").run(JSON.stringify(details)); };
  assert.equal((await watchdog(core)).ok,false);
  assert.equal(core.batches,1);
  assert.equal(core.rows("article_publication_history_p3").length,0);
  const bypass = await transitionArticlePublicationInD1(core,input(core,"compatibility", { e2eApproval:undefined }));
  assert.equal(bypass.ok,false);
});
