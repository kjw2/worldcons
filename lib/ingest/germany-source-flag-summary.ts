import { SummarySchema } from "@/lib/ai/schema";
import type { GermanSourceFlagSummaryTarget } from "./germany-legacy-correction";
import manifest from "./germany-source-flag-summary-targets.json";

export const GERMANY_SOURCE_FLAG_SUMMARY_POLICY = "worldcons.bverfg-source-flag-summary-correction.v1";
export const GERMANY_SOURCE_FLAG_SUMMARY_APPROVAL = "worldcons.bverfg-source-flag-summary-correction-approval.v1";
export const germanSourceFlagSummaryManifest = manifest as unknown as {
  auditHead: string; auditSha256: string; targets: GermanSourceFlagSummaryTarget[];
};
export function germanSourceFlagSummaryTarget(id: unknown) {
  return germanSourceFlagSummaryManifest.targets.find(target => target.id === id);
}
export function germanSourceFlagSummary(target: GermanSourceFlagSummaryTarget) {
  return JSON.stringify(SummarySchema.parse(target.summary));
}
