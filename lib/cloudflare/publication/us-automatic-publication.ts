import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { currentGenerations, e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { prepareApprovalEvidence } from "@/lib/cloudflare/e2e/manual-approval";
import { approvalSourceMetadata, readArticlePublicationSnapshotFromD1, transitionArticlePublicationInD1, transitionArticleLifecycleInD1 } from "@/lib/cloudflare/core-write/authority";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { SCOTUS_AUTOMATIC_POLICY, scotusObject, scotusSourceProof, scotusAutomaticSnapshot, scotusSummaryEligible, scotusSha, scotusNormalizedText, type ScotusRow } from "@/lib/ingest/scotus-automatic-policy";
import { extractOfficialScotusPdf } from "../../../workers/async-pipeline/src/scotus-pdf";
import { SummarySchema } from "@/lib/ai/schema";
import { runD1SyncSummaryTags } from "@/lib/cloudflare/summary/d1-summary-drain";
import drafts from "../../../docs/operations/worldcons-us-pending-review-20261204.json";

export interface ScotusRawBucket {
  get(key:string):Promise<{arrayBuffer():Promise<ArrayBuffer>;size?:number}|null>;
  put(key:string,value:Uint8Array,options?:{httpMetadata?:{contentType:string}}):Promise<unknown>;
}
export async function verifyScotusArchivedSource(row:ScotusRow,bucket:ScotusRawBucket) {
  const m=scotusObject(row.source_metadata),p=scotusObject(m.officialPdf);
  const proof=typeof row.cleaned_text==="string"?await scotusSourceProof(m,String(row.canonical_url),String(row.original_title),row.cleaned_text):null;
  if(!proof||proof.bodyHash!==row.content_hash)throw Error("scotus.automatic_source_invalid");
  const blob=await bucket.get(String(p.r2Key));
  if(!blob||blob.size!==undefined&&blob.size!==Number(p.sizeBytes))throw Error("scotus.automatic_pdf_missing");
  const bytes=new Uint8Array(await blob.arrayBuffer());
  if(bytes.length!==p.sizeBytes||await scotusSha(bytes)!==proof.pdfHash)throw Error("scotus.automatic_pdf_hash_mismatch");
  const extracted=await extractOfficialScotusPdf(bytes,proof.docket);
  if(extracted.pageCount!==p.pageCount||scotusNormalizedText(extracted.text)!==row.cleaned_text)throw Error("scotus.automatic_pdf_body_mismatch");
  return proof;
}
export const SCOTUS_AUTO_CANDIDATES="FROM articles a WHERE a.source_key='us-scotus' AND a.content_type='opinion' AND a.status='summarized' AND a.translation_status='translated' AND a.lifecycle_collection_state='source_text_ready' AND a.lifecycle_processing_state='complete' AND a.lifecycle_review_state='unreviewed' AND a.lifecycle_attention_state='clear' AND COALESCE(a.review_state,'') IN ('','summarized') AND json_valid(a.source_metadata) AND json_extract(a.source_metadata,'$.scotusAutomatic.policy')='"+SCOTUS_AUTOMATIC_POLICY+"' AND json_extract(a.source_metadata,'$.collection.publishable')=1 AND COALESCE(json_extract(a.source_metadata,'$.scotusDraftRecovery.tagsReady'),1)=1 AND json_valid(a.summary_json) AND json_array_length(json_extract(a.summary_json,'$.riskFlags'))=0 AND NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id)";
export async function scotusPublicationReplay(core:D1RuntimeDatabase,articleId:string) {
  const [row]=await e2eRows(core,"SELECT p.version_id,p.revision FROM article_publications_p3 p JOIN articles a ON a.id=p.article_id WHERE a.id=? AND a.source_key='us-scotus' AND p.state='published'",articleId);
  if(!row)return null;
  const current=(await currentGenerations(core,[articleId])).get(articleId);
  return current?.input_current&&current.policy_version===SCOTUS_AUTOMATIC_POLICY&&current.expected_version_id===row.version_id?row:null;
}
export async function publishScotusAutomatically(core:D1RuntimeDatabase,articleId:string,bucket:ScotusRawBucket) {
  const [row]=await e2eRows(core,"SELECT a.* "+SCOTUS_AUTO_CANDIDATES+" AND a.id=?",articleId);
  if(!row)return null;
  const proof=await scotusAutomaticSnapshot(row);
  if(!proof)throw Error("scotus.automatic_summary_or_source_invalid");
  const verified=await verifyScotusArchivedSource(row,bucket);
  if(await sha256Canonical(proof)!==await sha256Canonical(verified))throw Error("scotus.automatic_snapshot_changed");
  const snapshot=await readArticlePublicationSnapshotFromD1(core,articleId);
  if(!snapshot.ok||snapshot.data.publicationState!==null||snapshot.data.legacyUpdatedAt!==row.updated_at)throw Error("scotus.automatic_snapshot_changed");
  const now=new Date().toISOString(), m=scotusObject(row.source_metadata);
  const {insert,context}=await prepareApprovalEvidence(core,articleId,{...row,source_metadata:approvalSourceMetadata(row.source_metadata,true)},
    SCOTUS_AUTOMATIC_POLICY,"automatic",{schema:"worldcons.scotus-automatic-approval.v1",humanApproval:false,legalAccuracyVerified:false,
      pdf:proof,checks:{officialHost:true,officialPdfHash:true,pdfTextMatches:true,docketVerified:true,constitutionalKeywordRelevant:true,
        summarySchema:true,noRiskFlags:true,automatedLegalAuditPassed:true}},now,
    {candidateId:"scotus:"+proof.docket,pipelineRunId:"scotus-auto:"+proof.pdfHash});
  const saved=await insert.all();
  if(saved.success===false||saved.error)throw Error("scotus.automatic_evidence_write_failed");
  const result=await transitionArticlePublicationInD1(core,{articleId,expectedVersionRevision:snapshot.data.versionRevision,
    expectedPublicationRevision:snapshot.data.publicationRevision,expectedLegacyUpdatedAt:snapshot.data.legacyUpdatedAt,
    idempotencyKey:"scotus-auto:"+context.evidenceRef,targetState:"published",captureLegacy:true,actorType:"compatibility",
    actorId:"worldcons-scotus-automatic",reason:"Verified official PDF, constitutional keyword relevance and automated summary checks.",
    provenanceActorType:m.scotusDraftRecovery?"import":"llm",provenanceActorId:m.scotusDraftRecovery?"scotus-draft-correction":String(row.translation_provider??"summary-worker"),
    modelRef:m.scotusDraftRecovery?null:String(row.translation_model??"")||null,e2eApproval:context});
  if(!result.ok)throw Error("scotus.automatic_publication:"+result.error.code);
  if(!result.data.generation)throw Error("scotus.automatic_generation_missing");
  return result.data;
}

/** Apply only previously prepared source-bound corrections. Policy migration
 * of old machine-only holds, not a human review action. Archive the old draft. */
export async function recoverScotusDraft(core:D1RuntimeDatabase,articleId:string,bucket:ScotusRawBucket) {
  const draft=drafts.items.find(x=>x.articleId===articleId);
  if(!draft)throw Error("scotus.recovery_target_unknown");
  const [row]=await e2eRows(core,"SELECT * FROM articles WHERE id=? AND source_key='us-scotus'",articleId);
  if(!row)throw Error("scotus.recovery_target_missing");
  const m=scotusObject(row.source_metadata),review=scotusObject(m.review),c=scotusObject(m.collection);
  const prior=scotusObject(m.scotusDraftRecovery);
  if(prior.policy===SCOTUS_AUTOMATIC_POLICY&&prior.previousSummaryHash===draft.expectedSummarySha256&&
    prior.newSummaryHash===await scotusSha(String(row.summary_json))&&await scotusAutomaticSnapshot(row)){
    const [pub]=await e2eRows(core,"SELECT state FROM article_publications_p3 WHERE article_id=?",articleId);
    if(!pub&&prior.tagsReady!==true)await finishDraftTags(core,row);
    return {state:"prepared",replay:true};
  }
  const summary=SummarySchema.parse(draft.proposedSummary);
  const proposed={...row,summary_json:JSON.stringify(summary),korean_title:summary.koreanTitle};
  if(row.status!=="summarized"||row.translation_status!=="translated"||row.review_state!=="needs_review"||
    row.lifecycle_review_state!=="needs_review"||row.lifecycle_attention_state!=="clear"||
    row.lifecycle_collection_state!=="source_text_ready"||row.lifecycle_processing_state!=="complete"||
    row.content_hash!==draft.expectedContentHash||row.canonical_url!==draft.officialUrl||c.publishable!==false||
    review.required!==true||review.reason!=="scotus_pdf_human_review_required"||Object.keys(review).length!==2||
    m.reviewHistory!=null||await scotusSha(String(row.summary_json))!==draft.expectedSummarySha256||
    await scotusSha(String(row.source_metadata))!==draft.expectedMetadataSha256||!scotusSummaryEligible(proposed))throw Error("scotus.recovery_snapshot_changed");
  const noArtifacts="NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM e2e_approval_evidence_v1 e WHERE e.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)";
  if(!(await e2eRows(core,"SELECT a.id FROM articles a WHERE a.id=? AND "+noArtifacts,articleId)).length)throw Error("scotus.recovery_protected");
  const events=await e2eRows(core,"SELECT actor_type,actor_id,reason_code FROM article_lifecycle_events_p2 WHERE article_id=? AND applied=1",articleId);
  if(!events.length||events.some(e=>!(e.actor_type==="ingestion"&&e.actor_id==="worldcons-ingest-native-v1"&&e.reason_code==="source_content_collected")&&
    !(e.actor_type==="summary_worker"&&e.actor_id==="us-private-summary"&&e.reason_code==="legacy.summary.completed")))throw Error("scotus.recovery_human_history");
  const proof=await verifyScotusArchivedSource(row,bucket);
  const ref="artifacts/scotus_private_summary_backup/"+articleId+"/"+draft.expectedSummarySha256+".json";
  const backup=new TextEncoder().encode(String(row.summary_json));
  await bucket.put(ref,backup,{httpMetadata:{contentType:"application/json"}});
  const stored=await bucket.get(ref);
  if(!stored||await scotusSha(new Uint8Array(await stored.arrayBuffer()))!==draft.expectedSummarySha256)throw Error("scotus.recovery_backup_failed");
  const next:ScotusRow={...m,scotusAutomatic:proof,collection:{...c,publishable:true,reason:"Verified official SCOTUS source; automatic publication checks apply."},
    scotusDraftRecovery:{policy:SCOTUS_AUTOMATIC_POLICY,previousSummaryHash:draft.expectedSummarySha256,
      newSummaryHash:await scotusSha(String(proposed.summary_json)),backupRef:ref,previousReview:review,humanApproval:false,tagsReady:false,correctedAt:new Date().toISOString()}};
  delete next.review;
  const revision=Number(row.lifecycle_revision),now=new Date().toISOString();
  const result=await transitionArticleLifecycleInD1(core,{articleId,expectedRevision:revision,
    idempotencyKey:"scotus-auto-migration:"+draft.expectedSummarySha256,actorType:"ingestion",actorId:"worldcons-scotus-automatic",
    source:"backfill.reconcile",reasonCode:"scotus_automatic_policy_migration",reviewState:"unreviewed"},[
    core.prepare("SELECT CASE WHEN EXISTS(SELECT 1 FROM articles a WHERE a.id=? AND a.source_key='us-scotus' AND a.updated_at IS ? AND a.source_metadata IS ? AND a.summary_json IS ? AND a.cleaned_text IS ? AND a.content_hash=? AND CAST(a.lifecycle_revision AS INTEGER)=? AND "+noArtifacts+") THEN 1 ELSE json('scotus_recovery_stale') END assertion")
      .bind(articleId,row.updated_at,row.source_metadata,row.summary_json,row.cleaned_text,row.content_hash,revision),
    core.prepare("UPDATE articles SET summary_json=?,korean_title=?,source_metadata=?,review_state='summarized',translation_provider=NULL,translation_model=NULL,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,embedding_input_hash=NULL,embedding_generated_at=NULL,updated_at=? WHERE id=?")
      .bind(proposed.summary_json,summary.koreanTitle,JSON.stringify(next),now,articleId),
  ]);
  if(!result.ok)throw Error("scotus.recovery_reconcile:"+result.error.code);
  const [after]=await e2eRows(core,"SELECT * FROM articles WHERE id=?",articleId);
  if(!after||after.lifecycle_review_state!=="unreviewed"||!await scotusAutomaticSnapshot(after))throw Error("scotus.recovery_readback");
  await finishDraftTags(core,after);
  return {state:"prepared",replay:false,backupRef:ref};
}

async function finishDraftTags(core:D1RuntimeDatabase,row:ScotusRow){
  await runD1SyncSummaryTags(String(row.id),SummarySchema.parse(scotusObject(row.summary_json)),String(row.original_published_at),{replace:true});
  const result=await core.prepare("UPDATE articles SET source_metadata=json_set(source_metadata,'$.scotusDraftRecovery.tagsReady',json('true')),updated_at=? WHERE id=? AND source_metadata IS ? AND summary_json IS ? AND updated_at IS ? AND NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=articles.id)")
    .bind(new Date().toISOString(),row.id,row.source_metadata,row.summary_json,row.updated_at).run!();
  if(result.success===false||result.error||Number(result.meta?.changes)!==1)throw Error("scotus.recovery_tags_stale");
}
