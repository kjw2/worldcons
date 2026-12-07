import { SummarySchema, type SummarySchemaOutput } from "@/lib/ai/schema";
import type { GermanArchive, GermanCompleteTarget } from "./germany-legacy-correction";
import manifest from "./germany-complete-source-targets.json";

export const GERMANY_COMPLETE_SOURCE_POLICY = "worldcons.bverfg-complete-source-correction.v1";
export const GERMANY_COMPLETE_SOURCE_APPROVAL = "worldcons.bverfg-complete-source-correction-approval.v1";

export interface GermanCompleteSource {
  raw: Omit<GermanArchive, "role">;
  html: { ref: string; sha256: string; size: number };
  capturedAt: string;
  contentHash: string;
  textPrefixHash: string;
  titleDateHash: string;
  summary: SummarySchemaOutput;
}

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
