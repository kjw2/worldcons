import {readCore} from "./audit-spain-long-dispositions";
import {readSpainOfficialAdvisorySnapshot} from "../workers/async-pipeline/src/native-crawler";
import {spainCorrectionTarget,spainCorrectionSha,spainArchivedSections,cleanSpainStructuredOrder,compactSpanish,spainCoverage,correctedSpainSummary,verifySpainCorrectionSnapshot,SPAIN_PUBLISHED_CORRECTION_POLICY} from "@/lib/ingest/spain-published-correction";
import {sha256Canonical} from "@/lib/cloudflare/e2e/contracts";
import {readFile,writeFile} from "node:fs/promises";
import targets from "../docs/operations/worldcons-spain-p3-3-batch2-source-recheck-20261205.json";
const q=(s:string)=>"'"+s.replaceAll("'","''")+"'";
async function main(){
 const pacing={robotsCache:new Map<string,string>(),lastRequest:new Map<string,number>()},out:Record<string,unknown>[]=[];
 const only=process.argv.find(x=>x.startsWith("--only-hj="));
 const selected=only?targets.records.filter(x=>x.hj===Number(only.slice(10))):targets.records;
 if(!selected.length)throw Error("no_target");
 for(let i=0;i<selected.length;i+=6){
  const batch=selected.slice(i,i+6);
  const rows=await readCore("SELECT v.*,a.cleaned_text IS v.cleaned_text core_body_same,a.summary_json IS v.summary_json core_summary_same,p.revision pub_revision,p.state publication,a.original_title core_title,a.original_published_at core_date,a.lifecycle_review_state core_review,a.lifecycle_attention_state core_attention,(SELECT COUNT(*) FROM articles a2 WHERE a2.source_key=a.source_key AND (a2.canonical_url=a.canonical_url OR CAST(json_extract(a2.source_metadata,'$.hjId') AS TEXT)=CAST(json_extract(a.source_metadata,'$.hjId') AS TEXT))) owner_count FROM article_content_versions_p3 v JOIN articles a ON a.id=v.article_id JOIN article_publications_p3 p ON p.article_id=a.id AND p.version_id=v.id WHERE v.id IN ("+batch.map(x=>q(x.versionId)).join(",")+")");
  for(const source of batch){
   const old=rows.find(x=>x.id===source.versionId),t=spainCorrectionTarget(source.id)!;
   const base={hj:source.hj,id:source.id,versionId:source.versionId};
   try{
    if(!old||await spainCorrectionSha(String(old.cleaned_text))!==source.archivedBodyHash||await spainCorrectionSha(String(old.summary_json))!==source.oldSummaryHash)throw Error("snapshot_changed");
    if(old.core_body_same!==1||old.core_summary_same!==1||old.publication!=="published"||Number(old.pub_revision)!==source.publicationRevision||old.core_title!==source.title||old.core_date!==source.decisionDate||old.core_review!=="unreviewed"||old.core_attention!=="clear"||Number(old.owner_count)!==1)throw Error("owner_or_core_changed:"+old.owner_count);
    const body=String(old.cleaned_text),s=spainArchivedSections(body,true);
    const reason=s.reasons,opinion=s.opinions;
    const o=await readSpainOfficialAdvisorySnapshot(source.hj,{} as never,{requestPacing:pacing});
    const checks={officialIdentity:o.candidate.url===source.url&&o.candidate.title===source.officialTitle&&o.candidate.publishedAt===source.decisionDate&&!o.explicitlyRestricted,
      officialBody:await spainCorrectionSha(o.text)===source.officialBodyHash,
      order:await spainCorrectionSha(compactSpanish(s.order))===source.orderHash&&compactSpanish(s.order)===compactSpanish(cleanSpainStructuredOrder(o.sections.disposition)),
      reasons:await spainCorrectionSha(o.sections.reasons)===source.officialReasonsHash,opinions:await spainCorrectionSha(o.sections.opinions)===source.officialOpinionsHash};
    const missing=[...t.draft.reasonAnchors.map((x,j)=>({part:"reason",j,anchor:x,archived:compactSpanish(reason).includes(compactSpanish(x)),official:compactSpanish(o.sections.reasons).includes(compactSpanish(x))})),...t.draft.opinionAnchors.map((x,j)=>({part:"opinion",j,anchor:x,archived:compactSpanish(opinion).includes(compactSpanish(x)),official:compactSpanish(o.sections.opinions).includes(compactSpanish(x))}))].filter(x=>!x.archived||!x.official);
    if(missing.length||Object.values(checks).some(v=>!v)){out.push({...base,state:"mismatch",checks,missing});continue;}
    const summary=await correctedSpainSummary(source.id,old.summary_json,body,source.title);
    const proof={policy:SPAIN_PUBLISHED_CORRECTION_POLICY,hj:source.hj,previousVersionId:source.versionId,previousSummaryHash:source.oldSummaryHash,archivedBodyHash:source.archivedBodyHash,officialBodyHash:source.officialBodyHash,orderHash:source.orderHash,officialOrderMatched:true,correctedSummaryHash:await sha256Canonical(summary),archivedCoverage:await spainCoverage(body),officialCoverage:await spainCoverage(o.text),officialReasonsHash:source.officialReasonsHash,officialOpinionsHash:source.officialOpinionsHash,anchorsHash:await sha256Canonical({reasons:t.draft.reasonAnchors,opinions:t.draft.opinionAnchors}),humanApproval:false,legalAccuracyVerified:false,coverageScope:"complete_hash_coverage_targeted_legal_review"};
    if(!await verifySpainCorrectionSnapshot({...old,korean_title:summary.koreanTitle,summary_json:JSON.stringify(summary),source_metadata:JSON.stringify({...JSON.parse(String(old.source_metadata)),spainSummaryCorrection:proof})}))throw Error("snapshot_verifier_rejected");
    out.push({...base,state:"verified",checks});
   }catch(e){out.push({...base,state:"error",error:e instanceof Error?e.message.slice(0,160):"unknown"});}
  }
  console.log(JSON.stringify({done:out.length,total:selected.length,verified:out.filter(x=>x.state==="verified").length}));
 }
 const path="docs/operations/worldcons-spain-p3-3-batch2-preflight-20261205.json";
 const prior=only?JSON.parse(await readFile(path,"utf8")).records as Record<string,unknown>[]:[];
 const records=targets.records.map(x=>out.find(y=>y.hj===x.hj)??prior.find(y=>y.hj===x.hj&&y.id===x.id&&y.versionId===x.versionId));
 if(records.some(x=>!x))throw Error("missing_preflight");
 await writeFile(path,JSON.stringify({checkedAt:new Date().toISOString(),readOnly:true,records},null,2)+"\n");
 console.log(JSON.stringify(out.filter(x=>x.state!=="verified")));
 if(out.some(x=>x.state!=="verified"))process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
