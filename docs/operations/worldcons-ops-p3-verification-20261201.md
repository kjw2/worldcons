# WorldCons P3-M3 production verification — 2026-12-01 KST

## Scope and status
- Deployment checkpoint `119b73d28980948115684ef8b893b6e4a3dae5b7`. Production remains Root `f1d70db2-b62a-49de-a2f8-50e50f4e296d` and ingest `fada92b5-29d7-4aa6-afc4-2e79f2f40574`, both 100%. No additional deployment, schema change, or push.
- P2-M2 physical DLQ recovery complete at the observed checkpoint; P2-M3 final candidate now has verified source artifact, but Core normalization and candidate CAS disposition are still pending. P3-M3 is not yet complete: first post-deployment daily crawl and longer-period scheduled heartbeat slots have not occurred.
- No synthetic production data, fake scheduled messages, backdated heartbeat rows, approval override, or whole-index rebuild.

## Real post-deployment scheduling
- 14:00 and 14:15 KST scheduled admin-job-drain and watchdog: all four heartbeat rows success, real Workflow instances and completion timestamps. 14:15 admin-job-drain 14:15:15.327–15.726, watchdog 14:15:15.361–19.273. Earlier 14:00 run documented in P3 deployment report.
- Watchdog 14:15: DE/US/FR/ES collection state completed (the 06:00 pre-deployment collection: discovered 1/0/8/70 respectively), no source-silent or unexplained publication parity violation. Pre-deployment heartbeat slots for admin-job-drain/watchdog no longer reported missing; six longer-period task slots still missing because the new table began at deployment.
- Watchdog execution status success does not mean its evaluation is healthy. Retained warnings for historical 78 stage dead-letter records, review latency (28 articles needs_review: DE 1, ES 25, US 2), and candidate backlog (1). Review policy and past failures must not be suppressed or autoapproved.
- 14:00 outbox delivered 3/3, failed 0. 14:15 outbox selected 0, failed 0. Cache outbox age warning resolved. At 14:17:11 all 4,593 outbox rows delivered; none pending/failed.
- Actual automatic-publication predicate `hasPendingP3Publication` against production Core returned false, with no write or drain. The old blocked review item is not an eligible candidate. No new observed repeated ineligible error, but first actual scheduled publication drain still due at 18:50 KST.
- Ingest public health HTTP 200, scheduler enabled, kind policy valid, native lane US only and staged FR/ES/DE ownership preserved.

## Final German source recovery and DLQ closure
- 2 BvR 1430/26: native crawl job `07a5a8b6-42d1-4abf-8ae3-7782b9aaaf4e` succeeded 14:15:11.442 KST, attempt 3/8, fence 3 (attempts 1–2 returned HTTP 525). Result official canonical URL https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/08/rk20260827_2bvr143026.html.
- Read back R2 `stages/ingest-crawl/de-bverfg/2774c488f8fcc052b2f96567644017d6ac6d0997442cddb423fc5022e224720d.json`: 8,004 characters, canonical URL exact, metadata ECLI:DE:BVerfG:2026:rk20260827.2bvr143026 present in source body, `bverfg-ecli-exact-v1`, sourceUrlVerified=true. Staged artifact still has sourceTextAvailable=false/publishable=false from the input collection metadata; the normalizer owns these final dispositions. No new public claim before normalizing.
- Normalize job `e69d9747-03d6-49a5-9585-c1b2d9a398f7` pending, not yet Core article. Keep original candidate `d4a0447c-4d44-44ba-a7b8-bc2b2f375966` retrying until actual normalize result, verified exact identity and source_text_ready article. Then archive prior candidate and perform guarded single-row fetched reconciliation; let standard translation/publication/search pipeline run. All 12 original backlog candidates now have a source or evidence-backed exclusion disposition, but only 11 candidate records fully processed.
- Old physical crawl DLQ message `375f468c81f7c25f24c46baf5e3277fb`: job identity and full message match, old fence 1 < successful fence 3; archive/read-back verified at R2 `operations/worldcons/p3/20261201/dlq/375f468c81f7c25f24c46baf5e3277fb.json`, purge by exact ref succeeded. At 14:17:11 KST Queue metrics confirmed **all 18 WorldCons queues backlog 0** and crawl DLQ peek empty. No new fence-2 stale physical message appeared. Historical durable failed jobs unchanged.
- 14:15 actual staged publish of 2 BvR 1588/26 succeeded; staged search for 1 BvR 1811/26 succeeded. The former's search-stage job remains pending (existing public index already present). These are real post-deployment downstream actions; not a full new daily discovery cycle.

## Corpus and verification
- At 14:14:10 KST: 2,475 articles, 2,430 P3 published, 0 pending translation; 2,429 current eligible / search_documents / search_fts. Complete ID set match: missing, extra and duplicate 0. Raw parity 37, explained 37, unexplained 0, unresolved quarantine 0. No full rebuild.
- Current generation heads: 72 completed_verified, 11 legitimate blocked, 0 failed or pending. Both repaired FR current generations stay verified; historical superseded verifier records are audit evidence only.

## Cost observation
- Actual Cloudflare GraphQL d1AnalyticsAdaptiveGroups sums, equal 15-minute windows KST 13:40–13:55 pre-deploy vs 13:58–14:13 post-deploy, sampled after 14:14. Includes normal public traffic and operator verification queries; analytics ingestion delay and traffic mix mean this is an indicative observation, not a causal cost-saving claim or final billing.
| Database | Pre rows read | Post rows read | Pre rows written | Post rows written |
|---|---:|---:|---:|---:|
| Core | 1889640 | 636147 | 395 | 76 |
| Ingest | 68251 | 68102 | 132 | 100 |
| Ops | 4385 | 4403 | 15 | 13 |
| Search | 2195296 | 982439 | 23 | 12 |
| Total | 4157572 | 1691091 | 565 | 201 |
- Initial analytics command quoting failed (no remote mutation). Re-ran using a local ignored script and confirmed HTTP 200; moved the empty shell-generated stray file to .wrangler. No auth material copied or emitted.
- Need comparable complete scheduled-cycle and longer observation before final cost acceptance.

## Remaining actual scheduled evidence (KST)
- Next normal stage dispatch 2026-12-01 14:30 (normalize final German case and search stage), then downstream slots as due.
- Translation drain 2026-12-01 18:30; publication drain 18:50 (verify no repeated ineligible failure and no unnecessary full search sync).
- Admin-health 2026-12-02 05:17, actual daily discovery/crawl 06:00, embedding backfill 10:30, analytics retention 11:00. Inspect actual instance IDs/results and matching new heartbeat rows; verify legitimate no-new discoveries against durable staged/native evidence. These slots have not occurred as of this checkpoint.
- Final P3-M3 acceptance only after these records, candidate/normalization follow-up, index parity/queues, and cost observation. Existing review cases require actual human review; preserve justified exclusions and historical evidence.
