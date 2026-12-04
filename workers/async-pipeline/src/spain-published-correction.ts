import type {D1RuntimeDatabase} from "@/lib/cloudflare/d1/runtime-binding";
import {e2eRows} from "@/lib/cloudflare/e2e/generation-state";
import {approvalSourceMetadata,readArticlePublicationSnapshotFromD1,transitionArticlePublicationInD1} from "@/lib/cloudflare/core-write/authority";
import {approvalIdentity,APPROVAL_HASH_SCHEMA,sha256Canonical,type E2EApprovalContext} from "@/lib/cloudflare/e2e/contracts";
import {canonicalJson} from "@/lib/backfill/canonical-json";
import {readSpainOfficialAdvisorySnapshot,type NativeCrawlerBindings} from "./native-crawler";
import {SPAIN_PUBLISHED_CORRECTION_POLICY as POLICY,SPAIN_CORRECTION_SOURCE as SOURCE,spainCorrectionTarget,spainCorrectionObject as obj,
  spainCorrectionSha,compactSpanish,spainArchivedSections,cleanSpainStructuredOrder,spainCoverage,correctedSpainSummary,verifySpainCorrectionSnapshot} from "@/lib/ingest/spain-published-correction";
type Row=Record<string,unknown>;
const one=async(db:D1RuntimeDatabase,sql:string,...args:unknown[])=>(await e2eRows(db,sql,...args))[0];

export async function repairPublishedSpainSummary(ctx:{coreDb:D1RuntimeDatabase;bindings:NativeCrawlerBindings;fetch?:typeof fetch},articleId:string,workflowId:string){
  const target=spainCorrectionTarget(articleId);
  if(!target)throw Error("spain_correction.target_not_allowed");
  const {source,draft}=target,core=ctx.coreDb;
  const a=await one(core,"SELECT * FROM articles WHERE id=? AND source_key=?",articleId,SOURCE);
  const old=await one(core,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",source.versionId,articleId);
  const pub=await one(core,"SELECT * FROM article_publications_p3 WHERE article_id=?",articleId);
  const h=await one(core,"SELECT * FROM article_revision_heads_v4 WHERE article_id=?",articleId);
  const h3=await one(core,"SELECT * FROM article_version_heads_p3 WHERE article_id=?",articleId);
  const g=await one(core,"SELECT x.* FROM e2e_generation_heads_v1 h JOIN e2e_generations_v1 x ON x.generation_id=h.generation_id WHERE h.article_id=?",articleId);
  if(!a||!old||!pub||!h||!h3||a.source_key!==SOURCE||a.canonical_url!==source.url||a.original_title!==source.title||
    a.original_published_at!==source.decisionDate||old.canonical_url!==source.url||old.original_title!==source.title||
    old.original_published_at!==source.decisionDate||old.content_hash!==source.versionHash||old.version_role!=null||
    typeof old.cleaned_text!=="string"||old.cleaned_text.length!==source.archivedChars||await spainCorrectionSha(old.cleaned_text)!==source.archivedBodyHash||
    await spainCorrectionSha(String(old.summary_json))!==source.oldSummaryHash||a.cleaned_text!==old.cleaned_text||
    a.status!=="summarized"||a.translation_status!=="translated"||a.lifecycle_collection_state!=="source_text_ready"||
    a.lifecycle_processing_state!=="complete"||a.lifecycle_review_state!=="unreviewed"||a.lifecycle_attention_state!=="clear"||
    ![null,"summarized"].includes(a.review_state as never)||pub.state!=="published")throw Error("spain_correction.snapshot_changed");
  const meta=obj(a.source_metadata),c=obj(meta.collection),safety=obj(meta.collectionSafety);
  if(meta.review!=null||meta.reviewHistory!=null||c.publishable!==true||c.sourceTextAvailable!==true||c.sourceUrlVerified!==true||
    c.robotsDisallowed===true||safety.publishable!==true||safety.contenidoIrrelevanteParaInternet!==false||
    meta.sourceTextStatus==="not_available"||[true,1,"1"].includes(obj(meta.catalog).sourceOnly as never)||
    String(meta.hjId)!==String(source.hj))throw Error("spain_correction.review_or_source_hold");
  if(await one(core,"SELECT article_id FROM case_catalog_publications_v1 WHERE article_id=?",articleId))throw Error("spain_correction.catalog_protected");
  // Idempotent replay after the new immutable version was committed.
  if(g){
    const current=await one(core,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",pub.version_id,articleId);
    if(g.policy_version===POLICY&&g.expected_version_id===pub.version_id&&current&&await verifySpainCorrectionSnapshot(current)){
      const out=await one(core,"SELECT outbox_id FROM e2e_search_repair_outbox_v1 WHERE generation_id=?",g.generation_id);
      if(!out)throw Error("spain_correction.missing_outbox");
      return {articleId,versionId:String(pub.version_id),publicationRevision:Number(pub.revision),generationId:String(g.generation_id),outboxId:String(out.outbox_id),replay:true};
    }
    throw Error("spain_correction.other_generation");
  }
  if(pub.version_id!==source.versionId||h.current_version_id!==source.versionId||h3.current_version_id!==source.versionId||
    Number(h.current_revision)!==Number(old.revision)||Number(h3.current_revision)!==Number(old.revision)||Number(pub.revision)!==source.publicationRevision)
    throw Error("spain_correction.head_changed");
  const owners=await e2eRows(core,"SELECT id FROM articles WHERE source_key=? AND (canonical_url=? OR CAST(json_extract(source_metadata,'$.hjId') AS TEXT)=?) LIMIT 2",SOURCE,source.url,String(source.hj));
  if(owners.length!==1||owners[0].id!==articleId)throw Error("spain_correction.duplicate_owner");
  const official=await readSpainOfficialAdvisorySnapshot(source.hj,ctx.bindings,{fetch:ctx.fetch});
  if(official.explicitlyRestricted||official.candidate.url!==source.url||official.candidate.title!==source.officialTitle||
    official.candidate.publishedAt!==source.decisionDate||official.text.length!==source.officialChars||
    await spainCorrectionSha(official.text)!==source.officialBodyHash)throw Error("spain_correction.official_source_changed");
  const sections=spainArchivedSections(old.cleaned_text,source.structuredOrder),normalized=compactSpanish(official.text);
  const order=compactSpanish(sections.order),majority=compactSpanish(sections.reasons),dissent=compactSpanish(sections.opinions);
  const orderAt=normalized.indexOf(order);
  if(await spainCorrectionSha(order)!==source.orderHash||
    (source.structuredOrder?(compactSpanish(cleanSpainStructuredOrder(official.sections.disposition))!==order||
      await spainCorrectionSha(official.sections.reasons)!==source.officialReasonsHash||
      await spainCorrectionSha(official.sections.opinions)!==source.officialOpinionsHash):orderAt<0))throw Error("spain_correction.official_order_changed");
  const officialMajority=source.structuredOrder?compactSpanish(official.sections.reasons):normalized.slice(0,orderAt);
  const officialDissent=source.structuredOrder?compactSpanish(official.sections.opinions):normalized.slice(orderAt+order.length);
  for(const [i,x] of draft.reasonAnchors.entries()){
    const anchor=compactSpanish(x);
    if(!majority.includes(anchor)||!officialMajority.includes(anchor))throw Error("spain_correction.reason_anchor_mismatch:"+i);
  }
  for(const [i,x] of draft.opinionAnchors.entries()){
    const anchor=compactSpanish(x);
    if(!dissent.includes(anchor)||!officialDissent.includes(anchor))throw Error("spain_correction.opinion_anchor_mismatch:"+i);
  }
  const summary=await correctedSpainSummary(articleId,old.summary_json,old.cleaned_text,source.title);
  const summaryJson=JSON.stringify(summary);
  const newSummaryHash=await sha256Canonical(JSON.parse(summaryJson));
  const recorded=obj(meta.spainSummaryCorrection);
  let after=a;
  if(recorded.policy===POLICY){
    if(a.summary_json!==summaryJson||!await verifySpainCorrectionSnapshot(a))throw Error("spain_correction.prepared_changed");
  }else{
    if(a.summary_json!==old.summary_json)throw Error("spain_correction.old_summary_changed");
    const now=new Date().toISOString();
    const evidence={policy:POLICY,hj:source.hj,previousVersionId:source.versionId,previousSummaryHash:source.oldSummaryHash,
      archivedBodyHash:source.archivedBodyHash,officialBodyHash:source.officialBodyHash,orderHash:source.orderHash,officialOrderMatched:true,
      ...(source.structuredOrder?{officialReasonsHash:source.officialReasonsHash,officialOpinionsHash:source.officialOpinionsHash}:{}),
      correctedSummaryHash:newSummaryHash,archivedCoverage:await spainCoverage(old.cleaned_text),officialCoverage:await spainCoverage(official.text),
      anchorsHash:await sha256Canonical({reasons:draft.reasonAnchors,opinions:draft.opinionAnchors}),coverageScope:"complete_hash_coverage_targeted_legal_review",
      humanApproval:false,legalAccuracyVerified:false,verifiedAt:now};
    const next=JSON.stringify({...meta,spainSummaryCorrection:evidence});
    if(!await verifySpainCorrectionSnapshot({...a,summary_json:summaryJson,korean_title:summary.koreanTitle,source_metadata:next}))throw Error("spain_correction.new_snapshot_invalid");
    const token=crypto.randomUUID();
    if(!core.batch)throw Error("spain_correction.batch_missing");
    const results=await core.batch([
      core.prepare("INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id JOIN article_revision_heads_v4 h ON h.article_id=a.id JOIN article_version_heads_p3 h3 ON h3.article_id=a.id WHERE a.id=? AND a.updated_at IS ? AND a.source_metadata IS ? AND a.content_hash IS ? AND a.cleaned_text IS v.cleaned_text AND a.summary_json IS v.summary_json AND a.summary_json IS ? AND a.status='summarized' AND a.translation_status='translated' AND a.review_state IS ? AND a.lifecycle_review_state='unreviewed' AND a.lifecycle_attention_state='clear' AND CAST(a.lifecycle_revision AS INTEGER)=? AND p.state='published' AND p.version_id=? AND CAST(p.revision AS INTEGER)=? AND v.content_hash=? AND h.current_version_id=v.id AND h3.current_version_id=v.id AND h.current_revision=v.revision AND h3.current_revision=v.revision AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)) THEN 1 ELSE 0 END)")
        .bind(token,articleId,a.updated_at,a.source_metadata,a.content_hash,a.summary_json,a.review_state,Number(a.lifecycle_revision),source.versionId,source.publicationRevision,source.versionHash),
      core.prepare("UPDATE articles SET summary_json=?,korean_title=?,source_metadata=?,summarized_at=?,translated_at=?,translation_provider=NULL,translation_model=NULL,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,embedding_input_hash=NULL,embedding_generated_at=NULL,updated_at=? WHERE id=?")
        .bind(summaryJson,summary.koreanTitle,next,now,now,now,articleId),
      core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=?").bind(token)
    ]);
    if(results.some(r=>r.success===false||r.error))throw Error("spain_correction.prepare_failed");
    after=await one(core,"SELECT * FROM articles WHERE id=?",articleId);
  }
  const proof=after&&await verifySpainCorrectionSnapshot(after);
  if(!proof||after.summary_json!==summaryJson||after.cleaned_text!==old.cleaned_text)throw Error("spain_correction.readback_failed");
  const snapshot=await readArticlePublicationSnapshotFromD1(core,articleId);
  if(!snapshot.ok||snapshot.data.versionRevision!==Number(old.revision)||snapshot.data.publicationRevision!==source.publicationRevision||
    snapshot.data.legacyUpdatedAt!==after.updated_at)throw Error("spain_correction.publication_snapshot_changed");
  // Compact, actual official recheck evidence: do not store another copy of
  // the 1.34M-character source inside the approval document.
  const versionCandidate={...after,source_metadata:approvalSourceMetadata(after.source_metadata,true)};
  const identity=await approvalIdentity(articleId,versionCandidate,POLICY);
  const artifactHash=await sha256Canonical(proof),artifactRef="core:spain-correction-source:"+artifactHash;
  const evidenceRef="core:e2e-approval:"+identity.approvalKey,candidateId="hj-correction:"+source.hj,pipelineRunId="spain-correction:"+workflowId;
  const now=new Date().toISOString();
  const document={schema:"worldcons.spain-published-summary-correction-approval.v1",...identity,articleId,policyVersion:POLICY,
    sourceArtifact:proof,sourceArtifactHash:artifactHash,sourceArtifactRef:artifactRef,candidateId,pipelineRunId,observedAt:now,
    humanApproval:false,legalAccuracyVerified:false,checks:{officialIdentity:true,officialDate:true,officialOrder:true,reasonAnchors:true,opinionAnchors:true,fullHashCoverage:true,summarySchema:true,noRiskFlags:true}};
  await e2eRows(core,"INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(approval_key) DO NOTHING",
    identity.approvalKey,articleId,identity.approvalSnapshotHash,identity.sourceContentHash,POLICY,evidenceRef,artifactRef,artifactHash,candidateId,pipelineRunId,canonicalJson(document),now);
  const saved=await one(core,"SELECT * FROM e2e_approval_evidence_v1 WHERE approval_key=?",identity.approvalKey);
  if(!saved||saved.article_id!==articleId||saved.source_artifact_hash!==artifactHash||saved.policy_version!==POLICY||
    saved.approval_snapshot_hash!==identity.approvalSnapshotHash||saved.source_content_hash!==identity.sourceContentHash)throw Error("spain_correction.evidence_mismatch");
  const context:E2EApprovalContext={mode:"automatic",hashSchema:APPROVAL_HASH_SCHEMA,policyVersion:POLICY,evidenceRef:String(saved.evidence_ref),
    sourceEvidenceRef:String(saved.source_artifact_ref),pipelineRunId:String(saved.pipeline_run_id),discoveryCandidateId:String(saved.discovery_candidate_id)};
  const result=await transitionArticlePublicationInD1(core,{articleId,expectedVersionRevision:snapshot.data.versionRevision,expectedPublicationRevision:source.publicationRevision,
    expectedLegacyUpdatedAt:snapshot.data.legacyUpdatedAt,idempotencyKey:"spain-correction:"+identity.approvalKey,
    targetState:"published",captureLegacy:true,actorType:"compatibility",actorId:POLICY,provenanceActorType:"import",provenanceActorId:POLICY,
    promptRef:POLICY,reason:"Correct verified disposition and legal reasoning of the exact historical HJ summary; retain original public version.",
    safeMetadata:{previousVersionId:source.versionId,officialEvidenceHash:artifactHash,humanApproval:false},e2eApproval:context});
  if(!result.ok)throw Error("spain_correction.publication:"+result.error.code);
  if(!result.data.generation?.searchRepairOutboxId)throw Error("spain_correction.generation_missing");
  return {articleId,versionId:result.data.versionId,publicationRevision:result.data.publicationRevision,
    generationId:result.data.generation.generationId,outboxId:result.data.generation.searchRepairOutboxId,
    replay:false,archivedCoverage:{chars:Number(obj(proof.archivedCoverage).chars),chunks:Number(obj(proof.archivedCoverage).chunks),manifestHash:String(obj(proof.archivedCoverage).manifestHash)},
    officialCoverage:{chars:Number(obj(proof.officialCoverage).chars),chunks:Number(obj(proof.officialCoverage).chunks),manifestHash:String(obj(proof.officialCoverage).manifestHash)}};
}
