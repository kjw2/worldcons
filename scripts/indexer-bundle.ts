import { resolve } from "node:path";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { build, normalizePath, type Plugin } from "vite";

// Build the synchronous document separately so "use client" components
// render to HTML rather than becoming Flight references in the Worker.
export async function buildIndexerDocument() {
  const result = await build({
    configFile: false, publicDir: false, logLevel: "error", envFile: false,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [{
      name: "static-article-imports",
      enforce: "pre",
      load(id) {
        if (id === "\0no-article-read") return "export function getCachedArticleDetailPageData() { throw Error('unexpected article read') }";
      },
      resolveId(id) {
        if (id === "react-dom/server") return normalizePath(createRequire(resolve("package.json")).resolve("react-dom/server.edge"));
        if (id === "@/lib/public-article-detail-cache") return "\0no-article-read";
        if (id === "next/navigation" || id === "next/link") return normalizePath(resolve("worker/indexer/navigation.tsx"));
        if (id.startsWith("@/")) {
          const path = normalizePath(resolve(id.slice(2)));
          return [path + ".ts", path + ".tsx", path + "/index.ts", path].find(file => existsSync(file));
        }
      },
    }],
    resolve: { conditions: ["module", "browser", "production"] },
    css: { postcss: { plugins: [] } },
    build: {
      write: false, minify: true, target: "es2022",
      lib: { entry: resolve("worker/indexer/document.tsx"), formats: ["es"] },
      // No client routing or database dependency is required at runtime.
    },
  });
  const output = (Array.isArray(result) ? result[0] : result);
  if (!("output" in output)) throw new Error("missing static renderer output");
  const chunks = output.output.filter(x => x.type === "chunk");
  if (chunks.length !== 1 || chunks[0].imports.length || chunks[0].dynamicImports.length)
    throw new Error("static renderer must be self-contained: " + JSON.stringify(chunks.map(x => [x.fileName,x.imports,x.dynamicImports])));
  return chunks[0].code;
}

export function indexerDocumentPlugin(): Plugin {
  return {
    name: "worldcons-indexer-document",
    enforce: "pre",
    resolveId(id) { if (id === "virtual:worldcons-indexer") return "\0" + id; },
    load(id) { if (id === "\0virtual:worldcons-indexer") return buildIndexerDocument(); },
  };
}
