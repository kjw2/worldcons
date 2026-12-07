/** Recover the last omitted public rubrum; preserve the verified editorial tail. */
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {SummarySchema} from "@/lib/ai/schema";
import {sha256Canonical} from "@/lib/cloudflare/e2e/contracts";
import {articleRawBlobStorageRef,encodeArticleRawText} from "@/lib/article-raw/codec";
import {GERMANY_COMPLETE_SOURCE_POLICY,germanCompleteSummary,germanCompleteManifest,type GermanEditorialTranscription} from "@/lib/ingest/germany-complete-source";
import {germanSnapshotTables,germanRawSnapshot,germanRowsHash,germanCaseMetadata,verifyGermanArchives,readGermanCompleteBody,type GermanRow,type GermanEditorialTarget} from "@/lib/ingest/germany-legacy-correction";
import {germanOfficialRubrum} from "@/lib/ingest/germany-rubrum-recovery";
import {joinedHistoryTables} from "@/lib/cloudflare/core-write/germany-legacy-correction";
import {bverfgDecisionIdentity} from "@/lib/ingest/official-source-verify";
import {createContentHash,createHash} from "@/lib/utils/hash";
import {inspectCourtText,sha} from "./lib/germany-audit-official";
import {getObject} from "./audit-germany-published-sources";
const id="07dfc3d3-f8ec-41ec-bd32-e522f09ccbbb",dir=".wrangler/germany-rubrum-recovery";
const source=".wrangler/germany-source-completeness/official/"+id;
const compact=(s:string)=>s.normalize("NFC").replace(/\s+/gu,"");
async function main(){
 const capture=JSON.parse(await readFile(join(dir,"rows.json"),"utf8")) as {rows:Record<string,GermanRow[]>;auditSha256:string;reads:number};
 const {rows,auditSha256}=capture;
 const a=rows.article.find(r=>r.id===id)!,p=rows.publication.find(r=>r.article_id===id)!,v=rows.version.find(r=>r.id===p.version_id)!;
 assert.ok(a&&p&&v);assert.equal(v.id,"9b91061c-0801-5e1b-a6d3-21d16281e20d");
 assert.equal(a.cleaned_text,v.cleaned_text);assert.equal(a.summary_json,v.summary_json);
 assert.equal(p.revision,"3");assert.equal(v.revision,"3");
 const prev=String(rows.generationHead.find(r=>r.article_id===id)?.generation_id);
 const snap=Object.fromEntries(Object.entries({...germanSnapshotTables,...joinedHistoryTables,approval:["e2e_approval_evidence_v1","article_id"],publicationHistory:["article_publication_history_p3","article_id"]}).map(([k,[,col]])=>[k,rows[k].filter(r=>r[col]===(k==="sourcePolicy"?"de-bverfg":Object.hasOwn(joinedHistoryTables,k)?prev:id))]));
 assert.equal(prev,"797f56d99b3f0dc15bb0fb71513110ecd6cd1c00d0c2ec2df6318547af68f400");
 assert.equal(snap.generation.length,1);assert.equal(snap.generation[0].policy_version,GERMANY_COMPLETE_SOURCE_POLICY);
 assert.equal(snap.progress[0].state,"completed_verified");assert.equal(snap.outbox[0].status,"verified");assert.equal(snap.verification[0].result,"completed_verified");
 assert.ok(!snap.catalog.length&&!snap.neuris.length&&!snap.release.length&&!snap.sourcePolicy.length);
 const body=String(v.cleaned_text),url=String(a.canonical_url),identity=bverfgDecisionIdentity(url)!;
 const date=String(v.original_published_at).slice(0,10);
 assert.ok(identity&&identity.publishedAt.slice(0,10)===date);
 const previousTarget=germanCompleteManifest.targets.find(t=>t.id===id)!;
 assert.ok(previousTarget.replacement.editorial?.omittedRubrum);
 assert.equal(sha(body),previousTarget.replacement.raw.textSha256);
 const previousEdition=String(snap.version.find(r=>r.id===previousTarget.versionId)!.cleaned_text);
 assert.equal(sha(previousEdition),previousTarget.previousBodyHash);
 const bytes=await readFile(source+".html"),proof=JSON.parse(await readFile(source+".proof.json","utf8"));
 assert.equal(proof.status,"identity_verified");assert.equal(proof.bytes,bytes.length);
 assert.equal(sha(bytes),proof.sha256);assert.equal(proof.markers.ecli,identity.ecli.toLowerCase());
 assert.equal(proof.markers.announcedDate,date);assert.equal(proof.markers.sequentialParagraphs,70);
 assert.equal(proof.markers.citedLastParagraph,70);assert.equal(proof.sections.reasonAnchors,70);
 assert.equal(proof.sections.opinionCount,0);assert.equal(proof.storedReasonsExact,true);
 const official=germanOfficialRubrum(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
 const beforeReasons=inspectCourtText(previousEdition).reasonsAt;
 assert.ok(beforeReasons>=0);
 assert.equal(compact(official.reasonText),compact(previousEdition.slice(beforeReasons)),"official reasons differ from original source");
 const oldPrefix=previousTarget.replacement.editorial.prefix;
 assert.ok(body.startsWith(oldPrefix));assert.ok(oldPrefix.includes("Das vollständige Rubrum"));
 const tail=body.slice(oldPrefix.length);
 assert.ok(tail.startsWith(official.tenor+"\n"));
 const restored=official.prefix+tail;
 const markers=inspectCourtText(restored);
 assert.equal(markers.ecli,identity.ecli.toLowerCase());assert.equal(markers.announcedDate,date);
 assert.equal(markers.sequentialParagraphs,70);assert.equal(markers.citedLastParagraph,70);
 assert.equal(restored.slice(official.prefix.length),tail);
 assert.equal(restored.slice(0,official.prefix.length).match(/^\d+\. der /gmu)?.length,67);
 const currentRawRef=String(v.raw_text_storage_ref),currentRawHash=String(v.raw_text_blob_hash),currentRaw=await getObject(currentRawRef);
 assert.equal(sha(currentRaw),currentRawHash);assert.equal(currentRaw.length,Number(v.raw_text_blob_size));
 assert.equal(JSON.parse(currentRaw.toString("utf8")),body);
 const raw=encodeArticleRawText(restored);
 const summary=SummarySchema.parse(JSON.parse(String(v.summary_json)));
 delete summary.aiMetadata;
 assert.ok(summary.riskFlags.includes("source_text_incomplete"));
 summary.riskFlags=summary.riskFlags.filter(f=>f!=="source_text_incomplete");
 summary.summary.practicalNotes="독일 연방헌법재판소 공식 공개 HTML에서 67개 청구 지방자치단체의 명단 및 표시, 비식별 처리된 대리인 표시, 재판부와 주문을 확인해 누락된 머리말 전체를 복원했다. 이유 70개 문단은 앞서 공식 NeuRIS 자료로 교정한 본문을 그대로 유지했으며, 기존 웹 수집본과 교정 전 버전은 보존한다. 공개 HTML 전체와 대조했으나 공식 PDF와의 바이트 단위 동일성은 확인하지 않았다.";
 const supportingSource={ref:"stages/bverfg-editorial-transcription-v1/"+proof.sha256+".html",sha256:proof.sha256,size:bytes.length,url:proof.url,kind:"official-court-html" as const};
 const editorial:GermanEditorialTranscription={schema:"worldcons.bverfg-editorial-transcription.v1",priorGenerationId:prev,priorGenerationPolicy:GERMANY_COMPLETE_SOURCE_POLICY,revisedCoreMetadataHash:"",
  supportingSource,edits:[{at:0,before:oldPrefix,after:official.prefix}],prefix:"",suffix:"",paragraphs:70,
  reasonsAt:inspectCourtText(body).reasonsAt,reasonsEnd:body.indexOf("European Case Law Identifier"),signatures:official.signatures,
  editedReasonsSha256:previousTarget.replacement.editorial.editedReasonsSha256,omittedRubrum:false,
  rubrumRecovery:{partyCount:67,precedingPrefixSha256:sha(oldPrefix),restoredPrefixSha256:sha(official.prefix),retainedTailSha256:sha(tail),
    officialReasonsSha256:sha(official.reasonText),robotsSha256:proof.robotsSha256,spacingMs:proof.spacingMs},
  reviewNote:"Official public court HTML includes all 67 numbered municipalities and redacted counsel; restore exact ordered rubric, retain prior verified NeuRIS reasons and footer. Official PDF not independently verified."};
 const replacement={raw:{ref:articleRawBlobStorageRef("de-bverfg",raw.sha256),sha256:raw.sha256,size:raw.size,textSha256:sha(restored)},
  capturedAt:proof.fetchedAt,contentHash:createContentHash(restored)!,textPrefixHash:createHash(restored.slice(0,1500),16),titleDateHash:createHash(String(a.original_title)+"|"+identity.publishedAt,16),summary:SummarySchema.parse(summary),editorial};
 const target:GermanEditorialTarget={id,kind:"complete",versionId:String(v.id),publicationId:String(p.id),versionRevision:Number(v.revision),publicationRevision:Number(p.revision),previousDate:date,date,url,ecli:identity.ecli,title:String(a.original_title),dockets:["2 BvR 2097/16"],slug:String(a.slug),coreHash:String(a.content_hash),coreRawHash:await sha256Canonical(germanRawSnapshot(a)),coreBodyHash:sha(body),previousBodyHash:sha(body),previousSummaryHash:sha(String(v.summary_json)),revisedSummaryHash:sha(germanCompleteSummary(replacement)),history:Object.fromEntries(await Promise.all(snap.version.map(async r=>[String(r.id),await sha256Canonical(r)]))),snapshots:Object.fromEntries(await Promise.all(Object.entries(snap).map(async([k,r])=>[k,await germanRowsHash(r)]))),archives:[{role:"public",ref:currentRawRef,sha256:currentRawHash,size:currentRaw.length,textSha256:sha(body)}],replacement,
  evidence:{sourceCompletenessAudit:true,editorialTranscription:true,officialPdfVerified:false,officialPublicRubrumVerified:true,partyCount:67,sourceUrl:proof.url,officialHtmlSha256:proof.sha256}};
 editorial.revisedCoreMetadataHash=await sha256Canonical(germanCaseMetadata(target,a.source_metadata));
 const objects=new Map<string,Buffer>([[supportingSource.ref,bytes],[replacement.raw.ref,Buffer.from(raw.bytes)],[currentRawRef,currentRaw]]);
 const read=async(ref:string)=>objects.has(ref)?new Uint8Array(objects.get(ref)!).buffer:null;
 await verifyGermanArchives(target,read,a,v);
 assert.equal(await readGermanCompleteBody(replacement,read),restored);
 await writeFile(join(dir,proof.sha256+".html"),bytes);await writeFile(join(dir,raw.sha256+".json"),raw.bytes);await writeFile(join(dir,currentRawHash+".json"),currentRaw);
 const path="lib/ingest/germany-rubrum-recovery-targets.json",existing=JSON.parse(await readFile(path,"utf8"));
 assert.equal(existing.targets.length,0);
 await writeFile(path,JSON.stringify({auditHead:"f2b78a593f952695ec9b2fabfaf245c44edbc5f4",auditSha256,targets:[target]},null,2)+"\n");
 console.log(JSON.stringify({id,parties:official.parties.length,reasons:official.paragraphs,originalTailPreserved:true,originalChars:body.length,restoredChars:restored.length,sourceSha256:proof.sha256,rawSha256:raw.sha256,revision:target.publicationRevision+1}));
}
main().catch(e=>{console.error(e instanceof Error?e.stack:e);process.exitCode=1});
