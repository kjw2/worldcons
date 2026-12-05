import bundle from "../../docs/operations/worldcons-spain-p3-3-remaining-review.json";
import { sha256Canonical } from "@/lib/cloudflare/e2e/contracts";
import { SummarySchema } from "@/lib/ai/schema";
import { SPAIN_CORRECTION_SOURCE, spainCorrectionObject as object, spainCorrectionSha } from "./spain-published-correction";
import {
  SPAIN_REMAINING_BASE, SPAIN_REMAINING_BUNDLE_SCHEMA, SPAIN_REMAINING_COHORT_HASH, SPAIN_REMAINING_POLICY,
  type SpainRemainingBundle, type SpainRemainingEntry,
} from "./spain-remaining-review";
import { spainRemainingAliases, type SpainSnapshotRow } from "@/lib/cloudflare/core-write/spain-remaining-snapshots";

export type SpainRemainingTarget = SpainRemainingEntry & { ledgerHash: string; correctionHash: string };

export async function spainRemainingTarget(articleId: unknown, requestedLedgerHash?: string): Promise<SpainRemainingTarget | null> {
  const manifest = bundle as unknown as SpainRemainingBundle;
  const { ledger, ledgerHash, corrections } = manifest;
  if (typeof articleId !== "string" || !ledger || !ledgerHash
    || (requestedLedgerHash !== undefined && requestedLedgerHash !== ledgerHash)) return null;
  const selected = corrections.find(entry => entry.evidence.id === articleId);
  if (!selected) return null;
  const { rows } = ledger;
  const approved = rows.filter(row => row.decision === "correct");
  if (manifest.schema !== SPAIN_REMAINING_BUNDLE_SCHEMA || manifest.base !== SPAIN_REMAINING_BASE
    || rows.length !== 117 || new Set(rows.map(row => row.id)).size !== 117 || new Set(rows.map(row => row.hj)).size !== 117
    || ledger.shardHashes.length !== 9 || rows.some((row, index) => row.shard !== Math.floor(index / 13) + 1
      || !["keep", "correct", "blocked"].includes(row.decision)
      || (row.decision === "correct" ? !row.correctionHash || !row.sourceProofHash || row.sourceException !== null
        : row.correctionHash !== null))
    || corrections.length !== approved.length || new Set(corrections.map(entry => entry.evidence.id)).size !== approved.length
    || corrections.some(({ evidence }) => !approved.some(row => row.id === evidence.id && row.hj === evidence.hj
      && row.versionId === evidence.versionId && row.reviewHash === evidence.reviewHash))
    || ledgerHash !== await sha256Canonical(ledger)
    || await sha256Canonical(rows.map(({ id, hj, versionId }) => ({ id, hj, versionId }))) !== SPAIN_REMAINING_COHORT_HASH) {
    throw Error("spain_remaining.invalid_ledger");
  }
  const row = approved.find(row => row.id === articleId)!;
  const { evidence } = selected;
  const correctionHash = await sha256Canonical(selected);
  if (row.correctionHash !== correctionHash || row.sourceProofHash !== await sha256Canonical(evidence.source)
    || (evidence.alias?.id ?? null) !== (spainRemainingAliases[evidence.hj] ?? null)
    || (evidence.alias && (evidence.alias.search.docs !== 0 || evidence.alias.search.fts !== 0))) {
    throw Error("spain_remaining.invalid_manifest_entry");
  }
  return { ...selected, ledgerHash, correctionHash };
}

export function spainRemainingProof(target: SpainRemainingTarget) {
  const { evidence, ledgerHash, correctionHash } = target;
  return {
    policy: SPAIN_REMAINING_POLICY, base: SPAIN_REMAINING_BASE, hj: evidence.hj,
    ledgerHash, correctionHash, reviewHash: evidence.reviewHash,
    previousVersionId: evidence.versionId, previousGenerationId: evidence.priorGenerationId,
    previousSnapshots: evidence.snapshots, alias: evidence.alias, source: evidence.source,
    correctedSummaryHash: evidence.correctedSummaryHash,
    coverageScope: "complete_hash_coverage_targeted_legal_review", humanApproval: false, legalAccuracyVerified: false,
  };
}

export async function verifySpainRemainingVersion(target: SpainRemainingTarget, version: SpainSnapshotRow, archive: SpainSnapshotRow) {
  const { evidence, draft } = target;
  const { identity } = evidence.source;
  const metadata = object(version.source_metadata);
  const summary = SummarySchema.safeParse(object(version.summary_json));
  const proof = spainRemainingProof(target);
  if (version.article_id !== evidence.id || version.parent_version_id !== evidence.versionId
    || Number(version.revision) !== evidence.versionRevision + 1 || version.version_role != null
    || version.source_key !== SPAIN_CORRECTION_SOURCE || version.original_url !== identity.coreOriginalUrl || version.canonical_url !== identity.url
    || version.original_title !== identity.coreTitle || version.original_published_at !== identity.date || version.korean_title !== draft.koreanTitle
    || String(metadata.hjId) !== String(evidence.hj) || metadata.caseNumber !== identity.caseNumber
    || (metadata.ecli ?? null) !== identity.storedEcli || object(metadata.collectionSafety).publishable !== true
    || typeof version.cleaned_text !== "string" || await spainCorrectionSha(version.cleaned_text) !== evidence.source.coreBodyHash
    || !summary.success || summary.data.aiMetadata || summary.data.riskFlags.length
    || await sha256Canonical(object(version.summary_json)) !== evidence.correctedSummaryHash
    || await sha256Canonical(archive) !== evidence.snapshots.v
    || await sha256Canonical(metadata.spainRemainingCorrection) !== await sha256Canonical(proof)) return null;
  return proof;
}
