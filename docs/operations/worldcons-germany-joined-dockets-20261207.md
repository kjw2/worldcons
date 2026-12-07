# German joined-docket review

Reviewed all 99 website records flagged `stored_docket_set_partial` in the December 6 production audit at clean base commit `06a56edd66970c821e2683bd64a476ba572ecee3`. The correction policy is ready for the controller's production rollout. The [per-record ledger](worldcons-germany-joined-dockets-20261207.json) and [fixed correction manifest](../../lib/ingest/germany-joined-docket-targets.json) carry the exact IDs and evidence.

| Disposition | Records |
| --- | ---: |
| Verified existing | 2 |
| No change, false positive | 0 |
| New exact correction | 97 |
| Blocked | 0 |

**96 decisions lack 358 joined-docket entries in Search**, representing 339 distinct docket strings. PEPP already exposes both dockets in Search and accounts for the 97th correction. Its Core and immutable public snapshot lack both structured docket identifiers. The manifest adds 429 Core docket identifier rows, including primary docket rows where the predecessor stores the primary in metadata only. The court's first docket stays primary in every target. The December 6 cohort includes 89 stored decision bodies without raw evidence and 10 verified website archives. The 97 targets include 88 of the former and 9 of the latter.

## Evidence and decisions

- Production D1 reads captured 114 unique articles across the 99 audit records and the 19 prior corrections, including Core, the current public edition, P3 and v4 heads, immutable versions, publication history, the catalog and source anchor, identifiers, summaries, generation evidence, and Search documents and FTS. Core and the P3 publication were pinned again after the reads. Full captures and the extracted court headings and orders are under `.wrangler/germany-joined-dockets/`. The tracked ledger contains hashes and dispositions without reproducing the source and summary bodies.
- The review took docket lines from the court's own heading before the recital and checked the court date against the official decision URL, the stored date, and the primary docket. The order came from the signed decision formula. Dockets attributed to lower courts or other decisions in the recital, reasons, and citation widget stayed outside the indexed set. The body and citation footer remain byte-for-byte preserved. No authoritative ECLI was added or changed.
- For 96 manifest targets the existing immutable German body contains the heading, primary docket, date and order. The approval labels that evidence as an archived body comparison. The policy revalidates the linked production R2 objects by size, SHA-256, and court anchors where available. Two matching staged captures are also pinned to their exact normalize-job rows. PEPP's two staged renders were checked and one matching capture is bound to the policy.
- The one independent court request was for `f5c442aa-7eb1-429e-ae50-c5519bbf82e4`, the decision in `1 BvR 845/23`, `1 BvR 1553/23`, and `1 BvR 1653/23`. The archived heading and date match the paced, robots-checked official HTML, which confirms joinder and non-admission of the complaints. The stored body jumps from the decision formula to the reasons, and the Korean summary presents the non-admission as dismissal. The manifest records the separate official-order receipt and indexes the three dockets. The source and summary issues belong to the subsequent review. [Official decision](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2025/08/rk20250820_1bvr084523.html)
- The ledger carries the five existing `source_text_incomplete` flags for the planned 38-record review. They are `4c651ba2-9092-439d-ba0a-58413c9a711c`, `5f4a8bdc-eac5-4e15-853d-b3426800fdc5`, `a1d65eb1-960d-4289-9b5b-efe8467f191d`, `d89e6bea-4f83-4540-bee4-b0516bbc6d55`, and `f1a7d30e-f7ec-463e-b748-d56f63e58da5`. The correction leaves Korean titles and summary bytes as captured.

## Prior corrections and ownership

All 19 previous German correction proofs were checked for cohort membership, exact current editions, required Search tokens, and `completed_verified` heads. Four IDs are in this cohort.

| Article | Disposition |
| --- | --- |
| `35bd5456-1428-4aa6-a42d-f761c6299aab` | Both `2 BvR 79/21` and `2 BvR 1766/21` are complete in current Core identifiers, the public snapshot, Search and FTS. The source-record ID, PDF-confirmed ECLI, and prior receipt remain in place. |
| `e57b654b-b46b-4b5a-90db-18453e428d68` | The current `1 BvR 2098/26` decision has the single docket appearing in the heading. The original flag arose from the incorrect old primary `1 BvR 1090/24`. |
| `83efc521-32cc-4880-9fd1-38272abe969d` | PEPP has both Search dockets. Add structured identifiers for `2 BvE 7/20` and `2 BvR 420/21`. The unrelated `2 BvE 5/26` in the archived citation footer remains in the body only. |
| `e546789e-61ec-4cf7-8932-dd14bf6724be` | The date correction is verified. The archived decision of 20 November 2025 also covers `1 BvR 1441/25`, which is still absent in Search. Apply the docket correction to that exact successor. |

The 97 production owner predicates returned zero same-date or exact-identity conflicts. The ledger separately records 67 different-date overlap observations across 19 candidates and 35 docket strings, including multiple decisions under `1 BvR 781/21`. Checks covered current Core articles, German docket identifiers, published snapshots, NeuRIS promotions and the planned heading sets. Production schema inspection found no global unique docket or case-key index. Separate dated decisions retain their own publications and can share a Search docket. A same-date collision or an exact URL/ECLI claim fails the transaction through the dedicated owner predicate.

The new editions preserve 87 withdrawn catalog rows and the published climate-decision catalog anchored to `1 BvR 2656/18`. The climate decision keeps its `enrichment_full` role and the original catalog source anchor. Core retains the earlier discovery-record identifiers. For PEPP and the 20 November 2025 case, the compare-and-swap pins the prior verified generation, approval, progress, outbox and verification receipt. These historical records remain intact when the controller advances the two heads. The production proof baseline is 19 German website, 172 Spanish and 15 NeuRIS completed corrections or releases. The Spanish and NeuRIS policy paths retain their original guards and proof checks.

## Controller rollout

Deploy the App and Ingest bundles before invoking the existing production IAM workflow `worldcons-operator-canary-v1`. The command accepts one allowlisted ID per invocation. Use the controller's sequential, rate-bounded schedule, and verify each resulting generation before continuing. There are no new source uploads or schema changes for this policy.

```json
{"mode":"repair-german-joined-dockets","articleId":"<manifest article ID>"}
```

The workflow uses the standard guarded Core approval and Search outbox. Verification compares the primary docket and the complete heading list on the public detail and Search API, including the exact immutable body prefix and summary. The public article page also lists the secondary dockets. Check the generation for `completed_verified` and confirm exact Search under an added docket. For a shared docket, retain both independently dated results. A replay returns the existing receipt and revalidates the pinned source evidence and ownership.

To reconstruct the ledger, the capture commands below use read-only D1 queries and R2 GETs. The targeted court command is needed only if the saved missing-order receipt is unavailable. The compiler's owner preflight uses the same predicate as the transaction and reads sequentially in small groups.

```powershell
pnpm exec tsx scripts/capture-germany-joined-dockets.ts --capture-production
pnpm exec tsx scripts/capture-germany-docket-ownership.ts
pnpm exec tsx scripts/capture-germany-joined-dockets.ts --read-missing-order
pnpm exec tsx scripts/compile-germany-joined-dockets.ts --read-production-owners
```

## Local verification

The SQLite suite exercised all 97 captured corrections through Core publication, outbox consumption, verification, public detail and exact secondary-docket Search. It also covered the three holdings with 21, 25 and 31 dockets, a different-date owner, a same-date owner, a same-date race, archive corruption, and a late transactional rollback. All 19 prior German exact fixtures passed in the same 155-test run.

The broader regression run passed 261 tests with ten opt-in fixtures skipped. The public read suite passed 23 tests. Root and Ingest typechecks, the Vinext build, and App and Ingest Wrangler dry runs passed. The optional NeuRIS predecessor fixture requires the first release to be current. Its production read returned the already-published successor. A focused readback then verified the 17-paragraph appendix against R2, the unchanged first-release version, and the successor's `completed_verified` proof. The readback is saved at `.wrangler/germany-joined-dockets/neuris-supplement-readback.json`.

Production use in this review consisted of read-only evidence checks. No production changes, external AI calls, workflow triggers, deployments, commits, pushes, or schema migrations were performed.
