import type { D1RuntimeDatabase } from "../d1/runtime-binding";
import { e2eRows } from "../e2e/generation-state";
import { terminalFrom, terminalMatchesEvent } from "./dead-letter-guard";

const day = 86_400_000;
const slot = 21 * 3_600_000; // 06:00 KST
export const CHECK_GRACE_MS = 2 * 3_600_000;

/** HJ is checked on the next daily run. For the court use the first daily
 * run at or after the existing seven-day cooldown, never the audit time. */
export function nextOfficialCheck(last: string, weekly: boolean) {
  const at = Date.parse(last);
  if (!Number.isFinite(at)) return null;
  const k = weekly ? Math.ceil((at - slot) / day) + 7 : Math.floor((at - slot) / day) + 1;
  const next = k * day + slot;
  return Number.isFinite(new Date(next).getTime()) ? new Date(next).toISOString() : null;
}

export interface CourtWait {
  job: string; candidate: string; checked: string; crawl: string; snapshot: string; next: string;
}

/** A missing official body is the only allowed review reason. Check the exact
 * immutable receipt, terminal event, normalize handoff and latest acquisition.
 * A later failure, changed receipt or live lease cannot grant a new crawl. */
export async function courtWaits(db: D1RuntimeDatabase) {
  const rows = await e2eRows(db, `SELECT j.id job,j.article_id candidate,c.completed_at checked,c.id crawl,c.content_hash snapshot
    ${terminalFrom}
    JOIN ingest_stage_jobs n ON j.source_version='neuris-auto-v1:'||n.id
      AND n.id=substr(j.source_version,16) AND n.article_id=j.article_id AND n.source_key=j.source_key
      AND n.stage='normalize' AND n.status='succeeded' AND n.content_hash=j.content_hash
      AND n.result_ref=j.payload_ref AND n.completed_at=j.created_at
      AND n.payload_ref='stages/private-neuris/bverfg-neuris-private-v1/receipt/'||j.content_hash||'.json'
    JOIN ingest_stage_jobs c ON c.id=(SELECT id FROM ingest_stage_jobs x WHERE x.article_id=j.article_id
      AND x.stage='crawl' ORDER BY x.created_at DESC,x.id DESC LIMIT 1)
      AND c.source_key=j.source_key AND c.status='succeeded' AND c.result_ref=n.payload_ref
    WHERE j.source_key='de-bverfg' AND j.stage='translate' AND j.status='dead_letter'
      AND j.last_error_code='neuris.identity_or_source_review_required'
      AND j.last_error_summary='official_source_unavailable' AND j.last_failure_retryable=0
      AND j.article_id LIKE 'native:%' AND (${terminalMatchesEvent})
      AND NOT EXISTS (SELECT 1 FROM ingest_stage_jobs later WHERE later.article_id=j.article_id
        AND later.stage='translate' AND later.created_at>j.created_at)
    ORDER BY c.completed_at,j.id LIMIT 97`);
  if (rows.length > 96) throw Error("official_wait.inventory_limit");
  const result = new Map<string,CourtWait>();
  for (const row of rows) {
    const next = nextOfficialCheck(String(row.checked),true);
    if (next && /^[a-f0-9]{64}$/.test(String(row.snapshot))) {
      result.set(String(row.candidate), { job:String(row.job), candidate:String(row.candidate),
        checked:String(row.checked), crawl:String(row.crawl), snapshot:String(row.snapshot), next });
    }
  }
  return result;
}
