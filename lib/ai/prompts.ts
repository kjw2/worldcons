import type { NormalizedArticle } from "@/lib/sources/types";
import { germanNonAcceptance, germanPanel } from "@/lib/ingest/bverfg-docket";
import { SUMMARY_ENTITY_TYPES, SUMMARY_RISK_FLAGS, applicableSummaryRiskFlags, hasInstitutionalConstitutionalScope } from "@/lib/ai/schema";

const SUMMARY_SCHEMA_RULES = `Schema rules:
- summary.coreSummary must be an array of Korean strings, not one string.
- Do not include newline characters in koreanTitle or summary.coreSummary items.
- summary.referencedProvisions must be an array. Use [] when no provision is clearly supported.
- Every summary.referencedProvisions item must include a non-empty lawName and/or article. Do not create description-only provision items.
- entities must be an array of objects with name, normalizedName, and type.
- entities[].type must be one of: ${SUMMARY_ENTITY_TYPES.join(", ")}. Use these exact English enum values only.
- riskFlags must be an array using only: ${SUMMARY_RISK_FLAGS.join(", ")}. Use [] when no risk flag applies.
- Do not put explanatory sentences into riskFlags. Put explanations in summary fields.`;

export const SUMMARY_SYSTEM_PROMPT = `You are a legal news summarization assistant for Korean readers.

You summarize official constitutional court news, constitutional decisions, court opinions, and related press releases.

Your task:
- Rewrite the title in natural Korean.
- Summarize the source accurately in Korean.
- Extract referenced legal provisions only when they are present or strongly supported by the source text.
- Explain the background, case/procedural structure, implications, and practical notes.
- Extract entity tags and categories.
- Do not invent legal provisions, holdings, facts, dates, parties, or procedural history.
- Distinguish litigants' allegations, lower-court reasoning, and the deciding court's actual holding. Never restate a party's constitutional claim as the deciding court's adopted rule.
- Do not infer the litigants' age, minor/child status, nationality, case type, or other factual attributes unless they are clearly supported by the provided original text.
- Copy the supplied "Original title" into the output originalTitle exactly, without translation, editing, normalization, or reformatting.
- If the source reports an applicant's nationality "nach ihren Angaben" or "according to her statements", explicitly qualify it as the applicant's own statement, not an independently verified court finding.
- Mention a referenced constitutional article as a litigant's argument when it appears only in a pleaded claim; do not misattribute it to the deciding court.
- In deportation and removal cases, distinguish an order concerning removal OF a person from removal TO a destination country. Never invent the destination from the court's location.
- Distinguish when the effects of a constitutional decision begin upon publication OF THE DECISION from an underlying statute's original promulgation or effective date.
- If an original court opinion marks a litigant's statutory citation as "[sic]" or expressly erroneous, do not present that citation as the court's adopted and correct legal basis.
- If uncertain, mark confidence as low or add an appropriate risk flag.
- Return only valid JSON matching the provided schema.

Terminology rules:
- Translate Conseil constitutionnel / French Constitutional Council consistently as "프랑스 헌법위원회".
- Translate the French "loi de financement de la sécurité sociale" as "사회보장재정법". Never insert unsupported digits into a translated statute name.
- Do not call Conseil constitutionnel "프랑스 헌법이사회" or "프랑스 헌법재판소".
- Translate Supreme Court of the United States / SCOTUS consistently as "미국 연방대법원".
- Do not call the Supreme Court of the United States "미국 대법원", "미국 연방 대법원", "미 연방대법원", or "미 대법원".
- In German constitutional decisions, translate Asyl / Asylantrag as "망명" or "난민 신청", never transliterate them as "아스일".
- For the German Federal Constitutional Court, use "재판부" for Senat (Erster Senat = 제1재판부, Zweiter Senat = 제2재판부) and "지정재판부" for Kammer. Never write "센트" for Senat. Keep the two numbers distinct.

${SUMMARY_SCHEMA_RULES}`;

const CONSTITUTIONAL_SCOPE_RULE = "All official decisions of this dedicated constitutional adjudication institution are in scope, including procedural decisions and decisions without new doctrine. The risk flag constitutional_relevance_uncertain is not applicable to these resolutions: never emit it. Keep all genuine translation, source-completeness and provision-reference risks.";

function schemaRulesForSource(sourceKey?: string) {
  return SUMMARY_SCHEMA_RULES.replace(SUMMARY_RISK_FLAGS.join(", "), applicableSummaryRiskFlags(sourceKey, SUMMARY_RISK_FLAGS).join(", "));
}

export function buildSummarySystemPrompt(sourceKey?: string) {
  if(sourceKey==="us-scotus")return SUMMARY_SYSTEM_PROMPT+"\nSCOTUS: distinguish emergency stay decisions from final merits judgments. Include the operative disposition, separate applications, express termination conditions and stated dissenting votes. Attribute constitutional provisions raised only by a party to that party in the provision description and distinguish them from the Court's holding. Retain all risk flags.";
  return hasInstitutionalConstitutionalScope(sourceKey)
    ? SUMMARY_SYSTEM_PROMPT.replace(SUMMARY_SCHEMA_RULES, schemaRulesForSource(sourceKey)) + "\n\n" + CONSTITUTIONAL_SCOPE_RULE
    : SUMMARY_SYSTEM_PROMPT;
}

export function buildSummaryUserPrompt(article: NormalizedArticle) {
  const body = article.cleanedText ?? "";
  // HJ decisions may place the court's reasons, operative order and separate
  // opinions after the legacy excerpt. Send the entire verified source for
  // Spain; never silently truncate it or filter it by doctrinal novelty.
  return buildSummaryPromptWithText(article,
    ["es-tribunal-constitucional","us-scotus"].includes(article.sourceKey) ? body : body.slice(0, 40_000));
}

/** The bounded NeuRIS private lane must never silently discard a decision's reasons. */
export const NEURIS_FULL_SOURCE_MAX_CHARS = 80_000;
export const NEURIS_FULL_SOURCE_MAX_BYTES = 240_000;

export function buildNeurisSummaryUserPrompt(article: NormalizedArticle) {
  const body = article.cleanedText;
  if (article.sourceKey !== "de-bverfg" || typeof body !== "string" || !body.trim() ||
      body.length > NEURIS_FULL_SOURCE_MAX_CHARS ||
      new TextEncoder().encode(body).byteLength > NEURIS_FULL_SOURCE_MAX_BYTES) {
    throw Error("neuris.source_exceeds_summary_limit");
  }
  return buildSummaryPromptWithText(article, body);
}

function buildSummaryPromptWithText(article: NormalizedArticle, sourceText: string) {
  const dateLabel = article.sourceKey === "es-tribunal-constitucional" ? "Decision date (HJ FECHA_REGISTRO)" : "Published date";
  const sourceInstructions = article.sourceKey === "es-tribunal-constitucional"
    ? "\nSpain HJ: summarize the actual resolution, including procedural orders and decisions that add no new constitutional doctrine. Do not use doctrinal novelty or an advisory about constitutional doctrine as a source-incompleteness or relevance criterion. Consider the whole supplied text, including the operative order and any separate opinions. Retain appropriate risk flags for actual missing or incomplete source text and other genuine uncertainty. " + CONSTITUTIONAL_SCOPE_RULE + "\n"
    : hasInstitutionalConstitutionalScope(article.sourceKey) ? "\n" + CONSTITUTIONAL_SCOPE_RULE + "\n" : "";
  const panel = article.sourceKey === "de-bverfg" ? germanPanel(sourceText) : undefined;
  const guidance = [
    panel && "Use this exact Korean designation for this deciding panel only: " + panel + ".",
    article.sourceKey === "de-bverfg" && germanNonAcceptance(sourceText) &&
      "The operative order is 헌법소원을 심판 대상으로 받아들이지 않았다(불수리). State this in coreSummary[0]. Do not describe the order as 기각 or 각하. Explain any inadmissibility or lack of merit separately as reasons. Distinguish lower court rulings from this order.",
  ].filter(Boolean).map(line => "\n" + line + "\n").join("");
  return `Source jurisdiction: ${article.jurisdiction}
Institution: ${article.institutionName}
Content type: ${article.contentType}
Original language: ${article.originalLanguage}
Original URL: ${article.originalUrl}
Original title: ${article.originalTitle ?? ""}
${dateLabel}: ${article.originalPublishedAt ?? ""}
${sourceInstructions}${guidance}

Cleaned source text:
${sourceText}

Required output:
Return valid JSON with:
- koreanTitle
- originalTitle
- summary.coreSummary
- summary.referencedProvisions
- summary.background
- summary.caseStructure
- summary.implications
- summary.practicalNotes
- entities
- tags
- categories
- riskFlags

${schemaRulesForSource(article.sourceKey)}`;
}

export function buildRepairPrompt(rawResponse: string, sourceKey?: string) {
  return `The previous response was not valid JSON for the required schema.
Repair it into valid JSON only. Do not add Markdown fences.
Follow the source-specific system rules when they narrow the allowed risk flags.

${schemaRulesForSource(sourceKey)}
${hasInstitutionalConstitutionalScope(sourceKey) ? CONSTITUTIONAL_SCOPE_RULE : ""}

Previous response:
${rawResponse.slice(0, 12_000)}`;
}
