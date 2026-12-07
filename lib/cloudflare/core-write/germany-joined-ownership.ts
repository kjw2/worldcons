import { caseNumberKey } from "@/lib/search/case-number";
import type { GermanJoinedTarget } from "@/lib/ingest/germany-legacy-correction";

const key = (value: string) =>
  `lower(replace(replace(replace(replace(trim(${value}),' ',''),'/',''),char(160),''),char(9),''))`;
const json = (value: string) => `CASE WHEN json_valid(${value}) THEN ${value} END`;
const docketPaths = ["caseNumber", "case_number", "docketNumber", "docket_number", "docket", "decisionNumber", "resolutionNumber"];

function docketMetadata(column: string) {
  const paths = [...docketPaths, ...docketPaths.map(path => "sourceInventory." + path)];
  return `EXISTS(SELECT 1 FROM json_each(json_array(${paths.map(path => `json_extract(${json(column)},'$.${path}')`).join(",")}))
    WHERE ${key("value")} IN (SELECT key FROM wanted))
    OR EXISTS(SELECT 1 FROM json_each(${json(column)},'$.bverfgJoinedDockets.dockets')
      WHERE ${key("value")} IN (SELECT key FROM wanted))`;
}

/** All indexed owners of the same dated decision, plus globally unique URL/identity claims. */
export function germanJoinedOwnerConflict(target: Pick<GermanJoinedTarget, "id" | "slug" | "url" | "urlCandidateEcli" | "date" | "dockets">) {
  const path = new URL(target.url).pathname.toLowerCase();
  const shortPath = path.slice(path.lastIndexOf("/") + 1).replace(/\.html$/u, "");
  const identity = target.urlCandidateEcli.toLowerCase();
  const url = (column: string) => {
    const stem = `lower(substr(${column},1,min(instr(${column}||'?','?'),instr(${column}||'#','#'))-1))`;
    return `(substr(${stem},-${path.length})=(SELECT path FROM decision) OR ${stem}=(SELECT short FROM decision))`;
  };
  const ecli = (column: string, field = "$.ecli") =>
    `lower(trim(json_extract(${json(column)},'${field}')))=(SELECT ecli FROM decision)`;
  const dated = (alias: string) => `${alias}.source_key='de-bverfg' AND substr(${alias}.original_published_at,1,10)=(SELECT date FROM decision)`;
  const snapshot = "CASE WHEN i.type='object' THEN i.value ELSE '{}' END";
  const snapshotType = `coalesce(json_extract(${snapshot},'$.identifier_type'),json_extract(${snapshot},'$.type'))`;
  const snapshotKey = `coalesce(json_extract(${snapshot},'$.normalized_value'),json_extract(${snapshot},'$.normalizedValue'),
    json_extract(${snapshot},'$.raw_value'),json_extract(${snapshot},'$.value'))`;
  return {
    sql: `WITH wanted(key) AS (SELECT value FROM json_each(?)),
      decision(id,slug,date,path,short,ecli,ecli_key,canonical) AS (VALUES (?,?,?,?,?,?,?,?))
    SELECT a.id FROM articles a WHERE a.id<>(SELECT id FROM decision) AND (
      a.slug=(SELECT slug FROM decision) OR a.canonical_url=(SELECT canonical FROM decision) OR a.original_url=(SELECT canonical FROM decision)
      OR (a.source_key='de-bverfg' AND (
        ${url("a.canonical_url")} OR ${url("a.original_url")}
        OR ${ecli("a.source_metadata")} OR ${ecli("a.source_metadata", "$.sourceInventory.ecli")}
      OR EXISTS(SELECT 1 FROM case_identifiers_v1 i WHERE i.article_id=a.id AND i.source_key='de-bverfg' AND i.identifier_type='ecli'
        AND (lower(i.raw_value)=(SELECT ecli FROM decision) OR lower(i.normalized_value)=(SELECT ecli_key FROM decision)))
      OR (${dated("a")} AND (
        ${key("a.case_key")} IN (SELECT key FROM wanted) OR ${docketMetadata("a.source_metadata")}
        OR EXISTS(SELECT 1 FROM case_identifiers_v1 i WHERE i.article_id=a.id AND i.source_key='de-bverfg'
          AND i.identifier_type IN ('docket','case_key') AND
          (${key("i.normalized_value")} IN (SELECT key FROM wanted) OR ${key("i.raw_value")} IN (SELECT key FROM wanted)))))
      OR EXISTS(SELECT 1 FROM article_publications_p3 p JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
        WHERE p.article_id=a.id AND p.state='published' AND (
          ${url("v.canonical_url")} OR ${url("v.original_url")}
          OR ${ecli("v.source_metadata")} OR ${ecli("v.source_metadata", "$.sourceInventory.ecli")} OR ${ecli("v.case_metadata_snapshot")}
          OR EXISTS(SELECT 1 FROM json_each(${json("v.case_identifiers_snapshot")}) i
            WHERE ${snapshotType}='ecli' AND lower(${snapshotKey}) IN (SELECT ecli_key FROM decision UNION SELECT ecli FROM decision))
          OR (${dated("v")} AND (
            ${key("v.case_key")} IN (SELECT key FROM wanted) OR ${docketMetadata("v.source_metadata")}
            OR EXISTS(SELECT 1 FROM json_each(${json("v.case_identifiers_snapshot")}) i
              WHERE ${snapshotType} IN ('docket','case_key') AND ${key(snapshotKey)} IN (SELECT key FROM wanted))))))
      OR EXISTS(SELECT 1 FROM bverfg_neuris_promotions_v1 n WHERE n.article_id=a.id AND (
        lower(n.ecli)=(SELECT ecli FROM decision) OR ${url("n.canonical_url")}
        OR (substr(n.decision_date,1,10)=(SELECT date FROM decision) AND EXISTS(
          SELECT 1 FROM json_each(n.docket_keys) WHERE ${key("value")} IN (SELECT key FROM wanted)))))
    )))`,
    args: [JSON.stringify(target.dockets.map(docket => caseNumberKey("de-bverfg", docket))),
      target.id, target.slug, target.date, path, `https://www.bverfg.de/e/${shortPath}`, identity, identity.replace(/[^a-z0-9]/gu, ""), target.url],
  };
}
