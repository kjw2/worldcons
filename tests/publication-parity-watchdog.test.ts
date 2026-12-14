import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { getP5HealthEvidenceFromD1 } from "@/lib/admin/p5/d1-health-repository";
import { evaluateP5Slas } from "@/lib/admin/p5/evaluator";
import { resolveP5OperationalPolicy } from "@/lib/admin/p5/policy";
import { PARITY_SAMPLE_LIMIT, publicationParitySql } from "@/lib/admin/p5/publication-parity";
import { publicationSnapshot } from "@/lib/admin/p5/publication-snapshot";
import { runWithRuntimeD1Bindings } from "@/lib/cloudflare/d1/runtime-binding";
import { recordAutomaticApproval } from "@/lib/cloudflare/e2e/automatic-approval";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { completeStageAndRegisterNext, dispatchIngestStagePass } from "@/lib/cloudflare/ingest-stages/dispatcher";
import { registerIngestStageJob } from "@/lib/cloudflare/ingest-stages/repository";
import { evaluateWatchdog, recordWatchdogEvents, recordWatchdogEventsToD1 } from "@/lib/ops/watchdog";
import { articleId, publish, SqliteD1 } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";

const sourceKey = "fr-conseil-constitutionnel";
const environment = {
  WORLDCONS_INGEST_STAGES_ENABLED: "true", WORLDCONS_INGEST_STAGE_ENVIRONMENT: "production",
  WORLDCONS_INGEST_STAGE_ALLOWLIST: "*", WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST: sourceKey,
  WORLDCONS_E2E_STAGED_APPROVAL_ENABLED: "true", WORLDCONS_E2E_STAGED_SOURCES: sourceKey,
  WORLDCONS_E2E_VERIFIER_ENABLED: "true",
};
const sourceArtifactRef = "stages/ingest-crawl/fr-conseil-constitutionnel/private-artifact.json";
const text = "Private body never in Ops. ".repeat(60);
const contentHash = createHash("sha256").update(text.trim()).digest("hex");
const url = "https://www.conseil-constitutionnel.fr/decision/2026/2026912QPC.htm";
const title = "Décision n° 2026-912 QPC";
const parity = "p5:publication.parity";

function fixture(t: test.TestContext) {
  const core = new SqliteD1(), ingest = new SqliteD1("ingest"), ops = new SqliteD1("ops");
  t.after(() => { core.close(); ingest.close(); ops.close(); });
  const now = new Date();
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
  core.db.exec(`CREATE TABLE e2e_source_policies_v1(source_key TEXT PRIMARY KEY,required INTEGER);
    INSERT INTO e2e_source_policies_v1 VALUES ('${sourceKey}',1)`);
  const summary = JSON.stringify(validSummary);
  core.db.prepare(`UPDATE articles SET original_title=?,canonical_url=?,original_url=?,cleaned_text=?,summary_json=?,
    korean_title=?,content_hash=?,updated_at=?,summarized_at=?,review_state='summarized',lifecycle_revision='3.0',
    source_metadata=json_set(source_metadata,'$.caseNumber','2026-912 QPC')`)
    .run(title,url,url,text,summary,validSummary.koreanTitle,contentHash,ago(45),ago(45));
  const bindings = { worldcons_core: core, worldcons_ingest: ingest, worldcons_ops: ops };
  const watch = () => runWithRuntimeD1Bindings(bindings, () => evaluateWatchdog(now,environment));
  const health = (scope: "operational" | "full" = "operational") => runWithRuntimeD1Bindings(bindings, () =>
    getP5HealthEvidenceFromD1({ scope, now, environment, observationStart: ago(86400), observationEnd: ago(0) }));
  const mismatch = async () => {
    const e = await health();
    assert.equal(e.available,true);
    assert.equal(e.publication.parityMismatchCount,1);
    assert.equal(e.publication.unexplainedParityMismatchCount,1);
    assert.equal(evaluateP5Slas(e,resolveP5OperationalPolicy({})).find(s => s.key === "publication.parity")?.status,"critical");
    assert.equal(e.publication.snapshot?.status,"captured");
    return e.publication.snapshot!.mismatches[0];
  };
  const dispatch = async (stage: "translate" | "public-judgment" | "publish", seconds: number) => {
    const result = await dispatchIngestStagePass({ stage, ingestDb: ingest, limit: 1, workerId:"fixture",
      leaseSeconds:300, now:ago(seconds), queue:{async send() {}} });
    assert.equal(result.enqueued,1);
    return result.jobIds[0];
  };
  async function translate() {
    await registerIngestStageJob(ingest, {articleId,sourceKey,contentHash,sourceVersion:contentHash,
      stage:"translate",payloadRef:sourceArtifactRef,now:ago(920)});
    return dispatch("translate",60);
  }
  async function judgment() {
    const completed = await completeStageAndRegisterNext({ingestDb:ingest,jobId:await translate(),
      fencingToken:"1",resultRef:articleId,nextPayloadRef:sourceArtifactRef,now:ago(40)});
    assert.equal(completed.completed,true);
  }
  async function approved() {
    await judgment();
    const jobId = await dispatch("public-judgment",32);
    const approval = await recordAutomaticApproval(core,{articleId,sourceKey,candidateId:"native:fixture",
      pipelineRunId:"ingest-stage:"+jobId,sourceArtifactRef,sourceArtifactHash:"a".repeat(64),cleanedSourceText:text,
      candidateUrl:url,canonicalUrl:url,candidateTitle:title,now:ago(28)});
    const completed = await completeStageAndRegisterNext({ingestDb:ingest,jobId,fencingToken:"1",
      resultRef:approval.evidenceRef,nextPayloadRef:`stages/e2e-approval/${articleId}/${await sha256Canonical(approval)}.json`,now:ago(25)});
    assert.equal(completed.completed,true);
    return approval;
  }
  return { core,ingest,ops,bindings,now,ago,watch,health,mismatch,translate,judgment,approved,dispatch };
}

test("leased translate and queued judgment match the durable current input without discounting raw parity", async t => {
  const f = fixture(t);
  const id = await f.translate();
  const m = await f.mismatch();
  assert.equal(m.reason,"missing_publication");
  assert.equal(m.publicationId,null);
  assert.equal(m.lifecycleRevision,"3.0");
  const s = m.stageObservation;
  assert.ok(s?.status === "matched_job");
  assert.equal(s.jobId,id);
  assert.equal(s.stage,"translate");
  assert.equal(s.approvalKey,null);
  assert.equal(s.deadline,f.ago(-240));
  await completeStageAndRegisterNext({ingestDb:f.ingest,jobId:id,fencingToken:"1",resultRef:articleId,
    nextPayloadRef:sourceArtifactRef,now:f.ago(35)});
  const queued = (await f.mismatch()).stageObservation;
  assert.ok(queued?.status === "matched_job");
  assert.equal(queued.stage,"public-judgment");
  assert.equal(queued.jobState,"pending");
  const full = await f.health("full");
  assert.equal(full.publication.parityMismatchCount,1);
  assert.equal(full.publication.snapshot,undefined);
  assert.notEqual(full.publication.legacyIdentityDigest,full.publication.explicitIdentityDigest);
  assert.equal(f.core.rows("article_publications_p3").length,0);
  assert.equal(f.core.rows("e2e_approval_evidence_v1").length,0);
});

test("publish requires the exact approval, judgment, approval artifact and canonical summary, even with unchanged source hash", async t => {
  const f = fixture(t);
  const approval = await f.approved();
  const s = (await f.mismatch()).stageObservation;
  assert.ok(s?.status === "matched_job");
  assert.equal(s.stage,"publish");
  assert.equal(s.approvalKey,approval.evidenceRef.split(":").at(-1));
  await f.dispatch("publish",20);
  assert.equal((await f.mismatch()).stageObservation?.status,"matched_job");
  for (const [db,sql] of [
    [f.core,"UPDATE articles SET korean_title='changed'"],
    [f.core,"UPDATE articles SET summary_json=json_set(summary_json,'$.summary.background','changed')"],
    [f.core,"UPDATE e2e_approval_evidence_v1 SET pipeline_run_id='unrelated'"],
    [f.core,"DELETE FROM e2e_approval_evidence_v1"],
    [f.ingest,"UPDATE ingest_stage_jobs SET payload_ref='stages/e2e-approval/wrong' WHERE stage='publish'"],
    [f.ingest,"UPDATE ingest_stage_jobs SET result_ref='wrong' WHERE stage='public-judgment'"],
  ] as const) {
    db.db.exec("SAVEPOINT mutation;"+sql);
    assert.notEqual((await f.mismatch()).stageObservation?.status,"matched_job",sql);
    db.db.exec("ROLLBACK TO mutation; RELEASE mutation");
  }
});

test("stale, failed, mismatched, ineligible or missing stage evidence never excuses a mismatch", async t => {
  const f = fixture(t);
  await f.judgment();
  for (const set of ["status='dead_letter'","status='cancelled'","status='failed'","attempt_count=1",
    "source_key='us-scotus'","source_version='wrong'","content_hash='wrong'","idempotency_key='wrong'",
    "last_error_code='failure'","next_attempt_at='2099-01-01T00:00:00.000Z'"]) {
    f.ingest.db.exec(`SAVEPOINT mutation;UPDATE ingest_stage_jobs SET ${set} WHERE stage='public-judgment'`);
    assert.notEqual((await f.mismatch()).stageObservation?.status,"matched_job",set);
    f.ingest.db.exec("ROLLBACK TO mutation; RELEASE mutation");
  }
  for (const set of ["review_state='closed_private'","lifecycle_attention_state='active'","error_class='failed'",
    "translation_status='pending'","cleaned_text='wrong'","source_metadata=json_set(source_metadata,'$.collection.sourceUrlVerified',0)",
    "summary_json=json_set(summary_json,'$.riskFlags',json('[1]'))","cleaned_text=hex(zeroblob(80000))"]) {
    f.core.db.exec("SAVEPOINT mutation; UPDATE articles SET "+set);
    assert.notEqual((await f.mismatch()).stageObservation?.status,"matched_job",set);
    f.core.db.exec("ROLLBACK TO mutation; RELEASE mutation");
  }
  await f.dispatch("public-judgment",20);
  f.ingest.db.prepare("UPDATE ingest_stage_jobs SET lease_expires_at=? WHERE stage='public-judgment'").run(f.ago(1));
  assert.notEqual((await f.mismatch()).stageObservation?.status,"matched_job");
  f.ingest.db.exec("DELETE FROM ingest_stage_jobs");
  assert.notEqual((await f.mismatch()).stageObservation?.status,"matched_job");
});

test("Watchdog persists the observation, preserves recurring alerts and never serializes bodies or raw evidence",async t => {
  const f = fixture(t);
  const approval = await f.approved();
  const result = await f.watch();
  assert.equal(result.violations.find(v => v.key === parity)?.severity,"critical");
  const captured = result.publicationParity;
  assert.ok(captured && "snapshot" in captured && captured.snapshot?.observedAt);
  assert.equal(captured.snapshot.mismatches[0].stageObservation?.status,"matched_job");
  assert.equal(captured.parityMismatchCount,1);
  assert.equal(captured.unexplainedParityMismatchCount,1);
  const scheduled = new Date(f.ago(100));
  await runWithRuntimeD1Bindings(f.bindings, async () => {
    await recordWatchdogEventsToD1(result, scheduled);
    await recordWatchdogEventsToD1(result, scheduled);
    assert.equal(f.ops.rows("admin_ops_events").length,1);
    f.core.db.exec("UPDATE articles SET lifecycle_revision='4.0',review_state='closed_private'");
    const changed = await f.watch();
    await recordWatchdogEventsToD1(changed,new Date(f.ago(60)));
    await recordWatchdogEvents({...changed,generatedAt:f.ago(-1)},f.now);
  });
  const rows = f.ops.rows("admin_ops_events");
  assert.equal(rows.length,3);
  const [first,second,third] = rows.map(row => JSON.parse(String(row.detail)));
  assert.deepEqual(first.publicationParity,captured);
  assert.equal(first.publicationParity.snapshot.mismatches[0].articleId,articleId);
  assert.notEqual(first.publicationParity.snapshot.observedAt,scheduled.toISOString());
  assert.equal(second.publicationParity.snapshot.mismatches[0].lifecycleRevision,"4.0");
  assert.deepEqual(second.publicationParity,third.publicationParity);
  const serialized = JSON.stringify(rows);
  for (const sensitive of [text.slice(0,12),title,url,sourceArtifactRef,approval.pipelineRunId!,validSummary.koreanTitle,contentHash,"evidence_document"]) {
    assert.ok(!serialized.includes(sensitive),sensitive);
  }
});

test("explicit-only plus unresolved quarantine retain exact P3 tuple, same-snapshot revision, direction and reason",async t => {
  const f = fixture(t);
  const approval = await f.approved();
  await publish(f.core,"local-publish",{e2eApproval:approval});
  const p = f.core.rows("article_publications_p3")[0];
  const v = f.core.rows("article_content_versions_p3")[0];
  assert.equal((await f.health()).publication.parityMismatchCount,0);
  f.core.db.exec("UPDATE articles SET catalog_ai_stale_v4=1");
  for (const code of ["mismatch","resolved"]) {
    f.core.db.prepare("INSERT INTO article_publication_quarantine_p3 VALUES(?,?,?,1,?)").run(code,articleId,code,f.ago(5));
  }
  f.core.db.prepare("INSERT INTO article_publication_quarantine_resolutions_p3 VALUES(?,'resolved','reviewed',?)").run(articleId,f.ago(4));
  const e = await f.health();
  const snapshot = e.publication.snapshot!;
  const identity = {articleId,publicationId:p.id,versionId:p.version_id,publicationRevision:p.revision,
    versionRevision:v.revision,state:"published"};
  assert.equal(e.publication.quarantineCount,1);
  assert.equal(e.publication.unexplainedParityMismatchCount,1);
  assert.equal(evaluateP5Slas(e,resolveP5OperationalPolicy({})).find(s => s.key === "publication.parity")?.value,2);
  assert.deepEqual(snapshot.mismatches,[{...identity,direction:"explicit_only",reason:"legacy_excludes_published",lifecycleRevision:"3.0"}]);
  assert.deepEqual(snapshot.quarantines,[{...identity,anomalyCode:"mismatch",detectedAt:f.ago(5)}]);
  f.core.db.exec("UPDATE articles SET catalog_ai_stale_v4=0");
  const quarantineOnly = await f.watch();
  assert.ok(quarantineOnly.violations.some(v => v.key===parity && v.severity==="critical"));
  assert.ok(quarantineOnly.publicationParity && "snapshot" in quarantineOnly.publicationParity);
  assert.deepEqual(quarantineOnly.publicationParity.snapshot?.mismatches,[]);
  assert.deepEqual(quarantineOnly.publicationParity.snapshot?.quarantines,snapshot.quarantines);
  f.core.db.exec("UPDATE article_publications_p3 SET state='withdrawn', revision='9.0'");
  const withdrawn = (await f.health()).publication.snapshot!.mismatches[0];
  assert.equal(withdrawn.publicationRevision,"9.0");
  assert.equal(withdrawn.reason,"nonpublic_without_exclusion");
  assert.equal(withdrawn.stageObservation,undefined);
  assert.equal(snapshot.mismatches[0].publicationRevision,p.revision);
});

test("sample caps are independent, deterministic and exclude already explained rows without losing totals",async t => {
  const f = fixture(t);
  const n = PARITY_SAMPLE_LIMIT+3;
  const db = f.core.db;
  db.exec("UPDATE articles SET lifecycle_review_state='needs_review'");
  for (let i=n; i>0; --i) {
    const id = "item-"+String(i).padStart(3,"0");
    db.prepare(`INSERT INTO articles(id,source_key,jurisdiction,institution_name,content_type,original_url,
      canonical_url,original_language,discovered_at,status,slug,source_metadata,created_at,updated_at)
      SELECT ?,source_key,jurisdiction,institution_name,content_type,original_url,?,original_language,
      discovered_at,status,?,source_metadata,created_at,updated_at FROM articles WHERE id=?`).run(id,id,id,articleId);
    db.prepare("INSERT INTO article_publication_quarantine_p3 VALUES(?,?,?,1,?)").run(id,id,"anomaly",f.ago(10));
  }
  const result = await f.health();
  const p = result.publication;
  assert.equal(p.parityMismatchCount,n+1);
  assert.equal(p.explainedLegacyOnlyCount,1);
  assert.equal(p.quarantineCount,n);
  assert.equal(p.snapshot?.omittedMismatches,3);
  assert.equal(p.snapshot?.omittedQuarantines,3);
  for(const entries of [p.snapshot!.mismatches,p.snapshot!.quarantines]) {
    assert.equal(entries.length,PARITY_SAMPLE_LIMIT);
    assert.equal(entries[0].articleId,"item-001");
    assert.equal(entries.at(-1)?.articleId,"item-008");
  }
  assert.equal(f.core.queries.filter(s => s.includes("legacy_public AS MATERIALIZED")).length,1);
  const row = db.prepare(publicationParitySql(false,true,true)).get()!;
  for(const bad of [{mismatch_sample:"[]"}, {quarantine_sample:"bad"}, {parity_observed_at:"invalid"},
    {mismatch_sample:"x".repeat(20000)}, {mismatch_sample:String(row.mismatch_sample).replace("item-001","item-002")},
    {quarantine_sample:String(row.quarantine_sample).replace("anomaly\"","private text\"")}]) {
    const {snapshot} = publicationSnapshot({...row,...bad},p);
    assert.equal(snapshot.status,"unavailable");
    assert.ok(!JSON.stringify(snapshot).includes("private text"));
  }
});

test("stage proof is separately observed, rejects Core drift and never re-reads membership",async t => {
  const f = fixture(t);
  await f.judgment();
  f.ingest.beforeStatement = sql => {
    if(sql.includes("j.idempotency_key IN")) f.core.db.exec("UPDATE articles SET lifecycle_revision='4.0'");
  };
  const before = await f.mismatch();
  assert.equal(before.lifecycleRevision,"3.0");
  assert.equal(before.stageObservation?.status,"unverified");
  assert.equal(f.core.queries.filter(s => s.includes("legacy_public AS MATERIALIZED")).length,1);
  f.ingest.beforeStatement = sql => {
    if(sql.includes("j.idempotency_key IN")) throw Error("secret stage error");
  };
  assert.equal((await f.mismatch()).stageObservation?.status,"unavailable");
  f.ingest.beforeStatement = undefined;
  f.core.beforeStatement = sql => {
    if(sql.includes("AS checked")) throw Error("secret proof failure");
  };
  assert.equal((await f.mismatch()).stageObservation?.status,"unavailable");
});

test("an unrelated outage keeps captured parity, missing counts fail closed, and an audit write failure propagates",async t => {
  const f = fixture(t);
  f.ops.beforeStatement = sql => { if(sql.includes("queue_states")) throw Error("queue error"); };
  const partial = await f.watch();
  assert.ok(partial.violations.some(v => v.key === parity && v.severity === "critical"));
  assert.ok(partial.publicationParity && "snapshot" in partial.publicationParity);
  assert.equal(partial.publicationParity.snapshot?.mismatches[0].articleId,articleId);
  f.ops.beforeStatement = undefined;
  f.core.beforeStatement = sql => { if(sql.includes("legacy_public AS MATERIALIZED")) throw Error("private D1 error"); };
  const result = await f.watch();
  assert.ok(result.violations.some(v => v.key === parity && v.severity === "critical"));
  assert.deepEqual(result.publicationParity,{status:"unavailable"});
  assert.ok(!JSON.stringify(result).includes("private D1 error"));
  f.ops.beforeStatement = sql => { if(sql.includes("INSERT INTO admin_ops_events")) throw Error("write error"); };
  await assert.rejects(runWithRuntimeD1Bindings(f.bindings,()=>recordWatchdogEventsToD1(result,f.now)),/write error/u);
  assert.equal(f.ops.rows("admin_ops_events").length,0);
});

test("a pending successor past its first slot and a lease without matching dispatch evidence remain unverified", async t => {
  const f = fixture(t);
  await f.judgment();
  f.core.db.prepare("UPDATE articles SET updated_at=?,summarized_at=?").run(f.ago(1250),f.ago(1250));
  f.ingest.db.prepare(`UPDATE ingest_stage_jobs SET created_at=?,next_attempt_at=?,completed_at=?,updated_at=?
    WHERE stage='translate'`).run(f.ago(2100),f.ago(2100),f.ago(1240),f.ago(1240));
  f.ingest.db.prepare(`UPDATE ingest_stage_jobs SET created_at=?,next_attempt_at=?,updated_at=?
    WHERE stage='public-judgment'`).run(f.ago(1240),f.ago(1240),f.ago(1240));
  assert.equal((await f.mismatch()).stageObservation?.status,"unverified");
  const g = fixture(t);
  await g.translate();
  g.ingest.db.exec("UPDATE ingest_stage_job_events SET fencing_token='99' WHERE event_type='job_dispatched'");
  assert.equal((await g.mismatch()).stageObservation?.status,"unverified");
});

test("rotation and oversize unrelated summaries cannot erase the parity sample from the Ops receipt",async t => {
  const f = fixture(t);
  const initial = await f.watch();
  const secondId = "22222222-2222-4222-a222-222222222222";
  f.core.db.prepare("UPDATE articles SET id=?").run(secondId);
  const next = await f.watch();
  for (const result of [initial,next]) {
    result.violations.push({key:"other",severity:"warning",summary:"한".repeat(30000)});
  }
  await runWithRuntimeD1Bindings(f.bindings, async () => {
    await recordWatchdogEventsToD1(initial,new Date(f.ago(1)));
    await recordWatchdogEventsToD1(next,f.now);
  });
  assert.deepEqual(f.ops.rows("admin_ops_events").map(row => {
    const raw = String(row.detail);
    assert.ok(Buffer.byteLength(raw) < 65536);
    const event = JSON.parse(raw);
    assert.equal(event.omittedOtherViolations,true);
    assert.deepEqual(event.violations.map((v: {key:string}) => v.key),[parity]);
    return event.publicationParity.snapshot.mismatches[0].articleId;
  }),[articleId,secondId]);
});

test("stage corroboration stays bounded and indexed even for a burst of protected articles",async t => {
  const f = fixture(t);
  await f.judgment();
  for (let i=0; i<12; i++) {
    const id = "other-"+i;
    f.core.db.prepare(`INSERT INTO articles(id,source_key,jurisdiction,institution_name,content_type,original_url,
      canonical_url,original_language,discovered_at,status,slug,source_metadata,created_at,updated_at,content_hash,summarized_at)
      SELECT ?,source_key,jurisdiction,institution_name,content_type,original_url,?,original_language,
      discovered_at,status,?,source_metadata,created_at,updated_at,content_hash,summarized_at FROM articles WHERE id=?`)
      .run(id,id,id,articleId);
  }
  const p = (await f.health()).publication;
  assert.equal(p.unexplainedParityMismatchCount,13);
  assert.equal(p.snapshot?.omittedMismatches,5);
  const jobs = f.ingest.queries.filter(sql => sql.includes("j.idempotency_key IN"));
  const rechecks = f.core.queries.filter(sql => sql.includes("AS checked"));
  assert.equal(jobs.length,4);
  assert.equal(rechecks.length,1);
  for(const [db,sql] of [[f.ingest,jobs[0]],[f.core,rechecks[0]]] as const) {
    const plan = db.db.prepare("EXPLAIN QUERY PLAN "+sql).all(...Array(sql.split("?").length-1).fill("fixture"));
    assert.doesNotMatch(plan.map(row=>row.detail).join("\n"),/\bSCAN\b/u);
  }
});
