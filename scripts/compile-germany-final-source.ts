/** Compile source-bound editorial editions from pinned decisions.
 * Original source editions are preserved. No claim of exact official PDF.
 */
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {SummarySchema} from "@/lib/ai/schema";
import {sha256Canonical} from "@/lib/cloudflare/e2e/contracts";
import {articleRawBlobStorageRef,encodeArticleRawText} from "@/lib/article-raw/codec";
import {germanCompleteSummary,type GermanEditorialTranscription} from "@/lib/ingest/germany-complete-source";
import {germanSnapshotTables,germanRawSnapshot,germanRowsHash,germanCaseMetadata,verifyGermanArchives,readGermanCompleteBody,type GermanRow,type GermanEditorialTarget} from "@/lib/ingest/germany-legacy-correction";
import {joinedHistoryTables} from "@/lib/cloudflare/core-write/germany-legacy-correction";
import {bverfgDecisionIdentity} from "@/lib/ingest/official-source-verify";
import {createContentHash,createHash} from "@/lib/utils/hash";
import {inspectCourtText,sha,auditTextKey} from "./lib/germany-audit-official";
import {getObject} from "./audit-germany-published-sources";
const dir=".wrangler/germany-final-source",audit=".wrangler/germany-source-completeness";
const ids=["07dfc3d3-f8ec-41ec-bd32-e522f09ccbbb","bd30fb13-7825-4335-9181-a0fdcf976653","c7b91f03-e835-489e-b2f9-1a646214d227"];
const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"").replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
type Edit={at:number;before:string;after:string};
function mapReasons(body:string,start:number,end:number,signatures:string[]){
 const ls=Array.from(body.slice(start,end).matchAll(/[^\r\n]+/gu)).map(x=>({at:start+x.index!,text:x[0]})).filter(x=>x.text.trim());
 assert.match(ls.shift()!.text.trim(),/^G\s*r\s*ü\s*n\s*d\s*e\s*:?$/iu);
 const nums=ls.filter(x=>/^\d+$/u.test(x.text.trim())).map(x=>Number(x.text.trim()));
 assert.ok(nums.every((n,i)=>n===i+1));
 if(signatures.length)assert.deepEqual(ls.splice(-signatures.length).map(x=>x.text.trim()),signatures);
 const chars:string[]=[],positions:{start:number;end:number}[]=[];
 for(const x of ls.filter(x=>!/^\d+$/u.test(x.text.trim()))){
  for(const seg of new Intl.Segmenter("de",{granularity:"grapheme"}).segment(x.text)){
   const n=compact(seg.segment);for(let i=0;i<n.length;i++){chars.push(n[i]);positions.push({start:x.at+seg.index,end:x.at+seg.index+seg.segment.length});}
  }
 }
 return {text:chars.join(""),positions,nums};
}
function apply(body:string,edits:Edit[]){let i=0,out="";for(const e of edits){assert.ok(e.at>=i);assert.equal(body.slice(e.at,e.at+e.before.length),e.before);out+=body.slice(i,e.at)+e.after;i=e.at+e.before.length;}return out+body.slice(i);}
function revise(id:string,old:unknown){
 const s=SummarySchema.parse(JSON.parse(String(old)));delete s.aiMetadata;
 if(!id.startsWith("07df"))s.riskFlags=s.riskFlags.filter(f=>f!=="source_text_incomplete");
 if(id.startsWith("07df")){
  s.koreanTitle="노르트라인-베스트팔렌주 연대분담금에 대한 지방자치단체 헌법소원 불수리 결정";
  s.summary.coreSummary[0]="독일 연방헌법재판소는 지방자치단체 헌법소원이 부적법하다고 판단하여 심리에 회부하지 않았다.";
  s.summary.coreSummary[1]="폐지된 2021·2022년도 규정에 관해서는 청구인이 권리보호이익의 존속을 충분히 소명하지 못했다고 판단했다.";
  s.summary.practicalNotes="공식 NeuRIS와 대조하여 이유 70개 문단의 누락 표기를 보완하고, 재판소 공개 웹 자료에서 확인된 재판부·주문·서명·ECLI·인용 정보를 복원했다. 청구 지방자치단체 전체 명단과 대리인 주소를 포함한 원문의 머리말 전문은 확보하지 못해 편집본에 그 생략을 명시하고 원문 불완전 경고를 유지한다.";
 }else if(id.startsWith("bd30")){
  s.summary.practicalNotes="재판소의 웹 문서 제188문단에는 부정어 nicht가 빠져 있지만 공식 NeuRIS 및 독립 판례 전문은 이를 포함한다. 주문 제2항과 이유 제183·236문단도 제12조 제1항 제1문의 헌법불합치를 확인한다. 이번 편집 교정판은 NeuRIS에 맞추어 해당 부정어와 다섯 조문 기호를 복원했다. 기존 웹 수집본은 이전 버전에 보존되며, 공식 PDF와의 문자 단위 일치는 확인하지 못했다. 잠정 적용 시한 이후의 현행법은 별도로 확인해야 한다.";
 }else{
  s.summary.practicalNotes="주문과 이유 1~58문단을 재판소 공개 자료 및 독립 재게시 전문과 대조했다. 제53문단은 온전히 존재하며, 제40문단에서 재판소 웹 문서에 빠진 Bedeutung.을 독립 판례 전문에서 확인해 편집 교정판에 복원했다. 기존 원문 버전은 보존한다. 공식 PDF 자체와의 문자 단위 일치는 확인하지 못했다. 정신병원 수용 계속 심사에서는 독자적인 구체적 위험성 예측과 비례성 판단 및 그 이유 기재가 필요하다.";
 }
 return SummarySchema.parse(s);
}
async function main(){
 const capture=JSON.parse(await readFile(join(dir,"rows.json"),"utf8")) as {rows:Record<string,GermanRow[]>;auditSha256:string;reads:number};
 const comp=JSON.parse(await readFile(join(audit,"neuris-review/comparison-full.json"),"utf8"));
 const mirror=JSON.parse(await readFile(join(audit,"independent-review/c7b91f03-comparison.json"),"utf8"));
 const {rows,auditSha256}=capture,targets:GermanEditorialTarget[]=[];
 for(const id of ids){
  const a=rows.article.find(r=>r.id===id)!,p=rows.publication.find(r=>r.article_id===id)!,v=rows.version.find(r=>r.id===p.version_id)!;
  assert.ok(a&&p&&v);assert.equal(a.cleaned_text,v.cleaned_text);assert.equal(a.summary_json,v.summary_json);
  const prev=rows.generationHead.find(r=>r.article_id===id)?.generation_id as string|undefined;
  const snap=Object.fromEntries(Object.entries({...germanSnapshotTables,...joinedHistoryTables,approval:["e2e_approval_evidence_v1","article_id"],publicationHistory:["article_publication_history_p3","article_id"]}).map(([k,[,col]])=>[k,rows[k].filter(r=>r[col]===(k==="sourcePolicy"?"de-bverfg":Object.hasOwn(joinedHistoryTables,k)?prev??null:id))]));
  assert.equal(snap.generation.length,prev?1:0);
  assert.ok(!snap.neuris.length&&!snap.release.length&&!snap.sourcePolicy.length);
  if(snap.catalog.length){assert.equal(snap.catalog.length,1);assert.equal(snap.catalog[0].state,"withdrawn");const anchor=snap.version.find(r=>r.id===snap.catalog[0].source_anchor_version_id);assert.ok(anchor);assert.equal(anchor.cleaned_text,v.cleaned_text);}
  if(prev){assert.equal(snap.generation[0].policy_version,"worldcons.bverfg-source-flag-summary-correction.v1");assert.equal(snap.progress[0].state,"completed_verified");assert.equal(snap.outbox[0].status,"verified");assert.equal(snap.verification[0].result,"completed_verified");}
  const body=String(v.cleaned_text),m=inspectCourtText(body),url=String(a.canonical_url),identity=bverfgDecisionIdentity(url)!;
  const date=String(v.original_published_at).slice(0,10);assert.ok(identity&&identity.publishedAt.slice(0,10)===date);
  const isMirror=id.startsWith("c7b9"),omitted=id.startsWith("07df");
  const c=isMirror?mirror:comp.records.find((r:GermanRow)=>r.id===id);
  assert.ok(c);assert.equal(sha(body),isMirror?c.bodySha256:c.sourceSha256);
  const signatures:string[]=c.signatures;
  const end=omitted?body.length:body.indexOf("European Case Law Identifier");
  assert.ok(m.reasonsAt>=0&&end>m.reasonsAt);
  const mapped=mapReasons(body,m.reasonsAt,end,signatures);
  assert.equal(sha(mapped.text),c.storedReasonsSha256);
  const paragraphs=omitted?70:isMirror?58:245;assert.equal(mapped.nums.length,paragraphs);
  const edits:Edit[]=[];
  let delta=0;
  for(const e of c.reasonEdits){
   const ix=e.offset+delta;
   assert.equal(mapped.text.slice(ix,ix+e.stored.length),e.stored);
   delta+=e.stored.length-e.official.length;
   if(isMirror&&e.official!=="Bedeutung.")continue;
   assert.equal(e.stored,"");
   const p=mapped.positions[ix],left=mapped.positions[ix-1];assert.ok(p&&left);
   let at=p.start,after=e.official;
   if(e.official==="gl."||e.official==="ert."||(e.official==="§"&&mapped.text[ix-1]==="§"))at=left.end;
   else if(e.official==="nicht."||e.official==="Bedeutung."||e.official==="Art."||e.official==="§"){
    if(!/\s/u.test(body.slice(at-1,at)))after=" "+after;
    after+=" ";
   }
   edits.push({at,before:"",after});
   console.log(JSON.stringify({id,offset:at,before:body.slice(Math.max(0,at-65),at),insert:after,after:body.slice(at,at+55)}));
  }
  const prefix=omitted?"BUNDESVERFASSUNGSGERICHT\n- 2 BvR 2097/16 -\nBeschluss vom 7. Mai 2026\n\n[Redaktioneller Hinweis: Das vollständige Rubrum mit der Liste der 67 Gemeinden und Vertretungsangaben liegt nicht vor. Die folgenden Identitätsangaben sind aus der veröffentlichten Gerichtsentscheidung ergänzt.]\n\nDritte Kammer des Zweiten Senats\nWallrabenstein, Frank, Emmenegger\n\n": "";
  const suffix=omitted?"\n\nWallrabenstein\nFrank\nEmmenegger\n\nEuropean Case Law Identifier (ECLI):\n"+identity.ecli+"\n\nZitiervorschlag:\nBVerfG, Beschluss der 3. Kammer des Zweiten Senats vom 7. Mai 2026 - 2 BvR 2097/16 -, Rn. 1-70,\nhttps://www.bverfg.de/e/rk20260507_2bvr209716":"";
  const editedBody=prefix+apply(body,edits)+suffix;
  const reasons=mapReasons(editedBody,prefix.length+m.reasonsAt,prefix.length+end+edits.reduce((n,e)=>n+e.after.length-e.before.length,0),signatures);
  assert.equal(reasons.nums.length,paragraphs);
  const bytes=await readFile(isMirror?join(audit,"independent-review/c7b91f03.html"):join(audit,"neuris-review",id+".detail.json"));
  const sourceSha256=sha(bytes);
  assert.equal(sourceSha256,isMirror?c.mirrorSha256:c.apiSha256);
  if(!isMirror){const j=JSON.parse(bytes.toString("utf8"));assert.equal(compact(j.gruende??j.entscheidungsgruende),reasons.text);assert.equal(sha(reasons.text),c.normalizedReasonsSha256);}
  else assert.ok(reasons.text.includes("verfahrensrechtlicheBedeutung.Unverzichtbare"));
  const raw=encodeArticleRawText(editedBody),ext=isMirror?"html":"json";
  const supportingSource={ref:"stages/bverfg-editorial-transcription-v1/"+sourceSha256+"."+ext,sha256:sourceSha256,size:bytes.length,url:isMirror?c.mirrorUrl:c.apiUrl,kind:isMirror?"independent-mirror-html" as const:"official-neuris-json" as const};
  const archives:GermanEditorialTarget["archives"]=[],objects=new Map<string,Buffer>([[supportingSource.ref,bytes],[articleRawBlobStorageRef("de-bverfg",raw.sha256),Buffer.from(raw.bytes)]]);
  if(v.raw_text_storage_ref){
   const ref=String(v.raw_text_storage_ref),hash=String(v.raw_text_blob_hash),archive=await getObject(ref);
   assert.equal(sha(archive),hash);assert.equal(archive.length,Number(v.raw_text_blob_size));assert.equal(JSON.parse(archive.toString("utf8")),body);
   archives.push({role:"public",ref,sha256:hash,size:archive.length,textSha256:sha(body)});
   objects.set(ref,archive);await writeFile(join(dir,hash+".json"),archive);
  }
  const summary=revise(id,v.summary_json);
  const editorial:GermanEditorialTranscription={schema:"worldcons.bverfg-editorial-transcription.v1",priorGenerationId:prev??null,priorGenerationPolicy:prev?String(snap.generation[0].policy_version):null,revisedCoreMetadataHash:"",
    supportingSource,edits,prefix,suffix,paragraphs,reasonsAt:m.reasonsAt,reasonsEnd:end,signatures,editedReasonsSha256:sha(reasons.text),omittedRubrum:omitted,reviewNote:omitted?"Court-published identity, signatures and citation; full party rubrum unavailable; reasons corrected against exact NeuRIS bytes.":isMirror?"Rn. 40 word corroborated by Open Legal Data, NWB and nulegal; paragraph 53 intact; full official PDF not verified.":"Rn. 188 negation and five section symbols restored from exact NeuRIS reasons, negation corroborated by anwalt24 and nulegal; official PDF not verified."};
  const replacement={raw:{ref:articleRawBlobStorageRef("de-bverfg",raw.sha256),sha256:raw.sha256,size:raw.size,textSha256:sha(editedBody)},capturedAt:isMirror?c.checkedAt:c.apiFetchedAt,contentHash:createContentHash(editedBody)!,textPrefixHash:createHash(editedBody.slice(0,1500),16),titleDateHash:createHash(String(a.original_title)+"|"+identity.publishedAt,16),summary,editorial};
  const target:GermanEditorialTarget={id,kind:"complete",versionId:String(v.id),publicationId:String(p.id),versionRevision:Number(v.revision),publicationRevision:Number(p.revision),previousDate:date,date,url,ecli:identity.ecli,title:String(a.original_title),dockets:[String(JSON.parse(String(a.source_metadata)).caseNumber)],slug:String(a.slug),coreHash:a.content_hash===null?null:String(a.content_hash),coreRawHash:await sha256Canonical(germanRawSnapshot(a)),coreBodyHash:sha(body),previousBodyHash:sha(body),previousSummaryHash:sha(String(v.summary_json)),revisedSummaryHash:sha(germanCompleteSummary(replacement)),history:Object.fromEntries(await Promise.all(snap.version.map(async r=>[String(r.id),await sha256Canonical(r)]))),snapshots:Object.fromEntries(await Promise.all(Object.entries(snap).map(async([k,r])=>[k,await germanRowsHash(r)]))),archives,replacement,
   evidence:{sourceCompletenessAudit:true,editorialTranscription:true,officialPdfVerified:false,sourceUrl:url,independentSource:supportingSource.url}};
  editorial.revisedCoreMetadataHash=await sha256Canonical(germanCaseMetadata(target,a.source_metadata));
  const read=async(ref:string)=>objects.has(ref)?new Uint8Array(objects.get(ref)!).buffer:null;
  await verifyGermanArchives(target,read,a,v);assert.equal(await readGermanCompleteBody(replacement,read),editedBody);
  await writeFile(join(dir,sourceSha256+"."+ext),bytes);await writeFile(join(dir,raw.sha256+".json"),raw.bytes);
  targets.push(target);console.log(JSON.stringify({id,paragraphs,edits:edits.length,oldChars:body.length,newChars:editedBody.length,omittedRubrum:omitted}));
 }
 const manifest=JSON.parse(await readFile("lib/ingest/germany-complete-source-targets.json","utf8"));assert.equal(manifest.targets.length,7);assert.equal(manifest.auditSha256,auditSha256);assert.ok(targets.every(t=>!manifest.targets.some((r:GermanRow)=>r.id===t.id)));
 await writeFile("lib/ingest/germany-complete-source-targets.json",JSON.stringify({...manifest,targets:[...manifest.targets,...targets]},null,2)+"\n");
}
main().catch(e=>{console.error(e instanceof Error?e.stack:e);process.exitCode=1});
