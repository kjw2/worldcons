/** Compile four reviewed citation variants. Preserve all immutable bodies and earlier manifest entries. */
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
const dir=".wrangler/germany-citation-variant-summary";
const evidence=".wrangler/germany-source-completeness/neuris-review";
const defs=[
  {
    "id": "c4006cb7-9317-4b6c-98ec-a18adf8e3a2c",
    "dockets": [
      "1 BvR 1726/23"
    ],
    "note": "Full 77 reasons and order; currency/ellipsis renderings and missing Art. label in court web Rn. 33. Preserve web version, cite Art. 105 and 106 GG as in NeuRIS."
  },
  {
    "id": "d89e6bea-4f83-4540-bee4-b0516bbc6d55",
    "dockets": [
      "1 BvR 460/23",
      "1 BvR 611/23"
    ],
    "note": "Full 125 reasons, order and headnotes; section-level qualifier Abs., citation abbreviation and two parentheses differ. Preserve original, disclose citation variation."
  },
  {
    "id": "eb7b55a8-09ac-43a9-a624-dd11e8a0bf08",
    "dockets": [
      "2 BvR 557/19"
    ],
    "note": "Full 93 reasons and order. Court indexed Rn. 82 and 85 corroborate longer citations in stored web text; Rn. 12 lacks day 23. in web vs NeuRIS. The completeness flag concerns missing substantive text, not exact citation fidelity. Keep source variant note."
  },
  {
    "id": "ec7e8ddc-1ac6-4f2d-beb0-a2e8cc8e2e6e",
    "dockets": [
      "1 BvL 3/22"
    ],
    "note": "Full 112 reasons, order and headnotes. Court web retains gazette and list labels; remaining differences are citation labels. Preserve original with citation warning."
  }
];
const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"").replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
function headnotes(id:string,body:string,api:unknown){
 if(api==null||api===""){assert.ok(!/^[ \t]*Leitsätze?\b/mu.test(body));return "not_present" as const;}
 assert.equal(typeof api,"string");
 const start=body.indexOf("Leitsätze"),stop=body.indexOf("BUNDESVERFASSUNGSGERICHT",start);
 assert.ok(start>=0&&stop>start);
 const lines=body.slice(start,stop).split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
 let blocks:string[],pins:string[],labels:string[];
 if(id.startsWith("c4006cb7")){
  const at=lines.findIndex(s=>s.startsWith("1. a) Die Örtlichkeit"));assert.ok(at>=0);
  blocks=lines.slice(at);pins=["49","49","50","73"];labels=["","","",""];
 }else if(id.startsWith("d89e6bea")){
  const at=lines.findIndex(s=>s.startsWith("Gesetzliche Zahlungspflichten"));assert.ok(at>=0);
  blocks=lines.slice(at).join(" ").split(/ (?=Verfolgt der Gesetzgeber mit einer Umverteilung|Eine Umverteilung zwischen Unternehmen und Verbrauchern|Die Abschöpfung von aus dem Stromverkauf|Art\. 12 Abs\. 1 GG umfasst auch ein Abwehrrecht)/u);
  pins=["70 71 78 79","105","118","118","67 124"];labels=["1. ","2. ","3. ","4. ","5. "];
 }else if(id.startsWith("ec7e8ddc")){
  const at=lines.findIndex(s=>s.startsWith("Die präventiv ausgestaltete"));assert.ok(at>=0);
  blocks=lines.slice(at).join(" ").split(/(?<=\.)\s*(?=Die verfassungsrechtliche Rechtfertigung der Datenerhebung)/u);
  pins=["95","98"];labels=["1. ","2. "];
 }else throw Error("unexpected_headnote");
 assert.equal(blocks.length,pins.length);
 assert.equal(compact(blocks.map((b,i)=>labels[i]+b+" "+pins[i]).join(" ")),compact(String(api)),"headnotes differ");
 return "exact_with_api_pinpoints" as const;
}
function revised(id:string,previous:unknown){
 const r=SummarySchema.parse(JSON.parse(String(previous)));delete r.aiMetadata;
 assert.ok(r.riskFlags.includes("source_text_incomplete"));
 r.riskFlags=r.riskFlags.filter(f=>f!=="source_text_incomplete");
 const s=r.summary;
 switch(id.slice(0,8)){
  case "c4006cb7":
   s.practicalNotes="지방소비세의 지역적 연관성은 판매된 물품이 통상 해당 자치단체 내에서 소비되는지를 기준으로 판단하며, 포장세가 평균적 수익성을 가진 기업의 적정 이윤 확보를 일반적으로 불가능하게 해서는 안 된다. 판시사항·주문·이유 77개 문단을 대조했다. 공식 웹 문서 제33문단의 기본법 조문 앞 Art. 표기와 통화·말줄임 표기가 NeuRIS와 다르므로 조문을 인용할 때에는 공식 자료를 함께 확인해야 한다.";
   break;
  case "d89e6bea":
   s.practicalNotes="이 결정은 에너지 위기라는 예외적 상황에서의 초과수익 환수와 재분배를 심사한 것으로, 일반적인 고수익을 언제나 환수할 수 있다는 의미는 아니다. 주문과 이유 125개 문단 및 판시사항을 대조했다. 전기요금 상한제법 제18조 제1항 제3호의 항 표기, 일부 인용 약어 및 괄호가 공식 웹 문서와 NeuRIS에서 다르므로 정확한 인용 시에는 공식 자료를 대조해야 한다.";
   break;
  case "eb7b55a8":
   s.coreSummary[0]=s.coreSummary[0].replace("불수리(각하)하였다","심리에 회부하지 않았다");
   s.coreSummary[2]=s.coreSummary[2].replace("본안 심리에 회부하지 않고 각하한다고 판시했다","심리에 회부하지 않았다");
   s.practicalNotes="EU 역내 투자중재에 관한 이 결정은 헌법소원을 심리에 회부하지 않은 결정으로, 청구인의 소명 부족과 권리보호이익 등 적법요건을 중심으로 이해해야 한다. 주문과 이유 93개 문단은 모두 존재한다. 공식 웹 문서 제12문단에는 선행결정의 일자 중 23일 표기가 빠져 있고, 제82·85문단 등에서는 NeuRIS와 조문·판례 인용 표기에 차이가 있다. 웹 원문은 유지하였으며 정확한 인용에는 해당 공식 자료를 대조해야 한다.";
   break;
  case "ec7e8ddc":
   s.coreSummary[0]=s.coreSummary[0].replace("위헌이라고 결정했습니다","헌법과 양립할 수 없다고 결정했습니다");
   s.practicalNotes="헌법불합치 결정된 조항의 결합 적용은 늦어도 2025년 12월 31일까지 제한된 조건에서 잠정 허용되었다. 현재 적용 법령은 후속 개정을 별도로 확인해야 한다. 판시사항·주문·이유 112개 문단을 대조했으며 관보·목록 번호와 일부 인용 표기 차이는 남아 있어 정확한 법령 인용에는 공식 자료를 함께 확인해야 한다.";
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
  assert.ok(a&&p&&v&&c&&c.classification==="text_difference_requires_review"&&c.docketExact&&c.fullSequence&&c.reasonEdits.length>0&&c.orderMatch);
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
   evidence:{scope:"official_neuris_reviewed_text_variant",apiUrl:c.apiUrl,documentNumber:c.apiDocument,fetchedAt:c.apiFetchedAt,api:{ref:apiRef,sha256:c.apiSha256,size:bytes.length},normalizedOrderSha256:c.normalizedOrderSha256,normalizedReasonsSha256:c.normalizedReasonsSha256,paragraphs:c.paras,orderMethod:c.orderMethod,headnoteMethod,variant:{disposition:"minor_text_variant",storedReasonsSha256:c.storedReasonsSha256,reasonsAt:markers.reasonsAt,footerAt:body.indexOf("European Case Law Identifier"),signatures:c.signatures,edits:c.reasonEdits.map((e:GermanRow)=>({offset:e.offset,official:e.official,stored:e.stored})),courtUrl:url,reviewedAt:"2026-12-07",note:def.note}}};
  assert.equal(target.revisedSummaryHash,sha(germanSourceFlagSummary(target)));
  await verifyGermanArchives(target,async ref=>objects.has(ref)?new Uint8Array(objects.get(ref)!).buffer:null,a,v);
  targets.push(target);console.log(JSON.stringify({id,dockets:def.dockets,paragraphs:c.paras,headnoteMethod,orderMethod:c.orderMethod,priorGeneration:previousGeneration,archives:archives.length}));
 }
 const existing=JSON.parse(await readFile("lib/ingest/germany-source-flag-summary-targets.json","utf8"));
 assert.equal(existing.auditSha256,auditSha256);assert.equal(existing.targets.length,11);assert.ok(targets.every(t=>!existing.targets.some((x:GermanRow)=>x.id===t.id)));
 await writeFile("lib/ingest/germany-source-flag-summary-targets.json",JSON.stringify({...existing,targets:[...existing.targets,...targets]},null,2)+"\n");
}
main().catch(e=>{console.error(e);process.exitCode=1});
