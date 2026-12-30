import { cache } from "react";
import { getArticleDetailPageData } from "@/lib/db/queries";
import { requestScopedRead } from "@/lib/cloudflare/d1/runtime-binding";

export const getCachedArticleDetailPageData = cache(
  requestScopedRead(getArticleDetailPageData),
);
