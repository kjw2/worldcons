import { SummarySchema, type SummarySchemaOutput } from "@/lib/ai/schema";
import type { GermanEcliTarget } from "./germany-legacy-correction";
import manifest from "./germany-ecli-correction-targets.json";

export const GERMANY_ECLI_POLICY = "worldcons.bverfg-footer-provenance-correction.v1";
export const GERMANY_ECLI_APPROVAL = "worldcons.bverfg-footer-provenance-correction-approval.v1";

export interface GermanOfficialArtifact {
  ref: string;
  sha256: string;
  size: number;
  url: string;
  fetchedAt: string;
  robotsSha256: string;
  spacingMs: number;
}

export type GermanEcliEvidence = {
  archivedPrintedEcli: string;
  officialHtmlPrintedEcli: string;
  citationDockets: string[];
  shortLink: string;
  html: GermanOfficialArtifact;
  pdf?: GermanOfficialArtifact & { printedEcli: string | null };
  decisionHash: string;
  orderHash: string;
  numberedReasons: number;
};

export type GermanEcliTag = { tag_id: string; slug: string; name: string; normalized_name: string; type: string };
export type GermanEcliTagCorrection = { previous: GermanEcliTag; revised: GermanEcliTag };

export const germanEcliManifest = manifest as unknown as {
  auditSha256: string;
  auditHead: string;
  targets: GermanEcliTarget[];
};

export function germanEcliTarget(id: unknown) {
  return germanEcliManifest.targets.find(target => target.id === id);
}

export function germanEcliSummary(summary: SummarySchemaOutput) {
  return JSON.stringify(SummarySchema.parse(summary));
}
