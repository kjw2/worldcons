/** Compile the six exact order/reasons candidates into a source-bound
 * summary-only policy. Evidence bytes stay private; no source replacement.
 */
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {SummarySchema} from "@/lib/ai/schema";
import {sha256Canonical} from "@/lib/cloudflare/e2e/contracts";
import {germanSnapshotTables,germanRawSnapshot,germanRowsHash,verifyGermanArchives,type GermanRow,type GermanSourceFlagSummaryTarget} from "@/lib/ingest/germany-legacy-correction";
import {germanSourceFlagSummary} from "@/lib/ingest/germany-source-flag-summary";
import {joinedHistoryTables} from "@/lib/cloudflare/core-write/germany-legacy-correction";
import {bverfgDecisionIdentity} from "@/lib/ingest/official-source-verify";
import {inspectCourtText,sha,auditTextKey} from "./lib/germany-audit-official";
import {getObject} from "./audit-germany-published-sources";
const dir=".wrangler/germany-source-flag-summary";
const evidence=".wrangler/germany-source-completeness/neuris-review";
const defs=[
 {id:"1e1a1b42-51da-419c-a960-6eed6bd54956",dockets:["2 BvL 1/11"]},
 {id:"46177739-bc0c-4ca0-9d08-cdf51fedb216",dockets:["2 BvL 12/11"]},
 {id:"4c651ba2-9092-439d-ba0a-58413c9a711c",dockets:["1 BvR 1803/22","1 BvR 2058/22","1 BvR 2234/22"]},
 {id:"5f4a8bdc-eac5-4e15-853d-b3426800fdc5",dockets:["2 BvE 1/21","2 BvE 3/21"]},
 {id:"d83de82c-9263-47c7-ad8d-51f4e826e06b",dockets:["1 BvR 1404/24"]},
 {id:"f1a7d30e-f7ec-463e-b748-d56f63e58da5",dockets:["2 BvR 1368/16","2 BvR 1444/16","2 BvR 1482/16","2 BvR 1823/16","2 BvE 3/16"]},
];
const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"").replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
function headnotes(id:string,body:string,api:unknown){
 if(api==null||api===""){assert.ok(!/^[ \t]*Leitsätze?\b/mu.test(body));return "not_present" as const;}
 assert.equal(typeof api,"string");
 const start=body.indexOf("Leitsätze"),stop=body.indexOf("BUNDESVERFASSUNGSGERICHT",start);
 assert.ok(start>=0&&stop>start);
 const lines=body.slice(start,stop).split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
 let blocks:string[],pins:number[],format:(b:string,i:number)=>string;
 if(id.startsWith("1e1a1b42")){
  const i=lines.findIndex(s=>s.startsWith("Das grundsätzliche Verbot rückwirkender belastender Gesetze"));assert.ok(i>=0);
  blocks=lines.slice(i);pins=[51,57,84];format=(b,i)=>(i+1)+". "+b+" "+pins[i];
 }else if(id.startsWith("4c651ba2")){
  const i=lines.findIndex(s=>s.startsWith("1. Erst in der Zukunft"));assert.ok(i>=0);
  blocks=lines.slice(i);pins=[48,63,99,62,115];format=(b,i)=>b+" "+pins[i];
 }else throw Error("unexpected_headnote");
 assert.equal(blocks.length,pins.length);
 assert.equal(compact(blocks.map(format).join(" ")),compact(String(api)),"headnotes differ");
 return "exact_with_api_pinpoints" as const;
}
function revised(id:string,previous:unknown){
 const r=SummarySchema.parse(JSON.parse(String(previous)));delete r.aiMetadata;
 assert.ok(r.riskFlags.includes("source_text_incomplete"));
 r.riskFlags=r.riskFlags.filter(f=>f!=="source_text_incomplete");
 const s=r.summary;
 switch(id.slice(0,8)){
  case "1e1a1b42":
   s.practicalNotes="이 결정은 2004년 10월 27일의 법률안 제출 전에 구속력 있게 약정하고, 약정에 따라 2004년 12월 15일 법률 공포일까지 지급한 지상권 사용료 선급금에 관한 소급적 분할 공제 규정을 위헌·무효로 판단했다. 법률 발의권자의 참여가 없는 행정부 내부의 조치만으로 납세자의 보호할 만한 신뢰가 소멸하지 않는다.";
   break;
  case "46177739":
   s.coreSummary.push("재판소는 연방재무법원의 제청이 관련 일반법의 체계와 합헌적 해석 가능성을 충분히 검토하지 않았다고 보았다. 특히 법인세 환급액 지급이 연대특별세 과세표준에 미칠 수 있는 영향에 관한 관련 규정의 체계적 분석이 부족했다(제84~87문단).");
   s.practicalNotes="구체적 규범통제 제청에서는 제청법원이 관련 일반법을 체계적으로 검토하고 합헌적 해석 가능성을 배제하는 이유를 충분히 설명해야 한다. 이 사건 주문은 제청의 부적법 판단이며 문제 된 조항의 실체적 합헌성 판단이 아니다.";
   break;
  case "4c651ba2":
   s.caseStructure=s.caseStructure.replace("당사자 적격 미비로 부적법 기각","당사자 적격 미비로 부적법 각하");
   break;
  case "5f4a8bdc":
   s.practicalNotes="기관쟁송에서 입법 불작위를 다투려면 구체적 입법 의무 및 입법자의 재량이 특정 조치로 축소되었음을 충분히 소명해야 한다. 본안 신청의 각하에 따라 가처분 신청은 판단 대상이 소멸했다.";
   break;
  case "d83de82c":
   s.coreSummary[0]=s.coreSummary[0].replace("불인용(기각 취지 불수리)했습니다","심리에 회부하지 않았습니다");
   break;
  case "f1a7d30e":
   s.practicalNotes="주문에서 CETA 서명 및 최종 체결 관여에 관한 신청을 부적법 각하하고, 잠정 적용 관련 나머지 신청을 이유 없어 기각했다. 판단 범위와 구체적 법리는 이유 197개 문단에서 확인할 수 있다.";
   break;
  default:throw Error("not_allowlisted");
 }
 return SummarySchema.parse(r);
}
async function main(){
 const capture=JSON.parse(await readFile(join(dir,"rows.json"),"utf8")) as {rows:Record<string,GermanRow[]>;auditSha256:string;reads:number};
 const comparison=JSON.parse(await readFile(join(evidence,"comparison-full.json"),"utf8"));
 const {rows,auditSha256}=capture,targets:GermanSourceFlagSummaryTarget[]=[];
 for(const def of defs){
  const id=def.id,a=rows.article.find(r=>r.id===id)!,p=rows.publication.find(r=>r.article_id===id)!,v=rows.version.find(r=>r.id===p.version_id)!;
  const c=comparison.records.find((r:GermanRow)=>r.id===id);
  assert.ok(a&&p&&v&&c&&c.classification==="exact_order_and_reasons"&&c.docketExact&&c.fullSequence&&c.reasonEdits.length===0&&c.orderMatch);
  assert.equal(v.id,c.version);assert.equal(a.cleaned_text,v.cleaned_text);assert.equal(a.summary_json,v.summary_json);
  assert.equal(a.korean_title,v.korean_title);assert.equal(await sha256Canonical(germanRawSnapshot(a)),await sha256Canonical(germanRawSnapshot(v)));
  const previousGeneration=rows.generationHead.find(r=>r.article_id===id)?.generation_id??null;
  const snap=Object.fromEntries(Object.entries({...germanSnapshotTables,...joinedHistoryTables,approval:["e2e_approval_evidence_v1","article_id"],publicationHistory:["article_publication_history_p3","article_id"]}).map(([k,[,col]])=>[k,rows[k].filter(r=>r[col]===(k==="sourcePolicy"?"de-bverfg":Object.hasOwn(joinedHistoryTables,k)?previousGeneration:id))]));
  assert.equal(v.version_role,null);assert.equal(snap.neuris.length,0);assert.equal(snap.release.length,0);assert.equal(snap.sourcePolicy.length,0);
  if(snap.catalog.length){assert.equal(snap.catalog.length,1);assert.equal(snap.catalog[0].state,"withdrawn");const anchor=snap.version.find(r=>r.id===snap.catalog[0].source_anchor_version_id)!;assert.equal(anchor.version_role,"authoritative_source");assert.equal(anchor.cleaned_text,v.cleaned_text);}
  assert.equal(snap.generation.length,previousGeneration?1:0);
  if(previousGeneration){assert.equal(snap.generation[0].policy_version,"worldcons.bverfg-joined-docket-correction.v1");assert.equal(snap.progress[0].state,"completed_verified");assert.equal(snap.outbox[0].status,"verified");assert.equal(snap.verification[0].result,"completed_verified");}
  const body=String(v.cleaned_text),markers=inspectCourtText(body),url=String(a.canonical_url),identity=bverfgDecisionIdentity(url)!;
  const date=String(v.original_published_at).slice(0,10);assert.ok(identity);assert.equal(identity.publishedAt.slice(0,10),date);
  assert.equal(markers.ecli,identity.ecli.toLowerCase());assert.equal(markers.sequentialParagraphs,c.paras);assert.equal(markers.citedLastParagraph,c.paras);
  assert.equal(sha(body),c.sourceSha256);assert.equal(sha(String(v.summary_json)),c.summarySha256);
  const bytes=await readFile(join(evidence,id+".detail.json"));assert.equal(sha(bytes),c.apiSha256);
  const j=JSON.parse(bytes.toString("utf8"));
  assert.equal(j.datum,date);assert.equal(String(j.ecli).toLowerCase(),markers.ecli);
  const dk=(v:string)=>v.replace(/\s+/gu,"").toLowerCase();
  assert.deepEqual(j.aktenzeichenListe.map(dk).sort(),def.dockets.map(dk).sort());
  assert.equal(sha(compact(j.tenor)),c.normalizedOrderSha256);
  assert.equal(sha(compact(j.gruende??j.entscheidungsgruende)),c.normalizedReasonsSha256);
  const headnoteMethod=headnotes(id,body,j.leitsatz);
  const apiRef="stages/private-neuris/bverfg-source-flag-audit-v1/"+c.apiSha256+".json";
  const archives:GermanSourceFlagSummaryTarget["archives"]=[],objects=new Map<string,Buffer>([[apiRef,bytes]]);
  if(v.raw_text_storage_ref){
   const ref=String(v.raw_text_storage_ref),hash=String(v.raw_text_blob_hash);
   const raw=await getObject(ref);assert.equal(sha(raw),hash);assert.equal(raw.length,Number(v.raw_text_blob_size));
   const rawText=JSON.parse(raw.toString("utf8"));assert.equal(typeof rawText,"string");
   assert.ok(auditTextKey(rawText)===auditTextKey(body),"raw archive differs beyond NFC/whitespace");
   archives.push({role:"public",ref,sha256:hash,size:raw.length,textSha256:sha(rawText)});objects.set(ref,raw);
   await writeFile(join(dir,hash+".json"),raw);
  }
  await writeFile(join(dir,c.apiSha256+".json"),bytes);
  const summary=revised(id,v.summary_json);
  const target:GermanSourceFlagSummaryTarget={id,kind:"source-flag-summary",versionId:String(v.id),publicationId:String(p.id),versionRevision:Number(v.revision),publicationRevision:Number(p.revision),previousDate:date,date,url,ecli:identity.ecli,title:String(a.original_title),dockets:def.dockets,slug:String(a.slug),coreHash:a.content_hash===null?null:String(a.content_hash),coreRawHash:await sha256Canonical(germanRawSnapshot(a)),coreBodyHash:sha(body),previousBodyHash:sha(body),previousSummaryHash:sha(String(v.summary_json)),revisedSummaryHash:sha(JSON.stringify(summary)),priorGenerationId:previousGeneration as string|null,summary,coreMetadataHash:await sha256Canonical(JSON.parse(String(a.source_metadata))),history:Object.fromEntries(await Promise.all(snap.version.map(async r=>[String(r.id),await sha256Canonical(r)]))),snapshots:Object.fromEntries(await Promise.all(Object.entries(snap).map(async([k,r])=>[k,await germanRowsHash(r)]))),archives,
   evidence:{scope:"official_neuris_exact_order_reasons_headnotes",apiUrl:c.apiUrl,documentNumber:c.apiDocument,fetchedAt:c.apiFetchedAt,api:{ref:apiRef,sha256:c.apiSha256,size:bytes.length},normalizedOrderSha256:c.normalizedOrderSha256,normalizedReasonsSha256:c.normalizedReasonsSha256,paragraphs:c.paras,orderMethod:c.orderMethod,headnoteMethod}};
  assert.equal(target.revisedSummaryHash,sha(germanSourceFlagSummary(target)));
  await verifyGermanArchives(target,async ref=>objects.has(ref)?new Uint8Array(objects.get(ref)!).buffer:null,a,v);
  targets.push(target);console.log(JSON.stringify({id,dockets:def.dockets,paragraphs:c.paras,headnoteMethod,orderMethod:c.orderMethod,priorGeneration:previousGeneration,archives:archives.length}));
 }
 await writeFile("lib/ingest/germany-source-flag-summary-targets.json",JSON.stringify({auditHead:"26cb96130cb80c568da60f74a967d7f043656e43",auditSha256,targets},null,2)+"\n");
}
main().catch(e=>{console.error(e);process.exitCode=1});
