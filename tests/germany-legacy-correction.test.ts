import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { publishGermanCompleteSourceInD1, publishGermanCompleteRubrumInD1, publishGermanEcliCorrectionInD1, publishGermanJoinedDocketsInD1, publishGermanLegacyCorrectionInD1, publishGermanDissentSummaryInD1, publishGermanSourceFlagSummaryInD1, transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import { consumeSearchRepair } from "@/lib/cloudflare/e2e/search-repair-consumer";
import { verifySearchRepair } from "@/lib/cloudflare/e2e/search-verification";
import { GERMANY_LEGACY_POLICY, germanJoinedManifest, germanManifest, germanSnapshotTables, isGermanSummaryOnly, isGermanEditorial, verifyGermanArchives, type GermanRow, type GermanTarget } from "@/lib/ingest/germany-legacy-correction";
import { GERMANY_JOINED_POLICY } from "@/lib/ingest/germany-joined-dockets";
import { caseNumberKey } from "@/lib/search/case-number";
import { GERMANY_COMPLETE_SOURCE_POLICY, germanCompleteManifest, germanRubrumManifest, germanCompleteTarget } from "@/lib/ingest/germany-complete-source";
import { germanOfficialRubrum } from "@/lib/ingest/germany-rubrum-recovery";
import { GERMANY_ECLI_POLICY, germanEcliManifest } from "@/lib/ingest/germany-ecli-correction";
import { GERMANY_DISSENT_SUMMARY_POLICY, germanDissentSummaryManifest, germanDissentSection } from "@/lib/ingest/germany-dissent-summary";
import { GERMANY_SOURCE_FLAG_SUMMARY_POLICY, germanSourceFlagSummaryManifest } from "@/lib/ingest/germany-source-flag-summary";
import { handleWorldconsSearchRequest } from "@/lib/integrations/cclrag2/provider-handler";
import { runVectorRankedSearchPage } from "@/lib/cloudflare/search-vector/ranked";
import { createContentHash } from "@/lib/utils/hash";
import { approval, input, SqliteD1 } from "./helpers/e2e-core-fixture";

const dir = ".wrangler/germany-legacy-corrections";
const hasCapture = existsSync(join(dir, "rows.json"));
const completeDir = ".wrangler/germany-complete-decisions";
const hasCompleteCapture = existsSync(join(completeDir, "rows.json"));
const completenessDir = ".wrangler/germany-source-completeness/replacement";
const hasCompletenessCapture = existsSync(join(completenessDir, "rows.json"));
const ecliDir = ".wrangler/germany-ecli";
const hasEcliCapture = existsSync(join(ecliDir, "rows.json"));
const joinedDir = ".wrangler/germany-joined-dockets";
const dissentDir = ".wrangler/germany-dissent-summary";
const hasDissentCapture = existsSync(join(dissentDir, "rows.json"));
const sourceFlagDir = ".wrangler/germany-source-flag-summary";
const hasSourceFlagCapture = existsSync(join(sourceFlagDir, "rows.json"));
const sourceVariantDir = ".wrangler/germany-source-variant-summary";
const hasSourceVariantCapture = existsSync(join(sourceVariantDir, "rows.json"));
const citationVariantDir = ".wrangler/germany-citation-variant-summary";
const hasCitationVariantCapture = existsSync(join(citationVariantDir, "rows.json"));
const editorialDir = ".wrangler/germany-final-source";
const hasEditorialCapture = existsSync(join(editorialDir,"rows.json"));
const rubrumDir=".wrangler/germany-rubrum-recovery";
const hasRubrumCapture=existsSync(join(rubrumDir,"rows.json"));
const citationVariantIds = new Set(["c4006cb7-9317-4b6c-98ec-a18adf8e3a2c","d89e6bea-4f83-4540-bee4-b0516bbc6d55","eb7b55a8-09ac-43a9-a624-dd11e8a0bf08","ec7e8ddc-1ac6-4f2d-beb0-a2e8cc8e2e6e"]);
const hasJoinedCapture = existsSync(join(joinedDir, "rows.json"));
const joinedCapture = hasJoinedCapture
  ? JSON.parse(readFileSync(join(joinedDir, "rows.json"), "utf8")).rows as Record<string, GermanRow[]> : null;

test("the fixed German website policy is private and carries ten exact targets", async t => {
  const core = new SqliteD1();
  t.after(() => core.close());
  assert.equal(germanManifest.targets.length, 10);
  assert.equal(germanManifest.targets.filter(row => row.kind === "date").length, 7);
  const result = await transitionArticlePublicationInD1(core, input(core, "german-unauthorized", {
    e2eApproval: { ...approval, policyVersion: GERMANY_LEGACY_POLICY },
  }));
  assert.equal(result.ok, false);
  assert.equal(core.batches, 0);
  await assert.rejects(publishGermanLegacyCorrectionInD1(core, {} as never, "unknown-id"), /target_not_allowed/);
});

const migrations = [
  "0008_e2e_core_writer_guards.sql", "0009_e2e_source_ownership.sql", "0010_e2e_verification_redrive.sql",
  "0011_search_metadata_repair.sql", "0015_public_tag_order_indexes.sql", "0016_public_tag_lookup_indexes.sql",
  "0017_bverfg_neuris_private_ownership.sql", "0018_bverfg_neuris_restricted_release.sql",
  "0019_bverfg_neuris_single_operator.sql", "0020_bverfg_neuris_ai_retry.sql", "0021_bverfg_neuris_operator_publication.sql",
  "0022_bverfg_neuris_automatic_release.sql", "0023_bverfg_neuris_ai_recovery.sql",
  "0024_bverfg_neuris_dissent_supplement.sql", "0025_bverfg_neuris_dissent_balanced_guards.sql",
  "0026_e2e_search_repair_lookup_indexes.sql", "0027_bverfg_target_conflict_lookup.sql",
];
function applyMigrations(db: SqliteD1, database: "core" | "search", files: string[]) {
  for (const file of files) db.db.exec(readFileSync(new URL(`../d1/worldcons_${database}/${file}`, import.meta.url), "utf8"));
}

function insert(db: SqliteD1, table: string, row: GermanRow) {
  const columns = Object.keys(row);
  db.db.prepare(`INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
    .run(...columns.map(key => row[key]) as never[]);
}

function fixture(t: test.TestContext, target: GermanTarget) {
  const captureDir = isGermanEditorial(target) ? (target.replacement.editorial.rubrumRecovery?rubrumDir:editorialDir) : target.kind === "source-flag-summary" ? (citationVariantIds.has(target.id) ? citationVariantDir : target.evidence.variant ? sourceVariantDir : sourceFlagDir) : target.kind === "dissent-summary" ? dissentDir : target.kind === "joined" ? joinedDir : target.kind === "ecli" ? ecliDir :
    target.replacement ? (target.evidence.sourceCompletenessAudit === true ? completenessDir : completeDir) : dir;
  const core = new SqliteD1(), search = new SqliteD1("search"), ingest = new SqliteD1("ingest");
  t.after(() => { core.close(); search.close(); ingest.close(); });
  core.db.exec("ALTER TABLE articles ADD COLUMN raw_text TEXT");
  core.db.exec("ALTER TABLE article_content_versions_p3 ADD COLUMN raw_text TEXT");
  applyMigrations(core, "core", migrations);
  applyMigrations(search, "search", ["0003_metadata_projection_guards.sql"]);
  const rows = target.kind === "joined" ? joinedCapture! :
    (JSON.parse(readFileSync(join(captureDir, "rows.json"), "utf8")) as { rows: Record<string, GermanRow[]> }).rows;
  const byTarget = (key: string) => rows[key].filter(row => (key === "article" ? row.id : row.article_id) === target.id);
  for (const [key, [table]] of Object.entries(germanSnapshotTables)) {
    for (const row of byTarget(key)) insert(core, table, row);
  }
  if (target.kind === "joined" || isGermanSummaryOnly(target) || isGermanEditorial(target)) {
    const priorGenerationId=isGermanEditorial(target)?target.replacement.editorial.priorGenerationId:target.priorGenerationId;
    for (const [key, table] of [
      ["approval", "e2e_approval_evidence_v1"], ["publicationHistory", "article_publication_history_p3"],
      ["progress", "e2e_generation_progress_v1"], ["outbox", "e2e_search_repair_outbox_v1"], ["verification", "e2e_verification_evidence_v1"],
    ]) {
      for (const row of rows[key].filter(row => row.article_id === target.id ||
        (priorGenerationId && row.generation_id === priorGenerationId))) insert(core, table, row);
    }
    for (const [key, table] of [["search", "search_documents"], ["searchFts", "search_fts"], ["searchGuard", "e2e_search_generation_guards_v1"]]) {
      for (const row of byTarget(key)) insert(search, table, row);
    }
  }
  if (target.kind === "ecli" && target.tagCorrection) {
    for (const { tag_id, ...definition } of [target.tagCorrection.previous, target.tagCorrection.revised]) {
      insert(core, "tags", { id: tag_id, ...definition, created_at: target.date, updated_at: target.date });
    }
  }
  const [oldArticle] = byTarget("article");
  const oldVersions = byTarget("version");
  const oldVersion = oldVersions.find(row => row.id === target.versionId)!;
  const stageRows: GermanRow[] = target.kind === "joined" ?
    JSON.parse(readFileSync(join(joinedDir, "archives.json"), "utf8")).stage : rows.stage ?? [];
  for (const job of stageRows.filter(row => row.id === target.stage?.id)) insert(ingest, "ingest_stage_jobs", job);
  const evidence = {
    ingest, bucket: { async get(key: string) {
      const expected = [...target.archives, target.replacement?.raw, target.kind==="source-flag-summary"?target.evidence.api:undefined].find(row => row?.ref === key);
      const html = target.kind === "ecli" ? target.evidence.html : target.replacement?.html;
      const supporting=isGermanEditorial(target)?target.replacement.editorial.supportingSource:undefined;
      const file = supporting&&key===supporting.ref ? supporting.sha256+(supporting.kind==="official-neuris-json"?".json":".html") :
        expected ? expected.sha256 + ".json" : key === html?.ref ? target.id + ".html" :
        target.kind === "ecli" && key === target.evidence.pdf?.ref ? target.id + ".pdf" : null;
      if (!file) return null;
      return { async arrayBuffer() { return new Uint8Array(readFileSync(join(captureDir, file))).buffer; } };
    } },
  };
  return { core, search, evidence, oldArticle, oldVersion, oldVersions, catalog: byTarget("catalog"),
    apply: () => (target.kind === "source-flag-summary" ? publishGermanSourceFlagSummaryInD1 : target.kind === "dissent-summary" ? publishGermanDissentSummaryInD1 : target.kind === "ecli" ? publishGermanEcliCorrectionInD1 :
      target.kind === "joined" ? publishGermanJoinedDocketsInD1 :
      target.replacement ? (isGermanEditorial(target)&&target.replacement.editorial.rubrumRecovery?publishGermanCompleteRubrumInD1:publishGermanCompleteSourceInD1) : publishGermanLegacyCorrectionInD1)(core, evidence, target.id) };
}

test("German source flag summary policy is private and pinned to reviewed decisions", async t=>{
  const core=new SqliteD1();t.after(()=>core.close());
  assert.equal(germanSourceFlagSummaryManifest.targets.length,15);
  assert.equal(germanSourceFlagSummaryManifest.targets.filter(r=>!r.evidence.variant).reduce((n,r)=>n+r.evidence.paragraphs,0),633);
  assert.equal(germanSourceFlagSummaryManifest.targets.filter(r=>r.evidence.variant&&!citationVariantIds.has(r.id)).reduce((n,r)=>n+r.evidence.paragraphs,0),660);
  assert.equal(germanSourceFlagSummaryManifest.targets.filter(r=>citationVariantIds.has(r.id)).reduce((n,r)=>n+r.evidence.paragraphs,0),407);
  assert.equal(germanSourceFlagSummaryManifest.targets.filter(r=>r.evidence.variant?.disposition==="material_difference_warning").length,1);
  assert.equal((await transitionArticlePublicationInD1(core,input(core,"source-flag-unauthorized",{e2eApproval:{...approval,policyVersion:GERMANY_SOURCE_FLAG_SUMMARY_POLICY}}))).ok,false);
  assert.equal(core.batches,0);
  await assert.rejects(publishGermanSourceFlagSummaryInD1(core,{} as never,"unknown"),/target_not_allowed/);
});

test("German source flag summaries preserve source and independently verified prior generations",{skip:!hasSourceFlagCapture&&!hasSourceVariantCapture&&!hasCitationVariantCapture},async t=>{
  for(const target of germanSourceFlagSummaryManifest.targets)await t.test(target.dockets[0],{skip:citationVariantIds.has(target.id)?!hasCitationVariantCapture:target.evidence.variant?!hasSourceVariantCapture:!hasSourceFlagCapture},async t=>{
    const f=fixture(t,target);
    const ids=f.core.rows("case_identifiers_v1"),approvals=f.core.rows("e2e_approval_evidence_v1"),receipts=f.core.rows("e2e_verification_evidence_v1"),outboxes=f.core.rows("e2e_search_repair_outbox_v1");
    const result=await f.apply(),versions=f.core.rows("article_content_versions_p3");
    for(const old of f.oldVersions)assert.deepEqual({...versions.find(r=>r.id===old.id)},old);
    const v=versions.find(r=>r.id===result.versionId)!,a=f.core.rows("articles").find(r=>r.id===target.id)!;
    assert.equal(v.parent_version_id,target.versionId);
    assert.equal(result.publicationRevision,target.publicationRevision+1);
    for(const key of ["cleaned_text","raw_text_storage_ref","raw_text_blob_hash","original_published_at","case_identifiers_snapshot","case_metadata_snapshot","case_key","canonical_url","korean_title"])assert.equal(v[key],f.oldVersion[key],key);
    assert.equal(a.cleaned_text,f.oldArticle.cleaned_text);
    assert.equal(a.content_hash,f.oldArticle.content_hash);
    assert.deepEqual(JSON.parse(String(v.summary_json)),target.summary);
    assert.equal(target.summary.riskFlags.includes("source_text_incomplete"),target.evidence.variant?.disposition==="material_difference_warning");
    assert.equal(a.summary_json,v.summary_json);
    assert.deepEqual(f.core.rows("case_identifiers_v1"),ids);
    assert.deepEqual(f.core.rows("case_catalog_publications_v1").map(r=>({...r})),f.catalog);
    const message={schemaVersion:1,type:"e2e-search-repair",outboxId:result.outboxId};
    assert.equal((await consumeSearchRepair(f.core,f.search,message)).status,"awaiting_verification");
    const verify=await verifySearchRepair(f.core,f.search,message,verificationOptions(f.core,f.search));
    assert.equal(verify.status,"completed_verified",JSON.stringify(verify));
    assert.deepEqual(f.core.rows("e2e_approval_evidence_v1").slice(0,approvals.length),approvals);
    assert.deepEqual(f.core.rows("e2e_verification_evidence_v1").slice(0,receipts.length),receipts);
    assert.deepEqual(f.core.rows("e2e_search_repair_outbox_v1").slice(0,outboxes.length),outboxes);
    assert.deepEqual(await f.apply(),{...result,replay:true});
  });
});
test("German source flag summary rejects corrupt official API proof and transaction failure",{skip:!hasSourceFlagCapture},async t=>{
 const target=germanSourceFlagSummaryManifest.targets[0];
 for(const mode of ["missing","tampered","rollback"] as const)await t.test(mode,async t=>{
  const f=fixture(t,target),get=f.evidence.bucket.get;
  if(mode==="missing")f.evidence.bucket.get=async key=>key===target.evidence.api.ref?null:get(key);
  if(mode==="tampered")f.evidence.bucket.get=async key=>key===target.evidence.api.ref?{arrayBuffer:async()=>new Uint8Array([0]).buffer}:get(key);
  if(mode==="rollback")f.core.failAtEnd=true;
  await assert.rejects(f.apply());
  assert.equal(f.core.rows("article_publications_p3").find(r=>r.article_id===target.id)?.version_id,target.versionId);
  assert.equal(f.core.rows("article_content_versions_p3").length,f.oldVersions.length);
 });
});

test("German source variant verification rejects unpinned differences and removal of the material warning",{skip:!hasSourceVariantCapture},async t=>{
 const target=germanSourceFlagSummaryManifest.targets.find(r=>r.evidence.variant?.disposition==="material_difference_warning")!;
 assert.ok(target?.evidence.variant);
 const f=fixture(t,target),read=async (ref:string)=>(await f.evidence.bucket.get(ref))?.arrayBuffer()??null;
 await verifyGermanArchives(target,read,f.oldArticle,f.oldVersion);
 const altered=structuredClone(target);altered.evidence.variant!.edits[0].offset++;
 await assert.rejects(verifyGermanArchives(altered,read,f.oldArticle,f.oldVersion),/variant_/);
 const noWarning=structuredClone(target);noWarning.summary.riskFlags=noWarning.summary.riskFlags.filter(x=>x!=="source_text_incomplete");
 await assert.rejects(verifyGermanArchives(noWarning,read,f.oldArticle,f.oldVersion),/api_identity/);
});

test("German dissent summary policy is private and exact-target only",async t=>{
  const core=new SqliteD1();t.after(()=>core.close());
  assert.equal(germanDissentSummaryManifest.targets.length,4);
  assert.equal(germanDissentSummaryManifest.targets.reduce((n,r)=>n+r.evidence.paragraphs,0),116);
  assert.equal((await transitionArticlePublicationInD1(core,input(core,"dissent-unauthorized",{
    e2eApproval:{...approval,policyVersion:GERMANY_DISSENT_SUMMARY_POLICY},
  }))).ok,false);
  assert.equal(core.batches,0);
  await assert.rejects(publishGermanDissentSummaryInD1(core,{} as never,"unknown"),/target_not_allowed/);
});

test("four German dissent summaries preserve immutable source, identifiers and prior verified receipts", {skip:!hasDissentCapture},async t=>{
  for(const target of germanDissentSummaryManifest.targets)await t.test(target.dockets[0],async t=>{
    const f=fixture(t,target);
    const identifiers=f.core.rows("case_identifiers_v1");
    const approvals=f.core.rows("e2e_approval_evidence_v1");
    const previousReceipts=f.core.rows("e2e_verification_evidence_v1");
    const previousOutbox=f.core.rows("e2e_search_repair_outbox_v1");
    const section=germanDissentSection(String(f.oldVersion.cleaned_text),target.evidence.offset,target.evidence.end);
    assert.ok(section);assert.equal(section.paragraphs,target.evidence.paragraphs);
    const result=await f.apply();
    assert.equal(result.publicationRevision,target.publicationRevision+1);
    const versions=f.core.rows("article_content_versions_p3");
    for(const old of f.oldVersions)assert.deepEqual({...versions.find(r=>r.id===old.id)},old);
    const v=versions.find(r=>r.id===result.versionId)!;
    const a=f.core.rows("articles").find(r=>r.id===target.id)!;
    for(const key of ["cleaned_text","raw_text_storage_ref","raw_text_blob_hash","original_published_at","case_identifiers_snapshot","case_metadata_snapshot","case_key","canonical_url","korean_title"]){
      assert.equal(v[key],f.oldVersion[key],key);
    }
    assert.equal(a.cleaned_text,f.oldArticle.cleaned_text);
    assert.equal(a.content_hash,f.oldArticle.content_hash);
    assert.equal(v.parent_version_id,target.versionId);
    assert.deepEqual(JSON.parse(String(v.summary_json)),target.summary);
    assert.notEqual(v.summary_json,f.oldVersion.summary_json);
    assert.equal(a.summary_json,v.summary_json);
    assert.deepEqual(f.core.rows("case_identifiers_v1"),identifiers);
    assert.deepEqual(f.core.rows("case_catalog_publications_v1").map(r=>({...r})),f.catalog);
    const message={schemaVersion:1,type:"e2e-search-repair",outboxId:result.outboxId};
    assert.equal((await consumeSearchRepair(f.core,f.search,message)).status,"awaiting_verification");
    const verify=await verifySearchRepair(f.core,f.search,message,verificationOptions(f.core,f.search));
    assert.equal(verify.status,"completed_verified",JSON.stringify(verify));
    const options=verificationOptions(f.core,f.search);
    const url=new URL(options.apiBaseUrl+"/search");
    url.search=new URLSearchParams({q:target.dockets.at(-1)!,mode:"fulltext",source:"de-bverfg",pageSize:"20",count:"none"}).toString();
    const response=await options.fetch(url);
    assert.equal(response.status,200);
    const {items}=await response.json() as {items:Array<{id:string;caseNumbers?:string[];caseNumber:string}>};
    const match=items.find(r=>r.id===target.id);
    assert.ok(match);assert.equal(match.caseNumber,target.dockets[0]);
    if(target.dockets.length>1)assert.deepEqual(match.caseNumbers,target.dockets);
    assert.deepEqual(f.core.rows("e2e_approval_evidence_v1").slice(0,approvals.length),approvals);
    assert.deepEqual(f.core.rows("e2e_verification_evidence_v1").slice(0,previousReceipts.length),previousReceipts);
    assert.deepEqual(f.core.rows("e2e_search_repair_outbox_v1").slice(0,previousOutbox.length),previousOutbox);
    assert.deepEqual(await f.apply(),{...result,replay:true});
  });
});

test("German dissent summary fails closed on predecessor drift and late transactional failure",{skip:!hasDissentCapture},async t=>{
  const target=germanDissentSummaryManifest.targets[0];
  for(const mutation of ["source","identifier","prior-verification","late"] as const)await t.test(mutation,async t=>{
    const f=fixture(t,target);
    if(mutation==="source")f.core.db.prepare("UPDATE articles SET cleaned_text='changed' WHERE id=?").run(target.id);
    if(mutation==="identifier")f.core.db.prepare("UPDATE case_identifiers_v1 SET raw_value='changed' WHERE article_id=?").run(target.id);
    if(mutation==="prior-verification")f.core.db.prepare("UPDATE e2e_generation_progress_v1 SET state='blocked' WHERE generation_id=?").run(target.priorGenerationId);
    if(mutation==="late")f.core.failAtEnd=true;
    await assert.rejects(f.apply());
    assert.equal(f.core.rows("article_publications_p3").find(r=>r.article_id===target.id)?.version_id,target.versionId);
    assert.equal(f.core.rows("article_content_versions_p3").length,f.oldVersions.length);
  });
});

test("joined-docket publication requires the exact private correction policy", async t => {
  const core = new SqliteD1();
  t.after(() => core.close());
  const result = await transitionArticlePublicationInD1(core, input(core, "joined-unauthorized", {
    e2eApproval: { ...approval, policyVersion: GERMANY_JOINED_POLICY },
  }));
  assert.equal(result.ok, false);
  assert.equal(core.batches, 0);
  await assert.rejects(publishGermanJoinedDocketsInD1(core, {} as never, "unknown-id"), /target_not_allowed/);
});

test("captured German joined dockets preserve immutable history and reach verified Search and detail", { skip: !hasJoinedCapture }, async t => {
  assert.ok(germanJoinedManifest.targets.length > 0);
  for (const target of germanJoinedManifest.targets) await t.test(target.id, async t => {
    const f = fixture(t, target);
    const retained = f.core.rows("case_identifiers_v1");
    const receipts = f.core.rows("e2e_verification_evidence_v1");
    const approvals = f.core.rows("e2e_approval_evidence_v1");
    const outboxes = f.core.rows("e2e_search_repair_outbox_v1");
    const result = await f.apply();
    assert.equal(result.replay, false);
    const versions = f.core.rows("article_content_versions_p3");
    const successor = versions.find(row => row.id === result.versionId)!;
    for (const old of f.oldVersions) assert.deepEqual({ ...versions.find(row => row.id === old.id) }, old);
    assert.equal(successor.parent_version_id, f.oldVersion.id);
    for (const key of ["cleaned_text", "summary_json", "raw_text_storage_ref", "original_published_at", "version_role", "source_anchor_version_id"]) {
      assert.equal(successor[key], f.oldVersion[key], key);
    }
    assert.deepEqual(JSON.parse(String(successor.case_identifiers_snapshot)), target.identifierSnapshot);
    assert.deepEqual(f.core.rows("case_catalog_publications_v1").map(row => ({ ...row })), f.catalog);
    const identifiers = f.core.rows("case_identifiers_v1");
    for (const old of retained) assert.deepEqual(identifiers.find(row => row.id === old.id), old);
    assert.equal(identifiers.length, retained.length + target.newIdentifiers.length);
    const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
    assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
    const document = f.search.rows("search_documents")[0];
    for (const docket of target.dockets) {
      const terms = String(document.case_numbers).split("\n");
      assert.ok(terms.includes(docket));
      assert.ok(terms.includes(caseNumberKey("de-bverfg", docket)!));
    }
    const verified = await verifySearchRepair(f.core, f.search, message, verificationOptions(f.core, f.search));
    assert.equal(verified.status, "completed_verified", JSON.stringify(verified));
    const options = verificationOptions(f.core, f.search);
    const joinedSearch = new URL(options.apiBaseUrl + "/search");
    joinedSearch.search = new URLSearchParams({ q: target.dockets.at(-1)!, mode: "fulltext", source: "de-bverfg", pageSize: "20", count: "none" }).toString();
    const exact = await options.fetch(joinedSearch);
    assert.equal(exact.status, 200);
    const { items } = await exact.json() as { items: Array<{ id: string; caseNumber: string; caseNumbers: string[] }> };
    const match = items.find(item => item.id === target.id);
    assert.equal(match?.caseNumber, target.dockets[0]);
    assert.deepEqual(match.caseNumbers, target.dockets);
    assert.deepEqual(f.core.rows("e2e_verification_evidence_v1").slice(0, receipts.length), receipts);
    assert.deepEqual(f.core.rows("e2e_approval_evidence_v1").slice(0, approvals.length), approvals);
    assert.deepEqual(f.core.rows("e2e_search_repair_outbox_v1").slice(0, outboxes.length), outboxes);
    assert.deepEqual(await f.apply(), { ...result, replay: true });
  });
});

test("joined-docket ownership and SQL rollback preserve separate dated decisions", { skip: !hasJoinedCapture }, async t => {
  const target = germanJoinedManifest.targets.find(target => target.dockets.length > 20)!;
  assert.ok(target);
  for (const scenario of ["same date", "earlier decision", "same date at commit", "late rollback", "archive byte drift"] as const) {
    await t.test(scenario, async t => {
      const f = fixture(t, target);
      const docket = target.dockets.at(-1)!;
      const before = ["articles", "article_content_versions_p3", "case_identifiers_v1", "article_publications_p3",
        "e2e_generations_v1", "e2e_approval_evidence_v1", "e2e_search_repair_outbox_v1", "e2e_commit_guards_v1"];
      const addOwner = (date: string) => {
        f.core.db.prepare("UPDATE articles SET source_key='de-bverfg',original_published_at=?,case_key=? WHERE slug='m1-fixture'")
          .run(date + "T00:00:00.000Z", caseNumberKey("de-bverfg", docket)!);
      };
      if (scenario === "same date") addOwner(target.date);
      if (scenario === "earlier decision") {
        addOwner("2008-01-01");
        assert.equal((await f.apply()).replay, false);
        return;
      }
      if (scenario === "same date at commit") f.core.beforeBatch = () => addOwner(target.date);
      if (scenario === "late rollback") f.core.failAtEnd = true;
      if (scenario === "archive byte drift") f.evidence.bucket.get = async () => ({ async arrayBuffer() { return new ArrayBuffer(1); } });
      const snapshot = before.map(table => f.core.rows(table).filter(row => row.slug !== "m1-fixture"));
      await assert.rejects(f.apply(), scenario === "same date" ? /owner_conflict/ :
        scenario === "archive byte drift" ? /archive_integrity/ : /stale_revision/);
      assert.deepEqual(before.map(table => f.core.rows(table).filter(row => row.slug !== "m1-fixture")), snapshot);
    });
  }
});

function verificationOptions(core: SqliteD1, search: SqliteD1) {
  const apiBaseUrl = "https://fixture.example/api";
  return {
    apiBaseUrl, deploymentRef: "local:german-legacy-corrections",
    fetch: (async url => handleWorldconsSearchRequest(new Request(String(url)),
      { ENVIRONMENT: "test", PUBLIC_BASE_URL: apiBaseUrl }, { coreBinding: core, searchBinding: search })) as typeof fetch,
  };
}

test("the six German ECLI corrections are a private fixed policy", async t => {
  const core = new SqliteD1();
  t.after(() => core.close());
  assert.equal(germanEcliManifest.targets.length, 6);
  assert.equal(germanEcliManifest.targets.filter(row => row.verifiedEcli !== null).length, 1);
  const result = await transitionArticlePublicationInD1(core, input(core, "german-ecli-unauthorized", {
    e2eApproval: { ...approval, policyVersion: GERMANY_ECLI_POLICY },
  }));
  assert.equal(result.ok, false);
  assert.equal(core.batches, 0);
  await assert.rejects(publishGermanEcliCorrectionInD1(core, {} as never, "unknown-id"), /target_not_allowed/);
});

test("six captured German ECLI decisions preserve their source and verify through Search and the public API", { skip: !hasEcliCapture }, async t => {
  for (const target of germanEcliManifest.targets) await t.test(target.dockets[0], async t => {
    const f = fixture(t, target);
    const result = await f.apply();
    assert.equal(result.replay, false);
    assert.equal(result.publicationRevision, 2);
    const versions = f.core.rows("article_content_versions_p3");
    for (const old of f.oldVersions) assert.deepEqual({ ...versions.find(row => row.id === old.id) }, old);
    const version = versions.find(row => row.id === result.versionId)!;
    const article = f.core.rows("articles").find(row => row.id === target.id)!;
    assert.equal(version.revision, "3");
    assert.equal(version.cleaned_text, f.oldVersion.cleaned_text);
    assert.equal(version.raw_text, f.oldVersion.raw_text);
    assert.equal(article.raw_text, f.oldArticle.raw_text);
    assert.equal(article.content_hash, f.oldArticle.content_hash);
    assert.equal(version.raw_text_storage_ref, null);
    assert.deepEqual(f.core.rows("case_catalog_publications_v1").map(row => ({ ...row })), f.catalog);
    const metadata = JSON.parse(String(version.source_metadata));
    assert.equal(metadata.ecli ?? null, target.verifiedEcli);
    assert.equal(metadata.bverfgEcliProvenance.officialHtmlPrintedEcli, target.evidence.archivedPrintedEcli);
    assert.equal(metadata.bverfgEcliProvenance.urlDerivedCandidateEcli, target.urlCandidateEcli);
    const identifiers = f.core.rows("case_identifiers_v1");
    assert.deepEqual(identifiers.filter(row => row.is_primary === 1).map(row => row.raw_value), [target.dockets[0]]);
    assert.deepEqual(identifiers.filter(row => row.identifier_type === "docket").map(row => row.raw_value), target.dockets);
    assert.deepEqual(identifiers.filter(row => row.identifier_type === "ecli").map(row => row.raw_value),
      target.verifiedEcli ? [target.verifiedEcli] : []);
    if (!target.summary) assert.equal(version.summary_json, f.oldVersion.summary_json);
    else {
      assert.notEqual(version.summary_json, f.oldVersion.summary_json);
      assert.doesNotMatch(String(version.summary_json), /불기소|안호장수/u);
    }
    assert.deepEqual(await f.apply(), { ...result, replay: true });
    const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
    assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
    const verified = await verifySearchRepair(f.core, f.search, message, verificationOptions(f.core, f.search));
    assert.equal(verified.status, "completed_verified", JSON.stringify(verified));
    const [document] = f.search.rows("search_documents");
    for (const docket of target.dockets) assert.ok(String(document.case_numbers).includes(docket));
    assert.ok(!String(document.case_numbers).includes(target.evidence.officialHtmlPrintedEcli));
    if (target.tagCorrection) {
      const { previous, revised } = target.tagCorrection;
      const links = f.core.rows("article_tags");
      assert.ok(!links.some(row => row.tag_id === previous.tag_id));
      assert.ok(links.some(row => row.tag_id === revised.tag_id));
      assert.ok(String(document.tags_text).includes(revised.slug));
      assert.ok(!String(document.tags_text).includes(previous.slug));
    }
    const exact = (query: string) => runVectorRankedSearchPage({
      core: f.core, d1: f.search, input: { query, mode: "hybrid", limit: 10, count: "exact",
        referenceNow: "2026-12-07T07:00:00.000Z" },
    });
    for (const docket of target.dockets) {
      const found = await exact(docket);
      assert.equal(found.retrievalMode, "exact-case");
      assert.deepEqual(found.entries.map(entry => entry.id), [target.id]);
    }
    assert.equal((await exact(target.urlCandidateEcli)).total, target.verifiedEcli ? 1 : 0);
    assert.equal((await exact(target.evidence.officialHtmlPrintedEcli)).total, 0);
    assert.deepEqual(await f.apply(), { ...result, replay: true });
  });
});

test("German ECLI correction rejects evidence and ownership drift and rolls back its writes", { skip: !hasEcliCapture }, async t => {
  const target = germanEcliManifest.targets[0];
  for (const scenario of ["missing PDF", "wrong HTML bytes", "competing merged docket", "raced catalog", "late failure"] as const) {
    await t.test(scenario, async t => {
      const f = fixture(t, target);
      const get = f.evidence.bucket.get;
      if (scenario === "missing PDF") f.evidence.bucket.get = async key => key === target.evidence.pdf?.ref ? null : get(key);
      if (scenario === "wrong HTML bytes") f.evidence.bucket.get = async key =>
        key === target.evidence.html.ref ? { async arrayBuffer() { return new ArrayBuffer(10); } } : get(key);
      if (scenario === "competing merged docket") {
        f.core.beforeBatch = () => {
          f.core.db.prepare(`UPDATE articles SET source_key='de-bverfg',original_published_at=?,
            source_metadata='{"caseNumber":"2 BvR 1766/21"}' WHERE slug='m1-fixture'`).run(target.date + "T00:00:00.000Z");
        };
      }
      if (scenario === "raced catalog") {
        f.core.beforeBatch = () => {
          f.core.db.prepare("UPDATE case_catalog_publications_v1 SET reason='changed' WHERE article_id=?").run(target.id);
        };
      }
      if (scenario === "late failure") f.core.failAtEnd = true;
      await assert.rejects(f.apply(), /german_ecli.evidence_integrity|stale_revision/u);
      assert.equal(f.core.rows("article_publications_p3")[0].version_id, target.versionId);
      assert.equal(f.core.rows("article_content_versions_p3").length, f.oldVersions.length);
      assert.equal(f.core.rows("e2e_approval_evidence_v1").length, 0);
      assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, 0);
      assert.equal(f.core.rows("case_identifiers_v1").length, 1);
      assert.equal(f.core.rows("case_identifiers_v1")[0].is_primary, 1);
    });
  }
});

test("the non-admission tag correction rejects a changed tag definition atomically", { skip: !hasEcliCapture }, async t => {
  const target = germanEcliManifest.targets.find(row => row.tagCorrection)!;
  const f = fixture(t, target);
  f.core.beforeBatch = () => {
    f.core.db.prepare("UPDATE tags SET name='changed' WHERE id=?").run(target.tagCorrection!.revised.tag_id);
  };
  await assert.rejects(f.apply(), /stale_revision/u);
  assert.equal(f.core.rows("article_publications_p3")[0].version_id, target.versionId);
  assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, 0);
  assert.ok(f.core.rows("article_tags").some(row => row.tag_id === target.tagCorrection!.previous.tag_id));
});

test("the ten captured decisions reach verified Search through the public API", { skip: !hasCapture }, async t => {
  for (const target of germanManifest.targets) await t.test(target.dockets[0], async t => {
    const f = fixture(t, target);
    const result = await f.apply();
    assert.equal(result.replay, false);
    assert.equal(result.publicationRevision, target.publicationRevision + 1);
    const a = f.core.rows("articles").find(row => row.id === target.id)!;
    const versions = f.core.rows("article_content_versions_p3");
    const v = versions.find(row => row.id === result.versionId)!;
    assert.equal(v.revision, String(target.versionRevision + 1));
    for (const old of f.oldVersions) assert.deepEqual({ ...versions.find(row => row.id === old.id) }, old);
    assert.equal(a.content_hash, f.oldArticle.content_hash);
    assert.equal(a.cleaned_text, f.oldArticle.cleaned_text);
    assert.equal(v.cleaned_text, a.cleaned_text);
    assert.equal(v.raw_text_storage_ref, a.raw_text_storage_ref);
    assert.equal(v.original_published_at, target.date + "T00:00:00.000Z");
    assert.equal(a.original_published_at, v.original_published_at);
    assert.deepEqual(f.core.rows("case_catalog_publications_v1").map(row => ({ ...row })), f.catalog);
    if (target.kind === "date" || target.kind === "docket") assert.equal(v.summary_json, f.oldVersion.summary_json);
    if (target.kind === "pepp") {
      assert.notEqual(v.raw_text_storage_ref, f.oldVersion.raw_text_storage_ref);
      assert.match(String(v.cleaned_text), /2 BvE 5\/26/u);
      assert.match(String(v.summary_json), /부적법 각하/u);
      assert.match(String(v.summary_json), /비용 상환/u);
    }
    if (target.kind === "dissent") {
      assert.match(String(v.summary_json), /오트·아이페르트·메슬링.*별개의견/u);
      assert.deepEqual(JSON.parse(String(v.summary_json)).riskFlags, []);
      assert.equal(JSON.parse(String(a.source_metadata)).catalog.sourceOnly, true);
      assert.equal(a.content_hash, null);
    }
    assert.deepEqual(await f.apply(), { ...result, replay: true });
    const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
    assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
    const verified = await verifySearchRepair(f.core, f.search, message, verificationOptions(f.core, f.search));
    assert.equal(verified.status, "completed_verified", JSON.stringify(verified));
    assert.deepEqual(await f.apply(), { ...result, replay: true });
    const docs = f.search.rows("search_documents").filter(row => row.article_id === target.id);
    assert.equal(docs.length, 1);
    assert.equal(docs[0].original_published_at, v.original_published_at);
    if (target.kind === "docket") {
      assert.match(String(docs[0].case_numbers), /1 BvR 2098\/26/u);
      assert.doesNotMatch(String(docs[0].case_numbers), /1090/u);
    }
    if (target.kind === "pepp") assert.match(String(docs[0].case_numbers), /2 BvR 420\/21/u);
    assert.equal(f.search.rows("search_fts").filter(row => row.article_id === target.id).length, 1);
  });
});

test("German guards reject drift, missing R2, raced catalog authority and duplicate ownership atomically", { skip: !hasCapture }, async t => {
  const date = germanManifest.targets.find(row => row.kind === "date")!;
  const dissent = germanManifest.targets.find(row => row.kind === "dissent")!;
  const docket = germanManifest.targets.find(row => row.kind === "docket")!;
  const cases = [
    ["Core hash drift", date, /snapshot_changed:article/, (f: ReturnType<typeof fixture>) =>
      f.core.db.prepare("UPDATE articles SET content_hash=NULL WHERE id=?").run(date.id)],
    ["raw object unavailable", date, /archive_integrity/, (f: ReturnType<typeof fixture>) =>
      { f.evidence.bucket.get = async () => null; }],
    ["staged evidence drift", docket, /staged_job_changed/, (f: ReturnType<typeof fixture>) =>
      f.evidence.ingest.db.prepare("UPDATE ingest_stage_jobs SET result_ref=NULL WHERE id=?").run(docket.stage!.id)],
    ["catalog republished during commit", dissent, /stale_revision/, (f: ReturnType<typeof fixture>) =>
      { f.core.beforeBatch = () => { f.core.db.prepare("UPDATE case_catalog_publications_v1 SET state='published' WHERE article_id=?").run(dissent.id); }; }],
    ["unexpected owner during commit", docket, /stale_revision/, (f: ReturnType<typeof fixture>) => {
      f.core.beforeBatch = () => { f.core.db.prepare("UPDATE articles SET original_url=? WHERE slug='m1-fixture'")
        .run(docket.url.replace("?nn=68112", "?other=1#identity")); };
    }],
    ["last write fails", date, /stale_revision/, (f: ReturnType<typeof fixture>) => { f.core.failAtEnd = true; }],
  ] as const;
  for (const [name, target, error, mutate] of cases) await t.test(name, async t => {
    const f = fixture(t, target);
    mutate(f);
    await assert.rejects(f.apply(), error);
    const [publication] = f.core.rows("article_publications_p3");
    assert.equal(publication.version_id, target.versionId);
    assert.equal(f.core.rows("article_content_versions_p3").length, f.oldVersions.length);
    assert.equal(f.core.rows("e2e_approval_evidence_v1").length, 0);
    assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, 0);
  });
});

test("German verifier and replay reject tampered evidence", { skip: !hasCapture }, async t => {
  const f = fixture(t, germanManifest.targets.find(row => row.kind === "docket")!);
  const result = await f.apply();
  const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
  assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
  f.core.db.exec("UPDATE e2e_approval_evidence_v1 SET evidence_document=json_set(evidence_document,'$.sourceArtifact.humanApproval',true)");
  await assert.rejects(f.apply(), /replay_changed/);
  assert.deepEqual(await verifySearchRepair(f.core, f.search, message, verificationOptions(f.core, f.search)),
    { status: "retry", errorCode: "e2e.approval_evidence_mismatch" });
});

test("concurrent German commands create one successor and one search outbox", { skip: !hasCapture }, async t => {
  const f = fixture(t, germanManifest.targets.find(row => row.kind === "date")!);
  const results = await Promise.all([f.apply(), f.apply()]);
  assert.deepEqual(results.map(row => row.replay).sort(), [false, true]);
  assert.equal(results[0].versionId, results[1].versionId);
  assert.equal(results[0].outboxId, results[1].outboxId);
  assert.equal(f.core.rows("article_content_versions_p3").length, f.oldVersions.length + 1);
  assert.equal(f.core.rows("e2e_search_repair_outbox_v1").length, 1);
});

test("the complete-source policy is private and limited to pinned targets", async t => {
  const core = new SqliteD1();
  t.after(() => core.close());
  assert.deepEqual(germanCompleteManifest.targets.map(row => row.id), [
    "1d3437dd-7523-4279-b478-c156bbe0409a", "6d6a9c09-95f1-4dc3-a996-9f51c45a615f", "c6fe7795-1d90-4155-a82d-56c28761dc59",
    "14f2992d-2b99-46b8-9067-9acb165fe56d", "2cce580d-5c01-4d4a-bbfe-467fe33b6fe7",
    "982fd010-1d1a-4327-aef9-8dbe3015ef02", "df55ba31-ce5b-4fb2-8822-19cae23e27d1",
    "07dfc3d3-f8ec-41ec-bd32-e522f09ccbbb", "bd30fb13-7825-4335-9181-a0fdcf976653", "c7b91f03-e835-489e-b2f9-1a646214d227",
  ]);
  assert.equal((await transitionArticlePublicationInD1(core, input(core, "german-complete-unauthorized", {
    e2eApproval: { ...approval, policyVersion: GERMANY_COMPLETE_SOURCE_POLICY },
  }))).ok, false);
  assert.equal(core.batches, 0);
  for (const target of germanManifest.targets) {
    await assert.rejects(publishGermanCompleteSourceInD1(core, {} as never, target.id), /target_not_allowed/);
  }
  for (const target of germanCompleteManifest.targets) {
    await assert.rejects(publishGermanLegacyCorrectionInD1(core, {} as never, target.id), /target_not_allowed/);
  }
});

test("captured full decisions replace incomplete bodies through Search and E2E", async t => {
  for (const target of germanCompleteManifest.targets.filter(row=>!isGermanEditorial(row))) await t.test(target.dockets[0], {
    skip: target.evidence.sourceCompletenessAudit === true ? !hasCompletenessCapture : !hasCompleteCapture,
  }, async t => {
    const f = fixture(t, target), replacement = target.replacement;
    const result = await f.apply();
    assert.equal(result.replay, false);
    assert.equal(result.publicationRevision, target.publicationRevision + 1);
    const a = f.core.rows("articles").find(row => row.id === target.id)!;
    const versions = f.core.rows("article_content_versions_p3");
    const v = versions.find(row => row.id === result.versionId)!;
    for (const old of f.oldVersions) assert.deepEqual({ ...versions.find(row => row.id === old.id) }, old);
    assert.equal(v.revision, String(target.versionRevision + 1));
    assert.equal(v.parent_version_id, target.versionId);
    assert.notEqual(a.content_hash, f.oldArticle.content_hash);
    assert.equal(a.content_hash, createContentHash(String(a.cleaned_text)));
    assert.equal(a.lifecycle_review_state, "unreviewed");
    assert.equal(a.lifecycle_attention_state, "clear");
    assert.equal(a.translation_provider, null);
    assert.equal(a.translation_model, null);
    assert.equal(a.embedding_input_hash, null);
    assert.equal(v.cleaned_text, a.cleaned_text);
    assert.match(String(v.cleaned_text), /BUNDESVERFASSUNGSGERICHT/u);
    assert.ok(String(v.cleaned_text).includes(target.ecli));
    assert.equal(v.raw_text_storage_ref, replacement.raw.ref);
    assert.equal(v.raw_text_storage_ref, a.raw_text_storage_ref);
    assert.equal(v.raw_text_blob_hash, replacement.raw.sha256);
    assert.equal(v.raw_text_blob_size, String(replacement.raw.size));
    assert.equal(v.original_published_at, target.date + "T00:00:00.000Z");
    assert.equal(a.original_published_at, v.original_published_at);
    assert.deepEqual(JSON.parse(String(v.summary_json)), replacement.summary);
    assert.equal(v.summary_json, a.summary_json);
    const [approval] = f.core.rows("e2e_approval_evidence_v1");
    const proof = JSON.parse(String(approval.evidence_document));
    assert.equal(proof.policyVersion, GERMANY_COMPLETE_SOURCE_POLICY);
    assert.equal(proof.humanApproval, false);
    assert.equal(proof.legalAccuracyVerified, false);
    assert.deepEqual(proof.sourceArtifact.officialHtml, replacement.html);
    assert.deepEqual(proof.sourceArtifact.completeRaw, replacement.raw);
    assert.deepEqual(await f.apply(), { ...result, replay: true });
    const message = { schemaVersion: 1, type: "e2e-search-repair", outboxId: result.outboxId };
    assert.equal((await consumeSearchRepair(f.core, f.search, message)).status, "awaiting_verification");
    const verified = await verifySearchRepair(f.core, f.search, message, verificationOptions(f.core, f.search));
    assert.equal(verified.status, "completed_verified", JSON.stringify(verified));
    assert.equal(f.search.rows("search_documents").find(row => row.article_id === target.id)!.original_published_at, v.original_published_at);
    assert.equal(f.search.rows("search_fts").filter(row => row.article_id === target.id).length, 1);
    if (target.dockets.length > 1) {
      const identifiers = f.core.rows("case_identifiers_v1").filter(row => row.article_id === target.id);
      assert.deepEqual(identifiers.map(row=>row.raw_value), target.dockets);
      const options = verificationOptions(f.core, f.search);
      const secondary = new URL(options.apiBaseUrl+"/search");
      secondary.search = new URLSearchParams({q:target.dockets[1],mode:"fulltext",source:"de-bverfg",pageSize:"20",count:"none"}).toString();
      const response = await options.fetch(secondary);
      assert.equal(response.status,200);
      const data=await response.json() as {items:Array<{id:string;caseNumbers:string[]}>};
      assert.deepEqual(data.items.find(row=>row.id===target.id)?.caseNumbers,target.dockets);
    }
    assert.deepEqual(await f.apply(), { ...result, replay: true });
  });
});

test("complete-source publication rejects source drift, snapshot drift and owner races, and rolls back", { skip: !hasCompleteCapture }, async t => {
  const [target] = germanCompleteManifest.targets;
  const changeR2 = (f: ReturnType<typeof fixture>, ref: string) => {
    const get = f.evidence.bucket.get;
    f.evidence.bucket.get = async key => {
      const object = await get(key);
      if (!object || key !== ref) return object;
      const data = new Uint8Array(await object.arrayBuffer());
      data[0] ^= 1;
      return { arrayBuffer: async () => data.buffer };
    };
  };
  const cases = [
    ["official HTML changed", /source_integrity/, (f: ReturnType<typeof fixture>) => changeR2(f, target.replacement.html!.ref)],
    ["complete raw changed", /source_integrity/, (f: ReturnType<typeof fixture>) => changeR2(f, target.replacement.raw.ref)],
    ["historical raw changed", /archive_integrity/, (f: ReturnType<typeof fixture>) => changeR2(f, target.archives[0].ref)],
    ["snapshot changed", /snapshot_changed:article/, (f: ReturnType<typeof fixture>) =>
      f.core.db.prepare("UPDATE articles SET updated_at='changed' WHERE id=?").run(target.id)],
    ["raced snapshot", /stale_revision/, (f: ReturnType<typeof fixture>) => {
      f.core.beforeBatch = () => { f.core.db.prepare("UPDATE articles SET updated_at='changed' WHERE id=?").run(target.id); };
    }],
    ["raced owner", /stale_revision/, (f: ReturnType<typeof fixture>) => {
      f.core.beforeBatch = () => { f.core.db.prepare("UPDATE articles SET original_url=? WHERE slug='m1-fixture'").run(target.url); };
    }],
    ["batch rollback", /stale_revision/, (f: ReturnType<typeof fixture>) => { f.core.failAtEnd = true; }],
  ] as const;
  for (const [name, error, mutate] of cases) await t.test(name, async t => {
    const f = fixture(t, target);
    mutate(f);
    await assert.rejects(f.apply(), error);
    const [publication] = f.core.rows("article_publications_p3");
    const article = f.core.rows("articles").find(row => row.id === target.id)!;
    assert.equal(publication.version_id, target.versionId);
    assert.equal(article.raw_text_storage_ref, f.oldArticle.raw_text_storage_ref);
    assert.equal(article.cleaned_text, f.oldArticle.cleaned_text);
    assert.equal(article.summary_json, f.oldArticle.summary_json);
    assert.equal(article.content_hash, f.oldArticle.content_hash);
    assert.equal(f.core.rows("article_content_versions_p3").length, f.oldVersions.length);
    for (const table of ["e2e_approval_evidence_v1", "e2e_generations_v1", "e2e_search_repair_outbox_v1"]) {
      assert.equal(f.core.rows(table).length, 0);
    }
  });
  await t.test("replay rechecks R2 bytes and ownership", async t => {
    const f = fixture(t, target);
    await f.apply();
    changeR2(f, target.replacement.html!.ref);
    await assert.rejects(f.apply(), /source_integrity/);
    f.core.db.prepare("UPDATE articles SET original_url=? WHERE slug='m1-fixture'").run(target.url);
    await assert.rejects(f.apply(), /owner_conflict/);
  });
});

test("German editorial transcriptions preserve source history, prove repairs and retain the missing-rubrum warning",{skip:!hasEditorialCapture},async t=>{
 for(const target of germanCompleteManifest.targets.filter(isGermanEditorial))await t.test(target.dockets[0],async t=>{
  const f=fixture(t,target),e=target.replacement.editorial;
  const ids=f.core.rows("case_identifiers_v1"),oldApprovals=f.core.rows("e2e_approval_evidence_v1"),
    oldReceipts=f.core.rows("e2e_verification_evidence_v1"),oldOutbox=f.core.rows("e2e_search_repair_outbox_v1");
  const r=await f.apply(),versions=f.core.rows("article_content_versions_p3");
  const v=versions.find(row=>row.id===r.versionId)!,a=f.core.rows("articles").find(row=>row.id===target.id)!;
  assert.equal(v.parent_version_id,target.versionId);
  for(const old of f.oldVersions)assert.deepEqual({...versions.find(row=>row.id===old.id)},old);
  assert.equal(a.content_hash,createContentHash(String(a.cleaned_text)));
  assert.equal(a.cleaned_text,v.cleaned_text);assert.notEqual(v.cleaned_text,f.oldVersion.cleaned_text);
  assert.deepEqual(JSON.parse(String(v.summary_json)),target.replacement.summary);
  assert.equal(target.replacement.summary.riskFlags.includes("source_text_incomplete"),e.omittedRubrum);
  assert.equal(JSON.parse(String(a.source_metadata)).bverfgEditorialTranscription.officialPdfVerified,false);
  assert.deepEqual(f.core.rows("case_identifiers_v1"),ids);
  assert.deepEqual(f.core.rows("case_catalog_publications_v1").map(row=>({...row})),f.catalog);
  const message={schemaVersion:1,type:"e2e-search-repair",outboxId:r.outboxId};
  assert.equal((await consumeSearchRepair(f.core,f.search,message)).status,"awaiting_verification");
  const result=await verifySearchRepair(f.core,f.search,message,verificationOptions(f.core,f.search));
  assert.equal(result.status,"completed_verified",JSON.stringify(result));
  assert.deepEqual(f.core.rows("e2e_approval_evidence_v1").slice(0,oldApprovals.length),oldApprovals);
  assert.deepEqual(f.core.rows("e2e_verification_evidence_v1").slice(0,oldReceipts.length),oldReceipts);
  assert.deepEqual(f.core.rows("e2e_search_repair_outbox_v1").slice(0,oldOutbox.length),oldOutbox);
  assert.deepEqual(await f.apply(),{...r,replay:true});
 });
});
test("German editorial transcriptions fail closed on a corrupted supporting source and missing-rubrum warning removal",{skip:!hasEditorialCapture},async t=>{
 const target=germanCompleteManifest.targets.filter(isGermanEditorial).find(row=>row.replacement.editorial.omittedRubrum)!;
 const f=fixture(t,target),read=async(ref:string)=>(await f.evidence.bucket.get(ref))?.arrayBuffer()??null;
 await verifyGermanArchives(target,read,f.oldArticle,f.oldVersion);
 const corrupted=structuredClone(target);corrupted.replacement.editorial.edits[0].at++;
 await assert.rejects(verifyGermanArchives(corrupted,read,f.oldArticle,f.oldVersion),/german_editorial\./);
 const warning=structuredClone(target);warning.replacement.summary.riskFlags=warning.replacement.summary.riskFlags.filter(x=>x!=="source_text_incomplete");
 await assert.rejects(verifyGermanArchives(warning,read,f.oldArticle,f.oldVersion),/source_scope/);
 const get=f.evidence.bucket.get;f.evidence.bucket.get=async ref=>ref===target.replacement.editorial.supportingSource.ref?null:get(ref);
 await assert.rejects(f.apply(),/source_integrity/);
 assert.equal(f.core.rows("article_publications_p3").find(row=>row.article_id===target.id)?.version_id,target.versionId);
});

test("German rubrum recovery uses a revision-specific exact private target",async t=>{
 const core=new SqliteD1();t.after(()=>core.close());
 assert.equal(germanRubrumManifest.targets.length,1);
 const [target]=germanRubrumManifest.targets;
 assert.ok(isGermanEditorial(target));
 assert.equal(germanCompleteTarget(target.id)?.publicationRevision,2);
 assert.equal(germanCompleteTarget(target.id,3)?.publicationRevision,2);
 assert.equal(germanCompleteTarget(target.id,4),target);
 assert.equal(germanCompleteTarget(target.id,5),undefined);
 await assert.rejects(publishGermanCompleteRubrumInD1(core,{} as never,"unknown"),/target_not_allowed/);
 assert.equal(core.batches,0);
});

test("German rubrum recovery verifies all 67 public parties, immutable history, exact tail and E2E",{skip:!hasRubrumCapture},async t=>{
 const target=germanRubrumManifest.targets[0];assert.ok(isGermanEditorial(target));
 const f=fixture(t,target),e=target.replacement.editorial;
 const originalApprovals=f.core.rows("e2e_approval_evidence_v1"),originalReceipts=f.core.rows("e2e_verification_evidence_v1"),originalOutbox=f.core.rows("e2e_search_repair_outbox_v1");
 const result=await f.apply(),versions=f.core.rows("article_content_versions_p3"),v=versions.find(row=>row.id===result.versionId)!;
 const a=f.core.rows("articles").find(row=>row.id===target.id)!;
 const source=await f.evidence.bucket.get(e.supportingSource.ref);assert.ok(source);
 const official=germanOfficialRubrum(new TextDecoder().decode(await source.arrayBuffer()));
 assert.equal(official.parties.length,67);assert.equal(official.paragraphs,70);
 assert.equal(result.publicationRevision,4);
 assert.equal(v.parent_version_id,target.versionId);
 assert.equal(String(v.cleaned_text),official.prefix+String(f.oldVersion.cleaned_text).slice(e.edits[0].before.length));
 assert.equal(a.cleaned_text,v.cleaned_text);
 assert.ok(!target.replacement.summary.riskFlags.includes("source_text_incomplete"));
 assert.deepEqual(JSON.parse(String(v.summary_json)),target.replacement.summary);
 assert.equal(a.content_hash,createContentHash(String(v.cleaned_text)));
 const meta=JSON.parse(String(a.source_metadata));
 assert.ok(meta.germanLegacyCorrection);assert.ok(meta.germanRubrumRecovery);
 assert.equal(meta.bverfgEditorialTranscription.officialHtmlVerified,true);
 assert.equal(meta.bverfgEditorialTranscription.partyCount,67);
 for(const old of f.oldVersions)assert.deepEqual({...versions.find(row=>row.id===old.id)},old);
 const message={schemaVersion:1,type:"e2e-search-repair",outboxId:result.outboxId};
 assert.equal((await consumeSearchRepair(f.core,f.search,message)).status,"awaiting_verification");
 const verified=await verifySearchRepair(f.core,f.search,message,verificationOptions(f.core,f.search));
 assert.equal(verified.status,"completed_verified",JSON.stringify(verified));
 assert.deepEqual(f.core.rows("e2e_approval_evidence_v1").slice(0,originalApprovals.length),originalApprovals);
 assert.deepEqual(f.core.rows("e2e_verification_evidence_v1").slice(0,originalReceipts.length),originalReceipts);
 assert.deepEqual(f.core.rows("e2e_search_repair_outbox_v1").slice(0,originalOutbox.length),originalOutbox);
 assert.deepEqual(await f.apply(),{...result,replay:true});
});

test("German rubrum recovery rejects missing party, altered source, and tail mutation",{skip:!hasRubrumCapture},async t=>{
 const target=germanRubrumManifest.targets[0];assert.ok(isGermanEditorial(target));
 const f=fixture(t,target),e=target.replacement.editorial;
 const source=await f.evidence.bucket.get(e.supportingSource.ref);assert.ok(source);
 const html=new TextDecoder().decode(await source.arrayBuffer());
 const broken=html.replace(/<li>\s*der Gemeinde Alpen,[\s\S]*?<\/li>/u,"");
 assert.notEqual(broken,html);
 assert.throws(()=>germanOfficialRubrum(broken),/german_rubrum/);
 const read=async(ref:string)=>(await f.evidence.bucket.get(ref))?.arrayBuffer()??null;
 const altered=structuredClone(target);altered.replacement.editorial.edits[0].after+="x";
 await assert.rejects(verifyGermanArchives(altered,read,f.oldArticle,f.oldVersion),/german_rubrum\.reconstruction/);
 const badTail=structuredClone(target);badTail.replacement.editorial.rubrumRecovery!.retainedTailSha256="0".repeat(64);
 await assert.rejects(verifyGermanArchives(badTail,read,f.oldArticle,f.oldVersion),/german_rubrum\.reconstruction/);
 const get=f.evidence.bucket.get;f.evidence.bucket.get=async ref=>ref===e.supportingSource.ref?null:get(ref);
 await assert.rejects(f.apply(),/german_rubrum\.source_integrity/);
 assert.equal(f.core.rows("article_publications_p3").find(row=>row.article_id===target.id)?.version_id,target.versionId);
});
