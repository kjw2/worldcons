/** Collect the exact correction fixtures via production SELECTs and paced HJ reads.
 * Point the test at the same directory to exercise only local SQLite writes. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import evidence from "../docs/operations/worldcons-spain-p3-3-priority-six-evidence-20261205.json";
import { readSpainOfficialAdvisorySnapshot } from "../workers/async-pipeline/src/native-crawler";
import { readCore } from "./audit-spain-long-dispositions";

const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const one = async (table: string, key: string, value: string) =>
  (await readCore(`SELECT * FROM ${table} WHERE ${key}=${quote(value)}`))[0] ?? null;

async function main() {
  const directory = process.env.WORLDCONS_SPAIN_PRIORITY_SNAPSHOT_DIR;
  if (!directory) throw Error("Set WORLDCONS_SPAIN_PRIORITY_SNAPSHOT_DIR to a scratch directory.");
  await mkdir(directory, { recursive: true });
  const save = (name: string, result: unknown) => writeFile(join(directory, name + ".json"), JSON.stringify(result, null, 2) + "\n");
  const requestPacing = { robotsCache: new Map<string, string>(), lastRequest: new Map<string, number>() };
  const progress: Record<string, unknown>[] = [];

  async function readSnapshot(id: string, name: string, versionId: string) {
    const [a, p, v, h, h4, gh] = await Promise.all([
      one("articles", "id", id), one("article_publications_p3", "article_id", id),
      one("article_content_versions_p3", "id", versionId), one("article_version_heads_p3", "article_id", id),
      one("article_revision_heads_v4", "article_id", id), one("e2e_generation_heads_v1", "article_id", id),
    ]);
    if (!a || !p || !v || !h || !h4 || p.version_id !== versionId) throw Error("Snapshot changed for " + name);
    const g = gh && await one("e2e_generations_v1", "generation_id", String(gh.generation_id));
    const ev = g && await one("e2e_approval_evidence_v1", "approval_key", String(g.approval_key));
    const out = g && await one("e2e_search_repair_outbox_v1", "generation_id", String(g.generation_id));
    if (g) {
      const state = await one("e2e_generation_progress_v1", "generation_id", String(g.generation_id));
      if (!state) throw Error("Generation progress missing for " + name);
      progress.push(state);
    }
    await save("core-" + name, { a, p, v, h, h4, gh, g, ev, out });
  }

  for (const source of evidence.records) {
    const official = await readSpainOfficialAdvisorySnapshot(source.hj, {} as never, { requestPacing, includeDetailIdentity: true });
    await save("official-" + source.hj, official);
    await readSnapshot(source.id, String(source.hj), source.archivedVersionId);
    if (source.duplicate) await readSnapshot(source.duplicate.id, source.hj + "-duplicate", source.duplicate.publication.version_id);
  }
  await save("progress", [{ results: progress }]);
}
main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
