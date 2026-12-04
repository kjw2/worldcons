import assert from "node:assert/strict";
import test from "node:test";
import { SqliteD1 } from "./helpers/e2e-core-fixture";
import { validSummary } from "./helpers/e2e-m4-summary";
import { readSpainOfficialAdvisorySnapshot, type NativeCrawlerBindings } from "../workers/async-pipeline/src/native-crawler";
import { parseSpainNoticeRecheckCommand, recheckSpanishOfficialNotice } from "../workers/async-pipeline/src/spain-official-notice-recheck";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HJ = 32159;
const URL = "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32159";
const DATE = "2026-10-05T00:00:00.000Z";
const NOW = "2026-12-04T01:00:00.000Z";
const title = "AUTO 57/2026, 2026-10-05";
const notice = "Este auto no incorpora doctrina constitucional.";
const payload = {
  ID: HJ, TIPO_RESOLUCION: "AUTO", NUMERO_RESOLUCION: 57, ANNO_RESOLUCION: 2026,
  FECHA_REGISTRO: "05/10/2026 0:00:00", CONTENIDO_IRRELEVANTE_PARA_INTERNET: false,
  RESOLUCIONES_ANTECEDENTES: [{ TEXTO: "Antecedentes del caso oficial. ".repeat(160) }],
  RESOLUCIONES_FUNDAMENTOS: [{ TEXTO: "Fundamentos juridicos de la resolucion. ".repeat(120) }],
  RESOLUCIONES_DICTAMEN: [{ TEXTO: "Se resuelve el recurso." }],
};
const bindings = {} as NativeCrawlerBindings;
function fetcher(value: Record<string, unknown>): typeof fetch {
  return async request => {
    const url = String(request);
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /\nCrawl-delay: 0");
    if (url.endsWith("/Resolucion/Api/json/" + HJ))
      return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    throw Error("fixture_unexpected_url");
  };
}
async function fixture(t: { after(fn: () => void): void }, riskFlags: string[] = [], contentOverride?: string) {
  const core = new SqliteD1();
  t.after(() => core.close());
  const official = await readSpainOfficialAdvisorySnapshot(HJ,bindings,{fetch:fetcher(payload)});
  const content = contentOverride ?? official.text;
  const metadata = {
    hjId:String(HJ),notice,review:{required:true,reason:"official_metadata_requires_review"},
    dateValidation:{ok:true},collection:{sourceTextAvailable:true,sourceUrlVerified:true,publishable:true,strategy:"fetch"},
    collectionSafety:{publishable:true,contenidoIrrelevanteParaInternet:false}
  };
  const summary={...validSummary,originalTitle:title,riskFlags};
  core.db.prepare(
    "INSERT INTO articles (id,source_key,jurisdiction,institution_name,content_type,original_url,canonical_url,original_language,"+
    "original_title,original_published_at,discovered_at,fetched_at,status,slug,translation_status,cleaned_text,content_hash,"+
    "summary_json,source_metadata,created_at,updated_at,review_state,lifecycle_revision,lifecycle_collection_state,"+
    "lifecycle_processing_state,lifecycle_review_state,lifecycle_attention_state) "+
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(ID,"es-tribunal-constitucional","Spain","Tribunal Constitucional","order",
    URL,URL,"es",title,DATE,NOW,NOW,"summarized","fixture-spain-auto-57","translated",content,
    official.contentHash,JSON.stringify(summary),JSON.stringify(metadata),NOW,NOW,
    "summarized",4,"source_text_ready","complete","needs_review","clear");
  const current=()=>core.db.prepare("SELECT * FROM articles WHERE id=?").get(ID) as Record<string, unknown>;
  const run=(apply:boolean, currentPayload:Record<string,unknown>=payload) =>
    recheckSpanishOfficialNotice({coreDb:core,bindings,articleId:ID,apply,now:NOW,fetch:fetcher(currentPayload)});
  return {core,official,run,current,summary,metadata};
}

test("Spanish notice correction is only an exact IAM-controlled batch command", () => {
  const value={schemaVersion:1,mode:"recheck-official-notice-batch",action:"apply",limit:20};
  assert.equal(parseSpainNoticeRecheckCommand(value).ok,true);
  for(const invalid of [{...value,limit:25},{...value,action:"publish"},{...value,humanApproval:true},
    {...value,limit:0}, {...value,mode:"force-release"}])
    assert.equal(parseSpainNoticeRecheckCommand(invalid).ok,false);
});

test("non-doctrinal advisory does not block a substantive, unrestricted official HJ source", async () => {
  const current = await readSpainOfficialAdvisorySnapshot(HJ,bindings,{fetch:fetcher({...payload,AVISO:notice})});
  assert.equal(current.explicitlyRestricted,false);
  assert.equal(current.advisory,notice);
  assert.equal(current.candidate.metadata.review,undefined);
  assert.ok(current.text.length > 2000);
  const restricted = await readSpainOfficialAdvisorySnapshot(HJ,bindings,{fetch:fetcher({...payload,
    CONTENIDO_IRRELEVANTE_PARA_INTERNET:true})});
  assert.equal(restricted.explicitlyRestricted,true);
  assert.equal((restricted.candidate.metadata.review as {required?:boolean})?.required,true);
  const empty = await readSpainOfficialAdvisorySnapshot(HJ,bindings,{fetch:fetcher({
    ...payload,AVISO:notice,RESOLUCIONES_ANTECEDENTES:[],RESOLUCIONES_FUNDAMENTOS:[],RESOLUCIONES_DICTAMEN:[]
  })});
  assert.equal(empty.text.length,0);
});

test("real SQLite atomically repairs only obsolete machine notice; preserves original and summary", async t => {
  const f=await fixture(t);
  const baseline=f.current();
  assert.equal((await f.run(false)).state,"eligible");
  assert.deepEqual(f.current(),baseline,"preview may not mutate D1");
  const applied=await f.run(true);
  assert.equal(applied.state,"corrected",JSON.stringify(applied));
  const after=f.current();
  assert.equal(after.cleaned_text,baseline.cleaned_text);
  assert.equal(after.content_hash,baseline.content_hash);
  assert.equal(after.summary_json,baseline.summary_json);
  assert.equal(after.lifecycle_review_state,"unreviewed");
  assert.equal(after.review_state,"summarized");
  assert.equal(Number(after.lifecycle_revision),5);
  const newMeta=JSON.parse(String(after.source_metadata));
  assert.equal(newMeta.review,undefined);
  assert.equal(newMeta.notice,undefined);
  assert.equal(newMeta.officialNoticeRecheck.previousNotice,notice);
  assert.equal(newMeta.officialNoticeRecheck.humanApproval,false);
  assert.equal(f.core.db.prepare("SELECT COUNT(*) AS n FROM article_lifecycle_events_p2 WHERE article_id=?").get(ID)?.n,1);
  assert.equal((await f.run(true)).state,"protected_other_state");
  assert.equal(f.core.db.prepare("SELECT COUNT(*) AS n FROM article_lifecycle_events_p2 WHERE article_id=?").get(ID)?.n,1);
});

test("a current no-doctrine advisory is preserved and cannot block verified source recovery", async t => {
  const f=await fixture(t);
  assert.equal((await f.run(false,{...payload,AVISO:notice})).state,"eligible");
  const applied=await f.run(true,{...payload,AVISO:notice});
  assert.equal(applied.state,"corrected");
  const metadata=JSON.parse(String(f.current().source_metadata));
  assert.equal(metadata.notice,notice);
  assert.equal(metadata.review,undefined);
  assert.equal(metadata.officialNoticeRecheck.currentNotice,notice);
  assert.equal(metadata.officialNoticeRecheck.humanApproval,false);
  assert.equal(f.current().lifecycle_review_state,"unreviewed");
});

test("independent summary risk is reclassified without approval or text/summary changes", async t => {
  const flagged=await fixture(t,["source_text_incomplete"]);
  const before=flagged.current();
  assert.equal((await flagged.run(false)).state,"risk_reclassifiable");
  assert.deepEqual(flagged.current(),before);
  assert.equal((await flagged.run(false,{...payload,CONTENIDO_IRRELEVANTE_PARA_INTERNET:true})).state,"official_internet_restricted");
  assert.equal((await flagged.run(true)).state,"risk_reclassified");
  const after=flagged.current();
  assert.equal(after.cleaned_text,before.cleaned_text);
  assert.equal(after.content_hash,before.content_hash);
  assert.equal(after.summary_json,before.summary_json);
  assert.equal(after.lifecycle_review_state,"needs_review","risk stays independently held");
  assert.equal(after.status,"summarized");
  const metadata=JSON.parse(String(after.source_metadata));
  assert.equal(metadata.review.reason,"summary_risk_flags");
  assert.deepEqual(metadata.review.riskFlags,["source_text_incomplete"]);
  assert.equal(metadata.officialNoticeRecheck.originalReviewReason,"official_metadata_requires_review");
  assert.equal((await flagged.run(true)).state,"protected_other_state");
});

test("a legacy Spanish relevance-only flag cannot retain the obsolete doctrinal notice hold", async t=>{
  const f=await fixture(t,["constitutional_relevance_uncertain"]);
  const before=f.current();
  assert.equal((await f.run(false)).state,"eligible");
  assert.equal((await f.run(true)).state,"corrected");
  assert.equal(f.current().summary_json,before.summary_json);
  assert.equal(f.current().lifecycle_review_state,"unreviewed");
  const evidence=JSON.parse(String(f.current().source_metadata)).officialNoticeRecheck;
  assert.deepEqual(evidence.summaryRiskFlagsPreserved,["constitutional_relevance_uncertain"]);
  assert.deepEqual(evidence.summaryRiskFlagsApplicable,[]);
});

test("officially empty HJ source is tracked as awaiting text, never excluded for doctrinal novelty", async t => {
  const f=await fixture(t);
  const original=JSON.parse(String(f.current().source_metadata));
  original.collection={...original.collection,sourceTextAvailable:false,publishable:false};
  original.collectionSafety={contenidoIrrelevanteParaInternet:false,publishable:false};
  const synthetic=title+"\n"+URL;
  f.core.db.prepare("UPDATE articles SET source_metadata=?,status='metadata_only',review_state='needs_triage',"+
    "translation_status='not_required',summary_json=NULL,cleaned_text=?,content_hash=?,"+
    "lifecycle_collection_state='metadata_only',lifecycle_processing_state='not_ready',"+
    "lifecycle_review_state='needs_review',lifecycle_attention_state='active',lifecycle_attention_code='collection.metadata_only' WHERE id=?")
    .run(JSON.stringify(original),synthetic,"b".repeat(64),ID);
  const missing={...payload,AVISO:notice,RESOLUCIONES_ANTECEDENTES:[],RESOLUCIONES_FUNDAMENTOS:[],RESOLUCIONES_DICTAMEN:[]};
  const baseline=f.current();
  assert.equal((await f.run(false,missing)).state,"source_absent");
  assert.deepEqual(f.current(),baseline);
  const applied=await f.run(true,missing);
  assert.equal(applied.state,"source_absent_classified");
  const after=f.current();
  const meta=JSON.parse(String(after.source_metadata));
  assert.equal(meta.review.reason,"official_source_body_unavailable");
  assert.equal(meta.notice,notice);
  assert.equal(meta.sourceTextStatus,"awaiting_hj_full_text");
  assert.equal(after.cleaned_text,baseline.cleaned_text);
  assert.equal(after.content_hash,baseline.content_hash);
  assert.equal(after.summary_json,null);
  assert.equal(after.lifecycle_review_state,"needs_review");
  assert.equal(after.lifecycle_attention_code,"collection.metadata_only");
  assert.equal((await f.run(true,missing)).state,"protected_other_state");
});

test("an absent official body with a differing official decision date stays pending without changing stored identity", async t => {
  const f=await fixture(t);
  const metadata=JSON.parse(String(f.current().source_metadata));
  metadata.collection={...metadata.collection,sourceTextAvailable:false,publishable:false};
  metadata.collectionSafety={contenidoIrrelevanteParaInternet:false,publishable:false};
  const oldDate="2026-10-06T00:00:00.000Z";
  const oldTitle="AUTO 57/2026, 2026-10-06";
  f.core.db.prepare("UPDATE articles SET source_metadata=?,status='metadata_only',review_state='needs_triage',"+
    "translation_status='not_required',summary_json=NULL,cleaned_text=?,content_hash=?,"+
    "original_published_at=?,original_title=?,lifecycle_collection_state='metadata_only',"+
    "lifecycle_processing_state='not_ready',lifecycle_review_state='needs_review',"+
    "lifecycle_attention_state='active',lifecycle_attention_code='collection.metadata_only' WHERE id=?")
    .run(JSON.stringify(metadata),oldTitle+"\n"+URL,"c".repeat(64),oldDate,oldTitle,ID);
  const missing={...payload,AVISO:notice,RESOLUCIONES_ANTECEDENTES:[],RESOLUCIONES_FUNDAMENTOS:[],RESOLUCIONES_DICTAMEN:[]};
  const preview=await f.run(false,missing);
  assert.equal(preview.state,"source_absent");
  assert.equal(preview.dateConflict,true);
  const applied=await f.run(true,missing);
  assert.equal(applied.state,"source_absent_classified");
  assert.equal(applied.dateConflict,true);
  assert.equal(f.current().original_published_at,oldDate);
  assert.equal(f.current().original_title,oldTitle);
  assert.equal(f.current().lifecycle_review_state,"needs_review");
  const saved=JSON.parse(String(f.current().source_metadata));
  assert.equal(saved.review.reason,"official_source_body_and_date_mismatch");
  assert.equal(saved.officialNoticeRecheck.officialDecisionDate,DATE);
  assert.equal(saved.officialNoticeRecheck.originalStoredDate,oldDate);
});

test("confirmed metadata update is recognized even when the D1 write receipt omits changes", async t => {
  const f=await fixture(t,["source_text_incomplete"]);
  const prepare=f.core.prepare.bind(f.core);
  f.core.prepare=(sql:string)=>{
    const statement=prepare(sql);
    if (sql.startsWith("UPDATE articles SET source_metadata=?,updated_at=?")) {
      const original=statement.run.bind(statement);
      statement.run=async()=>{await original();return {success:true,meta:{}};};
    }
    return statement;
  };
  assert.equal((await f.run(true)).state,"risk_reclassified");
  assert.equal(JSON.parse(String(f.current().source_metadata)).review.reason,"summary_risk_flags");
});

test("recheck rejects changed official source, stale Core revision and operator decisions", async t => {
  const f=await fixture(t);
  assert.equal((await f.run(true,{...payload,RESOLUCIONES_FUNDAMENTOS:[{TEXTO:"Changed official reasons"}]})).state,"official_snapshot_changed");
  assert.equal((await f.run(true,{...payload,CONTENIDO_IRRELEVANTE_PARA_INTERNET:true})).state,"official_internet_restricted");
  assert.equal((await f.run(false,{...payload,AVISO:notice})).state,"eligible");
  f.core.db.prepare("UPDATE articles SET lifecycle_review_state='approved' WHERE id=?").run(ID);
  assert.equal((await f.run(true)).state,"protected_other_state");
});

test("a competing Core update makes the check+metadata+lifecycle batch fail closed", async t => {
  const f=await fixture(t);
  f.core.beforeBatch=()=>{ f.core.db.prepare("UPDATE articles SET updated_at=? WHERE id=?")
    .run("2026-12-04T02:00:00.000Z",ID); };
  const result=await f.run(true);
  assert.equal(result.state,"stale_or_unavailable");
  assert.equal(f.current().lifecycle_review_state,"needs_review");
  assert.equal(JSON.parse(String(f.current().source_metadata)).review.reason,"official_metadata_requires_review");
  assert.equal(f.core.db.prepare("SELECT COUNT(*) AS n FROM article_lifecycle_events_p2 WHERE article_id=?").get(ID)?.n,0);
});
