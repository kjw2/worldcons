import { articleReviewSql } from "@/lib/cloudflare/ingest-stages/dead-letter-authority";
import { CHECK_GRACE_MS, nextOfficialCheck } from "@/lib/cloudflare/ingest-stages/official-wait";
import { e2eRows } from "@/lib/cloudflare/e2e/generation-state";
import type { StageDatabases } from "./stage-evidence";

// This is a live article inventory. It overlaps the terminal-job register
// and must never be added to the count of dead letters or recoveries.
export async function readHjWaits(db:StageDatabases, now:string) {
  const { core,search,ingest } = db;
  if (!core || !search) throw Error("exceptions.wait_authority_unavailable");
  const read = () => e2eRows(core,`SELECT r.id,r.hj_id,r.canonical_url,r.fetched_at,r.awaiting,
      json_extract(a.source_metadata,'$.ingestion.runId') run_id
    FROM (${articleReviewSql}
      WHERE a.source_key='es-tribunal-constitucional' AND a.lifecycle_collection_state='metadata_only'
      AND json_extract(a.source_metadata,'$.sourceTextStatus')='awaiting_hj_full_text' LIMIT 97) r
    JOIN articles a ON a.id=r.id ORDER BY r.id`);
  const rows = await read();
  if (rows.length>96) throw Error("exceptions.wait_inventory_limit");
  if (!rows.length) return [];
  const refs = await e2eRows(ingest,`SELECT n.id,n.result_ref article,n.completed_at,e.id event_id,
      c.id crawl,c.result_ref url,c.completed_at checked
    FROM ingest_stage_jobs n
    JOIN ingest_stage_job_events e ON e.job_id=n.id AND e.event_type='job_succeeded' AND e.stage=n.stage
      AND e.occurred_at=n.completed_at AND e.fencing_token=n.claimed_fencing_token
    JOIN ingest_stage_jobs c ON c.article_id=n.article_id AND c.source_key=n.source_key
      AND c.stage='crawl' AND c.status='succeeded' AND c.completed_at=n.created_at AND c.source_version=n.source_version
    WHERE n.id IN (SELECT value FROM json_each(?)) AND n.source_key='es-tribunal-constitucional'
      AND n.stage='normalize' AND n.status='succeeded' AND n.completed_at<=? LIMIT 97`,
    JSON.stringify(rows.map(r => /^ingest-stage:([a-f0-9-]{36})$/.exec(String(r.run_id))?.[1] ?? null)),now);
  const visible = await e2eRows(search,`SELECT article_id FROM search_documents
    WHERE article_id IN (SELECT value FROM json_each(?)) LIMIT 97`,JSON.stringify(rows.map(r => r.id)));
  if (refs.length>96 || JSON.stringify(rows)!==JSON.stringify(await read())) throw Error("exceptions.wait_inventory_changed");
  return rows.map(row => {
    const found = refs.filter(r => "ingest-stage:"+r.id===row.run_id && r.article===row.id
      && r.url===row.canonical_url && Date.parse(String(row.fetched_at))<=Date.parse(String(r.checked))
      && Date.parse(String(r.checked))<=Date.parse(String(r.completed_at)));
    const ref = found.length===1 ? found[0] : null;
    const next = ref && nextOfficialCheck(String(ref.checked),false);
    const overdue = Boolean(next && Date.parse(now)>=Date.parse(next)+CHECK_GRACE_MS);
    const confirmed = row.awaiting===1 && next && !visible.some(v => v.article_id===row.id);
    return { articleId:row.id, hjId:row.hj_id, normalizeId:ref?.id??null, crawlId:ref?.crawl??null,
      eventId:ref?.event_id??null, lastCheckedAt:ref?.checked??null, nextCheckAt:next, overdue,
      action:!confirmed ? "quarantine_and_alert" : overdue ? "recheck_overdue" : "recheck_source",
      alert:!confirmed || overdue };
  });
}
