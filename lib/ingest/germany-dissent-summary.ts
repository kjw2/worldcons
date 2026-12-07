import { SummarySchema } from "@/lib/ai/schema";
import type { GermanDissentSummaryTarget } from "./germany-legacy-correction";
import manifest from "./germany-dissent-summary-targets.json";

export const GERMANY_DISSENT_SUMMARY_POLICY = "worldcons.bverfg-dissent-summary-correction.v1";
export const GERMANY_DISSENT_SUMMARY_APPROVAL = "worldcons.bverfg-dissent-summary-correction-approval.v1";
export const germanDissentSummaryManifest = manifest as unknown as {
  auditHead: string; auditSha256: string; targets: GermanDissentSummaryTarget[];
};
export function germanDissentSummaryTarget(id: unknown) {
  return germanDissentSummaryManifest.targets.find(target => target.id === id);
}
export function germanDissentSummary(target: GermanDissentSummaryTarget) {
  return JSON.stringify(SummarySchema.parse(target.summary));
}

/** A bounded signed opinion in an already published immutable decision. */
export function germanDissentSection(body: string, offset: number, end: number) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || offset < 0 ||
      end <= offset || end > body.length || !body.slice(end).startsWith("European Case Law Identifier")) return null;
  const text = body.slice(offset, end);
  const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  if (!lines[0]?.startsWith("Abweichende Meinung")) return null;
  const first = lines.indexOf("1");
  const numbers = lines.filter(line => /^\d+$/u.test(line)).map(Number);
  if (first < 1 || !numbers.length || numbers.some((n,i)=>n!==i+1)) return null;
  return { text, heading: lines.slice(0,first).join(" "), paragraphs: numbers.length, lines };
}
