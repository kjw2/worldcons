import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { supplementedOwnerMismatch } from "../workers/async-pipeline/src/neuris-archive-recheck";
import { dueRecoveryStages } from "../lib/cloudflare/ingest-stages/scheduled-claim";
import { NEURIS_PROCESSING_POLICY } from "../workers/async-pipeline/src/neuris-bverfg-stage";
import { NEURIS_POLICY } from "../workers/async-pipeline/src/neuris-bverfg";
import { NEURIS_OFFICIAL_POLICY } from "../workers/async-pipeline/src/neuris-source-integrity";
import { NEURIS_TEXT_POLICY } from "../workers/async-pipeline/src/neuris-text";

const hash="a".repeat(64), ref=`stages/private-neuris/${NEURIS_POLICY}/receipt/${hash}.json`;
const reason="existing_owner_source_mismatch";
const proof={policy:NEURIS_OFFICIAL_POLICY, state:"fetched", sha256:"b".repeat(64),
  rawRef:`stages/private-neuris/${NEURIS_OFFICIAL_POLICY}/html/${"b".repeat(64)}.html`,
  comparison:"supplemented_title_only_dissent", appendixSha256:"c".repeat(64), dissentParagraphs:17};
const prior={schema:NEURIS_PROCESSING_POLICY,acquisitionPolicy:NEURIS_POLICY,textPolicy:NEURIS_TEXT_POLICY,
  sourceKey:"de-bverfg",state:"existing_owner",collectionPublishable:false,
  receiptRef:ref,receiptHash:hash,officialSource:proof};

test("only current digest-bound supplemented owner mismatches are excluded",()=>{
  assert.ok(supplementedOwnerMismatch(reason,prior,hash,ref));
  for(const error of ["official_identity","official_source_unavailable",undefined])
    assert.ok(!supplementedOwnerMismatch(error,prior,hash,ref));
  for(const patch of [{receiptRef:"other"},{receiptHash:"other"},{textPolicy:"old"},{schema:"v2"},
    {acquisitionPolicy:"old"},{collectionPublishable:true},{state:"needs_review"},{officialSource:null}])
    assert.ok(!supplementedOwnerMismatch(reason,{...prior,...patch},hash,ref));
  for(const patch of [{comparison:"equal"},{comparison:"rejected"},{comparison:"unavailable"},
    {comparison:["supplemented_title_only_dissent"]},{policy:"other"},{sha256:"tampered"},{dissentParagraphs:0},
    {appendixSha256:undefined},{rawRef:"different"}])
    assert.ok(!supplementedOwnerMismatch(reason,{...prior,officialSource:{...proof,...patch}},hash,ref));
});

test("quarter-hour preflight includes redrives and expired leases, excludes future work and closed jobs",t=>{
  const d=new DatabaseSync(":memory:");
  t.after(()=>d.close());
  d.exec(`CREATE TABLE ingest_stage_jobs(stage TEXT,status TEXT, next_attempt_at TEXT,lease_expires_at TEXT);
    CREATE INDEX ingest_stage_jobs_claim_idx ON ingest_stage_jobs(stage,status,next_attempt_at);
    INSERT INTO ingest_stage_jobs VALUES
      ('crawl','pending',null,null),('crawl','pending','2026-01-01',null),
      ('translate','leased',null,'2026-01-01'),('publish','leased',null,'2028-01-01'),
      ('normalize','pending','2028-01-01',null),('search','dead_letter',null,null),
      ('discovery','succeeded',null,null);`);
  let count=0;
  const db={prepare:(sql:string)=>({bind:(...args:string[])=>({all:async()=>{
    count++;
    return {success:true,results:d.prepare(sql).all(...args)};
  }})})} as any;
  return dueRecoveryStages(db,["crawl","translate","publish","normalize","search","discovery"],"2026-01-01")
    .then(r=>{assert.deepEqual(r,["crawl","translate"]);assert.equal(count,1)});
});

test("a broken preflight must not disable any recovery stage",async()=>{
  const stages=["crawl","search"] as const;
  for(const db of [{prepare:()=>{throw Error("transient")}},
    {prepare:()=>({bind:()=>({all:async()=>({success:false,results:[]})})})}])
    assert.deepEqual(await dueRecoveryStages(db as any,stages,"2026-01-01"),stages);
});
