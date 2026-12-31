import { readPublicMetadataState } from "../search-projection/metadata-repair";
import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { ELIGIBLE_PUBLISHED_PREDICATE } from "../search-projection/d1-sync";
import { currentGenerations, e2eRows, enableRequestTableMemo, hasE2ETable, type GenerationRow } from "./generation-state";
import { LEGACY_ID_BATCH_SIZE } from "../d1/json-id-batches";

/** No per-result network calls and no cached eligibility. Failure is unavailable. */
export async function assertPublicSearchFreshness(binding:D1RuntimeDatabase,search:D1RuntimeDatabase,ids:readonly string[]) {
  const unique=[...new Set(ids)];
  if (!unique.length) return;
  // Scope schema presence to this validation, including callers that pass
  // a long-lived D1 binding. Never share policy or approval results.
  const core:D1RuntimeDatabase={prepare: sql => binding.prepare(sql)};
  enableRequestTableMemo(core);
  const batch = { jsonBatching: unique.length > LEGACY_ID_BATCH_SIZE
    ? process.env.WORLDCONS_JSON_GUARD_BATCHING_ENABLED !== "false" : undefined };
  const generations=await currentGenerations(core,unique,batch);
  const metadata=await readPublicMetadataState(core,unique,new Set(generations.keys()),batch);
  const guards=new Map<string,GenerationRow>();
  if (unique.length && await hasE2ETable(search,"e2e_search_generation_guards_v1")) {
    for (let offset=0;offset<unique.length;offset+=80) {
      const part=unique.slice(offset,offset+80);
      for (const row of await e2eRows(search,`SELECT * FROM e2e_search_generation_guards_v1 WHERE article_id IN (${part.map(()=>"?").join(",")})`,...part)) guards.set(String(row.article_id),row);
    }
  }
  for(let offset=0;offset<metadata.size;offset+=80){
    const part=[...metadata.keys()].slice(offset,offset+80);
    const found=await e2eRows(search,`SELECT * FROM search_metadata_guards_v1 WHERE article_id IN (${part.map(()=>"?").join(",")})`,...part);
    for(const id of part){const row=found.find(r=>r.article_id===id),state=metadata.get(id)!;
      if(!row||Number(row.revision)!==Number(state.revision)||Number(row.fencing_token)!==Number(state.fencing_token)||Number(row.tombstone)!==0)throw new Error("e2e.public_metadata_pending");
    }
  }
  for (const id of unique) {
    const g=generations.get(id),guard=guards.get(id);
    if (!g&&!guard) continue; // Legacy corpus remains outside the opt-in cohort.
    if (!g||!guard||!g.input_current||g.expected_publication_state!=="published"||Number(guard.tombstone)!==0
      || guard.generation_id!==g.generation_id||Number(guard.generation_seq)!==Number(g.generation_seq)
      || guard.version_id!==g.expected_version_id||Number(guard.version_revision)!==Number(g.expected_version_revision)
      || guard.publication_id!==g.expected_publication_id||Number(guard.publication_revision)!==Number(g.expected_publication_revision)
      || guard.publication_state!==g.expected_publication_state||guard.policy_version!==g.policy_version
      || guard.projection_input_hash!==g.projection_input_hash) throw new Error("e2e.public_projection_pending");
  }
  // Revalidate role eligibility and numeric attempt ownership in bounded queries.
  const protectedIds=[...generations.keys()];
  for (let offset=0;offset<protectedIds.length;offset+=80) {
    const part=protectedIds.slice(offset,offset+80);
    const eligible=await e2eRows(core,`SELECT p.article_id,o.fencing_token FROM article_publications_p3 p
      JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
      JOIN e2e_generation_heads_v1 h ON h.article_id=p.article_id
      JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=h.generation_id
      WHERE ${ELIGIBLE_PUBLISHED_PREDICATE} AND p.article_id IN (${part.map(()=>"?").join(",")})`,...part);
    for (const id of part) {
      const row=eligible.find(r=>r.article_id===id);
      if (!row||Number(row.fencing_token)!==Number(guards.get(id)!.fencing_token)) throw new Error("e2e.public_projection_pending");
    }
  }
  // Core B could commit while Search guards were being read. Check it again.
  if (unique.length) {
    const latestMetadata=await readPublicMetadataState(core,unique,new Set(generations.keys()),batch);
    for(const [id,before] of metadata){const after=latestMetadata.get(id);if(before.revision!==after?.revision||before.fencing_token!==after?.fencing_token)throw new Error("e2e.public_metadata_changed");}
    const latest=await currentGenerations(core,unique,batch);
    for (const id of unique) {
      const before=generations.get(id),after=latest.get(id);
      if (before?.generation_id!==after?.generation_id || (after&&!after.input_current)) throw new Error("e2e.public_generation_changed");
    }
  }
}

/** Public Core content comes from the approved immutable P3, never mutable drafts. */
export async function overlayPublicGenerationRows(core:D1RuntimeDatabase,rows:GenerationRow[],options:{jsonBatching?:boolean;versionProjection?:"sitemap"|"list"|"page";metadataPolicy?:"omit-unverified"}={}) {
  const sitemap=options.versionProjection==="sitemap";
  // Only explicitly opted-in read surfaces may omit a changing article.
  // Normal public search, detail, and article list reads keep strict exceptions.
  const omitUnverified=sitemap||options.metadataPolicy==="omit-unverified";
  const metadataOptions={jsonBatching:options.jsonBatching,tolerateUnverified:omitUnverified};
  const ids=rows.map(row=>String(row.id)), generations=await currentGenerations(core,ids,options);
  const metadata=await readPublicMetadataState(core,ids,new Set(generations.keys()),metadataOptions);
  if (!generations.size && !metadata.size) return rows;
  // The sitemap only consumes slug, modified-time fields and publishability
  // metadata. Avoid selecting ~20 MB of irrelevant immutable P3 source text
  // when reading hundreds of approved versions on the public XML route.
  // List rows can overlay only the intersection of LIST_COLUMNS and the
  // immutable version schema. Catalog rows with full text keep the full read.
  const versionColumns=options.versionProjection==="sitemap"
    ?"v.id,v.article_id,v.slug,v.summarized_at,v.fetched_at,v.discovered_at,v.source_metadata"
    :(options.versionProjection==="list" || options.versionProjection==="page") && !rows.some(row=>"cleaned_text" in row)
    ?"v.id,v.article_id,v.slug,v.source_key,v.jurisdiction,v.institution_name,v.content_type,v.original_url,v.canonical_url,v.original_language,v.original_title,v.korean_title,v.original_published_at,v.discovered_at,v.fetched_at,v.summarized_at,v.summary_json,v.source_metadata" + (options.versionProjection==="page" ? ",v.content_hash,v.error_metadata" : "")
    :"v.*";
  const legacyVersions=new Map<string,GenerationRow>();
  const metadataVerified=(row:GenerationRow)=>row.status==="verified"&&Number(row.revision)===Number(row.applied_revision);
  const legacyIds=[...metadata].filter(([,state])=>metadataVerified(state)).map(([id])=>id);
  for(let offset=0;offset<legacyIds.length;offset+=80){
    const part=legacyIds.slice(offset,offset+80);
    const found=await e2eRows(core,`SELECT ${versionColumns} FROM article_publications_p3 p
      JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id
      WHERE ${ELIGIBLE_PUBLISHED_PREDICATE} AND p.article_id IN (${part.map(()=>"?").join(",")})`,...part);
    for(const version of found)legacyVersions.set(String(version.article_id),version);
  }
  const versions=new Map<string,GenerationRow>();
  const valid=[...generations.values()].filter(g=>g.input_current&&g.expected_publication_state==="published");
  for (let offset=0;offset<valid.length;offset+=80) {
    const part=valid.slice(offset,offset+80);
    const found=await e2eRows(core,`SELECT ${versionColumns} FROM article_content_versions_p3 v
      JOIN article_publications_p3 p ON p.version_id=v.id AND p.article_id=v.article_id
      WHERE ${ELIGIBLE_PUBLISHED_PREDICATE} AND v.id IN (${part.map(()=>"?").join(",")})`,...part.map(g=>g.expected_version_id));
    for (const version of found) versions.set(String(version.id),version);
  }
  const result:GenerationRow[]=[];
  const latest=await currentGenerations(core,ids,options);
  const latestMetadata=await readPublicMetadataState(core,ids,new Set(latest.keys()),metadataOptions);
  const changedMetadata=new Set<string>();
  for(const [id,before] of metadata){
    const after=latestMetadata.get(id);
    if(before.revision!==after?.revision||before.fencing_token!==after?.fencing_token){
      if (!omitUnverified) throw new Error("e2e.public_metadata_changed");
      changedMetadata.add(id);
    }
  }
  if(omitUnverified)for(const id of latestMetadata.keys())if(!metadata.has(id))changedMetadata.add(id);
  for (const row of rows) {
    if(omitUnverified){
      const id=String(row.id),before=metadata.get(id),after=latestMetadata.get(id);
      if(changedMetadata.has(id)||(before&&!metadataVerified(before))||(after&&!metadataVerified(after)))continue;
    }
    const g=generations.get(String(row.id));
    const current=latest.get(String(row.id));
    if (g?.generation_id!==current?.generation_id || (current&&!current.input_current)) continue;
    if (!g && !metadata.has(String(row.id))) { result.push(row); continue; }
    const version=g ? (g.input_current&&g.expected_publication_state==="published" ? versions.get(String(g.expected_version_id)) : undefined) : legacyVersions.get(String(row.id));
    if (!version) continue;
    const approved={...row};
    for (const column of Object.keys(row)) if (column in version && !["id","created_at","updated_at","article_tags"].includes(column)) {
      const value=version[column];
      approved[column]=["summary_json","source_metadata","case_metadata_snapshot","case_identifiers_snapshot"].includes(column)
        && typeof value==="string" ? JSON.parse(value) : value;
    }
    result.push(approved);
  }
  return result;
}
