import { PARITY_SAMPLE_LIMIT } from "./publication-parity";

export type PublicationStageObservation =
  | { status: "unverified" | "unavailable" }
  | { status: "matched_job"; stage: "translate" | "public-judgment" | "publish"; jobId: string;
      jobState: "pending" | "leased"; ingestObservedAt: string; coreRecheckedAt: string;
      deadline: string; approvalKey: string | null };

type Row = Record<string, unknown>;
type Counts = {
  legacyPublicCount: number; explicitPublicCount: number; parityMismatchCount: number;
  unexplainedParityMismatchCount?: number; quarantineCount: number;
};

const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/u;
const revision = /^\d{1,16}(?:\.0+)?$/u;
function required(value: unknown, pattern = token) {
  if (typeof value !== "string" || value.length > 96 || !pattern.test(value)) throw Error("invalid_parity_sample");
  return value;
}

function instant(value: unknown) {
  const time = required(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/u);
  if (!Number.isFinite(Date.parse(time))) throw Error("invalid_parity_time");
  return time;
}

function identity(row: Row) {
  const absent = row.publicationId === null;
  if (absent && [row.state, row.publicationRevision, row.versionId, row.versionRevision].some(v => v !== null)) {
    throw Error("partial_publication");
  }
  return {
    articleId: required(row.articleId),
    publicationId: absent ? null : required(row.publicationId),
    state: absent ? null : required(row.state, /^(published|withdrawn|draft|in_review)$/u),
    publicationRevision: absent ? null : required(row.publicationRevision, revision),
    versionId: absent ? null : required(row.versionId),
    versionRevision: row.versionRevision === null ? null : required(row.versionRevision, revision),
  };
}

function mismatch(row: Row) {
  const current = identity(row);
  if (row.legacyOnly !== 1 && (row.legacyOnly !== 0 || current.state !== "published" || !current.versionRevision)) {
    throw Error("invalid_direction");
  }
  return {
    ...current,
    direction: row.legacyOnly ? "legacy_only" : "explicit_only",
    reason: !row.legacyOnly ? "legacy_excludes_published"
      : !current.state ? "missing_publication"
      : current.state === "published" ? "published_outside_explicit_set" : "nonpublic_without_exclusion",
    lifecycleRevision: row.lifecycleRevision === null ? null : required(row.lifecycleRevision, revision),
  };
}

export type ParityMismatch = ReturnType<typeof mismatch> & { stageObservation?: PublicationStageObservation };
export type StageCandidate = {
  mismatch: ParityMismatch; sourceKey: string; contentHash: string; summarizedAt: string; updatedAt: string;
};
function quarantine(row: Row) {
  return { ...identity(row), anomalyCode: required(row.anomalyCode), detectedAt: instant(row.detectedAt) };
}

export interface PublicationSnapshot {
  observedAt: string | null;
  status: "captured" | "unavailable";
  mismatches: ParityMismatch[];
  quarantines: ReturnType<typeof quarantine>[];
  omittedMismatches: number;
  omittedQuarantines: number;
}

function sample(raw: unknown, count: number): Row[] {
  if (typeof raw !== "string" || raw.length > 16_384) throw Error("invalid_parity_sample");
  const rows: unknown = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.length !== Math.min(count, PARITY_SAMPLE_LIMIT)) throw Error("sample_count");
  return rows;
}

// Construct a fresh allowlisted record. The internal input keys are never copied
// into an Ops event. Missing or inconsistent details cannot change SLA counts.
export function publicationSnapshot(row: Row, counts: Counts, classified = true) {
  const count = counts.unexplainedParityMismatchCount ?? counts.parityMismatchCount;
  const snapshot: PublicationSnapshot = {
    observedAt: null, status: "unavailable", mismatches: [], quarantines: [],
    omittedMismatches: count, omittedQuarantines: counts.quarantineCount,
  };
  const candidates: StageCandidate[] = [];
  try {
    const at = instant(row.parity_observed_at);
    if (new Date(at).toISOString() !== at) throw Error("invalid_observation_time");
    snapshot.observedAt = at;
  } catch { return { snapshot, candidates }; }
  try {
    const quarantines = sample(row.quarantine_sample, counts.quarantineCount).map(quarantine);
    if (new Set(quarantines.map(q => JSON.stringify([q.articleId, q.anomalyCode]))).size !== quarantines.length) {
      throw Error("duplicate_quarantine");
    }
    snapshot.quarantines = quarantines;
    snapshot.omittedQuarantines -= quarantines.length;
    snapshot.status = "captured";
  } catch { /* Keep the other sample independently useful. */ }
  try {
    if (classified && counts.unexplainedParityMismatchCount === undefined) throw Error("invalid_classification");
    const rows = sample(row.mismatch_sample, count);
    const mismatches = rows.map(mismatch);
    // Explicit-only sorts first and can never be explained away.
    const explicitOnly = (counts.parityMismatchCount + counts.explicitPublicCount - counts.legacyPublicCount) / 2;
    if (new Set(mismatches.map(m => m.articleId)).size !== mismatches.length ||
        mismatches.some((m, i) => (i < explicitOnly) !== (m.direction === "explicit_only"))) {
      throw Error("inconsistent_parity_sample");
    }
    snapshot.mismatches = mismatches;
    snapshot.omittedMismatches -= mismatches.length;
    rows.forEach((item, index) => {
      const entry = mismatches[index];
      if (entry.reason !== "missing_publication" || !entry.lifecycleRevision ||
          !["fr-conseil-constitutionnel", "es-tribunal-constitucional"].includes(String(item.sourceKey))) return;
      try {
        candidates.push({ mismatch: entry, sourceKey: required(item.sourceKey),
          contentHash: required(item.contentHash, /^[a-f0-9]{64}$/u),
          summarizedAt: instant(item.summarizedAt), updatedAt: instant(item.updatedAt) });
      } catch { /* No current input identity, no job inference. */ }
    });
  } catch { snapshot.status = "unavailable"; }
  return { snapshot, candidates };
}
