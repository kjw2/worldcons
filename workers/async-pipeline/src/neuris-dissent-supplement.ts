import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { approvalSourceMetadata,transitionArticlePublicationInD1,readArticlePublicationSnapshotFromD1 } from "@/lib/cloudflare/core-write/authority";
import { APPROVAL_HASH_SCHEMA,approvalIdentity,sha256Canonical,type E2EApprovalContext } from "@/lib/cloudflare/e2e/contracts";
import { canonicalJson } from "@/lib/backfill/canonical-json";
import { getIngestStageJobById,type IngestStageJobRow } from "@/lib/cloudflare/ingest-stages/repository";
import { NEURIS_DISSENT_TARGET as T,NEURIS_DISSENT_SUPPLEMENT_POLICY as POLICY,extractVerifiedDissentAppendix,
  verifyOriginalNeurisDissentVersion,correctedNeurisDissentSummary,dissentSupplementProof,supplementObject as obj,
  supplementSha,verifyNeurisDissentSupplementSnapshot } from "@/lib/ingest/neuris-dissent-supplement";
import { verifyArchivedNeuris } from "./neuris-bverfg-stage";
import { runNeurisCorePromotion,type NeurisBindings } from "./neuris-core-promotion";
import { screenNeurisPrivateAiSource } from "./neuris-downstream";
import { crawlNativeStageCandidate,type NativeCrawlerBindings } from "./native-crawler";
type Row=Record<string,unknown>;
const ACTOR="worldcons-neuris-official-dissent-repair";
const one=async(db:NeurisBindings["coreDb"],sql:string,...v:unknown[])=>(await e2eRows(db,sql,...v))[0];
async function verifyWebsiteJob(bindings:NeurisBindings,job:IngestStageJobRow){
  if(job.id!==T.websiteJobId||job.source_key!=="de-bverfg"||job.stage!=="normalize"||
    !["dead_letter","leased"].includes(job.status)||job.article_id!=="native:6c5617659ac24ba0d71237c3bae310b3"||
    job.source_version!==T.date||job.content_hash!==T.officialBodyHash||job.payload_ref!==T.archiveRef)
    throw Error("neuris_supplement.wrong_website_job");
  const a=await bindings.bucket.get(T.archiveRef);
  if(!a)throw Error("neuris_supplement.archive_missing");
  const bytes=await a.arrayBuffer();
  if(bytes.byteLength>1_000_000)throw Error("neuris_supplement.archive_bound");
  const payload=obj(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
  const candidate=obj(payload.candidate),metadata=obj(candidate.metadata);
  if(await sha256Canonical(payload)!==T.archiveHash||payload.fetchedAt!==T.archiveFetchedAt||
    candidate.sourceKey!=="de-bverfg"||candidate.url!==T.officialUrl||candidate.publishedAt!==T.date||payload.canonicalUrl!==T.officialUrl||
    metadata.bverfgOfficialSupplement!==true||metadata.officialIdentityVerification!=="bverfg-ecli-exact-v1"||
    obj(metadata.collection).sourceUrlVerified!==true||typeof payload.text!=="string")
    throw Error("neuris_supplement.archive_identity");
  return {text:payload.text,appendix:await extractVerifiedDissentAppendix(payload.text)};
}
export async function verifyPublishedDissentSupplement(bindings:NeurisBindings,job:IngestStageJobRow){
  const source=await verifyWebsiteJob(bindings,job),db=bindings.coreDb;
  const row=await one(db,"SELECT v.*,g.policy_version,g.generation_id,g.approval_key,p.revision AS pub_revision,z.state AS verification FROM article_publications_p3 p JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id JOIN e2e_generation_heads_v1 h ON h.article_id=p.article_id JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.expected_version_id=v.id JOIN e2e_generation_progress_v1 z ON z.generation_id=g.generation_id WHERE p.article_id=? AND p.state='published'",T.articleId);
  if(!row||row.policy_version!==POLICY||row.parent_version_id!==T.versionId||Number(row.revision)!==2||Number(row.pub_revision)!==2||
    row.verification!=="completed_verified")throw Error("neuris_supplement.publication_unverified");
  const previous=await one(db,"SELECT v.* FROM article_content_versions_p3 v JOIN bverfg_neuris_releases_v1 r ON r.article_id=v.article_id AND r.version_id=v.id WHERE v.id=? AND v.article_id=?",T.versionId,T.articleId);
  const verified=previous&&await verifyNeurisDissentSupplementSnapshot(row,previous);
  if(!verified||verified.appendix!==source.appendix)throw Error("neuris_supplement.publication_mismatch");
  const receipt=await one(db,"SELECT * FROM e2e_approval_evidence_v1 WHERE approval_key=? AND article_id=? AND policy_version=?",row.approval_key,T.articleId,POLICY);
  const doc=obj(receipt?.evidence_document),artifact=obj(doc.sourceArtifact);
  if(!receipt||doc.versionId!==row.id||doc.versionHash!==row.content_hash||artifact.appendix!==verified.appendix||
    artifact.summaryJson!==row.summary_json||artifact.versionMetadata!==row.source_metadata||
    await sha256Canonical(artifact)!==receipt.source_artifact_hash)throw Error("neuris_supplement.receipt_mismatch");
  return {policy:POLICY,articleId:T.articleId,versionId:String(row.id),generationId:String(row.generation_id),
    previousVersionId:T.versionId,archiveRef:T.archiveRef,officialBodyHash:T.officialBodyHash,dissentHash:T.dissentHash,dissentParagraphs:17};
}
export async function publishNeurisDissentSupplement(bindings:NeurisBindings,crawlerBindings:NativeCrawlerBindings,workflowId:string){
  const db=bindings.coreDb,job=await getIngestStageJobById(bindings.ingestDb,T.websiteJobId);
  if(!job||job.status!=="dead_letter"||job.last_error_code!=="neuris.core_identity_conflict")throw Error("neuris_supplement.wrong_job");
  const source=await verifyWebsiteJob(bindings,job);
  const oldJob=await getIngestStageJobById(bindings.ingestDb,T.normalizeJobId);
  if(!oldJob||oldJob.status!=="succeeded")throw Error("neuris_supplement.old_lineage");
  const original=await verifyArchivedNeuris({job:oldJob,ingestDb:bindings.ingestDb},bindings.bucket);
  const promoted=await runNeurisCorePromotion(bindings,T.normalizeJobId,new Date().toISOString());
  if(promoted.state!=="promoted_private"||!promoted.replay||promoted.articleId!==T.articleId||
    original.reviewReasons.length||original.bodySha256!==T.oldBodyHash||original.lineage.canonicalUrl!==T.apiUrl||
    obj(original.rawDetail).abweichendeMeinung!==T.apiHeading)
    throw Error("neuris_supplement.api_integrity");
  const old=await one(db,"SELECT v.* FROM article_content_versions_p3 v JOIN bverfg_neuris_releases_v1 r ON r.article_id=v.article_id AND r.version_id=v.id WHERE v.id=? AND v.article_id=?",T.versionId,T.articleId);
  if(!old)throw Error("neuris_supplement.previous_missing");
  const previous=await verifyOriginalNeurisDissentVersion(old);
  if(original.body!==previous.cleaned_text)throw Error("neuris_supplement.api_snapshot");
  const [a]=await e2eRows(db,"SELECT * FROM articles WHERE id=?",T.articleId);
  if(!a||a.content_hash!==T.oldBodyHash||a.cleaned_text!==null||a.summary_json!==null||a.status!=="summarized"||
    a.review_state!=="approved"||a.lifecycle_review_state!=="approved"||a.lifecycle_attention_state!=="clear")
    throw Error("neuris_supplement.core_seal");
  const snap=await readArticlePublicationSnapshotFromD1(db,T.articleId);
  if(!snap.ok)throw Error("neuris_supplement.snapshot_unavailable");
  if(snap.data.versionRevision===2&&snap.data.publicationRevision===2){
    const [current]=await e2eRows(db,"SELECT v.* FROM article_publications_p3 p JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id WHERE p.article_id=? AND p.state='published'",T.articleId);
    if(!current||!await verifyNeurisDissentSupplementSnapshot(current,previous))throw Error("neuris_supplement.replay_mismatch");
    return {articleId:T.articleId,versionId:String(current.id),replay:true};
  }
  if(snap.data.versionRevision!==1||snap.data.publicationRevision!==1||snap.data.publicationState!=="published")
    throw Error("neuris_supplement.head_changed");
  const fresh=await crawlNativeStageCandidate({sourceKey:"de-bverfg",url:T.officialUrl,title:T.docket,publishedAt:T.date,contentType:"decision",
    metadata:{collection:{},bverfgOfficialSupplement:true}},crawlerBindings);
  if(!fresh.fetched||fresh.status!==200||fresh.canonicalUrl!==T.officialUrl||
    fresh.candidate.metadata.officialIdentityVerification!=="bverfg-ecli-exact-v1"||fresh.text!==source.text)
    throw Error("neuris_supplement.fresh_official_mismatch");
  if(Object.values(screenNeurisPrivateAiSource(source.appendix)).some(n=>n>0))throw Error("neuris_supplement.direct_identifier");
  const summary=correctedNeurisDissentSummary(previous.summary_json);
  const now=new Date().toISOString(),metadata=approvalSourceMetadata({...obj(previous.source_metadata),neurisDissentSupplement:dissentSupplementProof()},true);
  const reviewed={...a,cleaned_text:previous.cleaned_text+"\n\n"+source.appendix,summary_json:JSON.stringify(summary),korean_title:summary.koreanTitle,
    source_metadata:metadata,summarized_at:now};
  if(!await verifyNeurisDissentSupplementSnapshot(reviewed,previous))throw Error("neuris_supplement.corrected_snapshot");
  const identity=await approvalIdentity(T.articleId,reviewed,POLICY);
  const artifact={proof:dissentSupplementProof(),appendix:source.appendix,summaryJson:reviewed.summary_json,versionMetadata:JSON.stringify(metadata)};
  const artifactHash=await sha256Canonical(artifact);
  const context:E2EApprovalContext={hashSchema:APPROVAL_HASH_SCHEMA,mode:"automatic",policyVersion:POLICY,evidenceRef:"core:e2e-approval:"+identity.approvalKey,
    sourceEvidenceRef:"core:neuris-dissent-supplement:"+artifactHash,pipelineRunId:"neuris-dissent:"+workflowId,discoveryCandidateId:job.article_id};
  let failureReason:string|undefined;
  const result=await transitionArticlePublicationInD1(db,{articleId:T.articleId,expectedVersionRevision:1,expectedPublicationRevision:1,
    expectedLegacyUpdatedAt:snap.data.legacyUpdatedAt,idempotencyKey:"neuris-dissent-supplement:"+identity.approvalKey,targetState:"published",
    captureLegacy:true,actorType:"system",actorId:ACTOR,provenanceActorType:"import",provenanceActorId:ACTOR,promptRef:POLICY,
    reason:"Supplement the original verified NeuRIS opinion with the exact official court dissent; preserve the first release.",e2eApproval:context},undefined,{
    reviewedArticle:reviewed,
    onFailure(reason){failureReason=reason;},
    async approvalEvidence(version:Row){
      if(!await verifyNeurisDissentSupplementSnapshot(version,previous)||version.summary_json!==artifact.summaryJson||version.source_metadata!==artifact.versionMetadata||
        await sha256Canonical(await approvalIdentity(T.articleId,version,POLICY))!==await sha256Canonical(identity))throw Error("neuris_supplement.version_binding");
      const document={schema:"worldcons.neuris-dissent-supplement-approval.v1",...identity,articleId:T.articleId,policyVersion:POLICY,actorId:ACTOR,
        versionId:version.id,versionHash:version.content_hash,sourceArtifact:artifact,sourceArtifactHash:artifactHash,sourceArtifactRef:context.sourceEvidenceRef,
        candidateId:context.discoveryCandidateId,pipelineRunId:context.pipelineRunId,observedAt:now,humanApproval:false,legalAccuracyVerified:false,
        checks:{officialIdentity:true,officialOrder:true,archivedApiIntegrity:true,fullDissent:true,previousReleasePreserved:true,summarySchema:true,automatedLegalAuditPassed:true,directIdentifierScreenPassed:true}};
      return db.prepare("INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(identity.approvalKey,T.articleId,identity.approvalSnapshotHash,identity.sourceContentHash,POLICY,context.evidenceRef,context.sourceEvidenceRef,
          artifactHash,context.discoveryCandidateId,context.pipelineRunId,canonicalJson(document),now);
    }
  });
  if(!result.ok)throw Error("neuris_supplement.publication:"+result.error.code+(failureReason?":"+failureReason:""));
  if(!result.data.generation)throw Error("neuris_supplement.generation_missing");
  return {articleId:T.articleId,versionId:result.data.versionId,generationId:result.data.generation.generationId,replay:false};
}
