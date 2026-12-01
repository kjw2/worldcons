import type { D1RuntimeDatabase } from "../../../lib/cloudflare/d1/runtime-binding";
import { enqueueIngestStageDiscovery, type IngestStageRawBucket } from "./ingest-stage-handlers";
import type { NativeCrawlerSource } from "./native-crawler";
import { neurisMode } from "./neuris-bverfg";

/** Daily staged discovery producer, called by the existing crawler cron. */
export async function enqueueDailyStageDiscovery(db: D1RuntimeDatabase, bucket: IngestStageRawBucket,
  input: { sources: readonly NativeCrawlerSource[]; now: string; limit: number; mode?: string }) {
  const enqueued: Array<{ sourceKey: NativeCrawlerSource; created: boolean; lane?: "neuris-shadow" }> = [];
  const mode = neurisMode(input.mode);
  for (const sourceKey of input.sources) {
    if (sourceKey === "de-bverfg" && mode === "invalid") {
      console.error(JSON.stringify({ event: "ingest_stage_discovery_source_blocked", sourceKey, reason: "neuris.invalid_mode" }));
      continue;
    }
    const request = { sourceKey, limit: input.limit, now: input.now, trigger: "cron" } as const;
    const { created } = await enqueueIngestStageDiscovery(db, bucket, request);
    enqueued.push({ sourceKey, created });
    if (sourceKey === "de-bverfg" && mode === "shadow") {
      const probe = await enqueueIngestStageDiscovery(db, bucket, { ...request, neurisShadow: true });
      enqueued.push({ sourceKey, created: probe.created, lane: "neuris-shadow" });
    }
  }
  return enqueued;
}
