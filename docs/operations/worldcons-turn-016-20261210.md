# WorldCons P3-M3 — continuation turn 016 (2026-12-10 KST)

## Turn015 actual scheduled failure evidence
- Actual 2026-12-10 10:30 KST embedding instance m8-embedding-backfill-2026-12-10T01-30-00-000Z complete, inner deferred, 160 scanned/159 verified/1 generated and submitted/1 awaiting visibility/0 failed. Ops native heartbeat deferred (01:30:40.554Z–01:32:11.011Z).
- Actual 06:00 KST crawler instance m8-crawler-daily-2026-12-09T21-00-00-000Z failed; native heartbeat 21:00:53.846Z–21:39:43.834Z. Checkpointed managed inventory changed while processing.
- Before changes public2481, pending1, errors0, leases0, provider cooldown clear.

## Fix and verification
- Codex gpt-6.2-sol high directly implemented both fixes in Windows workspace ws_6bc5e5147b. Source commit c9eb12f90592dd7d0c54e279e28c9d696639a423 (10 files, +480/-42). Generation budget and normal 160-item cohort unchanged; generation RPC zero automatic retries. Pending-only readback maxNew0, no Vectorize upsert, max3 rounds with two-minute Workflow sleeps, max4 pages of50 each. Original receipt preserved, strict latest readiness and verification required before promotion. Search mismatch captured before reconciliation writes; fresh durable inventory checkpoints, newly managed IDs in batches of12, at most two refreshes, other errors propagate and ongoing churn fails closed.
- Local focused102/102, final focused48/48; suites embeddings64, m8 65, e2e-p0-m5 75, e2e-p0-m3 25, d1-search-projection16, native-crawler224, ingest-stages95, ingest-workflow16, ops10, masterdash24 all pass (614 suite executions, not necessarily unique). Both typechecks, diff check and ingest dry-run pass. An old source assertion was updated to verify new checkpoint/zero-retry policy; embedding repair tests included in test:embeddings.

## Production deployment and current evidence
- Ingest-only production deployment at 2026-12-10T05:31:25.826241Z: version 4f9e5485-fdc8-430c-be9e-77dcde418a7d, deployment 1665472d-b2f2-4264-a242-63640cf3a689, 100% independently confirmed via Cloudflare MCP. Root unchanged 949b3d4b-72a5-49f0-a199-0cba4047661f 100%. Existing Root RPCs/schema, cron schedule, provider and generation limits unchanged. No preview, push, merge, forced retry, manual workflow trigger, manual production embedding generation or historical record change.
- Post-deploy D1 public2481/pending1/errors0/leases0. Live MasterDash degraded due to existing collection failed and embedding deferred heartbeats; missing published artifact1, pending1, failed0, raw Core gap15/public-only15/unresolved0; latest 14:30 admin-job-drain and watchdog succeeded BEFORE new deploy (not evidence of post-deploy success). Do not claim recovery from deployment alone.

## Acceptance and next turn
- Turn016 source fixes, regression verification, production deployment complete. P3-M3 final scheduled acceptance remains open. Next actual 2026-12-11 06:00 KST crawler and 10:30 KST embedding runs; confirm actual terminal result and matching Ops native heartbeat, search/FTS parity, D1 published/evidence and Vectorize count, provider/lease readiness, zero AI calls and submissions for readback, and live MasterDash. Do not substitute manual execution or rewrite old heartbeats. Turn017 final scheduled verification after actual runs.
