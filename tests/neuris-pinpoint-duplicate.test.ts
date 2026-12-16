import assert from "node:assert/strict";
import test from "node:test";
import { load } from "cheerio";
import { getObject, select } from "../scripts/audit-germany-published-sources";
import { createIngestStageHandlers } from "../workers/async-pipeline/src/ingest-stage-handlers";
import { comparePinpointCourt, pinpointDuplicateTarget, verifyPinpointDuplicate } from "../workers/async-pipeline/src/neuris-pinpoint-duplicate";
import { parseNeurisDetail, type NeurisIdentity } from "../workers/async-pipeline/src/neuris-bverfg";
import { compareNeurisOfficialSource } from "../workers/async-pipeline/src/neuris-source-integrity";
import { PINPOINT_ARCHIVED_COURT, pinpointHash, pinpointTarget, applyReviewedReasons, reasonReview } from "@/lib/ingest/neuris-pinpoint";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import type { IngestStageJobRow } from "@/lib/cloudflare/ingest-stages/repository";

test("the section-number retry preserves its legacy receipt and applies edits only to the new parser body",
  {skip:!process.env.WORLDCONS_TEST_PINPOINT_DUPLICATE_REMOTE},async()=>{
  const job=pinpointDuplicateTarget("b927ff0c-1fa7-44ca-9c78-3ffc83c231e1")!;
  assert.ok("articleId" in job);
  const target=pinpointTarget(job.articleId)!;
  const n=JSON.parse((await getObject(job.ref)).toString());
  const detail=JSON.parse((await getObject(n.rawRef)).toString());
  const receipt=JSON.parse((await getObject(n.receiptRef)).toString());
  const legacy=parseNeurisDetail(detail,n.identity,true,"legacy").body;
  const current=parseNeurisDetail(detail,n.identity,true).body;
  assert.equal(n.textPolicy,undefined);
  assert.equal(receipt.textPolicy,undefined);
  assert.equal(receipt.bodyLength,legacy.length);
  assert.equal(await pinpointHash(legacy),target.beforeSha256);
  assert.equal(await pinpointHash(current),target.afterSha256);
  await assert.rejects(applyReviewedReasons(target,legacy),/reason_parent/);
  const corrected=await applyReviewedReasons(target,current);
  assert.equal(await pinpointHash(corrected),reasonReview(job.articleId)!.expected);
});

const owner = pinpointTarget("cdca1193-49ee-47d1-a8d6-51181c047016")!;
const web = pinpointDuplicateTarget("8313916e-403a-445b-8ac4-867fca23bf0f")!;
const api = pinpointDuplicateTarget("24de5571-8533-4576-b524-9baf9e75d717")!;
const interim = pinpointDuplicateTarget("09be552a-d792-415c-92e8-e86ac0900d0f")!;
const sections = pinpointDuplicateTarget("b927ff0c-1fa7-44ca-9c78-3ffc83c231e1")!;
const spacing = pinpointDuplicateTarget("d98eba95-5d81-41a0-a315-490b3396dd9a")!;
const header = ["Court", "Decision", "PDF", "BUNDESVERFASSUNGSGERICHT", "- 2 BvR 2197/26 -",
  "die Richterinnen Langenfeld, Fetzer und den Richter Offenloch", "am 10. November 2026 einstimmig beschlossen:"];
const signs = ["Langenfeld","Fetzer","Kaufhold"];
const reasons = Array.from({length:21}, (_,i)=>"paragraph " + (i+1));
const item = {tenor:"order",gruende:reasons.join(" ")};
const title = "G r ü n d e :";
const plain = [...header,item.tenor,title,...reasons.flatMap((v,i)=>[String(i+1),v]),
  ...signs,"European Case Law Identifier (ECLI):",owner.ecli].join("\n");
const html = '<main><div class="c-decision"><div class="c-decision__rubrum">'+header.slice(3).join(" ")+
  '</div><div class="c-decision__tenor">order</div><div class="c-decision__reasons"><p>'+title+'</p>'+
  reasons.map((v,i)=>'<p class="is-anchor">'+(i+1)+'</p><p>'+v+'</p>').join("")+
  '</div><ul class="c-decision__judges">'+signs.map(v=>"<li>"+v+"</li>").join("")+'</ul></div></main>';

test("the panel discrepancy must be present in both representations and is not adjudicated",()=>{
  const proof=comparePinpointCourt(plain,html,item);
  assert.deepEqual(proof.paragraphs,reasons);
  assert.deepEqual(proof.panelDiscrepancy,{header:"Offenloch",signature:"Kaufhold",position:3,resolved:false});
  for(const name of ["Offenloch","Kaufhold","Langenfeld"]){
    assert.throws(()=>comparePinpointCourt(plain.replace(name,"Other"),html,item));
    assert.throws(()=>comparePinpointCourt(plain,html.replace(name,"Other"),item));
    assert.throws(()=>comparePinpointCourt(plain.replaceAll(name,"Other"),html.replaceAll(name,"Other"),item));
  }
});
test("reject a missing reason, changed paragraph order, modified text or additional opinion",()=>{
  for(const changed of [plain.replace("\n21\n","\n20\n"),plain.replace("\n7\nparagraph 7",""),
    plain.replace("paragraph 11","paragraph 12"),plain.replace("order","other"),plain.replace(owner.ecli,"unknown")])
    assert.throws(()=>comparePinpointCourt(changed,html,item));
  for(const changed of [html.replace("paragraph 13","changed"),html.replace(">5<",">4<"),
    html.replace("</p></div>","</p><p>more</p></div>"),html.replace(">order<",">other<")])
    assert.throws(()=>comparePinpointCourt(plain,changed,item));
  for(const changed of [{...item,abweichendeMeinung:"text"},{...item,gruende:item.gruende+" X"},{...item,tenor:"X"}])
    assert.throws(()=>comparePinpointCourt(plain,html,changed));
});
function fixture(t:typeof web|typeof api) {
  return {id:t.job,article_id:t.candidate,source_key:"de-bverfg",stage:t.stage,source_version:t.sourceVersion,
    content_hash:t.hash,payload_ref:t.ref,result_ref:null,status:"dead_letter",attempt_count:1,
    claimed_fencing_token:"1",last_error_code:t.error} as IngestStageJobRow;
}
test("only pinned failures or their own audited leases can reach the archive",async()=>{
  assert.equal(pinpointDuplicateTarget("3d98f862-c044-490f-ae66-b56c524cc2fa"),undefined);
  const empty={prepare:()=>({bind:()=>({all:async()=>({success:true,results:[]})})})};
  for(const t of [web,api,interim,sections,spacing]){
    const job=fixture(t);
    const run=(over:Partial<IngestStageJobRow>)=>verifyPinpointDuplicate({ingestDb:empty} as never,empty as never,{...job,...over});
    for(const over of [{id:"changed"},{source_key:"other"},{payload_ref:"other"},{content_hash:"changed"},
      {source_version:"changed"},{article_id:"other"},{claimed_fencing_token:"2"},{last_error_code:"x"},{attempt_count:2}])
      await assert.rejects(run(over),/pinpoint_duplicate_(terminal|job)/);
    await assert.rejects(run({status:"leased",claimed_fencing_token:"2",attempt_count:2}),/pinpoint_duplicate_redrive/);
  }
});
test("a missing redrive record cannot fall through to a new translation or ordinary normalization",async()=>{
  const empty={prepare:()=>({bind:()=>({all:async()=>({success:true,results:[]})})})};
  let calls=0;
  const handlers=createIngestStageHandlers({bverfgNeurisMode:"primary",e2e:{search:empty},
    neurisAutomatic:async()=>{calls++;throw Error("unexpected AI call");}} as never);
  for(const t of [web,api,interim,sections,spacing]){
    const input={job:{...fixture(t),status:"leased",attempt_count:2,claimed_fencing_token:"2"},
      ingestDb:empty,message:{fencingToken:"2"}};
    const result=await handlers[t.stage]!(input as never);
    assert.equal(result.status,"blocked");
    assert.equal(result.errorCode,"neuris.pinpoint_duplicate_redrive");
    input.message.fencingToken="1";
    assert.equal((await handlers[t.stage]!(input as never)).status,"blocked");
  }
  assert.equal(calls,0);
});
test("archived court text, original HTML, receipt and live approved second edition agree",
  {skip:!process.env.WORLDCONS_TEST_PINPOINT_DUPLICATE_REMOTE},async()=>{
  const a=JSON.parse((await getObject(web.ref)).toString());
  assert.ok(web.ref.endsWith(await sha256Canonical(a)+".json"));
  assert.equal(await pinpointHash(a.text),web.hash);
  const n=JSON.parse((await getObject(api.ref)).toString());
  const detail=JSON.parse((await getObject(n.rawRef)).toString());
  const original=(await getObject(n.officialSource.rawRef)).toString();
  assert.equal(await pinpointHash(original),PINPOINT_ARCHIVED_COURT.sha);
  const match=comparePinpointCourt(a.text,original,detail);
  assert.equal(match.paragraphs.length,21);
  const official=compareNeurisOfficialSource(n.identity,detail,{url:a.canonicalUrl,html:original});
  assert.ok(official.state==="equal" && !official.appendix);
  const legacy=parseNeurisDetail(detail,n.identity as NeurisIdentity,true,"legacy").body;
  const corrected=parseNeurisDetail(detail,n.identity as NeurisIdentity,true).body;
  assert.equal(await pinpointHash(legacy),owner.beforeSha256);
  assert.equal(await pinpointHash(corrected),owner.afterSha256);
  assert.ok(official.body===corrected);
  const receipt=JSON.parse((await getObject(n.receiptRef)).toString());
  assert.equal(receipt.bodyLength,legacy.length);
  assert.equal(receipt.textPolicy,undefined);
  const archived=compareNeurisOfficialSource(n.identity,detail,{url:a.canonicalUrl,html:original},"legacy");
  assert.ok(archived.state==="equal" && archived.body===corrected && archived.body!==legacy);
  const current=await select<{body:string;previous:string}>("SELECT v.cleaned_text body,v.parent_version_id previous "+
    "FROM article_publications_p3 p JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=p.article_id "+
    "WHERE p.state='published' AND p.article_id='"+owner.articleId+"'");
  assert.ok(current.length===1 && current[0].body===corrected && current[0].previous===owner.versionId);
  const $=load(original);
  $(".c-decision__reasons .is-anchor").eq(10).next().text("changed");
  assert.throws(()=>comparePinpointCourt(a.text,$.html(),detail),/paragraph/);
});
