import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { publicationParitySql, parsePublicationExclusions, PUBLICATION_PARITY_CTE, CLASSIFIED_LEGACY_ONLY_CTE } from "@/lib/admin/p5/publication-parity";
import { unavailableP5HealthEvidenceFromD1 } from "@/lib/admin/p5/d1-health-repository";
import { evaluateP5Slas, evaluateP5RetirementReadiness } from "@/lib/admin/p5/evaluator";
import { resolveP5OperationalPolicy } from "@/lib/admin/p5/policy";
import { DUPLICATE_TRANSLATION_GUARD, DUPLICATE_TRANSLATION_DISPOSITION_SQL } from "@/lib/cloudflare/summary/duplicate-translation-disposition";

function fixture() {
  const db=new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE articles(id TEXT PRIMARY KEY, status TEXT, catalog_ai_stale_v4 INTEGER, source_metadata TEXT,
      source_key TEXT, lifecycle_review_state TEXT, canonical_url TEXT, content_hash TEXT, cleaned_text TEXT,
      original_published_at TEXT, original_title TEXT, original_language TEXT, updated_at TEXT,
      translation_status TEXT, review_state TEXT, error_class TEXT, translation_error_code TEXT,
      translation_error_summary TEXT, translation_next_attempt_at TEXT, lifecycle_processing_state TEXT,
      summarized_at TEXT, translated_at TEXT, summary_json TEXT);
    CREATE TABLE article_publications_p3(id TEXT PRIMARY KEY, article_id TEXT, version_id TEXT, state TEXT, revision TEXT);
    CREATE TABLE article_content_versions_p3(id TEXT PRIMARY KEY,article_id TEXT,version_role TEXT,
      source_anchor_version_id TEXT,source_content_hash TEXT,enrichment_source_content_hash TEXT,summary_json TEXT);
    CREATE TABLE case_catalog_publications_v1(article_id TEXT,state TEXT,source_anchor_version_id TEXT);
    CREATE TABLE legacy_version_freshness_classifications_v4(version_id TEXT,freshness TEXT);
    CREATE TABLE article_publication_quarantine_p3(article_id TEXT,anomaly_code TEXT);
    CREATE TABLE article_publication_quarantine_resolutions_p3(article_id TEXT,anomaly_code TEXT);
    CREATE TABLE e2e_source_policies_v1(source_key TEXT,required INTEGER);
    CREATE TABLE e2e_generation_heads_v1(article_id TEXT,generation_id TEXT);
    CREATE TABLE e2e_generations_v1(generation_id TEXT,article_id TEXT,expected_publication_state TEXT,
      expected_publication_id TEXT,expected_version_id TEXT,expected_publication_revision INTEGER);
    CREATE TABLE e2e_approval_evidence_v1(article_id TEXT);
    CREATE TABLE article_publication_history_p3(article_id TEXT,publication_id TEXT,publication_revision TEXT,to_state TEXT,to_version_id TEXT);
    INSERT INTO e2e_source_policies_v1 VALUES ('es-tribunal-constitucional',1);
  `);
  return db;
}
const base="https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32109";
const at="2026-11-09T00:00:00.000Z";
const next="2026-12-01T01:00:00.000Z";
const hash="a".repeat(64);
const meta=JSON.stringify({hjId:"32109",collection:{publishable:true,sourceUrlVerified:true,sourceTextAvailable:true}});
function article(db:DatabaseSync,id:string,opts:{source?:string,review?:string,url?:string,metadata?:string,status?:string}={}) {
  db.prepare(`INSERT INTO articles(id,status,catalog_ai_stale_v4,source_metadata,source_key,lifecycle_review_state,
    canonical_url,content_hash,cleaned_text,original_published_at,original_title,original_language,updated_at,
    translation_status,review_state,error_class,translation_error_code,translation_error_summary,translation_next_attempt_at,
    lifecycle_processing_state,summarized_at,translated_at,summary_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id,opts.status??"summarized",0,opts.metadata??meta,opts.source??"es-tribunal-constitucional",opts.review??"unreviewed",
      opts.url??base,hash,"same complete official text",at,"AUTO 32/2026","es",at,"translated","needs_triage",
      "job.stale_running","job.stale_running","previous error",at,"complete",at,at,'{"summary":"historical"}');
}
function publication(db:DatabaseSync,id:string,state:string) {
  db.prepare("INSERT INTO article_content_versions_p3 VALUES(?,?,NULL,NULL,NULL,NULL,?)").run(id+"-v",id,'{"summary":"approved"}');
  db.prepare("INSERT INTO article_publications_p3 VALUES(?,?,?,?,?)").run(id+"-p",id,id+"-v",state,"2.0");
  db.prepare("INSERT INTO article_publication_history_p3 VALUES(?,?,?,?,?)").run(id,id+"-p","2.0",state,id+"-v");
  db.prepare("INSERT INTO legacy_version_freshness_classifications_v4 VALUES(?,'current')").run(id+"-v");
}
test("operational classifier requires evidence, preserves raw mismatch and quarantine, never discounts explicit-only",()=>{
  const db=fixture();
  try {
    article(db,"owner"); publication(db,"owner","published");
    article(db,"source-only",{source:"de-bverfg",review:"needs_review",metadata:JSON.stringify({collection:{publishable:true},catalog:{sourceOnly:1}})});
    article(db,"review",{review:"needs_review"});
    article(db,"draft"); publication(db,"draft","draft");
    article(db,"withdrawn"); publication(db,"withdrawn","withdrawn");
    db.exec("INSERT INTO e2e_generation_heads_v1 VALUES('withdrawn','g'); INSERT INTO e2e_generations_v1 VALUES('g','withdrawn','withdrawn','withdrawn-p','withdrawn-v',2)");
    article(db,"alias",{url:base+"?ACTION=disposiciones-citadas"});
    article(db,"approval-without-publication",{review:"needs_review"});
    db.exec("INSERT INTO e2e_approval_evidence_v1 VALUES('approval-without-publication')");
    article(db,"wrong-alias",{url:base+"?ACTION=other"});
    db.exec("UPDATE articles SET cleaned_text='different' WHERE id='wrong-alias'");
    article(db,"unproven-withdrawal"); publication(db,"unproven-withdrawal","withdrawn");
    article(db,"explicit-only",{metadata:'{"collection":{"publishable":false}}'}); publication(db,"explicit-only","published");
    db.exec("INSERT INTO article_publication_quarantine_p3 VALUES('owner','x'),('owner','y'); INSERT INTO article_publication_quarantine_resolutions_p3 VALUES('owner','x')");
    const row=db.prepare(publicationParitySql(false,true)).get()!;
    assert.equal(row.parity_mismatch_count,9);
    assert.equal(row.explained_legacy_only_count,5);
    assert.equal(row.quarantine_count,1);
    const parsed=parsePublicationExclusions(row.exclusion_reasons,row.explained_legacy_only_count,Number(row.parity_mismatch_count))!;
    assert.deepEqual(parsed.exclusionReasons,{source_only_review:1,protected_review:1,protected_draft:1,protected_withdrawn:1,verified_alias:1});
    assert.equal(parsed.unexplainedParityMismatchCount,4);
    const raw=db.prepare(publicationParitySql(true,false)).get()!;
    assert.equal(raw.parity_mismatch_count,9);
    assert.notEqual(raw.legacy_digest,raw.explicit_digest);
    assert.equal(raw.explained_legacy_only_count,undefined);
  } finally {db.close();}
});
test("SLA classification leaves full retirement gate unchanged and malformed evidence fails closed",()=>{
  const e=unavailableP5HealthEvidenceFromD1(at,next,"operational");
  e.available=true;
  e.publication={...e.publication,parityMismatchCount:37,quarantineCount:0,...parsePublicationExclusions('{"protected_review":37}',37,37)!};
  const policy=resolveP5OperationalPolicy({});
  const value=()=>evaluateP5Slas(e,policy).find(x=>x.key==="publication.parity")?.value;
  assert.equal(value(),0);
  e.publication.quarantineCount=1; assert.equal(value(),1);
  e.publication.quarantineCount=0;
  e.scope="full"; assert.equal(value(),37);
  const report=evaluateP5RetirementReadiness({evidence:e,policy,observationStart:at,observationEnd:next,flags:{},observationSampleRate:1,now:new Date(next)});
  assert.equal(report.gates.find(x=>x.key==="parity.p0_p3")?.passed,false);
  e.scope="operational"; e.publication.unexplainedParityMismatchCount=1; assert.equal(value(),37);
  for(const bad of ['{"protected_review":36}','{"unknown":37}','[]','invalid','{"protected_review":-1}'])
    assert.equal(parsePublicationExclusions(bad,37,37),undefined);
});
test("one-pass membership parity is equivalent to both EXCEPT directions and legacy-only classification",()=>{
  const db=fixture();
  try {
    const baseline=(full:boolean,classify:boolean)=>publicationParitySql(full,classify)
      .replace(PUBLICATION_PARITY_CTE,PUBLICATION_PARITY_CTE.replace(/mismatch AS MATERIALIZED \([\s\S]*$/u,`mismatch AS MATERIALIZED (
        SELECT article_id FROM (SELECT article_id FROM legacy_public EXCEPT SELECT article_id FROM explicit_public)
        UNION ALL
        SELECT article_id FROM (SELECT article_id FROM explicit_public EXCEPT SELECT article_id FROM legacy_public)
      )`))
      .replace(CLASSIFIED_LEGACY_ONLY_CTE,CLASSIFIED_LEGACY_ONLY_CTE
        .replace("FROM mismatch m CROSS JOIN articles a ON a.id=m.article_id","FROM mismatch m JOIN articles a ON a.id=m.article_id")
        .replace("WHERE m.legacy_only=1","WHERE m.article_id IN (SELECT article_id FROM legacy_public)"));
    const verify=()=>{
      for(const full of [false,true])for(const classify of [false,true]){
        const old=db.prepare(baseline(full,classify)).get();
        const next=db.prepare(publicationParitySql(full,classify)).get();
        assert.deepEqual(next,old);
      }
    };
    verify(); // empty
    article(db,"both");publication(db,"both","published");verify();
    article(db,"legacy-only",{review:"needs_review"});verify();
    article(db,"explicit-only",{metadata:'{"collection":{"publishable":false}}'});publication(db,"explicit-only","published");verify();
    // Equal counts must not hide opposing identity mismatches.
    const equalCounts=db.prepare(publicationParitySql(false,true)).get()!;
    assert.equal(equalCounts.legacy_public_count,equalCounts.explicit_public_count);
    assert.equal(equalCounts.parity_mismatch_count,2);
    assert.equal(equalCounts.explained_legacy_only_count,1);
    article(db,"duplicate-side");publication(db,"duplicate-side","published");
    db.exec("INSERT INTO article_publications_p3 VALUES ('duplicate-p','duplicate-side','duplicate-side-v','published','3')");
    verify(); // EXCEPT uses set semantics even if duplicate rows exist.
    db.exec("INSERT INTO article_publication_quarantine_p3 VALUES ('both','x')");
    verify();
  } finally {db.close();}
});
test("duplicate translation repair is conditional, idempotent, and preserves prior evidence",()=>{
  const db=fixture();
  try {
    article(db,"owner"); publication(db,"owner","published");
    article(db,"alias",{url:base+"?ACTION=disposiciones-citadas",status:"failed_summary"});
    db.exec("UPDATE articles SET translation_status='pending' WHERE id='alias'");
    const guard=["alias",at,"owner",at,"owner-v"];
    const preview=()=>db.prepare("SELECT a.id FROM articles a WHERE "+DUPLICATE_TRANSLATION_GUARD).all(...guard);
    const apply=()=>db.prepare(DUPLICATE_TRANSLATION_DISPOSITION_SQL).all("owner","owner-v",next,next,...guard);
    const beforeOwner=db.prepare("SELECT * FROM articles WHERE id='owner'").get();
    const beforeAlias=db.prepare("SELECT * FROM articles WHERE id='alias'").get()!;
    const beforePub=db.prepare("SELECT * FROM article_publications_p3").all();
    assert.equal(preview().length,1);
    db.exec("UPDATE articles SET cleaned_text='different' WHERE id='alias'"); assert.equal(apply().length,0);
    db.exec("UPDATE articles SET cleaned_text='same complete official text',updated_at='changed' WHERE id='alias'"); assert.equal(apply().length,0);
    db.prepare("UPDATE articles SET updated_at=? WHERE id='alias'").run(at);
    db.exec("UPDATE article_publications_p3 SET state='withdrawn' WHERE article_id='owner'"); assert.equal(apply().length,0);
    db.exec("UPDATE article_publications_p3 SET state='published' WHERE article_id='owner'");
    db.exec("INSERT INTO e2e_approval_evidence_v1 VALUES('alias')"); assert.equal(apply().length,0);
    db.exec("DELETE FROM e2e_approval_evidence_v1 WHERE article_id='alias'");
    assert.equal(apply().length,1); assert.equal(apply().length,0);
    const after=db.prepare("SELECT * FROM articles WHERE id='alias'").get()!;
    assert.equal(after.translation_status,"not_required");
    assert.equal(after.translation_next_attempt_at,null);
    assert.equal(after.translation_error_code,"e2e.duplicate_official_case");
    for(const key of ["status","review_state","error_class","lifecycle_review_state","lifecycle_processing_state","summary_json","summarized_at","translated_at","cleaned_text"])
      assert.equal(after[key],beforeAlias[key],key);
    const m=JSON.parse(String(after.source_metadata));
    assert.equal(m.collection.publishable,false);
    assert.equal(m.collection.sourceUrlVerified,true);
    assert.equal(m.duplicateTranslationDisposition.canonicalArticleId,"owner");
    assert.equal(m.duplicateTranslationDisposition.previousErrorCode,"job.stale_running");
    assert.equal(m.duplicateTranslationDisposition.previousTranslationStatus,"pending");
    assert.deepEqual(db.prepare("SELECT * FROM articles WHERE id='owner'").get(),beforeOwner);
    assert.deepEqual(db.prepare("SELECT * FROM article_publications_p3").all(),beforePub);
  } finally {db.close();}
});
