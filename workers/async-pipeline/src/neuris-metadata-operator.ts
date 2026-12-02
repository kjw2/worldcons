import { runNeurisCorePromotion, type NeurisBindings } from "./neuris-core-promotion";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const HASH = /^[a-f0-9]{64}$/u;
export type NeurisMetadataCommand =
  | { mode: "inspect-neuris-metadata-one"; normalizeJobId: string }
  | { mode: "admit-neuris-metadata-one"; normalizeJobId: string; evidenceHash: string };

export type NeurisAiOperatorCommand =
  | { mode: "inspect-neuris-ai-one"; articleId: string; normalizeJobId: string }
  | { mode: "summarize-neuris-ai-one"; articleId: string; normalizeJobId: string; evidenceHash: string; bodySha256: string; sourceReviewNote: string }
  | { mode: "retry-neuris-ai-one"; articleId: string; normalizeJobId: string; evidenceHash: string; bodySha256: string; sourceReviewNote: string;
      priorWorkflowInstanceId: string; gatewayLogId: string }
  | { mode: "publish-neuris-one"; articleId: string; normalizeJobId: string; evidenceHash: string; bodySha256: string;
      privateSummaryHash: string; publicationSummary: unknown; sourceReviewNote: string };

export function parseNeurisAiOperatorCommand(payload: unknown): NeurisAiOperatorCommand | null {
  let value = payload;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.mode !== "inspect-neuris-ai-one" && v.mode !== "summarize-neuris-ai-one" && v.mode !== "retry-neuris-ai-one" && v.mode !== "publish-neuris-one") return null;
  const inspect = v.mode === "inspect-neuris-ai-one";
  const retry = v.mode === "retry-neuris-ai-one";
  const publish = v.mode === "publish-neuris-one";
  const keys = inspect ? ["mode", "articleId", "normalizeJobId"] :
    ["mode", "articleId", "normalizeJobId", "evidenceHash", "bodySha256", "sourceReviewNote",
      ...(retry ? ["priorWorkflowInstanceId", "gatewayLogId"] : []),
      ...(publish ? ["privateSummaryHash", "publicationSummary"] : [])];
  if (Object.keys(v).length !== keys.length || Object.keys(v).some(k => !keys.includes(k)) ||
      typeof v.articleId !== "string" || !UUID.test(v.articleId) ||
      typeof v.normalizeJobId !== "string" || !UUID.test(v.normalizeJobId) ||
      (!inspect && (typeof v.evidenceHash !== "string" || !HASH.test(v.evidenceHash) ||
        typeof v.bodySha256 !== "string" || !HASH.test(v.bodySha256) ||
        typeof v.sourceReviewNote !== "string" || !v.sourceReviewNote.trim() ||
        v.sourceReviewNote.length > 300 || /[\u0000-\u001f\u007f]/u.test(v.sourceReviewNote))) ||
      (publish && (typeof v.privateSummaryHash !== "string" || !HASH.test(v.privateSummaryHash) ||
        !v.publicationSummary || typeof v.publicationSummary !== "object" || Array.isArray(v.publicationSummary) ||
        JSON.stringify(v.publicationSummary).length > 12000)) ||
      (retry && (typeof v.priorWorkflowInstanceId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,100}$/u.test(v.priorWorkflowInstanceId) ||
        typeof v.gatewayLogId !== "string" ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(v.gatewayLogId)))) {
    throw Error("neuris.invalid_iam_ai_command");
  }
  return v as NeurisAiOperatorCommand;
}

export function assertNeurisAiOperatorAllowed(command: NeurisAiOperatorCommand,
  config: { mode?: string; allowlist?: string }) {
  const ids = (config.allowlist ?? "").split(",").filter(Boolean);
  if (config.mode !== "primary" || !ids.length || ids.length > 9 ||
      ids.some(id => !UUID.test(id)) || new Set(ids).size !== ids.length ||
      !ids.includes(command.normalizeJobId)) throw Error("neuris.iam_ai_not_enabled");
}

// Control plane only: called from the existing IAM-created operator Workflow.
// No HTTP route or new bearer authority, no arbitrary URL/content/review fields.
export function parseNeurisMetadataCommand(payload: unknown): NeurisMetadataCommand | null {
  let value = payload;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.mode !== "inspect-neuris-metadata-one" && v.mode !== "admit-neuris-metadata-one") return null;
  const inspect = v.mode === "inspect-neuris-metadata-one";
  const keys = inspect ? ["mode", "normalizeJobId"] : ["mode", "normalizeJobId", "evidenceHash"];
  if (Object.keys(v).length !== keys.length || Object.keys(v).some(k => !keys.includes(k)) ||
      typeof v.normalizeJobId !== "string" || !UUID.test(v.normalizeJobId) ||
      (!inspect && (typeof v.evidenceHash !== "string" || !HASH.test(v.evidenceHash)))) {
    throw Error("neuris.invalid_metadata_operator_command");
  }
  return inspect ? { mode: "inspect-neuris-metadata-one", normalizeJobId: v.normalizeJobId }
    : { mode: "admit-neuris-metadata-one", normalizeJobId: v.normalizeJobId, evidenceHash: v.evidenceHash as string };
}

export async function runNeurisMetadataOperator(bindings: NeurisBindings, command: NeurisMetadataCommand,
  config: { mode?: string; allowlist?: string }, workflowInstanceId: string, now: string) {
  const ids = (config.allowlist ?? "").split(",").filter(Boolean);
  if (config.mode !== "primary" || !ids.length || ids.length > 9 || ids.some(id => !UUID.test(id)) ||
      new Set(ids).size !== ids.length || !ids.includes(command.normalizeJobId)) {
    throw Error("neuris.metadata_operator_not_enabled");
  }
  const result = await runNeurisCorePromotion(bindings, command.normalizeJobId, now,
    command.mode === "admit-neuris-metadata-one" ? {
      technicalAdmission: { evidenceHash: command.evidenceHash, workflowInstanceId },
    } : {});
  if (result.state === "held_for_approval") {
    return { state: result.state, normalizeJobId: command.normalizeJobId, evidenceHash: result.evidenceHash,
      identity: result.evidence.identity, normalizedRef: result.evidence.normalizedRef, humanApproval: false };
  }
  return { ...result, normalizeJobId: command.normalizeJobId, humanApproval: false };
}
