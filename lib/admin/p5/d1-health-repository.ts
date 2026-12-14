import { getRuntimeD1Binding, type D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";
import { resolveP5OperationalPolicy, type P5OperationalPolicy } from "@/lib/admin/p5/policy";
import type { P5HealthEvidence, P5HealthEvidenceScope } from "@/lib/admin/p5/types";
import { publicationParitySql, parsePublicationExclusions } from "@/lib/admin/p5/publication-parity";
import { publicationSnapshot } from "./publication-snapshot";
import { observePublicationStage } from "./publication-stage";
import { classifyP5Lifecycle,P5_OPERATIONAL_LIFECYCLE_SQL,P5_RAW_LIFECYCLE_SQL } from "./lifecycle-evidence";
import { INCREMENTAL_SOURCE_KEYS } from "@/lib/ingest/incremental";
import { discoverySuccessful, readNativeScheduledCollection, readWatchdogDiscovery, resolveCollectionOwners } from "@/lib/ops/watchdog-staged";

export function unavailableP5HealthEvidenceFromD1(start: string, end: string, scope: P5HealthEvidenceScope = "full"): P5HealthEvidence {
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    available: false,
    scope,
    observationWindow: { start, end },
    queue: { states: {}, oldestQueuedAgeSeconds: null, staleLeaseCount: 0, oldestHeartbeatAgeSeconds: null, abortPendingCount: 0, oldestAbortAgeSeconds: null, retryWaitingCount: 0, oldestRetryAgeSeconds: null },
    lifecycle: { backlogCount: 0, oldestReviewAgeSeconds: null, unresolvedAnomalyCount: 0 },
    publication: { legacyPublicCount: 0, explicitPublicCount: 0, parityMismatchCount: 0, quarantineCount: 0, legacyIdentityDigest: "", explicitIdentityDigest: "" },
    outbox: { pendingCount: 0, processingCount: 0, deadLetterCount: 0, oldestUndeliveredAgeSeconds: null },
    sources: [],
    compatibility: { totalCount: 0, legacyReadCount: 0, legacyWriteCount: 0, newReadCount: 0, newWriteCount: 0, fallbackCount: 0, unexplainedLegacyCount: 0, firstObservedAt: null, lastObservedAt: null, bucketCount: 0, legacyReadObserved: false, legacyWriteObserved: false, newReadObserved: false, newWriteObserved: false, fallbackObserved: false, unexplainedLegacyObserved: false, legacyLastSeenAt: null, newLastSeenAt: null },
    inFlight: { legacyCount: 0, newCount: 0, conflict: false },
    governance: { backupRestoreAt: null, backupRestoreExpiresAt: null, approvalSets: [] },
    retention: { commandAttemptsDue: 0, commandEventsDue: 0, lifecycleEventsDue: 0, publicationHistoryDue: 0, contentVersionsDue: 0, compatibilityObservationsDue: 0, deliveredOutboxDue: 0, deadLetterOutboxDue: 0, legalHoldActive: false },
  };
}

function numberValue(value: unknown) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function nullableNumber(value: unknown) {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
}

async function query(binding: D1RuntimeDatabase, sql: string, values: unknown[] = []) {
  const statement = binding.prepare(sql).bind(...values);
  if (typeof statement.all !== "function") throw new Error("p5_health_d1.read_unavailable");
  const result = await statement.all<Record<string, unknown>>();
  if (!result || result.success === false || result.error || !Array.isArray(result.results)) {
    throw new Error(result?.error || "p5_health_d1.read_failed");
  }
  return result.results;
}

function countAge(row: Record<string, unknown>, key: string) {
  return nullableNumber(row[key]);
}

async function readPublication(core: D1RuntimeDatabase, ingest: D1RuntimeDatabase, full: boolean,
  classify: boolean, environment: Record<string, string | undefined>): Promise<P5HealthEvidence["publication"]> {
  const rows = await query(core, publicationParitySql(full, classify, !full));
  if (rows.length !== 1) throw Error("invalid_parity_result");
  const [row] = rows;
  const count = (key: string) => {
    const n = row?.[key];
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw Error("invalid_parity_count");
    return n;
  };
  const legacyPublicCount = count("legacy_public_count");
  const explicitPublicCount = count("explicit_public_count");
  const parityMismatchCount = count("parity_mismatch_count");
  const legacyOnly = (parityMismatchCount + legacyPublicCount - explicitPublicCount) / 2;
  if (!Number.isSafeInteger(legacyOnly) || legacyOnly < 0 || legacyOnly > Math.min(legacyPublicCount, parityMismatchCount)) {
    throw Error("inconsistent_parity_counts");
  }
  const exclusions = classify
    ? parsePublicationExclusions(row.exclusion_reasons, row.explained_legacy_only_count, parityMismatchCount)
    : undefined;
  const publication: P5HealthEvidence["publication"] = {
    legacyPublicCount, explicitPublicCount, parityMismatchCount, quarantineCount: count("quarantine_count"),
    ...(exclusions && exclusions.explainedLegacyOnlyCount <= legacyOnly ? exclusions : {}),
    legacyIdentityDigest: String(row.legacy_digest ?? ""), explicitIdentityDigest: String(row.explicit_digest ?? ""),
  };
  if (!full) {
    const { snapshot, candidates } = publicationSnapshot(row, publication, classify);
    publication.snapshot = snapshot;
    if (classify && snapshot.observedAt) {
      const observedAt = snapshot.observedAt;
      await Promise.all(candidates.slice(0, 4).map(async candidate => {
        candidate.mismatch.stageObservation = await observePublicationStage(core, ingest, candidate, observedAt, environment);
      }));
    }
  }
  return publication;
}

export async function getP5HealthEvidenceFromD1(input: {
  observationStart: string;
  observationEnd: string;
  now?: Date;
  policy?: P5OperationalPolicy;
  scope?: P5HealthEvidenceScope;
  environment?: Record<string, string | undefined>;
}): Promise<P5HealthEvidence> {
  const scope: P5HealthEvidenceScope = input.scope === "operational" ? "operational" : "full";
  const fallback = unavailableP5HealthEvidenceFromD1(input.observationStart, input.observationEnd, scope);
  const ops = getRuntimeD1Binding("worldcons_ops");
  const core = getRuntimeD1Binding("worldcons_core");
  const ingest = getRuntimeD1Binding("worldcons_ingest");
  if (!ops || !core || !ingest) return fallback;

  const now = input.now ?? new Date();
  const policy = input.policy ?? resolveP5OperationalPolicy();
  const nowIso = now.toISOString();
  const observationStart = new Date(input.observationStart);
  const observationEnd = new Date(input.observationEnd);
  if (!Number.isFinite(observationStart.getTime()) || !Number.isFinite(observationEnd.getTime()) || observationStart >= observationEnd || observationEnd.getTime() > now.getTime() + 300_000 || observationEnd.getTime() - observationStart.getTime() > 90 * 86_400_000) return fallback;

  try {
    const full = scope === "full";
    // Old/local schemas keep the raw fail-closed metric. Never infer exclusions from missing evidence.
    const classifyPublication = !full && (await query(core, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('e2e_source_policies_v1','e2e_generation_heads_v1','e2e_generations_v1','e2e_approval_evidence_v1')")).length === 4;
    const commandBefore = new Date(now.getTime() - policy.retention.commandTerminalDays * 86_400_000).toISOString();
    const lifecycleBefore = new Date(now.getTime() - policy.retention.lifecycleAuditDays * 86_400_000).toISOString();
    const publicationBefore = new Date(now.getTime() - policy.retention.publicationAuditDays * 86_400_000).toISOString();
    const observationBefore = new Date(now.getTime() - policy.retention.compatibilityObservationDays * 86_400_000).toISOString();
    const deliveredOutboxBefore = new Date(now.getTime() - policy.retention.deliveredOutboxDays * 86_400_000).toISOString();
    const deadLetterOutboxBefore = new Date(now.getTime() - policy.retention.deadLetterOutboxDays * 86_400_000).toISOString();
    const observationBucketStart = new Date(Date.UTC(observationStart.getUTCFullYear(), observationStart.getUTCMonth(), observationStart.getUTCDate(), observationStart.getUTCHours())).toISOString();
    const observationBucketEnd = new Date(Date.UTC(observationEnd.getUTCFullYear(), observationEnd.getUTCMonth(), observationEnd.getUTCDate(), observationEnd.getUTCHours())).toISOString();
    const readLifecycle=async()=>{
      if(!full&&classifyPublication){
        try{
          const [row]=await query(core,P5_OPERATIONAL_LIFECYCLE_SQL,[nowIso]);
          if(row){
            const classified=await classifyP5Lifecycle(row,now);
            if(classified)return [{...row,classified}];
          }
        }catch{/* A missing classification never excuses a raw SLA violation. */}
      }
      return query(core,P5_RAW_LIFECYCLE_SQL,[nowIso]);
    };
    // An unrelated queue/source read failure must not discard a captured
    // critical parity snapshot or force a second inventory scan.
    const publicationRead = readPublication(core, ingest, full, classifyPublication, input.environment ?? process.env);
    const [opsRows, lifecycleRows, publication, outboxRows, sourceRows, runSources] = await Promise.all([
      query(ops, `SELECT
        (SELECT COALESCE(json_group_object(status, state_count), '{}') FROM (SELECT status, COUNT(*) AS state_count FROM admin_command_runs GROUP BY status)) AS queue_states,
        (SELECT (julianday(?) - julianday(MIN(created_at))) * 86400 FROM admin_command_runs WHERE status = 'queued') AS oldest_queued_age,
        (SELECT COUNT(*) FROM admin_command_attempts WHERE status = 'running' AND lease_expires_at < ?) AS stale_lease_count,
        (SELECT (julianday(?) - julianday(MIN(heartbeat_at))) * 86400 FROM admin_command_attempts WHERE status = 'running') AS oldest_heartbeat_age,
        (SELECT COUNT(*) FROM admin_command_runs WHERE abort_requested_at IS NOT NULL AND finished_at IS NULL) AS abort_pending_count,
        (SELECT (julianday(?) - julianday(MIN(abort_requested_at))) * 86400 FROM admin_command_runs WHERE abort_requested_at IS NOT NULL AND finished_at IS NULL) AS oldest_abort_age,
        (SELECT COUNT(*) FROM admin_command_runs WHERE status = 'retry_wait') AS retry_waiting_count,
        (SELECT (julianday(?) - julianday(MIN(created_at))) * 86400 FROM admin_command_runs WHERE status = 'retry_wait') AS oldest_retry_age,
        (SELECT COUNT(*) FROM admin_jobs WHERE status IN ('queued', 'running', 'cancel_requested')) AS legacy_in_flight,
        (SELECT COUNT(*) FROM admin_command_runs WHERE status IN ('queued', 'running', 'retry_wait')) AS new_in_flight`, [nowIso, nowIso, nowIso, nowIso, nowIso]),
      readLifecycle(),
      publicationRead,
      query(core, `SELECT
        (SELECT COUNT(*) FROM article_cache_outbox_p3 WHERE status = 'pending') AS pending_count,
        (SELECT COUNT(*) FROM article_cache_outbox_p3 WHERE status = 'processing') AS processing_count,
        (SELECT COUNT(*) FROM article_cache_outbox_p3 WHERE status = 'dead_letter') AS dead_letter_count,
        (julianday(?) - julianday(MIN(CASE WHEN status IN ('pending', 'processing') THEN created_at END))) * 86400 AS oldest_undelivered_age
        FROM article_cache_outbox_p3`, [nowIso]),
      query(core, "SELECT source_key, is_active FROM sources ORDER BY source_key"),
      query(ingest, "SELECT source_key, MAX(started_at) AS started_at FROM ingestion_runs GROUP BY source_key ORDER BY source_key"),
    ]).catch(async error => {
      if (!full) fallback.publication = await publicationRead.catch(() => fallback.publication);
      throw error;
    });
    const [opsRow] = opsRows;
    const [lifecycleRow] = lifecycleRows;
    if (!full) fallback.publication = publication;
    const [outboxRow] = outboxRows;
    if (!opsRow || !lifecycleRow || !outboxRow) return fallback;

    let compatibilityRow: Record<string, unknown> | null = null;
    let retentionOpsRow: Record<string, unknown> | null = null;
    let retentionCoreRow: Record<string, unknown> | null = null;
    let retentionLifecycleRow: Record<string, unknown> | null = null;
    let backup: Record<string, unknown> | undefined;
    let approvalRows: Record<string, unknown>[] = [];
    if (full) {
      const compatibilityRows = await query(ops, `SELECT
        COALESCE(SUM(observation_count), 0) AS total_count,
        COALESCE(SUM(CASE WHEN authority = 'legacy' AND direction = 'read' THEN observation_count ELSE 0 END), 0) AS legacy_read_count,
        COALESCE(SUM(CASE WHEN authority = 'legacy' AND direction = 'write' THEN observation_count ELSE 0 END), 0) AS legacy_write_count,
        COALESCE(SUM(CASE WHEN authority = 'new' AND direction = 'read' THEN observation_count ELSE 0 END), 0) AS new_read_count,
        COALESCE(SUM(CASE WHEN authority = 'new' AND direction = 'write' THEN observation_count ELSE 0 END), 0) AS new_write_count,
        COALESCE(SUM(CASE WHEN authority = 'fallback' THEN observation_count ELSE 0 END), 0) AS fallback_count,
        COALESCE(SUM(unexplained_count), 0) AS unexplained_count,
        MAX(CASE WHEN authority = 'legacy' AND direction = 'read' THEN 1 ELSE 0 END) AS legacy_read_observed,
        MAX(CASE WHEN authority = 'legacy' AND direction = 'write' THEN 1 ELSE 0 END) AS legacy_write_observed,
        MAX(CASE WHEN authority = 'new' AND direction = 'read' THEN 1 ELSE 0 END) AS new_read_observed,
        MAX(CASE WHEN authority = 'new' AND direction = 'write' THEN 1 ELSE 0 END) AS new_write_observed,
        MAX(CASE WHEN authority = 'fallback' THEN 1 ELSE 0 END) AS fallback_observed,
        MAX(CASE WHEN unexplained_count > 0 THEN 1 ELSE 0 END) AS unexplained_observed,
        MAX(CASE WHEN authority IN ('legacy', 'fallback') THEN last_observed_at END) AS legacy_last_seen_at,
        MAX(CASE WHEN authority = 'new' THEN last_observed_at END) AS new_last_seen_at,
        MIN(first_observed_at) AS first_observed_at, MAX(last_observed_at) AS last_observed_at,
        COUNT(*) AS bucket_count
        FROM admin_compatibility_observations_p5 WHERE bucket_started_at >= ? AND bucket_started_at <= ?`, [observationBucketStart, observationBucketEnd]);
      compatibilityRow = compatibilityRows[0] ?? null;
      if (!compatibilityRow) return fallback;

      const [retentionOps, retentionCore, retentionLifecycle, backupRows, approvals] = await Promise.all([
        query(ops, `SELECT
          (SELECT COUNT(*) FROM admin_command_attempts WHERE status <> 'running' AND finished_at < ?) AS command_attempts_due,
          (SELECT COUNT(*) FROM admin_command_events e JOIN admin_command_runs r ON r.id = e.run_id WHERE r.finished_at < ?) AS command_events_due,
          (SELECT COUNT(*) FROM admin_compatibility_observations_p5 WHERE bucket_started_at < ?) AS compatibility_due,
          EXISTS(SELECT 1 FROM admin_retention_holds_p5 WHERE released_at IS NULL AND starts_at <= ? AND (expires_at IS NULL OR expires_at > ?)) AS legal_hold_active`, [commandBefore, commandBefore, observationBefore, nowIso, nowIso]),
        query(core, `SELECT
          (SELECT COUNT(*) FROM article_publication_history_p3 WHERE occurred_at < ?) AS publication_history_due,
          (SELECT COUNT(*) FROM article_content_versions_p3 WHERE created_at < ?) AS content_versions_due,
          (SELECT COUNT(*) FROM article_cache_outbox_p3 WHERE status = 'delivered' AND delivered_at < ?) AS delivered_outbox_due,
          (SELECT COUNT(*) FROM article_cache_outbox_p3 WHERE status = 'dead_letter' AND dead_lettered_at < ?) AS dead_letter_outbox_due`, [publicationBefore, publicationBefore, deliveredOutboxBefore, deadLetterOutboxBefore]),
        query(core, "SELECT COUNT(*) AS lifecycle_events_due FROM article_lifecycle_events_p2 WHERE occurred_at < ?", [lifecycleBefore]),
        query(ops, "SELECT evidence_at, expires_at FROM admin_governance_evidence_p5 WHERE evidence_type = 'backup_restore' AND outcome = 'successful' ORDER BY evidence_at DESC LIMIT 1"),
        query(ops, "SELECT evidence_digest, role_key, actor_hash, expires_at FROM admin_governance_evidence_p5 WHERE evidence_type = 'owner_approval' AND outcome = 'approved' AND note_code = 'retirement.readiness.v2' AND expires_at > ? ORDER BY evidence_at DESC", [nowIso]),
      ]);
      retentionOpsRow = retentionOps[0] ?? null;
      retentionCoreRow = retentionCore[0] ?? null;
      retentionLifecycleRow = retentionLifecycle[0] ?? null;
      backup = backupRows[0];
      approvalRows = approvals;
      if (!retentionOpsRow || !retentionCoreRow || !retentionLifecycleRow) return fallback;
    }

    const approvalGroups = new Map<string, { roles: Set<string>; actors: Set<string>; expiresAt: string | null }>();
    for (const row of approvalRows) {
      const digest = String(row.evidence_digest ?? "");
      const group = approvalGroups.get(digest) ?? { roles: new Set<string>(), actors: new Set<string>(), expiresAt: null };
      if (typeof row.role_key === "string") group.roles.add(row.role_key);
      if (typeof row.actor_hash === "string") group.actors.add(row.actor_hash);
      if (typeof row.expires_at === "string" && (!group.expiresAt || row.expires_at < group.expiresAt)) group.expiresAt = row.expires_at;
      approvalGroups.set(digest, group);
    }
    const approvalSets = [...approvalGroups].map(([evidenceDigest, group]) => ({
      evidenceDigest,
      roles: [...group.roles].filter((role): role is "operations" | "data" | "security" => role === "operations" || role === "data" || role === "security"),
      distinctActorCount: group.actors.size,
      expiresAt: group.expiresAt,
      status: "active" as const,
    })).filter((set) => /^[0-9a-f]{64}$/.test(set.evidenceDigest));
    const latestRunBySource = new Map(runSources.map((row) => [String(row.source_key ?? ""), row.started_at]));
    const environment = input.environment ?? process.env;
    const ownershipConfigured = environment.WORLDCONS_INGEST_STAGES_ENABLED !== undefined || environment.M8_SCHEDULER_ENABLED !== undefined;
    const { stagedSources, nativeSources } = resolveCollectionOwners(environment);
    const slotEnd = observationEnd.toISOString();
    const slotStart = new Date(observationEnd.getTime() - 31 * 86_400_000).toISOString();
    const sources = (await Promise.all(sourceRows.map(async (row) => {
      const sourceKey = String(row.source_key ?? "");
      let latestValue = latestRunBySource.get(sourceKey);
      const incremental = INCREMENTAL_SOURCE_KEYS.find(key => key === sourceKey);
      if (ownershipConfigured && incremental) {
        const staged = stagedSources.includes(incremental);
        const native = nativeSources.includes(incremental);
        latestValue = null;
        if (staged && !native) {
          const [latest] = await readWatchdogDiscovery(ingest, sourceKey, slotStart, slotEnd);
          if (discoverySuccessful(latest, slotEnd)) latestValue = latest.created_at;
        } else if (native && !staged) {
          const [latest] = await readNativeScheduledCollection<{
            status: string; scheduled_at: string; started_at: string; finished_at: string | null; metadata: string;
          }>(ingest, sourceKey, slotStart, slotEnd);
          if (latest?.status === "completed" && latest.finished_at && latest.finished_at >= latest.started_at &&
              latest.finished_at <= slotEnd && JSON.parse(latest.metadata).outcome === "success") latestValue = latest.scheduled_at;
        }
      }
      const latestRunAt = typeof latestValue === "string" && Number.isFinite(Date.parse(latestValue)) && latestValue <= nowIso ? latestValue : null;
      return {
        sourceKey,
        active: numberValue(row.is_active) === 1,
        latestRunAt,
        freshnessAgeSeconds: latestRunAt ? Math.max(0, Math.floor((now.getTime() - Date.parse(latestRunAt)) / 1000)) : null,
      };
    }))).filter((source) => /^[a-z0-9][a-z0-9._-]{0,79}$/.test(source.sourceKey));
    const states = typeof opsRow.queue_states === "string" ? JSON.parse(opsRow.queue_states) as Record<string, number> : {};
    const legacyInFlight = numberValue(opsRow.legacy_in_flight);
    const newInFlight = numberValue(opsRow.new_in_flight);
    const compatibility = compatibilityRow ?? {};
    const retentionOpsDue = retentionOpsRow ?? {};
    const retentionCoreDue = retentionCoreRow ?? {};
    const retentionLifecycleDue = retentionLifecycleRow ?? {};

    return {
      schemaVersion: 1,
      generatedAt: nowIso,
      available: true,
      scope,
      observationWindow: { start: input.observationStart, end: input.observationEnd },
      queue: {
        states,
        oldestQueuedAgeSeconds: countAge(opsRow, "oldest_queued_age"),
        staleLeaseCount: numberValue(opsRow.stale_lease_count),
        oldestHeartbeatAgeSeconds: countAge(opsRow, "oldest_heartbeat_age"),
        abortPendingCount: numberValue(opsRow.abort_pending_count),
        oldestAbortAgeSeconds: countAge(opsRow, "oldest_abort_age"),
        retryWaitingCount: numberValue(opsRow.retry_waiting_count),
        oldestRetryAgeSeconds: countAge(opsRow, "oldest_retry_age"),
      },
      lifecycle: ("classified" in lifecycleRow ? lifecycleRow.classified as P5HealthEvidence["lifecycle"] : undefined) ??
        { backlogCount: numberValue(lifecycleRow.backlog_count), oldestReviewAgeSeconds: countAge(lifecycleRow, "oldest_review_age"), unresolvedAnomalyCount: numberValue(lifecycleRow.unresolved_anomaly_count) },
      publication,
      outbox: { pendingCount: numberValue(outboxRow.pending_count), processingCount: numberValue(outboxRow.processing_count), deadLetterCount: numberValue(outboxRow.dead_letter_count), oldestUndeliveredAgeSeconds: countAge(outboxRow, "oldest_undelivered_age") },
      sources,
      compatibility: {
        totalCount: numberValue(compatibility.total_count), legacyReadCount: numberValue(compatibility.legacy_read_count), legacyWriteCount: numberValue(compatibility.legacy_write_count), newReadCount: numberValue(compatibility.new_read_count), newWriteCount: numberValue(compatibility.new_write_count), fallbackCount: numberValue(compatibility.fallback_count), unexplainedLegacyCount: numberValue(compatibility.unexplained_count), firstObservedAt: typeof compatibility.first_observed_at === "string" ? compatibility.first_observed_at : null, lastObservedAt: typeof compatibility.last_observed_at === "string" ? compatibility.last_observed_at : null, bucketCount: numberValue(compatibility.bucket_count),
        legacyReadObserved: numberValue(compatibility.legacy_read_observed) > 0, legacyWriteObserved: numberValue(compatibility.legacy_write_observed) > 0, newReadObserved: numberValue(compatibility.new_read_observed) > 0, newWriteObserved: numberValue(compatibility.new_write_observed) > 0, fallbackObserved: numberValue(compatibility.fallback_observed) > 0, unexplainedLegacyObserved: numberValue(compatibility.unexplained_observed) > 0, legacyLastSeenAt: typeof compatibility.legacy_last_seen_at === "string" ? compatibility.legacy_last_seen_at : null, newLastSeenAt: typeof compatibility.new_last_seen_at === "string" ? compatibility.new_last_seen_at : null,
      },
      inFlight: { legacyCount: legacyInFlight, newCount: newInFlight, conflict: legacyInFlight > 0 && newInFlight > 0 },
      governance: { backupRestoreAt: typeof backup?.evidence_at === "string" ? backup.evidence_at : null, backupRestoreExpiresAt: typeof backup?.expires_at === "string" ? backup.expires_at : null, approvalSets },
      retention: {
        commandAttemptsDue: numberValue(retentionOpsDue.command_attempts_due),
        commandEventsDue: numberValue(retentionOpsDue.command_events_due),
        lifecycleEventsDue: numberValue(retentionLifecycleDue.lifecycle_events_due),
        publicationHistoryDue: numberValue(retentionCoreDue.publication_history_due),
        contentVersionsDue: numberValue(retentionCoreDue.content_versions_due),
        compatibilityObservationsDue: numberValue(retentionOpsDue.compatibility_due),
        deliveredOutboxDue: numberValue(retentionCoreDue.delivered_outbox_due),
        deadLetterOutboxDue: numberValue(retentionCoreDue.dead_letter_outbox_due),
        legalHoldActive: numberValue(retentionOpsDue.legal_hold_active) === 1,
      },
    };
  } catch {
    return fallback;
  }
}
