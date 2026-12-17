/** Single-job operator observation. Only a new local file may be written. */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderSqlLiteral } from "../lib/cloudflare/d1/import/literal";
import type { D1RuntimeDatabase } from "../lib/cloudflare/d1/runtime-binding";
import { sha256Canonical } from "../lib/cloudflare/e2e/contracts";
import { isIngestStage, type IngestStage } from "../lib/cloudflare/ingest-stages/contracts";
import { reviewDeadLetter } from "../lib/cloudflare/ingest-stages/dead-letter-review";
import { inspectPublication } from "../lib/cloudflare/ingest-stages/dead-letter-authority";

const root = fileURLToPath(new URL("../", import.meta.url));

export function reader(database: "ingest" | "core" | "search"): D1RuntimeDatabase {
  return { prepare(sql) {
    const params: unknown[] = [];
    return {
      bind(...values) { params.push(...values); return this; },
      async all<T>() {
        // Only internal reviewer SELECTs. Preserve question marks in SQL literals.
        if (!/^SELECT\s/i.test(sql) || /;|--|\/\*|\b(INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|PRAGMA|ATTACH)\b/i.test(sql))
          throw Error("review.select_only");
        const command = sql.replace(/'(?:''|[^'])*'|\?/g, part => {
          if (part !== "?") return part;
          const value = params.shift();
          if (value !== null && typeof value !== "number" && typeof value !== "string") throw Error("review.parameter");
          return renderSqlLiteral(value);
        });
        if (params.length) throw Error("review.parameter");
        const proc = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute",
          "worldcons_" + database, "--remote", "--json", "--command", command],
          { cwd: root, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
        if (proc.status !== 0) throw Error("review.read_failed");
        const rows = JSON.parse(proc.stdout);
        if (rows.length !== 1 || rows[0].success !== true || !Array.isArray(rows[0].results)
            || rows[0].meta?.rows_written !== 0 || rows[0].meta?.changed_db !== false) throw Error("review.read_failed");
        return { success: true, results: rows[0].results as T[] };
      },
    };
  } };
}

type Review = Awaited<ReturnType<typeof reviewDeadLetter>>;

export async function appendResolution(directory: string, stage: IngestStage, jobId: string, review: Review) {
  if (!review.resolved || !("eventId" in review) || !review.anchor || review.action !== "none")
    throw Error("review.unresolved");
  const evidence = { schema: "worldcons.ingest-resolution.v1", stage, jobId, review };
  const digest = await sha256Canonical(evidence);
  const file = join(directory, `worldcons-ingest-resolution-${digest}.json`);
  try {
    writeFileSync(file, JSON.stringify({ recordedAt: new Date().toISOString(), digest, evidence }, null, 2) + "\n", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const prior = JSON.parse(readFileSync(file, "utf8"));
    if (prior.digest !== digest || await sha256Canonical(prior.evidence) !== digest) throw Error("review.evidence_conflict");
  }
  return file;
}

async function main() {
  const [flag, stage, jobId, record, ...rest] = process.argv.slice(2);
  if (flag === "--remote" && stage === "--current" && /^[0-9a-f-]{36}$/.test(jobId ?? "")
      && record === undefined && !rest.length) {
    const current = await inspectPublication(reader("core"), reader("search"), jobId);
    console.log(JSON.stringify({ current }));
    if (!current) process.exitCode = 1;
    return;
  }
  if (flag !== "--remote" || !isIngestStage(stage) || !/^[0-9a-f-]{36}$/.test(jobId ?? "")
      || (record !== undefined && record !== "--record") || rest.length) throw Error("review.arguments");
  const review = await reviewDeadLetter({ ingest: reader("ingest"), core: reader("core"), search: reader("search") },
    stage, jobId, new Date().toISOString());
  console.log(JSON.stringify({ stage, jobId, review }, null, 2));
  if (record) console.log(await appendResolution(join(root,"docs","operations"), stage, jobId, review));
  if (!("eventId" in review)) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error("재평가 또는 증적 저장에 실패했습니다. 기존 증적은 유지합니다."); process.exitCode = 1; });
}
