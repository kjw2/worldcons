/** Production SELECT and R2 GET only. Full captures belong under .wrangler. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getObject, select } from "./audit-germany-published-sources";
import { sha } from "./lib/germany-audit-official";

type Row = Record<string, unknown>;
const dir = ".wrangler/germany-legacy-corrections";
const auditPath = "docs/operations/worldcons-germany-published-source-audit-20261206.json";
const ids = [
  "08c8abf4-cdeb-4249-9b81-b8cce2279987", "6834d643-32f5-4d61-8be2-30a36133b870",
  "81f88e04-79ef-4e7b-984c-c35e84114c05", "c57f69c4-5206-4241-a99d-36ed1c2b7b8e",
  "d308396a-035f-4ab9-8aae-ed83fd4626ef", "e546789e-61ec-4cf7-8932-dd14bf6724be",
  "f091e598-1acf-4621-94e7-85a022344c43", "83efc521-32cc-4880-9fd1-38272abe969d",
  "e57b654b-b46b-4b5a-90db-18453e428d68", "c5ad4bb4-ffee-4cfb-b2e4-19fba7acaaa4",
];
const quoted = (values: string[]) => values.map(id => {
  if (!/^[a-f0-9-]{36}$/u.test(id)) throw Error("invalid_capture_id");
  return "'" + id + "'";
}).join(",");
const tables = {
  article: ["articles", "id"],
  publication: ["article_publications_p3", "article_id"],
  version: ["article_content_versions_p3", "article_id"],
  p3: ["article_version_heads_p3", "article_id"],
  v4: ["article_revision_heads_v4", "article_id"],
  catalog: ["case_catalog_publications_v1", "article_id"],
  generation: ["e2e_generations_v1", "article_id"],
  generationHead: ["e2e_generation_heads_v1", "article_id"],
  neuris: ["bverfg_neuris_promotions_v1", "article_id"],
  release: ["bverfg_neuris_releases_v1", "article_id"],
  identifiers: ["case_identifiers_v1", "article_id"],
  caseMetadata: ["case_metadata_v1", "article_id"],
  tags: ["article_tags", "article_id"],
};

async function main() {
  const auditBytes = await readFile(auditPath);
  const audit = JSON.parse(auditBytes.toString("utf8")) as {
    records: { id: string; version: string[]; archive: Row; coreArchive: Row | null }[];
    stageEvidence: { articleId: string; ref: string; sha256: string; jobId: string }[];
  };
  const records = ids.map(id => {
    const row = audit.records.find(candidate => candidate.id === id);
    if (!row) throw Error("missing_audit_record:" + id);
    return row;
  });
  const files = new Map<string, string>();
  const stages = audit.stageEvidence.filter(row => row.articleId === ids[8]);
  for (const row of [...records.flatMap(row => [row.archive, row.coreArchive]), ...stages]) {
    if (row && typeof row.ref === "string" && typeof row.sha256 === "string") files.set(row.ref, row.sha256);
  }
  await mkdir(dir, { recursive: true });
  const run = async () => {
    const rows: Record<string, Row[]> = {};
    for (const [key, [table, column]] of Object.entries(tables)) {
      rows[key] = await select<Row>(`SELECT * FROM ${table} WHERE ${column} IN (${quoted(ids)}) ORDER BY ${column}`);
    }
    rows.sourcePolicy = await select<Row>("SELECT * FROM e2e_source_policies_v1 WHERE source_key='de-bverfg'");
    rows.stage = await select<Row>(`SELECT * FROM ingest_stage_jobs WHERE id IN (${quoted(stages.map(row => row.jobId))})`, "worldcons_ingest");
    for (const record of records) {
      const article = rows.article.find(row => row.id === record.id);
      const publication = rows.publication.find(row => row.article_id === record.id);
      const version = rows.version.find(row => row.id === record.version[0]);
      if (!article || !publication || !version || publication.state !== "published" || publication.version_id !== version.id ||
        version.content_hash !== record.version[2]) throw Error("publication_changed:" + record.id);
    }
    const pins = await select<Row>(`SELECT a.id,a.updated_at,p.version_id,p.revision
      FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id WHERE a.id IN (${quoted(ids)})`);
    if (pins.length !== ids.length || pins.some(pin => pin.updated_at !== rows.article.find(row => row.id === pin.id)?.updated_at
      || !rows.publication.some(row => row.article_id === pin.id && row.version_id === pin.version_id && row.revision === pin.revision))) {
      throw Error("capture_heads_changed");
    }
    await writeFile(join(dir, "rows.json"), JSON.stringify({ capturedAt: new Date().toISOString(), auditSha256: sha(auditBytes), rows }, null, 2));
    console.log("Captured ten production snapshots.");
  };
  const archive = async () => {
    for (const [ref, hash] of files) {
      const bytes = await getObject(ref);
      if (sha(bytes) !== hash) throw Error("archive_hash_mismatch");
      await writeFile(join(dir, hash + ".json"), bytes);
    }
    console.log(`Verified ${files.size} production R2 objects.`);
  };
  await Promise.all([run(), archive()]);
}

main().catch(error => {
  // A failed CLI command can contain source text, so report its class only.
  console.error(error instanceof Error && /^[\w:-]+$/u.test(error.message) ? error.message : "capture_failed");
  process.exitCode = 1;
});
