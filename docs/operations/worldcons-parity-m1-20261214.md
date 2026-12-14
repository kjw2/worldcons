# WorldCons operational stabilization M1 · publication parity

Local follow-up to db523ab. P3-M3 remains closed. No release or data change is part of this record.

## What the December 14 records establish

All times below are UTC on 2026-12-14. Read-only checks used worldcons_ops, worldcons_ingest and worldcons_core. The six Core IDs below are from the French intake, **not** a reconstruction of the alert membership.

| Docket | Core article ID | Summary persisted | Applied lifecycle completion | Approval recorded | P3 published |
| --- | --- | --- | --- | --- | --- |
| 2026-1239 QPC | cab9c194-4b73-4f38-bf9c-aa9b0100c393 | 00:30:24.271 | 00:30:25.074 | 00:45:21.141 | 01:00:24.289 |
| 2026-6589 SEN | c0ff00bb-85b6-475b-9cd0-a52de32a3281 | 00:45:25.915 | 00:45:27.766 | 01:00:19.373 | 01:15:23.414 |
| 2026-1235 QPC | 7fb930d1-29be-43da-8aa3-c7ea63b85dc2 | 01:00:23.832 | 01:00:24.638 | 01:15:19.279 | 01:30:23.794 |
| 2026-1240 QPC | 78320fb6-5264-4250-ad9c-ae130f477170 | 01:15:38.705 | 01:15:39.533 | 01:30:19.355 | 01:45:23.865 |
| 2026-6590 SEN | 769acaef-f635-4743-bd06-5582aa2173c6 | 01:30:23.587 | 01:30:24.387 | 01:45:19.473 | 02:00:22.098 |
| 2026-1237 QPC | be6b0b1e-198f-4034-916d-8563097be738 | 01:45:24.361 | 01:45:25.184 | 02:00:18.261 | 02:15:19.831 |

- All 18 translate, public-judgment and publish jobs succeeded on attempt one. Both source_version and content_hash matched the present article hash. Each approval pipeline_run_id matched its judgment job, the source artifact reference matched the job input, and the judgment result matched the Core evidence reference. The automatic generation agreed with the approval key, snapshot hash and source content hash. Initial P3 history was null to published, revision 1. Version and publication identities and revisions matched the generation. Freshness was recorded current at publication.
- The 00:45 scheduled Watchdog ran from 00:45:23.899 to 00:45:29.273 according to ops_native_workflow_runs_v1. The admin_ops_events evaluation began at 00:45:24.115. Its critical parity entry stored only key, severity and summary. The value 2 combines unexplained differences and unresolved quarantine. The receipt does not separate the two, identify articles or timestamp the SQL read.
- For 1239, job events show public-judgment succeeded and advanced at 00:45:23.549, before evaluation began. For 6589, translate was leased and dispatched at 00:45:04.000 and succeeded and advanced at 00:45:38.922. The second summary and lifecycle completion fell **inside** the run. The 02:15:00 and 03:45:00 state-change receipts omit parity. A successful 04:00 workflow receipt alone says nothing about its inner SLA values. Key-only deduplication previously suppressed repeat events with changed members.
- The proven mechanism is that legacy membership can begin on summary while protected P3 awaits judgment, approval and publication. The timing fits a rotating gap. Exact attribution of the two units to either case is unproven. Current rows and later successful transitions do not establish the historical snapshot.
- At 07:28:32.972 the existing Core query returned legacy 2,505, explicit 2,491, raw 14, explained 14 (11 protected withdrawals, 3 verified aliases), unexplained 0 and unresolved quarantine 0. The revised query at 07:30:52.955 returned the same results with empty samples.

## How to interpret new evidence

The threshold remains zero. A matched job **still counts as critical**. Ingest owns the job and Core owns publication. They cannot share a transaction. A queued job can fail, a lease can expire, and the approval ledger alone cannot establish current work. No diagnostic grants approval, publishes, changes a visibility decision or adds an exclusion. Full retirement continues to require raw parity and identity digests.

Both Watchdog writers store detail.publicationParity on a parity violation. The existing created_at may be the scheduled slot. Use snapshot.observedAt for the Core statement time. One SQL statement produces counts, up to eight unexplained differences (explicit-only first, then ID), and up to eight unresolved quarantines ordered by ID and anomaly code. Look at omittedMismatches and omittedQuarantines before interpreting a sample as exhaustive. Null publication fields mean no current P3 row. An unavailable snapshot means details are missing or inconsistent. A top-level unavailable status means no usable parity aggregate. Treat either as requiring investigation.

For up to four sampled first-publication candidates in the protected FR/ES path, stageObservation can report matched_job, unverified or unavailable. No observation implies no corroboration. A match requires the current source hash in both Ingest key positions, a contiguous first-attempt chain, a pristine pending job or a dispatched live lease, and a separate Core identity and eligibility recheck. The five-minute lease, 20-minute per-stage limit and 40-minute summary limit only bound diagnostic matching. Publish also requires a matching canonical approval identity, ledger receipt, judgment job and approval artifact key. The normalized article hash and the canonical approval source hash use different algorithms. The two secondary observation times are independent of the original Core timestamp. No body, title, URL, metadata, payload reference, approval document or error text is included in the parity receipt.

The healthy comparison read 29,836 versus 29,882 Core rows in these two observations, a difference of 46 (about 0.15%). At 96 Watchdog runs plus one daily admin-health run this would add roughly 4,462 rows read per day at this corpus size. No additional inventory pass or polling. On a candidate alert the maximum extra work is four Ingest and four Core indexed lookups. Article hash input is capped at 128 KiB per candidate, receipt fields at 8 KiB. Distinct alert observations append to existing Ops events even with the same violation keys, up to 96 scheduled Watchdog receipts per day before retries. Ordinary signature deduplication and 30-day retention remain in effect.

## Controller rollout

1. Review the M1 diff and local checks. No D1 migration, new binding, feature flag, schedule change, preview, repair or backfill is needed.
2. Use the normal controller release process for the Root worker and the Ingest worker. Pin the Ingest deployment reference to the approved source revision and released Root version per the existing release convention. Verify both active versions.
3. Observe the next normal scheduled run. Healthy parity needs no extra event. At the next natural alert inspect the bounded Ops evidence below. Check that unexplainedParityMismatchCount plus quarantineCount matches the violation and account for any omitted rows. Investigate every explicit-only or unresolved quarantine and every stale or failed transition. Never release from this diagnostic.
4. If evidence capture fails or read cost regresses, roll back the worker versions and their matching reference together. Keep existing receipts intact.

```sql
SELECT created_at, json_extract(detail,'$.generatedAt') AS evaluation_started,
       json_extract(detail,'$.publicationParity') AS parity
FROM admin_ops_events
WHERE created_at >= ? AND created_at < ? AND event_type='watchdog_violation'
  AND json_type(detail,'$.publicationParity') = 'object'
ORDER BY created_at DESC LIMIT 5
```

## Local validation

| Command | Result |
| --- | --- |
| `pnpm exec tsx --test tests/publication-parity-watchdog.test.ts tests/p1-publication-parity.test.ts tests/p5-d1-health-repository.test.ts tests/watchdog-d1.test.ts` | 23 passed, included in M8 |
| `pnpm test:m8` | 76 passed, including 11 new regressions |
| `pnpm test:p5` | 21 passed, 1 PostgreSQL integration skipped |
| `pnpm test:ops` | 10 passed |
| `pnpm test:p3` | 8 passed, 1 PostgreSQL integration skipped |
| `pnpm exec tsx --test tests/m11-admin-ops-events-write-authority.test.ts tests/m11-admin-ops-events-read-parity.test.ts tests/m11-core-publication-write-authority.test.ts` | 35 passed |
| `pnpm exec tsx --test tests/e2e-p0-m4-verification.test.ts tests/e2e-p0-m4-staged.test.ts tests/m8-cache-outbox-drain.test.ts` | 33 passed |
| `pnpm typecheck` and `pnpm m8:typecheck` | Both passed on final sources |
| `pnpm build:vinext` | Passed with existing browser data age and route classification warnings |
| `pnpm exec wrangler deploy --dry-run --config dist/server/wrangler.json` | Passed, gzip 1,950.05 KiB |
| `pnpm m8:dry-run` | Passed, gzip 2,322.97 KiB |
| `pnpm exec eslint lib/admin/p5/d1-health-repository.ts lib/admin/p5/evaluator.ts lib/admin/p5/publication-parity.ts lib/admin/p5/publication-snapshot.ts lib/admin/p5/publication-stage.ts lib/admin/p5/types.ts lib/ops/watchdog.ts tests/publication-parity-watchdog.test.ts` | Zero errors, one existing unused watchdogRows import warning |
| `git diff --check` | Passed |

183 distinct tests passed, zero failed. P3_TEST_DATABASE_URL and P5_TEST_DATABASE_URL were unset. An earlier root check reported TS2345 at public-list-guard.ts line 295. The baseline compiler comparison and two subsequent root checks passed. The guard is unchanged. The new receipt has only been exercised locally.
