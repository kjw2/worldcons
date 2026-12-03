# Collection P3: stage diagnostics and current dead-letter reconciliation

Date: 2026-12-03 (KST)
Historical status (2026-12-03): source changes applied; reconciliation and SQL-only verification complete; full runtime validation and deployment blocked by remote command timeouts.

Completed on 2026-12-04 (KST): see [P3 deployment completion](./worldcons-collection-p3-completion-20261204.md). The blocked state below records the earlier observation.
Base commit: `4c4adcdcf839381f95db39aa9101047f3f8bf315`
Branch: `fix/worldcons-ops-p0-20261201`

## Implemented source changes

- `lib/cloudflare/ingest-stages/redrive.ts`: one server observation time; due/deferred/exhausted pending counts; active/expired/missing-expiry lease counts; matching oldest fields. Existing status totals remain.
- `app/api/admin/ingest/dead-letter/route.ts`: return the diagnosis and pass optional `jobId` into the actual dead-letter list query.
- `tests/ingest-stage-redrive.test.ts`: deterministic observation times and three new SQLite-backed tests for time/budget classification, lease boundaries, and exact IDs older than the default newest-50 list.

Pending due requires remaining attempts and a NULL or elapsed next-attempt time. Expiry equal to the observation time is expired. The oldest due row is an age signal, not the next priority-ordered claim. Lease counts describe stored expiry, not permission to reclaim. Source/stage rollout admission remains a separate decision.

The exact-ID list is constrained by stage, dead-letter status, and bound ID. The default/latest list remains capped at 50. Stage totals remain stage-wide for an exact-ID GET. GET authentication and all POST/redrive/auth/approval mutations are unchanged.

The common observation time is a comparison reference, not an atomic database snapshot: counts and category rows are separate SELECTs.

## Current reconciliation

Jobs were read at 22:41:32 KST; current Core/Search inputs were assembled at 22:55:44 KST. These reads were not a cross-database transaction.

| Classification | Jobs |
| --- | ---: |
| Already published with matching current owner | 30 |
| Recovered through a successful successor | 2 |
| Alias with a published canonical owner | 15 |
| Old HJ 32148 translation failures after its automatic publication | 2 |
| Historical failures explained by current published owners | 49 |
| Official-metadata review condition | 26 |
| Draft with incomplete-source risk | 2 |
| Metadata-only with official-metadata review condition | 2 |
| NeuRIS identity/source conflict | 1 |
| Jobs with other current conditions | 31 |
| Total | 80 |

The current 80 job IDs exactly matched the previous 80-job set; no jobs were unclassified. The 31 remaining jobs refer to 25 distinct article identifiers. They must not be added to document counts.

All 36 resolved public owners passed current evidence checks: 18 current-generation owners had completed_verified plus version/publication/head/Search-guard/fingerprint agreement; 18 legacy owners had current P3/v4 heads and published Search documents. Legacy owners were not relabeled as E2E verified. All 15 alias-to-owner canonical URLs matched after removing query/fragment.

Every remaining job has at least one current non-length condition; length-only unresolved jobs in this reconciled set: 0. The 20 documents behind 26 official-metadata review jobs have stored source lengths from 5,689 to 131,412 characters. This does not imply human approval is required: the stored machine review conditions need current official-evidence evaluation.

The old native 404 pair maps through successful normalize job `7e2b29fc-146d-4643-8123-9f12379d7dc6` to published owner `0fe891c5-2e9c-4a0e-b0c2-33ce9404f5a5`. The distinct native NeuRIS identity conflict remains unlinked; a possible owner was not treated as confirmed.

HJ 0 and the older German lifecycle-only exception are outside this 80-job accounting. Neither was closed in this step. The German 2022-09-17, 1 BvR 618/22 official identity exists; a fresh source-body comparison was not completed, so internal catalog withdrawal was not treated as proof that the court decision was withdrawn.

## Timing evidence

After the stage completion-clock fix at 17:10:08.991 KST, 9 lease attempts across 8 jobs were observed, with 8 same-attempt success pairs. Lease-to-success elapsed time: min 10.239 s, median 11.6265 s, mean 13.88375 s, max 25.489 s. This includes time after leasing and is not handler-only CPU/runtime duration.

The two German stage waits were 892.339 and 882.310 s, consistent with the 15-minute dispatch cadence. The Spanish recovery involved operator-driven steps; its 11,096.841 s public-judgment retry delay includes the old failure and policy/recovery work. Neither is evidence for increasing throughput limits.

One separate German AI request took 6.338 s (16:45:35.016 to 16:45:41.354 KST), before the stage timing cutoff. It was not pooled into the 8 stage pairs or used to claim an AI p95.

## Validation performed and blocker

Independent code review found no new blocker in the patch scope.

The exact patched SELECT statements and positional bindings were extracted from the unified diff applied to actual pre-change excerpts, then executed in Python SQLite 3.53.1. 27 checks passed, 0 failed. Six buckets, NULL/equal/plus-or-minus-1-ms boundaries, exhausted-attempt precedence, stage separation, oldest ties, newest 50, and an exact older ID passed. With query_only enabled, total_changes stayed 25->25 and 55->55 and complete fixture row snapshots were unchanged.

This SQL-only test does not replace TypeScript tests, typecheck, the complete repository migrations, the D1 runtime adapter, API serialization/authentication checks, or build/deploy verification.

Remote execution evidence:

- `pnpm test:ingest-stages`: timeout after 359.603 s; pnpm command header was written but no test results were returned. Cleanup confirmed.
- Single-file `pnpm exec tsx --test --test-timeout=30000 tests/ingest-stage-redrive.test.ts`: timeout after 89.706 s. Cleanup confirmed.
- Equivalent Node test-runner entry with `node --import tsx`: timeout after 59.809 s. Cleanup confirmed.
- `tsx --version` through pnpm also timed out; cleanup was not confirmed for that read-only version probe.
- Node v26.13.1 and pnpm 10.32.1 version commands succeeded. Git HEAD/index metadata was readable, but Git status timed out, including an untracked-disabled/fsmonitor-disabled probe.
- DevSpace rejected direct dependency-package file reads because the resolved node_modules paths were outside allowed roots. No access-boundary changes or alternate file-read bypasses were made.

Typechecks, Vinext build, dry runs, and live API smoke have not completed. No test-assertion failure is claimed; the available failure evidence is execution timeout. No Root/Ingest deployment was attempted.

## Live state at 23:20:11.882 KST

- Root version: `52566354-b5c9-4a19-9ba0-660c6764fdbf`, 100%.
- Ingest version: `e415472d-d29c-437a-901c-543df181a795`, 100%.
- Ingest Root-verification reference unchanged: `git:0a76f5ba8ab254aa78fdace2ea81ee17b27ce341;worldcons:52566354-b5c9-4a19-9ba0-660c6764fdbf`.
- Pending 0; leased 0; failed 0; dead-letter 80.
- Previously deployed source-length automatic-approval rejection removal remains active.
- No job redrive, publication, historical deletion, raw D1 state mutation, or approval-policy change was performed in P3.

## Resume sequence

1. Restore normal repository/tool execution within the existing workspace boundary; run the relevant ingest-stage tests, Root typecheck, and Ingest typecheck.
2. Review the exact change set, commit the source change, run Vinext build and Root generated-config dry-run.
3. Deploy Root, read its actual version, update the Ingest Root-verification reference to that Root code commit and version, then validate/deploy Ingest.
4. Read-only production smoke: all 7 stage diagnosis responses; exact public-judgment job `ad2369d1-b3c8-414d-a316-c2e8fc898eb3` outside the default latest 50; wrong-stage empty result; unauthenticated 401; existing public case/search regression. Verify versions, reference, flags, and the 8 Ingest crons.
5. Next collection backlog work: evaluate current official evidence for the 20 official-metadata-review documents, separately recover incomplete source documents, and resolve the NeuRIS identity conflict. Retain the 49 explained historical failures as history.
