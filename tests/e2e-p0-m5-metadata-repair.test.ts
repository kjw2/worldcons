import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {SqliteD1,articleId,publish} from './helpers/e2e-core-fixture';
import {invalidateSearchMetadata,claimMetadataRepair,applyMetadataProjection,finishMetadataRepair,drainSearchMetadataRepairs} from '@/lib/cloudflare/search-projection/metadata-repair';
import {syncSearchProjectionForArticle,runNativeSearchProjectionSync,applySearchProjectionPlan, listManagedSearchProjectionIds, syncManagedSearchProjectionBatch, ManagedSearchInventoryChangedError} from '@/lib/cloudflare/search-projection/d1-sync';
import {runCheckpointedSearchProjectionSync,type SearchSyncCheckpointAdapter} from '../workers/async-pipeline/src/checkpointed-search-sync';
import {planSearchProjectionFullRebuild} from '@/lib/cloudflare/search-projection/plan';
import {assertPublicSearchFreshness,overlayPublicGenerationRows} from '@/lib/cloudflare/e2e/public-freshness';
import {consumeSearchRepair} from '@/lib/cloudflare/e2e/search-repair-consumer';
import type {SearchProjectionDocument,SearchProjectionFtsDocument} from '@/lib/cloudflare/search-projection/types';
async function fixture(t:test.TestContext){const core=new SqliteD1(),search=new SqliteD1('search');t.after(()=>{core.close();search.close()});core.db.exec(readFileSync(new URL('../d1/worldcons_core/0011_search_metadata_repair.sql',import.meta.url),'utf8'));search.db.exec(readFileSync(new URL('../d1/worldcons_search/0003_metadata_projection_guards.sql',import.meta.url),'utf8'));await publish(core,'legacy',{e2eApproval:undefined});core.db.exec('UPDATE search_metadata_policy_v1 SET public_read_required=1');return {core,search,bindings:{WORLDCONS_CORE:core,WORLDCONS_SEARCH:search}};}
function desired(search:SqliteD1){return {document:search.rows('search_documents')[0] as unknown as SearchProjectionDocument,fts:search.rows('search_fts')[0] as unknown as SearchProjectionFtsDocument};}

test('repeated full search sync does not invalidate a verified unchanged publication or rebuild its index',async(t)=>{
 const f=await fixture(t);
 const first=await syncSearchProjectionForArticle(f.bindings,articleId);
 assert.equal(first.desiredEligible,true);
 const before=f.core.rows('search_metadata_repairs_v1')[0];
 const attemptsBefore=f.core.rows('search_metadata_attempts_v1').length;
 const documentBefore=desired(f.search);
 const second=await syncSearchProjectionForArticle(f.bindings,articleId);
 assert.deepEqual(second.changes,{added:0,changed:0,removed:0,unchanged:1});
 const scan=await runNativeSearchProjectionSync(f.bindings);
 assert.equal(scan.verified,true);
 const after=f.core.rows('search_metadata_repairs_v1')[0];
 assert.equal(after.status,'verified');
 assert.equal(after.revision,before.revision,'unchanged sync must not bump approval revision');
 assert.equal(after.fencing_token,before.fencing_token,'unchanged sync must not change the CAS fence');
 assert.equal(after.applied_revision,before.applied_revision);
 assert.equal(f.core.rows('search_metadata_attempts_v1').length,attemptsBefore);
 assert.deepEqual(desired(f.search),documentBefore);
 await assertPublicSearchFreshness(f.core,f.search,[articleId]);
});

test('checkpointed Workflow full sync persists protected batch and terminal reconciliation without revision churn',async(t)=>{
 const f=await fixture(t);
 await syncSearchProjectionForArticle(f.bindings,articleId);
 const approved=f.core.rows('search_metadata_repairs_v1')[0];
 const stepNames:string[]=[];
 const step:SearchSyncCheckpointAdapter={
  async inventory(name,cb){stepNames.push(name);return cb();},
  async managed(name,cb){stepNames.push(name);return cb();},
  async terminal(name,cb){stepNames.push(name);return cb();},
 };
 const first=await runCheckpointedSearchProjectionSync(f.bindings,step,'test-full-sync');
 assert.equal(first.verified,true);
 assert.equal(first.managedChecked,1);
 assert.equal(first.managedBatches,1);
 assert.deepEqual(stepNames,[
  'test-full-sync-managed-inventory',
  'test-full-sync-managed-0001',
  'test-full-sync-unmanaged-reconcile',
 ]);
 assert.equal(f.core.rows('search_metadata_repairs_v1')[0].revision,approved.revision);
 assert.equal(f.core.rows('search_metadata_attempts_v1').length,1);
 const again=await runCheckpointedSearchProjectionSync(f.bindings,step,'test-repeat');
 assert.equal(again.managedChanges.unchanged,1);
 assert.equal(f.core.rows('search_metadata_repairs_v1')[0].revision,approved.revision);
 await assertPublicSearchFreshness(f.core,f.search,[articleId]);
});

test('checkpointed full sync refuses incomplete, duplicate or stale protected inventory',async(t)=>{
 const f=await fixture(t);
 await syncSearchProjectionForArticle(f.bindings,articleId);
 assert.deepEqual(await listManagedSearchProjectionIds(f.core),[articleId]);
 await assert.rejects(runNativeSearchProjectionSync(f.bindings,{preverifiedManagedIds:[]}),/managed_inventory_changed_during_checkpoint/);
 await assert.rejects(runNativeSearchProjectionSync(f.bindings,{preverifiedManagedIds:['unrelated']}),/managed_inventory_changed_during_checkpoint/);
 await assert.rejects(syncManagedSearchProjectionBatch(f.bindings,[]),/invalid_managed_batch/);
 await assert.rejects(syncManagedSearchProjectionBatch(f.bindings,[articleId,articleId]),/invalid_managed_batch/);
 await assert.rejects(syncManagedSearchProjectionBatch(f.bindings,Array.from({length:21},(_,i)=>'id-'+i)),/invalid_managed_batch/);
 assert.equal(f.core.rows('search_metadata_repairs_v1')[0].status,'verified');
});

test('checkpointed search refreshes a growing protected inventory and checks new IDs in bounded batches', async t => {
 const f = await fixture(t);
 await syncSearchProjectionForArticle(f.bindings, articleId);
 const added = Array.from({ length: 13 }, (_, index) => `newly-managed-${index}`);
 const names: string[] = [];
 const saved = new Map<string, unknown>();
 async function checkpoint<T>(name: string, run: () => Promise<T>): Promise<T> {
  if (saved.has(name)) return saved.get(name) as T;
  names.push(name);
  const result = await run();
  saved.set(name, result);
  return result;
 }
 const step: SearchSyncCheckpointAdapter = {
  inventory: checkpoint,
  managed: checkpoint,
  terminal: (name, run) => checkpoint(name, async () => {
   if (name === 'growing-unmanaged-reconcile') {
    for (const id of added) await invalidateSearchMetadata(f.core, id);
    const batches = f.search.batches;
    const result = await run();
    assert.deepEqual(result, { inventoryChanged: true });
    assert.equal(f.search.batches, batches, 'stale inventory must be rejected before Search writes');
    return result;
   }
   return run();
  }),
 };
 const result = await runCheckpointedSearchProjectionSync(f.bindings, step, 'growing');
 assert.equal(result.verified, true);
 assert.equal(result.managedChecked, 14);
 assert.equal(result.managedBatches, 3);
 assert.deepEqual(names, [
  'growing-managed-inventory', 'growing-managed-0001', 'growing-unmanaged-reconcile',
  'growing-refresh-1-managed-inventory', 'growing-refresh-1-managed-0001', 'growing-refresh-1-managed-0002',
  'growing-refresh-1-unmanaged-reconcile',
 ]);
 const guards = f.search.rows('search_metadata_guards_v1');
 assert.equal(guards.filter(row => row.tombstone === 1).length, added.length);
 assert.equal(f.core.rows('search_metadata_attempts_v1').filter(row => row.article_id === articleId).length, 1);
 await assertPublicSearchFreshness(f.core, f.search, [articleId]);
 const batches = f.search.batches;
 assert.deepEqual(await runCheckpointedSearchProjectionSync(f.bindings, step, 'growing'), result);
 assert.equal(f.search.batches, batches);
});

test('checkpointed search fails closed after two refreshes if inventory keeps growing', async t => {
 const f = await fixture(t);
 const terminalNames: string[] = [];
 const step: SearchSyncCheckpointAdapter = {
  inventory: (_name, run) => run(),
  managed: (_name, run) => run(),
  async terminal(name, run) {
   terminalNames.push(name);
   await invalidateSearchMetadata(f.core, `newly-managed-${terminalNames.length}`);
   return run();
  },
 };
 await assert.rejects(runCheckpointedSearchProjectionSync(f.bindings, step, 'churn'), ManagedSearchInventoryChangedError);
 assert.deepEqual(terminalNames, ['churn-unmanaged-reconcile', 'churn-refresh-1-unmanaged-reconcile', 'churn-refresh-2-unmanaged-reconcile']);
 assert.equal(f.core.rows('search_metadata_repairs_v1').find(row => row.article_id === 'newly-managed-3')?.status, 'pending');
 assert.equal(f.search.rows('search_metadata_guards_v1').some(row => row.article_id === 'newly-managed-3'), false);
});

test('checkpointed search propagates a different reconciliation error without refreshing', async t => {
 const f = await fixture(t);
 const original = new Error('search_projection.managed_inventory_changed_during_checkpoint');
 f.core.beforeStatement = sql => {
  if (sql.startsWith('SELECT COUNT(*) AS count FROM article_publications_p3')) throw original;
 };
 const names: string[] = [];
 async function checkpoint<T>(name: string, run: () => Promise<T>): Promise<T> {
  names.push(name);
  return run();
 }
 await assert.rejects(runCheckpointedSearchProjectionSync(f.bindings, {
  inventory: checkpoint, managed: checkpoint, terminal: checkpoint,
 }, 'unrelated'), error => error === original);
 assert.deepEqual(names, ['unrelated-managed-inventory', 'unrelated-managed-0001', 'unrelated-unmanaged-reconcile']);
});

test('verified metadata with damaged FTS or an actual tag change must still be invalidated and repaired',async(t)=>{
 const f=await fixture(t);
 await syncSearchProjectionForArticle(f.bindings,articleId);
 const approved=f.core.rows('search_metadata_repairs_v1')[0];
 f.search.db.exec("UPDATE search_fts SET title='corrupt'");
 const repaired=await syncSearchProjectionForArticle(f.bindings,articleId);
 assert.equal(repaired.verified,true);
 assert.notEqual(desired(f.search).fts.title,'corrupt');
 const afterDamage=f.core.rows('search_metadata_repairs_v1')[0];
 assert.equal(Number(afterDamage.revision),Number(approved.revision)+1);
 assert.equal(afterDamage.status,'verified');
 f.core.db.exec("INSERT INTO tags(id,slug,name,normalized_name,type,created_at,updated_at) VALUES('tag-real','real-update','진짜 변경','진짜 변경','topic','now','now');INSERT INTO article_tags(article_id,tag_id,created_at) VALUES('"+articleId+"','tag-real','now')");
 const pending=f.core.rows('search_metadata_repairs_v1')[0];
 assert.equal(pending.status,'pending');
 const updated=await syncSearchProjectionForArticle(f.bindings,articleId);
 assert.equal(updated.verified,true);
 assert.match(String(desired(f.search).document.tags_text),/진짜 변경/);
 const verified=f.core.rows('search_metadata_repairs_v1')[0];
 assert.equal(verified.revision,pending.revision,'sync must not invalidate an already pending Core trigger revision again');
 assert.equal(verified.applied_revision,pending.revision);
 await assertPublicSearchFreshness(f.core,f.search,[articleId]);
});
test('metadata journal is atomic with tags and repair survives Worker restart without P3 or generation changes',async(t)=>{const f=await fixture(t);await assert.rejects(assertPublicSearchFreshness(f.core,f.search,[articleId]),/metadata_pending/);await assert.rejects(overlayPublicGenerationRows(f.core,f.core.rows('articles')),/metadata_pending/);await syncSearchProjectionForArticle(f.bindings,articleId);await assertPublicSearchFreshness(f.core,f.search,[articleId]);const versions=f.core.rows('article_content_versions_p3').length;
 f.core.db.exec("INSERT INTO tags(id,slug,name,normalized_name,type,created_at,updated_at) VALUES('tag','equal','평등','평등','topic','now','now');INSERT INTO article_tags(article_id,tag_id,created_at) VALUES('"+articleId+"','tag','now')");await assert.rejects(assertPublicSearchFreshness(f.core,f.search,[articleId]),/metadata_pending/);assert.equal((await drainSearchMetadataRepairs(f.bindings)).failed,0);await assertPublicSearchFreshness(f.core,f.search,[articleId]);assert.match(String(f.search.rows('search_documents')[0].tags_text),/평등/);assert.equal(f.core.rows('article_content_versions_p3').length,versions);assert.equal(f.core.rows('e2e_generation_heads_v1').length,0);assert.equal(f.core.rows('search_metadata_repairs_v1')[0].status,'verified');
 f.core.db.exec('BEGIN');f.core.db.exec("UPDATE tags SET name='rollback'");f.core.db.exec('ROLLBACK');assert.equal(f.core.rows('search_metadata_repairs_v1')[0].status,'verified');});
test('metadata B then stale A cannot overwrite documents or FTS and stale completion cannot acknowledge B',async(t)=>{const f=await fixture(t);await syncSearchProjectionForArticle(f.bindings,articleId);const body=desired(f.search);await invalidateSearchMetadata(f.core,articleId);const a=(await claimMetadataRepair(f.core,articleId))!;await invalidateSearchMetadata(f.core,articleId);const b=(await claimMetadataRepair(f.core,articleId))!;await applyMetadataProjection(f.search,b,body.document,body.fts);await finishMetadataRepair(f.core,b);await assert.rejects(applyMetadataProjection(f.search,a,{...body.document,display_title:'stale'},body.fts),/e2e_search_generation_match/);await finishMetadataRepair(f.core,a);assert.equal(f.core.rows('search_metadata_repairs_v1')[0].applied_revision,b.revision);assert.equal(f.search.rows('search_metadata_guards_v1')[0].revision,b.revision);await assertPublicSearchFreshness(f.core,f.search,[articleId]);});
test('Core mutation during Search batch keeps public reads closed and next durable repair converges',async(t)=>{const f=await fixture(t);let once=false;f.search.beforeBatch=()=>{if(!once){once=true;f.core.db.exec("UPDATE articles SET review_state='summarized'");}};await assert.rejects(syncSearchProjectionForArticle(f.bindings,articleId),/core_changed/);await assert.rejects(assertPublicSearchFreshness(f.core,f.search,[articleId]),/metadata_pending/);f.search.beforeBatch=undefined;assert.equal((await drainSearchMetadataRepairs(f.bindings)).failed,0);await assertPublicSearchFreshness(f.core,f.search,[articleId]);});
test('legacy full sync respects persisted metadata guards and repairs FTS corruption independently of document checksum',async(t)=>{const f=await fixture(t);await syncSearchProjectionForArticle(f.bindings,articleId);f.search.db.exec("UPDATE search_fts SET title='corrupt'");await runNativeSearchProjectionSync(f.bindings);const body=desired(f.search);assert.notEqual(body.fts.title,'corrupt');await assert.rejects(applySearchProjectionPlan(f.search,planSearchProjectionFullRebuild([],[])),/e2e_search_generation_match/);assert.equal(f.search.rows('search_fts').length,1);assert.throws(()=>f.search.db.exec("DELETE FROM search_documents"),/metadata_unguarded_writer/);});
test('metadata guard yields to true approved E2E generation; old legacy attempts cannot return',async(t)=>{const f=await fixture(t);await syncSearchProjectionForArticle(f.bindings,articleId);const body=desired(f.search);await invalidateSearchMetadata(f.core,articleId);const old=(await claimMetadataRepair(f.core,articleId))!;const p=await publish(f.core,'e2e-upgrade');const message={schemaVersion:1,type:'e2e-search-repair',outboxId:p.generation!.searchRepairOutboxId};assert.equal((await consumeSearchRepair(f.core,f.search,message)).status,'awaiting_verification');await assert.rejects(applyMetadataProjection(f.search,old,body.document,body.fts),/e2e_search_generation_match/);assert.equal((await drainSearchMetadataRepairs(f.bindings)).failed,0);await assertPublicSearchFreshness(f.core,f.search,[articleId]);});
test('metadata failures retain attempt history and bounded retry budget',async(t)=>{const f=await fixture(t);const claim=(await claimMetadataRepair(f.core,articleId,'2026-10-12T00:00:00.000Z'))!;await finishMetadataRepair(f.core,claim,new Error('injected.search_unavailable'),'2026-10-12T00:00:01.000Z');assert.equal(f.core.rows('search_metadata_attempts_v1')[0].error_code,'injected.search_unavailable');assert.equal(await claimMetadataRepair(f.core,articleId,'2026-10-12T00:00:02.000Z'),undefined);const later=await claimMetadataRepair(f.core,articleId,'2026-10-12T00:02:00.000Z');assert.ok(later);assert.equal(later.attempt_count,2);assert.equal(f.core.rows('search_metadata_attempts_v1').length,2);});

test('legacy private review change withdraws via Core authority without approving or rewriting the body',async(t)=>{const f=await fixture(t);await syncSearchProjectionForArticle(f.bindings,articleId);f.core.db.exec("UPDATE articles SET review_state='closed_private'");await assert.rejects(syncSearchProjectionForArticle(f.bindings,articleId),/core_changed/);assert.equal(f.core.rows('article_publications_p3')[0].state,'withdrawn');assert.equal(f.search.rows('search_documents').length,0);assert.equal(f.search.rows('search_fts').length,0);assert.equal((await drainSearchMetadataRepairs(f.bindings)).failed,0);assert.equal(f.core.rows('article_content_versions_p3').length,1);assert.equal(f.core.rows('e2e_approval_evidence_v1').length,0);await assert.rejects(assertPublicSearchFreshness(f.core,f.search,[articleId]),/metadata_pending/);});

test('expired final metadata lease becomes visible dead-letter and additive replay preserves active read policy',async(t)=>{const f=await fixture(t);f.core.db.exec("UPDATE search_metadata_repairs_v1 SET status='leased',attempt_count=8,lease_until='2026-10-11T00:00:00.000Z'");const result=await drainSearchMetadataRepairs(f.bindings);assert.equal('deadLetterCount' in result?result.deadLetterCount:0,1);assert.equal('requiresAttention' in result?result.requiresAttention:false,true);assert.equal(f.core.rows('search_metadata_repairs_v1')[0].status,'dead_letter');f.core.db.exec(readFileSync(new URL('../d1/worldcons_core/0011_search_metadata_repair.sql',import.meta.url),'utf8'));assert.equal(f.core.rows('search_metadata_policy_v1')[0].public_read_required,1);assert.equal(f.core.rows('search_metadata_repairs_v1')[0].attempt_count,8);});

test('legacy cascade deletion preserves repair tombstone without a dangling freshness trigger blocking deletion',async(t)=>{const f=await fixture(t);await syncSearchProjectionForArticle(f.bindings,articleId);const {deleteCoreCanaryArticleFromD1}=await import('@/lib/cloudflare/core-write/authority');await deleteCoreCanaryArticleFromD1(f.core,articleId);assert.equal(f.core.rows('search_metadata_repairs_v1')[0].status,'pending');assert.equal((await drainSearchMetadataRepairs(f.bindings)).failed,0);assert.equal(f.search.rows('search_documents').length,0);assert.equal(f.search.rows('search_fts').length,0);assert.equal(f.search.rows('search_metadata_guards_v1')[0].tombstone,1);});

test('metadata-protected legacy public content comes from immutable published P3 while mutable Core drafts keep changing',async(t)=>{const f=await fixture(t);await syncSearchProjectionForArticle(f.bindings,articleId);const old=f.core.rows('article_content_versions_p3')[0];f.core.db.exec("UPDATE articles SET korean_title='미승인 초안',cleaned_text='unapproved text',summary_json='{}'");const [publicRow]=await overlayPublicGenerationRows(f.core,f.core.rows('articles'));assert.equal(publicRow.korean_title,old.korean_title);assert.equal(publicRow.cleaned_text,old.cleaned_text);assert.deepEqual(publicRow.summary_json,JSON.parse(String(old.summary_json)));assert.equal(f.core.rows('articles')[0].korean_title,'미승인 초안');assert.equal(f.core.rows('article_content_versions_p3').length,1);});
