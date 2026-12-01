import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runWithRuntimeD1Bindings } from "@/lib/cloudflare/d1/runtime-binding";
import { runD1PublicationDrain, runD1PublishArticle } from "@/lib/cloudflare/publication/d1-publication-drain";
import { hasPendingP3Publication } from "@/workers/async-pipeline/src/publication-recovery";
import { articleId, metadata, SqliteD1 } from "./helpers/e2e-core-fixture";

function fixture() {
  const core = new SqliteD1();
  core.db.prepare("UPDATE articles SET source_key='de-bverfg',jurisdiction='DE' WHERE id=?").run(articleId);
  return core;
}

test("drain, per-article publisher and Watchdog exclude the same review, content and ownership blocks", async (t) => {
  const core = fixture();
  t.after(() => core.close());
  core.db.exec(readFileSync(new URL("../d1/worldcons_core/0008_e2e_core_writer_guards.sql", import.meta.url), "utf8"));
  core.db.exec(readFileSync(new URL("../d1/worldcons_core/0009_e2e_source_ownership.sql", import.meta.url), "utf8"));
  await runWithRuntimeD1Bindings({ worldcons_core: core }, async () => {
    const blocked = async (label: string) => {
      assert.equal(await hasPendingP3Publication(core), false, label);
      assert.equal((await runD1PublicationDrain()).selectedCount, 0, label);
      assert.equal((await runD1PublishArticle({ articleId })).skippedReason, "ineligible", label);
      assert.equal(core.rows("article_publication_requests_p3").length, 0, label);
    };
    core.db.exec("UPDATE articles SET review_state='summarized',lifecycle_review_state='needs_review'");
    await blocked("production lifecycle mismatch");
    await blocked("same mismatch on repeat");
    core.db.exec("UPDATE articles SET lifecycle_review_state='unreviewed',review_state=' needs_review '");
    await blocked("legacy review hold");
    core.db.exec("UPDATE articles SET review_state='approved',lifecycle_attention_state='attention'");
    await blocked("attention hold");
    core.db.exec("UPDATE articles SET lifecycle_attention_state='clear',translation_status='pending'");
    await blocked("pending translation");
    core.db.exec("UPDATE articles SET translation_status='translated'");
    const setMetadata = core.db.prepare("UPDATE articles SET source_metadata=?");
    for (const sourceMetadata of [
      "[malformed", JSON.stringify({ case: metadata }), JSON.stringify({ collection: { ...metadata.collection, publishable: 1 } }),
      JSON.stringify({ collection: { ...metadata.collection, sourceUrlVerified: false } }),
      JSON.stringify({ collection: { ...metadata.collection, robotsDisallowed: true } }),
      JSON.stringify({ ...metadata, catalog: { sourceOnly: "1" } }),
    ]) {
      setMetadata.run(sourceMetadata);
      await blocked(sourceMetadata);
    }
    setMetadata.run(JSON.stringify(metadata));
    core.db.exec("UPDATE articles SET source_key='us-scotus'");
    await blocked("US manual approval ownership");
    core.db.exec("UPDATE articles SET source_key='fr-conseil-constitutionnel'; UPDATE e2e_source_policies_v1 SET required=1");
    await blocked("protected source policy");
    core.db.exec("UPDATE e2e_source_policies_v1 SET required=0; UPDATE articles SET source_key='de-bverfg',original_language='ko',translation_status='not_required'");
    assert.equal(await hasPendingP3Publication(core), true);
    const publication = await runD1PublicationDrain();
    assert.equal(publication.publishedCount, 1, JSON.stringify(publication));
    assert.equal(await hasPendingP3Publication(core), false);
    assert.equal((await runD1PublishArticle({ articleId })).idempotent, true);
    core.db.exec("UPDATE articles SET cleaned_text=cleaned_text || ' changed'");
    assert.equal((await runD1PublishArticle({ articleId })).published, false);
    assert.equal(core.rows("article_publication_requests_p3").length, 1);
  });
});

test("concurrent review and content changes fence the whole automatic write", async (t) => {
  const core = fixture();
  t.after(() => core.close());
  await runWithRuntimeD1Bindings({ worldcons_core: core }, async () => {
    core.beforeBatch = () => {
      core.beforeBatch = undefined;
      core.db.exec("UPDATE articles SET lifecycle_review_state='needs_review'");
    };
    const result = await runD1PublicationDrain();
    assert.equal(result.selectedCount, 1);
    assert.equal(result.skippedCount, 1);
    assert.equal(result.failedCount, 0);
    assert.equal(result.remainingCount, 0);
    assert.equal(core.rows("article_content_versions_p3").length, 0);
    assert.equal(core.rows("article_cache_outbox_p3").length, 0);

    core.db.exec("UPDATE articles SET lifecycle_review_state='approved'");
    core.beforeBatch = () => {
      core.beforeBatch = undefined;
      core.db.exec("UPDATE articles SET cleaned_text=cleaned_text || ' changed'");
    };
    await assert.rejects(runD1PublishArticle({ articleId }), /stale_revision/);
    assert.equal(await hasPendingP3Publication(core), true);
    assert.equal(core.rows("article_publications_p3").length, 0);

    const overlap = await Promise.all([runD1PublishArticle({ articleId }), runD1PublishArticle({ articleId })]);
    assert.ok(overlap.every((result) => result.published));
    assert.equal(overlap.filter((result) => result.idempotent).length, 1);
    assert.equal(core.rows("article_publication_requests_p3").length, 1);
    assert.equal(core.rows("article_publication_history_p3").length, 1);
    assert.equal(core.rows("article_cache_outbox_p3").length, 1);
  });
});

test("Watchdog probe fails closed on D1 query errors", async () => {
  await assert.rejects(() => hasPendingP3Publication({
    prepare() {
      return { bind() { return this; }, all: async () => ({ success: false, error: "D1 unavailable" }) };
    },
  }), /m8\.pending_publication_probe_failed/u);
});

test("automatic publication keeps the eligibility and complete snapshot checks in separate atomic EXISTS predicates", async (t) => {
  const core = fixture();
  t.after(() => core.close());
  await runWithRuntimeD1Bindings({ worldcons_core: core }, async () => {
    assert.equal((await runD1PublicationDrain()).publishedCount, 1);
    const guards = core.queries.filter(sql => sql.includes("INSERT INTO e2e_commit_guards_v1") && sql.includes("a.lifecycle_collection_state"));
    assert.equal(guards.length, 1);
    const guard = guards[0];
    assert.match(guard, /EXISTS \(SELECT 1 FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id[\s\S]*?AND a.id=\?\)\s+AND EXISTS \(SELECT 1 FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id\s+WHERE a.id=\?/);
    for (const column of ["updated_at","lifecycle_revision","cleaned_text","summary_json","source_metadata","error_metadata","raw_text_blob_hash","raw_text_blob_contract_version"]) {
      assert.ok(guard.includes("a."+column+" IS ?"), column);
    }
    assert.match(guard, /article_version_heads_p3 WHERE article_id=a.id/);
    assert.match(guard, /article_revision_heads_v4 WHERE article_id=a.id/);
  });
});
