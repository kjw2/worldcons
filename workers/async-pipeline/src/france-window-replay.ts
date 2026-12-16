import { canonicalJson } from "@/lib/backfill/canonical-json";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import { readTerminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { captureDiscoverySnapshot, readDiscoverySnapshot, type DiscoveryBucket } from "@/lib/cloudflare/ingest-stages/discovery-coverage";
import { dispatchIngestStagePass, type IngestStageQueueSender } from "@/lib/cloudflare/ingest-stages/dispatcher";
import { FR_WINDOW_ACTOR, FR_WINDOW_ANCHOR, FR_WINDOW_HASH, FR_WINDOW_SOURCE as source,
  franceReplayGuard, franceReplayWindow } from "@/lib/cloudflare/ingest-stages/france-window-guard";
import { redriveIngestStageDeadLetter } from "@/lib/cloudflare/ingest-stages/redrive";
import { discoverFranceLegifrance, franceApiCandidateIdentity } from "./france-legifrance";
import type { IngestStageHandlerContext } from "./ingest-stage-consumer";
import type { NativeCrawlerBindings, NativeStageCandidate } from "./native-crawler";

export { franceReplayWindow };
type Command = { jobId: string; seal: string | null };
type Bindings = { core: D1RuntimeDatabase; ingest: D1RuntimeDatabase; search: D1RuntimeDatabase;
  bucket: DiscoveryBucket; crawler: NativeCrawlerBindings };
const ref = (seal: string) => "stages/ingest-discovery-replay/" + source + "/" + seal + ".json";
const schema = "worldcons.france-window.v1";
function check(value: unknown, code: string): asserts value {
  if (!value) throw Error("france.window_" + code);
}

export function parseFranceWindow(value: unknown): Command | null {
  const p = value as Record<string,unknown> | null;
  if (p?.mode !== "inspect-france-window" && p?.mode !== "retry-france-window") return null;
  const retry = p.mode === "retry-france-window";
  check(Object.keys(p).sort().join() === (retry ? "jobId,mode,seal" : "jobId,mode") &&
    typeof p.jobId === "string" && franceReplayWindow(p.jobId) &&
    (!retry || (typeof p.seal === "string" && /^[a-f0-9]{64}$/u.test(p.seal))), "command");
  return { jobId: p.jobId, seal: retry ? String(p.seal) : null };
}

async function read(bucket: DiscoveryBucket, key: string) {
  const bytes = await (await bucket.get(key))?.arrayBuffer();
  check(bytes && bytes.byteLength < 256000, "artifact");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

// Count equality alone cannot detect a swapped ID, moved decision or reused URL.
export async function inventoryKeys(rows: NativeStageCandidate[], w: {from:string;to:string}) {
  const ids = new Set<string>(), urls = new Set<string>();
  const keys: string[] = [];
  for (const candidate of rows) {
    const item = franceApiCandidateIdentity(candidate);
    check(item.date >= w.from && item.date <= w.to && !ids.has(item.id) && !urls.has(candidate.url), "inventory");
    ids.add(item.id);
    urls.add(candidate.url);
    keys.push(await sha256Canonical(candidate));
  }
  return keys.sort();
}

async function anchor(db: D1RuntimeDatabase, bucket: DiscoveryBucket, w: {from:string;to:string}) {
  const snap = await readDiscoverySnapshot(db, bucket, FR_WINDOW_ANCHOR);
  check(snap?.sourceKey === source && snap.items.length === 74 &&
    await sha256Canonical(snap) === FR_WINDOW_HASH, "anchor");
  const rows = snap.items.map(i => i.candidate);
  const keys = await inventoryKeys(rows, w);
  check(keys.join() === snap.items.map(i => i.snapshotHash).sort().join(), "anchor_candidates");
  return { rows, keys };
}

// Publication existence is distinct from field accuracy. Record legacy metadata
// discrepancies explicitly, without modifying a version, a title or the index.
async function verifyOwners(db: Pick<Bindings,"core"|"search">, rows: NativeStageCandidate[]) {
  const owners = await e2eRows(db.core, `SELECT a.id,a.canonical_url url,p.version_id,v.content_hash,
    substr(v.original_published_at,1,10) day FROM articles a JOIN article_publications_p3 p ON p.article_id=a.id
    JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id
    WHERE a.source_key=? AND a.lifecycle_collection_state='source_text_ready' AND p.state='published'
      AND v.source_key=a.source_key AND v.canonical_url=a.canonical_url AND length(v.cleaned_text)>0
      AND a.canonical_url IN (SELECT value FROM json_each(?)) ORDER BY a.id`,
    source,JSON.stringify(rows.map(c=>c.url)));
  const index = await e2eRows(db.search, `SELECT d.article_id,d.checksum,d.case_numbers,substr(d.original_published_at,1,10) day
    FROM search_documents d JOIN search_fts f ON f.article_id=d.article_id
    WHERE d.source_key=? AND d.publication_state='published' AND length(d.checksum)>0
    AND length(f.search_text)>0 AND f.search_text=d.search_text AND f.case_numbers=d.case_numbers
    AND d.article_id IN (SELECT value FROM json_each(?)) ORDER BY d.article_id`,source,JSON.stringify(owners.map(o=>o.id)));
  const byUrl = new Map(owners.map(o=>[o.url,o]));
  const byId = new Map(index.map(i=>[i.article_id,i]));
  check(owners.length === rows.length && byUrl.size === rows.length &&
    index.length === rows.length && byId.size === rows.length, "owner_count");
  const links: [string,string][] = [], dates: string[] = [], dockets: string[] = [];
  for (const c of rows) {
    const owner = byUrl.get(c.url), hit = owner && byId.get(owner.id);
    check(owner && hit && typeof owner.id === "string" && hit.day === owner.day, "missing_owner");
    const item = franceApiCandidateIdentity(c);
    if (owner.day !== item.date) dates.push(item.id);
    if (!String(hit.case_numbers).split("\n").includes(item.caseNumber)) dockets.push(item.id);
    links.push([await sha256Canonical(c),owner.id]);
  }
  return { links, dates, dockets, publicationHash: await sha256Canonical([owners,index]) };
}

type Proof = Awaited<ReturnType<typeof verifyOwners>> & {
  jobId:string; schema:string; guard:string; observedAt:string; anchorHash:string;
  from:string; to:string; inventoryHash:string;
};
async function verifiedProof(bucket: DiscoveryBucket, seal: string, id: string, keys: string[]) {
  const p = await read(bucket,ref(seal)) as Proof;
  const w = franceReplayWindow(id);
  check(w && p.schema === schema && p.jobId === id && p.from === w.from && p.to === w.to &&
    p.anchorHash === FR_WINDOW_HASH && p.inventoryHash === await sha256Canonical(keys) &&
    p.links.length === keys.length && p.links.map(l=>l[0]).sort().join() === keys.join() &&
    new Set(p.links.map(l=>l[1])).size === keys.length && await sha256Canonical(p) === seal, "invalid_receipt");
  return p;
}

export async function runFranceWindow(db: Bindings, cmd: Command, queue: IngestStageQueueSender) {
  const job = await readTerminal(db.ingest, cmd.jobId);
  const now = new Date().toISOString();
  const w = franceReplayWindow(cmd.jobId);
  const guard = job && await franceReplayGuard(job, now);
  check(w && job && guard && (await e2eRows(db.ingest,guard.sql,...guard.args)).length === 1, "ineligible");
  check(await sha256Canonical(await read(db.bucket,job.payload_ref!)) ===
    await sha256Canonical({sourceKey:source,limit:1}), "request");
  const {rows,keys} = await anchor(db.ingest,db.bucket,w);
  if (!cmd.seal) {
    const live = await discoverFranceLegifrance(db.crawler,fetch,w.from,w.to);
    const observedAt = new Date().toISOString();
    const liveKeys = await inventoryKeys(live,w);
    check(liveKeys.join() === keys.join(), "listing_changed");
    const coverage = await verifyOwners(db,rows);
    const proof: Proof = { schema, jobId:job.id, ...w, observedAt, guard:guard.token,
      anchorHash:FR_WINDOW_HASH, inventoryHash:await sha256Canonical(liveKeys), ...coverage };
    const seal = await sha256Canonical(proof);
    await db.bucket.put(ref(seal),new TextEncoder().encode(canonicalJson(proof)),{httpMetadata:{contentType:"application/json"}});
    await verifiedProof(db.bucket,seal,job.id,keys);
    return { state:"inspected",jobId:job.id,...w,observedAt,seal,count:keys.length,
      inventoryHash:proof.inventoryHash,publicationHash:proof.publicationHash,dates:proof.dates,dockets:proof.dockets };
  }
  const receipt = await verifiedProof(db.bucket,cmd.seal,job.id,keys);
  const age = Date.parse(now) - Date.parse(receipt.observedAt);
  const current = await verifyOwners(db,rows);
  check(age >= 0 && age < 3600000 && receipt.guard === guard.token &&
    receipt.publicationHash === current.publicationHash &&
    await sha256Canonical(receipt.links) === await sha256Canonical(current.links), "stale");
  const redrive = await redriveIngestStageDeadLetter(db.ingest,{jobId:job.id,stage:"discovery",operatorId:FR_WINDOW_ACTOR,
    reason:"fr-window-v1 " + cmd.seal, expectedFencingToken:"8", franceWindowReplay:true, reviewToken:guard.token, now});
  if (redrive.outcome !== "redriven") return { state:redrive.outcome,jobId:job.id };
  const sent = await dispatchIngestStagePass({ingestDb:db.ingest,queue,stage:"discovery",jobId:job.id,limit:1,
    workerId:"fr-window:"+job.id,leaseSeconds:300,now:new Date().toISOString(),scheduled:{freshOnly:false,sources:[source]}});
  return {state:"redriven",jobId:job.id,seal:cmd.seal,enqueued:sent.enqueued,dispatchFailures:sent.failed};
}

// Reuse content-addressed candidates only after matching every byte of the new
// inventory. The original attempt dates remain on the job, capture time is real.
export async function consumeFranceWindow(ctx: IngestStageHandlerContext, bucket: DiscoveryBucket, clock: ()=>string) {
  const {job,ingestDb,coreDb} = ctx;
  const w = franceReplayWindow(job.id);
  check(w && job.source_key === source && job.stage === "discovery" && job.status === "leased" &&
    job.source_version === "discovery-request-v1:" + w.to && job.attempt_count > 8 && job.max_attempts === 16 &&
    job.claimed_fencing_token === String(job.attempt_count) && ctx.message.fencingToken === job.claimed_fencing_token, "lease");
  const ledger = await e2eRows(ingestDb, `SELECT * FROM ingest_stage_redrive_records
    WHERE job_id=? AND outcome='redriven' LIMIT 2`,job.id);
  const record = ledger[0];
  check(ledger.length === 1 && record.operator_id === FR_WINDOW_ACTOR && record.stage === job.stage &&
    record.previous_status === "dead_letter" && record.previous_attempt_count === 8 &&
    record.previous_fencing_token === "8" && record.previous_error_code === "ingest_stage.discovery_failed" &&
    record.idempotency_key === job.idempotency_key && /^fr-window-v1 [a-f0-9]{64}$/u.test(String(record.reason)), "ledger");
  const seal = String(record.reason).split(" ")[1];
  const {rows,keys} = await anchor(ingestDb,bucket,w);
  const proof = await verifiedProof(bucket,seal,job.id,keys);
  const age = Date.parse(String(record.created_at)) - Date.parse(proof.observedAt);
  check(age >= 0 && age < 3600000, "expired");
  const snapshot = await captureDiscoverySnapshot(ingestDb,coreDb,bucket,
    {jobId:job.id, fencingToken:ctx.message.fencingToken, now:ctx.now, clock},
    {sourceKey:source,candidates:rows,recheckLimit:0,rangeDays:180,coveredOnly:new Map(proof.links),
      window:"CONSTIT re-observed on " + proof.observedAt + " for " + w.from + " through " + w.to,
      evidenceRef:ref(seal),coverage:"api-window"});
  return {status:"succeeded" as const,resultRef:"discovery-snapshot:"+job.id+":"+snapshot.items.length,registerNext:false};
}
