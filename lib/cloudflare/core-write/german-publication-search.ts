import { canonicalJson } from "@/lib/backfill/canonical-json";
import { verifyBverfgOfficialText } from "@/lib/ingest/official-source-verify";
import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { e2eRows, type GenerationRow } from "../e2e/generation-state";
import { prepareGenerationCommit } from "../e2e/generation-ledger";
import { historic, historicalJob, historicalSnapshot, currentArgs, currentSql, requireHistory,
  verifyHistoricalSearch } from "../e2e/german-publication-snapshot";
import { allPredicates } from "../e2e/sql-predicates";
import { readTerminal } from "../ingest-stages/dead-letter-guard";

type Archive = { get(ref: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null> };
const normalize = (s: string) => s.replace(/\s+/gu, " ").trim();
export async function inspectArchive(bucket: Archive, row: GenerationRow, hash: string) {
  const ref = "artifacts/article_raw/de-bverfg/" + hash + ".json";
  requireHistory(row.raw_text_storage_ref === ref && row.raw_text_blob_hash === hash &&
    row.raw_text_blob_contract_version === "worldcons-article-raw-blob-v1", "archive_reference");
  const data = await (await bucket.get(ref))?.arrayBuffer();
  requireHistory(data && data.byteLength === Number(row.raw_text_blob_size) && data.byteLength <= 25000, "archive_size");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  requireHistory(Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") === hash, "archive_digest");
  const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  const text = String(row.cleaned_text);
  const numbers = text.split(/\r?\n/u).map(s => s.trim()).filter(s => /^\d+$/u.test(s));
  requireHistory(typeof raw === "string" && normalize(raw) === normalize(text) &&
    verifyBverfgOfficialText(text, historic.url, historic.url)?.ecli.toLowerCase() === historic.ecli &&
    numbers.length === 37 && numbers.every((s, i) => s === String(i + 1)) &&
    text.includes("- 2 BvE 5/26 -") && text.includes("Die Entscheidung ist mit 6:2 Stimmen ergangen."), "archive_text");
}

export function historyCommand(value: unknown) {
  const cmd = value as Record<string, unknown>;
  if (cmd?.mode !== "inspect-de-publication-search" && cmd?.mode !== "restore-de-publication-search") return null;
  const inspect = cmd.mode === "inspect-de-publication-search";
  requireHistory(cmd.jobId === historic.job && Object.keys(cmd).sort().join(",") === (inspect ? "jobId,mode" : "jobId,mode,seal") &&
    (inspect || (typeof cmd.seal === "string" && /^[a-f0-9]{64}$/u.test(cmd.seal))), "invalid_command");
  return { seal: inspect ? null : String(cmd.seal) };
}

// Bind every P3 field in the same transaction, including the historical decision.
function unchanged(core: D1RuntimeDatabase, table: string, row: GenerationRow, token: string) {
  const keys = Object.keys(row);
  requireHistory(keys.length < 100 && keys.every(k => /^[a-z_][a-z0-9_]*$/u.test(k)), "invalid_fields");
  const where = allPredicates(keys.map(k => '"' + k + '" IS ?'));
  return core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES (?,EXISTS(SELECT 1 FROM ${table} WHERE ${where}))`)
    .bind(token, ...keys.map(k => row[k]));
}

export async function restorePublishedSearch(core: D1RuntimeDatabase, ingest: D1RuntimeDatabase, bucket: Archive,
  seal: string | null) {
  const job = await readTerminal(ingest, historic.job);
  requireHistory(historicalJob(job), "not_original_failure");
  const { a, v, p, h, approval, proof, seal: actual } = await historicalSnapshot(core);
  requireHistory(seal === null || seal === actual, "seal_changed");
  await inspectArchive(bucket, a, historic.laterArchive);
  await inspectArchive(bucket, v, historic.archive);
  const review = { seal: actual, articleId: historic.article, ...proof.sourceArtifact };
  const prior = await e2eRows(core, `SELECT g.*,o.outbox_id FROM e2e_generations_v1 g
    JOIN e2e_generation_heads_v1 h ON h.article_id=g.article_id AND h.generation_id=g.generation_id
    JOIN e2e_search_repair_outbox_v1 o ON o.generation_id=g.generation_id WHERE g.article_id=?`, historic.article);
  if (prior.length) {
    const [receipt] = await e2eRows(core, "SELECT * FROM e2e_approval_evidence_v1 WHERE approval_key=?", proof.approvalKey);
    requireHistory(prior.length === 1 && receipt && await verifyHistoricalSearch(core, prior[0], receipt), "different_generation");
    return { ...review, state: "already_recorded", generationId: String(prior[0].generation_id), outboxId: String(prior[0].outbox_id) };
  }
  const absent = `NOT EXISTS (SELECT 1 FROM e2e_generations_v1 WHERE article_id=?)
    AND NOT EXISTS (SELECT 1 FROM e2e_approval_evidence_v1 WHERE article_id=?)
    AND NOT EXISTS (SELECT 1 FROM e2e_generation_heads_v1 WHERE article_id=?)
    AND NOT EXISTS (SELECT 1 FROM e2e_source_policies_v1 WHERE source_key='de-bverfg' AND required=1)`;
  const args = [historic.article, historic.article, historic.article];
  requireHistory((await e2eRows(core, "SELECT 1 WHERE " + absent, ...args)).length === 1, "already_managed");
  if (seal === null) return { ...review, state: "verified_for_search_only" };
  const now = new Date().toISOString();
  const [p3Head] = await e2eRows(core, "SELECT * FROM article_version_heads_p3 WHERE article_id=?", a.id);
  const [v4Head] = await e2eRows(core, "SELECT * FROM article_revision_heads_v4 WHERE article_id=?", a.id);
  const plan = await prepareGenerationCommit(core, { articleId: historic.article, expectedPublicationRevision: 1,
    expectedVersionRevision: 1, targetState: "published", versionId: historic.version, actorType: "system",
    reason: "Verify existing historical P3 search projection only", idempotencyKey: approval.pipelineRunId,
    e2eApproval: approval }, { article: a, publication: p, p3Head, v4Head },
    { version: v, publicationId: historic.publication, publicationRevision: 1, now });
  requireHistory(core.batch && plan.authorization && plan.result.created && plan.result.generationSeq === 1 &&
    plan.result.searchRepairOutboxId && plan.result.approvalKey === proof.approvalKey &&
    historicalJob(await readTerminal(ingest, historic.job)), "changed_before_commit");
  const prefix = crypto.randomUUID();
  // No publication, article, history or version mutations. The normal transactional
  // outbox and verifier own search application and final attestation.
  const batch = [
    core.prepare(`INSERT INTO e2e_commit_guards_v1(token,assertion) VALUES (?,EXISTS(${currentSql}) AND ${absent})`)
      .bind(prefix + ":current", ...currentArgs, ...args),
    unchanged(core, "article_publications_p3", p, prefix + ":pointer"),
    unchanged(core, "article_content_versions_p3", v, prefix + ":version"),
    unchanged(core, "article_publication_history_p3", h, prefix + ":history"),
    core.prepare(`INSERT INTO e2e_approval_evidence_v1(approval_key,article_id,approval_snapshot_hash,source_content_hash,
      policy_version,evidence_ref,source_artifact_ref,source_artifact_hash,discovery_candidate_id,pipeline_run_id,evidence_document,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(proof.approvalKey, a.id, proof.approvalSnapshotHash, proof.sourceContentHash,
      approval.policyVersion, approval.evidenceRef, approval.sourceEvidenceRef, proof.sourceArtifactHash,
      approval.discoveryCandidateId, approval.pipelineRunId, canonicalJson(proof), now),
    plan.guard, plan.authorization, ...plan.statements, plan.cleanup,
    core.prepare("DELETE FROM e2e_commit_guards_v1 WHERE token GLOB ?").bind(prefix + ":*"),
  ];
  const result = await core.batch(batch);
  requireHistory(result.length === batch.length && result.every(r => r.success && !r.error), "commit_failed");
  return { ...review, state: "recorded", generationId: plan.result.generationId, outboxId: plan.result.searchRepairOutboxId };
}
