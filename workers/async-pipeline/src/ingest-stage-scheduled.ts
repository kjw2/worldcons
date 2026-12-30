import { INGEST_STAGE_NAMES, type IngestStage } from "@/lib/cloudflare/ingest-stages/contracts";
import { dispatchIngestStagePass, type IngestStageQueueSender } from "@/lib/cloudflare/ingest-stages/dispatcher";
import { ingestStageGateFromEnvironment, isIngestStageEnabled, resolveIngestBootstrapSources } from "@/lib/cloudflare/ingest-stages/flags";
import { evaluateOwnershipPairing } from "@/lib/cloudflare/ingest-stages/paired-ownership";
import { duePendingStages, dueRecoveryStages, SCHEDULED_OWNER_PREFIX } from "@/lib/cloudflare/ingest-stages/scheduled-claim";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { NATIVE_CRAWLER_SOURCES } from "./native-crawler";
import { stagedE2EOptionsFromEnvironment } from "./staged-e2e";

type StageEnvironment = Parameters<typeof stagedE2EOptionsFromEnvironment>[0] & {
  WORLDCONS_INGEST: D1RuntimeDatabase;
  WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST?: string;
  M8_CRAWLER_SOURCE_EXCLUDE?: string;
  WORLDCONS_FRANCE_LEGIFRANCE_MODE?: string;
  WORLDCONS_BVERFG_NEURIS_MODE?: string;
  WORLDCONS_NEURIS_AUTO_ENABLED?: string;
};

/** Only this path starts scheduled attempts. No bootstrap, archive scans, outbox
 * repair, dead-letter counts, handler calls or legacy M8 messages on fast ticks. */
export async function dispatchScheduledStages(
  env: StageEnvironment, controller: { cron: string; scheduledTime: number },
  queueFor: (stage: IngestStage) => IngestStageQueueSender, leaseSeconds: number,
  clock = () => new Date().toISOString(),
) {
  const freshOnly = controller.cron === "* * * * *";
  if (freshOnly && new Date(controller.scheduledTime).getUTCMinutes() % 15 === 0) return [];
  if (!freshOnly && controller.cron !== "*/15 * * * *") return [];
  const gate = ingestStageGateFromEnvironment(env as unknown as Record<string, string | undefined>);
  const enabled = INGEST_STAGE_NAMES.filter(stage => isIngestStageEnabled(gate, stage));
  if (!enabled.length) return [];
  const raw = env.WORLDCONS_INGEST_STAGE_SOURCE_ALLOWLIST ?? "";
  const paired = evaluateOwnershipPairing(raw.split(","), (env.M8_CRAWLER_SOURCE_EXCLUDE ?? "").split(","));
  if (!paired.paired) throw Error("ingest_stage.ownership_mismatch");
  const approved = stagedE2EOptionsFromEnvironment(env)?.sources ?? [];
  const sources = resolveIngestBootstrapSources(raw, NATIVE_CRAWLER_SOURCES).filter(source =>
    source === "de-bverfg"
      ? env.WORLDCONS_BVERFG_NEURIS_MODE === "primary" && env.WORLDCONS_NEURIS_AUTO_ENABLED === "true"
      : approved.includes(source));
  if (!sources.length) return [];
  const ingestDb = env.WORLDCONS_INGEST;
  const stages = freshOnly ? await duePendingStages(ingestDb, enabled, clock())
    : await dueRecoveryStages(ingestDb, enabled, clock());
  const passes = [];
  for (const stage of stages) {
    const franceApi = env.WORLDCONS_FRANCE_LEGIFRANCE_MODE === "api";
    // Never accelerate the ungoverned French website fallback.
    const eligible = freshOnly && !franceApi && (stage === "discovery" || stage === "crawl")
      ? sources.filter(source => source !== "fr-conseil-constitutionnel") : sources;
    if (!eligible.length) continue;
    const now = clock();
    passes.push(await dispatchIngestStagePass({
      ingestDb, stage, queue: queueFor(stage), now, workerId: `${SCHEDULED_OWNER_PREFIX}${controller.cron}:${now}`,
      limit: 1, leaseSeconds, respectFranceApiCooldown: franceApi, scheduled: { freshOnly, sources: eligible },
    }));
  }
  return passes;
}
