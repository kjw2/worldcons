import type { SummaryJson } from "@/lib/db/types";
import type { NormalizedArticle } from "@/lib/sources/types";
import { normalizeSummaryCandidate, SummarySchema } from "@/lib/ai/schema";
import { completeJsonWithMetadata, type LlmCompletionOptions, type LlmCompletionResult } from "@/lib/ai/client";
import { buildRepairPrompt, buildSummaryUserPrompt, buildSummarySystemPrompt } from "@/lib/ai/prompts";
import { canonicalizeTerminologyValue } from "@/lib/ai/terminology";
import { ensureJudicialComplaintTags } from "@/lib/tags/judicial-complaint";

export function mockSummary(article: NormalizedArticle): SummaryJson {
  return {
    koreanTitle: "요약 대기 중인 헌법재판 관련 게시물",
    originalTitle: article.originalTitle ?? "Original title",
    summary: {
      coreSummary: ["LLM API 키가 없어 개발용 대체 요약이 생성되었습니다."],
      referencedProvisions: [],
      background: "개발 환경용 대체 데이터입니다.",
      caseStructure: "원문 분석이 아직 수행되지 않았습니다.",
      implications: "실제 배포 환경에서는 LLM 요약으로 대체됩니다.",
      practicalNotes: "OPENAI_API_KEY를 설정한 뒤 다시 요약을 실행하세요.",
    },
    entities: [],
    tags: ["요약대기"],
    categories: ["development"],
    riskFlags: ["source_text_incomplete"],
    aiMetadata: {
      provider: "mock",
      model: "development-fallback",
      generatedAt: new Date().toISOString(),
    },
  };
}

function parseSummaryJson(raw: string, sourceKey: string) {
  const parsed = JSON.parse(raw) as unknown;
  return SummarySchema.parse(normalizeSummaryCandidate(parsed, sourceKey));
}

function attachAiMetadata(summary: SummaryJson, completion: LlmCompletionResult): SummaryJson {
  return {
    ...summary,
    aiMetadata: {
      provider: completion.provider,
      model: completion.model,
      generatedAt: new Date().toISOString(),
    },
  };
}

function finalizeSummary(summary: SummaryJson, article: NormalizedArticle, completion: LlmCompletionResult) {
  const canonicalSummary = canonicalizeTerminologyValue(attachAiMetadata(summary, completion), article.sourceKey);
  const finalized = ensureJudicialComplaintTags(canonicalSummary, {
    sourceKey: article.sourceKey,
    canonicalUrl: article.canonicalUrl,
    cleanedText: article.cleanedText,
    sourceMetadata: article.metadata,
  });
  // A model may paraphrase the official French multi-line title or case number.
  // Gateway output must never overwrite the trusted original title from source.
  if (completion.provider === "cloudflare-ai-gateway" && article.originalTitle?.trim()) {
    return { ...finalized, originalTitle: article.originalTitle };
  }
  return finalized;
}

export async function summarizeArticle(article: NormalizedArticle, options: LlmCompletionOptions = {}): Promise<SummaryJson> {
  const completion = await completeJsonWithMetadata([
    { role: "system", content: buildSummarySystemPrompt(article.sourceKey) },
    { role: "user", content: buildSummaryUserPrompt(article) },
  ], options);

  if (!completion) {
    if (process.env.ALLOW_MOCK_SUMMARY === "true") {
      return mockSummary(article);
    }

    throw new Error("No LLM completion available. Set a provider API key or ALLOW_MOCK_SUMMARY=true for local mock summaries.");
  }

  try {
    return finalizeSummary(parseSummaryJson(completion.content, article.sourceKey), article, completion);
  } catch (error) {
    const repaired = await completeJsonWithMetadata([
      { role: "system", content: buildSummarySystemPrompt(article.sourceKey) },
      { role: "user", content: buildRepairPrompt(completion.content, article.sourceKey) },
    ], options);

    if (!repaired) {
      throw error;
    }

    return finalizeSummary(parseSummaryJson(repaired.content, article.sourceKey), article, repaired);
  }
}
