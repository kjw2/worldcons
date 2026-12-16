import assert from "node:assert/strict";
import test from "node:test";
import { readPublicArticle } from "@/lib/public-article-response";

test("a pending publication or metadata check returns a non-cacheable retry, never stale content", async () => {
  for (const reason of ["public_metadata_pending", "public_metadata_changed", "public_projection_pending", "public_generation_changed"]) {
    let reads = 0;
    const result = await readPublicArticle(async () => { reads++; throw Error("e2e." + reason); });
    assert.ok(result instanceof Response);
    assert.equal(reads, 1);
    assert.equal(result.status, 503);
    assert.equal(result.headers.get("Retry-After"), "60");
    assert.equal(result.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await result.json(), { error: "Article verification pending" });
  }
});

test("verified data, absent articles and other exceptions retain their original meaning", async () => {
  const article = {slug:"sample", cleanedText:"verified"};
  assert.equal(await readPublicArticle(async () => article), article);
  assert.equal(await readPublicArticle(async () => null), null);
  for (const error of [Error("read failed"), Error("e2e.public_metadata_pending:other"), "e2e.public_metadata_pending"])
    await assert.rejects(readPublicArticle(async () => { throw error; }), e => e === error);
});
