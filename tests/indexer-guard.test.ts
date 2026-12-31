import assert from "node:assert/strict";
import test from "node:test";
import { guardIndexer } from "../lib/cloudflare/indexer-guard";
import { isEdgeCacheableRequest } from "../lib/cloudflare/public-edge-cache";
import { enableRequestTableMemo, hasE2ETable } from "../lib/cloudflare/e2e/generation-state";
import type { D1RuntimeDatabase } from "../lib/cloudflare/d1/runtime-binding";

const req = (path: string, ua = "Chrome", headers = {}) => new Request("https://x.test" + path, { headers: { "user-agent": ua, ...headers } });
test("indexers share a budget across rotating IPs, never with Google or people", async () => {
  const keys: string[] = [];
  const blocked = { async limit({ key }: { key: string }) { keys.push(key); return { success: false }; } };
  for (const ua of ["Googlebot/2.1", "Chrome", "Claude-User", "facebookexternalhit"]) {
    assert.equal(await guardIndexer(req("/search?q=test", ua), blocked), null);
    assert.equal(await guardIndexer(req("/tags/test?_rsc=x", ua), blocked), null);
  }
  for (const ua of ["Mozilla (compatible; meta-webindexer/1.1)", "Claude-SearchBot"]) {
    for (const path of ["/robots.txt", "/sitemap.xml", "/api/test", "/admin"]) assert.equal(await guardIndexer(req(path, ua), blocked), null);
    for (const path of ["/search", "/tags/x?page=2", "/list?range=month", "/sources/us?page=6"]) assert.equal((await guardIndexer(req(path, ua), blocked))?.status, 403);
    assert.equal((await guardIndexer(req("/guide", ua, { "next-router-segment-prefetch": "1" }), blocked))?.status, 204);
    assert.equal((await guardIndexer(req("/tags/x?_rsc=y", ua), blocked))?.status, 204);
    const limited = await guardIndexer(req("/articles/a", ua), blocked);
    assert.equal(limited?.status, 429);
    assert.equal(limited?.headers.get("retry-after"), "60");
    assert.equal(await guardIndexer(req("/articles/a", ua), { limit: async () => ({success: true}) }), null);
  }
  assert.deepEqual(keys, ["meta-webindexer", "claude-searchbot"]);
});
test("archive cache separates genuine navigation from probes and authenticated reads", () => {
  for (const p of ["/guide", "/guide/chatgpt-plugin", "/sources", "/sources/de-bverfg?page=2", "/tags", "/tags/germany?page=4"]) {
    assert.ok(isEdgeCacheableRequest(req(p)));
    for (const name of ["cookie", "authorization", "rsc", "next-router-segment-prefetch"]) assert.ok(!isEdgeCacheableRequest(req(p,"Chrome",{[name]:"1"})));
  }
  for (const p of ["/tags/a?page=0", "/tags/a?page=2&page=4", "/sources/de?sort=x", "/guide?lang=en", "/tags/?_rsc=x", "/list?_rsc=1"]) assert.ok(!isEdgeCacheableRequest(req(p)));
});
test("positive schema probes are reused on one GET wrapper only", async () => {
  let n = 0;
  const name = "e2e_generation_heads_v1";
  const wrapper = () => ({ prepare: () => ({ bind: () => ({ all: async () => { n++; return { results: [{ name }] }; } }) }) }) as unknown as D1RuntimeDatabase;
  for (const i of [1,2]) {
    const db = wrapper();
    enableRequestTableMemo(db);
    assert.ok(await hasE2ETable(db,name));
    assert.ok(await hasE2ETable(db,name));
    assert.equal(n,i);
  }
});
