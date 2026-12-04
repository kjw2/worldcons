import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import type { SpainResummarySnapshotGuard } from "@/lib/cloudflare/summary/d1-summary-drain";
import { SummarySchema, applicableSummaryRiskFlags } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { readArticleLifecycleFromD1, transitionArticleLifecycleInD1 } from "@/lib/cloudflare/core-write/authority";
import { redriveIngestStageDeadLetter, INGEST_STAGE_REDRIVE_MAX_PER_WINDOW } from "@/lib/cloudflare/ingest-stages/redrive";
import { readSpainOfficialAdvisorySnapshot, type NativeCrawlerBindings } from "./native-crawler";

const SOURCE = "es-tribunal-constitucional";
const POLICY = "spain-full-source-resummary-v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Row = Record<string, unknown>;
const record = (value: unknown): Row | null => value && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const parse = (value: unknown): Row | null => {
  try { return record(typeof value === "string" ? JSON.parse(value) : value); } catch { return null; }
};
const sourceIncompleteOnly = (flags: unknown) => Array.isArray(flags) && flags.includes("source_text_incomplete")
  && flags.every(flag=>flag==="source_text_incomplete"||flag==="constitutional_relevance_uncertain");
const safeSummary = (row: Row) => SummarySchema.safeParse(parse(row.summary_json));
const dateWithoutSuffix = (title: unknown) => String(title ?? "").replace(/,\s*20\d{2}-\d{2}-\d{2}$/u, "");
async function rows(db: D1RuntimeDatabase, sql: string, ...params: unknown[]) {
  const result = await db.prepare(sql).bind(...params).all<Row>();
  if (result.success === false || result.error || !result.results) throw Error("spain_resummary.d1_unavailable");
  return result.results;
}

export type SpainResummaryCommand = {
  schemaVersion: 1; mode: "resummarize-incomplete-source"; action: "preview" | "apply"; articleIds: string[];
};
export function parseSpainResummaryCommand(input: unknown): SpainResummaryCommand | null {
  const v = record(input);
  if (!v || Object.keys(v).length !== 4 || v.schemaVersion !== 1 || v.mode !== "resummarize-incomplete-source" ||
      (v.action !== "preview" && v.action !== "apply") || !Array.isArray(v.articleIds) ||
      v.articleIds.length < 1 || v.articleIds.length > INGEST_STAGE_REDRIVE_MAX_PER_WINDOW ||
      v.articleIds.some(id => typeof id !== "string" || !UUID.test(id)) ||
      new Set(v.articleIds).size !== v.articleIds.length) return null;
  return { schemaVersion: 1, mode: v.mode, action: v.action, articleIds: v.articleIds as string[] };
}

interface RecoveryContext { coreDb: D1RuntimeDatabase; ingestDb: D1RuntimeDatabase; bindings: NativeCrawlerBindings; fetch?: typeof fetch }
interface Prepared {
  state: "ready"; articleId: string; hjId: string; sourceChars: number; guard: SpainResummarySnapshotGuard;
  bodyHash: string; publicationHash: string; lifecycleReview: "needs_review" | "unreviewed";
  previousRiskFlags: string[];
  jobId: string; fencing: string | null; preparedAt: string;
}
type Rejected = { state: string; articleId: string };
type Preparation = Prepared | Rejected;
const rejected = (articleId: string, state: string): Rejected => ({ articleId, state });
export function isPreparedSpainResummary(value: Preparation): value is Prepared {
  return value.state === "ready" && "guard" in value;
}
async function readArticle(core: D1RuntimeDatabase, id: string) {
  return (await rows(core, `SELECT a.*, p.state AS pub_state,p.id AS pub_id,p.version_id AS pub_version,
    p.revision AS pub_revision,p.decided_by_type AS pub_actor,p.reason AS pub_reason,
    (SELECT COUNT(*) FROM article_content_versions_p3 v WHERE v.article_id=a.id) AS version_count,
    EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AS generation_exists,
    EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id) AS catalog_exists
    FROM articles a LEFT JOIN article_publications_p3 p ON p.article_id=a.id WHERE a.id=?`, id))[0];
}
function permittedPublication(a: Row) {
  // Existing compatibility drafts may be refreshed; do not touch public,
  // withdrawn, human-controlled or independently anchored versions.
  return Number(a.generation_exists) === 0 && Number(a.catalog_exists) === 0 &&
    (a.pub_state == null ? Number(a.version_count) === 0 :
      a.pub_state === "draft" && a.pub_actor === "compatibility" &&
      a.pub_reason === "Legacy official-source refresh persisted.");
}
const publicationHash = (a: Row) => sha256Canonical([a.pub_state, a.pub_id, a.pub_version, a.pub_revision, a.pub_actor, a.pub_reason, a.version_count]);
function readyState(a: Row) {
  const m = parse(a.source_metadata), collection = record(m?.collection), safety = record(m?.collectionSafety), catalog = record(m?.catalog);
  if (a.source_key !== SOURCE || a.status !== "summarized" || a.translation_status !== "translated" ||
      a.review_state !== "summarized" || a.lifecycle_collection_state !== "source_text_ready" ||
      a.lifecycle_processing_state !== "complete" || a.lifecycle_attention_state !== "clear" ||
      !["needs_review","unreviewed"].includes(String(a.lifecycle_review_state)) ||
      !m || collection?.publishable !== true || collection.sourceTextAvailable !== true ||
      collection.sourceUrlVerified !== true || collection.robotsDisallowed === true ||
      safety?.publishable !== true || safety.contenidoIrrelevanteParaInternet !== false ||
      m.sourceTextStatus !== "available" || [true,1,"1"].includes(catalog?.sourceOnly as never) ||
      (m.reviewHistory != null && (!Array.isArray(m.reviewHistory) || m.reviewHistory.length !== 0)) ||
      typeof a.cleaned_text !== "string" || !a.cleaned_text.trim() ||
      typeof a.content_hash !== "string" || !/^[a-f0-9]{64}$/.test(a.content_hash) ||
      !permittedPublication(a)) return false;
  const review = record(m.review);
  return a.lifecycle_review_state === "unreviewed" ? m.review == null :
    !!review && Object.keys(review).sort().join(",") === "reason,required,riskFlags" &&
    review.required === true && review.reason === "summary_risk_flags" && sourceIncompleteOnly(review.riskFlags);
}

export async function prepareSpainFullSourceResummary(ctx: RecoveryContext, articleId: string): Promise<Preparation> {
  if (!UUID.test(articleId)) return rejected(articleId,"invalid_id");
  const a = await readArticle(ctx.coreDb, articleId);
  if (!a || !readyState(a)) return rejected(articleId,"protected_other_state");
  const old = safeSummary(a);
  if (!old.success || !sourceIncompleteOnly(old.data.riskFlags)) return rejected(articleId,"not_incomplete_only");
  const m = parse(a.source_metadata)!;
  const hjId = String(m.hjId ?? "");
  if (!/^[1-9][0-9]{0,8}$/.test(hjId) || a.canonical_url !== "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/"+hjId)
    return rejected(articleId,"identity_invalid");
  const owners = await rows(ctx.coreDb,"SELECT id FROM articles WHERE source_key=? AND (canonical_url=? OR CAST(json_extract(CASE WHEN json_valid(source_metadata) THEN source_metadata ELSE '{}' END,'$.hjId') AS TEXT)=?) LIMIT 2", SOURCE,a.canonical_url,hjId);
  if (owners.length !== 1 || owners[0].id !== articleId) return rejected(articleId,"duplicate_owner");
  const jobs = await rows(ctx.ingestDb,"SELECT id,claimed_fencing_token FROM ingest_stage_jobs WHERE stage='public-judgment' AND status='dead_letter' AND source_key=? AND article_id=? AND content_hash=? AND last_error_code='e2e.automatic_approval_review_required' AND payload_ref LIKE 'stages/ingest-crawl/%' LIMIT 2",SOURCE,articleId,a.content_hash);
  if (jobs.length !== 1) return rejected(articleId,"approval_job_not_unique");
  let official: Awaited<ReturnType<typeof readSpainOfficialAdvisorySnapshot>>;
  try { official = await readSpainOfficialAdvisorySnapshot(Number(hjId),ctx.bindings,{fetch:ctx.fetch}); }
  catch { return rejected(articleId,"official_unavailable"); }
  if (official.explicitlyRestricted || !official.text || official.candidate.url !== a.canonical_url ||
      dateWithoutSuffix(official.candidate.title) !== dateWithoutSuffix(a.original_title) ||
      official.candidate.publishedAt !== a.original_published_at || official.text !== a.cleaned_text ||
      official.contentHash !== a.content_hash) return rejected(articleId,"official_snapshot_mismatch");
  return {state:"ready",articleId,hjId,sourceChars:official.text.length,
    guard:{contentHash:String(a.content_hash),summaryHash:await sha256Canonical(a.summary_json),metadataHash:await sha256Canonical(a.source_metadata),updatedAt:String(a.updated_at)},
    bodyHash:await sha256Canonical(a.cleaned_text),publicationHash:await publicationHash(a),
    previousRiskFlags:old.data.riskFlags,
    lifecycleReview:a.lifecycle_review_state as Prepared["lifecycleReview"],jobId:String(jobs[0].id),
    fencing:jobs[0].claimed_fencing_token == null ? null : String(jobs[0].claimed_fencing_token),
    preparedAt:new Date().toISOString()};
}

export interface SpainResummaryResult { state: string; articleId: string; hjId?: string; model?: string; riskFlags?: string[]; redrive?: string; sourceChars?: number }
export async function applySpainFullSourceResummary(ctx: RecoveryContext, prepared: Prepared, summarize: (guard: SpainResummarySnapshotGuard) => Promise<unknown>): Promise<SpainResummaryResult> {
  const {articleId,guard} = prepared;
  const finish = (state:string,extra:Partial<SpainResummaryResult>={}) => ({state,articleId,hjId:prepared.hjId,sourceChars:prepared.sourceChars,...extra});
  let a = await readArticle(ctx.coreDb, articleId);
  if (!a || !readyState(a) || await publicationHash(a) !== prepared.publicationHash ||
      a.content_hash !== guard.contentHash || await sha256Canonical(a.cleaned_text) !== prepared.bodyHash ||
      await sha256Canonical(a.source_metadata) !== guard.metadataHash || a.lifecycle_review_state !== prepared.lifecycleReview)
    return finish("snapshot_changed");
  if (await sha256Canonical(a.summary_json) === guard.summaryHash) {
    if (a.updated_at !== guard.updatedAt) return finish("snapshot_changed");
    // The Root admin lane independently checks the exact old snapshot before
    // starting its CAS-guarded writer. A lost RPC response is not a reason to
    // call the model twice: classify the durable read-back below.
    try { await summarize(guard); } catch { /* durable read-back is authoritative */ }
    a = await readArticle(ctx.coreDb, articleId);
  }
  if (!a || await sha256Canonical(a.summary_json) === guard.summaryHash) return finish("summary_not_replaced");
  if (!readyState(a) || a.content_hash !== guard.contentHash ||
      await sha256Canonical(a.cleaned_text) !== prepared.bodyHash ||
      await sha256Canonical(a.source_metadata) !== guard.metadataHash ||
      await publicationHash(a) !== prepared.publicationHash ||
      a.lifecycle_review_state !== prepared.lifecycleReview) return finish("post_summary_snapshot_changed");
  const summary = safeSummary(a);
  if (!summary.success || summary.data.aiMetadata?.provider !== "cloudflare-ai-gateway" ||
      a.translation_provider !== "cloudflare-ai-gateway" ||
      !(Date.parse(summary.data.aiMetadata?.generatedAt ?? "") >= Date.parse(prepared.preparedAt)))
    return finish("summary_not_verified");
  const model = summary.data.aiMetadata?.model;
  const applicable = applicableSummaryRiskFlags(SOURCE,summary.data.riskFlags);
  if (applicable.length) return finish("summary_risk_retained",{model,riskFlags:applicable});
  if (auditLegalEvidence({sourceKey:SOURCE,originalTitle:String(a.original_title),cleanedText:String(a.cleaned_text)},summary.data).status !== "pass")
    return finish("legal_evidence_not_verified",{model});
  // Resolve only the exact old machine summary hold, and only after a new
  // risk-free durable Gateway summary. Never override independent decisions.
  if (prepared.lifecycleReview === "needs_review") {
    const lifecycle = await readArticleLifecycleFromD1(ctx.coreDb,articleId);
    if (!lifecycle.ok || lifecycle.data.revision !== Number(a.lifecycle_revision)) return finish("lifecycle_changed",{model});
    const meta = parse(a.source_metadata)!;
    const next = {...meta,summaryRiskRecheck:{policy:POLICY,verifiedAt:new Date().toISOString(),
      sourceHash:guard.contentHash,sourceChars:prepared.sourceChars,previousSummaryHash:guard.summaryHash,
      newSummaryHash:await sha256Canonical(a.summary_json),previousRiskFlags:prepared.previousRiskFlags,
      ignoredRiskFlags:summary.data.riskFlags.filter(flag=>!applicable.includes(flag)),provider:"cloudflare-ai-gateway",model,humanApproval:false}};
    delete (next as Row).review;
    const serialized = JSON.stringify(next);
    const now = new Date().toISOString();
    await transitionArticleLifecycleInD1(ctx.coreDb,{
      articleId,expectedRevision:lifecycle.data.revision,
      idempotencyKey:POLICY+":"+articleId+":"+guard.summaryHash,actorType:"ingestion",
      actorId:"worldcons-spain-full-source-resummary",source:"backfill.reconcile",
      reasonCode:"spain_full_source_resummary_verified",reviewState:"unreviewed",
    },[
      ctx.coreDb.prepare("SELECT CASE WHEN EXISTS (SELECT 1 FROM articles a WHERE a.id=? AND a.source_key=? AND a.content_hash=? AND a.cleaned_text IS ? AND a.summary_json IS ? AND a.source_metadata IS ? AND a.updated_at=? AND a.status='summarized' AND a.review_state='summarized' AND a.lifecycle_review_state='needs_review' AND a.lifecycle_attention_state='clear' AND CAST(a.lifecycle_revision AS INTEGER)=? AND NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM case_catalog_publications_v1 c WHERE c.article_id=a.id)) THEN 1 ELSE json('spain_resummary_stale_snapshot') END assertion")
        .bind(articleId,SOURCE,a.content_hash,a.cleaned_text,a.summary_json,a.source_metadata,a.updated_at,lifecycle.data.revision),
      ctx.coreDb.prepare("UPDATE articles SET source_metadata=?,updated_at=? WHERE id=? AND source_metadata=?")
        .bind(serialized,now,articleId,a.source_metadata),
    ]);
    const saved = await readArticle(ctx.coreDb,articleId);
    if (!saved || saved.source_metadata !== serialized || saved.lifecycle_review_state !== "unreviewed" ||
        saved.summary_json !== a.summary_json || saved.content_hash !== guard.contentHash)
      return finish("machine_hold_not_resolved",{model});
  }
  const job = (await rows(ctx.ingestDb,"SELECT * FROM ingest_stage_jobs WHERE id=?",prepared.jobId))[0];
  if (!job || job.article_id !== articleId || job.source_key !== SOURCE || job.content_hash !== guard.contentHash ||
      job.stage !== "public-judgment" || job.last_error_code !== "e2e.automatic_approval_review_required" ||
      job.status !== "dead_letter" || (job.claimed_fencing_token ?? null) !== prepared.fencing)
    return finish("summary_verified_job_changed",{model,riskFlags:[]});
  const redriven = await redriveIngestStageDeadLetter(ctx.ingestDb,{
    jobId:prepared.jobId,stage:"public-judgment",expectedFencingToken:prepared.fencing,
    operatorId:"operator:cloudflare-iam-spain-notice",
    reason:"Official HJ full text verified; fresh full-source Gateway summary has no risk flags",
    now:new Date().toISOString(),
  });
  return finish("summary_verified",{model,riskFlags:[],redrive:redriven.outcome});
}
