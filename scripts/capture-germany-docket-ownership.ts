/** Read-only, cursor-bounded production ownership and proof inventory. */
import { writeFile } from "node:fs/promises";
import { select } from "./audit-germany-published-sources";
import { captureDir } from "./capture-germany-joined-dockets";

type Row = Record<string, unknown>;

async function page(sql: string) {
  const rows: Row[] = [];
  let cursor = "";
  for (;;) {
    const batch = await select<Row>(sql.replace(":cursor", "'" + cursor + "'") + " LIMIT 150");
    rows.push(...batch);
    if (batch.length < 150) return rows;
    cursor = String(batch.at(-1)!.id);
    if (!/^[0-9a-f-]{36}$/u.test(cursor)) throw Error("invalid_owner_cursor");
  }
}

const meta = (column: string) => `json_extract(CASE WHEN json_valid(${column}) THEN ${column} END,'$.caseNumber') case_number,
  json_extract(CASE WHEN json_valid(${column}) THEN ${column} END,'$.docketNumber') docket_number,
  json_extract(CASE WHEN json_valid(${column}) THEN ${column} END,'$.bverfgJoinedDockets.dockets') joined,
  json_extract(CASE WHEN json_valid(${column}) THEN ${column} END,'$.ecli') ecli`;

async function main() {
  const results = await Promise.allSettled([
    page(`SELECT a.id,a.original_url,a.canonical_url,a.original_published_at,a.case_key,${meta("a.source_metadata")},
      c.state catalog_state
      FROM articles a LEFT JOIN case_catalog_publications_v1 c ON c.article_id=a.id
      WHERE a.source_key='de-bverfg' AND a.id>:cursor ORDER BY a.id`),
    page(`SELECT p.article_id id,p.state,v.original_url,v.canonical_url,v.original_published_at,v.case_key,
      ${meta("v.source_metadata")},v.case_identifiers_snapshot
      FROM article_publications_p3 p JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
      WHERE v.source_key='de-bverfg' AND p.article_id>:cursor ORDER BY p.article_id`),
    page(`SELECT id,article_id,raw_value,normalized_value,identifier_type,identifier_scope FROM case_identifiers_v1
      WHERE source_key='de-bverfg' AND identifier_type IN ('docket','ecli','case_key') AND id>:cursor ORDER BY id`),
    select<Row>("SELECT * FROM bverfg_neuris_promotions_v1 ORDER BY article_id LIMIT 64"),
    select<Row>(`SELECT g.policy_version,count(*) count FROM e2e_generation_heads_v1 h
      JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id JOIN e2e_generation_progress_v1 p ON p.generation_id=h.generation_id
      WHERE p.state='completed_verified' AND g.source_key IN ('de-bverfg','es-tribunal-constitucional') GROUP BY g.policy_version`),
    select<Row>(`SELECT name,sql FROM sqlite_master WHERE type='index' AND tbl_name IN ('articles','case_identifiers_v1') AND sql LIKE '%unique%'
      UNION ALL SELECT name,sql FROM sqlite_master WHERE type='table' AND name='case_identifiers_v1'`),
  ]);
  const data = results.map(result => {
    if (result.status === "rejected") throw Error("ownership_inventory_failed");
    return result.value;
  });
  const [article, publication, identifiers, neuris, completedProofs, schema] = data;
  await writeFile(captureDir + "/ownership.json", JSON.stringify({ capturedAt: new Date().toISOString(),
    article, publication, identifiers, neuris, completedProofs, schema }));
  console.log(data.map(rows => rows.length).join(" "));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
