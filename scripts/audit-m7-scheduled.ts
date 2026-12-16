/** Inspect historical evidence. No retries, writes, publication, or automatic sign-off. */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
type Database = "core" | "ingest" | "ops";
type Row = Record<string, unknown>;
const minute = 60_000;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const time = (v: unknown) => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) ? Date.parse(v) : NaN;
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : NaN;
function requireEvidence(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error("m7." + reason);
}

export function slots(day: string) {
  const midnight = Date.parse(day + "T00:00:00.000Z");
  requireEvidence(/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(midnight) &&
    new Date(midnight).toISOString().slice(0, 10) === day, "date");
  const at = (minutes: number) => new Date(midnight + (minutes - 540) * minute).toISOString();
  return { health: at(317), previous: at(360 - 1440), start: at(360), end: at(360 + 1440), nextHealth: at(317 + 1440) };
}

function read(db: Database, sql: string): Row[] {
  requireEvidence(/^SELECT\s/i.test(sql) && !/;|--|\/\*|\b(INSERT|UPDATE|DELETE|DROP|ATTACH|ALTER|PRAGMA|REPLACE)\b/i.test(sql), "select_only");
  const p = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute",
    "worldcons_" + db, "--remote", "--json", "--command", sql], { cwd: root, encoding: "utf8",
    windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
  requireEvidence(p.status === 0, db + "_read");
  const rows = JSON.parse(p.stdout);
  requireEvidence(rows?.length === 1 && rows[0]?.success === true && rows[0].meta?.rows_written === 0 &&
    rows[0].meta.changed_db === false && Array.isArray(rows[0].results), db + "_response");
  return rows[0].results;
}

export function parityReceipt(event: Row) {
  const d = JSON.parse(String(event.detail));
  requireEvidence(typeof event.id === "string" && !!event.id && typeof event.instance_id === "string" && !!event.instance_id, "missing_operation");
  const p = d.publicationParity, s = p?.snapshot;
  const unresolved = count(p?.unexplainedParityMismatchCount);
  const quarantine = count(p?.quarantineCount);
  const critical = d.violations?.filter((v: Row) => v.key === "p5:publication.parity" && v.severity === "critical");
  requireEvidence(critical?.length === 1 && unresolved + quarantine > 0 &&
    count(p?.parityMismatchCount) === unresolved + count(p?.explainedLegacyOnlyCount) &&
    s?.status === "captured" && Array.isArray(s.mismatches) && Array.isArray(s.quarantines) &&
    s.mismatches.length + count(s.omittedMismatches) === unresolved &&
    s.quarantines.length + count(s.omittedQuarantines) === quarantine &&
    time(event.created_at) <= time(d.generatedAt) && time(d.generatedAt) <= time(s.observedAt) &&
    time(s.observedAt) <= time(event.completed_at) && event.status === "success", "incomplete_receipt");
  const ids = s.mismatches.map((m: Row) => {
    requireEvidence(typeof m.articleId === "string" && uuid.test(m.articleId), "mismatch_id");
    return m.articleId;
  });
  requireEvidence(new Set(ids).size === ids.length, "duplicate_mismatch");
  return { event: event.id, workflow: event.instance_id, observedAt: s.observedAt, unresolved, quarantine,
    rawMismatch: p.parityMismatchCount, explained: p.explainedLegacyOnlyCount,
    omitted: s.omittedMismatches + s.omittedQuarantines,
    mismatches: s.mismatches.map((m: Row) => ({ id: m.articleId, revision: m.lifecycleRevision,
      direction: m.direction, reason: m.reason })) };
}

// Older alerts lack a snapshot. Keep the failure visible without losing
// unrelated stage evidence for the same day. Never print raw event data.
export function inspectAlerts(events: Row[]) {
  const incomplete: { event: unknown; scheduled: unknown }[] = [];
  const captured = [];
  for (const event of events) {
    try {
      captured.push(parityReceipt(event));
    } catch (err) {
      if (!(err instanceof SyntaxError || err instanceof TypeError ||
        (err instanceof Error && err.message.startsWith("m7.")))) throw err;
      incomplete.push({ event: event.id, scheduled: event.created_at });
    }
  }
  return { captured, incomplete };
}

// A later verified generation cannot establish the order of the original stages.
export function publicationOrder(row: Row, jobs: Row[]) {
  const one = (stage: string) => {
    const hits = jobs.filter(j => j.stage === stage && j.article_id === row.article_id && j.source_key === row.source_key);
    return hits.length === 1 && hits[0].confirmed === 1 ? hits[0] : undefined;
  };
  const judge = one("public-judgment"), publish = one("publish"), search = one("search");
  const at = time(row.occurred_at), judgment = time(judge?.completed_at);
  const approved = time(row.approved_at), verified = time(row.verified_at);
  const linked = row.linked === 1 && typeof row.generation_id === "string" && /^[a-f0-9]{64}$/.test(row.generation_id);
  const ref = "generation:" + row.generation_id;
  const order = !Number.isFinite(at) || !Number.isFinite(judgment) ? "unknown" :
    at < judgment ? "before_judgment" : "after_or_at_judgment";
  const evidence = !linked || !(approved <= verified) ? "unconfirmed" : approved > at ? "retrospective" :
    order === "after_or_at_judgment" && approved <= judgment &&
    judge?.result_ref === row.evidence_ref && typeof row.evidence_ref === "string" &&
    publish?.result_ref === ref && search?.result_ref === ref &&
    judge?.next_id === publish?.id && publish?.next_id === search?.id &&
    at <= time(publish?.completed_at) && time(publish?.completed_at) <= time(search?.completed_at) &&
    at <= verified && verified <= time(search?.completed_at) ? "stage_linked" : "unconfirmed";
  return { id: row.article_id, source: row.source_key, actor: row.actor_id, published: row.occurred_at,
    judgment: judge?.completed_at ?? null, search: search?.completed_at ?? null, order, evidence };
}

export function observe(day: string) {
  const t = slots(day);
  const runs = read("ops", `SELECT kind,scheduled_at,instance_id,status,completed_at FROM ops_native_workflow_runs_v1
    WHERE (kind='admin-health' AND scheduled_at='${t.health}') OR (kind='crawler-daily' AND scheduled_at='${t.start}')
    ORDER BY scheduled_at`);
  const alerts = read("ops", `SELECT a.id,a.created_at,a.detail,w.instance_id,w.status,w.completed_at
    FROM admin_ops_events a LEFT JOIN ops_native_workflow_runs_v1 w ON w.kind='watchdog' AND w.scheduled_at=a.created_at
    WHERE a.created_at>='${t.health}' AND a.created_at<'${t.nextHealth}'
      AND (a.summary LIKE '%publication.parity%' OR a.detail LIKE '%publication.parity%' OR a.detail LIKE '%publicationParity%')
    ORDER BY a.created_at LIMIT 101`);
  requireEvidence(alerts.length <= 100, "alert_overflow");
  const discovery = read("ingest", `SELECT j.source_key,j.id,j.status,j.attempt_count,j.completed_at,
    s.observed_count,s.status reservation_status,s.updated_at reserved_at,
    (SELECT count(*) FROM ingest_discovery_items_v1 i WHERE i.job_id=j.id AND i.status='covered_existing') covered,
    (SELECT count(*) FROM ingest_discovery_items_v1 i WHERE i.job_id=j.id AND i.status='reserved') reserved
    FROM ingest_stage_jobs j LEFT JOIN ingest_discovery_scans_v1 s ON j.id=s.job_id AND j.source_key=s.source_key
    WHERE j.created_at='${t.start}' AND j.stage='discovery' ORDER BY j.source_key`);
  const releases = read("core", `SELECT a.source_key,p.article_id,p.actor_id,p.occurred_at,g.generation_id,
    b.created_at approved_at,b.evidence_ref,e.verified_at,
    (e.result='completed_verified' AND g.expected_version_id=p.to_version_id AND g.expected_publication_id=p.publication_id
      AND g.expected_publication_revision=CAST(p.publication_revision AS INTEGER)
      AND g.source_key=a.source_key AND g.expected_publication_state='published'
      AND json_extract(e.evidence_document,'$.approvalKey')=b.approval_key
      AND json_extract(e.evidence_document,'$.generationId')=g.generation_id) linked
    FROM article_publication_history_p3 p JOIN articles a ON a.id=p.article_id
    LEFT JOIN e2e_generation_heads_v1 h ON h.article_id=a.id
    LEFT JOIN e2e_generations_v1 g ON g.generation_id=h.generation_id AND g.article_id=p.article_id
    LEFT JOIN e2e_approval_evidence_v1 b ON b.approval_key=g.approval_key AND b.article_id=p.article_id
    LEFT JOIN e2e_verification_evidence_v1 e ON e.generation_id=g.generation_id
    WHERE p.occurred_at>='${t.start}' AND p.occurred_at<'${t.end}' AND p.to_state='published'
      AND p.from_state IS NULL AND p.publication_revision='1'
      AND a.source_key IN ('de-bverfg','fr-conseil-constitutionnel','es-tribunal-constitucional')
    ORDER BY p.occurred_at LIMIT 101`);
  const ids = releases.map(p => p.article_id);
  requireEvidence(ids.length <= 100 && ids.every(id => typeof id === "string" && uuid.test(id)) &&
    new Set(ids).size === ids.length, "ambiguous_releases");
  const jobs = !ids.length ? [] : read("ingest", `SELECT j.id,j.article_id,j.stage,j.source_key,j.completed_at,j.result_ref,n.id next_id,
    (j.status='succeeded' AND j.completed_at=j.updated_at AND j.lease_expires_at IS NULL
      AND j.claimed_fencing_token=CAST(j.attempt_count AS TEXT) AND j.attempt_count>0 AND e.job_id=j.id
      AND e.stage=j.stage AND e.fencing_token=j.claimed_fencing_token AND e.occurred_at=j.completed_at
      AND e.event_type='job_succeeded') confirmed
    FROM ingest_stage_jobs j LEFT JOIN ingest_stage_job_events e ON e.id='job-succeeded:'||j.id||':'||j.claimed_fencing_token
    LEFT JOIN ingest_stage_job_events v ON v.id='job-advanced:'||j.id||':'||j.claimed_fencing_token AND v.job_id=j.id
      AND v.stage=j.stage AND v.fencing_token=j.claimed_fencing_token AND v.event_type='job_stage_advanced' AND v.occurred_at=j.completed_at
    LEFT JOIN ingest_stage_jobs n ON n.idempotency_key=json_extract(v.safe_details,'$.nextKey')
      AND n.stage=json_extract(v.safe_details,'$.nextStage') AND n.created_at<=j.completed_at
    WHERE j.article_id IN (SELECT value FROM json_each('${JSON.stringify(ids)}'))
      AND j.stage IN ('public-judgment','publish','search') AND j.created_at>='${t.start}' AND j.created_at<'${t.end}' LIMIT 401`);
  requireEvidence(jobs.length <= 400, "job_overflow");
  return { day, slots: t, runs, discovery, alerts: inspectAlerts(alerts),
    firstPublications: releases.map(p => publicationOrder(p, jobs)) };
}

if (process.argv[1] && resolve(process.argv[1]) === here) {
  requireEvidence(process.argv[2] === "--remote" && process.argv.length === 4, "usage_--remote_YYYY-MM-DD");
  const audit = observe(process.argv[3]);
  console.log(JSON.stringify(audit, null, 2));
  if (audit.alerts.incomplete.length) process.exitCode = 2;
}
