import type {D1RuntimeDatabase} from "@/lib/cloudflare/d1/runtime-binding";
import {e2eRows} from "@/lib/cloudflare/e2e/generation-state";
import {protectedSourceRequired} from "@/lib/cloudflare/e2e/manual-approval";
import {readArticlePublicationSnapshotFromD1,transitionArticlePublicationInD1} from "@/lib/cloudflare/core-write/authority";
import {sha256Canonical} from "@/lib/cloudflare/e2e/contracts";
import {SummarySchema} from "@/lib/ai/schema";
import {auditLegalEvidence} from "@/lib/ai/legal-evidence-audit";

export const NEUBAUER_RECOVERY_ARTICLE="552950ac-de82-41f5-ae88-411efc5ae9b2";
const OLD="ab74a7d6-1cc8-5fc7-a522-97226a91f7dc",ANCHOR="cbd5c14b-6278-5f1b-ac03-947589f06ef5";
const SOURCE="de-bverfg",POLICY="bverfg-neubauer-anchored-summary-v1";
const URL="https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2021/03/rs20210324_1bvr265618.html";
const OLD_BODY="5022151eb01a3bfcfab1e3dee53c55007ac000c2039066cce458cd266029744d";
const ANCHOR_BODY="fd237edf5d109ba9786f522ee1817776c760b99e8407ccdd20a9369c99c7f4b2";
const OLD_SUMMARY="5b0038b6d504835c3cca2b291f996fbda59bffe88a61a6be1108ea044ff0982a";
const SOURCE_HASH="fd9f89a17986392b38fc2a77015b00ca5a5e5a55ec570c844ad9db4a25606ba9";
type Row=Record<string,unknown>;
const parse=(x:unknown):Row=>typeof x==="string"?JSON.parse(x):x as Row;
async function sha(s:string) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))].map(x=>x.toString(16).padStart(2,"0")).join("");
}
/** Specific to the two archived renderings of this decision: preserve all
 * substantive paragraphs, remove standalone paragraph numbers and whitespace,
 * and exclude the website's surrounding navigation/citation furniture. */
export function neubauerSubstantiveText(s:string) {
  const text=s.normalize("NFKC").replace(/^\s*\d+\s*$/gm,"").replace(/\s+/gu," ").trim();
  const start=text.indexOf("Leitsätze"),end=text.lastIndexOf("Härtel");
  if(start<0||end<start||!text.slice(Math.max(0,end-100),end).includes("Harbarth Paulus Baer Britz Ott Christ Radtke"))return null;
  return text.slice(start,end+"Härtel".length);
}
export function neubauerCorrectedSummary(old:unknown,officialTitle:string){
  const prior=SummarySchema.parse(parse(old));
  // The original source's official headnotes (1–5), complete operative order,
  // and paragraphs 266–270 establish these points. Do not claim human review.
  const {aiMetadata:_,...base}=prior;
  return SummarySchema.parse({...base,originalTitle:officialTitle,
    koreanTitle:"독일 연방헌법재판소 기후보호법 결정 — 미래 자유의 세대 간 보장 (2021. 3. 24.)",
    summary:{...base.summary,
      coreSummary:[
        "독일 연방헌법재판소 제1부는 연방기후보호법 제3조 제1항 제2문 및 제4조 제1항 제3문과 부속서 2가 2031년 이후 감축목표를 구체화하는 규정을 두지 않은 한도에서 기본권에 불합치한다고 선언했다. 해당 규정은 계속 적용되며 입법자는 2022년 12월 31일까지 후속 감축목표를 규정해야 한다.",
        "기본법 제2조 제2항 제1문에서 도출되는 생명·신체 보호의무는 기후변화의 위험에 대한 보호도 포함한다. 기본법 제20a조는 국가에 기후보호와 기후중립을 향한 전환을 요구하지만 다른 헌법적 법익에 언제나 우선하는 것은 아니다.",
        "기본권은 현재의 과도한 배출 허용으로 미래의 온실가스 감축 부담이 일방적으로 전가되어 이후 자유가 급격히 제한되는 것을 방지하는 시간적 자유 보장의 기능을 가진다. 감축목표와 경로를 적시에 구체화하여 세대 간 자유 기회를 비례적으로 배분해야 한다.",
        "1 BvR 2656/18 사건의 청구인 제12·13번 청구는 각하되고 그 밖의 청구는 위와 같은 범위에서 일부 받아들여졌다. 1 BvR 78/20은 이유 없어 기각됐고 나머지 사건에서도 인용 범위를 벗어나는 청구는 기각됐다. 결정은 만장일치였다."
      ],
      caseStructure:"1 BvR 2656/18, 1 BvR 78/20, 1 BvR 96/20 및 1 BvR 288/20의 네 헌법소원을 병합 심리했다. 일부 기본권 불합치 선언과 잠정 계속 적용 명령을 내렸고, 비용은 주문에서 정한 범위에 따라 일부 상환하도록 했다.",
      implications:"기본법 제20a조의 재판규범성, 국제적 기후보호 책임 및 세대 간 자유보장 법리를 구체화했다. 기후중립으로의 전환을 미루어 미래의 자유 제한 부담을 일방적으로 확대해서는 안 된다는 점을 명확히 하되, 기후보호의 무조건적인 우위를 선언한 것은 아니다.",
      practicalNotes:"2030년까지의 기존 규정 자체를 무효로 하지 않고 계속 적용하도록 한 헌법불합치 결정이다. 2031년 이후 감축목표의 후속 규율에 관한 2022년 12월 31일 기한은 이 결정의 주문에 따른 것이다."
    },riskFlags:[]});
}
export async function recoverNeubauerCatalogEnrichment(core:D1RuntimeDatabase,articleId:string){
  if(articleId!==NEUBAUER_RECOVERY_ARTICLE)throw Error("neubauer_recovery.target_not_allowed");
  if(await protectedSourceRequired(core,articleId))throw Error("neubauer_recovery.protected_source");
  const [a]=await e2eRows(core,"SELECT * FROM articles WHERE id=?",articleId);
  const [old]=await e2eRows(core,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",OLD,articleId);
  const [anchor]=await e2eRows(core,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",ANCHOR,articleId);
  const [catalog]=await e2eRows(core,"SELECT * FROM case_catalog_publications_v1 WHERE article_id=?",articleId);
  const [meta]=await e2eRows(core,"SELECT * FROM case_metadata_v1 WHERE article_id=?",articleId);
  const [p]=await e2eRows(core,"SELECT * FROM article_publications_p3 WHERE article_id=?",articleId);
  const [h]=await e2eRows(core,"SELECT * FROM article_revision_heads_v4 WHERE article_id=?",articleId);
  const [p3]=await e2eRows(core,"SELECT * FROM article_version_heads_p3 WHERE article_id=?",articleId);
  if(!a||!old||!anchor||!catalog||!meta||!p||!h||!p3||
    a.source_key!==SOURCE||a.canonical_url!==URL||a.status!=="summarized"||a.translation_status!=="translated"||
    a.review_state!=="summarized"||a.lifecycle_review_state!=="unreviewed"||a.lifecycle_attention_state!=="clear"||
    a.lifecycle_collection_state!=="source_text_ready"||a.lifecycle_processing_state!=="complete"||
    old.canonical_url!==URL||anchor.canonical_url!==URL||old.original_published_at!==anchor.original_published_at||
    anchor.version_role!=="authoritative_source"||anchor.source_anchor_version_id!==ANCHOR||anchor.source_content_hash!==SOURCE_HASH||
    catalog.state!=="published"||catalog.source_anchor_version_id!==ANCHOR||meta.authority_status!=="verified"||
    p.state!=="published"||await sha(String(old.cleaned_text))!==OLD_BODY||await sha(String(old.summary_json))!==OLD_SUMMARY||
    await sha(String(anchor.cleaned_text))!==ANCHOR_BODY)throw Error("neubauer_recovery.snapshot_changed");
  const am=parse(a.source_metadata),collection=parse(am.collection);
  if(am.review!=null||am.reviewHistory!=null||collection.publishable!==true||collection.sourceUrlVerified!==true||collection.sourceTextAvailable!==true||
    collection.robotsDisallowed===true)throw Error("neubauer_recovery.other_hold");
  const left=neubauerSubstantiveText(String(old.cleaned_text)),right=neubauerSubstantiveText(String(anchor.cleaned_text));
  if(!left||left!==right||left.length!==311846)throw Error("neubauer_recovery.source_not_equivalent");
  const summary=neubauerCorrectedSummary(old.summary_json,String(anchor.original_title));
  if(auditLegalEvidence({sourceKey:SOURCE,originalTitle:String(anchor.original_title),cleanedText:String(anchor.cleaned_text)},summary).status!=="pass")
    throw Error("neubauer_recovery.summary_audit_failed");
  const summaryJson=JSON.stringify(summary);
  const hash=await sha256Canonical({policy:POLICY,articleId,anchorId:ANCHOR,anchorBodyHash:ANCHOR_BODY,sourceHash:SOURCE_HASH,summary});
  const versionId=hash.slice(0,8)+"-"+hash.slice(8,12)+"-5"+hash.slice(13,16)+"-a"+hash.slice(17,20)+"-"+hash.slice(20,32);
  const [existing]=await e2eRows(core,"SELECT * FROM article_content_versions_p3 WHERE id=? AND article_id=?",versionId,articleId);
  if(!existing){
    if(p.version_id!==OLD||Number(p.revision)!==1||h.current_version_id!==ANCHOR||Number(h.current_revision)!==2||
      p3.current_version_id!==OLD||Number(p3.current_revision)!==1||meta.enrichment_status!=="source_only"||
      Number(a.catalog_ai_stale_v4)!==1||a.cleaned_text!==old.cleaned_text||a.summary_json!==old.summary_json)
      throw Error("neubauer_recovery.owner_changed");
    const now=new Date().toISOString(),evidence={policy:POLICY,priorVersion:OLD,anchorVersion:ANCHOR,
      oldBodySha256:OLD_BODY,anchorBodySha256:ANCHOR_BODY,sourceHash:SOURCE_HASH,substantiveHash:await sha(left),
      substantiveChars:left.length,previousSummarySha256:OLD_SUMMARY,correctedSummarySha256:await sha(summaryJson),humanApproval:false,verifiedAt:now};
    const metadata={...am,collection:{...collection,strategy:"fetch",publishable:true},ecli:"ECLI:DE:BVerfG:2021:rs20210324.1bvr265618",
      catalog:{...((am.catalog??{}) as Row),sourceOnly:false},anchoredSummaryRecovery:evidence};
    const serialized=JSON.stringify(metadata),caseSnapshot=JSON.stringify({...parse(anchor.case_metadata_snapshot),enrichmentStatus:"full",enrichmentFreshness:"current",freshnessBasis:"source_hash_match"});
    const bodyHash=await sha(String(anchor.cleaned_text).replace(/\s+/gu," ").trim());
    const token=crypto.randomUUID();
    if(!core.batch)throw Error("neubauer_recovery.batch_missing");
    const result=await core.batch([
      core.prepare("INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES(?,CASE WHEN EXISTS(SELECT 1 FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id JOIN article_content_versions_p3 old ON old.id=p.version_id AND old.article_id=a.id JOIN case_catalog_publications_v1 c ON c.article_id=a.id JOIN article_content_versions_p3 anchor ON anchor.id=c.source_anchor_version_id AND anchor.article_id=a.id JOIN article_revision_heads_v4 h ON h.article_id=a.id JOIN article_version_heads_p3 h3 ON h3.article_id=a.id JOIN case_metadata_v1 m ON m.article_id=a.id WHERE a.id=? AND a.updated_at IS ? AND a.source_metadata IS ? AND a.summary_json IS old.summary_json AND a.cleaned_text IS old.cleaned_text AND a.status='summarized' AND a.review_state='summarized' AND a.lifecycle_review_state='unreviewed' AND a.lifecycle_attention_state='clear' AND CAST(a.lifecycle_revision AS INTEGER)=? AND a.catalog_ai_stale_v4=1 AND p.state='published' AND p.version_id=? AND p.revision='1' AND old.content_hash=? AND c.state='published' AND c.source_anchor_version_id=? AND c.revision IS ? AND anchor.content_hash=? AND anchor.source_content_hash=? AND anchor.version_role='authoritative_source' AND h.current_version_id=anchor.id AND h.current_revision='2' AND h3.current_version_id=old.id AND h3.current_revision='1' AND m.authority_status='verified' AND m.enrichment_status='source_only' AND NOT EXISTS(SELECT 1 FROM e2e_generation_heads_v1 g WHERE g.article_id=a.id) AND NOT EXISTS(SELECT 1 FROM bverfg_neuris_promotions_v1 n WHERE n.article_id=a.id)) THEN 1 ELSE 0 END)")
        .bind(token,articleId,a.updated_at,a.source_metadata,Number(a.lifecycle_revision),OLD,old.content_hash,ANCHOR,catalog.revision,anchor.content_hash,SOURCE_HASH),
      core.prepare("INSERT INTO article_content_versions_p3(id,article_id,revision,parent_version_id,content_hash,provenance_actor_type,provenance_actor_id,prompt_ref,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,korean_title,original_published_at,discovered_at,fetched_at,summarized_at,cleaned_text,summary_json,source_metadata,error_metadata,created_at,case_key,version_document_schema,version_role,case_metadata_snapshot,case_identifiers_snapshot,authority_evidence_hash,source_snapshot_id,source_snapshot_hash,source_content_hash,source_anchor_version_id,enrichment_source_content_hash) SELECT ?,article_id,'3',id,?,'import',?,?,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,?,original_published_at,discovered_at,fetched_at,?,cleaned_text,?,?,NULL,?,case_key,'v4.article-case.v1','enrichment_full',?,case_identifiers_snapshot,authority_evidence_hash,source_snapshot_id,source_snapshot_hash,source_content_hash,id,source_content_hash FROM article_content_versions_p3 WHERE id=? AND article_id=?")
        .bind(versionId,hash,POLICY,POLICY,summary.koreanTitle,now,summaryJson,serialized,now,caseSnapshot,ANCHOR,articleId),
      core.prepare("UPDATE articles SET cleaned_text=(SELECT cleaned_text FROM article_content_versions_p3 WHERE id=?),content_hash=?,summary_json=?,korean_title=?,source_metadata=?,summarized_at=?,translated_at=?,translation_provider=NULL,translation_model=NULL,raw_text=NULL,raw_text_storage_ref=NULL,raw_text_blob_hash=NULL,raw_text_blob_size=NULL,raw_text_externalized_at=NULL,raw_text_blob_contract_version=NULL,embedding_provider=NULL,embedding_model=NULL,embedding_dimensions=NULL,embedding_input_hash=NULL,embedding_generated_at=NULL,catalog_ai_stale_v4=0,updated_at=? WHERE id=?").bind(ANCHOR,bodyHash,summaryJson,summary.koreanTitle,serialized,now,now,now,articleId),
      core.prepare("UPDATE article_revision_heads_v4 SET current_version_id=?,current_revision='3',updated_at=? WHERE article_id=? AND current_version_id=? AND current_revision='2'").bind(versionId,now,articleId,ANCHOR),
      core.prepare("UPDATE article_version_heads_p3 SET current_version_id=?,current_revision='3',updated_at=? WHERE article_id=? AND current_version_id=? AND current_revision='1'").bind(versionId,now,articleId,OLD),
      core.prepare("UPDATE case_metadata_v1 SET enrichment_status='full',enrichment_freshness='current',freshness_basis='source_hash_match',updated_at=? WHERE article_id=? AND authority_status='verified' AND enrichment_status='source_only'").bind(now,articleId),
      core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token=?").bind(token)
    ]);
    if(result.some(r=>r.success===false||r.error))throw Error("neubauer_recovery.prepare_failed");
  }
  const [prepared]=await e2eRows(core,"SELECT a.summary_json,a.cleaned_text,a.updated_at,a.review_state,p.version_id pub_version,p.revision pub_revision,c.source_anchor_version_id,v.version_role,v.enrichment_source_content_hash,v.cleaned_text version_body,v.summary_json version_summary,h.current_version_id,h3.current_version_id p3_current FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id JOIN case_catalog_publications_v1 c ON c.article_id=a.id JOIN article_content_versions_p3 v ON v.id=? AND v.article_id=a.id JOIN article_revision_heads_v4 h ON h.article_id=a.id JOIN article_version_heads_p3 h3 ON h3.article_id=a.id WHERE a.id=?",versionId,articleId);
  if(!prepared||prepared.summary_json!==summaryJson||prepared.version_summary!==summaryJson||prepared.cleaned_text!==anchor.cleaned_text||prepared.version_body!==anchor.cleaned_text||
    prepared.current_version_id!==versionId||prepared.p3_current!==versionId||prepared.source_anchor_version_id!==ANCHOR||prepared.version_role!=="enrichment_full"||
    prepared.enrichment_source_content_hash!==SOURCE_HASH||prepared.review_state!=="summarized")throw Error("neubauer_recovery.prepare_unverified");
  if(prepared.pub_version===versionId)return {articleId,versionId,state:"published",replay:true};
  if(prepared.pub_version!==OLD||Number(prepared.pub_revision)!==1)throw Error("neubauer_recovery.publication_changed");
  const snap=await readArticlePublicationSnapshotFromD1(core,articleId);
  if(!snap.ok||snap.data.versionRevision!==3||snap.data.publicationRevision!==1||snap.data.legacyUpdatedAt!==prepared.updated_at)throw Error("neubauer_recovery.publication_snapshot_changed");
  const pub=await transitionArticlePublicationInD1(core,{articleId,expectedVersionRevision:3,expectedPublicationRevision:1,
    expectedLegacyUpdatedAt:snap.data.legacyUpdatedAt,idempotencyKey:POLICY+":"+hash,targetState:"published",captureLegacy:false,versionId,
    actorType:"compatibility",actorId:POLICY,reason:"Reconcile verified current catalog source anchor and corrected summary; preserve both earlier immutable versions."});
  if(!pub.ok)throw Error("neubauer_recovery.publish:"+pub.error.code);
  return {articleId,versionId,state:"published",replay:false,publicationRevision:pub.data.publicationRevision,substantiveChars:left.length};
}
