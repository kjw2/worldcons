# WorldCons collection P1, ECLI search and completion-clock repair — 2026-12-03

## Scope and status

This phase follows the completed P0-2 scheduled NeuRIS AI response recovery rollout. ECLI runtime commit: `0a76f5ba8ab254aa78fdace2ea81ee17b27ce341`. Ingest completion-clock runtime commit: `a9e2e50a1fe2d649657b3df18cb2e67a50a21651`.

Full ECLI search and completion-clock repairs have passed verification and are deployed. The genuinely new NeuRIS candidate described below completed all seven ordinary stages on their first attempts. Automatic AI, public judgment, publication, verified public Search and final stage termination are complete. The duplicate ordinary discovery request reused the existing job without new work or record growth.

All user-facing times below are KST. Production database inspections were read-only unless an explicitly named existing Workflow initiated ordinary work.

## Full ECLI search

The public connector previously treated `ECLI:DE:BVerfG:2026:rk20261110.2bvr219726` as a generic concept query. It returned ten unrelated cases without the target, whereas docket `2 BvR 2197/26` returned the correct case.

The target's immutable public P3 metadata contains the docket and collection flags but no ECLI or identifier snapshot. Its ECLI remains in the immutable NeuRIS promotion. The fix therefore does not infer a decision from its docket or rewrite published data.

- A complete ECLI is normalized for NFKC, surrounding whitespace and case, retaining punctuation and the complete decision identity.
- The common ranked path resolves identity from a currently eligible immutable publication. NeuRIS records without a public ECLI snapshot require the sealed promotion/release tuple to match the exact article, public version, version hash, canonical URL, evidence hash and normalization job.
- A matching published Search document, the normal public filters, and existing generation/metadata freshness checks are still required.
- A valid but unknown full ECLI returns an empty exact result. It does not trigger embedding, semantic expansion, lexical fallback or an unfiltered article list.
- Provider preflight preserves the original ECLI before source-word normalization. Catalog exact matching uses the original ECLI punctuation and an ECLI-specific cursor ranking version; existing catalog visibility remains authoritative.
- No migration, reindex, publication rewrite, new approval gate or AI rerun was needed.

Runtime files: `lib/search/ecli.ts`, `lib/cloudflare/search-ranked/ecli.ts`, `lib/cloudflare/search-vector/ranked.ts`, `lib/search/vector.ts`, `lib/integrations/cclrag2/provider-handler.ts`, and `lib/cloudflare/search-catalog/case-catalog-search.ts`.

## Development verification

Final regression total across the three relevant suites: **256/256 passed**. The ECLI suite passed 109/109 in 68267.086 ms; after the clock repair, `pnpm test:ingest-stages` passed 80/80 in 2434.7861 ms and `pnpm test:bverfg-neuris` passed 67/67 in 293019.8475 ms. All reported zero failures, cancellations and skips. Root and Ingest typechecks, Ingest dry-run and `git diff --check` were repeated successfully for the clock repair.

ECLI-specific verification:

- Six-file regression run: **109/109 passed**, zero failed/cancelled/skipped, 68267.086 ms.
- The regression set covers actual SQLite identity resolution, a real-shape legacy NeuRIS P3 record without ECLI, case variants, punctuation collisions, same-docket/different-decision isolation, exact empty results, sealed tuple mismatches, private/withdrawn/stale/unindexed records, public filters and pagination, generation freshness, public wrappers, the ChatGPT service, provider preflight and existing docket/concept behavior.
- The first focused run passed 33/35. The two integration fixture failures were corrected by modeling the actual Worker runtime and preserving the existing provider official-source authorization contract; production guards were not relaxed. The subsequent 109-test run is the final test evidence.
- Root `pnpm typecheck` and Ingest `pnpm m8:typecheck` passed.
- `pnpm build:vinext`, Root deployment dry-run and `pnpm m8:dry-run` passed.
- The new `tests/ecli-search.test.ts` is included in `test:search-repository`, which the existing `verify:release` command already runs. The existing catalog test suite includes the added punctuation regression.
- Independent runtime review and `git diff --check` found no remaining blocker.

Regression command:

```text
pnpm exec tsx --test tests/ecli-search.test.ts tests/d1-case-catalog-visibility.test.ts tests/search-repository.test.ts tests/cclrag2-search-api.test.ts tests/chatgpt-plugin-mcp.test.ts tests/d1-ranked-search.test.ts
```

## Production deployment and public checks

| Worker | Version | Activated KST | Traffic |
|---|---|---|---|
| worldcons | 52566354-b5c9-4a19-9ba0-660c6764fdbf | 2026-12-03 16:30:56 | 100% |
| worldcons-ingest | 20eb25a6-9662-421e-93b9-e6c5d7912273 | 2026-12-03 17:10:08 | 100% |

The actual Ingest verifier reference is:

```text
git:0a76f5ba8ab254aa78fdace2ea81ee17b27ce341;worldcons:52566354-b5c9-4a19-9ba0-660c6764fdbf
```

The ECLI pin-only Ingest deployment was `d106765b-538f-4c97-86f7-d755c9ce3be7` at 16:32:31; the table shows the subsequent completion-clock deployment. At 17:10:28, Cloudflare deployment/settings/schedule reads independently confirmed the active versions at 100%, unchanged Root AI/automatic/public and Ingest automatic flags, primary NeuRIS mode, the same eight Ingest crons, stage dispatch limit 1 and 300-second lease. Root was not redeployed for the Ingest-only clock repair, so its verifier source/version pair remains the ECLI deployment above.

Post-deployment connector checks:

- Original problem ECLI: exactly `germany-neuris-kvre467532601`, `exact-case`, no further page.
- Lowercase ECLI: the same exact case.
- Last ordinal changed from `219726` to `219727`: zero results, `exact-case`, no further page.
- Docket `2 BvR 2197/26`: the same exact case.
- Korean concept `표현의 자유`: ten public current-enrichment results, hybrid mode.
- Fetch of the selected target: current full enrichment, available Korean summary, matching docket/date and official NeuRIS URL.

## Actual completion time and lease validity

The real new translate job exposed a timing defect: its stored completion and successor creation timestamp was 16:45:13.758, while the independent AI journal records request start at 16:45:35.016 and result commit at 16:45:43.447. The consumer reused its pre-handler timestamp after awaited work. Production supplied no live clock, and the failure helper did not test lease expiry.

The repair explicitly passes a real clock at the queue runtime, reads it after durable lookups, and uses one final current timestamp for lease checks, success/advance events, parent completion and child creation. Completion and failure updates require the matching active fence and an unexpired lease at the final write. Blocked/source-gate/missing-handler deliveries are acknowledged only after committed terminal state or evidence that the delivery is settled; an expired uncommitted result cannot be acknowledged as handled. Fixed-time fallback remains available for deterministic callers.

Actual SQLite regressions cover slow handlers, exact expiry and expiry without reclaim, expiry during final durable reread, retry delay after completion, terminal failure timing and expired blocked delivery acknowledgement. The first 80-test run's new assertions encountered SQLite null-prototype rows; object normalization fixed only the comparison representation while retaining complete row equality. The final 80/80 and full 67/67 NeuRIS runs passed.

The five committed runtime/test files are the Ingest consumer and entrypoint, ingest-stage repository and dispatcher helpers, and `tests/ingest-stage-pipeline.test.ts`. Production caller analysis found these changed execution paths only in Ingest, including its canary routes. No Root redeployment or source/publication policy change was required.

The observed incident was an inaccurate timestamp. No production lease-expiry failure was observed. Historical timestamps were not rewritten; actual AI ordering is based on the independent request/response/result journal. The actual post-deployment publish operation records release at 17:15:20.079, followed by `publish.completed_at = search.created_at = 17:15:21.690`. This confirms correct ordering in the real publish transition after the 17:10 deployment.

## Real new-document observation — completed

The latest daily snapshot contained 22 NeuRIS identities. A fresh official 60-day window (`2026-10-05..2026-12-03`) contained 23, with complete API pagination and no next page. The added record is:

- Document: `KVRE467392601`
- Docket: `2 BvE 15/25`
- Decision date: `2026-12-02`
- ECLI: `ECLI:DE:BVerfG:2026:es20261202.2bve001525`
- Official URL: `https://testphase.rechtsinformationen.bund.de/v1/rechtsprechung/KVRE467392601`
- Core identity disposition: additional candidate, no existing article owner.
- Official detail parser: verified identity and official tenor, 49,115 characters / 49,723 bytes, within existing input limits.
- Normalized body SHA-256: `797822c89770fd1f9eb910627a8473c2d17cab87185b08d27d67764b571a6646`.

The document number is below some previously observed numbers. Comparing complete identity sets in the configured window detected it; a maximum-document-number comparison alone would not demonstrate this addition.

At 16:10:43, Workflow `neuris-p1-new-discovery-20261203` initiated the existing `bootstrap-de-one` ordinary discovery path once with dispatch enabled. This was an operator-started ordinary discovery request, not evidence that the earlier daily cron discovered this new document. Subsequent crawl, normalization and downstream stages use the existing scheduled dispatcher, ordinary durable jobs and live fencing.

| Stage | Job | Observed outcome KST |
|---|---|---|
| discovery | 7a4d7221-933b-48ac-8fb2-49b7368d2fdd | succeeded, 16:10:54 |
| crawl | fe66fdef-b970-4773-90a9-4529a7006238 | succeeded on first attempt, 16:15:13 |
| normalize | 30bb3176-e048-4d50-bdba-830187d50169 | succeeded on first attempt, 16:30:12 |
| translate | fc0dea98-57af-46b2-961e-7afa55cc2900 | succeeded on first attempt; AI result committed 16:45:43.447 |
| public-judgment | 8d590be4-670d-4317-950e-c1e2d13c4f82 | first attempt succeeded; confirmed 17:01:38 |
| publish | 78369df3-b2dd-4a21-b12f-a588e62ae9e3 | first attempt succeeded; release 17:15:20.079, job completion 17:15:21.690 |
| search | 50af437c-27d7-4e17-b61c-8a8e3d2eecbe | public generation verified 17:16:32.117; first-attempt stage success 17:30:15.713 |

The normalization artifact has no review reasons and its body hash matches the independent official detail parser exactly. The downstream source version is `neuris-auto-v1:30bb3176-e048-4d50-bdba-830187d50169`. No manual AI allowlist entry or publication approval was added.

Before this new document, all 22 historical successful normalizations had automatic handoffs: 21 terminal successes and the previously classified identity-conflict dead letter. The last formerly missing handoff completed at 14:30 as `already_verified`. Existing 14 IAM releases and those owner-reuse outcomes are not counted as new automatic publication evidence.

The AI claim is authorized as `scheduled_pipeline` by `worldcons-neuris-scheduled-pipeline`. Its single persisted attempt records request start 16:45:35.016, response 16:45:41.354 and result commit 16:45:43.447. Attempt and result summary hashes match (`8399287afc766ff5b41e938bf8c77c323185692a9cc96ac53378e5dfa776a9e3`); no retry or production receipt fault occurred. At 16:45:57 the complete new ECLI still returned an empty exact public result before publication. The Core article is `efc69a14-641f-4475-8a64-89eb16ea16d4`.

### Actual automatic release and verified public Search

- Core article: `efc69a14-641f-4475-8a64-89eb16ea16d4`.
- Public version: `4ebf133a-4bba-5a3e-ab91-c8f97dcf75df`.
- Current generation: `8c85e5958b52c708c5d3d01aa3c58e6d1b39c3a6644ef555790a45f2a4a5ae46`.
- Release authorization: `scheduled_pipeline`, human approval 0; generation approval mode `automatic`.
- Verified at 17:16:32.117, evidence `4a3086c15b3bd2a9ce434116519f059a99a1951702acb9909c73e1815073d879`; outbox verified with one attempt and no error.
- Document fingerprint: `5efc5ccdb23ebbe3139c07c5208f8a241b82c21d6d3afb8c482a5c412254f085`.
- FTS fingerprint: `f9694d669ef9b7e582fbb445d424bd46caf41b026c9a69333914ef76700f4187`.

The exact article/version/generation agree across the release, publication, current head, verification evidence and Search guard. The guard is published and not tombstoned. Stored Core expected document/FTS fingerprints match both verification evidence and Search guard. The release review's summary hash, body hash, evidence hash, normalization job and publish-stage job also match the actual AI and source chain.

At 17:16:48, the public connector returned exactly `germany-neuris-kvre467392601` for the complete new ECLI, in exact-case mode with no cursor or further page. Fetching that returned ID confirmed docket `2 BvE 15/25`, decision date 2026-12-02, the exact official NeuRIS URL, full/current enrichment and an available summary.

At 17:17:33, a read-only joined check of all 15 NeuRIS releases found 15 corresponding Search guards. Every release was published with a current completed-verified generation, completed-verified evidence and verified outbox; article/version/generation, publication state, tombstone flag and both stored fingerprints matched. This compared stored expected/evidence/guard values; it was not an independent rehash of all raw text. Before the new release, the same Core state checks covered 14 records at 17:13:54.

### Same ordinary discovery request replay

After publication and public Search verification, Workflow `neuris-p1-idempotent-replay-20261203` repeated the same `bootstrap-de-one` payload once at 17:22:40, while the final search-stage job was still pending. At 17:23:21 the Workflow completed with the original discovery job `7a4d7221-933b-48ac-8fb2-49b7368d2fdd`, `created: false`, `enqueued: 0`, and `bootstrap_de_one.dispatch_no_change`.

Read-only snapshots at 17:22:29 and 17:23:35 had identical target cardinalities: one matching article, promotion, claim, AI attempt, AI result and release. Global NeuRIS claims/results/releases remained 15/15/15 with one recovery attempt. All seven linked stage rows, including their attempts and timestamps, were unchanged. The replay did not force the pending search stage.

At 17:30:55 the final ordinary search-stage job was confirmed succeeded on its first attempt, completed at 17:30:15.713, with result reference `generation:8c85e5958b52c708c5d3d01aa3c58e6d1b39c3a6644ef555790a45f2a4a5ae46`. All seven linked stages were succeeded, attempt 1 and without error. The final 16 consistency checks passed, including the current release, exact generation/evidence/Search guards and release/AI summary and approval snapshot binding. Global NeuRIS claims/results/releases remained 15/15/15 with one recovery attempt. No pending or leased ingest-stage jobs across sources were present in that snapshot; this does not remove classified review or historical source exceptions.

The ordinary discovery request to publication interval was approximately 65 minutes under the unchanged 15-minute stage dispatcher; the last stage terminated approximately 80 minutes after that request. This observation establishes successful completion at the current cadence, not a latency improvement. At 17:30:02 the Root and Ingest active versions were rechecked and still served 100% on the versions recorded above.

## Observed-window inventory reconciliation

The latest captured manifests are FR at 06:15, ES at 06:30 and this new DE snapshot at 16:10 KST. Their scopes differ.

| Source | Observed items | Durable correspondence | Current disposition evidence |
|---|---:|---|---|
| France | 8 | 8/8; no duplicate/missing/extra/unaccounted item | 8 published |
| Spain | 70 | 70/70; no duplicate/missing/extra/unaccounted item | 47 published; 20 official-metadata review; 2 explicit drafts; 1 strict source-text gate |
| Germany | 23 | 23/23; no duplicate/missing/extra/unaccounted item | 14 covered-existing items; 9 reservations, including the new ordinary job |

Across the three manifests, 101 observed items have durable correspondence (81 covered-existing, 20 reserved). A reservation denotes a durable work association, not completion or public eligibility. Every manifest explicitly has `countryCorpusComplete: false`; this is not a claim that whole national corpora have no omissions.

For FR/ES, all 78 observed identities resolve to existing Core articles. The exact set of 55 published article IDs matches the 55 published Search rows. This is an article-ID set comparison, not a recomputation of all document and FTS fingerprints. Nonpublic dispositions remain explained by their current review/publication/source-text state.

The existing US parser was run read-only against the two currently configured official slip-opinion lists:

| Term list | HTTP | Response bytes | Parsed rows | Latest publication | Eligible within 14 days |
|---|---:|---:|---:|---|---:|
| 2026 | 200 | 48,612 | 2 | 2026-11-09 | 0 |
| 2025 | 200 | 114,812 | 74 | 2026-09-25 | 0 |

No explicit `revisionDate` was parsed, so the revision-date-based 90-day recheck count was also zero. This does not mean that no cases were published in the last 90 days. The run's `discoveredBeforeFilterCount` is already downstream of the inner date filter and must not be described as the raw listing parser count.

Current source responses explain the latest daily zero count without an HTTP error, empty listing or a parser returning zero rows. Eight historical successful run records were inspected; their historical response bodies were not independently recovered. Orders, in-chambers opinions, journals and PDF content were not part of this US listing check.

### Spain source-text exception HJ32148

The single strict-source-text item in the latest Spanish manifest is article `c8982dbe-f7e8-4dae-934b-047d7378c8ba`, AUTO 55/2026 / HJ32148. A bounded read-only run of the exact existing crawler found the official JSON available (HTTP 200, 7,434 bytes). Its registration/signature dates both validate as 2026-09-22, its internet-irrelevance flag is false and no official review notice is present.

The expected antecedents, foundations and disposition sections contain 1,771 HTML characters in total. The plain-text result with separators is at most 1,775 characters, below the current `text.length >= 2_000` rule. The existing crawler therefore reproduces `strict_source_text_gate_failed`. The stored 77 characters are a title/URL fallback, not the complete official source text.

This exception is now classified as a short official source rejected by the fixed length policy. Re-fetching or rerunning AI alone cannot change that result. A future short-document handling change needs structural source-completeness validation and regression cases. This investigation did not alter the record, review/publication state, source policy or AI history.

## Observation limits

Normal receipt storage on a real automatic document is distinct from an actual production storage-failure recovery. P0-2's fault-injection tests supply the recovery evidence; no production fault is being fabricated. Application-level duplicate-request prevention does not establish globally exactly-once upstream provider execution.
