import { RELEASE_POLICY, verifyReviewedRelease } from "./reviewed-release-policy";
import { canonicalOfficialArticleUrl } from "@/lib/search/official-case-url";
import { HISTORY_POLICY, verifyHistoricalSearch } from "./german-publication-snapshot";
import { SCOTUS_AUTOMATIC_POLICY,scotusAutomaticSnapshot } from "@/lib/ingest/scotus-automatic-policy";
import { SPAIN_PUBLISHED_CORRECTION_POLICY,verifySpainCorrectionSnapshot } from "@/lib/ingest/spain-published-correction";
import { SPAIN_PRIORITY_APPROVAL_SCHEMA, SPAIN_PRIORITY_CORRECTION_POLICY, spainPriorityTarget, verifySpainPriorityVersion } from "@/lib/ingest/spain-priority-correction";
import { SPAIN_REMAINING_APPROVAL_SCHEMA, SPAIN_REMAINING_CHECKS, SPAIN_REMAINING_POLICY } from "@/lib/ingest/spain-remaining-review";
import { spainRemainingTarget, verifySpainRemainingVersion } from "@/lib/ingest/spain-remaining-manifest";
import { checkSpainRemainingOwners } from "../core-write/spain-remaining-correction";
import { NEURIS_DISSENT_SUPPLEMENT_POLICY,NEURIS_DISSENT_TARGET,verifyNeurisDissentSupplementSnapshot } from "@/lib/ingest/neuris-dissent-supplement";
import { PINPOINT_POLICY, verifyPinpointRelease } from "@/lib/ingest/neuris-pinpoint";
import { GERMANY_LEGACY_POLICY, germanJoinedTarget, germanLegacyTarget, type GermanTarget } from "@/lib/ingest/germany-legacy-correction";
import { GERMANY_JOINED_POLICY } from "@/lib/ingest/germany-joined-dockets";
import { GERMANY_COMPLETE_SOURCE_POLICY, germanCompleteTarget } from "@/lib/ingest/germany-complete-source";
import { GERMANY_ECLI_POLICY, germanEcliTarget } from "@/lib/ingest/germany-ecli-correction";
import { GERMANY_DISSENT_SUMMARY_POLICY, germanDissentSummaryTarget } from "@/lib/ingest/germany-dissent-summary";
import { GERMANY_SOURCE_FLAG_SUMMARY_POLICY, germanSourceFlagSummaryTarget } from "@/lib/ingest/germany-source-flag-summary";
import { verifyGermanApproval } from "../core-write/germany-legacy-correction";
import { franceConstitUrlId, franceLegifranceEvidenceMatches } from "@/lib/ingest/france-legifrance-identity";
import { SummarySchema, applicableSummaryRiskFlags, hasInstitutionalConstitutionalScope, INSTITUTIONAL_CONSTITUTIONAL_SCOPE_POLICY } from "@/lib/ai/schema";
import { allPredicates } from "./sql-predicates";
import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { canonicalJson } from "@/lib/backfill/canonical-json";
import { canonicalArticleCaseNumber, normalizeCaseNumber } from "@/lib/search/case-number";
import { approvalIdentity, sha256Canonical, HUMAN_APPROVAL_POLICY, NEURIS_OPERATOR_APPROVAL_POLICY, OFFICIAL_DATE_ONLY_POLICY, REMOVAL_AUTHORITY_POLICY, GERMAN_WEBSITE_POLICY, STAGED_APPROVAL_POLICY } from "./contracts";
import { websiteProofMatches } from "./german-website-approval";
import { currentGenerations, e2eRows, type GenerationRow } from "./generation-state";
import { desiredSearchProjection } from "./search-repair-consumer";
import { projectionFingerprints, projectionMatches, inspectSearchProjection, searchIdentity } from "./search-generation-guard";
import { CURRENT_OUTBOX_SQL, isSearchRepairMessage } from "./search-repair-dispatcher";

export interface SearchVerificationOptions {
  transport?:"external-http"|"root-public-provider-service-binding";
  apiBaseUrl:string;
  fetch?:typeof fetch;
  clock?:()=>string;
  workerId?:string;
  deploymentRef:string;
}
function after(now:string,seconds:number) { return new Date(Date.parse(now)+seconds*1000).toISOString(); }
export function verificationApiBase(value:string) {
  const url=new URL(value);
  if (url.protocol!=="https:"||url.username||url.password||url.search||url.hash
    || !/^\/api(?:\/cclrag2)?\/?$/.test(url.pathname)) throw new Error("e2e.invalid_verification_api_base");
  return url.href.replace(/\/$/,"");
}
function record(value:unknown):GenerationRow {
  if (!value||typeof value!=="object"||Array.isArray(value)) throw new Error("e2e.api_contract_mismatch");
  return value as GenerationRow;
}
export async function probeVerificationApi(url:string,options:SearchVerificationOptions,clock:()=>string) {
  let response:Response;
  try {response=await (options.fetch??fetch)(url,{redirect:"manual",cache:"no-store",signal:AbortSignal.timeout(8000),
    headers:{"cache-control":"no-cache","x-request-id":crypto.randomUUID()}});} catch(error) {
    console.error(JSON.stringify({event:"e2e_api_probe_failure",phase:"fetch",errorName:error instanceof Error?error.name:"Unknown",errorSummary:error instanceof Error?error.message.replace(/https?:\/\/\S+/g,"[url]").slice(0,240):null}));
    throw new Error("e2e.api_fetch_failed");
  }
  if(response.status>=300&&response.status<400)throw new Error("e2e.api_redirect_rejected");
  const reader=response.body?.getReader(),chunks:Uint8Array[]=[]; let size=0;
  if (reader) try {
    for (;;) { const part=await reader.read(); if (part.done) break; size+=part.value.byteLength;
      if (size>500000) { await reader.cancel(); throw new Error("e2e.api_response_too_large"); } chunks.push(part.value); }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(size); let offset=0; for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.byteLength; }
  const text=new TextDecoder().decode(bytes);
  let body:GenerationRow;try {body=record(JSON.parse(text));}catch {console.error(JSON.stringify({event:"e2e_api_probe_failure",phase:"decode",status:response.status,contentType:response.headers.get("content-type")}));throw new Error("e2e.api_json_invalid");}
  return {status:response.status,body,evidence:{url,transport:options.transport??"external-http",status:response.status,observedAt:clock(),
    responseHash:await sha256Canonical(body),cacheControl:response.headers.get("cache-control")}};
}
function checkItem(item:GenerationRow,v:GenerationRow,base:string) {
  const metadata=typeof v.source_metadata==="string"?JSON.parse(v.source_metadata):v.source_metadata;
  const caseNumber=canonicalArticleCaseNumber({sourceKey:String(v.source_key),originalTitle:String(v.original_title),metadata});
  const title=String(v.korean_title||v.original_title).trim(),original=String(v.original_url).trim(),canonical=String(v.canonical_url||v.original_url).trim();
  if (item.id!==v.article_id||item.slug!==v.slug||item.title!==title||item.caseNumber!==(caseNumber??null)
    || canonicalOfficialArticleUrl(String(v.source_key), String(item.originalUrl))!==canonicalOfficialArticleUrl(String(v.source_key), original)||item.canonicalUrl!==canonical||item.detailApiUrl!==`${base}/articles/${encodeURIComponent(String(v.slug))}`)
    throw new Error("e2e.api_identity_mismatch");
}
const tagsSql=`SELECT json_group_array(json_object('tag_id',tag_id,'confidence',confidence,'slug',slug,'name',name,
  'normalized_name',normalized_name,'type',type)) FROM (SELECT at.tag_id,at.confidence,t.slug,t.name,t.normalized_name,t.type
  FROM article_tags at LEFT JOIN tags t ON t.id=at.tag_id WHERE at.article_id=o.article_id ORDER BY at.tag_id COLLATE BINARY)`;

/** Single-Article set/content/API verification; this is not a corpus-wide audit. */
export async function verifySearchRepair(core:D1RuntimeDatabase,search:D1RuntimeDatabase,message:unknown,
  options:SearchVerificationOptions) {
  if (!isSearchRepairMessage(message)) return {status:"invalid"} as const;
  const base=verificationApiBase(options.apiBaseUrl);
  if (!options.deploymentRef.trim()||options.deploymentRef.length>500) throw new Error("e2e.verification_deployment_ref_required");
  const clock=()=>new Date(options.clock?.()??Date.now()).toISOString(),now=clock();
  const owner=options.workerId??`e2e-verifier:${crypto.randomUUID()}`;
  if (!owner.trim()||owner.length>160) throw new Error("e2e.invalid_verifier_owner");
  const row=(await e2eRows(core,"SELECT * FROM e2e_search_repair_outbox_v1 WHERE outbox_id=?",message.outboxId))[0];
  if (!row) return {status:"missing"} as const;
  const g=(await currentGenerations(core,[String(row.article_id)])).get(String(row.article_id));
  if (!g||g.generation_id!==row.generation_id||row.status==="superseded") return {status:"superseded"} as const;
  if (!g.input_current) return {status:"blocked"} as const;
  if (row.status==="verified") return {status:"already_verified"} as const;
  if (row.status==="dead_letter") return {status:"dead_letter",errorCode:typeof row.last_error_code==="string"&&row.last_error_code?row.last_error_code:"e2e.staged_dead_letter"} as const;
  const receipt=(await e2eRows(core,"SELECT * FROM e2e_search_apply_receipts_v1 WHERE generation_id=?",g.generation_id))[0];
  if (!receipt||Number(receipt.fencing_token)!==Number(row.fencing_token)||row.status==="leased") return {status:"awaiting_application"} as const;
  await e2eRows(core,`INSERT INTO e2e_verification_jobs_v1 (generation_id,next_attempt_at,updated_at)
    VALUES (?,?,?) ON CONFLICT(generation_id) DO NOTHING`,g.generation_id,now,now);
  const job=(await e2eRows(core,"SELECT * FROM e2e_verification_jobs_v1 WHERE generation_id=?",g.generation_id))[0];
  if (["dead_letter","blocked"].includes(String(job.status))) return {status:"dead_letter",errorCode:typeof job.last_error_code==="string"&&job.last_error_code?job.last_error_code:"e2e.staged_dead_letter"} as const;
  if (job.status==="leased"&&String(job.lease_expires_at)>now||String(job.next_attempt_at)>now) return {status:"retry"} as const;
  const current=`EXISTS (SELECT 1 FROM e2e_search_repair_outbox_v1 o
    JOIN e2e_search_apply_receipts_v1 r ON r.generation_id=o.generation_id
    WHERE o.generation_id=j.generation_id AND o.outbox_id=? AND o.status IN ('pending','retry_wait')
      AND o.fencing_token=? AND r.fencing_token=o.fencing_token AND ${CURRENT_OUTBOX_SQL})`;
  const currentValues=[row.outbox_id,receipt.fencing_token];
  // Verification failures have their own budget. Exhaustion atomically stops
  // dispatcher redispatch without consuming or changing the Search apply budget.
  const settleFailure=async(at:string,code:string,dead:boolean,due:string,where:string,values:unknown[])=>{
    if (!core.batch) return false;
    const token=crypto.randomUUID();
    const statements=[
      core.prepare(`INSERT INTO e2e_commit_guards_v1 (token,assertion) VALUES (?,CASE WHEN EXISTS
        (SELECT 1 FROM e2e_verification_jobs_v1 j WHERE ${where}) THEN 1 ELSE 0 END)`).bind(token,...values),
      core.prepare(`UPDATE e2e_verification_jobs_v1 SET status=?,first_failure_at=COALESCE(first_failure_at,?),
        next_attempt_at=?,last_error_code=?,claimed_by=NULL,lease_expires_at=NULL,verification_fence=verification_fence+1,
        updated_at=? WHERE generation_id=?`).bind(dead?"dead_letter":"retry_wait",at,due,code,at,g.generation_id),
    ];
    if (dead) statements.push(
      core.prepare(`UPDATE e2e_search_repair_outbox_v1 SET status='dead_letter',last_error_code=?,
        claimed_by=NULL,lease_expires_at=NULL,dispatch_owner=NULL,dispatch_token=NULL,dispatch_lease_expires_at=NULL,
        dispatch_fence=dispatch_fence+1,updated_at=? WHERE outbox_id=?`).bind(code,at,row.outbox_id),
      core.prepare(`UPDATE e2e_generation_progress_v1 SET state='dead_letter',last_error_code=?,updated_at=?
        WHERE generation_id=?`).bind(code,at,g.generation_id));
    statements.push(core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=?").bind(token));
    try { const results=await core.batch(statements); return results.length===statements.length&&results.every(r=>r.success!==false&&!r.error); }
    catch { return false; } // Lost ownership or failed batch never completes or overwrites a newer attempt.
  };
  if (Number(job.attempt_count)>=Number(job.max_attempts)
    || job.first_failure_at&&Date.parse(now)-Date.parse(String(job.first_failure_at))>=7200000) {
    const ended=await settleFailure(now,"e2e.verification_budget_exhausted",true,now,
      `j.generation_id=? AND j.verification_fence=? AND (j.status IN ('pending','retry_wait')
        OR (j.status='leased' AND j.lease_expires_at<=?)) AND ${current}`,[g.generation_id,job.verification_fence,now,...currentValues]);
    return ended?{status:"dead_letter",errorCode:"e2e.verification_budget_exhausted"} as const:{status:"retry"} as const;
  }
  const claimed=(await e2eRows(core,`UPDATE e2e_verification_jobs_v1 AS j SET status='leased',claimed_by=?,lease_expires_at=?,
    verification_fence=verification_fence+1,applied_fence=?,attempt_count=attempt_count+1,updated_at=?
    WHERE generation_id=? AND verification_fence=? AND next_attempt_at<=?
      AND (status IN ('pending','retry_wait') OR (status='leased' AND lease_expires_at<=?)) AND ${current}
    RETURNING *`,owner,after(now,300),receipt.fencing_token,now,g.generation_id,job.verification_fence,now,now,...currentValues))[0];
  if (!claimed) return {status:"retry"} as const;
  const ownership=`j.generation_id=? AND j.status='leased' AND j.claimed_by=? AND j.verification_fence=?
    AND j.lease_expires_at>? AND ${current}`;
  const ownershipValues=(at:string)=>[g.generation_id,owner,claimed.verification_fence,at,...currentValues];
  try {
    const version=(await e2eRows(core,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",g.expected_version_id,g.article_id))[0];
    if (!version) throw new Error("e2e.approved_version_missing");
    const identity=await approvalIdentity(String(g.article_id),version,String(g.policy_version),String(g.approval_hash_schema));
    const approval=(await e2eRows(core,"SELECT * FROM e2e_approval_evidence_v1 WHERE approval_key=?",g.approval_key))[0];
    if (!approval||approval.article_id!==g.article_id||approval.approval_snapshot_hash!==identity.approvalSnapshotHash
      || identity.approvalSnapshotHash!==g.approval_snapshot_hash||identity.approvalKey!==g.approval_key
      || approval.source_content_hash!==g.source_content_hash||approval.evidence_ref!==g.approval_evidence_ref
      || approval.source_artifact_ref!==g.source_evidence_ref||approval.policy_version!==g.policy_version
      || approval.discovery_candidate_id!==g.discovery_candidate_id||approval.pipeline_run_id!==g.pipeline_run_id)
      throw new Error("e2e.approval_evidence_mismatch");
    const proof=record(JSON.parse(String(approval.evidence_document))),checks=record(proof.checks);
    if(version.source_key==="fr-conseil-constitutionnel"&&franceConstitUrlId(version.canonical_url)&&
      !await franceLegifranceEvidenceMatches({url:String(version.canonical_url),title:String(version.original_title),
        publishedAt:version.original_published_at,text:String(version.cleaned_text??""),metadata:version.source_metadata}))
      throw Error("e2e.legifrance_source_evidence_mismatch");
    if (proof.articleId!==g.article_id||proof.approvalKey!==g.approval_key
      || proof.approvalSnapshotHash!==g.approval_snapshot_hash||proof.sourceContentHash!==g.source_content_hash
      || proof.policyVersion!==g.policy_version||proof.sourceArtifactRef!==g.source_evidence_ref
      || proof.sourceArtifactHash!==approval.source_artifact_hash||proof.candidateId!==g.discovery_candidate_id||proof.pipelineRunId!==g.pipeline_run_id
      || !/^[a-f0-9]{64}$/.test(String(proof.sourceArtifactHash))
      )
      throw new Error("e2e.approval_evidence_mismatch");
    const scopeException=(()=>{
      if(!hasInstitutionalConstitutionalScope(String(version.source_key))||checks.noRiskFlags!==false||checks.noApplicableRiskFlags!==true||
        proof.riskFlagPolicy!==INSTITUTIONAL_CONSTITUTIONAL_SCOPE_POLICY) return false;
      const summary=SummarySchema.safeParse(typeof version.summary_json==="string"?JSON.parse(version.summary_json):version.summary_json);
      return summary.success&&summary.data.riskFlags.length>0&&
        applicableSummaryRiskFlags(String(version.source_key),summary.data.riskFlags).length===0&&
        canonicalJson(proof.ignoredRiskFlags)===canonicalJson(summary.data.riskFlags);
    })();
    const stagedPolicy = (g.policy_version===STAGED_APPROVAL_POLICY &&
      ["fr-conseil-constitutionnel","es-tribunal-constitucional"].includes(String(version.source_key))) ||
      (g.policy_version===GERMAN_WEBSITE_POLICY && websiteProofMatches(version,proof));
    const automatic=proof.schema==="worldcons.automatic-approval.v1"&&stagedPolicy&&g.approval_mode==="automatic"
      &&["sourceTextMatches","officialHost","publicPermission","translationPersisted","summarySchema","noReviewBlock"].every(key=>checks[key]===true)
      &&(checks.noRiskFlags===true||scopeException);
    const human=proof.schema==="worldcons.human-approval.v1"&&g.policy_version===HUMAN_APPROVAL_POLICY&&g.approval_mode==="human"&&typeof proof.actorId==="string"&&proof.actorId.length>0
      &&["reviewedExactSnapshot","officialHost","publicPermission","summarySchema","riskFlagsAcknowledged"].every(key=>checks[key]===true);
    const neurisIam=proof.authorizationKind==="iam_workflow"&&typeof proof.operatorWorkflowInstanceId==="string"&&proof.operatorWorkflowInstanceId.length>0;
    const neurisScheduled=proof.authorizationKind==="scheduled_pipeline"&&proof.actorId==="worldcons-neuris-scheduled-pipeline"
      &&proof.legalAccuracyVerified===false&&checks.automaticSummaryEligible===true&&/^[a-f0-9-]{36}$/u.test(String(proof.stageJobId))
      &&/^[1-9][0-9]*$/u.test(String(proof.stageFence))&&typeof proof.normalizeJobId==="string"
      &&proof.publicSummaryHash===proof.privateSummaryHash;
    const neurisOperator=proof.schema==="worldcons.neuris-operator-approval.v1"&&g.policy_version===NEURIS_OPERATOR_APPROVAL_POLICY&&g.approval_mode==="automatic"
      &&version.source_key==="de-bverfg"&&proof.humanApproval===false&&(neurisIam||neurisScheduled)
      &&["operatorAuthorized","officialHost","sourceIntegrity","summarySchema","automatedLegalAuditPassed","directIdentifierScreenPassed"].every(key=>checks[key]===true)
      &&proof.publicSummaryHash===await sha256Canonical(JSON.parse(String(version.summary_json)));
    if(neurisOperator){
      const release=(await e2eRows(core,`SELECT r.approval_hash,r.approval,s.summary_hash
        FROM bverfg_neuris_releases_v1 r JOIN bverfg_neuris_ai_results_v1 s ON s.article_id=r.article_id
        WHERE r.article_id=? AND r.version_id=? AND r.approval_key=?`,g.article_id,g.expected_version_id,g.approval_key))[0];
      const review=release?record(record(JSON.parse(String(release.approval))).review):{};
      if(!release||release.approval_hash!==proof.neurisReviewHash||release.summary_hash!==proof.privateSummaryHash||
        review.publicSummaryHash!==proof.publicSummaryHash||review.authorizationKind!==proof.authorizationKind||
        (neurisIam&&review.workflowInstanceId!==proof.operatorWorkflowInstanceId)||
        (neurisScheduled&&(review.stageJobId!==proof.stageJobId||review.stageFence!==proof.stageFence||
          review.normalizeJobId!==proof.normalizeJobId||review.reviewerId!==proof.actorId))||
        review.publicSummaryJson!==version.summary_json)throw new Error("e2e.approval_evidence_mismatch");
    }
    const removal=proof.schema==="worldcons.removal-authority.v1"&&g.policy_version===REMOVAL_AUTHORITY_POLICY&&g.expected_publication_state!=="published"
      &&proof.noPublicApproval===true&&proof.targetState===g.expected_publication_state&&checks.exactSnapshot===true&&checks.removalOnly===true;
    const dateOnly=proof.schema==="worldcons.official-date-only-approval.v1"&&g.policy_version===OFFICIAL_DATE_ONLY_POLICY
      &&g.approval_mode==="automatic"&&g.expected_publication_state==="published"
      &&proof.correctedOriginalPublishedAt===version.original_published_at
      &&proof.evidenceBasis==="detail_heading"&&proof.evidenceSha256===approval.source_artifact_hash
      &&checks.dateOnlyChange===true&&checks.officialHeadingIdentity===true&&checks.officialDateMatches===true
      &&checks.boeDistinct===true&&checks.sourceContentUnchanged===true
      &&(proof.authorizationBasis==="managed_generation"?checks.previousApprovalBound===true:checks.operatorAuthorized===true);
    const scotus=proof.schema==="worldcons.scotus-automatic-approval.v1"&&g.policy_version===SCOTUS_AUTOMATIC_POLICY&&g.approval_mode==="automatic"&&proof.humanApproval===false&&proof.legalAccuracyVerified===false&&
      ["officialHost","officialPdfHash","pdfTextMatches","docketVerified","constitutionalKeywordRelevant","summarySchema","noRiskFlags","automatedLegalAuditPassed"].every(key=>checks[key]===true)&&
      await sha256Canonical(proof.pdf)===await sha256Canonical(await scotusAutomaticSnapshot(version));
    const spainCorrection=proof.schema==="worldcons.spain-published-summary-correction-approval.v1"&&g.policy_version===SPAIN_PUBLISHED_CORRECTION_POLICY&&
      g.approval_mode==="automatic"&&g.expected_publication_state==="published"&&proof.humanApproval===false&&proof.legalAccuracyVerified===false&&
      ["officialIdentity","officialDate","officialOrder","reasonAnchors","opinionAnchors","fullHashCoverage","summarySchema","noRiskFlags"].every(key=>checks[key]===true)&&
      await sha256Canonical(proof.sourceArtifact)===approval.source_artifact_hash&&
      await sha256Canonical(proof.sourceArtifact)===await sha256Canonical(await verifySpainCorrectionSnapshot(version));
    let spainPriority = false;
    if (g.policy_version === SPAIN_PRIORITY_CORRECTION_POLICY && g.approval_mode === "automatic"
      && g.expected_publication_state === "published" && proof.schema === SPAIN_PRIORITY_APPROVAL_SCHEMA
      && proof.humanApproval === false && proof.legalAccuracyVerified === false
      && ["officialDetailIdentity", "currentCoreSourceMatches", "archivedOrderMatches", "officialAndArchivedAnchors",
        "reviewedSnapshotMatches", "summarySchema", "noRiskFlags"].every(key => checks[key] === true)) {
      const target = spainPriorityTarget(g.article_id);
      const [old] = target ? await e2eRows(core,
        "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?", target.source.archivedVersionId, g.article_id) : [];
      const verified = target && old && await verifySpainPriorityVersion(target, version, old);
      spainPriority = Boolean(verified && await sha256Canonical(verified) === approval.source_artifact_hash
        && await sha256Canonical(proof.sourceArtifact) === approval.source_artifact_hash);
    }
    let pinpoint = false;
    if (g.policy_version === PINPOINT_POLICY && g.approval_mode === "automatic" && g.expected_publication_state === "published") {
      const [parent] = await e2eRows(core, "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",
        version.parent_version_id, g.article_id);
      pinpoint = !!parent && await verifyPinpointRelease(parent, version, approval);
    }
    let neurisSupplement=false;
    let spainRemaining = false;
    if (g.policy_version === SPAIN_REMAINING_POLICY && g.approval_mode === "automatic"
      && g.expected_publication_state === "published" && proof.schema === SPAIN_REMAINING_APPROVAL_SCHEMA
      && proof.humanApproval === false && proof.legalAccuracyVerified === false
      && SPAIN_REMAINING_CHECKS.every(key => checks[key] === true)) {
      const target = await spainRemainingTarget(g.article_id);
      if (target) {
        const [old] = await e2eRows(core,
          "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?", target.evidence.versionId, g.article_id);
        const verified = old && await verifySpainRemainingVersion(target, version, old);
        spainRemaining = Boolean(verified && await sha256Canonical(verified) === approval.source_artifact_hash
          && await sha256Canonical(proof.sourceArtifact) === approval.source_artifact_hash);
        if (spainRemaining) await checkSpainRemainingOwners(core, search, target);
      }
    }
    if(proof.schema==="worldcons.neuris-dissent-supplement-approval.v1"&&g.policy_version===NEURIS_DISSENT_SUPPLEMENT_POLICY&&
      g.approval_mode==="automatic"&&g.expected_publication_state==="published"&&proof.humanApproval===false&&proof.legalAccuracyVerified===false&&
      g.article_id===NEURIS_DISSENT_TARGET.articleId&&version.parent_version_id===NEURIS_DISSENT_TARGET.versionId&&
      ["officialIdentity","officialOrder","archivedApiIntegrity","fullDissent","previousReleasePreserved","summarySchema","automatedLegalAuditPassed","directIdentifierScreenPassed"].every(key=>checks[key]===true)){
      const [old]=await e2eRows(core,"SELECT v.* FROM article_content_versions_p3 v JOIN bverfg_neuris_releases_v1 r ON r.article_id=v.article_id AND r.version_id=v.id WHERE v.id=? AND v.article_id=?",NEURIS_DISSENT_TARGET.versionId,g.article_id);
      const verified=old&&await verifyNeurisDissentSupplementSnapshot(version,old);
      const artifact=record(proof.sourceArtifact);
      neurisSupplement=Boolean(verified&&proof.versionId===version.id&&proof.versionHash===version.content_hash&&
        await sha256Canonical(artifact)===approval.source_artifact_hash&&
        await sha256Canonical(artifact.proof)===await sha256Canonical(verified.proof)&&artifact.appendix===verified.appendix&&
        artifact.summaryJson===version.summary_json&&artifact.versionMetadata===version.source_metadata);
    }
    let germanLegacy: { target: GermanTarget; previous: GenerationRow } | null = null;
    if (g.approval_mode === "automatic" && g.expected_publication_state === "published") {
      const target = g.policy_version === GERMANY_LEGACY_POLICY ? germanLegacyTarget(g.article_id) :
        g.policy_version === GERMANY_COMPLETE_SOURCE_POLICY ? germanCompleteTarget(g.article_id,Number(g.expected_publication_revision)) :
        g.policy_version === GERMANY_ECLI_POLICY ? germanEcliTarget(g.article_id) :
        g.policy_version === GERMANY_JOINED_POLICY ? germanJoinedTarget(g.article_id) :
        g.policy_version === GERMANY_DISSENT_SUMMARY_POLICY ? germanDissentSummaryTarget(g.article_id) :
        g.policy_version === GERMANY_SOURCE_FLAG_SUMMARY_POLICY ? germanSourceFlagSummaryTarget(g.article_id) : undefined;
      if (target && g.expected_publication_id === target.publicationId &&
          Number(g.expected_publication_revision) === target.publicationRevision + 1) {
        const [previous] = await e2eRows(core, "SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?", target.versionId, target.id);
        if (previous && await verifyGermanApproval(core, target, version, previous, approval, proof)) {
          germanLegacy = { target, previous };
        }
      }
    }
    const reviewed = g.policy_version === RELEASE_POLICY && g.approval_mode === "automatic" &&
      g.expected_publication_state === "published" && await verifyReviewedRelease(core,version,proof);
    const historical = g.policy_version === HISTORY_POLICY && await verifyHistoricalSearch(core, g, approval);
    if(!automatic&&!human&&!neurisOperator&&!removal&&!dateOnly&&!scotus&&!spainCorrection&&!neurisSupplement&&!pinpoint&&!spainPriority&&!spainRemaining&&!germanLegacy&&!historical&&!reviewed)throw new Error("e2e.approval_evidence_mismatch");
    if((human||neurisOperator||removal||scotus)&&(await sha256Canonical(proof.sourceArtifact)!==approval.source_artifact_hash
      ||record(proof.sourceArtifact).cleanedText!==version.cleaned_text||record(proof.sourceArtifact).canonicalUrl!==version.canonical_url))throw new Error("e2e.approval_evidence_mismatch");
    const projection=await desiredSearchProjection(core,g),fingerprints=await projectionFingerprints(projection.document,projection.fts);
    if (fingerprints.documentFingerprint!==receipt.document_fingerprint||fingerprints.ftsFingerprint!==receipt.fts_fingerprint
      || !await projectionMatches(search,searchIdentity(g,Number(receipt.fencing_token)),projection.document,projection.fts))
      throw new Error("e2e.search_content_mismatch");
    const detail=await probeVerificationApi(`${base}/articles/${encodeURIComponent(String(version.slug))}?textLimit=4000`,options,clock);
    const caseNumber=canonicalArticleCaseNumber({sourceKey:String(version.source_key),originalTitle:String(version.original_title),
      metadata:typeof version.source_metadata==="string"?JSON.parse(version.source_metadata):version.source_metadata})
      ??(removal?normalizeCaseNumber(String(version.source_key),String(version.original_title)):undefined);
    if (!caseNumber) throw new Error("e2e.verification_case_number_missing");
    const searchUrl=new URL(`${base}/search`);
    searchUrl.search=new URLSearchParams({q:caseNumber,mode:"fulltext",source:String(version.source_key),pageSize:"20",count:"none"}).toString();
    const result=await probeVerificationApi(searchUrl.href,options,clock);
    const items=result.body.items;
    if (g.expected_publication_state==="published") {
      if (detail.status!==200||result.status!==200||!Array.isArray(items)) throw new Error("e2e.public_api_unavailable");
      checkItem(detail.body,version,base);
      const matches=items.filter(item=>record(item).id===g.article_id);
      if (matches.length!==1) throw new Error("e2e.search_api_set_mismatch");
      checkItem(record(matches[0]),version,base);
      if ((reviewed || germanLegacy || historical) && (detail.body.originalPublishedAt !== version.original_published_at ||
          record(matches[0]).originalPublishedAt !== version.original_published_at ||
          projection.document?.original_published_at !== version.original_published_at)) throw Error("e2e.decision_date_mismatch");
      if ((germanLegacy?.target.kind === "joined" ||
          ((germanLegacy?.target.kind === "dissent-summary" || germanLegacy?.target.kind === "source-flag-summary") && germanLegacy.target.dockets.length > 1) ||
          (germanLegacy?.target.kind === "complete" && germanLegacy.target.dockets.length > 1)) &&
          (canonicalJson(detail.body.caseNumbers) !== canonicalJson(germanLegacy.target.dockets) ||
           canonicalJson(record(matches[0]).caseNumbers) !== canonicalJson(germanLegacy.target.dockets))) {
        throw Error("e2e.joined_dockets_mismatch");
      }
      const expectedText=Array.from(String(version.cleaned_text)).slice(0,4000).join("").trim();
      if (detail.body.cleanedText!==expectedText) throw new Error("e2e.detail_body_mismatch");
      const summary=JSON.parse(String(version.summary_json));
      if (canonicalJson(detail.body.summaryJson)!==canonicalJson(summary)) throw new Error("e2e.detail_summary_mismatch");
    } else {
      if (detail.status!==404||result.status!==200||!Array.isArray(items)
        || items.some(item=>record(item).id===g.article_id)) throw new Error("e2e.withdrawal_api_mismatch");
    }
    // Recalculate actual content after HTTP probes, then recheck Core. Core commit
    // below independently CAS-checks ownership/head/input; there is no global D1 transaction.
    const observation=await inspectSearchProjection(search,searchIdentity(g,Number(receipt.fencing_token)),projection.document,projection.fts);
    if (!observation.matches) throw new Error("e2e.search_changed_during_verification");
    const latest=(await currentGenerations(core,[String(g.article_id)])).get(String(g.article_id));
    if (!latest?.input_current||latest.generation_id!==g.generation_id||latest.tag_snapshot!==g.tag_snapshot) throw new Error("e2e.generation_changed_during_verification");
    if (germanLegacy && !await verifyGermanApproval(core, germanLegacy.target, version, germanLegacy.previous, approval, proof)) {
      throw Error("e2e.approval_evidence_mismatch");
    }
    if (historical && !await verifyHistoricalSearch(core, latest, approval)) throw Error("e2e.approval_evidence_mismatch");
    const settled=clock(),resultKind=g.expected_publication_state==="published"?"completed_verified":"withdrawal_verified";
    const columns=Object.keys(version);
    if (columns.some(c=>!/^[_a-z][_a-z0-9]*$/.test(c))) throw new Error("e2e.invalid_snapshot_column");
    const snapshotSql=allPredicates(columns.map(c=>`"${c}" IS ?`));
    const document={schema:"worldcons.verification.v1",scope:"single_article",articleId:g.article_id,caseNumber,
      generationId:g.generation_id,generationSeq:g.generation_seq,
      versionId:g.expected_version_id,versionRevision:g.expected_version_revision,publicationId:g.expected_publication_id,
      publicationRevision:g.expected_publication_revision,policyVersion:g.policy_version,approvalKey:g.approval_key,
      projectionInputHash:g.projection_input_hash,appliedFence:receipt.fencing_token,verificationFence:claimed.verification_fence,
      approvalEvidenceRef:g.approval_evidence_ref,sourceEvidenceRef:g.source_evidence_ref,
      result:resultKind,documentFingerprint:fingerprints.documentFingerprint,ftsFingerprint:fingerprints.ftsFingerprint,
      expected:{documentCount:projection.document?1:0,ftsCount:projection.fts?1:0,...fingerprints},observed:observation,
      apiChecks:{exactArticleIdentity:true,expectedSearchMembership:true,detailTextLimit:4000,
        approvedBodyPrefixMatches:g.expected_publication_state==="published",approvedSummaryMatches:g.expected_publication_state==="published",
        ...(germanLegacy ? { decisionDateMatches: true } : {}),
        ...(germanLegacy?.target.kind === "joined" ? { joinedDocketsMatch: true } : {})},
      probes:[detail.evidence,result.evidence],deploymentRef:options.deploymentRef,verifiedAt:settled};
    const evidenceId=await sha256Canonical(document),token=crypto.randomUUID();
    if (!core.batch) throw new Error("e2e.verification_batch_unavailable");
    const results=await core.batch([
      core.prepare(`INSERT INTO e2e_commit_guards_v1 (token,assertion) VALUES (?,CASE WHEN EXISTS
        (SELECT 1 FROM e2e_verification_jobs_v1 j JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=j.generation_id
          WHERE ${ownership}) THEN 1 ELSE 0 END)`).bind(token,...ownershipValues(settled)),
      core.prepare(`INSERT INTO e2e_commit_guards_v1 (token,assertion) VALUES (?,CASE WHEN EXISTS
        (SELECT 1 FROM e2e_search_repair_outbox_v1 o WHERE o.outbox_id=?
          AND (SELECT review_state FROM articles WHERE id=o.article_id) IS ? AND (${tagsSql})=?
          AND EXISTS(SELECT 1 FROM article_content_versions_p3 WHERE ${snapshotSql})
          AND EXISTS(SELECT 1 FROM e2e_approval_evidence_v1 WHERE approval_key=? AND evidence_document=? AND source_artifact_hash=?)
          AND EXISTS(SELECT 1 FROM e2e_search_apply_receipts_v1 r WHERE r.generation_id=o.generation_id
            AND r.fencing_token=? AND r.document_fingerprint=? AND r.fts_fingerprint=?)) THEN 1 ELSE 0 END)`).bind(
          `${token}:snapshot`,row.outbox_id,g.review_state??null,g.tag_snapshot,...columns.map(c=>version[c]??null),
          g.approval_key,approval.evidence_document,approval.source_artifact_hash,
          receipt.fencing_token,fingerprints.documentFingerprint,fingerprints.ftsFingerprint),
      core.prepare(`INSERT INTO e2e_verification_evidence_v1 (evidence_id,generation_id,result,verification_fence,applied_fence,
        document_fingerprint,fts_fingerprint,evidence_document,verified_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(
          evidenceId,g.generation_id,resultKind,claimed.verification_fence,receipt.fencing_token,
          fingerprints.documentFingerprint,fingerprints.ftsFingerprint,canonicalJson(document),settled),
      core.prepare(`UPDATE e2e_generation_progress_v1 SET state=?,verified_at=?,verification_evidence_ref=?,
        last_error_code=NULL,updated_at=? WHERE generation_id=?`).bind(resultKind==="completed_verified"?resultKind:"blocked",settled,`core:e2e-verification:${evidenceId}`,settled,g.generation_id),
      core.prepare(`UPDATE e2e_search_repair_outbox_v1 SET status='verified',verified_at=?,evidence_ref=?,
        claimed_by=NULL,lease_expires_at=NULL,dispatch_owner=NULL,dispatch_token=NULL,dispatch_lease_expires_at=NULL,
        dispatch_fence=dispatch_fence+1,updated_at=? WHERE outbox_id=?`).bind(settled,`core:e2e-verification:${evidenceId}`,settled,row.outbox_id),
      core.prepare(`UPDATE e2e_verification_jobs_v1 SET status='verified',claimed_by=NULL,lease_expires_at=NULL,
        last_error_code=NULL,updated_at=? WHERE generation_id=?`).bind(settled,g.generation_id),
      core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token IN (?,?)").bind(token,`${token}:snapshot`)]);
    if (results.length!==7||results.some(r=>r.success===false||r.error)) throw new Error("e2e.verification_commit_failed");
    return {status:resultKind,evidenceId} as const;
  } catch (error) {
    const settled=clock(),code=error instanceof Error&&/^e2e\.[a-z_]+$/.test(error.message)?error.message:"e2e.verification_failed";
    if(code==="e2e.verification_failed")console.error(JSON.stringify({event:"e2e_verification_failure",errorName:error instanceof Error?error.name:"Unknown",errorSummary:error instanceof Error?error.message.replace(/https?:\/\/\S+/g,"[url]").slice(0,240):null}));
    const dead=Number(claimed.attempt_count)>=Number(claimed.max_attempts)
      || claimed.first_failure_at&&Date.parse(settled)-Date.parse(String(claimed.first_failure_at))>=7200000;
    const due=after(settled,Math.min(900,60*2**Math.min(Number(claimed.attempt_count)-1,10)));
    const ended=await settleFailure(settled,code,Boolean(dead),due,ownership,ownershipValues(settled));
    return {status:dead&&ended?"dead_letter":"retry",errorCode:code} as const;
  }
}
