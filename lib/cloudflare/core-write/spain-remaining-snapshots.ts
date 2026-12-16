import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { allPredicates } from "@/lib/cloudflare/e2e/sql-predicates";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { SPAIN_CORRECTION_SOURCE } from "@/lib/ingest/spain-published-correction";

export type SpainSnapshotRow = Record<string, unknown>;
export const spainSnapshotTables = {
  a: ["articles", "id"],
  p: ["article_publications_p3", "article_id"],
  v: ["article_content_versions_p3", "id"],
  h: ["article_version_heads_p3", "article_id"],
  h4: ["article_revision_heads_v4", "article_id"],
  gh: ["e2e_generation_heads_v1", "article_id"],
  g: ["e2e_generations_v1", "generation_id"],
  pr: ["e2e_generation_progress_v1", "generation_id"],
  ev: ["e2e_approval_evidence_v1", "approval_key"],
  out: ["e2e_search_repair_outbox_v1", "generation_id"],
  catalog: ["case_catalog_publications_v1", "article_id"],
} as const;
export type SpainSnapshot = Record<keyof typeof spainSnapshotTables, SpainSnapshotRow | null>;
export type SpainSnapshotHashes = Record<keyof SpainSnapshot, string | null>;
export type SpainRead = (sql: string, ...values: string[]) => Promise<SpainSnapshotRow[]>;

export async function readSpainSnapshot(read: SpainRead, id: string): Promise<SpainSnapshot> {
  async function by(key: keyof SpainSnapshot, value: unknown) {
    if (typeof value !== "string" || !value) return null;
    const [table, column] = spainSnapshotTables[key];
    const rows = await read(`SELECT * FROM ${table} WHERE ${column}=? LIMIT 2`, value);
    if (rows.length > 1) throw Error("spain_remaining.multiple_snapshot_rows:" + key);
    return rows[0] ?? null;
  }
  const [a, p, h, h4, gh, catalog] = await Promise.all([
    by("a", id), by("p", id), by("h", id), by("h4", id), by("gh", id), by("catalog", id),
  ]);
  const generationId = gh?.generation_id;
  const [v, g, pr, out] = await Promise.all([
    by("v", p?.version_id), by("g", generationId), by("pr", generationId), by("out", generationId),
  ]);
  return { a, p, v, h, h4, gh, g, pr, ev: await by("ev", g?.approval_key), out, catalog };
}

export async function hashSpainSnapshot(snapshot: SpainSnapshot): Promise<SpainSnapshotHashes> {
  const hashes = {} as SpainSnapshotHashes;
  await Promise.all((Object.keys(spainSnapshotTables) as (keyof SpainSnapshot)[]).map(async key => {
    const row = snapshot[key];
    if (row !== null && (!row || typeof row !== "object" || Array.isArray(row))) {
      throw Error("spain_remaining.invalid_snapshot:" + key);
    }
    hashes[key] = row === null ? null : await sha256Canonical(row);
  }));
  return hashes;
}

export async function assertSpainSnapshotHashes(snapshot: SpainSnapshot, expected: SpainSnapshotHashes, scope: string) {
  const hashes = await hashSpainSnapshot(snapshot);
  for (const key of Object.keys(spainSnapshotTables) as (keyof SpainSnapshot)[]) {
    if (hashes[key] !== expected[key]) throw Error(`spain_remaining.${scope}_snapshot_changed:${key}`);
  }
}

// Match HJ by exact path or recorded HJ identity, including query/fragment,
// locale variants and :443. Also catch a public owner with another source key.
const hjUrl = (column: "canonical_url" | "original_url") =>
  `replace(lower(rtrim(substr(${column},1,min(instr(${column}||'?','?'),instr(${column}||'#','#'))-1),'/')),
  'https://hj.tribunalconstitucional.es:443/','https://hj.tribunalconstitucional.es/')`;
const pathMatch = (column: "canonical_url" | "original_url") =>
  `(instr(${hjUrl(column)},'https://hj.tribunalconstitucional.es/')=1 AND ${hjUrl(column)} LIKE ?)`;
export const spainRemainingOwnerFilter = `(${pathMatch("canonical_url")} OR ${pathMatch("original_url")}
  OR (source_key=? AND CAST(CASE WHEN json_valid(source_metadata) THEN json_extract(source_metadata,'$.hjId') END AS TEXT)=?))`;
export const spainRemainingOwnerArgs = (hj: number) =>
  [`%/resolucion/show/${hj}`, `%/resolucion/show/${hj}`, SPAIN_CORRECTION_SOURCE, String(hj)];

export const spainRemainingAliases: Readonly<Record<number, string>> = {
  32086: "4db181a0-e676-4f5b-8605-cbcc4d9ca8a3",
  32095: "911de19f-a80d-4702-a2e7-7dfb39b84875",
  32102: "4b139529-3431-4794-82e0-e552e91ee195",
  32103: "facb3a5f-21d9-4cf4-a936-f63b6c7a2e5c",
  32106: "bac3c408-6e60-4cdb-b489-c3ed06146b71",
  32107: "a314a607-112d-4c52-912f-b7ff51489c0e",
  32109: "1d16aaba-01d8-4be9-a6d1-638a1b974d49",
  32119: "4989743b-b2df-41c8-a082-eb0212265d9e",
};

export async function assertSpainAliasSearchAbsent(read: SpainRead, aliasId: string) {
  const [row] = await read(`SELECT
    (SELECT count(*) FROM search_documents WHERE article_id=?1) AS docs,
    (SELECT count(*) FROM search_fts WHERE article_id=?1) AS fts`, aliasId);
  if (!row || row.docs !== 0 || row.fts !== 0) throw Error("spain_remaining.alias_search_present");
}

export async function assertSpainUnpublishedAliasHistoryAbsent(read: SpainRead, aliasId: string) {
  const [row] = await read(`SELECT
    (SELECT count(*) FROM article_content_versions_p3 WHERE article_id=?1) AS versions,
    (SELECT count(*) FROM e2e_generations_v1 WHERE article_id=?1) AS generations`, aliasId);
  if (!row || row.versions !== 0 || row.generations !== 0) throw Error("spain_remaining.unpublished_alias_history_present");
}

/** Positive row guards include all observed columns. The caller adds absence
 * predicates for rows without a snapshot before changing either head. */
export function spainRemainingSnapshotGuards(db: D1RuntimeDatabase, token: string, snapshot: SpainSnapshot) {
  return (Object.keys(spainSnapshotTables) as (keyof SpainSnapshot)[]).flatMap(key => {
    const row = snapshot[key];
    if (!row) return [];
    const [table] = spainSnapshotTables[key];
    const columns = Object.keys(row);
    if (!columns.length || columns.length >= 100 || columns.some(column => !/^[a-z_][a-z0-9_]*$/u.test(column))) {
      throw Error("spain_remaining.snapshot_columns:" + key);
    }
    return [db.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion)
      VALUES (?, EXISTS(SELECT 1 FROM ${table} WHERE ${allPredicates(columns.map(column => `"${column}" IS ?`))}))`)
      .bind(token + ":" + key, ...columns.map(column => row[column]))];
  });
}
