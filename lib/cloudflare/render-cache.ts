import type { EdgeCacheStorage } from "./public-edge-cache-runtime";
import { isEdgeCacheableRequest } from "./public-edge-cache";

// Cache keys never collide with public URLs or HTML from another asset graph.
export function versionedCache(cache: EdgeCacheStorage | null, version?: string): EdgeCacheStorage | null {
  if (!cache || !version) return null;
  const key = (url: string) => {
    const parsed = new URL(url);
    parsed.searchParams.set("__wc_build", version);
    return parsed.href;
  };
  return {
    match: url => cache.match(key(url)),
    put: (url, response) => cache.put(key(url), response),
    delete: url => cache.delete(key(url)),
  };
}

// Only the existing rate-limited Meta crawler needs a non-interactive
// document. Never mix its representation with browser/Google cache entries.
export function isStaticIndexer(request: Request) {
  const ua = request.headers.get("user-agent") ?? "";
  return /\bmeta-webindexer\b/i.test(ua) && !/googlebot/i.test(ua)
    && /^\/articles\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(new URL(request.url).pathname)
    && isEdgeCacheableRequest(request);
}

export async function validatedDetailCache(
  cache: EdgeCacheStorage | null, request: Request,
  read: (slug: string) => Promise<unknown>,
): Promise<EdgeCacheStorage | null> {
  if (!cache || !isEdgeCacheableRequest(request)) return null;
  const match = /^\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(new URL(request.url).pathname);
  if (!match) return null;
  // Recheck both the article and recommendations even on a hit. Never
  // reuse HTML on a withdrawal, failed guard, or a changed visible payload.
  const data = await read(match[1]);
  if (!data) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const stamp = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  // Recent-decision labels roll over at Korean midnight. The digest
  // already covers the request's live article, tags and recommendations.
  const day = Math.floor((Date.now() + 9 * 3600000) / 86400000);
  const variant = isStaticIndexer(request) ? "static-" : "";
  const key = (url: string) => url + "?__wc_data=" + variant + day + "-" + stamp;
  return {
    match: url => cache.match(key(url)),
    put: (url, response) => {
      // Internal cache only. Every lookup requires fresh matching data.
      const headers = new Headers(response.headers);
      headers.set("cache-control", "public, max-age=3600");
      return cache.put(key(url), new Response(response.body, {headers, status:response.status}));
    },
    delete: url => cache.delete(key(url)),
  };
}
