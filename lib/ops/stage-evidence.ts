import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { REMOVAL_AUTHORITY_POLICY, sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { currentGenerations, e2eRows, type GenerationRow } from "@/lib/cloudflare/e2e/generation-state";
import { CURRENT_OUTBOX_SQL } from "@/lib/cloudflare/e2e/search-repair-dispatcher";
import { buildIngestStageIdempotencyKey, isIngestStage } from "@/lib/cloudflare/ingest-stages/contracts";
import { articleReviewSql, receiptReviewJoins } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { terminalFrom, terminalMatchesEvent, type Terminal } from "@/lib/cloudflare/ingest-stages/dead-letter-guard";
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
      g.policy_version,g.discovery_candidate_id,g.source_evidence_ref,b.source_artifact_hash,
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
type Failure = Terminal & { matched: number };

// Inventory includes discovery and every source. A cap or failed read must
// not silently drop new, changed or unattributed failures.
async function inventory(db: D1RuntimeDatabase) {
  return watchdogRows<Failure>(db, `SELECT j.id,j.stage,j.source_key,j.article_id,j.source_version,j.content_hash,
      j.idempotency_key,j.created_at,j.completed_at,j.last_failure_retryable,j.last_error_code,
      CASE WHEN j.last_error_summary='official_source_unavailable' THEN j.last_error_summary END last_error_summary,
      j.claimed_fencing_token,j.payload_ref,e.id event_id,(${terminalMatchesEvent}) matched
    ${terminalFrom}
    WHERE j.status='dead_letter' LIMIT ${failureLimit + 1}`);
}

async function classify(db: StageDatabases, jobs: Failure[], now: string) {
  const signals = emptySignals();
  const reviewed: ReviewedTerminal[] = [];
  function track(j: Failure, reason: ReviewedTerminal["reason"]) {
    signals[reason]++;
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
  const receipts = await readStageReceipts(db, ids, now);
  // These few non-article NeuRIS cases have a different identity model.
  // Cap special reviews independently of the bulk indexed article reads.
  let remaining = 10;
  for (const j of jobs) {
    if (j.matched !== 1 || !isIngestStage(j.stage) || !isIncrementalSourceKey(j.source_key ?? undefined)
      || j.source_key === "us-scotus" || !(Date.parse(j.created_at) <= Date.parse(j.completed_at!) && Date.parse(j.completed_at!) <= Date.parse(now))
      || !/^[a-f0-9]{64}$/.test(j.content_hash) || !j.source_version || !j.last_error_code
      || j.idempotency_key !== buildIngestStageIdempotencyKey({ articleId: j.article_id, stage: j.stage,
        sourceVersion: j.source_version, contentHash: j.content_hash })) {
      signals.unknown++;
      continue;
    }
    if (j.source_key === "de-bverfg" && j.article_id.startsWith("native:") && ["crawl","translate"].includes(j.stage)) {
      if (remaining-- <= 0) { signals.unknown++; continue; }
      const { reason } = await assessDeadLetter(db, j, now);
      const kind = disposition(reason);
      // An exhausted transport failure still needs attention. A proven
      // official-body wait is a separate observation, not an active fault.
      if (reason === "transport_wait") signals.externalWait++;
      else if (kind === "success") track(j, "recovery");
      else if (kind === "external_wait") track(j, "externalWait");
      else if (kind === "policy_hold") track(j, "policyHold");
      else signals.unresolved++;
      continue;
    }
    const a = byId.get(j.article_id), r = receipts.get(j.article_id);
    if (!a || a.source_key !== j.source_key || j.source_version !== j.content_hash
      || !reviewedCodes[j.stage]?.includes(j.last_error_code)) signals.unresolved++;
    else if (a.content_hash !== j.content_hash) {
      if (r) changed.push({ job: j, article: a, receipt: r });
      else signals.unresolved++;
    } else if (a.owner_id && ["translate","public-judgment"].includes(j.stage)) track(j, "duplicate");
    else if (a.awaiting === 1 && j.stage === "translate" && j.source_key === "es-tribunal-constitucional") track(j, "externalWait");
    else if (!a.history || !a.version_hash || !r || r.generation_id !== a.generation_id || r.source_key !== j.source_key
      || !(Date.parse(String(r.verified_at)) > Date.parse(j.completed_at!))) signals.unresolved++;
    else if (a.state === "withdrawn" && r.result === "withdrawal_verified") track(j, "policyHold");
    else if (historicalJob(j) && r.policy_version === HISTORY_POLICY) {
      try {
        if (await currentHistoricalReceipt(core, r)) track(j, "duplicate");
        else signals.unresolved++;
      } catch { signals.unresolved++; }
    }
    else if (a.state === "published" && a.eligible && r.result === "completed_verified"
      && (j.stage !== "public-judgment" || Date.parse(String(r.approved_at)) > Date.parse(j.completed_at!))
      && (j.stage !== "publish" || Date.parse(String(r.created_at)) > Date.parse(j.completed_at!))) track(j, "recovery");
    else signals.unresolved++;
  }
  if (changed.length) {
    const successors = await readSuccessors(db.ingest, changed);
    if (successors.size && JSON.stringify(owners) !== JSON.stringify(await readOwners()))
      throw Error("health.owner_changed");
    for (const { job } of changed) {
      if (successors.has(job.id)) track(job, "superseded");
      else signals.unresolved++;
    }
  }
  return { signals, reviewed };
}

// Alerting is a current operational signal only. No M4 resolution, approval,
// retry or deletion is implied. Incomplete evidence never silences an alert.
export async function readStageFailureReview(db: StageDatabases, now: string) {
  const jobs = await inventory(db.ingest);
  if (jobs.length > failureLimit) return {
    summary: { total: null, atLeast: jobs.length, bySource: null, currentSignals: null, open: null, alerting: null },
    reviewed: [] as ReviewedTerminal[],
  };
  const bySource = INCREMENTAL_SOURCE_KEYS.map(sourceKey => ({
    sourceKey, count: jobs.filter(job => job.source_key === sourceKey).length,
  }));
  const review = jobs.length ? await classify(db, jobs, now).catch(() => null)
    : { signals: emptySignals(), reviewed: [] };
  if (jobs.length && JSON.stringify(jobs) !== JSON.stringify(await inventory(db.ingest))) throw Error("health.inventory_changed");
  const currentSignals = review?.signals ?? null;
  const open = currentSignals ? currentSignals.unresolved + currentSignals.policyHold + currentSignals.externalWait
    + currentSignals.superseded + currentSignals.unknown : null;
  const alerting = review ? jobs.length - review.reviewed.length : null;
  return { summary: { total: jobs.length, atLeast: jobs.length, bySource, currentSignals, open, alerting },
    reviewed: review?.reviewed ?? [] };
}

export async function readStageFailures(db: StageDatabases, now: string) {
  return (await readStageFailureReview(db, now)).summary;
}
