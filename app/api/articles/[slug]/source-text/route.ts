import { freshnessAwarePublicCache as unstable_cache } from "@/lib/public-freshness-cache";
import { NextResponse } from "next/server";
import { readPublicArticle } from "@/lib/public-article-response";
import { PUBLIC_ARTICLES_CACHE_TAG } from "@/lib/public-content-cache";
import { getArticleSourceTextBySlug } from "@/lib/db/queries";
import { parseSlugParam, publicApiValidationErrorResponse } from "@/lib/security/public-api-validation";
import { consumeRateLimit, rateLimitExceededResponse } from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const getCachedArticleSourceText = unstable_cache(
  async (slug: string) => getArticleSourceTextBySlug(slug),
  ["api-article-source-text-v2"],
  { revalidate: 300, tags: [PUBLIC_ARTICLES_CACHE_TAG] },
);

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const rateLimit = await consumeRateLimit(request, "publicApi");
  if (rateLimit?.limited) {
    return rateLimitExceededResponse(rateLimit);
  }

  const { slug } = await params;
  const parsed = parseSlugParam(slug);
  if (!parsed.ok) return publicApiValidationErrorResponse(parsed.error);

  const snapshot = await readPublicArticle(() => getCachedArticleSourceText(parsed.data));
  if (snapshot instanceof Response) return snapshot;
  if (!snapshot?.cleanedText) {
    return NextResponse.json({ error: "Source snapshot not found" }, { status: 404 });
  }

  return NextResponse.json({
    slug: snapshot.slug,
    cleanedText: snapshot.cleanedText,
  }, {
    headers: {
      "Cache-Control": "no-store",
    },
  });
}
