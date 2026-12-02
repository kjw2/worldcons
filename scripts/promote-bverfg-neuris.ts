import { readFile } from "node:fs/promises";

async function main() {
  const [baseUrl, jobId, approvalPath, ...extra] = process.argv.slice(2);
  if (!baseUrl || !jobId || extra.length || !/^[0-9a-f-]{36}$/i.test(jobId)) {
    throw Error("Usage: pnpm exec tsx scripts/promote-bverfg-neuris.ts <ingest-worker-origin> <normalize-job-id> [private-approval.json]");
  }
  const token = process.env.WORLDCONS_NEURIS_OPERATOR_TOKEN?.trim();
  if (!token) throw Error("Set WORLDCONS_NEURIS_OPERATOR_TOKEN in the operator environment.");
  const endpoint = new URL("/v1/stage-canary", baseUrl);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
    && ["http:", "https:"].includes(endpoint.protocol);
  if (endpoint.username || endpoint.password ||
      (!loopback && endpoint.origin !== "https://worldcons-ingest.cclib.workers.dev")) {
    throw Error("Use the approved production ingest Worker origin or a local test origin.");
  }
  let approval: unknown;
  if (approvalPath) {
    try { approval = JSON.parse(await readFile(approvalPath, "utf8")); }
    catch { throw Error("Could not read the approval JSON file."); }
    if (!approval || typeof approval !== "object" || Array.isArray(approval)) throw Error("Expected a private approval JSON object.");
  }
  const response = await fetch(endpoint, {
    method: "POST", redirect: "error",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ neurisPromotion: true, jobId, approval }),
  });
  const result = await response.json().catch(() => ({ error: "invalid_worker_response" }));
  console.log(JSON.stringify(result, null, 2));
  if (!response.ok) process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "NeuRIS promotion request failed.");
  process.exitCode = 1;
});
