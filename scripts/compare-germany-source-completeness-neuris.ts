/** Compare exact official NeuRIS fields to pinned published court decisions.
 * This is a private diagnostic, not an automatic publication authorization.
 */
import assert from "node:assert/strict";
import {readFile,writeFile,readdir} from "node:fs/promises";
import {join} from "node:path";
import {inspectCourtText,sha} from "./lib/germany-audit-official";
const dir=".wrangler/germany-source-completeness";
const evidence=join(dir,"neuris-review");
type Row=Record<string,any>;
const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"")
 .replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
const split=(s:string)=>s.split(/\r?\n/u).map(l=>l.trim()).filter(Boolean);
function first(s:string,t:string){
 let i=0;while(i<Math.min(s.length,t.length)&&s[i]===t[i])i++;
 return {offset:i,api:s.slice(Math.max(0,i-18),i+90),stored:t.slice(Math.max(0,i-18),i+90)};
}
async function main(){
 const snapshot=JSON.parse(await readFile(join(dir,"current-snapshots.json"),"utf8"));
 const ledger=JSON.parse(await readFile("docs/operations/worldcons-germany-source-completeness-audit-20261207.json","utf8"));
 const reports:Row[]=[];
 for(const f of (await readdir(evidence)).filter(p=>p.endsWith(".proof.json")).sort()){
  const proof=JSON.parse(await readFile(join(evidence,f),"utf8"));
  const r=snapshot.rows.find((r:Row)=>r.id===proof.id);
  const candidate=ledger.records.find((r:Row)=>r.id===proof.id);
  assert.ok(r&&candidate&&r.version_id===proof.version&&sha(r.body)===proof.sourceSha256);
  if(proof.status!=="identity_verified"){reports.push({...proof,comparison:"no_exact_identity"});console.log(JSON.stringify({id:proof.id.slice(0,8),status:proof.status}));continue;}
  const bytes=await readFile(join(evidence,proof.id+".detail.json"));assert.equal(sha(bytes),proof.detailSha256);
  const a=JSON.parse(bytes.toString("utf8")),m=inspectCourtText(r.body);
  const reason=typeof a.gruende==="string"?a.gruende:typeof a.entscheidungsgruende==="string"?a.entscheidungsgruende:"";
  const footer=r.body.indexOf("European Case Law Identifier"),bodyEnd=footer<0?r.body.length:footer;
  const reasonAt=m.reasonsAt>=0?m.reasonsAt:bodyEnd;
  const lines=split(r.body.slice(reasonAt,bodyEnd));
  if(lines[0]&&/^(?:G\s*r\s*ü\s*n\s*d\s*e|Entscheidungsgründe)\s*:?$/iu.test(lines[0]))lines.shift();
  const nums=lines.filter(l=>/^\d+$/u.test(l)).map(Number);
  const sequential=nums.every((n,i)=>n===i+1);
  const without=lines.filter(l=>!/^\d+$/u.test(l));
  const tails:string[]=[];
  const lead=compact(r.body.slice(0,Math.min(reasonAt,Math.max(m.orderAt,0))));
  while(without.length&&/^\p{Lu}[\p{L}'’\-]*(?: \p{L}[\p{L}'’\-]*){0,2}$/u.test(without.at(-1)!)&&
    lead.includes(compact(without.at(-1)!))&&tails.length<8)tails.unshift(without.pop()!);
  const aR=compact(reason),bR=compact(without.join(" "));
  const ord=m.orderAt>=0?compact(r.body.slice(m.orderAt,m.reasonsAt>m.orderAt?m.reasonsAt:bodyEnd).replace(/^[^:]+:/u,"")):m.reasonsAt>0?compact(r.body.slice(0,m.reasonsAt)):"";
  const apiOrder=compact(a.tenor??"");
  const report={id:proof.id,version:proof.version,sourceSha256:proof.sourceSha256,summarySha256:sha(r.summary),
   apiDocument:proof.documentNumber,apiUrl:proof.detailUrl,apiSha256:proof.detailSha256,apiFetchedAt:proof.detailAt,
   ecli:proof.ecli,apiDockets:a.aktenzeichenListe,storedDockets:m.headerDockets,paras:m.sequentialParagraphs,last:m.citedLastParagraph,numberLines:nums.length,sequential,
   orderEqual:ord===apiOrder,orderContains:!!apiOrder&&ord.includes(apiOrder),reasonEqual:aR===bR,reasonContains:!!aR&&bR.includes(aR),
   reasonLength:[aR.length,bR.length],reasonFirst:aR===bR?null:first(aR,bR),orderFirst:ord===apiOrder?null:first(apiOrder,ord),
   signatures:tails,apiDissent:!!a.abweichendeMeinung,apiHeadnote:!!a.leitsatz,storedFooter:m.footer,
   apiOtherFields:["tatbestand","entscheidungsgruende","sonstigerLangtext"].filter(k=>!!a[k])};
  reports.push(report);
  console.log(JSON.stringify({...report,id:proof.id.slice(0,8),sourceSha256:undefined,summarySha256:undefined,apiSha256:undefined,apiUrl:undefined,version:undefined,apiFetchedAt:undefined}));
 }
 await writeFile(join(evidence,"comparison-diagnostic.json"),JSON.stringify({comparedAt:new Date().toISOString(),records:reports},null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1});
