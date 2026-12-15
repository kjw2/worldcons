import { canonicalJson } from "@/lib/backfill/canonical-json";
import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { ELIGIBLE_PUBLISHED_PREDICATE } from "../search-projection/d1-sync";
import type { Terminal } from "../ingest-stages/dead-letter-guard";
import { approvalIdentity, APPROVAL_HASH_SCHEMA, sha256Canonical } from "./contracts";
import { e2eRows, type GenerationRow } from "./generation-state";

// An existing public snapshot, never authorization to publish the later Core draft.
export const HISTORY_POLICY = "worldcons.de-existing-publication-search.v1";
export const historySeal = "ea02fb9e72a636af51f16744bbcd066bf9403601fa8bbd1f3fed77f88f6d81cc";
export const historic = {
  article: "1911f63c-734a-4a8a-88f6-f4c98a798903",
  version: "6d65ebe0-0e17-5634-a3e3-c64d99808efd",
  publication: "06a91881-e575-4223-9a8c-a49fc62c9844",
  job: "fcec88f3-66cc-463a-86aa-11036f60915b",
  event: "0f2b3621-28f1-48a5-8424-052b98a7d19c",
  completed: "2026-11-19T03:45:14.288Z",
  input: "f691a4a91507efc70ed86a2c65b15e8c627763d794bb75a771dc1a4449d4df15",
  versionHash: "c9eddb3c52572469243744ad48fac8012f4fe1a34e978ec270107f4a5fcc361e",
  archive: "34a4c511709da7627e6183fa5fa0360fde7213119dc877b6838b0142b963d897",
  laterArchive: "19c3544bc07bedba1e151da50099f06cdcfe06cb2ad2ba8d885cebec58130bd4",
  url: "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/es20261014_2bve000526.html?nn=68112",
  ecli: "ecli:de:bverfg:2026:es20261014.2bve000526",
  // All columns of the observed Core article, version, publication and history.
  snapshot: "80fa2f37d4a3cfc39d4495ccec7dba6c77ae77c0867d316aa3c9a7c4e0c29c66",
} as const;

export function historicalJob(j: Terminal | null) {
  return !!j && j.id === historic.job && j.event_id === historic.event && j.article_id === historic.article &&
    j.stage === "publish" && j.source_key === "de-bverfg" && j.last_error_code === "ingest_stage.publish_ineligible" &&
    j.source_version === historic.input && j.content_hash === historic.input && j.completed_at === historic.completed &&
    j.claimed_fencing_token === "1" && j.payload_ref === null;
}
export function requireHistory(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error("german_publication." + reason);
}

export const currentSql = `SELECT 1 FROM articles a
  JOIN article_publications_p3 p ON p.article_id=a.id
  JOIN article_content_versions_p3 v ON v.id=p.version_id AND v.article_id=a.id
  JOIN article_version_heads_p3 vh ON vh.article_id=a.id AND vh.current_version_id=v.id AND vh.current_revision=v.revision
  JOIN article_revision_heads_v4 rh ON rh.article_id=a.id AND rh.current_version_id=v.id AND rh.current_revision=v.revision
  JOIN article_embedding_artifacts em ON em.article_id=a.id AND em.article_version_id=v.id AND em.content_hash=v.content_hash
  JOIN published_embedding_repairs_v1 ep ON ep.article_id=a.id AND ep.version_id=v.id AND ep.verified_at IS NOT NULL
  WHERE a.id=? AND v.id=? AND p.id=? AND (${ELIGIBLE_PUBLISHED_PREDICATE})
  AND NOT EXISTS(SELECT 1 FROM articles a2 WHERE a2.source_key=a.source_key AND a2.canonical_url=a.canonical_url AND a2.id<>a.id)`;
export const currentArgs = [historic.article, historic.version, historic.publication] as const;

export async function historicalSnapshot(core: D1RuntimeDatabase) {
  const single = async (sql: string) => {
    const rows = await e2eRows(core, sql, historic.article);
    requireHistory(rows.length === 1, "ambiguous_history");
    return rows[0];
  };
  const a = await single("SELECT * FROM articles WHERE id=?");
  const v = await single("SELECT * FROM article_content_versions_p3 WHERE article_id=? LIMIT 2");
  const p = await single("SELECT * FROM article_publications_p3 WHERE article_id=?");
  const h = await single("SELECT * FROM article_publication_history_p3 WHERE article_id=? LIMIT 2");
  // SQLite after raw blob migration omits the nullable inline column.
  const inline = (row: GenerationRow) => ({ raw_text: null, ...row });
  requireHistory(await sha256Canonical({ a: inline(a), v: inline(v), p, h }) === historic.snapshot, "snapshot_changed");
  requireHistory(a.content_hash === historic.input && v.id === historic.version && v.content_hash === historic.versionHash &&
    p.id === historic.publication && p.version_id === v.id && p.state === "published" && Number(p.revision) === 1 &&
    h.publication_id === p.id && h.to_version_id === v.id && h.to_state === p.state && h.actor_type === "compatibility" &&
    h.actor_id === "m8-publication-drain" && String(h.occurred_at) < historic.completed &&
    a.canonical_url === historic.url && v.canonical_url === historic.url && a.original_published_at === v.original_published_at &&
    a.source_key === "de-bverfg" && a.source_key === v.source_key &&
    a.lifecycle_review_state === "unreviewed" && a.lifecycle_attention_state === "clear" &&
    v.cleaned_text === "Bundesverfassungsgericht\n" + a.cleaned_text && v.summary_json !== a.summary_json &&
    v.raw_text_blob_hash === historic.archive && a.raw_text_blob_hash === historic.laterArchive, "publication_identity");
  requireHistory((await e2eRows(core, currentSql, ...currentArgs)).length === 1, "not_current");
  const identity = await approvalIdentity(historic.article, v, HISTORY_POLICY, APPROVAL_HASH_SCHEMA);
  const artifact = { snapshot: historic.snapshot, publicationId: p.id, publicationHistoryId: String(h.id),
    publishedAt: String(h.occurred_at), versionId: v.id, jobId: historic.job, eventId: historic.event,
    inputHash: historic.input, canonicalUrl: historic.url, ecli: historic.ecli, paragraphs: 37,
    publicArchive: historic.archive, laterArchive: historic.laterArchive,
    publicSummary: await sha256Canonical(JSON.parse(String(v.summary_json))),
    laterSummary: await sha256Canonical(JSON.parse(String(a.summary_json))) };
  const sourceArtifactHash = await sha256Canonical(artifact);
  const approval = { policyVersion: HISTORY_POLICY, mode: "automatic" as const, hashSchema: APPROVAL_HASH_SCHEMA,
    evidenceRef: "core:de-history-search:" + identity.approvalKey, sourceEvidenceRef: String(v.raw_text_storage_ref),
    discoveryCandidateId: historic.job, pipelineRunId: "historical-search:" + historic.event } as const;
  const proof = { schema: "worldcons.de-publication-search-evidence.v1", ...identity, articleId: a.id,
    policyVersion: HISTORY_POLICY, sourceArtifactRef: approval.sourceEvidenceRef, sourceArtifactHash,
    candidateId: historic.job, pipelineRunId: approval.pipelineRunId, sourceArtifact: artifact,
    checks: { identicalDecisionAfterHeading: true, bothArchivesVerified: true, publicationHistoryMatched: true },
    humanApproval: false, legalAccuracyVerified: false, laterSummaryPublished: false, existingPublicationOnly: true };
  const seal = await sha256Canonical(proof);
  requireHistory(seal === historySeal, "evidence_changed");
  return { a, v, p, h, approval, proof, seal };
}

export async function verifyHistoricalSearch(core: D1RuntimeDatabase, generation: GenerationRow, evidence: GenerationRow) {
  if (generation.article_id !== historic.article || generation.expected_version_id !== historic.version ||
      generation.expected_publication_id !== historic.publication || generation.expected_publication_state !== "published" ||
      generation.generation_seq !== 1 || generation.approval_mode !== "automatic" ||
      generation.policy_version !== HISTORY_POLICY || generation.approval_hash_schema !== APPROVAL_HASH_SCHEMA ||
      !(Date.parse(String(generation.created_at)) > Date.parse(historic.completed))) return false;
  const { approval, proof } = await historicalSnapshot(core);
  return generation.approval_key === proof.approvalKey && generation.approval_evidence_ref === approval.evidenceRef &&
    generation.approval_snapshot_hash === proof.approvalSnapshotHash && generation.source_content_hash === proof.sourceContentHash &&
    generation.source_evidence_ref === approval.sourceEvidenceRef && generation.pipeline_run_id === approval.pipelineRunId &&
    generation.discovery_candidate_id === historic.job && evidence.created_at === generation.created_at &&
    evidence.evidence_document === canonicalJson(proof) && evidence.source_artifact_hash === proof.sourceArtifactHash;
}

// Operational checks consume the current fenced receipt, never source text or FTS payloads.
// Manual review independently reconstructs the full publication and both index fingerprints.
export async function currentHistoricalReceipt(core: D1RuntimeDatabase, r: GenerationRow) {
  if (r.policy_version !== HISTORY_POLICY || r.result !== "completed_verified" ||
      r.article_id !== historic.article || r.discovery_candidate_id !== historic.job ||
      r.source_artifact_hash !== "7fffb39b9c812339d5960f266d0227c96529baba86fd9d11ce5e667dfcf5998d" ||
      !(Date.parse(String(r.created_at)) > Date.parse(historic.completed))) return false;
  const rows = await e2eRows(core, `SELECT b.evidence_document,a.summary_json draft,v.summary_json published
    FROM e2e_approval_evidence_v1 b
    JOIN e2e_generations_v1 g ON g.approval_key=b.approval_key AND g.generation_id=?
    JOIN articles a ON a.id=b.article_id
    JOIN article_content_versions_p3 v ON v.article_id=a.id AND v.id=g.expected_version_id
    WHERE b.article_id=? AND b.policy_version=? AND b.created_at=g.created_at AND g.generation_seq=1
      AND g.approval_mode='automatic' AND g.expected_publication_id=? AND v.id=? AND v.content_hash=?
      AND a.content_hash=? AND a.updated_at='2026-11-19T03:15:47.556Z' AND a.lifecycle_attention_state='clear'
      AND v.canonical_url=a.canonical_url AND v.original_published_at=a.original_published_at
      AND v.raw_text_blob_hash=? AND a.raw_text_blob_hash=?
      AND v.cleaned_text='Bundesverfassungsgericht'||char(10)||a.cleaned_text
      AND EXISTS (${currentSql})`, r.generation_id, historic.article, HISTORY_POLICY, historic.publication,
    historic.version, historic.versionHash, historic.input, historic.archive, historic.laterArchive, ...currentArgs);
  if (rows.length !== 1) return false;
  const row = rows[0], proof = JSON.parse(String(row.evidence_document));
  return await sha256Canonical(proof) === historySeal &&
    await sha256Canonical(JSON.parse(String(row.draft))) === proof.sourceArtifact.laterSummary &&
    await sha256Canonical(JSON.parse(String(row.published))) === proof.sourceArtifact.publicSummary;
}
