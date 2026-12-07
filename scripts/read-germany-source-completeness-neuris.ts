/** Read-only exact-identity comparison against the official federal NeuRIS trial API.
 * No production changes; evidence stays private under .wrangler. 10s pacing,
 * explicit cohort only, bounded responses, stop on transport/rate-limit failures.
 */
import assert from "node:assert/strict";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {bverfgDecisionIdentity} from "@/lib/ingest/official-source-verify";
import {inspectCourtText,sha} from "./lib/germany-audit-official";

const root=".wrangler/germany-source-completeness";
const dir=join(root,"neuris-review");
const ledgerPath="docs/operations/worldcons-germany-source-completeness-audit-20261207.json";
const origin="https://testphase.rechtsinformationen.bund.de";
type Row=Record<string,any>;
let next=0;
let requests=0;
async function get(url:string){
  assert.equal(new URL(url).origin,origin);
  await delay(Math.max(0,next-Date.now()));
  next=Date.now()+10000;requests++;
  const r=await fetch(url,{headers:{accept:"application/json","user-agent":"ConstitutionalCourtCurationBot/0.1 (+https://worldcons.cclib.workers.dev/)"},redirect:"manual",signal:AbortSignal.timeout(15000)});
  if(r.status===429||r.status===503||r.headers.has("retry-after"))throw Error("stop_rate_limited_"+r.status);
  if(r.status!==200)throw Error("http_"+r.status);
  assert.match(r.headers.get("content-type")??"",/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i);
  assert.ok(r.body&&Number(r.headers.get("content-length")??0)<=8*1024*1024);
  const reader=r.body.getReader();let size=0;const chunks:Buffer[]=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8*1024*1024)throw Error("response_too_large");chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>undefined);}
  const bytes=Buffer.concat(chunks),data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  return {bytes,data,sha256:sha(bytes),fetchedAt:new Date().toISOString()};
}
const key=(s:string)=>s.normalize("NFKC").replace(/\s+/gu,"").toLowerCase();
async function main(){
 const ledger=JSON.parse(await readFile(ledgerPath,"utf8")),snapshot=JSON.parse(await readFile(join(root,"current-snapshots.json"),"utf8"));
 const candidates:Row[]=ledger.records.filter((r:Row)=>["complete_format_flag_needs_official_comparison","short_form_official_review","official_fetch_retry"].includes(r.disposition));
 assert.equal(candidates.length,20);
 const requested=process.argv.slice(2);assert.ok(!requested.length||requested.every(id=>candidates.some(r=>r.id===id)));
 const selected=requested.length?candidates.filter(r=>requested.includes(r.id)):candidates;
 await mkdir(dir,{recursive:true});
 for(const c of selected){
  const row=snapshot.rows.find((r:Row)=>r.id===c.id);assert.ok(row&&row.version_id===c.priorVersion&&sha(row.body)===c.priorBodyHash);
  const identity=bverfgDecisionIdentity(row.url);assert.ok(identity);
  const ecli=identity.ecli.toLowerCase(),date=identity.publishedAt.slice(0,10);
  const u=new URL(origin+"/v1/rechtsprechung");u.search=new URLSearchParams({court:"BVerfG",ecli:identity.ecli,dateFrom:date,dateTo:date,size:"20",pageIndex:"0"}).toString();
  const proof:Row={id:c.id,version:row.version_id,sourceSha256:sha(row.body),ecli,date,searchUrl:u.href};
  try{
   const s=await get(u.href);
   assert.equal(typeof s.data.totalItems,"number");assert.ok(Array.isArray(s.data.member));
   assert.equal(s.data.totalItems,s.data.member.length,"incomplete exact search results");
   const found=s.data.member.map((x:Row)=>x.item).filter((x:Row)=>x.courtName==="BVerfG"&&x.courtType==="BVerfG"&&String(x.ecli).toLowerCase()===ecli&&x.decisionDate===date&&(x.vorabdokument==null||x.vorabdokument===false));
   await writeFile(join(dir,c.id+".search.json"),s.bytes);proof.searchSha256=s.sha256;proof.searchAt=s.fetchedAt;
   if(found.length!==1){proof.status=found.length===0?"no_exact_identity":"ambiguous_exact_identity";proof.matches=found.length;}
   else{
    const x=found[0];assert.match(x.documentNumber,/^[A-Z]{4}[0-9]{9}$/);assert.ok(Array.isArray(x.fileNumbers));
    const detailUrl=origin+"/v1/rechtsprechung/"+x.documentNumber;
    const d=await get(detailUrl),j=d.data;
    assert.equal(j.dokumentNummer,x.documentNumber);assert.equal(j.gericht,"BVerfG");assert.equal(j.courtName,"BVerfG");assert.equal(String(j.ecli).toLowerCase(),ecli);assert.equal(j.datum,date);
    assert.ok(j.vorabdokument==null||j.vorabdokument===false);assert.equal(j.dokumenttyp,x.documentType);
    assert.deepEqual(j.aktenzeichenListe.map(key).sort(),x.fileNumbers.map(key).sort());
    const fields=["leitsatz","tenor","tatbestand","entscheidungsgruende","gruende","abweichendeMeinung"].filter(k=>typeof j[k]==="string"&&j[k].trim()).map(k=>({key:k,chars:j[k].length,sha256:sha(j[k])}));
    await writeFile(join(dir,c.id+".detail.json"),d.bytes);
    Object.assign(proof,{status:"identity_verified",documentNumber:x.documentNumber,detailUrl,detailSha256:d.sha256,detailAt:d.fetchedAt,dockets:j.aktenzeichenListe,fields});
   }
  }catch(e){proof.status="unavailable";proof.error=e instanceof Error?e.message:String(e);await writeFile(join(dir,c.id+".proof.json"),JSON.stringify(proof,null,2));console.log(JSON.stringify({id:c.id,status:proof.status,error:proof.error,requests}));throw e;}
  await writeFile(join(dir,c.id+".proof.json"),JSON.stringify(proof,null,2));
  console.log(JSON.stringify({id:c.id,status:proof.status,document:proof.documentNumber,fields:proof.fields?.map((f:Row)=>[f.key,f.chars]),requests}));
 }
 console.log(JSON.stringify({finished:selected.length,requests}));
}
main().catch(e=>{console.error(e instanceof Error?e.message:"audit_failed");process.exitCode=1});
