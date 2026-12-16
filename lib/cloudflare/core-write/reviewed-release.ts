import { canonicalJson } from "@/lib/backfill/canonical-json";
import type { D1RuntimeDatabase as DB } from "../d1/runtime-binding";
import { approvalIdentity, APPROVAL_HASH_SCHEMA, sha256Canonical, type E2EApprovalContext } from "../e2e/contracts";
import { prepareGenerationCommit } from "../e2e/generation-ledger";
import { e2eRows, type GenerationRow as Row } from "../e2e/generation-state";
import { checkOriginal, correctedFrance, releaseEvidence, RELEASE_POLICY, requireRelease as check,
  verifyReviewedRelease, type ReleaseTarget } from "../e2e/reviewed-release-policy";
import { assertSpainSnapshotHashes, readSpainSnapshot, spainRemainingSnapshotGuards } from "./spain-remaining-snapshots";

export type ReleaseArchive = { get(ref: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null> };

async function checkArchive(bucket: ReleaseArchive, v: Row, t: ReleaseTarget) {
  const ref = "artifacts/article_raw/"+v.source_key+"/"+v.raw_text_blob_hash+".json";
  check(v.raw_text_storage_ref === ref && v.raw_text_blob_contract_version === "worldcons-article-raw-blob-v1","archive_ref");
  const data = await (await bucket.get(ref))?.arrayBuffer();
  check(data && data.byteLength === Number(v.raw_text_blob_size) && data.byteLength <= 100000, "size");
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",data));
  check(Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("") === v.raw_text_blob_hash, "digest");
  if (t.search) {
    const raw = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data));
    const normalize = (s: string) => s.replace(/\s+/gu," ").trim();
    check(typeof raw === "string" && normalize(raw) === normalize(String(v.cleaned_text)), "source");
  }
}

async function checkSearch(ingest: DB, t: ReleaseTarget) {
  const s = t.search;
  check(s,"missing_job");
  const rows = await e2eRows(ingest,`SELECT j.id FROM ingest_stage_jobs j JOIN ingest_stage_job_events e
    ON e.id='job-succeeded:'||j.id||':'||j.claimed_fencing_token AND e.job_id=j.id
    AND e.event_type='job_succeeded' AND e.occurred_at=j.completed_at AND e.stage=j.stage AND e.fencing_token=j.claimed_fencing_token
    WHERE j.id=? AND j.source_key='de-bverfg' AND j.article_id=? AND j.stage='search' AND j.status='succeeded'
    AND j.content_hash=? AND j.source_version=j.content_hash AND j.claimed_fencing_token=?
    AND j.result_ref=j.article_id AND j.completed_at=? AND j.updated_at=j.completed_at AND j.lease_expires_at IS NULL`,
    s.job,t.id,s.hash,s.fence,s.completed);
  check(rows.length === 1,"search_job");
}

async function receipt(v: Row, t: ReleaseTarget) {
  const identity = await approvalIdentity(t.id,v,RELEASE_POLICY);
  const sourceArtifact = releaseEvidence(t);
  const sourceArtifactHash = await sha256Canonical(sourceArtifact);
  const approval = {
    policyVersion: RELEASE_POLICY, mode:"automatic",hashSchema:APPROVAL_HASH_SCHEMA,
    evidenceRef:"core:e2e-approval:"+identity.approvalKey,sourceEvidenceRef:"core:reviewed-release:"+sourceArtifactHash,
    pipelineRunId:"identity-review:"+t.version,discoveryCandidateId:t.search?.job ?? t.context!,
  } satisfies E2EApprovalContext;
  const now = new Date().toISOString();
  const proof = {schema: RELEASE_POLICY, ...identity, articleId:t.id, policyVersion:RELEASE_POLICY, sourceArtifact,sourceArtifactHash,
    sourceArtifactRef:approval.sourceEvidenceRef,candidateId:approval.discoveryCandidateId,pipelineRunId:approval.pipelineRunId,
    humanApproval:false,legalAccuracyVerified:false,observedAt:now,checks:{immutableVersion:true,archiveDigest:true,sourceIdentity:true}};
  const insert = (core:DB) => core.prepare(`INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,
      policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(proof.approvalKey, t.id, proof.approvalSnapshotHash, proof.sourceContentHash,
      approval.policyVersion, approval.evidenceRef, approval.sourceEvidenceRef, proof.sourceArtifactHash,
      approval.discoveryCandidateId, approval.pipelineRunId, canonicalJson(proof), now);
  return {approval,proof,now,insert};
}

export async function reviewPublication(core: DB, ingest: DB, bucket: ReleaseArchive, t: ReleaseTarget) {
  const snap = await readSpainSnapshot((sql,...args)=>e2eRows(core,sql,...args), t.id);
  const {a,p,v,h,h4,g,pr,out,ev}=snap;
  check(a && p && v && h && p.state==="published" && p.version_id===v.id && h.current_version_id===v.id &&
    (!h4 || h4.current_version_id===v.id) && v.source_key===a.source_key && a.canonical_url===v.canonical_url &&
    !snap.catalog && a.status==="summarized" && a.lifecycle_attention_state==="clear" &&
    a.lifecycle_processing_state==="complete" && a.lifecycle_collection_state==="source_text_ready" &&
    a.collection_publishable===1, "current");
  if (g?.policy_version === RELEASE_POLICY) {
    check(ev && out && pr && g.expected_version_id===v.id && g.expected_publication_id===p.id &&
      g.expected_publication_revision===Number(p.revision) && g.approval_key===ev.approval_key &&
      await verifyReviewedRelease(core,v,JSON.parse(String(ev.evidence_document))), "replay");
    return {state:"recorded",articleId:t.id,versionId:String(v.id),generationId:String(g.generation_id),
      outboxId:String(out.outbox_id),replay:true} as const;
  }
  await assertSpainSnapshotHashes(snap,t.hashes,"release");
  checkOriginal(t,v);
  await checkArchive(bucket,v,t);
  const token=crypto.randomUUID();
  const guards=spainRemainingSnapshotGuards(core,token,snap);
  guards.push(core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion)
    VALUES (?,NOT EXISTS (SELECT 1 FROM case_catalog_publications_v1 WHERE article_id=?)
    AND EXISTS (SELECT 1 FROM article_publication_history_p3 WHERE article_id=? AND publication_id=?
      AND publication_revision=? AND to_state='published' AND to_version_id=?))`)
    .bind(token,t.id,t.id,p.id,p.revision,v.id));
  const cleanup=core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=? OR token GLOB ?").bind(token,token+":*");
  if (t.search) {
    check(!g && a.content_hash===t.search.hash && a.cleaned_text===v.cleaned_text && a.summary_json===v.summary_json &&
      a.lifecycle_review_state==="unreviewed" && Number(v.revision)===1 && Number(p.revision)===1, "existing_only");
    await checkSearch(ingest,t);
    const {approval,insert,proof,now}=await receipt(v,t);
    const commit=await prepareGenerationCommit(core, {articleId:t.id,expectedPublicationRevision:1,expectedVersionRevision:1,
      targetState:"published",versionId:t.version,actorType:"system",reason:"Verify the existing public version against its successful search job",
      idempotencyKey:approval.pipelineRunId,e2eApproval:approval}, {article:a,publication:p,p3Head:h,v4Head:h4},
      {version:v,publicationId:String(p.id),publicationRevision:1,now});
    const result=commit.result;
    check(core.batch && commit.authorization && result.created && result.generationSeq===1 && result.searchRepairOutboxId &&
      result.approvalKey===proof.approvalKey, "generation");
    guards.push(core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES (?,
      NOT EXISTS (SELECT 1 FROM e2e_generations_v1 WHERE article_id=?) AND
      NOT EXISTS (SELECT 1 FROM e2e_approval_evidence_v1 WHERE article_id=?) AND
      NOT EXISTS (SELECT 1 FROM e2e_source_policies_v1 WHERE source_key='de-bverfg' AND required=1))`)
      .bind(token+":first",t.id,t.id));
    await checkSearch(ingest,t);
    const batch=[...guards,insert(core),commit.guard,commit.authorization,...commit.statements,commit.cleanup,cleanup];
    const applied=await core.batch(batch);
    check(applied.length===batch.length && applied.every(x=>x.success && !x.error),"commit");
    return {state:"recorded",articleId:t.id,versionId:t.version,generationId: result.generationId,
      outboxId:result.searchRepairOutboxId,replay:false} as const;
  }
  const promote = t.number==="2026-9 LP";
  check((!g || (g.expected_version_id===v.id && pr?.state==="completed_verified")) &&
    (promote ? a.lifecycle_review_state==="approved_for_processing" && Number(a.lifecycle_revision)===1 &&
      JSON.parse(String(a.source_metadata)).review?.decision==="approved_for_summary" :
      a.lifecycle_review_state==="unreviewed"),"review");
  const corrected=correctedFrance(t,v);
  // Capture the verified public text, never the newer 1223 QPC Core draft.
  const revised: Row={...a,...v,id:t.id,...corrected,updated_at:a.updated_at,
    lifecycle_review_state:promote ? "approved" : a.lifecycle_review_state};
  const {approval,proof,now,insert}=await receipt(revised,t);
  return {state:"prepare",revised,archived:v,e2eApproval:approval,revision:Number(p.revision),
    async statements(version:Row) {
      check(version.parent_version_id===v.id && version.cleaned_text===v.cleaned_text &&
        (await approvalIdentity(t.id,version,RELEASE_POLICY)).approvalKey===proof.approvalKey,"changed");
      const meta=JSON.stringify({...JSON.parse(String(a.source_metadata)),decisionNumber:t.number,caseNumber:t.number,
        decisionDate:t.day,ecli:t.ecli,reviewedIdentity:releaseEvidence(t)});
      if(promote) guards.push(core.prepare(`INSERT INTO article_lifecycle_events_p2
          (id,article_id,idempotency_key,from_revision,to_revision,actor_type,actor_id,transition_source,
           reason_code,applied,collection_state,processing_state,review_state,attention_state,occurred_at)
          VALUES (?,?,?,'1','2','system',?,'publication.review','fr.identity_review',1,
          'source_text_ready','complete','approved','clear',?)`)
        .bind(crypto.randomUUID(),t.id,"fr-review:"+proof.approvalKey,RELEASE_POLICY,now));
      const update=core.prepare(`UPDATE articles SET original_title=?,original_published_at=?,case_key=?,source_metadata=?,
        ${promote ? "lifecycle_review_state='approved',lifecycle_revision='2',lifecycle_changed_at=?,lifecycle_review_changed_at=?," : ""}
        ${t.number==="2026-169 ORGA" ? "summary_json=?," : ""}updated_at=? WHERE id=?`)
        .bind(corrected.original_title,corrected.original_published_at,corrected.case_key,meta,...(promote?[now,now]:[]),
          ...(t.number==="2026-169 ORGA"?[corrected.summary_json]:[]),now,t.id);
      return {guards,approval:insert(core),update,cleanup};
    }} as const;
}
