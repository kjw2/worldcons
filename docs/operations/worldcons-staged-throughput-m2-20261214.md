# WorldCons M2 · staged ingestion throughput

Local change against `762b0d4`. The December 14 handoff describes 86 Spanish discoveries, 31 successful Spanish crawls by about 17:01 KST, a German `neuris.http_525` retry and six French publications with verified search. These are different populations. Discovery includes covered records and rechecks. Do not infer 55 missing publications or manufacture a redrive. Production was not queried or changed for this work.

## Scheduling contract

| Trigger | Work |
| --- | --- |
| 06:00 KST daily (`0 21 * * *`) | Existing idempotent discovery bootstrap, limit one per configured source. Native M8 retains US SCOTUS. |
| Minute, excluding minutes divisible by 15 | Run the existing repair, discovery reservation and metadata tasks. Then check for due first attempts in one Ingest statement. Only scheduled discovery requests can start early. No seeding, recovery scans, DLQ counts or native M8 fanout here. |
| Quarter hour | Existing NeuRIS archive handoff, live dispatch outbox replay (up to four), all enabled stages including retries and expired leases, DLQ counts, legacy M8 scheduler and Watchdog. This owns the dispatch opportunity for that minute. |

The existing minute tick covers both fanout and cold starts. It needs no recursive Queue producer or additional resource. A completion commits the next job as before. Each stage can admit **one** job at a time and pipeline with other stages. The current 300-second fenced leases, seven single-consumer queues, physical retry settings, job budgets and atomic parent/child transitions stay in effect. Increasing the general dispatch limit cannot increase scheduled claims above one.

* The production stage gate and paired exclusion list must agree. FR/ES use the configured automatic approval cohort and verifier. DE uses the primary NeuRIS automatic lane. Canary payloads stay out of scheduled claims. Operator dispatch remains explicit. The US native scheduler and the separate summary drain retain their existing policies.
* On fast ticks use the oldest 128 dated pending rows due per active stage. Order eligible sources by least recent scheduled start, then use priority and due time within a source. A large blocked prefix can hide work until the quarter-hour pass, which considers the full due set and gives recovery priority. A retry, a NULL-date redrive or a reclaim never takes a fast slot. Retry dates remain lower bounds.
* The conditional claim rechecks capacity, due time, attempt count, fence and provider holds. First attempts require no prior outbox entry for their unique message ID. Only the recovery pass examines failed outboxes. A D1 batch stamps only the winning attempt. The slot lasts through the current UTC minute with minimum spacing of 15 seconds for normalize, judgment and publish, 45 seconds for discovery, crawl, translate and search. A live lease blocks a second scheduled job even after this time. Discovery and crawl also exclude each other for the same source.
* Queue delay can compress deliveries. At handler entry a second fenced permit spaces scheduled fetch starts per source and translation starts across sources by at least 45 seconds. Fetches also check outstanding source permits. New keys in the existing Ingest governor table are bounded to 21 stage/source pairs, three fetch keys and one shared summary key. They never shorten PISTE, NeuRIS, court or backfill holds.
* France retains the 3-second API governor and the legacy one-hour rate/auth check. The legacy error and update columns lack a supporting index. If the indexed discovery/crawl pending plus dead-letter population exceeds 512, fast FR fetch admission defers to the full quarter-hour check. Website mode also waits for that check. DE retains the 10-second NeuRIS and 30-second court controls and a 30-second post-handler fetch gap.
* Spain previously created fresh pacing maps per candidate. Scheduled HJ now also spaces robots, direct requests and browser navigations by at least 2 seconds and observes longer robots delays. A 429, 5xx or explicit retry header on an error stops fallbacks and defers the source for at least 15 minutes or the later Retry-After. A wait over 30 seconds is deferred. No new URL, browser path or provider is added.
* The scheduler never calls AI. Normal scheduled translation checks Core identity, durable summary, holds and `translation_next_attempt_at` before requesting the existing single-article service. Recognized quota errors hold the shared scheduled summary lane for 15 minutes. NeuRIS keeps its own journal. One stage attempt can involve multiple existing upstream operations including Gateway repair or embedding. The pacing applies only to scheduled jobs. No new model fallback or approval path exists.
* A failed send retains the deterministic outbox identity. The next due claim under a new fence can rearm it. Terminal outboxes require explicit operator recovery. A bookkeeping failure after acceptance keeps the lease. Only a matching live lease is eligible for scheduled replay. Old acknowledgements cannot update a replacement payload. Delivery remains at least once.

## Capacity and cost

The previous ceiling was four attempts per stage per hour. The new ceiling at regular cadence is 60, including four slots available to recovery. With all six post-discovery stages required and each job finishing before the next tick, N ready records take N+5 dispatch slots. For 86 this is 91 minutes versus 22 h 45 min in 15-minute slots, allowing up to one slot for the first dispatch. The local SQLite burst used 86 ES, six FR and one DE **synthetic ready jobs**, with simulated success after 36 seconds at each stage. All 558 transitions finished in 98 slots. The fixture uses real claims, outboxes, deliveries and parent/child writes.

Two hours is an operating target for eligible work. It excludes listing time, waiting for publication of source text, review holds, provider cooldowns, retry dates and earlier backlog. A stage routinely taking 60–119 seconds including Queue delay can reduce a regular pipeline to about 30/hour. Long-running calls, lost ticks and multiple retries reduce it further. Expiry cannot cancel an already started external operation.

Local Workerd D1 measurements used the checked-in Ingest tables and indexes in an isolated Miniflare database, a fake sender and compatibility date `2026-09-20` (the installed emulator predates the production date). Figures cover dispatch SQL only. They exclude consumers, archive work, existing minute tasks, Core, R2, provider charges and the Watchdog.

| Sample | Statements | Rows read | Rows written |
| --- | ---: | ---: | ---: |
| Previous seven empty stage selects per quarter | 7 | 7 | 0 |
| New seven empty stage selects per quarter | 7 | 14 | 0 |
| New minute preflight, empty or 5,000 completed and 5,000 future | 1 | 7 | 0 |
| 93 due crawls in that 10,000-row mix, all sources cooling | 2 | 125 | 0 |
| Same mix, ES selected | 10 | 768 | 17 |
| Next check with a live crawl lease | 2 | 102 | 0 |
| Previous crawl pass with 93 due and 9,907 succeeded | 8 | 10,202 | 15 |
| New minute pass with 93 due and 9,907 succeeded, FR selected | 10 | 547 | 17 |

Production costs depend on the workload and query planner. The old claim plan could read the entire stage. Reconciliation now seeks both stage and status. The minute preflight uses the covering `ingest_stage_jobs_claim_idx`, with no sort, and capacity uses `ingest_stage_jobs_lease_idx`. The 1,344 non-quarter ticks/day add 9,408 sampled idle reads. Including the 96 quarter-hour stage checks, an empty day goes from 672 to 2,016 statements and 672 to 10,752 rows read. This adds no idle writes, Queue messages or provider requests. These estimates exclude outbox reconciliation and counts. Each successful scheduled claim adds one logical pacing write in the batch. Fetch/translation admission adds one permit write, with a further post-fetch or cooldown update. Costs move earlier as more eligible work completes per hour. A due but blocked stage can incur one bounded candidate query per minute.

## Controller release and observation

1. Review the diff. No schema migration, new binding, cron, Queue setting or feature flag is required. Confirm production still has Ingest migrations through 0007 and the configured ownership pair FR/ES/DE. Keep Root at the M1 version `032839e7-7f5d-4d20-8a67-36b9f2d23fa3` if still active. Root only uses the unchanged repository read/register functions via NeuRIS. Scheduled claims, dispatch, transport and handler wiring run in Ingest.
2. Pin the Ingest deployment reference to the reviewed implementation revision and the verified active Root version following the existing release convention. Build and release Ingest only. Check health, actual active versions, stage allowlist, dispatch limit 1, primary NeuRIS, and native effective source US. Do not manually trigger discovery, workflows or repairs.
3. Observe normal minute and quarter-hour `ingest_stage_dispatch` receipts, Queue age, completion latency, retries, D1 reads/writes, provider errors, Gateway usage and search verification. Idle fast ticks are silent. Compare stage job events by job ID and fencing token. For the next 06:00 cycle count distinct registrations, eligible attempts, review holds and completed search separately. Check future retry dates and governor holds before labeling work stalled.
4. Keep [M1 parity evidence and zero threshold](worldcons-parity-m1-20261214.md) intact. Investigate every unexplained mismatch and unresolved quarantine, including matched in-flight observations. No diagnostic authorizes publication.
5. If duplicate live leases, unexpected provider traffic, excess reads, rising DLQs, approval discrepancies or native fanout appear, stop rollout. Restore the verified previous Ingest version and matching reference (M1 record `352acd4d-adf0-4567-bc14-a650eb6feacf`). Account for any outstanding M2 source/summary cooldowns before resuming the older scheduler, which does not read the new keys. Keep all jobs, fences, outboxes, governor rows and M1 evidence. No SQL rollback, Queue purge or redrive.

For read-only checks, bind the stage name in the first query and the current UTC ISO timestamp in the other two.

```sql
SELECT stage,source_key,status,count(*) AS jobs,min(next_attempt_at) AS oldest_due,
       min(lease_expires_at) AS earliest_expiry
FROM ingest_stage_jobs
WHERE stage=? AND status IN ('pending','leased')
GROUP BY stage,source_key,status;

SELECT source_key,last_request_started_at,next_request_not_before
FROM source_request_governor_states
WHERE next_request_not_before>? ORDER BY next_request_not_before LIMIT 30;

SELECT stage,count(*) AS live
FROM ingest_stage_jobs WHERE status='leased' AND lease_expires_at>?
GROUP BY stage HAVING count(*)>1;
```

## Local verification

* `pnpm test:ingest-stages` passed 107 tests including 12 M2 regressions. The SQLite fixture loads the real migrations. It exercises the covering plan, quarter-hour plan, burst, cooldown and lease races, failed and ambiguous sends, stale deliveries, terminal outboxes, ownership, stale summaries and approval holds.
* `pnpm test:m8` passed 76 tests including M1 parity. France and NeuRIS suites passed 94 tests. The combined P3, M11 Core publication, E2E verification/staged/approval/discovery, summary drain and canary run passed 144 with the P3 PostgreSQL integration skipped because its database URL was unset. The overlapping native, France, canary and staged regression run passed 143.
* `pnpm typecheck`, `pnpm m8:typecheck`, ESLint on the changed TypeScript files and `git diff --check` passed. `pnpm m8:dry-run` built the Ingest bundle locally at 10,777.28 KiB, 2,327.20 KiB gzipped. No live workflow, provider request, data change or release was used for verification.
