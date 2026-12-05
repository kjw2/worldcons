# Spain P3-3 priority-six production completion — 2026-12-05

## Result

All six priority snapshot-drift corrections are published and independently verified in production. Final verification completed at 2026-12-05 07:41:30.343 UTC (16:41:30.343 KST). Previous 52 summary-correction generation heads remain completed_verified; total corrected and verified: 58/175 (33.1%). The remaining 117 are quality-review candidates, not confirmed errors.

## Production releases

- Implementation: 885b74cd53e35c0e63516a22ff39516555867dd9
- Verifier reference: 415a9aab8481fc1458e9c9cedd34d02fac9ba44e
- Root v166: 28cab3a0-9902-4c89-9c27-fd9cbbbe42e5 (100%)
- Ingest v182: 19d15c6a-9a32-4f57-bbd4-fff834491cb5 (100%)
- Root bindings 84/84 unchanged; Ingest bindings 60/60, only intended verifier reference updated; runtime and cron unchanged.

## Production receipts

| HJ | Previous version | New version | Revision | Verified UTC |
|---|---|---|---:|---|
| 32085 | 3f9bc930-6e4c-552c-a907-d820772af9a8 | 9c1985a3-6ab9-55f4-a997-f8191aa33df7 | 4 | 07:40:28.579 |
| 32092 | 7bf7b055-643e-59a5-a809-89f9a0308418 | 973f7026-e351-5ed7-afac-e3b81b3059c5 | 3 | 07:41:17.536 |
| 32093 | e699a16b-3b0e-5ceb-abb4-2a52f0de74e3 | ad272cbe-84ff-569f-a79c-140daa4a8a89 | 3 | 07:40:41.073 |
| 32100 | daf10010-3e75-54a0-a39a-679787917a11 | 275fe8f1-ec49-52fd-aa61-287054795e59 | 3 | 07:41:30.343 |
| 32101 | 9321d694-5bc4-523c-ab8c-70b22b6773c1 | ff48d56e-3e99-5d1f-a30d-4c1b5e6bb97b | 3 | 07:41:04.223 |
| 32120 | d3e49c9e-539f-583e-a429-ceac876ec302 | 6966bc54-132a-5d31-a8af-8ab332e241a2 | 5 | 07:40:52.531 |

Workflow instances: spain-p3-3-priority-hj{HJ}-20261205. All completed with verified projection, one document and one FTS row each.

Independent Core/Search D1 readback: six correct published versions, previous version and hash preserved, correct parent, Core hash unchanged, current Core body/summary equals new version, summary changed, previous-version provenance present, empty risk flags, expected revision and generation/version match. Six current search guards match verification evidence fingerprints, each has one document and one FTS row, no tombstones. All six progress states completed_verified, outboxes verified, evidence completed_verified, no last error.

## Preservation checks

- HJ 32085 alias 5f158de3-8033-4a79-b59a-d89452063bee remains withdrawn, version 31a4eeca-8c01-533e-aa5a-c9a84d5778a0, revision 2; generation 27ca58ed13849470105355f8d5bfcfb3e8466db1eea61e634abe109ccfecb620 remains blocked. Search document/FTS counts both zero.
- HJ 32120 historical date-only generation 9223d47549cbfa7d53ffdd58485dc16147f6f9263c6857e8b971766d0d81179a remains completed_verified with verified outbox.
- Registered articles 2500; published 2480; search documents 2480; FTS 2480.
- No new application AI calls.

## Tests and limitations

Controller independently reran: 59 passed, 0 failed, 1 optional previous-52 remote test skipped; all six production snapshots reproduced locally. Root/Ingest typechecks, Vinext build and both deployment dry-runs passed. All six actual production E2E verifications passed. This establishes the scoped corrections and technical integrity; it is not a blanket legal accuracy certification of the whole corpus.

Related evidence: worldcons-spain-p3-3-priority-six-20261205.md, worldcons-spain-p3-3-priority-six-evidence-20261205.json, worldcons-spain-p3-3-priority-six-drafts-20261205.json.

Next: review the remaining 117 candidates, prioritize material legal-outcome discrepancies and confirm against authoritative HJ sources before making changes. Do not treat every candidate as an error.
