import { cache } from "react";
import { getArticleDetailPageData } from "@/lib/db/queries";

export const getCachedArticleDetailPageData = cache(getArticleDetailPageData);
