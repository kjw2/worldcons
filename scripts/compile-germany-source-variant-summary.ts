/** Compile five reviewed text variants. Preserve all immutable bodies and earlier manifest entries. */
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
const dir=".wrangler/germany-source-variant-summary";
const evidence=".wrangler/germany-source-completeness/neuris-review";
const defs=[
  {
    "id": "4496093c-68d4-435f-a8e8-85dfaa28ef1b",
    "dockets": [
      "2 BvR 829/21"
    ],
    "note": "Rn. 8 punctuation: court website retains comma; no omitted paragraph."
  },
  {
    "id": "670d6407-02cf-4aa4-b5d3-2fd39dffc544",
    "dockets": [
      "1 BvR 1541/20"
    ],
    "note": "Rn. 125 court website uses Musterweiterbildungsordnung; NeuRIS uses Musterweiterbildungsverordnung. Same context; preserve published spelling."
  },
  {
    "id": "8552cb50-aa6f-4a8f-899a-7a92ae03a161",
    "dockets": [
      "2 BvR 294/22"
    ],
    "note": "Citation abbreviation vgl. is present only in NeuRIS; the cited decision and context are unchanged."
  },
  {
    "id": "a1d65eb1-960d-4289-9b5b-efe8467f191d",
    "dockets": [
      "2 BvL 9/14",
      "2 BvL 10/14",
      "2 BvL 13/14",
      "2 BvL 14/14"
    ],
    "note": "Two intraword hyphenation differences only. Preserve court rendering."
  },
  {
    "id": "bd30fb13-7825-4335-9181-a0fdcf976653",
    "dockets": [
      "1 BvR 2133/22"
    ],
    "note": "Court web Rn. 188 lacks nicht.; NeuRIS includes nicht.; court Rn. 183, 236 and operative item 2 establish incompatibility. Five section-sign differences also pinned. Retain warning; no authoritative PDF byte verification."
  }
];
const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"").replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
function headnotes(id:string,body:string,api:unknown){
 if(api==null||api===""){assert.ok(!/^[ \t]*Leitsätze?\b/mu.test(body));return "not_present" as const;}
 assert.equal(typeof api,"string");
 const start=body.indexOf("Leitsätze"),stop=body.indexOf("BUNDESVERFASSUNGSGERICHT",start);
 assert.ok(start>=0&&stop>start);
 const lines=body.slice(start,stop).split(/\r?\n/u).map(s=>s.trim()).filter(Boolean);
 let blocks:string[],format:(b:string,i:number)=>string,pins:string[];
 if(id.startsWith("670d6407")){
  const at=lines.findIndex(s=>s.startsWith("Aus Art. 3 Abs. 3 Satz 2 GG"));assert.ok(at>=0);
  blocks=lines.slice(at);pins=["93 96","97","109","99 126 130"];
  const labels=["1. ","2. ","","3. "];format=(b,i)=>labels[i]+b+" "+pins[i];
 }else if(id.startsWith("bd30fb13")){
  const at=lines.findIndex(s=>s.startsWith("1. Das Eingriffsgewicht"));assert.ok(at>=0);
  blocks=lines.slice(at);pins=["127 129","130","130","201 206","203","205","208"];
  const labels=["1. ","a) ","b) ","2. ","a) ","b) ","c) "];
  format=(b,i)=>labels[i]+b.replace(/^(?:[12]\.|[abc]\))\s*/u,"")+" "+pins[i];
 }else throw Error("unexpected_headnote");
 assert.equal(blocks.length,pins.length);
 assert.equal(compact(blocks.map(format).join(" ")),compact(String(api)),"headnotes differ");
 return id.startsWith("bd30fb13")?"reviewed_label_variants" as const:"exact_with_api_pinpoints" as const;
}
function revised(id:string,previous:unknown){
 const r=SummarySchema.parse(JSON.parse(String(previous)));delete r.aiMetadata;
 assert.ok(r.riskFlags.includes("source_text_incomplete"));
 if(!id.startsWith("bd30fb13"))r.riskFlags=r.riskFlags.filter(f=>f!=="source_text_incomplete");
 const s=r.summary;
 switch(id.slice(0,8)){
  case "4496093c":
   s.practicalNotes="감정 거부만으로 수용 연장이 정당화되는 것은 아니다. 법원은 기록 감정 등 이용 가능한 자료를 토대로 독자적으로 구체적인 위험성과 비례성을 심사해야 하며, 장기 수용에 따라 커지는 신체의 자유의 무게를 고려하여 필요한 수용 완화 조치를 적극적으로 확보해야 한다. 제8문단의 쉼표 표기가 공식 웹 문서와 NeuRIS에서 다르지만 주문과 이유 전체의 누락은 확인되지 않았다.";
   break;
  case "670d6407":
   s.caseStructure=s.caseStructure.replace("기각(각하)하였습니다","각하하였습니다");
   s.practicalNotes="입법자는 장애를 이유로 한 직접·간접적 불이익을 실효적으로 방지할 적절한 조치를 지체 없이 마련해야 한다. 이 결정은 구체적 입법 방식에 관하여 입법자의 형성 재량을 인정한다. 제125문단의 의사 연수규정 명칭 표기가 공식 웹 문서와 NeuRIS에서 다르지만 나머지 이유와 주문은 일치한다.";
   break;
  case "8552cb50":
   s.caseStructure=s.caseStructure.replace("제2수부 제2재판부","제2재판부 제2지정재판부");
   s.practicalNotes="형사합의 관련 논의의 경위 및 중요 사항을 공개하는 의무는 공정한 재판의 실효적 보장에 기여한다. 구체적 절차 위반의 효과는 사건별로 판단해야 한다. 공식 자료 간 인용 약어 차이 외에 주문과 70개 이유 문단의 누락은 확인되지 않았다.";
   break;
  case "a1d65eb1":
   s.practicalNotes="문제 된 소득세법 제62조 제2항 제3호 나목의 구법 조항은 기본법 제3조 제1항과 양립할 수 없어 무효로 선언되었다. 구체적인 수급권은 적용 시기의 법령과 개별 요건을 확인해야 한다. 공식 자료 간 두 곳의 단어 연결 하이픈 차이 외에 주문과 116개 이유 문단은 일치한다.";
   break;
  case "bd30fb13":
   s.coreSummary[2]="정보전송의 전제가 되는 특히 중대한 범죄는 법정형 등 객관적인 형벌법규상의 요소에 의해 정해져야 한다. 최고형이 5년을 초과하는 자유형인 경우에는 특별한 중대성이 인정되고, 최고형 5년 이상인 범죄도 보호법익 및 범행 방식·결과 등을 종합하여 예외적으로 특히 중대한 범죄로 분류될 수 있다(판시사항 제2항 및 이유 제203·205문단).";
   s.practicalNotes="재판소는 헌법불합치 조항의 잠정 적용을 최장 2025년 12월 31일까지 허용했다. 현재 법령의 적용은 후속 개정 여부를 별도로 확인해야 한다. 원문 주의: 재판소 웹 문서 제188문단은 부정어(nicht)가 빠진 형태이고 NeuRIS는 이를 포함한다. 주문 제2항 및 제183·236문단에 따르면 제12조 제1항 제1문은 헌법불합치이며, 웹 원문의 문구를 임의 수정하지 않았다. 공식 PDF의 해당 문구는 독립적으로 확인되지 않아 원문 불완전 경고를 유지한다.";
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
   evidence:{scope:"official_neuris_reviewed_text_variant",apiUrl:c.apiUrl,documentNumber:c.apiDocument,fetchedAt:c.apiFetchedAt,api:{ref:apiRef,sha256:c.apiSha256,size:bytes.length},normalizedOrderSha256:c.normalizedOrderSha256,normalizedReasonsSha256:c.normalizedReasonsSha256,paragraphs:c.paras,orderMethod:c.orderMethod,headnoteMethod,variant:{disposition:id.startsWith("bd30fb13")?"material_difference_warning":"minor_text_variant",storedReasonsSha256:c.storedReasonsSha256,reasonsAt:markers.reasonsAt,footerAt:body.indexOf("European Case Law Identifier"),signatures:c.signatures,edits:c.reasonEdits.map((e:GermanRow)=>({offset:e.offset,official:e.official,stored:e.stored})),courtUrl:url,reviewedAt:"2026-12-07",note:def.note}}};
  assert.equal(target.revisedSummaryHash,sha(germanSourceFlagSummary(target)));
  await verifyGermanArchives(target,async ref=>objects.has(ref)?new Uint8Array(objects.get(ref)!).buffer:null,a,v);
  targets.push(target);console.log(JSON.stringify({id,dockets:def.dockets,paragraphs:c.paras,headnoteMethod,orderMethod:c.orderMethod,priorGeneration:previousGeneration,archives:archives.length}));
 }
 const existing=JSON.parse(await readFile("lib/ingest/germany-source-flag-summary-targets.json","utf8"));
 assert.equal(existing.auditSha256,auditSha256);assert.equal(existing.targets.length,6);assert.ok(targets.every(t=>!existing.targets.some((x:GermanRow)=>x.id===t.id)));
 await writeFile("lib/ingest/germany-source-flag-summary-targets.json",JSON.stringify({...existing,targets:[...existing.targets,...targets]},null,2)+"\n");
}
main().catch(e=>{console.error(e);process.exitCode=1});
