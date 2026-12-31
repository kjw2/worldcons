import { readBatchedByIds } from "../d1/json-id-batches";
import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { SEARCH_PROJECTION_VERSION } from "../search-projection/types";
import { FTS_INPUT_VERSION, PROJECTION_INPUT_SCHEMA, sha256Canonical, REMOVAL_AUTHORITY_POLICY } from "./contracts";
import { CURRENT_GENERATION_SQL } from "./search-repair-dispatcher";

export type GenerationRow = Record<string, unknown>;
export async function e2eRows(db: D1RuntimeDatabase, sql: string, ...values: unknown[]) {
  const result = await db.prepare(sql).bind(...values).all<GenerationRow>();
  if (result.success === false || result.error || !Array.isArray(result.results)) throw new Error("e2e.read_unavailable");
  return result.results;
}
// Registered only for the per-GET wrapper or one public search validation.
const knownTables = new WeakMap<D1RuntimeDatabase, Set<string>>();
export function enableRequestTableMemo(db: D1RuntimeDatabase) {
  knownTables.set(db, new Set());
}
export async function hasE2ETable(db: D1RuntimeDatabase, name: string) {
  // Probe exactly the named main-schema table. Never retain its presence
  // across requests or skip the second generation/metadata check.
  if (name === "e2e_generation_heads_v1" || name === "search_metadata_policy_v1") {
    if (knownTables.get(db)?.has(name)) return true;
    try {
      // Distinguish a successful negative result from an unsupported
      // table-valued pragma. Recheck absence during the second pass.
      const [row] = await e2eRows(db, "SELECT (SELECT name FROM pragma_table_list(?) WHERE schema='main' AND type='table' AND name=? LIMIT 1) AS name", name, name);
      if (row?.name === null) return false;
      if (row?.name === name) {
        knownTables.get(db)?.add(name);
        return true;
      }
    } catch { /* older SQLite runtimes use the original schema query */ }
  }
   return (await e2eRows(db,"SELECT name FROM sqlite_master WHERE type='table' AND name=?",name))
    .some((row) => row.name === name);
}
export function generationProjectionHash(g: GenerationRow, tags: unknown, reviewState: unknown) {
  return sha256Canonical({ schema:PROJECTION_INPUT_SCHEMA,articleId:g.article_id,
    versionId:g.expected_version_id,versionRevision:Number(g.expected_version_revision),
    approvalSnapshotHash:g.approval_snapshot_hash,publicationId:g.expected_publication_id,
    publicationRevision:Number(g.expected_publication_revision),publicationState:g.expected_publication_state,
    tags:g.policy_version===REMOVAL_AUTHORITY_POLICY?[]:tags,reviewState:g.policy_version===REMOVAL_AUTHORITY_POLICY?null:reviewState ?? null,projectionVersion:SEARCH_PROJECTION_VERSION,ftsInputVersion:FTS_INPUT_VERSION });
}
export const GENERATION_TAG_SNAPSHOT_SQL = `(SELECT json_group_array(json_object('tag_id',tag_id,'confidence',confidence,'slug',slug,'name',name,
        'normalized_name',normalized_name,'type',type)) FROM (SELECT at.tag_id,at.confidence,t.slug,t.name,t.normalized_name,t.type
        FROM article_tags at LEFT JOIN tags t ON t.id=at.tag_id WHERE at.article_id=g.article_id ORDER BY at.tag_id COLLATE BINARY))`;

export async function generationInputCurrent(row: GenerationRow) {
  return Number(row.identity_current)===1
      && (row.expected_publication_state!=="published"
        || !["needs_review","needs_triage","closed_private","rejected","blocked"].includes(String(row.review_state)))
      && await generationProjectionHash(row,JSON.parse(String(row.tag_snapshot)),row.review_state)===row.projection_input_hash;
}

export async function currentGenerations(db: D1RuntimeDatabase, ids: readonly string[], options: { jsonBatching?: boolean } = {}) {
  const found = new Map<string,GenerationRow>();
  // The result is keyed by article id, so duplicate inputs cannot change it.
  // Deduplicate first so repeated keys (for example a projection without `id`)
  // cannot multiply the bounded JSON1 guard reads.
  const uniqueIds=[...new Set(ids)];
  if (!uniqueIds.length || !await hasE2ETable(db,"e2e_generation_heads_v1")) return found;
  const select=`SELECT g.*,a.review_state,
      CASE WHEN ${CURRENT_GENERATION_SQL} THEN 1 ELSE 0 END AS identity_current,
      ${GENERATION_TAG_SNAPSHOT_SQL} AS tag_snapshot`;
  const generationJoins=`JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id
      LEFT JOIN articles a ON a.id=g.article_id`;
  const rows=await readBatchedByIds({
    ids:uniqueIds,
    jsonBatching: options.jsonBatching,
    readJsonBatch:(payload,limit)=>e2eRows(db,`${select}
      FROM json_each(?) AS ids
      JOIN e2e_generation_heads_v1 h ON h.article_id=ids.value
      ${generationJoins} LIMIT ?`,payload,limit),
    readLegacyBatch:(part)=>e2eRows(db,`${select}
      FROM e2e_generation_heads_v1 h ${generationJoins}
      WHERE h.article_id IN (${part.map(()=>"?").join(",")})`,...part),
  });
  for (const row of rows) {
    row.input_current=await generationInputCurrent(row);
    found.set(String(row.article_id),row);
  }
  return found;
}
