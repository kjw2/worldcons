import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import type { LlmCompletionResult } from "@/lib/ai/client";
import { normalizeSummaryCandidate, SummarySchema } from "@/lib/ai/schema";
import { canonicalJson } from "@/lib/backfill/canonical-json";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import type { IngestStageRawBucket } from "./ingest-stage-handlers";

export const NEURIS_AI_RECOVERY_POLICY = "bverfg-neuris-ai-recovery-v1";
const PREFIX = "stages/private-neuris/ai-response-v1/";
const HASH = /^[a-f0-9]{64}$/u;
const MAX_RECEIPT_BYTES = 256 * 1024;
type Row = Record<string, unknown>;
export type NeurisRecoveryEvidence = {
  articleId: string; normalizeJobId: string; evidenceHash: string; bodySha256: string; normalizedRef: string;
};
type RecoveryState = "prepared" | "request_started" | "response_archived" | "result_committed"
  | "response_rejected" | "outcome_unknown" | "legacy_outcome_unknown";
export type NeurisAiRecoveryInspection = {
  state: RecoveryState; responseAvailable: boolean; errorCode?: string;
  requestStartedAt?: string; requestFence?: string; requestLeaseExpiresAt?: string; requestId?: string;
};
type Seal = NeurisRecoveryEvidence & {
  approvalHash: string; requestHash: string; sourceInputHash: string;
  claimedAt: string; expiresAt: string; stageJobId: string;
};
type Receipt = {
  payload: NeurisRecoveryEvidence & {
    schema: typeof NEURIS_AI_RECOVERY_POLICY; approvalHash: string; requestHash: string; sourceInputHash: string;
    requestTokenHash: string; receivedAt: string; completion: LlmCompletionResult;
  };
  receiptHash: string;
  receiptMac: string;
};

function obj(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
function json(value: unknown): Row {
  try { return typeof value === "string" ? obj(JSON.parse(value)) : obj(value); }
  catch { throw Error("neuris.invalid_ai_recovery_receipt"); }
}
function hex(bytes: ArrayBuffer | Uint8Array) {
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
}
function unhex(value: string) {
  return Uint8Array.from(value.match(/../gu) ?? [], part => parseInt(part, 16));
}
function receiptKey(token: string) {
  return crypto.subtle.importKey("raw", unhex(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
function tokenHash(token: string) {
  return sha256Canonical({ schema: NEURIS_AI_RECOVERY_POLICY, requestToken: token });
}
async function rows(db: D1RuntimeDatabase, sql: string, ...values: unknown[]) {
  try { return await e2eRows(db, sql, ...values); }
  catch { throw Error("neuris.ai_recovery_storage_unavailable"); }
}

async function sealFor(evidence: NeurisRecoveryEvidence, claim: Row): Promise<Seal | null> {
  const approval = json(claim.approval), review = obj(approval.review);
  if (review.authorizationKind !== "scheduled_pipeline" || review.recoveryPolicy !== NEURIS_AI_RECOVERY_POLICY)
    return null; // Absence is never proof that an older provider call was not sent.
  if (!HASH.test(String(claim.approval_hash)) || await sha256Canonical(approval) !== claim.approval_hash ||
      Object.entries(evidence).some(([key, value]) => review[key] !== value) ||
      claim.article_id !== evidence.articleId || claim.normalize_job_id !== evidence.normalizeJobId ||
      claim.evidence_hash !== evidence.evidenceHash || claim.body_sha256 !== evidence.bodySha256 ||
      claim.normalized_ref !== evidence.normalizedRef || review.scope !== "ai" || review.decision !== "approve" ||
      !HASH.test(String(review.requestHash)) || !HASH.test(String(review.sourceInputHash)) ||
      typeof review.stageJobId !== "string" ||
      !Number.isFinite(Date.parse(String(claim.claimed_at))) ||
      !(Date.parse(String(review.expiresAt)) > Date.parse(String(claim.claimed_at)))) {
    throw Error("neuris.invalid_ai_recovery_receipt");
  }
  return { ...evidence, approvalHash: String(claim.approval_hash), requestHash: String(review.requestHash),
    sourceInputHash: String(review.sourceInputHash),
    claimedAt: String(claim.claimed_at), expiresAt: String(review.expiresAt), stageJobId: review.stageJobId };
}

export function neurisAiResponseRef(seal: Pick<Seal, "articleId" | "approvalHash" | "requestHash">) {
  return PREFIX + seal.articleId + "/" + seal.approvalHash + "/" + seal.requestHash + ".json";
}
async function readAttempt(core: D1RuntimeDatabase, seal: Seal) {
  const [row] = await rows(core, "SELECT * FROM bverfg_neuris_ai_attempts_v1 WHERE article_id=?", seal.articleId);
  if (row && (row.approval_hash !== seal.approvalHash || row.request_hash !== seal.requestHash ||
      row.evidence_hash !== seal.evidenceHash || row.body_sha256 !== seal.bodySha256 ||
      row.normalized_ref !== seal.normalizedRef || row.stage_job_id !== seal.stageJobId))
    throw Error("neuris.invalid_ai_recovery_receipt");
  return row;
}
async function readReceipt(bucket: IngestStageRawBucket, seal: Seal, attempt: Row | undefined): Promise<Receipt | null> {
  let object;
  try { object = await bucket.get(neurisAiResponseRef(seal)); }
  catch { throw Error("neuris.ai_recovery_storage_unavailable"); }
  if (!object) return null;
  let bytes: ArrayBuffer;
  try { bytes = await object.arrayBuffer(); }
  catch { throw Error("neuris.ai_recovery_storage_unavailable"); }
  if (!bytes.byteLength || bytes.byteLength > MAX_RECEIPT_BYTES) throw Error("neuris.invalid_ai_recovery_receipt");
  let envelope: Row;
  try { envelope = obj(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch { throw Error("neuris.invalid_ai_recovery_receipt"); }
  const p = obj(envelope.payload), completion = obj(p.completion);
  if (!attempt || !HASH.test(String(attempt.request_token)) || p.schema !== NEURIS_AI_RECOVERY_POLICY ||
      Object.entries({ ...seal, claimedAt: undefined, expiresAt: undefined, stageJobId: undefined })
        .filter(([, value]) => value !== undefined).some(([key, value]) => p[key] !== value) ||
      p.requestTokenHash !== await tokenHash(String(attempt.request_token)) || !HASH.test(String(envelope.receiptHash)) ||
      await sha256Canonical(p) !== envelope.receiptHash ||
      !HASH.test(String(envelope.receiptMac)) ||
      !await crypto.subtle.verify("HMAC", await receiptKey(String(attempt.request_token)),
        unhex(String(envelope.receiptMac)), new TextEncoder().encode(canonicalJson(p))) ||
      (attempt.receipt_hash != null && attempt.receipt_hash !== envelope.receiptHash) ||
      (attempt.response_ref != null && attempt.response_ref !== neurisAiResponseRef(seal)) ||
      completion.provider !== "cloudflare-ai-gateway" || typeof completion.content !== "string" ||
      !completion.content.trim() || typeof completion.model !== "string" ||
      !(Date.parse(String(p.receivedAt)) >= Date.parse(String(attempt.request_started_at))) ||
      !(Date.parse(String(p.receivedAt)) >= Date.parse(seal.claimedAt)) ||
      !(Date.parse(String(p.receivedAt)) < Date.parse(seal.expiresAt))) {
    throw Error("neuris.invalid_ai_recovery_receipt");
  }
  return envelope as unknown as Receipt;
}

export async function inspectNeurisAiRecovery(core: D1RuntimeDatabase, bucket: IngestStageRawBucket,
  evidence: NeurisRecoveryEvidence, claim: Row, now = new Date().toISOString()): Promise<NeurisAiRecoveryInspection> {
  const seal = await sealFor(evidence, claim);
  if (!seal) return { state: "legacy_outcome_unknown", responseAvailable: false, errorCode: "neuris.ai_recovery_legacy_unknown" };
  const attempt = await readAttempt(core, seal);
  const receipt = await readReceipt(bucket, seal, attempt);
  const details = attempt ? {
    ...(typeof attempt.request_started_at === "string" ? { requestStartedAt: attempt.request_started_at } : {}),
    ...(typeof attempt.request_fence === "string" ? { requestFence: attempt.request_fence } : {}),
    ...(typeof attempt.request_lease_expires_at === "string" ? { requestLeaseExpiresAt: attempt.request_lease_expires_at } : {}),
    ...(typeof attempt.response_request_id === "string" ? { requestId: attempt.response_request_id } : {}),
  } : {};
  if (receipt) return { state: attempt?.state === "result_committed" ? "result_committed" :
    attempt?.state === "response_rejected" ? "response_rejected" : "response_archived",
    responseAvailable: true, ...details, ...(attempt?.error_code ? { errorCode: String(attempt.error_code) } : {}) };
  if (!attempt) return { state: "prepared", responseAvailable: false };
  if (attempt.state === "request_started" && !(Date.parse(String(attempt.request_lease_expires_at)) > Date.parse(now)))
    return { state: "outcome_unknown", responseAvailable: false, ...details, errorCode: "neuris.ai_recovery_outcome_unknown" };
  return { state: attempt.state as RecoveryState, responseAvailable: false, ...details,
    ...(attempt.error_code ? { errorCode: String(attempt.error_code) } : {}) };
}

async function markFailure(core: D1RuntimeDatabase, seal: Seal, state: "outcome_unknown" | "response_rejected",
  code: string, now: string) {
  await rows(core, `UPDATE bverfg_neuris_ai_attempts_v1 SET state=?,error_code=?,updated_at=?
    WHERE article_id=? AND approval_hash=? AND request_hash=?
      AND state IN ('request_started','outcome_unknown','response_archived','response_rejected')
      AND NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_results_v1 WHERE article_id=?)`,
    state, code, now, seal.articleId, seal.approvalHash, seal.requestHash, seal.articleId).catch(() => undefined);
}
function failure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (["summary_gateway.invalid_json", "summary_gateway.empty_response", "summary_gateway.invalid_response"].includes(message))
    return { state: "response_rejected" as const, code: "neuris.gateway_" + message.slice("summary_gateway.".length) };
  return { state: "outcome_unknown" as const, code: "neuris.ai_recovery_outcome_unknown" };
}
function summaryFrom(receipt: Receipt, originalTitle: string) {
  try {
    const completion = receipt.payload.completion;
    const parsed = SummarySchema.parse(normalizeSummaryCandidate(JSON.parse(completion.content),"de-bverfg"));
    if (!/[\uAC00-\uD7A3]/u.test(parsed.koreanTitle) ||
        !parsed.summary.coreSummary.some(line => /[\uAC00-\uD7A3]/u.test(line))) throw Error();
    const saved = { ...parsed, originalTitle,
      aiMetadata: { provider: completion.provider,
        model: /^[a-zA-Z0-9._:/-]{1,160}$/u.test(completion.model) ? completion.model : "unknown",
        generatedAt: receipt.payload.receivedAt } };
    if (JSON.stringify(saved).length > 12_000) throw Error();
    return saved;
  } catch { throw Error("neuris.ai_recovery_response_rejected"); }
}

/** At most one prepared -> request_started winner may invoke the provider.
 * A response is immutable in private R2 before D1 validation/commit. A late
 * response can be retained, but only a live stage lease may commit/reuse it.
 */
export async function runNeurisRecoverableAi(input: {
  core: D1RuntimeDatabase; bucket: IngestStageRawBucket; evidence: NeurisRecoveryEvidence; claim: Row;
  requestHash: string; sourceInputHash: string; originalTitle: string;
  stage: { jobId: string; fencingToken: string; leaseExpiresAt: string };
  request: () => Promise<LlmCompletionResult>; assertLease: () => Promise<unknown>; clock: () => string;
}) {
  const { core, bucket, evidence, claim, clock } = input;
  const seal = await sealFor(evidence, claim);
  if (!seal) throw Error("neuris.ai_recovery_legacy_unknown");
  if (seal.stageJobId !== input.stage.jobId) throw Error("neuris.invalid_ai_recovery_receipt");
  // Prompt/route changes do not invalidate an already received answer, but
  // source title/date/institution and body must still be the original input.
  if (seal.sourceInputHash !== input.sourceInputHash) throw Error("neuris.ai_recovery_request_changed");
  let attempt = await readAttempt(core, seal);
  let receipt = await readReceipt(bucket, seal, attempt);
  if (!receipt) {
    // A changed route/prompt prevents a new send. An already sent request
    // still has the same old response key and must remain recoverable.
    if ((!attempt || attempt.state === "prepared") && input.requestHash !== seal.requestHash)
      throw Error("neuris.ai_recovery_request_unavailable");
    if (!attempt) {
      await input.assertLease();
      await rows(core, `INSERT INTO bverfg_neuris_ai_attempts_v1
        (article_id,approval_hash,request_hash,evidence_hash,body_sha256,normalized_ref,stage_job_id,state,created_at,updated_at)
        SELECT article_id,approval_hash,?,evidence_hash,body_sha256,normalized_ref,?,'prepared',?,?
        FROM bverfg_neuris_ai_claims_v1 WHERE article_id=? AND approval_hash=?
          AND NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_attempts_v1 WHERE article_id=?)`,
        seal.requestHash, seal.stageJobId, clock(), clock(), seal.articleId, seal.approvalHash, seal.articleId);
      attempt = await readAttempt(core, seal);
    }
    if (!attempt) throw Error("neuris.ai_recovery_storage_unavailable");
    // A receipt may have arrived while the current worker read the attempt.
    receipt = await readReceipt(bucket, seal, attempt);
    if (!receipt) {
      if (attempt.state === "request_started") {
        if (Date.parse(String(attempt.request_lease_expires_at)) > Date.parse(clock())) throw Error("neuris.ai_request_in_flight");
        await markFailure(core, seal, "outcome_unknown", "neuris.ai_recovery_outcome_unknown", clock());
        throw Error("neuris.ai_recovery_outcome_unknown");
      }
      if (attempt.state === "response_rejected") throw Error("neuris.ai_recovery_response_rejected");
      if (attempt.state !== "prepared") throw Error("neuris.ai_recovery_outcome_unknown");
      if (!(Date.parse(clock()) < Date.parse(seal.expiresAt))) throw Error("neuris.ai_recovery_permit_expired");
      await input.assertLease();
      // Keep the response-authentication nonce in Core only. The R2 envelope
      // carries its commitment, so another valid JSON/digest cannot impersonate
      // the received response even when no journal update has succeeded yet.
      const token = hex(crypto.getRandomValues(new Uint8Array(32))), startedAt = clock();
      if (!(Date.parse(startedAt) >= Date.parse(seal.claimedAt) &&
          Date.parse(startedAt) < Date.parse(seal.expiresAt))) throw Error("neuris.ai_recovery_permit_expired");
      if (!(Date.parse(startedAt) < Date.parse(input.stage.leaseExpiresAt))) throw Error("neuris.auto_lease_invalid");
      const [won] = await rows(core, `UPDATE bverfg_neuris_ai_attempts_v1
        SET state='request_started',request_token=?,request_started_at=?,request_fence=?,request_lease_expires_at=?,updated_at=?
        WHERE article_id=? AND approval_hash=? AND request_hash=? AND state='prepared'
          AND NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_results_v1 WHERE article_id=?) RETURNING article_id`,
        token, startedAt, input.stage.fencingToken, input.stage.leaseExpiresAt, startedAt,
        seal.articleId, seal.approvalHash, seal.requestHash, seal.articleId);
      if (!won) throw Error("neuris.ai_request_in_flight");
      // The CAS result is the send authority. Do not add a fallible storage
      // read between its acknowledged success and the one provider request.
      attempt = { ...attempt, state: "request_started", request_token: token,
        request_started_at: startedAt, request_fence: input.stage.fencingToken,
        request_lease_expires_at: input.stage.leaseExpiresAt };
      const sendAt = Date.parse(clock());
      const unsent = !(sendAt < Date.parse(seal.expiresAt)) ? "neuris.ai_recovery_permit_expired" :
        !(sendAt < Date.parse(input.stage.leaseExpiresAt)) ? "neuris.auto_lease_invalid" : null;
      if (unsent) {
        // The CAS cannot be reset: another reader may already have observed it.
        // Record the local no-send reason without making a provider request.
        await markFailure(core, seal, "outcome_unknown", unsent, clock());
        throw Error(unsent);
      }
      let completion: LlmCompletionResult;
      try { completion = await input.request(); }
      catch (error) {
        const rejected = failure(error);
        await markFailure(core, seal, rejected.state, rejected.code, clock());
        throw Error(rejected.state === "response_rejected" ? "neuris.ai_recovery_response_rejected" : "neuris.ai_recovery_outcome_unknown");
      }
      const payload: Receipt["payload"] = { schema: NEURIS_AI_RECOVERY_POLICY, ...evidence,
        approvalHash: seal.approvalHash, requestHash: seal.requestHash, sourceInputHash: seal.sourceInputHash,
        requestTokenHash: await tokenHash(token), receivedAt: clock(), completion };
      const created: Receipt = { payload, receiptHash: await sha256Canonical(payload),
        receiptMac: hex(await crypto.subtle.sign("HMAC", await receiptKey(token),
          new TextEncoder().encode(canonicalJson(payload)))) };
      const bytes = new TextEncoder().encode(canonicalJson(created));
      if (bytes.byteLength > MAX_RECEIPT_BYTES) {
        await markFailure(core, seal, "response_rejected", "neuris.ai_response_too_large", clock());
        throw Error("neuris.ai_recovery_response_rejected");
      }
      try {
        // R2 returns null, not an exception, when another receipt already owns
        // the key. Always read and validate that winner; never overwrite it.
        await bucket.put(neurisAiResponseRef(seal), bytes, {
          httpMetadata: { contentType: "application/json" }, onlyIf: { etagDoesNotMatch: "*" },
        });
      } catch {
        // A lost put acknowledgement may still have persisted the exact receipt.
        // The read below is the authority and never reissues the provider call.
      }
      receipt = await readReceipt(bucket, seal, attempt);
      if (receipt && receipt.receiptHash !== created.receiptHash) throw Error("neuris.invalid_ai_recovery_receipt");
      if (!receipt) {
        await markFailure(core, seal, "outcome_unknown", "neuris.ai_response_storage_failed", clock());
        throw Error("neuris.ai_recovery_storage_unavailable");
      }
    }
  }
  const responseRef = neurisAiResponseRef(seal);
  await rows(core, `UPDATE bverfg_neuris_ai_attempts_v1
    SET state='response_archived',response_ref=?,receipt_hash=?,response_received_at=?,response_request_id=?,error_code=NULL,updated_at=?
    WHERE article_id=? AND approval_hash=? AND request_hash=? AND request_token=?
      AND state IN ('request_started','outcome_unknown','response_rejected','response_archived')`,
    responseRef, receipt.receiptHash, receipt.payload.receivedAt, receipt.payload.completion.requestId ?? null,
    clock(), seal.articleId, seal.approvalHash, seal.requestHash, String(attempt?.request_token));
  let summary;
  try { summary = summaryFrom(receipt, input.originalTitle); }
  catch (error) {
    await markFailure(core, seal, "response_rejected", "neuris.invalid_private_summary", clock());
    throw error;
  }
  const summaryHash = await sha256Canonical(summary), summaryJson = JSON.stringify(summary);
  await rows(core, `UPDATE bverfg_neuris_ai_attempts_v1 SET summary_hash=?,updated_at=?
    WHERE article_id=? AND approval_hash=? AND state='response_archived' AND receipt_hash=?`,
    summaryHash, clock(), seal.articleId, seal.approvalHash, receipt.receiptHash);
  await input.assertLease();
  try {
    await e2eRows(core, `INSERT INTO bverfg_neuris_ai_results_v1
      (article_id,approval_hash,summary_hash,summary_json,completed_at)
      SELECT c.article_id,c.approval_hash,?,?,? FROM bverfg_neuris_ai_claims_v1 c
      JOIN bverfg_neuris_ai_attempts_v1 t ON t.article_id=c.article_id AND t.approval_hash=c.approval_hash
      JOIN articles a ON a.id=c.article_id
      WHERE c.article_id=? AND c.approval_hash=? AND c.evidence_hash=? AND c.body_sha256=? AND c.normalized_ref=?
        AND a.content_hash=c.body_sha256 AND a.source_key='de-bverfg'
        AND a.status='metadata_only' AND a.review_state='closed_private' AND a.collection_publishable=0
        AND t.state='response_archived' AND t.request_hash=? AND t.receipt_hash=? AND t.summary_hash=?
        AND NOT EXISTS (SELECT 1 FROM bverfg_neuris_ai_results_v1 WHERE article_id=c.article_id)`,
      summaryHash, summaryJson, receipt.payload.receivedAt, seal.articleId, seal.approvalHash, seal.evidenceHash,
      seal.bodySha256, seal.normalizedRef, seal.requestHash, receipt.receiptHash, summaryHash);
  } catch {
    // The INSERT may have committed before its acknowledgement failed.
  }
  let persisted;
  try { [persisted] = await e2eRows(core, "SELECT approval_hash,summary_hash,summary_json,completed_at FROM bverfg_neuris_ai_results_v1 WHERE article_id=?", seal.articleId); }
  catch { throw Error("neuris.private_result_persist_failed"); }
  if (!persisted) throw Error("neuris.private_result_persist_failed");
  if (persisted.approval_hash !== seal.approvalHash || persisted.summary_hash !== summaryHash ||
      persisted.summary_json !== summaryJson || persisted.completed_at !== receipt.payload.receivedAt)
    throw Error("neuris.invalid_ai_recovery_receipt");
  await rows(core, `UPDATE bverfg_neuris_ai_attempts_v1 SET state='result_committed',error_code=NULL,updated_at=?
    WHERE article_id=? AND approval_hash=? AND summary_hash=? AND receipt_hash=? AND state='response_archived'`,
    clock(), seal.articleId, seal.approvalHash, summaryHash, receipt.receiptHash).catch(() => undefined);
  return { summaryHash };
}
