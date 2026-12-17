/** Private SELECT-only audit. The optional snapshot is created once on disk.
 * No retry token, operation, raw error or provider response is exported. */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { reader } from "./audit-ingest-dead-letter";
import { readStageExceptionRegister } from "../lib/ops/stage-evidence";

async function main(){
  const [flag,save,...rest]=process.argv.slice(2);
  if(flag!=="--remote" || (save!==undefined && save!=="--record") || rest.length)throw Error("exceptions.arguments");
  const now=new Date().toISOString();
  const data=await readStageExceptionRegister({ingest:reader("ingest"),core:reader("core"),search:reader("search")},now);
  if(save){
    const date=new Date(Date.parse(now)+9*3_600_000).toISOString().slice(0,10).replaceAll("-","");
    const target=fileURLToPath(new URL("../docs/operations/worldcons-stage-exceptions-"+date+".jsonl",import.meta.url));
    writeFileSync(target,data.records.map(record=>JSON.stringify({observedAt:now,...record})+"\n").join(""),{flag:"wx"});
  }
  console.log(JSON.stringify({observedAt:now,summary:data.summary,records:data.records.length,
    hjWaits:data.hjWaits.length,hjAlerting:data.hjAlerting,requiresAttention:data.requiresAttention,
    alerts:data.records.filter(x=>x.alert).map(r=>[r.jobId,r.kind,r.nextCheckAt])}));
  if(!save)for(const row of [...data.records,...data.hjWaits])console.log(JSON.stringify(row));
}
main().catch(error=>{console.error(error instanceof Error ? error.message : "exceptions.audit_failed");process.exitCode=1;});
