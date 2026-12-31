import assert from "node:assert/strict";
import test from "node:test";
import robots from "../app/robots";
import { getAppBaseUrl } from "../lib/seo/metadata";

test("robots limits indexer traversal while keeping general search and sitemap access", () => {
  const result = robots();
  assert.deepEqual(result.rules, [
    { userAgent: "ClaudeBot", disallow: "/" },
    { userAgent: "meta-externalagent", disallow: "/" },
    { userAgent: "GPTBot", disallow: "/" },
    ...["meta-webindexer", "Claude-SearchBot"].map(userAgent => ({
      userAgent, allow: "/", disallow: ["/admin", "/api/", "/articles/*/print", "/search", "/list?", "/tags?", "/tags/*?", "/sources?", "/sources/*?", "/*?_rsc=", "/*&_rsc="],
    })),
    {
      userAgent: "*",
      allow: ["/", "/admin/login"],
      disallow: ["/admin", "/admin/", "/api/", "/api/*", "/articles/*/print"],
    },
  ]);
  assert.equal(result.sitemap, `${getAppBaseUrl()}/sitemap.xml`);
});
