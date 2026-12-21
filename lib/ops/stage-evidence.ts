import { websiteOwnerId, websiteOwnerRef } from "@/lib/cloudflare/ingest-stages/german-owner";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { transportSuccessor } from "@/lib/cloudflare/ingest-stages/german-transport";
import { readHjWaits } from "./stage-hj-waits";
import { courtWaits, nextOfficialCheck } from "@/lib/cloudflare/ingest-stages/official-wait";
import { stageException, type ExceptionJob, type StageProof } from "./stage-exceptions";
import { REMOVAL_AUTHORITY_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { currentGenerations, e2eRows, type GenerationRow } from "@/lib/cloudflare/e2e/generation-state";
import { CURRENT_OUTBOX_SQL } from "@/lib/cloudflare/e2e/search-repair-dispatcher";
import { buildIngestStageIdempotencyKey, isIngestStage } from "@/lib/cloudflare/ingest-stages/contracts";
import { articleReviewSql, receiptReviewJoins } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { bverfgDecisionIdentity, bverfgOfficialDecisionUrl } from "@/lib/ingest/official-source-verify";
import { digestText, terminalFrom, terminalMatchesEvent } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
import { assessDeadLetter, disposition, reviewedCodes } from "@/lib/cloudflare/ingest-stages/dead-letter-review";
import { currentHistoricalReceipt, historicalJob, HISTORY_POLICY } from "@/lib/cloudflare/e2e/german-publication-snapshot";
import { INCREMENTAL_SOURCE_KEYS, isIncrementalSourceKey } from "@/lib/ingest/incremental";
import { readSuccessors } from "./stage-successor";
import { watchdogRows } from "./watchdog-staged";

export interface StageDatabases {
  ingest: D1RuntimeDatabase;
  core: D1RuntimeDatabase | null;
  search: D1RuntimeDatabase | null;
}

// Evidence of the current verification receipt and matching Search fence.
// Never fetch bodies, FTS text or vectors on this path. Only M4 exact review
// recomputes fingerprints and can classify a terminal job as resolved.
export async function readStageReceipts(db: StageDatabases, ids: string[], now: string) {
  const { core, search } = db;
  const articles = [...new Set(ids)];
  if (!articles.length) return new Map<string, GenerationRow>();
  if (!core || !search || articles.length > 128) throw Error("health.receipts_unavailable");
  const heads = await currentGenerations(core, articles, { jsonBatching: true });
  const keys = [...heads.values()].filter(g => g.input_current).map(g => g.generation_id);
  const read = () => e2eRows(core, `SELECT g.article_id,g.generation_id,g.source_key,g.created_at,b.created_at approved_at,
      g.expected_version_id,g.policy_version,g.discovery_candidate_id,g.source_evidence_ref,b.source_artifact_hash,
      e.verified_at,e.result,e.applied_fence,e.document_fingerprint,e.fts_fingerprint,e.evidence_id,
      e.evidence_document,e.verification_fence
    ${receiptReviewJoins}
    WHERE g.generation_id IN (SELECT value FROM json_each(?)) AND ${CURRENT_OUTBOX_SQL}
      AND json_extract(e.evidence_document,'$.generationId')=g.generation_id
      AND json_extract(e.evidence_document,'$.result')=e.result
      AND json_extract(e.evidence_document,'$.verifiedAt')=e.verified_at
      AND json_extract(e.evidence_document,'$.approvalKey')=g.approval_key
      AND json_extract(e.evidence_document,'$.documentFingerprint')=e.document_fingerprint
      AND json_extract(e.evidence_document,'$.ftsFingerprint')=e.fts_fingerprint
      AND e.verified_at<=? ORDER BY g.generation_id LIMIT 129`, JSON.stringify(keys), now);
  const receipts = await read();
  const guards = await e2eRows(search, `SELECT g.*, d.article_id IS NOT NULL present
    FROM e2e_search_generation_guards_v1 g LEFT JOIN search_documents d ON d.article_id=g.article_id
    WHERE g.article_id IN (SELECT value FROM json_each(?)) LIMIT 129`, JSON.stringify(articles));
  if (receipts.length > keys.length || JSON.stringify(receipts) !== JSON.stringify(await read())) throw Error("health.receipts_changed");
  const byId = new Map(guards.map(row => [row.article_id, row]));
  const matches = new Map<string, typeof receipts[number]>();
  for (const r of receipts) {
    const id = String(r.article_id), h = heads.get(id), g = byId.get(id);
    const removed = h?.expected_publication_state === "withdrawn";
    const proof = JSON.parse(String(r.evidence_document));
    if (!h?.input_current || !g || h.generation_id !== r.generation_id || g.generation_id !== r.generation_id
      || g.generation_seq !== h.generation_seq || g.version_id !== h.expected_version_id
      || g.version_revision !== h.expected_version_revision || g.publication_id !== h.expected_publication_id
      || g.publication_revision !== h.expected_publication_revision || g.publication_state !== h.expected_publication_state
      || g.policy_version !== h.policy_version || g.projection_input_hash !== h.projection_input_hash
      || g.fencing_token !== r.applied_fence || g.document_fingerprint !== r.document_fingerprint
      || g.fts_fingerprint !== r.fts_fingerprint || g.tombstone !== Number(removed) || g.present !== Number(!removed)
      || !(Date.parse(String(r.verified_at)) <= Date.parse(now)) || proof.schema !== "worldcons.verification.v1"
      || proof.articleId !== id || proof.versionId !== h.expected_version_id || proof.generationSeq !== h.generation_seq
      || proof.publicationId !== h.expected_publication_id || proof.publicationRevision !== h.expected_publication_revision
      || proof.versionRevision !== h.expected_version_revision || proof.policyVersion !== h.policy_version
      || proof.appliedFence !== r.applied_fence || proof.verificationFence !== r.verification_fence
      || proof.projectionInputHash !== h.projection_input_hash || await sha256Canonical(proof) !== r.evidence_id
      || (removed ? h.policy_version !== REMOVAL_AUTHORITY_POLICY || r.result !== "withdrawal_verified"
        : h.expected_publication_state !== "published" || r.result !== "completed_verified")) continue;
    matches.set(id, r);
  }
  return matches;
}

const failureLimit = 96;
const emptySignals = () => ({ recovery: 0, duplicate: 0, policyHold: 0, externalWait: 0, superseded: 0, unresolved: 0, unknown: 0 });
// Private to one evaluation. Never expose job keys in public metrics.
export interface ReviewedTerminal {
  id: string;
  source: string;
  stage: string;
  fence: string;
  completed: string;
  code: string;
  key: string;
  reason: "recovery" | "superseded" | "duplicate" | "policyHold" | "externalWait";
}
type Failure = ExceptionJob;

// Inventory includes discovery and every source. A cap or failed read must
// not silently drop new, changed or unattributed failures.
async function inventory(db: D1RuntimeDatabase) {
  return watchdogRows<Failure>(db, `SELECT j.id,j.stage,j.source_key,j.article_id,j.source_version,j.content_hash,
      j.attempt_count,j.max_attempts,
      (SELECT min(ev.occurred_at) FROM ingest_stage_job_events ev WHERE ev.job_id=j.id
        AND ev.event_type IN ('job_retry_scheduled','job_dead_lettered')) first_failure,
      j.idempotency_key,j.created_at,j.completed_at,j.last_failure_retryable,j.last_error_code,
      CASE WHEN j.last_error_summary IN ('official_source_unavailable','official_identity','existing_owner_source_mismatch')
        THEN j.last_error_summary END last_error_summary,
      j.claimed_fencing_token,j.payload_ref,e.id event_id,(${terminalMatchesEvent}) matched
    ${terminalFrom}
    WHERE j.status='dead_letter' LIMIT ${failureLimit + 1}`);
}

// Only a completed handoff for this attempt may connect two stages.
function handoff(parent:"c"|"n", child:"n"|"j"|"t") {
  return `EXISTS (SELECT 1 FROM ingest_stage_job_events ev
      WHERE ev.id='job-advanced:'||${parent}.id||':'||${parent}.claimed_fencing_token AND ev.job_id=${parent}.id
        AND ev.stage=${parent}.stage AND ev.event_type='job_stage_advanced' AND ev.fencing_token=${parent}.claimed_fencing_token
        AND ev.occurred_at=${parent}.completed_at AND json_extract(ev.safe_details,'$.nextStage')=${child}.stage
        AND json_extract(ev.safe_details,'$.nextKey')=${child}.idempotency_key)`;
}

async function courtQuarantines(db: D1RuntimeDatabase) {
  const rows = await e2eRows(db, `SELECT c.id crawlId,n.id normalizeId,c.completed_at checked,j.id job,j.last_error_summary reason
    ${terminalFrom}
    JOIN ingest_stage_jobs n ON n.id=substr(j.source_version,16) AND j.source_version='neuris-auto-v1:'||n.id
      AND n.source_key=j.source_key AND n.article_id=j.article_id AND n.stage='normalize' AND n.status='succeeded'
      AND n.completed_at=j.created_at AND n.result_ref=j.payload_ref AND n.content_hash=j.content_hash
      AND n.source_version='bverfg-neuris-normalize-private-v1'
      AND n.payload_ref='stages/private-neuris/bverfg-neuris-private-v1/receipt/'||j.content_hash||'.json'
    JOIN ingest_stage_jobs c ON c.article_id=j.article_id AND c.source_key=j.source_key AND c.stage='crawl'
      AND c.status='succeeded' AND c.result_ref=n.payload_ref AND c.completed_at=n.created_at
      AND c.payload_ref='stages/ingest-discovery/de-bverfg/'||c.content_hash||'.json'
    WHERE j.source_key='de-bverfg' AND j.stage='translate' AND j.status='dead_letter'
      AND j.last_failure_retryable=0 AND (${terminalMatchesEvent})
      AND ((j.last_error_code='neuris.identity_or_source_review_required' AND j.last_error_summary='official_identity')
        OR (j.last_error_code='neuris.existing_owner_source_mismatch' AND j.last_error_summary='existing_owner_source_mismatch'))
      AND ${handoff("c","n")} AND ${handoff("n","j")} LIMIT ${failureLimit + 1}`);
  const result = new Map<string,GenerationRow>();
  for (const row of rows) {
    if (result.has(String(row.job)) || rows.length>failureLimit) throw Error("health.ambiguous_court_evidence");
    result.set(String(row.job),row);
  }
  return result;
}

// A changed court receipt must lead to verified search or to the exact
// pre-existing website version. A duplicate never earns a new publication.
async function courtSuccessor(db: StageDatabases, job: Failure, now: string) {
  const [row] = await e2eRows(db.ingest, `SELECT c.id crawl,n.id normalized,t.result_ref owner,
      t.idempotency_key job_key,t.created_at started,t.completed_at finished,t.source_version,t.content_hash,s.result_ref generation,
      EXISTS(SELECT 1 FROM ingest_stage_job_events ev WHERE ev.id='job-succeeded:'||t.id||':'||t.claimed_fencing_token
        AND ev.job_id=t.id AND ev.stage=t.stage AND ev.event_type='job_succeeded'
        AND ev.fencing_token=t.claimed_fencing_token AND ev.occurred_at=t.completed_at) confirmed
    FROM ingest_stage_jobs c
    JOIN ingest_stage_jobs n ON n.article_id=c.article_id AND n.source_key=c.source_key
      AND n.stage='normalize' AND n.status='succeeded' AND n.payload_ref=c.result_ref
      AND n.created_at>=c.completed_at AND n.payload_ref='stages/private-neuris/bverfg-neuris-private-v1/receipt/'||n.content_hash||'.json'
    JOIN ingest_stage_jobs t ON t.article_id=n.article_id AND t.source_key=n.source_key
      AND t.stage='translate' AND t.source_version='neuris-auto-v1:'||n.id
      AND t.status='succeeded' AND t.created_at=n.completed_at AND t.content_hash=n.content_hash AND t.payload_ref=n.result_ref
    LEFT JOIN ingest_stage_jobs s ON s.article_id=t.result_ref AND s.source_key=t.source_key
      AND s.stage='search' AND s.status='succeeded' AND s.source_version=t.source_version
      AND s.content_hash=t.content_hash AND s.completed_at>=t.completed_at AND s.completed_at<=?
    WHERE c.article_id=? AND c.status='succeeded' AND c.source_key=? AND ${handoff("n","t")}
      AND ((c.created_at>? AND n.content_hash<>? AND ${handoff("c","n")}
        AND c.id=(SELECT id FROM ingest_stage_jobs WHERE article_id=c.article_id AND stage='crawl'
          ORDER BY created_at DESC,id DESC LIMIT 1))
      OR (n.source_version='bverfg-neuris-archive-recheck-v1' AND n.created_at>?
        AND n.claimed_by LIKE 'worldcons-ingest:%' AND t.claimed_by LIKE 'worldcons-ingest:%'
        AND EXISTS(SELECT 1 FROM ingest_stage_jobs orig WHERE orig.article_id=c.article_id
          AND orig.stage='normalize' AND orig.source_key=c.source_key AND orig.status='succeeded'
          AND orig.source_version='bverfg-neuris-normalize-private-v1'
          AND orig.payload_ref=c.result_ref AND orig.content_hash=n.content_hash AND orig.created_at=c.completed_at)
        AND NOT EXISTS(SELECT 1 FROM ingest_stage_jobs newer WHERE newer.article_id=c.article_id
          AND newer.stage IN ('normalize','crawl') AND newer.created_at>n.created_at)))
    ORDER BY n.created_at DESC LIMIT 1`,
    now, job.article_id, job.source_key, job.completed_at, job.content_hash, job.completed_at);
  if (!row || row.confirmed!==1 || !(Date.parse(String(row.finished))<=Date.parse(now))) return;
  const website=websiteOwnerId(String(row.owner));
  if (website && db.core) {
    const key=buildIngestStageIdempotencyKey({articleId:job.article_id,stage:"translate",
      sourceVersion:String(row.source_version),contentHash:String(row.content_hash)});
    if (key!==row.job_key) return;
    const [a]=await e2eRows(db.core, `WITH reviewed AS (${articleReviewSql} WHERE a.id=?)
      SELECT r.*,p.updated_at published FROM reviewed r
      JOIN article_publications_p3 p ON p.article_id=r.id AND p.version_id=r.version_id`,website);
    if (!a?.history || !a.eligible || a.source_key!==job.source_key || a.state!=="published" ||
        !(Date.parse(String(a.published))<=Date.parse(String(row.started))) ||
        row.owner!==await websiteOwnerRef(key,{owner:website,url:String(a.canonical_url),
          version:String(a.version_id),hash:String(a.version_hash)})) return;
    const receipt=(await readStageReceipts(db,[website],now)).get(website);
    if (receipt?.source_key===job.source_key && receipt.result==="completed_verified" &&
        receipt.expected_version_id===a.version_id && receipt.generation_id===a.generation_id)
      return {duplicate:true,receipt,anchor:{ articleId:website,normalizeId:row.normalized,crawlId:row.crawl }};
    return;
  }
  if (!/^[a-f0-9-]{36}$/.test(String(row.owner))) return;
  const owner = String(row.owner);
  const receipt = (await readStageReceipts(db,[owner],now)).get(owner);
  if (receipt?.source_key === job.source_key && receipt?.result === "completed_verified"
      && receipt.discovery_candidate_id === job.article_id && row.generation === "generation:" + receipt.generation_id
      && Date.parse(String(receipt.verified_at)) > Date.parse(job.completed_at!)) {
    return { receipt, anchor:{ articleId:owner, normalizeId:row.normalized, crawlId:row.crawl } };
  }
}

// The same court URL may have been captured by a separate discovery item.
// Require its immutable identity, committed promotion, publication and live search fence.
async function verifiedCourtArchive(db:StageDatabases, job:Failure, now:string) {
  if (!db.core || job.stage!=="crawl" || job.last_failure_retryable!==1 ||
      !/^crawler\.(?:court_(?:html|robots)_)?http_525$/.test(job.last_error_code??"")) return;
  const [item]=await e2eRows(db.ingest,`SELECT canonical_url FROM ingest_discovery_items_v1
    WHERE candidate_id=? AND crawl_job_id=? AND snapshot_hash=? AND artifact_ref=? AND status='reserved' LIMIT 1`,
    job.article_id,job.id,job.content_hash,job.payload_ref);
  if (!item) return;
  const url=String(item.canonical_url), id=bverfgDecisionIdentity(url);
  if (!id || url!==bverfgOfficialDecisionUrl(id.ecli,id.publishedAt.slice(0,10)) ||
    job.article_id!=="native:"+(await digestText("de-bverfg\u001f"+url)).slice(0,32)) return;
  const [a]=await e2eRows(db.core,`SELECT p.article_id,p.normalize_job_id,u.version_id,
      json_extract(a.source_metadata,'$.neurisPromotion.crawlJobId') AS crawl
    FROM bverfg_neuris_promotions_v1 p
    JOIN articles a ON a.id=p.article_id AND a.source_key='de-bverfg' AND a.canonical_url=p.canonical_url
    JOIN article_publications_p3 u ON u.article_id=a.id AND u.state='published'
    WHERE p.ecli=? AND p.decision_date=? AND p.promoted_at>?
      AND json_extract(a.source_metadata,'$.neurisPromotion.evidenceHash')=p.evidence_hash
      AND json_extract(a.source_metadata,'$.neurisPromotion.officialSource.url')=?
      AND json_extract(a.source_metadata,'$.neurisPromotion.officialSource.comparison')='equal'
      AND json_extract(a.source_metadata,'$.neurisPromotion.officialSource.state')='fetched'`,
    id.ecli.toLowerCase(),id.publishedAt.slice(0,10),job.completed_at,url);
  if (!a) return;
  const receipt=(await readStageReceipts(db,[String(a.article_id)],now)).get(String(a.article_id));
  if (receipt?.source_key!=="de-bverfg" || receipt.result!=="completed_verified" ||
      receipt.expected_version_id!==a.version_id || !receipt.discovery_candidate_id) return;
  const [done]=await e2eRows(db.ingest,`SELECT n.id FROM ingest_stage_jobs n
    JOIN ingest_stage_jobs c ON c.id=? AND c.source_key=n.source_key AND c.article_id=n.article_id
      AND c.stage='crawl' AND c.status='succeeded' AND c.result_ref=n.payload_ref
    JOIN ingest_stage_jobs s ON s.source_version='neuris-auto-v1:'||n.id AND s.article_id=?
      AND s.stage='search' AND s.status='succeeded' AND s.result_ref=? AND s.content_hash=n.content_hash
    WHERE n.id=? AND n.source_key='de-bverfg' AND n.stage='normalize' AND n.status='succeeded'
      AND n.article_id=? AND s.completed_at BETWEEN n.completed_at AND ?`,
    a.crawl,a.article_id,"generation:"+receipt.generation_id,a.normalize_job_id,receipt.discovery_candidate_id,now);
  if (done) return {receipt,anchor:{articleId:a.article_id,crawlId:a.crawl,normalizeId:a.normalize_job_id}};
}

async function classify(db: StageDatabases, jobs: Failure[], now: string) {
  const signals = emptySignals();
  const reviewed: ReviewedTerminal[] = [];
  const proofs = new Map<string,StageProof>();
  function track(j: Failure, reason: ReviewedTerminal["reason"], evidence:Omit<StageProof,"reason">={}) {
    signals[reason]++;
    const proof={reason,...evidence};
    proofs.set(j.id,proof);
    if (reason==="externalWait" && stageException(j,proof,now).alert) return;
    reviewed.push({ id: j.id, source: j.source_key!, stage: j.stage, fence: j.claimed_fencing_token!,
      completed: j.completed_at!, code: j.last_error_code!, key: j.idempotency_key, reason });
  }
  const ids = [...new Set(jobs.map(j => j.article_id).filter(id => /^[a-f0-9-]{36}$/.test(id)))];
  if (!db.core || !db.search) throw Error("health.authority_unavailable");
  const core = db.core;
  const readOwners = () => e2eRows(core, articleReviewSql +
    " WHERE a.id IN (SELECT value FROM json_each(?)) ORDER BY a.id LIMIT 97", JSON.stringify(ids));
  const owners = ids.length ? await readOwners() : [];
  const changed: { job: Failure; article: GenerationRow; receipt: GenerationRow }[] = [];
  const byId = new Map(owners.map(row => [row.id, row]));
  const aliases=owners.flatMap(a=>typeof a.owner_id==="string"?[a.owner_id]:[]);
  const receipts = await readStageReceipts(db, [...ids,...aliases], now);
  const privateIds=owners.filter(o=>o.owner_id || o.awaiting===1).map(o=>o.id);
  const unexpected=new Set(privateIds.length ? (await e2eRows(db.search,`SELECT article_id FROM search_documents
    WHERE article_id IN (SELECT value FROM json_each(?)) LIMIT 97`,JSON.stringify(privateIds))).map(d=>d.article_id) : []);
  const waits=jobs.some(j=>j.last_error_summary==="official_source_unavailable") ? await courtWaits(db.ingest) : null;
  const quarantines=jobs.some(j=>j.source_key==="de-bverfg" &&
    (j.last_error_summary==="official_identity" || j.last_error_summary==="existing_owner_source_mismatch"))
    ? await courtQuarantines(db.ingest) : null;
  // inventory() already bounds the complete set by failureLimit. A second
  // cutoff would make a valid NeuRIS finding depend on SQLite row order.
  for (const j of jobs) {
    if (j.matched !== 1 || !isIngestStage(j.stage) || !isIncrementalSourceKey(j.source_key ?? undefined)
      || j.source_key === "us-scotus" || !(Date.parse(j.created_at) <= Date.parse(j.completed_at!) && Date.parse(j.completed_at!) <= Date.parse(now))
      || !/^[a-f0-9]{64}$/.test(j.content_hash) || !j.source_version || !j.last_error_code
      || j.idempotency_key !== buildIngestStageIdempotencyKey({ articleId: j.article_id, stage: j.stage,
        sourceVersion: j.source_version, contentHash: j.content_hash })) {
      signals.unknown++;
      proofs.set(j.id,{reason:"unknown"});
      continue;
    }
    if (j.source_key === "de-bverfg" && j.article_id.startsWith("native:") && ["crawl","translate"].includes(j.stage)) {
      const recovered = await transportSuccessor(db.ingest,j,now);
      if (recovered) { track(j,"recovery",{anchor:recovered}); continue; }
      const archived = await verifiedCourtArchive(db,j,now);
      if (archived) { track(j,"recovery",archived); continue; }
      const { reason,anchor } = await assessDeadLetter(db, j, now);
      const kind = disposition(reason);
      // An exhausted transport failure still needs attention. A proven
      // official-body wait is a separate observation, not an active fault.
      const wait=waits?.get(j.article_id);
      if (reason === "transport_wait" || reason === "official_source_wait") {
        const owner = await courtSuccessor(db,j,now);
        if (owner && "duplicate" in owner) { track(j,"duplicate",owner); continue; }
      }
      if (reason === "transport_wait") signals.unresolved++;
      else if (kind === "success") track(j, "recovery", {anchor});
      else if (kind === "external_wait" && wait?.job===j.id && Date.parse(wait.checked)<=Date.parse(now))
        track(j, "externalWait", {anchor:{...anchor,crawlId:wait.crawl},next:wait.next,checked:wait.checked});
      else if (reason === "official_source_wait" && !wait || reason === "identity_unconfirmed" && quarantines?.has(j.id)) {
        const held=quarantines?.get(j.id);
        const successor = await courtSuccessor(db,j,now);
        if (successor) track(j, "duplicate" in successor ? "duplicate" : "superseded",successor);
        else {
          signals.unresolved++;
          if (held && held.reason===j.last_error_summary && Date.parse(String(held.checked))<=Date.parse(j.created_at)
              && /^stages\/private-neuris\/bverfg-neuris-normalize-private-v1\/[a-f0-9]{64}\.json$/.test(j.payload_ref??""))
            proofs.set(j.id,{reason:"unresolved",anchor:held,checked:String(held.checked)});
        }
      }
      else if (kind === "policy_hold") track(j, "policyHold",{anchor});
      else signals.unresolved++;
      continue;
    }
    const a = byId.get(j.article_id), r = receipts.get(j.article_id);
    if (!a || unexpected.has(j.article_id) || a.source_key !== j.source_key || j.source_version !== j.content_hash
      || !reviewedCodes[j.stage]?.includes(j.last_error_code)) signals.unresolved++;
    else if (a.content_hash !== j.content_hash) {
      if (r) changed.push({ job: j, article: a, receipt: r });
      else signals.unresolved++;
    } else if (a.owner_id && ["translate","public-judgment"].includes(j.stage)) {
      const ownerReceipt=receipts.get(String(a.owner_id));
      if(ownerReceipt?.source_key===j.source_key && ownerReceipt?.result==="completed_verified")
        track(j,"duplicate",{owner:a,receipt:ownerReceipt});
      else signals.unresolved++;
    } else if (a.awaiting === 1 && j.stage === "translate" && j.source_key === "es-tribunal-constitucional") {
      const checked=String(a.fetched_at??"");
      if(Date.parse(checked)<=Date.parse(now))track(j,"externalWait",{owner:a,next:nextOfficialCheck(checked,false),checked});
      else signals.unresolved++;
    }
    else if (!a.history || !a.version_hash || !r || r.generation_id !== a.generation_id || r.source_key !== j.source_key
      || !(Date.parse(String(r.verified_at)) > Date.parse(j.completed_at!))) signals.unresolved++;
    else if (a.state === "withdrawn" && r.result === "withdrawal_verified") track(j, "policyHold",{owner:a,receipt:r});
    else if (historicalJob(j) && r.policy_version === HISTORY_POLICY) {
      try {
        if (await currentHistoricalReceipt(core, r)) track(j, "duplicate",{owner:a,receipt:r});
        else signals.unresolved++;
      } catch { signals.unresolved++; }
    }
    else if (a.state === "published" && a.eligible && r.result === "completed_verified"
      && (j.stage !== "public-judgment" || Date.parse(String(r.approved_at)) > Date.parse(j.completed_at!))
      && (j.stage !== "publish" || Date.parse(String(r.created_at)) > Date.parse(j.completed_at!))) track(j, "recovery",{owner:a,receipt:r});
    else signals.unresolved++;
  }
  if (changed.length) {
    const successors = await readSuccessors(db.ingest, changed);
    for (const { job,article,receipt } of changed) {
      if (successors.has(job.id)) track(job, "superseded",{owner:article,receipt});
      else signals.unresolved++;
    }
  }
  if (ids.length && JSON.stringify(owners)!==JSON.stringify(await readOwners())) throw Error("health.owner_changed");
  const records=jobs.map(job=>stageException(job,proofs.get(job.id)??{reason:"unresolved"},now));
  return { signals, reviewed, records };
}

// Alerting is a current operational signal only. No M4 resolution, approval,
// retry or deletion is implied. Incomplete evidence never silences an alert.
async function observeTerminals(db: StageDatabases, now: string) {
  const jobs = await inventory(db.ingest);
  if (jobs.length > failureLimit) return {
    summary: { total: null, atLeast: jobs.length, bySource: null, currentSignals: null, open: null, alerting: null },
    reviewed: [] as ReviewedTerminal[], records:null,
  };
  const bySource = INCREMENTAL_SOURCE_KEYS.map(sourceKey => ({
    sourceKey, count: jobs.filter(job => job.source_key === sourceKey).length,
  }));
  const review = jobs.length ? await classify(db, jobs, now).catch(() => null)
    : { signals: emptySignals(), reviewed: [], records:[] };
  if (jobs.length && JSON.stringify(jobs) !== JSON.stringify(await inventory(db.ingest))) throw Error("health.inventory_changed");
  const currentSignals = review?.signals ?? null;
  const open = currentSignals ? currentSignals.unresolved + currentSignals.policyHold + currentSignals.externalWait
    + currentSignals.superseded + currentSignals.unknown : null;
  const alerting = review ? jobs.length - review.reviewed.length : null;
  return { summary: { total: jobs.length, atLeast: jobs.length, bySource, currentSignals, open, alerting },
    reviewed: review?.reviewed ?? [], records:review?.records??null };
}

export async function readStageFailureReview(db: StageDatabases, now: string) {
  const { summary,reviewed }=await observeTerminals(db,now);
  return {summary,reviewed};
}

/** Authenticated operations and the read-only audit only. */
export async function readStageExceptionRegister(db: StageDatabases, now:string) {
  const {summary,records}=await observeTerminals(db,now);
  if(!records || summary.total!==records.length || records.filter(x=>x.alert).length!==summary.alerting)
    throw Error("exceptions.incomplete_inventory");
  const hjWaits = await readHjWaits(db,now);
  const hjAlerting = hjWaits.filter(x=>x.alert).length;
  return {observedAt:now, summary, hjWaits, hjAlerting, requiresAttention:summary.alerting!==0 || hjAlerting>0,
    records:records.filter(r=>r.kind!=="recovery").sort((a,b)=>a.jobId.localeCompare(b.jobId))};
}

export async function readStageFailures(db: StageDatabases, now: string) {
  return (await readStageFailureReview(db, now)).summary;
}
