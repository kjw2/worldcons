import { workflowInstanceId, type M8TaskMessage } from "@/lib/cloudflare/async-pipeline/contracts";
import { scheduledWorkflowIdentity } from "@/lib/cloudflare/ops-write/native-workflow-runs";
import type { D1RuntimeDatabase } from "@/lib/cloudflare/d1/runtime-binding";

// Check and complete an empty scheduled drain atomically at the primary.
// No work is claimed here. A concurrent insert after the check belongs to
// the next poll, as it would after a normal empty claim.
export async function completeEmptyDrain(db: D1RuntimeDatabase, message: M8TaskMessage): Promise<boolean> {
  if (message.kind !== "admin-job-drain") return false;
  const id = workflowInstanceId(message);
  const slot = scheduledWorkflowIdentity(message, id);
  if (!slot) return false;
  try {
    const now = new Date().toISOString();
    const result = await db.prepare(`INSERT INTO ops_native_workflow_runs_v1
      (kind,scheduled_at,instance_id,started_at,completed_at,status)
      SELECT ?,?,?,?,?,'success'
      WHERE NOT EXISTS (SELECT 1 FROM admin_jobs
        WHERE status IN ('queued','running','cancel_requested') LIMIT 1)
      ON CONFLICT(kind,scheduled_at) DO NOTHING RETURNING instance_id`)
      .bind(slot.kind, slot.scheduledAt, id, now, now).all<{instance_id:string}>();
    if (result.success === false || result.error || !Array.isArray(result.results)) return false;
    if (result.results[0]?.instance_id === id) return true;
    // Redelivery of a cron slot must not dispatch a completed drain.
    const prior = await db.prepare(`SELECT instance_id FROM ops_native_workflow_runs_v1
      WHERE kind=? AND scheduled_at=? AND status='success'`)
      .bind(slot.kind, slot.scheduledAt).all<{instance_id:string}>();
    return prior.success !== false && !prior.error && prior.results?.[0]?.instance_id === id;
  } catch {
    console.warn(JSON.stringify({event:"m8_drain_check_fallback"}));
    return false;
  }
}
