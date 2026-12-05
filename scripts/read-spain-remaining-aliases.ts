/** Capture the exact known alias state with SELECTs only. */
import { execFile } from "node:child_process";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  assertSpainAliasSearchAbsent, assertSpainUnpublishedAliasHistoryAbsent, readSpainSnapshot, spainRemainingAliases, type SpainRead,
} from "@/lib/cloudflare/core-write/spain-remaining-snapshots";
import { readCore } from "./audit-spain-long-dispositions";

const sqlWithValues = (sql: string, values: string[]) => sql.replace(/\?(1)?/gu, (_, indexed) => {
  const value = indexed ? values[0] : values.shift();
  if (!value || !/^[a-z0-9-]+$/iu.test(value)) throw Error("Invalid snapshot key");
  return "'" + value + "'";
});

const core: SpainRead = (sql, ...values) => readCore(sqlWithValues(sql, values));
const search: SpainRead = async (sql, id) => {
  const command = sqlWithValues(sql, [id]);
  if (!/^SELECT\s/u.test(command)) throw Error("Expected a read-only Search query");
  const { stdout } = await promisify(execFile)(process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "worldcons_search",
      "--remote", "--yes", "--json", "--config", "workers/async-pipeline/wrangler.jsonc", "--command", command],
    { encoding: "utf8", timeout: 60000, windowsHide: true });
  for (const match of stdout.matchAll(/^[\[{]/gmu)) {
    try {
      const result = JSON.parse(stdout.slice(match.index));
      if (Array.isArray(result) && result.length === 1 && result[0].success === true
        && Array.isArray(result[0].results)) return result[0].results;
    } catch { /* Wrangler may print a preamble. */ }
  }
  throw Error("Search alias read failed");
};

async function main() {
  const directory = process.argv[2];
  if (!directory || process.argv.length !== 3) throw Error("Provide the fixture directory");
  for (const [hj, id] of Object.entries(spainRemainingAliases)) {
    const [snapshot] = await Promise.all([readSpainSnapshot(core, id), assertSpainAliasSearchAbsent(search, id)]);
    if (snapshot.a?.id !== id) throw Error("Missing known alias for HJ " + hj);
    if (!snapshot.p) await assertSpainUnpublishedAliasHistoryAbsent(core, id);
    const file = join(directory, "alias-" + hj + ".json");
    await writeFile(file + ".tmp", JSON.stringify({ snapshot, search: { docs: 0, fts: 0 } }, null, 2) + "\n");
    await rename(file + ".tmp", file);
    console.log(JSON.stringify({ hj, alias: id, publication: snapshot.p?.state ?? null, searchAbsent: true }));
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
