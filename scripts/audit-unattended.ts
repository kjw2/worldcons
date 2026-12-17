/** Read-only diagnostic. A missing Cloudflare audit export always blocks sign-off. */
import { readFileSync, writeFileSync } from "node:fs";
import { slots } from "./audit-m7-scheduled";
import { connect } from "./unattended/cloudflare";
import { controlIssues, issues, week, type Report, type Trail } from "./unattended/gate";
import { deployment, hash, inventory, lanes, operations, publications, workflows } from "./unattended/evidence";

function load(path:string):Report & {reads?:string[];checksum?:string} {
  const {checksum,...value}=JSON.parse(readFileSync(path,"utf8"));
  if(hash(value)!==checksum)throw Error("audit.record_changed");
  return {...value,checksum};
}

async function main() {
  const [action,day,...args]=process.argv.slice(2);
  if(action==="--week") {
    const result=week(load(day),args.map(load));
    console.log(JSON.stringify(result));
    if(result.result!=="passed")process.exitCode=2;
    return;
  }
  if(action!=="--remote")throw Error("audit.usage");
  const {start,end}=slots(day);
  const baseline=args[0]==="--baseline";
  if(baseline)args.shift();
  const trail:Trail|undefined=args[0]==="--trail"?JSON.parse(readFileSync(args.splice(0,2)[1],"utf8")):undefined;
  const prior=args[0]==="--prior"?load(args.splice(0,2)[1]):undefined;
  const file=args[0]==="--record"?args.splice(0,2)[1]:undefined;
  if(args.length)throw Error("audit.arguments");
  const observedAt=new Date().toISOString();
  if(observedAt<start || (baseline && observedAt>=end))throw Error("audit.window");
  const until=new Date(Math.min(Date.parse(observedAt),Date.parse(end)-1)).toISOString();
  const cut=baseline&&trail?trail.end:until;
  const c=connect();
  const priorReads=prior?.reads??[];
  const problems=controlIssues(trail,start,cut,c.ids,priorReads);
  if(!(Date.parse(cut)>=Date.parse(start) && Date.parse(cut)<=Date.parse(until) &&
    Date.parse(until)-Date.parse(cut)<=300000))problems.push("audit_window");
  const versions=await deployment(c);
  if(!String(versions[1].reference).endsWith(";worldcons:"+versions[0].id))problems.push("release_binding");
  if(!baseline && versions.some(v=>!(Date.parse(v.at)<Date.parse(start))))problems.push("deployment");
  const {flows,crawler}=await workflows(c,day,observedAt,baseline,problems);
  const {lanes:items,register,usRunId,usOwners}=await lanes(c,start,until,observedAt,crawler,problems);
  const published=await publications(c,start,until,usRunId,usOwners);
  const ops=await operations(c,start,until,problems);
  const corpus=await inventory(c,problems);
  const revision=hash(versions);
  if(prior && (prior.revision!==revision || prior.end!==start || issues(prior).length))problems.push("prior_invalid");
  if(hash(await deployment(c))!==revision)problems.push("version_changed");
  const report={schema:"worldcons.unattended.v1",day,start,end,observedAt,mode:baseline?"baseline":"day",
    versions,revision,problems,published,lanes:items,flows,ops,corpus,register,trail,reads:c.reads,prior:prior?.checksum} satisfies Report & Record<string,unknown>;
  const reasons=issues(report);
  const record={...report,checksum:hash(report)};
  if(file)writeFileSync(file,JSON.stringify(record)+"\n",{flag:"wx"});
  console.log(JSON.stringify({day,observedAt,revision,mode:report.mode,reasons,
    lanes:items.map(({source,observed,accounted,complete})=>({source,observed,accounted,complete})),
    runs:flows.map(f=>[f.kind,f.ok]),slots:[ops.scheduleEvidence.matched,ops.scheduleEvidence.expected],operations:ops.attempts,retries:ops.retries.length,
    unconfirmed:ops.exceptions.length,critical:ops.alerts.length,alerts:register.summary.alerting,
    hjAlerting:register.hjAlerting,publications:published.length,corpus,checksum:record.checksum}));
  if(reasons.length)process.exitCode=2;
}

main().catch(err=>{
  console.error(err instanceof Error && /^(?:audit|health|exceptions|watchdog_d1|m7)\.[a-z_0-9]+$/.test(err.message)?
    err.message:"audit.incomplete");
  process.exitCode=1;
});
