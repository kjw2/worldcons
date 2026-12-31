import type { RateLimitBinding } from "./public-list-guard";

// Scope by crawler, not IP, so rotating addresses share the same PoP budget.
// Other search engines and ordinary visitors retain the existing policy.
export const restrictedIndexers = ["meta-webindexer", "Claude-SearchBot"] as const;
export const excludedCrawlPaths = ["/admin", "/api/", "/articles/*/print", "/search", "/list?", "/tags?", "/tags/*?", "/sources?", "/sources/*?", "/*?_rsc=", "/*&_rsc="];
const fallback = new Map<string, { minute: number; hits: number }>();

function stop(status: number, reason: string) {
  return new Response(null, { status, headers: {
    "cache-control": "private, no-store", "vary": "User-Agent",
    "x-worldcons-crawl": reason, "x-worldcons-rows-read": "0",
    "x-worldcons-rows-read-available": "true",
    ...(status === 429 ? { "retry-after": "60" } : {}),
  } });
}

export async function guardIndexer(request: Request, limiter?: RateLimitBinding) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const agent = request.headers.get("user-agent") ?? "";
  const key = agent.match(/\b(meta-webindexer|claude-searchbot)\b/i)?.[1]?.toLowerCase();
  if (!key) return null;
  const { pathname, searchParams } = new URL(request.url);
  if (!/^\/(?:$|(?:articles|tags|sources|guide|glossary|list|search)(?:\/|$))/.test(pathname)) return null;
  if (request.headers.has("next-router-prefetch") || request.headers.has("next-router-segment-prefetch")
      || request.headers.has("x-middleware-prefetch") || /prefetch/i.test(request.headers.get("purpose") ?? "")
      || /prefetch/i.test(request.headers.get("sec-purpose") ?? "") || searchParams.has("_rsc")) {
    return stop(204, "prefetch");
  }
  if (pathname === "/search" || pathname.endsWith("/print") ||
      (/^\/(?:list|sources|tags)(?:\/|$)/.test(pathname) && searchParams.size > 0)) {
    return stop(403, "scope");
  }
  if (limiter) {
    try {
      return (await limiter.limit({ key })).success ? null : stop(429, "rate");
    } catch { /* fall back to a local budget on binding failure */ }
  }
  const minute = Math.floor(Date.now() / 60000);
  let bucket = fallback.get(key);
  if (!bucket || bucket.minute !== minute) {
    bucket = { minute, hits: 0 };
    fallback.set(key, bucket);
  }
  return ++bucket.hits > 12 ? stop(429, "rate") : null;
}
