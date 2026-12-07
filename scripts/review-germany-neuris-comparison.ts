import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {inspectCourtText,sha,auditTextKey} from "./lib/germany-audit-official";
const dir=".wrangler/germany-source-completeness", evidence=join(dir,"neuris-review");
type Row=Record<string,any>;
const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"").replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
const lines=(s:string)=>s.split(/\r?\n/u).map(l=>l.trim()).filter(Boolean);
// Only compare numbered list labels at the exact stored block boundaries.
// Do not delete arbitrary numbers or article/citation labels from legal text.
function checkOrder(api:string,stored:string[],lead:string){
 const content=[...stored];
 const sig:string[]=[];
 while(content.length&&/^\p{Lu}[\p{L}'’\-]*(?: \p{L}[\p{L}'’\-]*){0,2}$/u.test(content.at(-1)!)&&lead.includes(compact(content.at(-1)!))&&sig.length<8)sig.unshift(content.pop()!);
 const toc=content.findIndex(s=>s==="Inhaltsverzeichnis");
 const tocRemoved=toc>=0?content.splice(toc):[];
 const actual=compact(content.join(" "));
 const expected=compact(api);
 if(actual===expected)return {match:true,method:tocRemoved.length?"separate_table_of_contents":sig.length?"separate_signatures":"exact",actual,expected};
 if(actual===expected+"."||expected===actual+".")return {match:true,method:"terminal_period",actual,expected};
 // Numbering may be lost by HTML text extraction. Verify each exact block,
 // including every numbered item's label and content, in original sequence.
 let at=0,n=0;
 for(const block of content){
  const b=compact(block);if(!b)continue;
  const number=String(n+1)+".";
  if(expected.slice(at).startsWith(number+b)){at+=number.length+b.length;n++;}
  else if(expected.slice(at).startsWith(b)){at+=b.length;}
  else return {match:false,method:"unresolved",actual,expected};
 }
 return {match:at===expected.length&&n>0,method:at===expected.length&&n>0?"numbered_list_rendering":"unresolved",actual,expected};
}
function diffs(a:string,b:string){
 // Capture all small, deterministically re-synchronizable edits. If there is
 // no unique short anchor, mark the rest unresolved instead of fuzzy matching.
 const out:{offset:number;official:string;stored:string;left:string;right:string}[]=[];
 let i=0,j=0;
 while(i<a.length||j<b.length){
  while(i<a.length&&j<b.length&&a[i]===b[j]){i++;j++;}
  if(i===a.length&&j===b.length)break;
  if(i===a.length||j===b.length){out.push({offset:i,official:a.slice(i),stored:b.slice(j),left:a.slice(Math.max(0,i-18),i),right:""});break;}
  let best:[number,number]|null=null;
  const anchor=24,max=256;
  for(let cost=1;cost<=max&&!best;cost++){
   const candidates:[number,number][]=[];
   for(let x=0;x<=cost;x++){const y=cost-x;if(i+x+anchor>a.length||j+y+anchor>b.length)continue;if(a.slice(i+x,i+x+anchor)===b.slice(j+y,j+y+anchor))candidates.push([x,y]);}
   if(candidates.length===1)best=candidates[0];
   else if(candidates.length>1){best=candidates.sort((p,q)=>Math.abs(p[0]-p[1])-Math.abs(q[0]-q[1]))[0];}
  }
  if(!best||out.length>=100){out.push({offset:i,official:a.slice(i,i+100)+" [unresolved]",stored:b.slice(j,j+100)+" [unresolved]",left:a.slice(Math.max(0,i-18),i),right:""});break;}
  const [x,y]=best;
  out.push({offset:i,official:a.slice(i,i+x),stored:b.slice(j,j+y),left:a.slice(Math.max(0,i-18),i),right:a.slice(i+x,i+x+18)});
  i+=x;j+=y;
 }
 return out;
}
async function main(){
 const snapshot=JSON.parse(await readFile(join(dir,"current-snapshots.json"),"utf8"));
 const old=JSON.parse(await readFile(join(evidence,"comparison-diagnostic.json"),"utf8"));
 const result:Row[]=[];
 for(const d of old.records){
  if(!d.apiDocument){result.push(d);continue;}
  const row=snapshot.rows.find((r:Row)=>r.id===d.id)!;
  const b=row.body as string,m=inspectCourtText(b);
  assert.equal(sha(b),d.sourceSha256);
  const raw=await readFile(join(evidence,d.id+".detail.json"));assert.equal(sha(raw),d.apiSha256);
  const a=JSON.parse(raw.toString("utf8"));
  const bodyEnd=b.indexOf("European Case Law Identifier")<0?b.length:b.indexOf("European Case Law Identifier");
  const reasonAt=m.reasonsAt<0?bodyEnd:m.reasonsAt;
  let orderStart=m.orderAt>=0?m.orderAt:0;
  let order=b.slice(orderStart,reasonAt);
  if(m.orderAt>=0)order=order.replace(/^[^:]+:/u,"");
  const lead=compact(b.slice(0,m.orderAt>=0?m.orderAt:reasonAt));
  const o=checkOrder(a.tenor??"",lines(order),lead);
  const rs=lines(b.slice(reasonAt,bodyEnd));
  if(rs.length&&/^(?:G\s*r\s*ü\s*n\s*d\s*e|Entscheidungsgründe)\s*:?$/iu.test(rs[0]))rs.shift();
  const ns=rs.filter(l=>/^\d+$/u.test(l)).map(Number);
  const reason=rs.filter(l=>!/^\d+$/u.test(l));
  const sig=d.signatures as string[];
  if(sig?.length){assert.deepEqual(reason.slice(-sig.length),sig);reason.splice(-sig.length);}
  const stored=compact(reason.join(" ")),api=compact(a.gruende??a.entscheidungsgruende??"");
  const reasonEdits=diffs(api,stored),orderEdits=o.match?[]:diffs(o.expected,o.actual);
  const strictDocket=(x:string)=>x.replace(/\s+/gu,"").toLowerCase();
  const docketExact=m.headerDockets.length>0&&JSON.stringify([...a.aktenzeichenListe.map(strictDocket)].sort())===JSON.stringify(m.headerDockets);
  const fullSequence=ns.every((v,i)=>v===i+1)&&ns.length===m.sequentialParagraphs&&ns.length===m.citedLastParagraph;
  const short=["31d7f26d","6f8562c3","87408db4"].includes(d.id.slice(0,8));
  const headnote=(typeof a.leitsatz==="string"&&a.leitsatz.trim())?true:false;
  const headnoteStart=b.search(/^[ \t]*Leitsätze?\b/mu),rubrum=b.search(/^[ \t]*BUNDESVERFASSUNGSGERICHT[ \t]*$/mu);
  // Headnotes are checked separately and never silently removed from a
  // decision. Exact main reasons/order evidence is not a byte match of HTML.
  const headnotePresent=headnoteStart>=0&&rubrum>headnoteStart;
  const classification=short&&o.match&&reasonEdits.length===0&&!a.abweichendeMeinung?"verified_official_short_form":
   o.match&&reasonEdits.length===0&&docketExact&&fullSequence&&m.footer&&!a.abweichendeMeinung&&(!headnote||headnotePresent)?"exact_order_and_reasons":
   "text_difference_requires_review";
  const report={...d,orderMatch:o.match,orderMethod:o.method,reasonEdits,orderEdits,docketExact,fullSequence,headnotePresent,classification,
    normalizedOrderSha256:sha(o.expected),normalizedReasonsSha256:sha(api),storedReasonsSha256:sha(stored)};
  result.push(report);
  console.log(JSON.stringify({id:d.id.slice(0,8),classification,order:o.method,docketExact,fullSequence,headnotePresent,reasonEdits:reasonEdits.map(x=>[x.official,x.stored]),orderEdits:orderEdits.map(x=>[x.official,x.stored])}));
 }
 await writeFile(join(evidence,"comparison-full.json"),JSON.stringify({comparedAt:new Date().toISOString(),records:result},null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1});
