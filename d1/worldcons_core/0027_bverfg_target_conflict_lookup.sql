-- Preserve the original full-corpus promotion guard. Scope the four
-- ordinary website/catalog write guards to the exact changed article instead
-- of materializing aliases for the entire German corpus on every write.
-- @d1-verify {"type":"index","name":"case_identifiers_article_type_idx","sqlIncludes":["article_id","identifier_type"]}
CREATE INDEX IF NOT EXISTS case_identifiers_article_type_idx
  ON case_identifiers_v1(article_id,identifier_type);

-- @d1-verify {"type":"view","name":"bverfg_neuris_target_conflicts_v2","sqlIncludes":["id=owner.id"]}
CREATE VIEW IF NOT EXISTS bverfg_neuris_target_conflicts_v2 AS
SELECT owner.id FROM articles owner WHERE owner.source_key='de-bverfg'
  AND EXISTS (SELECT a.id
FROM (WITH website AS (
  SELECT id, CASE WHEN substr(original_published_at,5,1)='-' AND substr(original_published_at,8,1)='-'
    AND length(substr(original_published_at,1,10))=10
    AND replace(substr(original_published_at,1,10),'-','') NOT GLOB '*[^0-9]*'
    THEN substr(original_published_at,1,10) END AS decision_date, case_key,
    CASE WHEN json_valid(source_metadata) THEN source_metadata ELSE '{}' END AS metadata,
    lower(canonical_url) AS canonical_url, lower(original_url) AS original_url
  FROM articles WHERE source_key='de-bverfg' AND id=owner.id
), urls AS (
  SELECT w.id,w.decision_date,u.value AS url,
    substr(u.value,9,instr(substr(u.value,9)||'/','/')-1) AS host
  FROM website w, json_each(json_array(w.canonical_url,w.original_url)) u
), paths AS (
  SELECT id,decision_date,url,
    substr(url,instr(url,'/shareddocs/entscheidungen/')+length('/shareddocs/entscheidungen/')) AS path
  FROM urls WHERE substr(url,1,8)='https://'
    AND substr(url,9+length(host),length('/shareddocs/entscheidungen/'))='/shareddocs/entscheidungen/'
    AND (host IN ('bundesverfassungsgericht.de','bverfg.de') OR substr(host,-length('.bundesverfassungsgericht.de'))='.bundesverfassungsgericht.de'
      OR substr(host,-length('.bverfg.de'))='.bverfg.de')
), stems AS (
  SELECT id,decision_date,path,
    substr(path,12,10) AS prefix,
    substr(substr(path,23),1,instr(substr(path,23)||'.','.')-1) AS tail
  FROM paths WHERE substr(path,3,1)='/' AND substr(path,8,1)='/' AND substr(path,11,1)='/' AND substr(path,22,1)='_'
    AND substr(path,4,2)='20' AND substr(path,12,2) NOT GLOB '*[^a-z]*'
    AND substr(path,14,8) NOT GLOB '*[^0-9]*'
), docket_stems AS (
  SELECT id,decision_date,prefix,substr(tail,1, min(instr(tail||'?','?'),instr(tail||'#','#'))-1) AS stem FROM stems
  WHERE substr(path,4,4)=substr(prefix,3,4) AND substr(path,9,2)=substr(prefix,7,2)
), metadata_aliases AS (
  SELECT w.id,w.decision_date,CASE WHEN fields.key='ecli' THEN 'ecli' ELSE 'docket' END AS kind,fields.value
    FROM website w, json_each(json_array(w.metadata,json_extract(w.metadata,'$.sourceInventory'),
      json_extract(w.metadata,'$.case'),json_extract(w.metadata,'$.sourceMetadata'))) AS containers,
      json_each(CASE WHEN containers.type='object' THEN containers.value ELSE '{}' END) AS fields
    WHERE fields.type='text' AND fields.key IN ('ecli','caseNumber','case_number','docketNumber','docket',
      'docket_number','decisionNumber','resolutionNumber')
  UNION ALL SELECT w.id,w.decision_date,'docket',d.value
    FROM website w, json_each(json_array(json_extract(w.metadata,'$.fileNumbers'),json_extract(w.metadata,'$.dockets'),
      json_extract(w.metadata,'$.case.fileNumbers'),json_extract(w.metadata,'$.case.dockets'))) AS containers,
      json_each(CASE WHEN containers.type='array' THEN containers.value ELSE '[]' END) AS d WHERE d.type='text'
), aliases AS (
  SELECT w.id,w.decision_date,CASE WHEN fields.key=2 THEN 'docket' ELSE 'url' END AS kind,fields.value
    FROM website w, json_each(json_array(w.canonical_url,w.original_url,w.case_key)) fields
  UNION ALL SELECT u.id,coalesce(u.decision_date,substr(u.prefix,3,4)||'-'||substr(u.prefix,7,2)||'-'||substr(u.prefix,9,2)),
    CASE WHEN fields.key=0 THEN 'ecli' ELSE 'compact' END,fields.value
    FROM docket_stems u, json_each(json_array('ecli:de:bverfg:'||substr(u.prefix,3,4)||':'||u.prefix||'.'||u.stem,u.stem)) fields
  UNION ALL SELECT id,decision_date,kind,value FROM metadata_aliases
  UNION ALL SELECT w.id,w.decision_date,CASE WHEN ci.identifier_type='ecli' THEN 'ecli' ELSE 'docket' END,fields.value
    FROM website w JOIN case_identifiers_v1 ci ON ci.article_id=w.id
    JOIN json_each(json_array(ci.normalized_value,CASE WHEN ci.raw_value<>ci.normalized_value THEN ci.raw_value END)) fields
    WHERE ci.source_key='de-bverfg' AND ci.identifier_type IN ('ecli','docket','case_key')
), compacted AS (
  SELECT id, decision_date, kind,
    lower(replace(replace(replace(replace(replace(trim(value),' ',''),char(9),''),char(10),''),char(13),''),char(160),'')) AS value
  FROM aliases WHERE value IS NOT NULL
), docket_values AS (
  SELECT id, decision_date, kind,
    CASE WHEN kind='docket' THEN substr(value,min(
      instr(value||'1bv','1bv'),instr(value||'2bv','2bv'))) ELSE value END AS value
  FROM compacted WHERE kind='compact' OR (kind='docket' AND instr(value,'/')>0)
), docket_parts AS (
  SELECT id, decision_date, kind, value,
    CASE WHEN kind='compact' THEN substr(value,1,length(value)-2)
      ELSE substr(value,1,instr(value,'/')-1) END AS docket_number,
    CASE WHEN kind='compact' THEN substr(value,-2) ELSE substr(value,instr(value,'/')+1) END AS docket_year
  FROM docket_values
), docket_digits AS (
  SELECT *, ltrim(substr(docket_number,2),'abcdefghijklmnopqrstuvwxyz') AS digits FROM docket_parts
)
SELECT id,decision_date,kind,value FROM compacted WHERE kind!='compact'
UNION ALL
SELECT id,decision_date,'docket',
  substr(docket_number,1,length(docket_number)-length(digits))||cast(digits AS INTEGER)
    ||CASE WHEN length(docket_year)>=4 AND substr(docket_year,1,4) NOT GLOB '*[^0-9]*' THEN substr(docket_year,3,2) ELSE substr(docket_year,1,2) END
FROM docket_digits WHERE docket_number GLOB '[12]bv*' AND digits GLOB '[0-9]*' AND digits NOT GLOB '*[^0-9]*') a JOIN bverfg_neuris_promotions_v1 p
  ON a.id<>p.article_id AND (
    (a.kind='ecli' AND a.value=p.ecli) OR (a.kind='url' AND a.value=lower(p.canonical_url))
    OR (a.kind='docket' AND a.decision_date=p.decision_date
      AND a.value IN (SELECT value FROM json_each(p.docket_keys)))
  ));

DROP TRIGGER IF EXISTS bverfg_neuris_website_insert_v1;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_website_insert_v1","sqlIncludes":["bverfg_neuris_target_conflicts_v2"]}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_website_insert_v1 AFTER INSERT ON articles
WHEN NEW.source_key='de-bverfg' AND EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1)
  AND EXISTS (SELECT 1 FROM bverfg_neuris_target_conflicts_v2 WHERE id=NEW.id)
BEGIN SELECT raise(ABORT,'bverfg_neuris_identity_conflict'); END;

DROP TRIGGER IF EXISTS bverfg_neuris_website_update_v1;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_website_update_v1","sqlIncludes":["bverfg_neuris_target_conflicts_v2"]}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_website_update_v1
AFTER UPDATE OF source_key,canonical_url,original_url,original_published_at,case_key,source_metadata ON articles
WHEN NEW.source_key='de-bverfg' AND EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1)
  AND EXISTS (SELECT 1 FROM bverfg_neuris_target_conflicts_v2 WHERE id=NEW.id)
BEGIN SELECT raise(ABORT,'bverfg_neuris_identity_conflict'); END;

DROP TRIGGER IF EXISTS bverfg_neuris_catalog_insert_v1;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_catalog_insert_v1","sqlIncludes":["bverfg_neuris_target_conflicts_v2"]}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_catalog_insert_v1 AFTER INSERT ON case_identifiers_v1
WHEN NEW.source_key='de-bverfg' AND NEW.identifier_type IN ('ecli','docket','case_key')
  AND EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1)
  AND EXISTS (SELECT 1 FROM bverfg_neuris_target_conflicts_v2 WHERE id=NEW.article_id)
BEGIN SELECT raise(ABORT,'bverfg_neuris_identity_conflict'); END;

DROP TRIGGER IF EXISTS bverfg_neuris_catalog_update_v1;
-- @d1-verify {"type":"trigger","name":"bverfg_neuris_catalog_update_v1","sqlIncludes":["bverfg_neuris_target_conflicts_v2"]}
CREATE TRIGGER IF NOT EXISTS bverfg_neuris_catalog_update_v1 AFTER UPDATE ON case_identifiers_v1
WHEN NEW.source_key='de-bverfg' AND NEW.identifier_type IN ('ecli','docket','case_key')
  AND EXISTS (SELECT 1 FROM bverfg_neuris_promotions_v1)
  AND EXISTS (SELECT 1 FROM bverfg_neuris_target_conflicts_v2 WHERE id=NEW.article_id)
BEGIN SELECT raise(ABORT,'bverfg_neuris_identity_conflict'); END;
