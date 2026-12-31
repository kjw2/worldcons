import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { indexerDocumentPlugin } from "./scripts/indexer-bundle";
import vinext from "vinext";
import { cloudflare } from "@cloudflare/vite-plugin";
import { imagesOptimizer } from "@vinext/cloudflare/images/images-optimizer";

const nodeOnlyIngestPackages = [
  "@mozilla/readability",
  "crawlee",
  "got-scraping",
  "jsdom",
  "pdf-parse",
  "playwright",
  "playwright-core",
  "rss-parser",
  "chromium-bidi",
];

export default defineConfig({
  // The Worker's shared module graph needs only Cheerio's load export.
  // Use its exact ESM implementation without evaluating the Node HTTP,
  // stream and encoding helpers in every cold isolate.
  resolve: {
    alias: [{
      find: /^cheerio$/,
      replacement: fileURLToPath(new URL("./load-parse.js", import.meta.resolve("cheerio"))),
    }],
  },
  plugins: [
    indexerDocumentPlugin(),
    vinext({
      images: { optimizer: imagesOptimizer() },
    }),
    cloudflare({
      viteEnvironment: {
        name: "rsc",
        childEnvironments: ["ssr"],
      },
    }),
  ],
  build: {
    rolldownOptions: {
      external: nodeOnlyIngestPackages,
    },
  },
});
