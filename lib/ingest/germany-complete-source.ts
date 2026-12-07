import { SummarySchema, type SummarySchemaOutput } from "@/lib/ai/schema";
import type { GermanArchive, GermanCompleteTarget } from "./germany-legacy-correction";
import manifest from "./germany-complete-source-targets.json";
import rubrumManifest from "./germany-rubrum-recovery-targets.json";

export const GERMANY_COMPLETE_SOURCE_POLICY = "worldcons.bverfg-complete-source-correction.v1";
export const GERMANY_COMPLETE_SOURCE_APPROVAL = "worldcons.bverfg-complete-source-correction-approval.v1";

export interface GermanEditorialTranscription {
  schema: "worldcons.bverfg-editorial-transcription.v1";
  priorGenerationId: string | null;
  priorGenerationPolicy: string | null;
  revisedCoreMetadataHash: string;
  supportingSource: { ref: string; sha256: string; size: number; url: string; kind: "official-neuris-json" | "independent-mirror-html" | "official-court-html" };
  edits: Array<{ at: number; before: string; after: string }>;
  prefix: string;
  suffix: string;
  paragraphs: number;
  reasonsAt: number;
  reasonsEnd: number;
  signatures: string[];
  editedReasonsSha256: string;
  omittedRubrum: boolean;
  rubrumRecovery?: {
    partyCount: 67;
    precedingPrefixSha256: string;
    restoredPrefixSha256: string;
    retainedTailSha256: string;
    officialReasonsSha256: string;
    robotsSha256: string;
    spacingMs: number;
  };
  reviewNote: string;
}

interface GermanCompleteSourceBase {
  raw: Omit<GermanArchive, "role">;
  capturedAt: string;
  contentHash: string;
  textPrefixHash: string;
  titleDateHash: string;
  summary: SummarySchemaOutput;
}
export type GermanCompleteSource = GermanCompleteSourceBase & (
  { html: { ref: string; sha256: string; size: number }; editorial?: never } |
  { html?: never; editorial: GermanEditorialTranscription }
);

export const germanCompleteManifest = manifest as unknown as {
  auditSha256: string; auditHead: string; targets: GermanCompleteTarget[];
};

export const germanRubrumManifest = rubrumManifest as unknown as typeof germanCompleteManifest;

export function germanCompleteRubrumTarget(id: unknown) {
  return germanRubrumManifest.targets.find(target => target.id === id);
}

export function germanCompleteTarget(id: unknown, publicationRevision?: number) {
  // Existing operator calls retain the original target; E2E binds to the exact
  // successor revision so neither previous receipt nor recovery is reinterpreted.
  const original=germanCompleteManifest.targets.find(target => target.id === id &&
    (publicationRevision===undefined||publicationRevision===target.publicationRevision+1));
  return original??(publicationRevision===undefined?undefined:
    germanRubrumManifest.targets.find(target=>target.id===id&&publicationRevision===target.publicationRevision+1));
}

export function germanCompleteSummary(replacement: GermanCompleteSource) {
  return JSON.stringify(SummarySchema.parse(replacement.summary));
}

export function germanCompleteRaw(replacement: GermanCompleteSource) {
  return {
    raw_text: null,
    raw_text_storage_ref: replacement.raw.ref,
    raw_text_blob_hash: replacement.raw.sha256,
    raw_text_blob_size: String(replacement.raw.size),
    raw_text_externalized_at: replacement.capturedAt,
    raw_text_blob_contract_version: "worldcons-article-raw-blob-v1",
  };
}
