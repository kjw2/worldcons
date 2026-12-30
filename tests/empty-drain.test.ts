import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { completeEmptyDrain } from "../workers/async-pipeline/src/empty-drain";
import { messagesForM8Cron } from "../lib/cloudflare/async-pipeline/contracts";
const [drain,watch]=messagesForM8Cron("*/15 * * * *",Date.parse("2026-12-30T13:30:00Z"));
function fixture(){
 const d=new DatabaseSync(":memory:");
 d.exec("CREATE TABLE admin_jobs(status TEXT);CREATE TABLE ops_native_workflow_runs_v1(kind TEXT,scheduled_at TEXT,instance_id TEXT UNIQUE,started_at TEXT,completed_at TEXT,status TEXT,PRIMARY KEY(kind,scheduled_at))");
 const db={prepare:(sql:string)=>({bind:(...args:string[])=>({all:async()=>({success:true,results:d.prepare(sql).all(...args)})})})} as any;
 return {db,d};
}
test("empty poll completes once and preserves watchdog",async()=>{
 const {db,d}=fixture();
 assert.equal(await completeEmptyDrain(db,watch!),false);
 assert.equal(await completeEmptyDrain(db,drain!),true);
 assert.equal(await completeEmptyDrain(db,drain!),true);
 assert.equal(d.prepare("select count(*) as n from ops_native_workflow_runs_v1 where status='success'").get()?.n,1);
});
for(const status of ["queued","cancel_requested","running"]) test("dispatch "+status,async()=>{
 const {db,d}=fixture(); d.prepare("insert into admin_jobs values (?)").run(status);
 assert.equal(await completeEmptyDrain(db,drain!),false);
 assert.equal(d.prepare("select count(*) as n from ops_native_workflow_runs_v1").get()?.n,0);
});
test("missing database and manual jobs retain original queue",async()=>{
 const {db,d}=fixture();d.exec("drop table admin_jobs");
 assert.equal(await completeEmptyDrain(db,drain!),false);
 assert.equal(await completeEmptyDrain(db,{...drain!,trigger:undefined}),false);
});
