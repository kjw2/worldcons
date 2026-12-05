import { SummarySchema, applicableSummaryRiskFlags } from "@/lib/ai/schema";
import { auditLegalEvidence } from "@/lib/ai/legal-evidence-audit";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { verifyBverfgOfficialText, isOfficialHost } from "./official-source-verify";

export const NEURIS_DISSENT_SUPPLEMENT_POLICY="worldcons.neuris-dissent-supplement.v1";
export const NEURIS_DISSENT_TARGET={
  articleId:"efc69a14-641f-4475-8a64-89eb16ea16d4",
  versionId:"4ebf133a-4bba-5a3e-ab91-c8f97dcf75df",
  versionHash:"ca249adab3701a4199ec3e8c6c3c18234560313f86403218d415ef37f83b31bf",
  generationId:"8c85e5958b52c708c5d3d01aa3c58e6d1b39c3a6644ef555790a45f2a4a5ae46",
  normalizeJobId:"30bb3176-e048-4d50-bdba-830187d50169",
  websiteJobId:"d90be343-5772-4909-865b-eacd8449ecf8",
  apiUrl:"https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE467392601",
  officialUrl:"https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/12/es20261202_2bve001525.html?nn=68112",
  ecli:"ecli:de:bverfg:2026:es20261202.2bve001525",
  date:"2026-12-02T00:00:00.000Z",docket:"2 BvE 15/25",
  oldBodyHash:"797822c89770fd1f9eb910627a8473c2d17cab87185b08d27d67764b571a6646",
  oldSummaryHash:"4ad1f4e464f810d9dbf9449a873355db2712ae030feec5199820590521c95bfe",
  officialBodyHash:"a8264a2febcf47a20d6a61a6b858ec845978252ade419e2c3e4d0344801e1fc5",
  archiveHash:"006b75e916c46b746f6b7f8caa1bc11e9fe8fc5ec805f3dd7b8682d5bdbeee4f",
  archiveRef:"stages/ingest-crawl/de-bverfg/006b75e916c46b746f6b7f8caa1bc11e9fe8fc5ec805f3dd7b8682d5bdbeee4f.json",
  archiveFetchedAt:"2026-12-04T22:45:12.303Z",
  dissentHash:"85bcd0fe92183117617371570b2d069c6eb762219c560b3f01e598fcbd98c6ce",
  dissentChars:13162,
  apiHeading:'Abweichende Meinung der Richterin Wallrabenstein zum Urteil des Zweiten Senats vom 2. Dezember 2026 - 2 BvE 15/25 "Stoffstrombilanzverordnung" -',
} as const;
const T=NEURIS_DISSENT_TARGET;
type Row=Record<string,unknown>;
export function supplementObject(v:unknown):Row{
  if(typeof v==="string")try{return supplementObject(JSON.parse(v));}catch{return {};}
  return v&&typeof v==="object"&&!Array.isArray(v)?v as Row:{};
}
export async function supplementSha(s:string){
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))].map(x=>x.toString(16).padStart(2,"0")).join("");
}
const compact=(s:string)=>s.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/gu,"-")
 .replace(/[\u201c\u201d\u201e\u00ab\u00bb]/gu,'"').replace(/[\u2018\u2019]/gu,"'").replace(/\s+/gu,"");
export function dissentSupplementProof(){
  return {policy:NEURIS_DISSENT_SUPPLEMENT_POLICY,articleId:T.articleId,previousVersionId:T.versionId,
    previousVersionHash:T.versionHash,previousGenerationId:T.generationId,apiBodyHash:T.oldBodyHash,oldSummaryHash:T.oldSummaryHash,
    officialUrl:T.officialUrl,ecli:T.ecli,decisionDate:T.date,archiveRef:T.archiveRef,archiveFetchedAt:T.archiveFetchedAt,
    officialBodyHash:T.officialBodyHash,dissentHash:T.dissentHash,dissentChars:T.dissentChars,dissentParagraphs:17,
    sourceStrategy:"api-original-plus-official-court-dissent",humanApproval:false,legalAccuracyVerified:false};
}
export async function extractVerifiedDissentAppendix(officialText:string) {
  if(await supplementSha(officialText)!==T.officialBodyHash||!isOfficialHost("de-bverfg",T.officialUrl)||
    verifyBverfgOfficialText(officialText,T.officialUrl,T.officialUrl)?.ecli.toLowerCase()!==T.ecli)
    throw Error("neuris_supplement.official_identity");
  const ls=officialText.split(/\r?\n/u).map(x=>x.trim()).filter(Boolean);
  const reasonStart=ls.findIndex(x=>/^G\s*r\s*ü\s*n\s*d\s*e\s*:\s*$/iu.test(x));
  const index=ls.findIndex(x=>/^Abweichende Meinung der Richterin Wallrabenstein/u.test(x));
  const end=ls.findIndex(x=>x==="European Case Law Identifier (ECLI):");
  if(reasonStart<1||index<=reasonStart||end<=index+3||ls[end+1]?.toLowerCase()!==T.ecli||
    compact(ls.slice(index,index+3).join(" "))!==compact(T.apiHeading)||
    !compact(ls.slice(0,reasonStart).join(" ")).endsWith(compact("1. Der Antrag wird verworfen. 2. Der Antrag auf Erlass einer einstweiligen Anordnung wird damit gegenstandslos.")))
    throw Error("neuris_supplement.official_sections");
  const paragraphs=ls.slice(index+3,end),seq=paragraphs.filter(x=>/^\d+$/.test(x));
  const dissent=paragraphs.join("\n");
  if(seq.length!==17||!seq.every((x,i)=>Number(x)===i+1)||paragraphs.at(-1)!=="Wallrabenstein"||
    dissent.length!==T.dissentChars||await supplementSha(dissent)!==T.dissentHash||
    !dissent.includes("Die vorliegende Organklage halte ich daher für begründet")||
    !dissent.includes("Sie verletzt das Recht des Bundestages, zur Verordnungsgebung vorab zu ermächtigen."))
    throw Error("neuris_supplement.incomplete_dissent");
  return dissent;
}
export async function verifyOriginalNeurisDissentVersion(old:Row){
  const meta=supplementObject(old.source_metadata),collection=supplementObject(meta.collection);
  if(old.id!==T.versionId||old.article_id!==T.articleId||old.content_hash!==T.versionHash||
    Number(old.revision)!==1||old.source_key!=="de-bverfg"||old.canonical_url!==T.apiUrl||
    old.original_published_at!==T.date||old.original_title!==T.docket||old.version_role!=null||
    collection.strategy!=="official-neuris-api"||collection.publishable!==true||collection.sourceTextAvailable!==true||
    collection.sourceUrlVerified!==true||collection.robotsDisallowed===true||
    typeof old.cleaned_text!=="string"||!old.cleaned_text.endsWith(T.apiHeading)||
    await supplementSha(old.cleaned_text)!==T.oldBodyHash||typeof old.summary_json!=="string"||
    await supplementSha(old.summary_json)!==T.oldSummaryHash)throw Error("neuris_supplement.previous_snapshot");
  return old as Row&{cleaned_text:string;summary_json:string};
}
export function correctedNeurisDissentSummary(old:unknown) {
  const prior=SummarySchema.parse(supplementObject(old));
  if(applicableSummaryRiskFlags("de-bverfg",prior.riskFlags).length)throw Error("neuris_supplement.prior_risk");
  const {aiMetadata:_,...base}=prior;
  return SummarySchema.parse({...base,summary:{...base.summary,
    coreSummary:[
      "독일 연방헌법재판소 제2부는 연방하원 원내교섭단체가 제기한 물질수지령 폐지 관련 기관쟁의 신청을 5대 3으로 각하하였다. 이에 따라 가처분 신청은 대상이 소멸하였다.",
      "다수의견은 기본법 제80조 제1항 제1문 및 제2문이 연방하원에 행정부의 법률상 위임 범위 준수를 요구할 수 있는 독자적이고 방어 가능한 기관권한을 부여하지 않는다고 보았다. 따라서 이 사건 신청의 청구적격을 인정하지 않았다.",
      "이 판단은 물질수지령 폐지가 비료법 제11a조의 위임에 합치하는지에 관한 본안의 적법성을 확정한 것이 아니다.",
      "발라벤슈타인(Wallrabenstein) 재판관은 별개의견에서 다수의견의 이유와 결론에 모두 반대하였다. 기본법 제80조 제1항은 권력분립에 관한 기관의 권리와 의무를 정하며, 행정부가 성문 수권에 근거하지 않은 권한을 행사하면 연방하원의 사전 수권 권리가 침해될 수 있다고 보았다. 그는 기관쟁의 신청이 이유 있다고 판단하였다."
    ],
    caseStructure:"연방하원의 한 원내교섭단체가 물질수지령의 대체 없는 폐지를 다투며 기관쟁의심판과 가처분을 신청하였다. 재판소는 다수의견으로 신청을 부적법하다고 보아 각하하였고 가처분 신청은 대상이 소멸하였다. 발라벤슈타인 재판관의 별개의견은 인용해야 한다는 입장으로 다수의견과 구별된다.",
    implications:"법규명령의 법률상 수권 위반 여부와 기관쟁의에서 주장할 수 있는 헌법상 기관권한은 구별된다. 다수의견은 기본법 제80조에서 그러한 방어 가능한 연방하원 기관권한을 도출하지 않았으나, 별개의견은 같은 조항의 권력분립상 권한배분 기능을 중시하였다.",
    practicalNotes:"신청 각하를 물질수지령 폐지 자체의 적법성 또는 합헌성을 확정한 본안판결로 인용하지 않는다. 공식 재판소 웹사이트에서 별개의견 본문을 확인할 수 있으며, NeuRIS API 수집본에는 해당 의견 제목만 제공되었다."
  }});
}
export async function verifyNeurisDissentSupplementSnapshot(next:Row,previous:Row){
  try{
    const old=await verifyOriginalNeurisDissentVersion(previous);
    const m=supplementObject(next.source_metadata),oldMeta=supplementObject(old.source_metadata);
    if(next.source_key!=="de-bverfg"||next.canonical_url!==T.apiUrl||next.original_published_at!==T.date||
      next.original_title!==T.docket||next.slug!==old.slug||next.original_url!==old.original_url||
      next.korean_title!==old.korean_title||typeof next.cleaned_text!=="string"||
      !next.cleaned_text.startsWith(old.cleaned_text+"\n\n")||
      await sha256Canonical(m)!==await sha256Canonical({...oldMeta,neurisDissentSupplement:dissentSupplementProof()}))
      return null;
    const appendix=next.cleaned_text.slice(old.cleaned_text.length+2),summary=correctedNeurisDissentSummary(old.summary_json);
    if(appendix.length!==T.dissentChars||await supplementSha(appendix)!==T.dissentHash||
      await sha256Canonical(supplementObject(next.summary_json))!==await sha256Canonical(summary)||
      auditLegalEvidence({sourceKey:"de-bverfg",originalTitle:T.docket,cleanedText:next.cleaned_text},summary).status!=="pass")
      return null;
    return {proof:dissentSupplementProof(),appendix,summary};
  }catch{return null;}
}
