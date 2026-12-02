import { readFile } from "node:fs/promises";

async function main() {
  const [action, baseUrl, articleId, approvalPath, ...extra] = process.argv.slice(2);
  if (!["inspect", "ai", "publish"].includes(action) || !baseUrl ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(articleId) ||
    extra.length || (action === "inspect" ? Boolean(approvalPath) : !approvalPath)) {
    throw Error("Usage: pnpm exec tsx scripts/neuris-downstream.ts <inspect|ai|publish> <ingest-origin> <article-id> [signed-review.json]");
  }
  const base = new URL(baseUrl);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) &&
    ["http:", "https:"].includes(base.protocol);
  if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (!local && base.origin !== "https://worldcons-ingest.cclib.workers.dev")) {
    throw Error("Use the approved production ingest Worker origin or a local test origin.");
  }
  const token = process.env.WORLDCONS_NEURIS_OPERATOR_TOKEN?.trim();
  if (!token) throw Error("Set WORLDCONS_NEURIS_OPERATOR_TOKEN in the operator environment.");
  let approval: unknown;
  if (approvalPath) {
    try {
      const data = await readFile(approvalPath);
      if (data.length > 8192) throw Error();
      approval = JSON.parse(data.toString("utf8").replace(/^\uFEFF/u, ""));
      if (!approval || typeof approval !== "object" || Array.isArray(approval)) throw Error();
    } catch {
      throw Error("Expected a signed review JSON object of at most 8 KiB.");
    }
  }
  const response = await fetch(new URL("/v1/stage-canary", base), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
    headers: { "authorization": `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ neurisDownstream: action, articleId, approval }),
  });
  const result = await response.json().catch(() => ({ error: "invalid_worker_response" }));
  console.log(JSON.stringify(result, null, 2));
  if (!response.ok) process.exitCode = 1;
}
main().catch(error => {
  console.error(error instanceof Error ? error.message : "NeuRIS downstream request failed.");
  process.exitCode = 1;
});
