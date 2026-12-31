import { renderToStaticMarkup } from "react-dom/server";
import { ArticleDocument } from "../../app/articles/[slug]/(detail)/page";
import RootLayout from "../../app/layout";
import { articleMetadata } from "@/lib/seo/metadata";
import { SITE_NAME } from "@/lib/site-brand";

// This entry is bundled in the normal React environment, outside the RSC graph.
// It never reads D1. The caller passes the same checked data as the live page.
export function renderDocument(data: Parameters<typeof ArticleDocument>[0]) {
  const metadata = articleMetadata(data.article);
  const url = String(metadata.alternates!.canonical);
  const title = String(metadata.title);
  return "<!doctype html>" + renderToStaticMarkup(
    <RootLayout>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title + " | " + SITE_NAME}</title>
      <meta name="description" content={metadata.description ?? undefined} />
      <meta name="robots" content="index, follow" />
      <link rel="canonical" href={url} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={metadata.description ?? undefined} />
      <meta property="og:url" content={url} />
      <meta property="og:type" content="article" />
      <meta property="og:site_name" content={SITE_NAME} />
      {data.article.originalPublishedAt && <meta property="article:published_time" content={data.article.originalPublishedAt} />}
      <ArticleDocument {...data} />
    </RootLayout>
  );
}
