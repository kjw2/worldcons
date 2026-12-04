import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { transitionArticleLifecycleInD1 } from "@/lib/cloudflare/core-write/authority";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { protectedSourceRequired } from "@/lib/cloudflare/e2e/manual-approval";
import { SummarySchema, applicableSummaryRiskFlags } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { bverfgDecisionIdentity, isOfficialHost, verifyBverfgOfficialText } from "@/lib/ingest/official-source-verify";
import { crawlNativeStageCandidate, type NativeCrawlerBindings } from "./native-crawler";

const SOURCE="de-bverfg";
const POLICY="bverfg-legacy-stale-summary-recovery-v1";
const WITHDRAW_REASON="Withdrawn: public publication requires a completed summary.";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash=/^[0-9a-f]{64}$/;
type Row=Record<string,unknown>;
function record(v:unknown):Row {
  if(typeof v==="string")try{return record(JSON.parse(v));}catch{return {};}
  return v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
}
export type GermanyRecoveryCommand=
  | {schemaVersion:1;mode:"resolve-neuris-delay-alias";jobId:string;normalizeJobId:string;ownerId:string}
  | {schemaVersion:1;mode:"recover-german-legacy-summary";articleId:string;anchorVersionId:string;expectedBodyHash:string};
export function parseGermanyRecoveryCommand(v:unknown):GermanyRecoveryCommand|null {
  const r=record(v);
  if(r.schemaVersion!==1)return null;
  if(r.mode==="resolve-neuris-delay-alias"&&Object.keys(r).sort().join(",")==="jobId,mode,normalizeJobId,ownerId,schemaVersion"&&
    [r.jobId,r.normalizeJobId,r.ownerId].every(x=>typeof x==="string"&&UUID.test(x)))return r as GermanyRecoveryCommand;
  if(r.mode==="recover-german-legacy-summary"&&Object.keys(r).sort().join(",")==="anchorVersionId,articleId,expectedBodyHash,mode,schemaVersion"&&
    [r.articleId,r.anchorVersionId].every(x=>typeof x==="string"&&UUID.test(x))&&typeof r.expectedBodyHash==="string"&&hash.test(r.expectedBodyHash))return r as GermanyRecoveryCommand;
  return null;
}
export function normalizedGermanSource(s:string) {
  return s.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/\s+/gu," ").trim();
}
async function digest(s:string){
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))].map(x=>x.toString(16).padStart(2,"0")).join("");
}
type LegacyCommand=Extract<GermanyRecoveryCommand,{mode:"recover-german-legacy-summary"}>;
type SourceSnapshot={fetched:boolean;status:number;text:string;canonicalUrl:string;candidate:{metadata:Row}};
export async function recoverGermanLegacySummary(ctx:{coreDb:D1RuntimeDatabase;bindings:NativeCrawlerBindings;
  fetchSource?:(url:string,title:string,date:string)=>Promise<SourceSnapshot>},cmd:LegacyCommand){
  const {coreDb}=ctx,articleId=cmd.articleId;
  const [a]=await e2eRows(coreDb,`SELECT a.*,v.cleaned_text anchor_text,v.content_hash anchor_hash,v.version_role anchor_role,
    c.state catalog_state,c.reason catalog_reason,c.decided_by_type catalog_actor,c.decided_by_id catalog_actor_id,
    c.source_anchor_version_id catalog_anchor,c.revision catalog_revision,h.current_version_id anchor_head,
    cm.authority_status,cm.enrichment_status,
    EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id) has_publication,
    (SELECT COUNT(*) FROM article_content_versions_p3 w WHERE w.article_id=a.id) version_count
    FROM articles a JOIN case_catalog_publications_v1 c ON c.article_id=a.id
    JOIN article_content_versions_p3 v ON v.id=c.source_anchor_version_id AND v.article_id=a.id
    JOIN article_revision_heads_v4 h ON h.article_id=a.id
    JOIN case_metadata_v1 cm ON cm.article_id=a.id WHERE a.id=?`,articleId);
  if(!a||a.source_key!==SOURCE||await protectedSourceRequired(coreDb,articleId))throw Error("german_legacy.protected_source");
  const meta=record(a.source_metadata),catalog=record(meta.catalog),collection=record(meta.collection);
  const url=String(a.canonical_url),title=String(a.original_title),date=String(a.original_published_at);
  const source=String(a.cleaned_text??"");
  const identity=bverfgDecisionIdentity(url);
  const already=record(meta.legacyStaleSummaryRecovery);
  if(already.policy===POLICY&&already.officialBodyHash===cmd.expectedBodyHash&&already.anchorVersionId===cmd.anchorVersionId&&
    a.lifecycle_review_state==="unreviewed"&&a.lifecycle_attention_state==="clear"&&catalog.sourceOnly===false&&
    a.status==="summarized"&&a.translation_status==="translated"&&
    await digest(normalizedGermanSource(source))===cmd.expectedBodyHash&&already.summaryHash===await sha256Canonical(a.summary_json))
    return {articleId,state:"verified",bodyHash:cmd.expectedBodyHash,replay:true};
  if(!identity||!isOfficialHost(SOURCE,url)||identity.publishedAt!==date||
    a.status!=="summarized"||a.translation_status!=="translated"||a.review_state!=="summarized"||
    a.lifecycle_collection_state!=="source_text_ready"||a.lifecycle_processing_state!=="complete"||
    a.lifecycle_review_state!=="needs_review"||a.lifecycle_attention_state!=="clear"||a.lifecycle_attention_code!=null||
    a.error_class!=null||a.content_hash!=null||Number(a.has_publication)!==0||Number(a.version_count)!==1||
    a.anchor_role!=="authoritative_source"||a.catalog_anchor!==cmd.anchorVersionId||a.anchor_head!==cmd.anchorVersionId||
    a.catalog_state!=="withdrawn"||a.catalog_reason!==WITHDRAW_REASON||a.catalog_actor!=="system"||
    a.catalog_actor_id!=="chatgpt-summary-publication-guard"||a.authority_status!=="verified"||a.enrichment_status!=="source_only"||
    catalog.sourceOnly!==true||collection.publishable!==true||collection.sourceTextAvailable!==true||
    collection.sourceUrlVerified!==true||collection.robotsDisallowed===true||
    meta.review!=null||(meta.reviewHistory!=null&&(!Array.isArray(meta.reviewHistory)||meta.reviewHistory.length!==0))||
    record(meta.collectionSafety).publishable===false||meta.sourceTextStatus==="not_available"||
    !source||a.anchor_text!==source||await digest(normalizedGermanSource(source))!==cmd.expectedBodyHash)
    throw Error("german_legacy.snapshot_ineligible");
  const revision=Number(a.lifecycle_revision);
  const events=await e2eRows(coreDb,"SELECT * FROM article_lifecycle_events_p2 WHERE article_id=? AND applied=1 ORDER BY CAST(to_revision AS INTEGER)",articleId);
  if(events.length!==4||revision!==4||events.some((e,i)=>e.actor_type!=="summary_worker"||e.actor_id!=="m8-summary-drain"||
      Number(e.from_revision)!==i||Number(e.to_revision)!==i+1)||
      events.map(e=>e.reason_code).join(",")!=="legacy.summary.started,legacy.summary.stale_recovered,legacy.summary.started,legacy.summary.completed"||
      events[0].review_state!=="unreviewed"||events[1].review_state!=="needs_review"||events[1].attention_code!=="job.stale_running"||
      events[3].review_state!=="needs_review"||events[3].attention_code!=null)
    throw Error("german_legacy.not_exact_machine_hold");
  const summary=SummarySchema.safeParse(record(a.summary_json));
  if(!summary.success||applicableSummaryRiskFlags(SOURCE,summary.data.riskFlags).length||
    auditLegalEvidence({sourceKey:SOURCE,originalTitle:title,cleanedText:source},summary.data).status!=="pass")
    throw Error("german_legacy.summary_audit_failed");
  const fetched=await (ctx.fetchSource??(async (url,title,date)=>crawlNativeStageCandidate({
    sourceKey:SOURCE,url,title,publishedAt:date,contentType:"decision",metadata:{collection:{},bverfgOfficialSupplement:true}
  },ctx.bindings)))(url,title,date);
  const proof=verifyBverfgOfficialText(fetched.text,fetched.canonicalUrl,url);
  if(!fetched.fetched||fetched.status!==200||!proof||proof.publishedAt!==date||
    !isOfficialHost(SOURCE,fetched.canonicalUrl)||record(fetched.candidate.metadata.collection).sourceUrlVerified!==true||
    normalizedGermanSource(fetched.text)!==normalizedGermanSource(source))
    throw Error("german_legacy.official_source_mismatch");
  const bodyHash=await digest(normalizedGermanSource(source));
  const contentHash=await digest(source.replace(/\s+/gu," ").trim());
  const next={...meta,catalog:{...catalog,sourceOnly:false},ecli:proof.ecli,officialIdentityVerification:"bverfg-ecli-exact-v1",
    legacyStaleSummaryRecovery:{policy:POLICY,officialBodyHash:bodyHash,anchorVersionId:cmd.anchorVersionId,
      anchorVersionHash:a.anchor_hash,summaryHash:await sha256Canonical(a.summary_json),officialUrl:fetched.canonicalUrl,
      priorLifecycleRevision:revision,verifiedAt:new Date().toISOString(),humanApproval:false}};
  const result=await transitionArticleLifecycleInD1(coreDb,{
    articleId,expectedRevision:revision,idempotencyKey:POLICY+":"+articleId+":"+bodyHash,
    actorType:"ingestion",actorId:POLICY,source:"backfill.reconcile",reasonCode:"german_stale_summary_verified",
    reviewState:"unreviewed",
  },[
    coreDb.prepare(`SELECT CASE WHEN EXISTS(SELECT 1 FROM articles a JOIN case_catalog_publications_v1 c ON c.article_id=a.id
      JOIN article_content_versions_p3 v ON v.id=c.source_anchor_version_id AND v.article_id=a.id
      JOIN article_revision_heads_v4 h ON h.article_id=a.id
      WHERE a.id=? AND a.source_key=? AND a.updated_at IS ? AND a.source_metadata IS ? AND a.cleaned_text IS ? AND a.summary_json IS ?
      AND a.content_hash IS NULL AND a.status='summarized' AND a.translation_status='translated' AND a.review_state='summarized'
      AND a.lifecycle_review_state='needs_review' AND a.lifecycle_attention_state='clear' AND CAST(a.lifecycle_revision AS INTEGER)=?
      AND c.state='withdrawn' AND c.reason=? AND c.source_anchor_version_id=? AND c.revision IS ?
      AND h.current_version_id=v.id AND v.cleaned_text=a.cleaned_text AND v.content_hash=?
      AND NOT EXISTS(SELECT 1 FROM article_publications_p3 p WHERE p.article_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id)) THEN 1 ELSE json('german_legacy_stale') END assertion`)
      .bind(articleId,SOURCE,a.updated_at,a.source_metadata,a.cleaned_text,a.summary_json,revision,WITHDRAW_REASON,cmd.anchorVersionId,a.catalog_revision,a.anchor_hash),
    coreDb.prepare("UPDATE articles SET source_metadata=?,content_hash=?,updated_at=? WHERE id=? AND source_metadata IS ? AND content_hash IS NULL")
      .bind(JSON.stringify(next),contentHash,new Date().toISOString(),articleId,a.source_metadata),
  ]);
  if(!result.ok)throw Error("german_legacy.reconcile_failed:"+result.error.code);
  const [saved]=await e2eRows(coreDb,"SELECT source_metadata,summary_json,cleaned_text,content_hash,lifecycle_review_state,lifecycle_attention_state FROM articles WHERE id=?",articleId);
  if(!saved||saved.lifecycle_review_state!=="unreviewed"||saved.lifecycle_attention_state!=="clear"||
    saved.summary_json!==a.summary_json||saved.cleaned_text!==a.cleaned_text||saved.content_hash!==contentHash||
    record(record(saved.source_metadata).catalog).sourceOnly!==false)throw Error("german_legacy.reconcile_unverified");
  return {articleId,state:"verified",bodyHash,contentHash,replay:false};
}
