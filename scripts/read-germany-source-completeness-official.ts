/** Fetch at most six explicitly allowlisted candidates, respecting court robots,
 * request spacing and stop-on-rate-limit. No D1 or R2 writes. */
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { load } from "cheerio";
import { BoundedCourtReader, auditTextKey, inspectCourtText, inspectOfficialSections, officialMainText, sha } from "./lib/germany-audit-official";
import { bverfgDecisionIdentity, bverfgOfficialDecisionUrl } from "../lib/ingest/official-source-verify";
type Row = Record<string,any>;
const dir=".wrangler/germany-source-completeness";
async function main(){
  const ids=process.argv.slice(2);
  assert.ok(ids.length>0&&ids.length<=6&&new Set(ids).size===ids.length);
  const {rows}=JSON.parse(await readFile(join(dir,"current-snapshots.json"),"utf8")) as {rows:Row[]};
  const {records}=JSON.parse(await readFile(join(dir,"review-input.json"),"utf8")) as {records:Row[]};
  const court=new BoundedCourtReader();
  await mkdir(join(dir,"official"),{recursive:true});
  for(const id of ids){
    assert.match(id,/^[a-f0-9-]{36}$/u);
    const row=rows.find(r=>r.id===id), review=records.find(r=>r.id===id);
    assert.ok(row&&review&&review.bodyHash===sha(row.body));
    const identity=bverfgDecisionIdentity(row.url);
    const official=identity&&bverfgOfficialDecisionUrl(identity.ecli,identity.publishedAt.slice(0,10));
    assert.ok(official,"invalid court identity");
    let result:Row={articleId:id,versionId:row.version_id,bodySha256:review.bodyHash,summarySha256:review.summaryHash,url:official};
    try{
      const {html,...proof}=await court.read(official);
      const text=officialMainText(html);
      assert.ok(text,"unexpected_official_structure");
      const markers=inspectCourtText(text),sections=inspectOfficialSections(html),stored=inspectCourtText(row.body);
      const $=load(html);
      const decision=$("main .c-decision");
      const section=(selector:string)=>decision.children(selector);
      const clean=(selector:string)=>{
        const node=section(selector);
        if(node.length!==1)return null;
        return officialMainText("<html><main><div class='c-decision'>"+$.html(node)+"</div></main></html>");
      };
      const reasons=clean(".c-decision__reasons"),tenor=clean(".c-decision__tenor");
      const sourceKey=auditTextKey(row.body),officialKey=auditTextKey(text),reasonKey=reasons?auditTextKey(reasons):null;
      const reasonBody=stored.reasonsAt>=0?auditTextKey(row.body.slice(stored.reasonsAt)):null;
      const orderPrefix=stored.reasonsAt>0?auditTextKey(row.body.slice(0,stored.reasonsAt)):"";
      result={...result,...proof,status:markers.ecli===identity.ecli.toLowerCase()?"identity_verified":"identity_conflict",
        markers,sections,storedSectionExact:!!markers.decisionHash&&markers.decisionHash===stored.decisionHash,
        storedOrderExact:!!markers.orderHash&&markers.orderHash===stored.orderHash,
        storedTextContained:officialKey.includes(sourceKey),
        storedReasonsExact:reasonKey!==null&&reasonBody===reasonKey,
        officialReasonsContained:reasonKey!==null&&sourceKey.includes(reasonKey),
        storedReasonsContained:reasonBody!==null&&officialKey.includes(reasonBody),
        storedPrefixMatchesTenor:tenor!==null&&auditTextKey(tenor)===orderPrefix,
        tenor:tenor?auditTextKey(tenor).slice(0,6000):null,
        officialTextSha256:sha(text)};
      await writeFile(join(dir,"official",id+".html"),html);
      await writeFile(join(dir,"official",id+".txt"),text);
    }catch(e){result={...result,status:"unavailable",code:e instanceof Error?e.message:"fetch_failed"};}
    await writeFile(join(dir,"official",id+".proof.json"),JSON.stringify(result,null,2));
    console.log(JSON.stringify({id,status:result.status,code:result.code,sectionExact:result.storedSectionExact,reasonsExact:result.storedReasonsExact,reasonsContained:result.officialReasonsContained,tenor:result.tenor?.slice(0,800),reasonAnchors:result.sections?.reasonAnchors,opinions:result.sections?.opinionCount}));
  }
}
main().catch(e=>{console.error(e instanceof Error?e.message:"audit_failed");process.exitCode=1;});
