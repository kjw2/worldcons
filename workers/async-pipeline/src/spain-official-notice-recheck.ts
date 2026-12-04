import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { readArticleLifecycleFromD1, transitionArticleLifecycleInD1 } from "@/lib/cloudflare/core-write/authority";
import { SummarySchema, applicableSummaryRiskFlags } from "@/lib/ai/schema";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { readSpainOfficialAdvisorySnapshot, type NativeCrawlerBindings } from "./native-crawler";

export const SPAIN_NOTICE_RECHECK_POLICY = "spain-official-notice-recheck-v1";
export interface SpainNoticeRecheckResult {
  state: string;
  articleId?: string;
  originalTitle?: string;
  contentHash?: string;
  riskFlags?: number | null;
  dateConflict?: boolean;
  hash?: string;
  textChars?: number;
  reviewState?: string;
  newRevision?: number;
  evidenceHash?: string;
}
const SOURCE = "es-tribunal-constitucional";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const REVIEW_REASON = "official_metadata_requires_review";
type Row = Record<string, unknown>;
const object = (v: unknown): Row | null => v && typeof v === "object" && !Array.isArray(v) ? v as Row : null;
const parsed = (v: unknown): Row | null => {
  try { return object(typeof v === "string" ? JSON.parse(v) : v); } catch { return null; }
};
const rows = async (db: D1RuntimeDatabase, sql: string, ...values: unknown[]): Promise<Row[]> => {
  const result = await db.prepare(sql).bind(...values).all<Row>();
  if (result.success === false || result.error || !result.results) throw Error("spain_notice.d1_unavailable");
  return result.results;
};

export function parseSpainNoticeRecheckCommand(value: unknown):
  {ok:true;command:{schemaVersion:1;mode:"recheck-official-notice-batch";action:"preview"|"apply";limit:number}} |
  {ok:false;reason:string} {
  const v = object(value);
  if (!v || Object.keys(v).length !== 4 || v.schemaVersion !== 1 ||
    v.mode !== "recheck-official-notice-batch" || !["preview","apply"].includes(String(v.action)) ||
    !Number.isInteger(v.limit) || Number(v.limit) < 1 || Number(v.limit) > 24)
    return {ok:false,reason:"spain_notice.invalid_command"};
  return {ok:true,command:{schemaVersion:1,mode:"recheck-official-notice-batch",
    action:v.action as "preview"|"apply",limit:Number(v.limit)}};
}

/** Exact source/summary snapshot checks; no human approval is synthesized.
 * Refuses other review conditions, existing P3 versions, identity ambiguity
 * and altered official source text. Independent summary risks are preserved
 * as risks, NOT misattributed to a court statement about doctrinal novelty.
 */
export async function recheckSpanishOfficialNotice(input:{
  coreDb:D1RuntimeDatabase; bindings:NativeCrawlerBindings; articleId:string;
  apply:boolean; now?:string; fetch?:typeof fetch;
}):Promise<SpainNoticeRecheckResult> {
  if (!UUID.test(input.articleId)) return {state:"invalid_id"} as const;
  const [a] = await rows(input.coreDb,"SELECT * FROM articles WHERE id=?",input.articleId);
  if (!a) return {state:"not_found"} as const;
  const meta=parsed(a.source_metadata), review=parsed(meta?.review), coll=parsed(meta?.collection), safety=parsed(meta?.collectionSafety);
  const summarized = a.status === "summarized" && a.review_state === "summarized"
    && a.translation_status === "translated"
    && a.lifecycle_collection_state === "source_text_ready" && a.lifecycle_processing_state === "complete"
    && a.lifecycle_review_state === "needs_review" && a.lifecycle_attention_state === "clear"
    && coll?.sourceTextAvailable === true && coll?.sourceUrlVerified === true && coll?.publishable === true
    && safety?.publishable === true && safety?.contenidoIrrelevanteParaInternet === false
    && typeof a.summary_json === "string" && a.summary_json.length > 0;
  const missingSource = a.status === "metadata_only" && a.review_state === "needs_triage"
    && a.translation_status === "not_required" && a.summary_json == null
    && a.lifecycle_collection_state === "metadata_only" && a.lifecycle_processing_state === "not_ready"
    && a.lifecycle_review_state === "needs_review" && a.lifecycle_attention_state === "active"
    && a.lifecycle_attention_code === "collection.metadata_only"
    && coll?.sourceTextAvailable === false && coll?.publishable === false
    && coll?.sourceUrlVerified === true && safety?.contenidoIrrelevanteParaInternet !== true;
  if (a.source_key !== SOURCE || !meta || !review || Object.keys(review).sort().join(",") !== "reason,required" ||
      review.required !== true || review.reason !== REVIEW_REASON || (!summarized && !missingSource) ||
      typeof a.cleaned_text !== "string" || !a.cleaned_text ||
      typeof a.content_hash !== "string" || !HASH.test(a.content_hash))
    return {state:"protected_other_state"} as const;
  const summary = summarized ? SummarySchema.safeParse(parsed(a.summary_json)) : null;
  if (summarized && (!summary || !summary.success))
    return {state:"summary_risk_or_invalid",riskFlags:null} as const;
  const storedRiskFlags = summary && summary.success ? summary.data.riskFlags : [];
  const riskFlags = applicableSummaryRiskFlags(SOURCE,storedRiskFlags);
  const hjId=String(meta.hjId??"");
  if (!/^[1-9][0-9]{0,8}$/.test(hjId) ||
    a.canonical_url !== "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/"+hjId ||
    !Number.isFinite(Date.parse(String(a.original_published_at))))
    return {state:"official_identity_invalid"} as const;
  const owner=await rows(input.coreDb,
    "SELECT id FROM articles WHERE source_key=? AND "+
      "(canonical_url=? OR CAST(json_extract(CASE WHEN json_valid(source_metadata) THEN source_metadata ELSE '{}' END,'$.hjId') AS TEXT)=?) LIMIT 2",
    SOURCE,a.canonical_url,hjId);
  if (owner.length !== 1 || owner[0].id !== a.id)
    return {state:"duplicate_owner"} as const;
  const [protectedVersion] = await rows(input.coreDb,
    "SELECT EXISTS(SELECT 1 FROM article_publications_p3 WHERE article_id=?) published,"+
      "EXISTS(SELECT 1 FROM article_content_versions_p3 WHERE article_id=?) versions,"+
      "EXISTS(SELECT 1 FROM e2e_generation_heads_v1 WHERE article_id=?) generations",
    a.id,a.id,a.id);
  if (!protectedVersion || Number(protectedVersion.published) || Number(protectedVersion.versions) || Number(protectedVersion.generations))
    return {state:"already_versioned"} as const;
  let official:Awaited<ReturnType<typeof readSpainOfficialAdvisorySnapshot>>;
  try { official=await readSpainOfficialAdvisorySnapshot(Number(hjId),input.bindings,{fetch:input.fetch}); }
  catch { return {state:"official_unavailable"} as const; }
  if (official.explicitlyRestricted) return {state:"official_internet_restricted"} as const;
  const titleWithoutDate=(value:string)=>value.replace(/,\s*20\d{2}-\d{2}-\d{2}$/u,"");
  const dateConflict=official.candidate.publishedAt !== a.original_published_at;
  if (official.candidate.url !== a.canonical_url ||
      (summarized && (official.candidate.title !== a.original_title || dateConflict ||
        !official.text || official.text !== a.cleaned_text || official.contentHash !== a.content_hash)) ||
      (missingSource && (titleWithoutDate(official.candidate.title)!==titleWithoutDate(String(a.original_title)) ||
        official.text.length!==0)))
    return {state:"official_snapshot_changed"} as const;
  const evidence={policy:SPAIN_NOTICE_RECHECK_POLICY,checkedAt:input.now??new Date().toISOString(),
    officialUrl:a.canonical_url,hjId,decisionDate:official.candidate.publishedAt,
    contentHash:official.contentHash,previousNotice:String(meta.notice??""),currentNotice:official.advisory,
    internetRestriction:false,textMatches:summarized,sourceBodyAvailable:summarized,
    originalStoredDate:a.original_published_at,officialDecisionDate:official.candidate.publishedAt,
    dateConflict,
    summaryRiskFlagsPreserved:storedRiskFlags,summaryRiskFlagsApplicable:riskFlags,originalReviewReason:REVIEW_REASON,
    authorizationKind:"account_iam_official_recheck",humanApproval:false};
  const outcome = missingSource ? "source_absent_classified" : riskFlags.length > 0 ? "risk_reclassified" : "corrected";
  if (!input.apply) return {state:missingSource ? "source_absent" : riskFlags.length > 0 ? "risk_reclassifiable" : "eligible",
    articleId:String(a.id),originalTitle:String(a.original_title),
    textChars:official.text.length,hash:official.contentHash,riskFlags:riskFlags.length,dateConflict} as const;
  // Reclassify independent quality or absent-body conditions without changing
  // lifecycle review, publishing, or requeuing an AI/approval job. These are
  // not reasons to suppress discovery but remain separate quality controls.
  if (missingSource || riskFlags.length > 0) {
    const nextMeta:Row={...meta,officialNoticeRecheck:evidence};
    nextMeta.review={required:true,reason:missingSource
      ? dateConflict?"official_source_body_and_date_mismatch":"official_source_body_unavailable"
      :"summary_risk_flags",
      ...(riskFlags.length?{riskFlags}: {})};
    if (missingSource) nextMeta.sourceTextStatus="awaiting_hj_full_text";
    if (official.advisory) nextMeta.notice=official.advisory;
    else delete nextMeta.notice;
    const now=input.now??new Date().toISOString();
    const serialized=JSON.stringify(nextMeta);
    // D1 may commit an UPDATE but lose its response or omit meta.changes.
    // Treat a strict durable read-back as the authority, not the RPC receipt.
    try { await input.coreDb.prepare(
      "UPDATE articles SET source_metadata=?,updated_at=? WHERE id=? AND source_key=? AND canonical_url=? AND "+
      "source_metadata IS ? AND updated_at IS ? AND content_hash IS ? AND cleaned_text IS ? AND "+
      "summary_json IS ? AND status=? AND review_state=? AND lifecycle_review_state='needs_review' AND "+
      "CAST(lifecycle_revision AS INTEGER)=? AND NOT EXISTS(SELECT 1 FROM article_publications_p3 WHERE article_id=?) AND "+
      "NOT EXISTS(SELECT 1 FROM article_content_versions_p3 WHERE article_id=?) AND "+
      "NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 WHERE article_id=?)"
    ).bind(serialized,now,a.id,SOURCE,a.canonical_url,a.source_metadata,a.updated_at,
      a.content_hash,a.cleaned_text,a.summary_json??null,a.status,a.review_state,Number(a.lifecycle_revision),
      a.id,a.id,a.id).run?.(); } catch { /* A lost receipt may follow a committed write. */ }
    const [saved]=await rows(input.coreDb,
      "SELECT source_metadata,updated_at,content_hash,cleaned_text,summary_json,lifecycle_review_state,status FROM articles WHERE id=?",a.id);
    if (!saved || saved.source_metadata!==serialized || saved.updated_at!==now ||
      saved.content_hash!==a.content_hash || saved.cleaned_text!==a.cleaned_text ||
      (saved.summary_json??null)!==(a.summary_json??null) ||
      saved.lifecycle_review_state!=="needs_review" || saved.status!==a.status)
      return {state:"stale_or_unavailable"} as const;
    return {state:outcome,articleId:String(a.id),originalTitle:String(a.original_title),
      contentHash:String(a.content_hash),riskFlags:riskFlags.length,dateConflict} as const;
  }
  const lifecycle=await readArticleLifecycleFromD1(input.coreDb,String(a.id));
  if (!lifecycle.ok || lifecycle.data.revision !== Number(a.lifecycle_revision))
    return {state:"stale_revision"} as const;
  const nextMeta:Row={...meta,officialNoticeRecheck:evidence};
  delete nextMeta.review;
  // Keep the court's current informational advisory for display/provenance.
  // Its presence or absence is never a collection/translation eligibility gate.
  if (official.advisory) nextMeta.notice = official.advisory;
  else delete nextMeta.notice;
  const nextMetadata=JSON.stringify(nextMeta);
  const now=input.now??new Date().toISOString();
  const transition=await transitionArticleLifecycleInD1(input.coreDb,{
    articleId:String(a.id),expectedRevision:lifecycle.data.revision,
    idempotencyKey:SPAIN_NOTICE_RECHECK_POLICY+":"+a.id+":"+a.content_hash,
    actorType:"ingestion",actorId:"worldcons-official-hj-recheck",
    source:"backfill.reconcile",reasonCode:"official_hj_advisory_superseded",
    reviewState:"unreviewed"
  },[
    input.coreDb.prepare("SELECT CASE WHEN EXISTS ("+
      "SELECT 1 FROM articles a WHERE a.id=? AND a.source_key=? AND a.canonical_url=? AND "+
      "a.content_hash=? AND a.cleaned_text IS ? AND a.source_metadata IS ? AND "+
      "a.summary_json IS ? AND a.updated_at=? AND a.status='summarized' AND a.review_state='summarized' AND "+
      "a.lifecycle_review_state='needs_review' AND CAST(a.lifecycle_revision AS INTEGER)=? AND "+
      "NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) AND "+
      "NOT EXISTS(SELECT 1 FROM article_content_versions_p3 v WHERE v.article_id=a.id) AND "+
      "NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id)"+
      ") THEN 1 ELSE json('spain_notice_stale_snapshot') END assertion")
      .bind(a.id,SOURCE,a.canonical_url,a.content_hash,a.cleaned_text,a.source_metadata,
        a.summary_json,a.updated_at,lifecycle.data.revision),
    input.coreDb.prepare("UPDATE articles SET source_metadata=?,updated_at=? WHERE id=? AND source_metadata=?")
      .bind(nextMetadata,now,a.id,a.source_metadata)
  ]);
  if (!transition.ok || !transition.data.applied)
    return {state:transition.ok?"already_applied":"stale_or_unavailable"} as const;
  return {state:"corrected",articleId:String(a.id),originalTitle:String(a.original_title),
    contentHash:String(a.content_hash),reviewState:"unreviewed",newRevision:transition.data.revision,
    evidenceHash:await sha256Canonical(evidence)} as const;
}
