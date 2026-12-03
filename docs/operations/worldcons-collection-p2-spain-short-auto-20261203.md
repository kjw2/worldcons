# WorldCons collection P2 — verified short Spanish AUTO recovery

> Historical snapshot through 19:06 KST. The user's subsequent instruction removed the automatic-approval source-length rejection. HJ 32148 is now automatically approved, published and Search-verified. See [the 22:09 KST follow-up](worldcons-automatic-approval-length-rule-removal-20261203.md). The manual-only next action below is superseded.

- Date: 2026-12-03 (KST)
- Runtime commits: `cd1045bf9c9967954a1e76c0e803157849d800a9`, `0d40de173f10ac870c5566465bc1e082f7204ecc`
- Ingest deployment: `a2b2a7bf-53fe-481d-aa05-3c0ced06d867`, 100%, 18:57:00 KST.
- Root deployment retained: `52566354-b5c9-4a19-9ba0-660c6764fdbf`.
- Historical outcome at 19:06 KST: source recovery and Korean summary completed; the then-current 2,000-character automatic-approval rule rejected publication. Publication/Search had not completed at that observation time.

## Target and before/after

| Field | Before | After |
|---|---|---|
| Core article | `c8982dbe-f7e8-4dae-934b-047d7378c8ba` | Same owner |
| Official case | HJ 32148 / AUTO 55/2026 / 2026-09-22 | Revalidated against fresh official JSON |
| Cleaned text | 77 characters (title/URL fallback) | 1,773 characters |
| Status | `metadata_only` | `summarized` |
| Translation | Not completed | `translated`, summary exists |
| Lifecycle | `metadata_only / not_ready / needs_review` | `source_text_ready / complete / unreviewed` |
| Attention | `collection.metadata_only` | Clear |
| Source review | Exact `strict_source_text_gate_failed` | Cleared atomically after proof |
| P3 versions / publications / generations / approval evidence | 0 / 0 / 0 / 0 | 0 / 0 / 0 / 0 |
| Search documents | 0 | 0 |

Official URL: https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32148

Before content hash: `158a598f3e29a12aa3b97d58e95b775d44c3518256007786dd71f1142d172d12`.

Recovered content hash: `dacf2e9876985875a5172e0c8ecf4699f8b71811fe0b7f862cb94f3e2624643d`.

## Collection policy and protections

`spain-hj-short-auto-v1` admits official AUTO documents of 500–1,999 normalized characters only after URL/request/response HJ identity, case number/year, current decision date and all three substantive named sections validate. The existing sufficiently long path remains unchanged. Optional votes and ECLI are not required.

The observed sections are antecedents 1,217, fundamentals 324, operative text 228, votes 0; separators add four characters for 1,773 total. An official notice, malformed/empty sections, stale proof, wrong identity/date, or an unrelated/manual review does not become publishable through this policy.

Only the exact two-field machine review `{required:true,reason:"strict_source_text_gate_failed"}` can be cleared. Recovery protects existing summaries, manual/closed/approved review states, content versions and publications. Atomic compare-and-swap checks cover concurrent changes to source, review, summary and publication/version state.

The existing IAM workflow supports an immutable, hash-bound `refresh-short-source` request. It seeds an ordinary crawl and follows current fenced completion events to the first unfinished stage. Due time, leases, attempt limits and stage settings remain enforced. Terminal jobs are not re-driven.

Targeted crawl-to-normalize jobs retain the request version and an isolated artifact; later stages deduplicate on the committed Core content hash. The target must remain the same official owner with the expected previous hash at the write boundary.

## Live stage results

| Stage | Job ID | Result | Completed KST |
|---|---|---|---|
| Crawl | `a899157c-4a3d-4420-9aed-72284c946262` | Succeeded, attempt 1 | 18:58:16 |
| Normalize | `5e1bbee0-6607-4395-bd91-2740d379b19c` | Succeeded, attempt 1 | 18:59:03 |
| Translate / summary | `77ceccd7-d800-4da6-9cae-d46f27774bba` | Succeeded, attempt 1 | 18:59:51 |
| Public judgment | `a81158b9-29a8-431e-bad2-99aa86a28285` | `dead_letter`, attempt 1, `e2e.automatic_approval_review_required` | 19:00:15 |
| Publish / Search | None | Not executed | — |

One stage attempt is not a measurement of AI provider call count. The durable Core summary exists and `translation_attempt_count` is 0; do not claim one provider request from those fields.

### Approval boundary

`lib/cloudflare/e2e/automatic-approval.ts` rejects `cleanedSourceText.length < 2000`. The actual source is 1,773 characters; this unchanged approval rule directly explains the automatic approval rejection. Current summary risk flags are empty, but that does not override the length rule or prove human review.

The existing authenticated admin review path supports a 500-character source minimum and a snapshot-bound human receipt. Its preview hash and authenticated actor are mandatory. No approval receipt was fabricated, no threshold was changed, and no publish command or terminal-job reset was issued. The next publication action requires review and consent for this exact article and its current source/summary snapshot.

A public search for `AUTO 55/2026` returned only SENTENCIA 55/2026 (HJ 32121); it is a different case. The target HJ 32148 is absent from the exact Core-ID Search projection. Do not present the SENTENCIA result as this AUTO.

## Replay and protected cohort

Original immutable request: `p2-es-hj32148-short-auto-20261203`; source `es-tribunal-constitucional`; HJ `32148`; operator `chatgpt:worldcons-collection-p2`; expected old hash as above. Reuse the exact command for an observation replay; changing request payload under the same request ID is rejected.

Workflow `p2-es-hj32148-20261203-07` replayed at 19:05:59–19:06:00 KST:

- `created:false`, existing root crawl reused.
- Followed three normal lineage edges to public judgment.
- `observedStatus:dead_letter`, `outcome:terminal`, `enqueued:0`.
- Before 19:05:47 and after 19:06:51 snapshots match for all scoped jobs, Core state/hash/text length/summary presence and length/update time, publication/generation/evidence counts and Search count.
- Four new recovery stage jobs remain; nine total scoped historical jobs remain, including the two old translation dead letters.
- Canonical owner count remains one.

All 24 pre-existing `official_metadata_requires_review` articles are unchanged between 18:26:09 and 19:04:37 KST. IDs, article status, physical review state, lifecycle review state, content hash and updated time compare exactly. The cohort includes four metadata-only and 20 summarized records.

## Verification

| Suite | Passing tests |
|---|---:|
| `pnpm test:native-crawler` after actual-schema correction | 217 |
| `pnpm test:ingest-stages` | 81 |
| Lifecycle P2 + M11 publication authority + E2E M5 source CAS | 24 |
| Total distinct tests | **322** |

Root `pnpm typecheck`, Ingest `pnpm m8:typecheck`, and `pnpm m8:dry-run` passed. Coverage includes 499/500/1999/2000 boundaries, stale/forged proof, identity/date and malformed sections, same-hash recovery, real SQLite races, request conflicts, terminal replay, dispatcher constraints, and artifact separation across recovery requests.

The live official read-only probe returned HTTP 200, 7,434 bytes, 1,773 normalized characters and valid persisted evidence. Raw response SHA-256: `0c5727fe7a637bd3ee5c3c8500b58a47dcaded9069b9cc4ebd65e73a32b703a8`.

## Deployment findings corrected

Workflow 01 rejected string-valued REST `params` before seeding. Use an object-valued `params` field. Workflow 02 then exposed a query against nonexistent `content_versions`; it was terminated before any target Core or stage-job write. The actual table is `article_content_versions_p3`.

Commit `0d40de1` corrected the query and replaced handwritten test Core tables with actual Core migrations. The fixture now asserts the actual table and foreign-key, unique and NOT NULL constraints. The production SQL preflight and workflows 03–05 then succeeded.

No schema migration, binding, cron or Root deployment change was needed. The eight Ingest schedules, FR/ES/DE staged source scope and NeuRIS primary/automatic configuration are retained.

## Follow-up

The prior manual-only follow-up is superseded by the user's explicit source-length-rule removal and the completed automatic publication/Search run. See [the follow-up record](worldcons-automatic-approval-length-rule-removal-20261203.md) for the policy change, normal audited retry, public retrieval and replay evidence. Earlier observations above are retained as history.
