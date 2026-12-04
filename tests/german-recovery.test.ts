import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { verifyNeurisDelayComplaintAlias } from "../workers/async-pipeline/src/neuris-vz-identity";
import { recoverGermanLegacySummary, normalizedGermanSource, parseGermanyRecoveryCommand } from "../workers/async-pipeline/src/germany-legacy-recovery";
import { SqliteD1, articleId } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { transitionArticleLifecycleInD1, transitionArticlePublicationInD1 } from "@/lib/cloudflare/core-write/authority";
import type { NativeCrawlerBindings } from "../workers/async-pipeline/src/native-crawler";

const day="2026-10-14",courtEcli="ECLI:DE:BVerfG:2026:vb20261014.vz000126";
const url="https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/vb20261014_vz000126.html";
const identity={documentNumber:"KVRE467402601",decisionDate:day,documentType:"Beschwerdekammerbeschluss",ecli:"ecli:de:bverfg:2026:rk20261014.1bvr196523",dockets:["1 BvR 1965/23 - Vz 1/26"]};
const tenor="Die Verzögerungsbeschwerde wird zurückgewiesen.";
const reason="Die Beschwerde ist unbegründet – vgl. BVerfGK 20, 65 <71 f.>; BVerfG. Die „Entscheidung“ ist endgültig.";
const body=["BUNDESVERFASSUNGSGERICHT","- 1 BvR 1965/23 - Vz 1/26 -","hat die Beschwerdekammer des Bundesverfassungsgerichts durch","die Richterin Härtel","und die Richter Frank,","Wöckel,","Spinner","am 14. Oktober 2026 einstimmig beschlossen:",tenor,"G r ü n d e :","1",reason,"Härtel","Frank","Wöckel","Spinner","European Case Law Identifier (ECLI):",courtEcli].join("\n");
const raw={tenor,gruende:reason.replace("–","-").replace("„",'"').replace("“",'"').replace("; ",";")};
const owner={id:articleId,canonical_url:url,original_published_at:day+"T00:00:00.000Z",source_metadata:JSON.stringify({ecli:courtEcli,officialIdentityVerification:"bverfg-ecli-exact-v1"}),cleaned_text:body,version_text:body,version_id:"fixture-version",publication_state:"published",status:"summarized"};

test("separate Vz ECLI aliases require complete matching reasons and operative order",async()=>{
  const proof=await verifyNeurisDelayComplaintAlias(identity,raw,owner);
  assert.ok(proof);assert.equal(proof.courtEcli,courtEcli.toLowerCase());
  for(const changed of [{...raw,gruende:raw.gruende.replace("unbegründet","begründet")},{...raw,tenor:"Der Antrag wird angenommen."},{...raw,abweichendeMeinung:"Other decision."}])
    assert.equal(await verifyNeurisDelayComplaintAlias(identity,changed,owner),null);
  assert.equal(await verifyNeurisDelayComplaintAlias(identity,raw,{...owner,version_text:body+"altered"}),null);
  assert.equal(await verifyNeurisDelayComplaintAlias(identity,raw,{...owner,publication_state:"withdrawn"}),null);
  assert.equal(await verifyNeurisDelayComplaintAlias({...identity,dockets:["1 BvR 1965/23 - Vz 2/26"]},raw,owner),null);
  assert.equal(await verifyNeurisDelayComplaintAlias({...identity,documentType:"Kammerbeschluss"},raw,owner),null);
});

test("legacy German summary recovery clears only stale machine state after exact source recheck",async t=>{
  const db=new SqliteD1();t.after(()=>db.close());
  const oldUrl="https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2022/09/rk20220917_1bvr061822.html";
  const title="Beschluss vom 17. September 2022",date="2022-09-17T00:00:00.000Z",now="2026-12-04T00:00:00.000Z";
  const text=title+"\n"+"Das Bundesverfassungsgericht verwirft den Widerspruch. \n".repeat(20)+"\nECLI:DE:BVerfG:2022:rk20220917.1bvr061822";
  const sourceMetadata={caseNumber:"1 BvR 618/22",catalog:{sourceOnly:true},collection:{publishable:true,sourceTextAvailable:true,sourceUrlVerified:true,strategy:"fetch"}};
  const summary=JSON.stringify({...validSummary,originalTitle:title});
  db.db.prepare("UPDATE articles SET source_key='de-bverfg',original_url=?,canonical_url=?,original_title=?,original_published_at=?,status='summarized',translation_status='translated',review_state='summarized',source_metadata=?,cleaned_text=?,summary_json=?,content_hash=NULL,lifecycle_revision=0,lifecycle_collection_state='source_text_ready',lifecycle_processing_state='ready',lifecycle_review_state='unreviewed',lifecycle_attention_state='clear',lifecycle_attention_code=NULL").run(oldUrl,oldUrl,title,date,JSON.stringify(sourceMetadata),text,summary);
  const anchor="22222222-2222-4222-a222-222222222222";
  db.db.prepare("INSERT INTO article_content_versions_p3 (id,article_id,revision,content_hash,provenance_actor_type,slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,original_published_at,cleaned_text,created_at,version_role) SELECT ?,id,'1',?,'import',slug,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,original_title,original_published_at,cleaned_text,?,'authoritative_source' FROM articles WHERE id=?").run(anchor,"a".repeat(64),now,articleId);
  db.db.prepare("INSERT INTO article_revision_heads_v4(article_id,current_version_id,current_revision,updated_at) VALUES(?,?,?,?)").run(articleId,anchor,1,now);
  db.db.prepare("INSERT INTO case_metadata_v1(article_id,source_key,authority_status,source_policy_version,discovery_source,authority_source,created_at,updated_at) VALUES(?,'de-bverfg','verified','fixture','fixture',?,?,?)").run(articleId,oldUrl,now,now);
  db.db.prepare("INSERT INTO case_catalog_publications_v1(id,article_id,state,source_anchor_version_id,revision,source_policy_version,decided_by_type,decided_by_id,reason,created_at,updated_at) VALUES(?,?,'withdrawn',?,2,'fixture','system','chatgpt-summary-publication-guard','Withdrawn: public publication requires a completed summary.',?,?)").run("catalog-fixture",articleId,anchor,now,now);
  const transitions=[
    {source:"summary.generate",reasonCode:"legacy.summary.started",processingState:"running"},
    {source:"summary.recovery",reasonCode:"legacy.summary.stale_recovered",processingState:"ready",reviewState:"needs_review",attention:{operation:"raise",code:"job.stale_running",severity:"high",source:"processing",retryable:false}},
    {source:"summary.generate",reasonCode:"legacy.summary.started",processingState:"running"},
    {source:"summary.generate",reasonCode:"legacy.summary.completed",processingState:"complete",attention:{operation:"clear",resolvesCodes:["job.stale_running"]}},
  ];
  for(const [i,change] of transitions.entries()){
    const result=await transitionArticleLifecycleInD1(db,{articleId,expectedRevision:i,idempotencyKey:"fixture-"+i,actorType:"summary_worker",actorId:"m8-summary-drain",...change} as Parameters<typeof transitionArticleLifecycleInD1>[1]);
    assert.equal(result.ok,true,JSON.stringify(result));
  }
  const expectedBodyHash=createHash("sha256").update(normalizedGermanSource(text)).digest("hex");
  const command={schemaVersion:1 as const,mode:"recover-german-legacy-summary" as const,articleId,anchorVersionId:anchor,expectedBodyHash};
  assert.ok(parseGermanyRecoveryCommand(command));
  assert.equal(parseGermanyRecoveryCommand({...command,approve:true}),null);
  const ctx={coreDb:db,bindings:{} as NativeCrawlerBindings,fetchSource:async()=>({fetched:true,status:200,text,canonicalUrl:oldUrl,candidate:{metadata:{collection:{sourceUrlVerified:true}}}})};
  await assert.rejects(recoverGermanLegacySummary({...ctx,fetchSource:async()=>({...await ctx.fetchSource(),text:text+"changed"})},command),/official_source_mismatch/);
  const original=db.rows("articles")[0];assert.equal(original.lifecycle_review_state,"needs_review");
  const result=await recoverGermanLegacySummary(ctx,command);assert.equal(result.state,"verified");
  const saved=db.rows("articles")[0];assert.equal(saved.summary_json,summary);assert.equal(saved.cleaned_text,text);
  assert.equal(saved.lifecycle_review_state,"unreviewed");
  assert.equal(JSON.parse(String(saved.source_metadata)).catalog.sourceOnly,false);
  assert.equal(db.rows("case_catalog_publications_v1")[0].state,"withdrawn");
  assert.equal(db.rows("article_content_versions_p3").length,1);
  const published=await transitionArticlePublicationInD1(db,{articleId,expectedVersionRevision:1,expectedPublicationRevision:0,expectedLegacyUpdatedAt:String(saved.updated_at),idempotencyKey:"fixture-legacy-release",automaticLegacyPublication:true,targetState:"published",captureLegacy:true,actorType:"compatibility",reason:"Verified official source and completed summary."});
  assert.equal(published.ok,true,JSON.stringify(published));
  assert.equal(db.rows("article_publications_p3")[0].state,"published");
  assert.equal(db.rows("article_content_versions_p3").length,2);
  assert.equal(db.rows("article_content_versions_p3").find(v=>v.id===anchor)?.cleaned_text,text);
});
