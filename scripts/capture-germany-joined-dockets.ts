/** Read-only production capture. Full source and summary rows stay under .wrangler. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { germanSnapshotTables, type GermanRow } from "../lib/ingest/germany-legacy-correction";
import { germanManifest } from "../lib/ingest/germany-legacy-correction";
import { germanCompleteManifest } from "../lib/ingest/germany-complete-source";
import { germanEcliManifest } from "../lib/ingest/germany-ecli-correction";
import { getObject, select } from "./audit-germany-published-sources";
import { BoundedCourtReader, inspectOfficialSections, sha } from "./lib/germany-audit-official";

export const captureDir = ".wrangler/germany-joined-dockets";
export const auditPath = "docs/operations/worldcons-germany-published-source-audit-20261206.json";
export const priorTargets = [...germanManifest.targets, ...germanCompleteManifest.targets, ...germanEcliManifest.targets];
export const missingOrderId = "f5c442aa-7eb1-429e-ae50-c5519bbf82e4";
const missingOrderUrl = "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2025/08/rk20250820_1bvr084523.html";

const id = (value: string) => {
  if (!/^[a-f0-9-]{36}$/u.test(value)) throw Error("invalid_capture_id");
  return "'" + value + "'";
};
const groups = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

async function main() {
  const auditBytes = await readFile(auditPath);
  const audit = JSON.parse(auditBytes.toString("utf8"));
  const records = audit.records.filter((row: { signals: string[] }) => row.signals.includes("stored_docket_set_partial"));
  const candidateIds: string[] = records.map((row: { id: string }) => row.id);
  if (candidateIds.length !== 99 || new Set(candidateIds).size !== 99 ||
      records.some((row: { lane: string }) => row.lane !== "website")) throw Error("cohort_changed");
  const ids = [...new Set([...candidateIds, ...priorTargets.map(row => row.id)])];
  await mkdir(captureDir, { recursive: true });
  const captureRows = async () => {
    const tables = { ...germanSnapshotTables,
      outbox: ["e2e_search_repair_outbox_v1", "article_id"],
      approval: ["e2e_approval_evidence_v1", "article_id"],
      publicationHistory: ["article_publication_history_p3", "article_id"],
      search: ["search_documents", "article_id"], searchFts: ["search_fts", "article_id"],
      searchGuard: ["e2e_search_generation_guards_v1", "article_id"],
    };
    const rows: Record<string, GermanRow[]> = {};
    for (const group of groups(ids, 12)) {
      const list = group.map(id).join(",");
      const queries = Object.entries(tables).map(([key, [table, column]]) => ({
        key, db: key.startsWith("search") ? "worldcons_search" as const : "worldcons_core" as const,
        sql: `SELECT * FROM ${table} WHERE ${key === "sourcePolicy" ? "source_key='de-bverfg'" : `${column} IN (${list})`}`,
      })).filter(query => query.key !== "sourcePolicy" || group[0] === ids[0]);
      queries.push({ key: "progress", db: "worldcons_core", sql: `SELECT gp.* FROM e2e_generation_progress_v1 gp
        JOIN e2e_generations_v1 g ON g.generation_id=gp.generation_id WHERE g.article_id IN (${list})` });
      queries.push({ key: "verification", db: "worldcons_core", sql: `SELECT e.* FROM e2e_verification_evidence_v1 e
        JOIN e2e_generations_v1 g ON g.generation_id=e.generation_id WHERE g.article_id IN (${list})` });
      for (const batch of groups(queries, 5)) {
        const results = await Promise.allSettled(batch.map(query => select<GermanRow>(query.sql, query.db)));
        for (const [index, result] of results.entries()) {
          const { key } = batch[index];
          if (result.status === "rejected") throw Error("capture_failed:" + key);
          (rows[key] ??= []).push(...result.value);
        }
      }
      await writeFile(captureDir + "/rows-partial.json", JSON.stringify({ rows }));
      console.log("Captured through " + (ids.indexOf(group.at(-1)!) + 1) + " / " + ids.length);
    }
    for (const group of groups(ids, 20)) {
      const pins = await select<GermanRow>(`SELECT a.id,a.updated_at,p.id publication_id,p.version_id,p.revision
        FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id WHERE a.id IN (${group.map(id).join(",")})`);
      if (pins.length !== group.length || pins.some(pin => !rows.article.some(row => row.id === pin.id && row.updated_at === pin.updated_at) ||
          !rows.publication.some(row => row.article_id === pin.id && row.id === pin.publication_id &&
            row.version_id === pin.version_id && row.revision === pin.revision))) throw Error("capture_heads_changed");
    }
    await writeFile(captureDir + "/rows.json", JSON.stringify({ capturedAt: new Date().toISOString(), auditSha256: sha(auditBytes), rows }));
  };
  const captureArchives = async () => {
    const stages = audit.stageEvidence.filter((row: { articleId: string }) => ids.includes(row.articleId));
    const files = new Map<string, string>();
    for (const archive of [...records.flatMap((row: { archive: unknown; coreArchive: unknown }) => [row.archive, row.coreArchive]), ...stages]) {
      if (archive?.ref && archive?.sha256) files.set(archive.ref, archive.sha256);
    }
    const receipts: Record<string, string> = {};
    for (const [ref, hash] of files) {
      try {
        const bytes = await getObject(ref);
        if (sha(bytes) !== hash) throw Error("archive_hash_mismatch");
        await writeFile(captureDir + "/" + hash + ".json", bytes);
        receipts[ref] = "verified";
      } catch {
        receipts[ref] = "read_or_hash_failed";
      }
    }
    const stageIds = [...new Set<string>(stages.map((row: { jobId: string }) => row.jobId))];
    const stage = stageIds.length ? await select<GermanRow>(`SELECT * FROM ingest_stage_jobs WHERE id IN (${stageIds.map(id).join(",")})`, "worldcons_ingest") : [];
    await writeFile(captureDir + "/archives.json", JSON.stringify({ receipts, stage }));
    console.log("Read " + files.size + " R2 references");
  };
  const results = await Promise.allSettled([captureRows(), captureArchives()]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

async function captureMissingOrder() {
  const { rows } = JSON.parse(await readFile(captureDir + "/rows.json", "utf8"));
  if (!rows.article.some((row: GermanRow) => row.id === missingOrderId && row.canonical_url === missingOrderUrl)) {
    throw Error("official_order_capture_identity");
  }
  const { html, ...receipt } = await new BoundedCourtReader().read(missingOrderUrl);
  await writeFile(captureDir + "/" + missingOrderId + ".html", html);
  await writeFile(captureDir + "/focused-official.json", JSON.stringify({
    id: missingOrderId, url: missingOrderUrl, ...receipt, sections: inspectOfficialSections(html),
  }));
}

const action = process.argv.includes("--capture-production") ? main :
  process.argv.includes("--read-missing-order") ? captureMissingOrder : null;
if (action) action().catch(error => {
  console.error(error instanceof Error && /^[\w:-]+$/u.test(error.message) ? error.message : "capture_failed");
  process.exitCode = 1;
});
