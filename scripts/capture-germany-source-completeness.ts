/** Review exactly the 38 December 6 incomplete-source/dissent candidates.
 * Read-only, indexed production capture. Bodies and summaries stay under .wrangler.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inspectCourtText, sha, auditTextKey } from "./lib/germany-audit-official";
const run = promisify(execFile);
const dir = ".wrangler/germany-source-completeness";
const auditPath = "docs/operations/worldcons-germany-published-source-audit-20261206.json";
type Row = Record<string, any>;
const flags = (summary: Row) => Array.isArray(summary.riskFlags) ? summary.riskFlags : [];
const quote = (id: string) => { assert.match(id,/^[a-f0-9-]{36}$/u); return "'"+id+"'"; };
const sql = async (query: string, budget: number) => {
  assert.match(query,/^SELECT /u);
  const {stdout} = await run(process.execPath, ["node_modules/wrangler/bin/wrangler.js","d1","execute","worldcons_core","--remote","--json","--config","workers/async-pipeline/wrangler.jsonc","--command",query],
    {encoding:"utf8",windowsHide:true,timeout:60_000,maxBuffer:12*1024*1024,env:{...process.env,WRANGLER_SEND_METRICS:"false"}});
  const r=JSON.parse(stdout.slice(stdout.indexOf("[")))[0];
  assert.equal(r.success,true);
  assert.equal(r.meta.changes,0);
  assert.ok(Number.isFinite(r.meta.rows_read) && r.meta.rows_read <= budget,"read budget exceeded: "+r.meta.rows_read);
  return {rows:r.results as Row[],reads:Number(r.meta.rows_read)};
};
async function main() {
  assert.deepEqual(process.argv.slice(2),["--remote"]);
  const auditBytes=await readFile(auditPath), audit=JSON.parse(auditBytes.toString("utf8"));
  const candidates: Row[]=audit.records.filter((r:Row)=>r.summary.flags.includes("source_text_incomplete")||r.text.markers.dissentMention);
  assert.equal(candidates.length,38);
  assert.equal(new Set(candidates.map(r=>r.id)).size,38);
  await mkdir(dir,{recursive:true});
  const ids=candidates.map(r=>r.id);
  let reads=0; const rows:Row[]=[];
  for(let i=0;i<ids.length;i+=5){
    const batch=ids.slice(i,i+5).map(quote).join(",");
    // Pin current published heads, not the December 6 version: previous
    // corrective publications may already have resolved a candidate.
    const r=await sql(`SELECT a.id,a.updated_at,a.slug,a.source_key,p.id publication_id,p.revision,p.version_id,
      v.content_hash,v.cleaned_text body,v.summary_json summary,v.canonical_url url,v.original_published_at date,
      v.original_title title,v.raw_text_storage_ref raw_ref,v.raw_text_blob_hash raw_sha,v.raw_text_blob_size raw_size,
      v.source_metadata metadata,h.generation_id,g.policy_version,gp.state generation_state
      FROM articles a INDEXED BY articles_id_source_key_v4_key
      JOIN article_publications_p3 p ON p.article_id=a.id
      JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id
      LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=a.id
      LEFT JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id
      LEFT JOIN e2e_generation_progress_v1 gp ON gp.generation_id=h.generation_id
      WHERE a.id IN (${batch}) AND a.source_key='de-bverfg' AND p.state='published' ORDER BY a.id`, 1500);
    reads+=r.reads; rows.push(...r.rows); assert.equal(r.rows.length,ids.slice(i,i+5).length);
    console.log(JSON.stringify({captured:rows.length,reads}));
  }
  assert.equal(rows.length,38); assert.equal(new Set(rows.map(r=>r.id)).size,38);
  const pin=await sql(`SELECT a.id,a.updated_at,p.version_id,p.revision FROM articles a INDEXED BY articles_id_source_key_v4_key JOIN article_publications_p3 p ON p.article_id=a.id WHERE a.id IN (${ids.map(quote).join(",")}) AND a.source_key='de-bverfg' AND p.state='published'`,1500);
  reads+=pin.reads; assert.equal(pin.rows.length,38);
  const byId=new Map(rows.map(r=>[r.id,r]));
  assert.ok(pin.rows.every(p=>{const r=byId.get(p.id);return r&&r.updated_at===p.updated_at&&r.version_id===p.version_id&&r.revision===p.revision;}),"published snapshot changed");
  const records=candidates.map(old=>{
    const r=byId.get(old.id)!; assert.ok(typeof r.body==="string"&&typeof r.summary==="string");
    const summary=JSON.parse(r.summary), markers=inspectCourtText(r.body);
    const mentions=[...r.body.matchAll(/\b(?:Abweichende\s+Meinung|Sondervot(?:um|en|a))\b/giu)].slice(0,20)
      .map(m=>({at:m.index,context:auditTextKey(r.body.slice(Math.max(0,m.index!-125),m.index!+180))}));
    const head=markers.dissentAt.map(at=>({at,heading:auditTextKey(r.body.slice(at,at+220)),tail:auditTextKey(r.body.slice(Math.max(at,r.body.lastIndexOf("European Case Law Identifier")-350),r.body.lastIndexOf("European Case Law Identifier")>at?r.body.lastIndexOf("European Case Law Identifier"):r.body.length).slice(-350))}));
    return {id:r.id,slug:r.slug,url:r.url,date:r.date,version:r.version_id,revision:r.revision,generation:r.generation_id,policy:r.policy_version,state:r.generation_state,
      oldVersion:old.version[0],oldBodyMatches:sha(r.body)===old.text.sha256,oldSummaryMatches:sha(r.summary)===old.text.summarySha256,
      bodyHash:sha(r.body),summaryHash:sha(r.summary),chars:r.body.length,rawRef:r.raw_ref,markers,
      oldFlag:old.summary.flags.includes("source_text_incomplete"),oldMention:old.text.markers.dissentMention,
      flags:flags(summary),summaryMentionsDissent:/별개\s*의견|반대\s*의견|소수\s*의견|보충\s*의견|Sondervot|Abweichende Meinung/u.test(JSON.stringify(summary.summary)),
      summaryTitle:summary.koreanTitle,summaryCore:summary.summary?.coreSummary,summaryStructure:summary.summary?.caseStructure,
      header:auditTextKey(r.body.slice(0,Math.max(0,Math.min(markers.reasonsAt>0?markers.reasonsAt:1400,2800)))),
      order:markers.orderAt>=0?auditTextKey(r.body.slice(markers.orderAt,markers.reasonsAt>markers.orderAt?Math.min(markers.reasonsAt,markers.orderAt+2500):markers.orderAt+1300)):null,
      head,mentions,bodyEnd:auditTextKey(r.body.slice(-650))};
  });
  await writeFile(join(dir,"current-snapshots.json"),JSON.stringify({capturedAt:new Date().toISOString(),auditSha256:sha(auditBytes),reads,rows},null,2));
  await writeFile(join(dir,"review-input.json"),JSON.stringify({capturedAt:new Date().toISOString(),reads,records},null,2));
  console.log(JSON.stringify({count:records.length,reads,changedVersions:records.filter(r=>r.version!==r.oldVersion).length,changedBodies:records.filter(r=>!r.oldBodyMatches).length,changedSummaries:records.filter(r=>!r.oldSummaryMatches).length,flags:records.filter(r=>r.flags.includes("source_text_incomplete")).length}));
}
main().catch(e=>{console.error(e instanceof Error?e.message:"capture_failed");process.exitCode=1});
