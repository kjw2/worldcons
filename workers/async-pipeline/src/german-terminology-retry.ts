import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import type { SpainResummarySnapshotGuard } from "@/lib/cloudflare/summary/d1-summary-drain";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { SummarySchema, applicableSummaryRiskFlags } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { transitionArticleLifecycleInD1 } from "@/lib/cloudflare/core-write/authority";
import { redriveIngestStageDeadLetter } from "@/lib/cloudflare/ingest-stages/redrive";

import { readTerminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { verifyBverfgOfficialText, isOfficialHost } from "@/lib/ingest/official-source-verify";
import { matchingBverfgDocket, germanPanel } from "@/lib/ingest/bverfg-docket";
import { correctHeldGermanDraft, heldDraftHash } from "./german-548-disposition";

// One failed translation. No query, content, article or review-state override via the operator payload.
export const germanJob = "d2a0afbf-fdd7-4823-9b44-45de446f0965";
const articleId = "c89f38a4-9e43-4981-8657-68c3661d2428";
const contentHash = "9b72e11f68940fc9810a59b1f7f05a63e7b350b65c7bf92d2aaa07e11dd10c76";
const SOURCE = "de-bverfg";
const CODE = "summary_gateway.legal_evidence_review_required";
const ERROR = CODE + ":unreliable_legal_terminology";
const POLICY = "de-terminology-recheck-v1";
type Row = Record<string, unknown>;
type Context = { coreDb: D1RuntimeDatabase; ingestDb: D1RuntimeDatabase };
type Command = {mode: "inspect-de-terminology" | "retry-de-terminology" | "resume-de-terminology"; seal: string | null};
function record(value: unknown): Row {
  if (typeof value === "string") value = JSON.parse(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Row;
}
export function germanRetryCommand(input: unknown): Command | null {
  if (!input || typeof input !== "object") return null;
  const v = record(input), mode = v.mode;
  if (mode !== "inspect-de-terminology" && mode !== "retry-de-terminology" && mode !== "resume-de-terminology") return null;
  const inspect = mode === "inspect-de-terminology";
  if (v.jobId !== germanJob || Object.keys(v).sort().join(",") !== (inspect ? "jobId,mode" : "jobId,mode,seal") ||
      (!inspect && (typeof v.seal !== "string" || !/^[0-9a-f]{64}$/.test(v.seal))))
    throw Error("de_terminology.invalid_command");
  return {mode, seal: inspect ? null : String(v.seal)};
}
async function rows(db:D1RuntimeDatabase,sql:string,...args:unknown[]){
  const r=await db.prepare(sql).bind(...args).all<Row>();
  if(r.success===false||r.error||!r.results)throw Error("de_terminology.read_failed");
  return r.results;
}
const noPublication="NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)";
async function read(ctx:Context,id:string){
  return (await rows(ctx.coreDb,"SELECT a.* FROM articles a WHERE a.id=? AND "+noPublication,id))[0];
}
function machineHold(a:Row){
  return a.lifecycle_collection_state==="source_text_ready"&&a.lifecycle_review_state==="needs_review"&&
    a.lifecycle_attention_state==="active"&&a.lifecycle_attention_source==="processing"&&a.lifecycle_attention_code===CODE;
}
function failed(a:Row){
  return machineHold(a)&&a.lifecycle_processing_state==="ready"&&a.status==="failed_summary"&&a.translation_status==="failed"&&
    a.summary_json==null&&a.review_state==="needs_triage"&&a.error_class===CODE&&record(a.error_context).message===ERROR;
}
async function history(ctx:Context,id:string,revision:number){
  return rows(ctx.coreDb,"SELECT * FROM article_lifecycle_events_p2 WHERE article_id=? AND applied=1 AND CAST(to_revision AS INTEGER)>=? ORDER BY CAST(to_revision AS INTEGER)",id,revision);
}
function workerEvent(e:Row|undefined,reason:string){
  return !!e&&e.actor_type==="summary_worker"&&e.actor_id==="m8-summary-drain"&&e.reason_code===reason&&e.transition_source==="summary.generate";
}

async function snapshot(ctx: Context) {
  const job = await readTerminal(ctx.ingestDb, germanJob);
  if (!job || job.article_id !== articleId || job.source_key !== SOURCE || job.stage !== "translate" ||
      job.last_error_code !== "ingest_stage.translate_call_failed" || job.last_error_summary !== ERROR ||
      job.claimed_fencing_token !== "1" || !job.payload_ref?.startsWith("stages/ingest-crawl/de-bverfg/") ||
      job.content_hash !== contentHash || job.source_version !== contentHash)
    throw Error("de_terminology.job_changed");
  const a = await read(ctx, articleId);
  if (!a || !machineHold(a) || a.content_hash !== contentHash || a.source_key !== SOURCE ||
      typeof a.cleaned_text !== "string" || typeof a.original_url !== "string" || a.original_url !== a.canonical_url ||
      !isOfficialHost(SOURCE, a.original_url)) throw Error("de_terminology.protected");
  const meta = record(a.source_metadata), collection = record(meta.collection);
  const proof = verifyBverfgOfficialText(a.cleaned_text, a.original_url, a.original_url);
  const docket = matchingBverfgDocket(a.cleaned_text.split("In dem Verfahren")[0].slice(0, 500), a.original_url);
  const panel = germanPanel(a.cleaned_text);
  if (!proof || proof.ecli !== meta.ecli || proof.publishedAt !== a.original_published_at ||
      meta.officialIdentityVerification !== "bverfg-ecli-exact-v1" || meta.bverfgOfficialSupplement !== true ||
      meta.discoveryIndex !== "official-listing" || meta.caseNumber !== "1 BvQ 68/26" ||
      docket !== "1 BvR 548/26" || panel !== "제1재판부 제3지정재판부" ||
      meta.review != null || meta.reviewHistory != null || meta.neurisPromotion || meta.catalog || meta.summaryAuditRecheck ||
      collection.publishable !== true || collection.sourceUrlVerified !== true || collection.sourceTextAvailable !== true ||
      record(meta.collectionSafety).publishable === false) throw Error("de_terminology.evidence_changed");

  const events = await history(ctx, articleId, 2);
  const fresh = !failed(a);
  if (Number(a.lifecycle_revision) !== (fresh ? 5 : 3) || events.length !== (fresh ? 4 : 2) ||
      !workerEvent(events[0], "legacy.summary.started") || events[0].review_state !== "unreviewed" ||
      !workerEvent(events[1], "legacy.summary.failed") ||
      events.some((e,i) => Number(e.to_revision) !== i + 2 || (i > 0 && (e.attention_code !== CODE || e.review_state !== "needs_review"))) ||
      (fresh && (!workerEvent(events[2], "legacy.summary.started") || !workerEvent(events[3], "legacy.summary.completed"))))
    throw Error("de_terminology.lifecycle_changed");
  let corrected: string | null = null;
  if (fresh) {
    const summary = SummarySchema.safeParse(record(a.summary_json));
    if (a.status !== "summarized" || a.review_state !== "summarized" || a.lifecycle_processing_state !== "complete" ||
        a.translation_status !== "translated" || a.translation_provider !== "cloudflare-ai-gateway" || a.error_class != null ||
        !summary.success || summary.data.aiMetadata?.provider !== "cloudflare-ai-gateway" ||
        !(Date.parse(summary.data.aiMetadata.generatedAt ?? "") > Date.parse(job.completed_at!)) ||
        applicableSummaryRiskFlags(SOURCE, summary.data.riskFlags).length ||
        /1\s*BvQ\s*68\s*\/\s*26/i.test(String(a.summary_json))) throw Error("de_terminology.audit_failed");
    const source = {sourceKey:SOURCE, originalTitle:String(a.original_title), cleanedText:a.cleaned_text};
    const audit = auditLegalEvidence(source, summary.data);
    if (await sha256Canonical(a.summary_json) === heldDraftHash) {
      if (audit.findings.length !== 1 || audit.findings[0].code !== "german_nonacceptance_misstated")
        throw Error("de_terminology.unexpected_findings");
      const edited = SummarySchema.parse(correctHeldGermanDraft(summary.data, a.cleaned_text));
      if (auditLegalEvidence(source, edited).status !== "pass") throw Error("de_terminology.correction_failed");
      corrected = JSON.stringify(edited);
    } else if (audit.status !== "pass")
      throw Error("de_terminology.audit_failed");
  }
  const guard = {contentHash, updatedAt: String(a.updated_at), summaryHash: await sha256Canonical(a.summary_json),
    metadataHash: await sha256Canonical(a.source_metadata)};
  const source = await sha256Canonical([articleId, job.id, job.event_id, job.claimed_fencing_token, job.payload_ref,
    a.original_url, a.original_title, proof.ecli, proof.publishedAt, a.cleaned_text, guard.metadataHash, contentHash]);
  const outputHash = corrected ? await sha256Canonical(corrected) : guard.summaryHash;
  const seal = await sha256Canonical([POLICY, source, guard, fresh, events, outputHash]);
  return {a, guard, source, seal, fresh, docket, panel, ecli:proof.ecli, corrected, outputHash};
}

// The gateway step never clears the machine hold. A second command must present
// the seal of the regenerated result before the regular staged gates may resume.
export async function recoverGermanTerminology(ctx: Context, cmd: Command,
  summarize: (guard: SpainResummarySnapshotGuard, id: string) => Promise<unknown>) {
  const before = await snapshot(ctx);
  const {a, guard, docket, panel, ecli} = before;
  if (cmd.mode === "inspect-de-terminology") return {state: before.fresh ? "held" : "ready", articleId,
    docket, panel, ecli, seal:before.seal, summaryHash:guard.summaryHash, outputHash:before.outputHash};
  if (cmd.seal !== before.seal) throw Error("de_terminology.stale_seal");
  if (cmd.mode === "retry-de-terminology") {
    if (before.fresh) throw Error("de_terminology.already_generated");
    try { await summarize(guard, articleId); } catch { /* Resolve ambiguous RPC only from durable state. */ }
    const after = await snapshot(ctx);
    if (!after.fresh || after.source !== before.source) throw Error("de_terminology.not_verified");
    return {state:"held", articleId, docket, panel, ecli, seal:after.seal, summaryHash:after.guard.summaryHash};
  }
  if (!before.fresh) throw Error("de_terminology.no_summary");
  const meta = {...record(a.source_metadata), caseNumber:docket, summaryAuditRecheck:{
    policy:POLICY, priorFinding:"unreliable_legal_terminology", priorMetadataHash:guard.metadataHash, sourceHash:contentHash,
    ...(before.corrected ? {draftHash:guard.summaryHash,correction:"de-bverfg-548-disposition-v1",sourceParagraphs:[14,15,16,21,30,31,34,35,36,37]} : {}),
    newSummaryHash:before.outputHash, verifiedAt:new Date().toISOString(), humanApproval:false}};
  // A vector computed from the rejected wording cannot be published as the corrected one.
  const correction = before.corrected ? [ctx.coreDb.prepare(
    "UPDATE articles SET summary_json=?,korean_title=?,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,embedding_input_hash=NULL,embedding_generated_at=NULL WHERE id=? AND summary_json IS ?"
  ).bind(before.corrected, record(before.corrected).koreanTitle, articleId, a.summary_json)] : [];
  const result=await transitionArticleLifecycleInD1(ctx.coreDb,{
    articleId,expectedRevision:Number(a.lifecycle_revision),idempotencyKey:POLICY+":"+articleId+":"+guard.contentHash,
    actorType:"ingestion",actorId:POLICY,source:"backfill.reconcile",reasonCode:"german_terminology_reverified",
    reviewState:"unreviewed",attention:{operation:"clear",resolvesCodes:[CODE]},
  },[
    ctx.coreDb.prepare("SELECT CASE WHEN EXISTS(SELECT 1 FROM articles a WHERE a.id=? AND a.content_hash=? AND a.source_metadata IS ? AND a.cleaned_text IS ? AND a.summary_json IS ? AND a.updated_at=? AND CAST(a.lifecycle_revision AS INTEGER)=? AND a.status='summarized' AND a.review_state='summarized' AND a.lifecycle_review_state='needs_review' AND a.lifecycle_attention_state='active' AND a.lifecycle_attention_code=? AND "+noPublication+") THEN 1 ELSE json('de_terminology_stale') END assertion")
      .bind(articleId,guard.contentHash,a.source_metadata,a.cleaned_text,a.summary_json,a.updated_at,Number(a.lifecycle_revision),CODE),
    ...correction,
    ctx.coreDb.prepare("UPDATE articles SET source_metadata=?,updated_at=? WHERE id=? AND source_metadata IS ?")
      .bind(JSON.stringify(meta),new Date().toISOString(),articleId,a.source_metadata),
  ]);
  if(!result.ok)throw Error("de_terminology.release_failed:"+result.error.code);
  const saved=await read(ctx,articleId);
  if(!saved||saved.lifecycle_review_state!=="unreviewed"||saved.lifecycle_attention_state!=="clear"||
    saved.summary_json!==(before.corrected ?? a.summary_json)||saved.content_hash!==guard.contentHash||saved.source_metadata!==JSON.stringify(meta))
    throw Error("de_terminology.release_not_verified");
  const terminal = await readTerminal(ctx.ingestDb, germanJob);
  if (!terminal || terminal.claimed_fencing_token !== "1" || terminal.content_hash !== contentHash ||
      terminal.article_id !== articleId || terminal.last_error_summary !== ERROR) throw Error("de_terminology.job_changed");
  const redrive = await redriveIngestStageDeadLetter(ctx.ingestDb, {jobId:germanJob,stage:"translate",expectedFencingToken:"1",
    operatorId:"operator:cloudflare-iam-german-recovery",reason:"Official docket and chamber verified, fresh Gateway translation passed legal evidence review",
    now:new Date().toISOString()});
  return {state:"summary_verified", articleId, redrive:redrive.outcome};
}
