import { SummarySchema, type SummarySchemaOutput } from "@/lib/ai/schema";
import type { GermanArchive, GermanCompleteTarget } from "./germany-legacy-correction";
import manifest from "./germany-complete-source-targets.json";

export const GERMANY_COMPLETE_SOURCE_POLICY = "worldcons.bverfg-complete-source-correction.v1";
export const GERMANY_COMPLETE_SOURCE_APPROVAL = "worldcons.bverfg-complete-source-correction-approval.v1";

export interface GermanEditorialTranscription {
  schema: "worldcons.bverfg-editorial-transcription.v1";
  priorGenerationId: string | null;
  priorGenerationPolicy: string | null;
  revisedCoreMetadataHash: string;
  supportingSource: { ref: string; sha256: string; size: number; url: string; kind: "official-neuris-json" | "independent-mirror-html" };
  edits: Array<{ at: number; before: string; after: string }>;
  prefix: string;
  suffix: string;
  paragraphs: number;
  reasonsAt: number;
  reasonsEnd: number;
  signatures: string[];
  editedReasonsSha256: string;
  omittedRubrum: boolean;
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

export function germanCompleteTarget(id: unknown) {
  return germanCompleteManifest.targets.find(target => target.id === id);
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
