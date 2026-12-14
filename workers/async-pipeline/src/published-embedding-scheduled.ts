import { isM8KindEnabled, resolveM8RolloutGate } from "@/lib/cloudflare/async-pipeline/contracts";
import { assertPublishedEmbeddingReceipt } from "@/lib/cloudflare/async-pipeline/published-embedding-coordinator";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { readEmbeddingAdmission, type IncrementalEmbeddingRequest } from "@/lib/ingest/published-embedding-incremental";
import type { PublishedEmbeddingResult } from "@/lib/ingest/published-embedding-repair";

export interface EmbeddingScheduleEnvironment {
  M8_SCHEDULER_ENABLED?: string;
  M8_ENABLED_KINDS?: string;
  WORLDCONS_INGEST_STAGE_ENVIRONMENT?: string;
  WORLDCONS_CORE: D1RuntimeDatabase;
  WORLDCONS_APP_SERVICE: {
    runIncrementalPublishedEmbeddings(input: IncrementalEmbeddingRequest): Promise<PublishedEmbeddingResult>;
  };
}

// Off the quarter-hour dispatch slots. Never enqueue a native workflow or
// update its heartbeat. An ambiguous RPC is left for a later fenced tick.
export async function runPublishedEmbeddingScheduled(
  env: EmbeddingScheduleEnvironment, controller: { cron: string; scheduledTime: number }, clock = Date.now,
) {
  const minute = new Date(controller.scheduledTime).getUTCMinutes();
  if (controller.cron !== "* * * * *" || minute % 3 !== 1 || env.WORLDCONS_INGEST_STAGE_ENVIRONMENT !== "production" ||
      !isM8KindEnabled(resolveM8RolloutGate(env.M8_SCHEDULER_ENABLED === "true", env.M8_ENABLED_KINDS), "embedding-backfill")) return [];
  const admission = await readEmbeddingAdmission(env.WORLDCONS_CORE, clock(), minute % 15 === 1);
  const receipts = [];
  for (const selection of ["pending", "missing"] as const) {
    const targets = admission[selection];
    if (!targets.length) continue;
    if (selection === "pending") targets.sort((a,b) => a.articleId < b.articleId ? -1 : 1);
    const r = await env.WORLDCONS_APP_SERVICE.runIncrementalPublishedEmbeddings({ selection, targets });
    assertPublishedEmbeddingReceipt(r, { selection, limit: targets.length, maxNew: selection === "pending" ? 0 : targets.length });
    if (r.items.some(item => !targets.some(t => t.articleId === item.articleId && t.versionId === item.versionId)) ||
        new Set(r.items.map(item => item.articleId)).size !== r.items.length) throw Error("embedding.invalid_incremental_receipt");
    const { status, scanned, newCalls, cached, reused, submitted, awaitingVisibility, verified, failed, skipped, stoppedReason } = r;
    receipts.push({ selection, admitted: targets.length, status, scanned, newCalls, cached, reused,
      submitted, awaitingVisibility, verified, failed, skipped, stoppedReason });
  }
  return receipts;
}
