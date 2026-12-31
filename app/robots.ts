import type { MetadataRoute } from "next";
import { getAppBaseUrl } from "@/lib/seo/metadata";
import { restrictedIndexers, excludedCrawlPaths } from "@/lib/cloudflare/indexer-guard";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      // Keep training rules independent of search crawler budgets.
      ...["ClaudeBot", "meta-externalagent", "GPTBot"].map((userAgent) => ({
        userAgent,
        disallow: "/",
      })),
      ...restrictedIndexers.map(userAgent => ({ userAgent, allow: "/", disallow: excludedCrawlPaths })),
      {
        userAgent: "*",
        allow: ["/", "/admin/login"],
        disallow: ["/admin", "/admin/", "/api/", "/api/*", "/articles/*/print"],
      },
    ],
    sitemap: `${getAppBaseUrl()}/sitemap.xml`,
  };
}
