import test from "node:test";
import assert from "node:assert/strict";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { reviewedOwner, reviewedSearch, replacedSearch, reviewWait, archivedOwners } from "@/lib/ops/stage-reviewed-links";
import { releaseTarget, releaseEvidence, RELEASE_POLICY, RELEASE_SEAL } from "@/lib/cloudflare/e2e/reviewed-release-policy";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { SPAIN_REMAINING_POLICY } from "@/lib/ingest/spain-remaining-review";
import { getObject } from "../scripts/audit-germany-published-sources";
import { createHash } from "node:crypto";

test("archive ownership requires the exact event and receipt",()=>{
  for(const a of archivedOwners) {
    const step={id:a.job,stage:"normalize",fence:"1",confirmed:1,candidate:a.candidate,article_id:a.candidate,
      canonical_url:a.sourceUrl,completed_at:a.completed,result_ref:a.artifact};
    assert.equal(reviewedOwner(step)?.owner,a.owner);
    for(const change of [{confirmed:0},{fence:"2"},{candidate:"invalid"},{article_id:"changed"},{completed_at:null},
      {canonical_url:a.ownerUrl},{result_ref:archivedOwners.find(x=>x.job!==a.job)!.artifact}])
      assert.equal(reviewedOwner({...step,...change}),undefined);
  }
});

test("both archived NeuRIS documents match the pinned existing owners",
  {skip:!process.env.WORLDCONS_TEST_OWNER_REMOTE},async()=>{
  for(const a of archivedOwners) {
    const bytes=await getObject(a.artifact);
    assert.ok(a.artifact.endsWith(createHash("sha256").update(bytes).digest("hex")+".json"));
    const n=JSON.parse(bytes.toString());
    assert.equal(n.state,"existing_owner");
    assert.deepEqual(n.reviewReasons,[]);
    assert.equal(n.collectionPublishable,false);
    assert.deepEqual(n.core.articleIds,[a.owner]);
    assert.equal(n.canonicalUrl,a.sourceUrl);
    assert.ok(a.ownerUrl.toLowerCase().replace("_",".").includes(n.identity.ecli.split(":").pop().toLowerCase()));
  }
});

const article="c89f38a4-9e43-4981-8657-68c3661d2428";
const sample={id:"b849de84-6a9f-4b1a-83ec-9caec2fcf8f2",article_id:article,fence:"1",confirmed:1,
  result_generation:null,result_ref:article,job_key:"",created_at:"2026-12-16T01:17:25.978Z",completed_at:"2026-12-16T01:18:29.291Z"};

test("post-publication evidence can only attest its own successful search and review interval",async t=>{
  const target=await releaseTarget(article,RELEASE_SEAL);
  const {hash}=target.search!;
  const step={...sample,job_key:["ingest-stage",article,"search",hash,hash].join("\u001f")};
  const receipt={article_id:article,policy_version:RELEASE_POLICY,result:"completed_verified",source_key:"de-bverfg",
    discovery_candidate_id:step.id,approved_at:"2026-12-16T09:00:00Z",source_artifact_hash:await sha256Canonical(releaseEvidence(target))};
  assert.ok(await reviewedSearch(step,receipt));
  for(const change of [{confirmed:0},{fence:"2"},{job_key:"other"},{completed_at:null},{result_ref:"wrong"}])
    assert.equal(await reviewedSearch({...step,...change},receipt),false);
  for(const change of [{source_artifact_hash:"other"},{discovery_candidate_id:"different"},{approved_at:"2025-01-01"}])
    assert.equal(await reviewedSearch(step,{...receipt,...change}),false);
  const db=new SqliteD1("ingest");
  t.after(()=>db.close());
  assert.equal(await reviewWait(db,step,0),0);
});

test("reused search requires a direct and verified predecessor in the same publication",async t=>{
  const db=new SqliteD1();
  t.after(()=>db.close());
  db.db.exec(`CREATE TEMP TABLE e2e_approval_evidence_v1(approval_key,article_id,evidence_document);
    INSERT INTO e2e_generations_v1 (generation_id,article_id,generation_seq,source_key,
      source_content_hash,approval_key,approval_snapshot_hash,approval_hash_schema,projection_input_hash,projection_input_schema,
      expected_version_id,expected_version_revision,expected_publication_id,expected_publication_revision,
      expected_publication_state,approval_mode,policy_version,approval_evidence_ref,source_evidence_ref,created_at)
    VALUES ('old','judge',1,'es-tribunal-constitucional','x','oldKey','x','x','x','x','v1',1,'pub',1,'published','automatic','oldPolicy','x','x','2026-10-01'),
           ('new','judge',2,'es-tribunal-constitucional','x','newKey','x','x','x','x','v2',2,'pub',2,'published','automatic','${SPAIN_REMAINING_POLICY}','x','x','2026-10-03');
    INSERT INTO e2e_generation_heads_v1(article_id,generation_id,generation_seq,updated_at) VALUES ('judge','new',2,'2026-10-03');
    INSERT INTO e2e_approval_evidence_v1 VALUES ('newKey','judge','{"sourceArtifact":{"previousGenerationId":"old","previousVersionId":"v1"}}');
    CREATE TEMP TABLE article_content_versions_p3(id,article_id,parent_version_id,source_metadata);
    INSERT INTO article_content_versions_p3 VALUES ('v2','judge','v1','{"spainRemainingCorrection":{"previousGenerationId":"old"}}');
    CREATE TEMP TABLE e2e_verification_evidence_v1(generation_id,result,verified_at);
    INSERT INTO e2e_verification_evidence_v1 VALUES ('old','completed_verified','2026-10-01');`);
  const step={...sample,article_id:"judge",result_generation:"old",completed_at:"2026-10-02",created_at:"2026-10-01"};
  const receipt={article_id:"judge",generation_id:"new",result:"completed_verified",policy_version:SPAIN_REMAINING_POLICY,
    source_key:"es-tribunal-constitucional"};
  const run=()=>replacedSearch(db,[{step,receipt}],Date.parse("2026-12-01"));
  assert.equal((await run()).size,1);
  for(const sql of ["UPDATE article_content_versions_p3 SET parent_version_id='v0'",
    "DELETE FROM e2e_verification_evidence_v1","DELETE FROM e2e_generation_heads_v1",
    "UPDATE e2e_generations_v1 SET expected_publication_id='elsewhere' WHERE generation_id='old'"]){
    db.db.exec("BEGIN;"+sql);
    assert.equal((await run()).size,0);
    db.db.exec("ROLLBACK");
  }
});
