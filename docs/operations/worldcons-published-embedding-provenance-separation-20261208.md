# P3-M3: published embedding provenance separation — 2026-12-08 KST

## Implementation and tests
- Start HEAD `b146c125870bc95dba0480a6dc2575bb10340d4d`, clean. Implementation commit `db090485c62bfebcdd1799b7bba2cce318780cdb`, Ingest deployment pin `ea502c48db5369e1ef775dc484b275447079f706`.
- `repairPublishedEmbeddings` validates the current immutable P3 summary and its exact input hash for public proof. Core proof is written only if its independently validated input hash equals the published input. Absent/malformed/divergent mutable summaries leave all mutable article fields untouched; the version artifact is independent. Added explicit matched/public-only counters and per-item Core scope, and stopped selecting verified public-only rows merely because Core provenance differs or is absent. Equivalent differently serialized summaries can share proof after actual input-hash validation. Existing eligibility, lease, publication revision, immutable/mutable snapshot checks, R2 integrity and real Vectorize readback remain enforced. No schema change.
- New focused tests 6/6; focused suite 13/13. Related regression 91/91 (embedding, vector, native heartbeat, E2E public freshness). Root and Ingest typechecks passed; `pnpm check` succeeded on standalone rerun after multi-command overlay timeout (initial check printed All checks passed, final exit not confirmed). Root build, root Wrangler dry-run, Ingest dry-run and git diff check passed. No preview, no push/main merge, no Orca.
- Current ranking guard revalidates Core/Search publication and generation/metadata freshness. It does not itself compare every Vectorize result's full version/content/input metadata (indexed metadata is requested); this existing limitation and cross-service race require explicit follow-up verification, not a claim of atomic writes.

## Production deployments
- Root `a5a591b1-81d3-41b6-a18a-bdc21c7a901b`, 100%, 03:59:19Z; Ingest `e2b4fcb4-bba7-4f3a-a4f0-36567d1a0669`, 100%, 04:00:29Z. Only root implementation and Ingest deployment reference updated. Existing cron, source ownership and public policy retained.
- Historical native 10:30 KST embedding run actually completed its Workflow transport, but operation outcome deferred/failed=3; scanned=5, verified=2, newCalls=0, stoppedReason=embedding.invalid_summary. Existing native heartbeat maps any actual failed items to failed and zero-failure deferred work to deferred. Do not rewrite historical record or mark pending backlog healthy.

## Exact four-case production repair
- Previous mutable summary SQL NULL, current approved P3 summaries valid; Vectorize get_by_ids returned no vectors, shared provider lease/cooldown clear.
- Operator instance `embedding-repair-public-only-20261208-a`, exact four handoff IDs, maxNew=4, actual 04:00:55.096Z–04:01:28.219Z. Completed Workflow with operation status deferred, scanned=4, embedded=4, newCalls=4, failed=0, verified=0. Every item `vector_pending`; generation was archived and checked in R2 before upsert by the deployed code. No summary or publication modification, no Core provenance fabricated.
- At 04:02:22Z and 04:03:13Z exact REST get_by_ids still returned zero of four; due times 04:02:04–04:02:28Z. Index info at final check: count 1,266, processedUpToDatetime 00:35:08.563Z unchanged. All four remain vector_pending. No further generation permitted for confirmation; avoid duplicate upserts while the existing mutations await visibility. Once vectors are visible use exact operator maxNew=0, verify version artifact, ledger, and unchanged NULL Core summary/provenance. Do not treat mutation submission as successful index verification. Current public proof is not yet complete.

| Article | Current published version |
|---|---|
| 21c10cde-57d1-4961-a4c5-708d58be78b5 | b5da33ee-ec41-570d-ad79-54ca080e0c98 |
| 02d0ba1f-1f71-45a2-87ad-8424141a4aba | a31a013b-430a-54d3-a68a-4afdc9c4fff5 |
| 1c913329-74f6-48c5-848e-824afff3d782 | 73463d7e-b122-5a7f-a131-19d3478d6fe8 |
| 1de97511-6bc1-4796-b03a-50b2855425e3 | 9ed7f3a3-5323-5e83-acbd-69507f79280c |

Next: verify those four by actual readback, classify distinct mutable Core missing count without conflating it with published proof, continue bounded public backlog recovery, re-audit physical/current-version coverage and semantic/hybrid and exact/fulltext behavior. P3-M3 remains open.
