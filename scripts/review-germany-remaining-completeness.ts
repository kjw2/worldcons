/** Compare the remaining pinned German decisions without production writes. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { load } from "cheerio";
import { inspectCourtText,sha } from "./lib/germany-audit-official";
const dir=".wrangler/germany-source-completeness";
type Row=Record<string,any>;
const compact=(s:string)=>s.normalize("NFC").replace(/\u00ad/gu,"").replace(/[\u2010-\u2015\u2212]/gu,"-").replace(/[„“”«»]/gu,'"').replace(/[‘’‚]/gu,"'").replace(/\s+/gu,"");
const lines=(s:string)=>s.split(/\r?\n/u).map(l=>l.trim()).filter(Boolean);
function edits(a:string,b:string){
 let i=0,j=0;const out:Array<{offset:number;official:string;stored:string;left:string;right:string}>=[];
 while(i<a.length||j<b.length){
  while(i<a.length&&j<b.length&&a[i]===b[j]){i++;j++;}
  if(i===a.length&&j===b.length)break;
  if(i===a.length||j===b.length){out.push({offset:i,official:a.slice(i),stored:b.slice(j),left:a.slice(Math.max(0,i-24),i),right:""});break;}
  let best:[number,number]|null=null;
  for(let cost=1;cost<=256&&!best;cost++){
   const hits:[number,number][]=[];
   for(let x=0;x<=cost;x++){const y=cost-x;if(i+x+24<=a.length&&j+y+24<=b.length&&a.slice(i+x,i+x+24)===b.slice(j+y,j+y+24))hits.push([x,y]);}
   if(hits.length)best=hits.sort((p,q)=>Math.abs(p[0]-p[1])-Math.abs(q[0]-q[1]))[0];
  }
  if(!best||out.length>=100)throw Error("unresolved_alignment_at_"+i);
  const [x,y]=best;out.push({offset:i,official:a.slice(i,i+x),stored:b.slice(j,j+y),left:a.slice(Math.max(0,i-24),i),right:a.slice(i+x,i+x+24)});i+=x;j+=y;
 }
 return out;
}
async function main(){
 const snap=JSON.parse(await readFile(join(dir,"current-snapshots.json"),"utf8"));
 const row=snap.rows.find((r:Row)=>r.id==="c7b91f03-e835-489e-b2f9-1a646214d227");
 assert.ok(row);
 const body=String(row.body),m=inspectCourtText(body);
 const file=join(dir,"independent-review/c7b91f03.html"),html=await readFile(file);
 const $=load(html.toString("utf8")),c=$(".case-content .read-more-inner");
 assert.equal(c.length,1);assert.ok(compact($("title,h1,main h2").text()).includes("2BvR1614/23"));
 const hs=c.children("h2").toArray();assert.deepEqual(hs.map(e=>$(e).text().trim()),["Tenor","Gründe"]);
 const children=c.children().toArray(),r0=children.indexOf(hs[1]);
 const orderBlocks=children.slice(children.indexOf(hs[0])+1,r0).map(n=>$(n).text().trim()).filter(Boolean);
 const order=orderBlocks.map((s,i)=>{assert.ok(s.startsWith(String(i+1)+"."));return s.replace(/^\d+\.\s*/u,"");}).join(" ");
 const reason=children.slice(r0+1).map(n=>$(n).is("dl")?$(n).find("dd").text():$(n).text()).join(" ");
 const paragraphs=c.find("dl > dt").toArray().map(e=>Number($(e).text().trim()));
 const footerAt=body.indexOf("European Case Law Identifier");
 const rs=lines(body.slice(m.reasonsAt,footerAt));assert.match(rs.shift()??"",/^G\s*r\s*ü\s*n\s*d\s*e\s*:?$/u);
 const storedNums=rs.filter(l=>/^\d+$/u.test(l)).map(Number);
 assert.equal(paragraphs.length,58);assert.deepEqual(paragraphs,Array.from({length:58},(_,i)=>i+1));assert.deepEqual(storedNums,paragraphs);
 const signatures=rs.splice(-3);assert.deepEqual(signatures,["Maidowski","Wallrabenstein","Frank"]);
 const stored=compact(rs.filter(s=>!/^\d+$/u.test(s)).join(" ")),mirror=compact(reason);
 const storedOrder=compact(body.slice(m.orderAt,m.reasonsAt).replace(/^[^:]+:/u,""));
 const orderEdits=edits(compact(order),storedOrder),reasonEdits=edits(mirror,stored);
 const p53=c.find("dl").toArray().find(e=>$(e).find("dt").text().trim()==="53");
 const start53=rs.indexOf("53"),end53=rs.indexOf("54");assert.ok(p53&&start53>=0&&end53>start53);
 const p53Exact=compact($(p53).find("dd").text())===compact(rs.slice(start53+1,end53).join(" "));
 const proof={id:row.id,version:row.version_id,bodySha256:sha(body),summarySha256:sha(row.summary),
  mirrorUrl:"https://de.openlegaldata.io/case/bverfg-2024-07-23-2-bvr-161423",mirrorSha256:sha(html),
  mirrorBytes:html.length,courtUrl:row.url,ecli:m.ecli,paragraphs:58,signatures,orderEdits,reasonEdits,
  mirrorOrderSha256:sha(compact(order)),storedOrderSha256:sha(storedOrder),mirrorReasonsSha256:sha(mirror),storedReasonsSha256:sha(stored),p53Exact,
  reasonsAt:m.reasonsAt,footerAt,checkedAt:new Date().toISOString()};
 await writeFile(join(dir,"independent-review/c7b91f03-comparison.json"),JSON.stringify(proof,null,2)+"\n");
 console.log(JSON.stringify({id:row.id,paragraphs:58,orderEdits,reasonEdits,p53Exact}));
 const comparison=JSON.parse(await readFile(join(dir,"neuris-review/comparison-full.json"),"utf8"));
 for(const c of comparison.records.filter((x:Row)=>["c4006cb7","d89e6bea","eb7b55a8","ec7e8ddc"].includes(x.id.slice(0,8)))){
  const r=snap.rows.find((x:Row)=>x.id===c.id),j=JSON.parse(await readFile(join(dir,"neuris-review",c.id+".detail.json"),"utf8"));
  const b=String(r.body),start=b.indexOf("Leitsätze"),stop=b.indexOf("BUNDESVERFASSUNGSGERICHT",start);
  console.log(JSON.stringify({id:c.id,paragraphs:c.paras,headnoteApi:j.leitsatz,headnoteStored:start>=0&&stop>start?lines(b.slice(start,stop)):null,edits:c.reasonEdits,flags:JSON.parse(r.summary).riskFlags}));
 }
}
main().catch(e=>{console.error(e instanceof Error?e.message:e);process.exitCode=1});
