/** Compile pinned, independently verified source replacements. No remote writes. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SummarySchema } from "@/lib/ai/schema";
import { articleRawBlobStorageRef, encodeArticleRawText } from "@/lib/article-raw/codec";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { germanCompleteSummary } from "@/lib/ingest/germany-complete-source";
import { germanRawSnapshot,germanRowsHash,germanSnapshotTables,readGermanCompleteBody,verifyGermanArchives,type GermanTarget,type GermanRow } from "@/lib/ingest/germany-legacy-correction";
import { germanJoinedAnchors } from "@/lib/ingest/germany-joined-dockets";
import { bverfgDecisionIdentity } from "@/lib/ingest/official-source-verify";
import { createContentHash,createHash } from "@/lib/utils/hash";
import { auditTextKey,inspectCourtText,inspectOfficialSections,sha } from "./lib/germany-audit-official";
const dir=".wrangler/germany-source-completeness";
const candidates=[
 {id:"14f2992d-2b99-46b8-9067-9acb165fe56d",dockets:["2 BvR 1096/22","2 BvR 1097/22"],paragraphs:160,opinions:[33]},
 {id:"2cce580d-5c01-4d4a-bbfe-467fe33b6fe7",dockets:["2 BvE 1/22"],paragraphs:120,opinions:[]},
 {id:"982fd010-1d1a-4327-aef9-8dbe3015ef02",dockets:["2 BvE 4/23"],paragraphs:156,opinions:[]},
 {id:"df55ba31-ce5b-4fb2-8822-19cae23e27d1",dockets:["2 BvR 886/21"],paragraphs:123,opinions:[]},
];
function corrected(id:string,previous:unknown){
  const result=SummarySchema.parse(JSON.parse(String(previous)));
  delete result.aiMetadata;
  result.riskFlags=result.riskFlags.filter(f=>f!=="source_text_incomplete");
  const s=result.summary;
  switch(id.slice(0,8)){
    case "14f2992d":
      result.koreanTitle="독일 연방헌법재판소, 아동 외형 성적 인형 관련 형법 제184l조에 대한 헌법소원 기각";
      s.coreSummary=[
        "독일 연방헌법재판소 제2부는 2026년 5월 21일 헌법소원 2 BvR 1096/22와 2 BvR 1097/22를 병합하여 모두 기각했다.",
        "다수의견은 문제 된 형법 제184l조가 일반적 인격권에 중대한 제한을 가하지만, 아동의 신체적·정신적·성적 완전성 보호라는 입법 목적에 비추어 정당화될 수 있고 형벌법규 명확성 원칙에도 위배되지 않는다고 판단했다.",
        "재판부는 해당 규정의 적용이 절대적으로 보호되는 사생활의 핵심영역을 침해한다는 주장을 받아들이지 않았다. 아동 보호에 관한 입법자의 위험 예측과 비례성 판단을 검토했다.",
        "결정은 6대 2로 내려졌다. 오펜로흐(Offenloch) 재판관은 별개의견에서 개인적 사용을 위한 제조 및 소지·취득 등의 처벌이 절대적 사생활 핵심영역을 침해하는 범위에서 위헌이며, 나머지 제한도 다수의견의 논거로는 정당화되지 않는다고 보았다. 다른 근거에 의한 정당화 가능성 전부를 확정적으로 판단하지는 않았다."
      ];
      s.caseStructure="형법 제184l조에 대한 두 헌법소원을 병합한 뒤 기각한 사건이다. 다수의견의 이유 160개 문단과 오펜로흐 재판관의 별개의견 33개 문단을 구분한다.";
      s.implications="형벌법규에 의한 기본권 제한에서 아동 보호라는 목적, 위험 예측에 관한 입법자의 판단 여지, 비례성 및 명확성 원칙을 심사한 결정이다. 별개의견은 특히 사생활 핵심영역 보호의 범위와 한계에 관해 다수의견과 견해를 달리했다.";
      s.practicalNotes="헌법소원이 기각되었다는 주문과 별개의견의 위헌 견해를 구분해야 한다. 결정의 구체적 법리는 다수의견 이유와 별개의견을 각각 확인할 필요가 있다.";
      break;
    case "2cce580d":
      result.koreanTitle="독일 연방헌법재판소, 연방의회 코로나19 2G+ 조치 관련 기관쟁송 신청 배척";
      s.coreSummary=[
        "독일 연방헌법재판소 제2부는 2026년 6월 9일 연방의회 방역조치에 관한 기관쟁송 신청들을 배척하고 신청인들의 필요비용 상환 신청도 거절했다.",
        "일부 신청은 적법요건을 충족하지 못했고, 적법한 범위에서도 연방헌법재판소법 제24조 제1문에 따른 명백한 이유 없음에 해당했다(이유 제77문단).",
        "재판부는 의장의 일반처분과 연방의회 의결을 결합된 조치로 이해했다. 의원의 동등한 의정활동 참여권은 기본법 제38조 제1항 제2문에 의해 보장되지만, 구체적 방역조치의 필요성과 비례성을 검토한 결과 적법한 신청 역시 이유가 없다고 판단했다.",
        "추모식 참석 제한에 관해서도 그 행사 자체를 개최할 목적과 당시 방역 여건, 배제된 의원들의 참여권을 형량하여 정당화된다고 판단했다(제113~119문단)."
      ];
      s.caseStructure="연방의회 의원 및 교섭단체가 의장과 연방의회를 상대로 제기한 기관쟁송이다. 일부 신청은 부적법하고 나머지는 명백히 이유 없다는 판단에 따라 모든 신청이 배척되었다.";
      s.implications="의회 방역조치의 기관쟁송 대상성 및 신청적격과, 의원의 동등한 참여권 제한이 정당화될 수 있는 조건을 구별하여 심사한 사례다.";
      s.practicalNotes="주문에서 모든 신청과 필요비용 상환 신청을 배척했다. 구체적 적법·본안 판단은 이유 제36~120문단을 구분하여 확인해야 한다.";
      break;
    case "982fd010":
      result.koreanTitle="독일 연방헌법재판소, 건물에너지법 개정절차 관련 기관쟁송 각하";
      s.coreSummary[0]="독일 연방헌법재판소 제2부는 2026년 7월 23일 건물에너지법 개정 절차에 관한 기관쟁송 신청들을 부적법 각하했다.";
      s.coreSummary[3]="재판부는 청구인이 기본법 제38조 제1항 제2문의 의회 의사형성 참여권 침해 가능성을 구체적으로 소명하지 못해 연방헌법재판소법 제64조 제1항의 신청적격을 충족하지 못했다고 판단했다(제83문단).";
      s.caseStructure+=" 연방헌법재판소는 신청적격의 소명이 부족하다고 보아 부적법 각하했다.";
      s.implications="재판부는 의회 의사형성에 실질적으로 참여할 권리와 절차적 시간의 중요성을 설명했다. 다만 이 사건 주문은 신청적격 소명 부족에 따른 절차적 각하이며, 법률의 실체적 합헌성을 확정한 판단이 아니다.";
      s.practicalNotes="의원이 기관쟁송을 제기할 때는 의사형성 참여권 침해 가능성을 구체적인 사실관계와 함께 소명해야 한다.";
      break;
    case "df55ba31":
      result.koreanTitle="독일 연방헌법재판소, 지분 양도소득 과세 및 신뢰보호 관련 헌법소원 심리 불수리";
      s.coreSummary[0]="독일 연방헌법재판소는 2026년 7월 2일 지분 양도소득 과세에 대한 헌법소원을 심리에 회부하지 않았다.";
      s.coreSummary[1]="청구는 적법했으나 기본권 침해가 인정되지 않아 이유가 없고 성공 가능성이 없다고 보았다(이유 제66문단).";
      s.coreSummary[2]="재판소는 양도 시점 세법을 적용한 이 사건에서 과거의 미실현 가치 증가분에 대한 세제 혜택이 계속될 것이라는 보호할 만한 신뢰가 존재하지 않아 부진정소급효가 정당화된다고 판단했다.";
      s.caseStructure+=" 연방헌법재판소는 헌법소원을 심리 대상으로 채택하지 않았다.";
      s.implications="이 사건 지분의 미실현 가치 증가분에 대한 신뢰보호 및 부진정소급효를 판단한 사례다. 구체적 보호가치 있는 신뢰와 비례성 판단에 따라 결론이 달라질 수 있다.";
      s.practicalNotes="심리 불수리의 주문과 이유에서 이루어진 신뢰보호 판단을 구별한다. 다른 자산·과세연도에도 같은 결론이 자동으로 적용되는 것은 아니다.";
      break;
    default: throw Error("not_allowlisted");
  }
  return SummarySchema.parse(result);
}
async function main(){
 const {rows,auditSha256}=JSON.parse(await readFile(join(dir,"replacement","rows.json"),"utf8")) as {rows:Record<string,GermanRow[]>;auditSha256:string};
 const current=JSON.parse(await readFile(join(dir,"current-snapshots.json"),"utf8"));
 assert.equal(auditSha256,current.auditSha256);
 const output:GermanTarget[]=[];
 for(const item of candidates){
  const {id,dockets,paragraphs,opinions}=item;
  const snap=Object.fromEntries(Object.entries(germanSnapshotTables).map(([key,[,column]])=>[key,rows[key].filter(r=>r[column]===(key==="sourcePolicy"?"de-bverfg":id))]));
  const [a]=snap.article,[p]=snap.publication,v=snap.version.find(r=>r.id===p.version_id)!;
  for(const k of ["catalog","generation","generationHead","neuris","release","sourcePolicy","identifiers"])assert.equal(snap[k].length,0,k);
  assert.equal(a.cleaned_text,v.cleaned_text);assert.equal(a.summary_json,v.summary_json);
  assert.equal(a.raw_text_storage_ref,v.raw_text_storage_ref);assert.equal(a.raw_text_blob_hash,v.raw_text_blob_hash);
  const date=String(v.original_published_at).slice(0,10),url=String(a.canonical_url),identity=bverfgDecisionIdentity(url);
  assert.ok(identity);assert.equal(identity.publishedAt.slice(0,10),date);
  const html=await readFile(join(dir,"official",id+".html"),"utf8"),text=await readFile(join(dir,"official",id+".txt"),"utf8");
  const proof=JSON.parse(await readFile(join(dir,"official",id+".proof.json"),"utf8"));
  assert.equal(proof.status,"identity_verified");assert.equal(proof.storedReasonsExact,true);
  assert.equal(proof.sha256,sha(html));assert.equal(proof.officialTextSha256,sha(text));assert.equal(proof.bodySha256,sha(String(v.cleaned_text)));
  assert.equal(proof.summarySha256,sha(String(v.summary_json)));assert.equal(proof.versionId,v.id);
  assert.ok(proof.spacingMs>=30000&&/^[a-f0-9]{64}$/u.test(proof.robotsSha256));
  const official=inspectCourtText(text),sections=inspectOfficialSections(html);
  assert.equal(official.ecli,identity.ecli.toLowerCase());assert.equal(official.sequentialParagraphs,paragraphs);
  assert.equal(sections.reasonAnchors,paragraphs);assert.deepEqual(sections.opinionAnchors,opinions);
  assert.deepEqual(official.headerDockets,dockets.map(d=>d.replaceAll(" ","").toLowerCase()).sort());
  // Retain Leitsätze if present, the entire decision and official citation footer.
  const start=text.search(/^[ \t]*(?:Leits(?:atz|ätze)\b|BUNDESVERFASSUNGSGERICHT[\s\u00a0]*$)/mu);
  const footer="https://www.bverfg.de/e/"+identity.ecli.split(":").at(-1)!.replace(".","_");
  const end=text.lastIndexOf(footer);
  assert.ok(start>=0&&end>start&&!text.slice(end+footer.length).trim(),"official decision bounds");
  const body=String(a.original_title)+"\n\n"+text.slice(start,end+footer.length).split("\n").map(l=>l.trim()).join("\n").replace(/\n{3,}/gu,"\n\n").trim();
  const markers=inspectCourtText(body);
  assert.equal(markers.decisionHash,official.decisionHash);assert.equal(markers.orderHash,sections.orderHash);
  assert.equal(markers.ecli,identity.ecli.toLowerCase());assert.deepEqual(markers.headerDockets,official.headerDockets);
  assert.equal(markers.dissentAt.length,opinions.length);
  const anchors=germanJoinedAnchors(body);
  if(dockets.length>1){assert.ok(anchors,"joined header parsing");assert.equal(anchors.date,date);assert.deepEqual(anchors.dockets,dockets);}
  const oldHash=String(v.raw_text_blob_hash),oldBytes=await readFile(join(dir,"replacement",oldHash+".json"));
  assert.equal(sha(oldBytes),oldHash);assert.equal(JSON.parse(oldBytes.toString("utf8")),v.cleaned_text);
  const raw=encodeArticleRawText(body);
  const replacement={raw:{ref:articleRawBlobStorageRef("de-bverfg",raw.sha256),sha256:raw.sha256,size:raw.size,textSha256:sha(body)},
    html:{ref:"stages/bverfg-complete-source-v1/html/"+proof.sha256+".html",sha256:proof.sha256,size:proof.bytes},
    capturedAt:proof.fetchedAt,contentHash:createContentHash(body)!,textPrefixHash:createHash(body.slice(0,1500),16),
    titleDateHash:createHash(String(a.original_title)+"|"+identity.publishedAt,16),summary:corrected(id,v.summary_json)};
  const target:GermanTarget={id,kind:"complete",versionId:String(v.id),publicationId:String(p.id),versionRevision:Number(v.revision),publicationRevision:Number(p.revision),
    previousDate:date,date,url,ecli:identity.ecli,title:String(a.original_title),dockets,slug:String(a.slug),coreHash:String(a.content_hash),
    coreRawHash:await sha256Canonical(germanRawSnapshot(a)),coreBodyHash:sha(String(a.cleaned_text)),previousBodyHash:sha(String(v.cleaned_text)),
    previousSummaryHash:sha(String(v.summary_json)),revisedSummaryHash:sha(germanCompleteSummary(replacement)),
    history:Object.fromEntries(await Promise.all(snap.version.map(async row=>[String(row.id),await sha256Canonical(row)]))),
    snapshots:Object.fromEntries(await Promise.all(Object.entries(snap).map(async([k,v])=>[k,await germanRowsHash(v)]))),
    archives:[{role:"public",ref:String(v.raw_text_storage_ref),sha256:oldHash,size:oldBytes.length,textSha256:sha(String(v.cleaned_text))}],replacement,
    evidence:{sourceCompletenessAudit:true,independentOfficial:{url:proof.url,robotsSha256:proof.robotsSha256,spacingMs:proof.spacingMs,fetchedAt:proof.fetchedAt,markers,sections},archivedReasons:{paragraphs,normalization:"NFC and whitespace",exact:true,textSha256:sha(auditTextKey(String(v.cleaned_text)))}}};
  const buffer=(b:Buffer)=>new Uint8Array(b).buffer;
  await verifyGermanArchives(target,async()=>buffer(oldBytes),a,v);
  assert.equal(await readGermanCompleteBody(replacement,async ref=>buffer(ref===replacement.raw.ref?Buffer.from(raw.bytes):Buffer.from(html))),body);
  await writeFile(join(dir,"replacement",raw.sha256+".json"),raw.bytes);
  await writeFile(join(dir,"replacement",id+".html"),html);
  output.push(target); console.log(JSON.stringify({id,dockets,paragraphs,opinions,oldChars:String(v.cleaned_text).length,newChars:body.length,revision:target.versionRevision,rawHash:raw.sha256}));
 }
 const prior=JSON.parse(await readFile("lib/ingest/germany-complete-source-targets.json","utf8"));
 assert.equal(prior.auditSha256,auditSha256);
 assert.ok(output.every(t=>!prior.targets.some((x:GermanTarget)=>x.id===t.id)));
 await writeFile(join(dir,"replacement","manifest.json"),JSON.stringify({auditHead:prior.auditHead,auditSha256,targets:[...prior.targets,...output]},null,2)+"\n");
}
main().catch(e=>{console.error(e);process.exitCode=1});
