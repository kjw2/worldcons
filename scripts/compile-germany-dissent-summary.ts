/** Build the fixed summary-only corrections from four pinned snapshots.
 * The official search excerpts corroborate the editorial content; full HTML
 * downloads failed at robots.txt. Do not claim an independent full-byte match.
 */
import assert from "node:assert/strict";
import { readFile,writeFile } from "node:fs/promises";
import { SummarySchema } from "@/lib/ai/schema";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { germanSnapshotTables,germanRawSnapshot,germanRowsHash,type GermanRow,type GermanDissentSummaryTarget } from "@/lib/ingest/germany-legacy-correction";
import { germanDissentSummary,germanDissentSection } from "@/lib/ingest/germany-dissent-summary";
import { joinedHistoryTables } from "@/lib/cloudflare/core-write/germany-legacy-correction";
import { bverfgDecisionIdentity } from "@/lib/ingest/official-source-verify";
import { inspectCourtText,sha } from "./lib/germany-audit-official";

const dir=".wrangler/germany-dissent-summary";
const defs=[
 {id:"12f76f0a-2008-4a05-ae58-7109596dff0d",dockets:["2 BvR 547/21","2 BvR 798/21"],paragraphs:43,signatures:["Müller"],anchors:["separate opinion Rn. 1–2: independent ultra-vires review and CJEU reference","majority Rn. 236–238: no reference, 6:1"]},
 {id:"511d48dc-c858-4d27-a4ca-f9ed19a4ff14",dockets:["1 BvR 1109/21","1 BvR 1422/23"],paragraphs:11,signatures:["Wolff"],anchors:["operative items 1–3: partial success, remaining complaints inadmissible","separate opinion Rn. 1: concurs in arbitrariness standard, disagrees with direct fundamental-rights binding"]},
 {id:"83daa0e4-f5f1-4ca8-842d-64afb5c966c7",dockets:["2 BvE 4/20","2 BvE 5/20"],paragraphs:24,signatures:["Wallrabenstein"],anchors:["majority Rn. 190: 5:3","separate opinion Rn. 1–8: no constitutional violation; disputes neutrality control over content"]},
 {id:"eab107bc-235b-4df9-852c-91d7b6b7c4de",dockets:["2 BvR 900/22"],paragraphs:38,signatures:["Müller","Langenfeld"],anchors:["official headnotes: majority treats finality as prioritised against material justice","separate opinion Rn. 1: balancing permissible in principle; concrete proportionality/clarity open; genuine retroactivity prohibited"]},
];
function revised(id:string,value:unknown){
 const r=SummarySchema.parse(JSON.parse(String(value)));
 delete r.aiMetadata;
 const s=r.summary;
 switch(id.slice(0,8)){
  case "12f76f0a":
   s.coreSummary[1]="다수의견은 2020년 EU 자체재원결정이 적어도 명백하게 통합 프로그램을 일탈한 권한유월 행위에 해당하거나 독일 기본법의 헌법적 정체성을 침해한다고 볼 수 없다고 판단했다.";
   s.coreSummary.push("별개의견: 뮐러(Müller) 재판관은 다수의견에 반대했다. EU 차입 권한에 관한 중대한 의문을 제기하면서도 다수의견이 권한 위반 여부에 대한 독자적인 판단과 유럽연합사법재판소에 대한 선결재판 회부를 하지 않은 점을 비판했다. 이러한 접근은 기본법 제38조 제1항 제1문에 따른 민주적 자기결정권의 실효적 보호와 권한유월 통제를 약화시킨다고 보았다(별개의견 제1~2, 42~43문단).");
   s.implications="이 판결은 NGEU에 관한 한시적·목적 특정·규모 제한 차입 조치를 대상으로 한 권한유월 및 헌법정체성 심사의 결론이다. EU의 일반적 차입 권한이나 모든 미래 재정통합 조치의 적법성을 확정한 것은 아니다. 별개의견은 사법재판소와의 대화 및 실질적인 권한 통제를 강조했다.";
   break;
  case "511d48dc":
   s.coreSummary.push("별개의견: 볼프(Wolff) 재판관은 이 사건 단체협약 규정을 자의금지 기준으로 심사한다는 결론과 연방노동법원 판결의 위헌 판단에는 동의했다. 그러나 단체협약 당사자가 기본권에 직접 구속된다는 다수의견의 논거에는 반대하고, 사인 간 기본권의 간접적 제3자효를 통해 자의금지 심사를 정당화해야 한다고 보았다(별개의견 제1~11문단).");
   s.caseStructure="독일 연방헌법재판소 제1재판부는 2024년 12월 11일 두 사용자 회사의 헌법소원을 인용하여 연방노동법원 판결을 취소·환송했다. 각 사건의 나머지 청구인들이 제기한 헌법소원은 부적법 각하했고, 인용된 두 청구인의 필요비용 상환을 명했다.";
   break;
  case "83daa0e4":
   s.coreSummary.push("별개의견: 발라벤슈타인(Wallrabenstein) 재판관은 당시 연방총리의 발언에 헌법 위반이 없다고 보았다. 정치적 질문에 대한 발언 내용 자체를 헌법재판소가 중립성 기준으로 통제하는 데 반대했고, 공직자와 당 정치인의 역할을 구별하는 다수의견의 기준을 비판했다. 정부의 경제적 자원 사용 제한과 직위의 권위 이용에 따른 발언 내용 제한을 동일시해서는 안 된다고 주장했다(별개의견 제1~8, 22~24문단).");
   s.implications+=" 위 결론은 5대 3으로 내려졌고, 별개의견은 정치적 의사형성 과정에서 정부 구성원의 발언 자유와 중립성 심사의 한계를 다르게 파악했다.";
   break;
  case "eab107bc":
   s.coreSummary[2]="다수의견은 기본법 제103조 제3항이 실체적 정의보다 법적 안정성을 우선하는 결단을 포함하므로, 새로운 사실이나 증거를 이유로 한 불이익 재심에 관하여 다른 헌법적 법익과 형량하여 그 금지를 완화할 입법 재량이 없다고 보았다.";
   s.coreSummary.push("별개의견: 뮐러(Müller)·랑엔펠트(Langenfeld) 재판관은 일사부재리 원칙이 다른 헌법적 법익과의 형량을 원칙적으로 배제하지는 않으며, 극히 중대한 범죄에 대한 국가의 형벌청구권이 엄격한 요건 아래 예외적으로 우선할 수 있다고 보았다. 다만 신설 규정의 구체적 비례성과 명확성은 추가 심사가 필요하다고 유보했고, 이미 확정된 무죄판결에 적용하는 것은 진정소급효 금지에 위반된다는 결론에는 동의했다(별개의견 제1, 4~5, 38문단).");
   s.practicalNotes="다수의견이 이 사건에서 신설된 형사소송법 제362조 제5호를 위헌·무효라고 판단했다는 점과, 별개의견이 예외적인 재심사유의 장래 입법 가능성을 인정하되 소급 적용에는 반대했다는 점을 구분해야 한다.";
   break;
  default:throw Error("not_allowlisted");
 }
 return SummarySchema.parse(r);
}
async function main(){
 const capture=JSON.parse(await readFile(dir+"/rows.json","utf8")) as {rows:Record<string,GermanRow[]>;auditSha256:string;reads:number};
 const {rows,auditSha256}=capture;const targets:GermanDissentSummaryTarget[]=[];
 for(const def of defs){
  const id=def.id; const a=rows.article.find(r=>r.id===id)!,p=rows.publication.find(r=>r.article_id===id)!,v=rows.version.find(r=>r.id===p.version_id)!;
  assert.ok(a&&p&&v);
  const previousGeneration=rows.generationHead.find(r=>r.article_id===id)?.generation_id??null;
  const snap=Object.fromEntries(Object.entries({...germanSnapshotTables,...joinedHistoryTables,approval:["e2e_approval_evidence_v1","article_id"],publicationHistory:["article_publication_history_p3","article_id"]}).map(([key,[,column]])=>[
   key,rows[key].filter(r=>r[column]===(key==="sourcePolicy"?"de-bverfg":Object.hasOwn(joinedHistoryTables,key)?previousGeneration:id))]));
  assert.equal(a.cleaned_text,v.cleaned_text);assert.equal(a.summary_json,v.summary_json);assert.equal(a.korean_title,v.korean_title);
  assert.equal(await sha256Canonical(germanRawSnapshot(a)),await sha256Canonical(germanRawSnapshot(v)));
  assert.equal(v.raw_text_storage_ref,null);assert.equal(a.raw_text,null);assert.equal(v.raw_text,null);
  assert.equal(v.version_role,null);assert.equal(snap.catalog.length,1);assert.equal(snap.catalog[0].state,"withdrawn");
  const anchor=snap.version.find(r=>r.id===snap.catalog[0].source_anchor_version_id)!;
  assert.equal(anchor.version_role,"authoritative_source");assert.equal(anchor.cleaned_text,v.cleaned_text);
  assert.equal(snap.neuris.length,0);assert.equal(snap.release.length,0);assert.equal(snap.sourcePolicy.length,0);
  assert.equal(snap.generation.length,previousGeneration?1:0);
  if(previousGeneration){assert.equal(snap.progress[0].state,"completed_verified");assert.equal(snap.outbox[0].status,"verified");assert.equal(snap.verification[0].result,"completed_verified");}
  const body=String(v.cleaned_text),markers=inspectCourtText(body);
  assert.equal(markers.dissentAt.length,1);
  const offset=markers.dissentAt[0],end=body.indexOf("European Case Law Identifier",offset);
  const opinion=germanDissentSection(body,offset,end)!;
  assert.ok(opinion);assert.equal(opinion.paragraphs,def.paragraphs);assert.deepEqual(opinion.lines.slice(-def.signatures.length),def.signatures);
  const url=String(a.canonical_url),identity=bverfgDecisionIdentity(url)!;
  assert.ok(identity);const date=String(v.original_published_at).slice(0,10);
  assert.equal(identity.publishedAt.slice(0,10),date);assert.equal(markers.ecli,identity.ecli.toLowerCase());
  const summary=revised(id,v.summary_json);
  const target:GermanDissentSummaryTarget={id,kind:"dissent-summary",versionId:String(v.id),publicationId:String(p.id),
   versionRevision:Number(v.revision),publicationRevision:Number(p.revision),previousDate:date,date,url,ecli:identity.ecli,
   title:String(a.original_title),dockets:def.dockets,slug:String(a.slug),coreHash:a.content_hash===null?null:String(a.content_hash),
   coreRawHash:await sha256Canonical(germanRawSnapshot(a)),coreBodyHash:sha(body),previousBodyHash:sha(body),
   previousSummaryHash:sha(String(v.summary_json)),revisedSummaryHash:sha(JSON.stringify(summary)),priorGenerationId:previousGeneration as string|null,summary,
   coreMetadataHash:await sha256Canonical(JSON.parse(String(a.source_metadata))),
   history:Object.fromEntries(await Promise.all(snap.version.map(async r=>[String(r.id),await sha256Canonical(r)]))),
   snapshots:Object.fromEntries(await Promise.all(Object.entries(snap).map(async([k,r])=>[k,await germanRowsHash(r)]))),
   archives:[],evidence:{scope:"immutable_signed_opinion_official_excerpt_review",officialUrl:url,officialReviewDate:"2026-12-07",
    directDownloadError:"robots_fetch_ECONNRESET",officialAnchors:def.anchors,offset,end,heading:opinion.heading,paragraphs:opinion.paragraphs,
    opinionSha256:sha(opinion.text),signatures:def.signatures}};
  assert.equal(target.revisedSummaryHash,sha(germanDissentSummary(target)));
  targets.push(target);console.log(JSON.stringify({id,dockets:def.dockets,paragraphs:opinion.paragraphs,priorGeneration:previousGeneration,oldSummary:target.previousSummaryHash,newSummary:target.revisedSummaryHash}));
 }
 await writeFile("lib/ingest/germany-dissent-summary-targets.json",JSON.stringify({auditHead:"18e618c58883cc9730eac142d55060d65e58a496",auditSha256,targets},null,2)+"\n");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
