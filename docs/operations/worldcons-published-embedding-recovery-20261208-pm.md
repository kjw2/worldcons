# P3-M3 published embedding recovery — 2026-12-08 afternoon KST

## Starting point
- Base HEAD `4199e44d0421fc9522cd27ead1e10c131bcbc747`, clean. Root and Ingest already deployed in previous checkpoint. This checkpoint uses existing production Workflow only; no source change or Worker deployment, no preview, no push or merge, no Orca.
- Prior 4 public-only repairs were pending Vectorize visibility. Exact REST readback at 06:18:32Z returned all 4 current version vectors with matching input hashes; physical index count 1,270.
- `embedding-repair-public-only-confirm-20261208-b` completed 06:19:02.722Z: scanned/reused/verified/publicOnly=4, newCalls=0, failed=0. Independent D1 join: four current-version, article and content hashes match, artifact model gemini-embedding-001 and dimensions 1536, verified_at present, last_error NULL, attempts reset. All four mutable Core summary/provider/input hash remain NULL. Exact readback 24 rows read.

## Additional public-only cohort
- Raw summarized Core embedding provenance missing 15; exact listing shows ALL 15 German articles with SQL NULL Core summaries, 4 already verified in P3, 11 without public artifacts. Do not mislabel public-only repair as Core proof. All 11 have current published summary JSON and required container types, approved/clear lifecycle state, no physical vectors at preflight.
- `embedding-repair-public-only-20261208-c` completed 06:21:42Z: scanned=11, embedded=11, newCalls=11, failed=0, verified=0; all vector_pending, R2 cache verified before upsert.
- `embedding-repair-public-only-confirm-20261208-e` completed 06:24:07.212Z: exact article `343152fe-a05b-4aa1-b9eb-df7a918f9af0`, version `1227cdb7-4e76-5f86-aa4b-0468934058c8`; reused/verified/publicOnly=1, newCalls=0, failed=0.
- Additional exact public-only target IDs:
  - 37dd32de-c439-44d6-ae52-10e47b1184e0
  - 63fe6fb5-a1b6-4505-9770-e25c54efe133
  - 65c31d36-ebbe-4d49-bdd7-6ee83f3bb343
  - 6c1885ff-b137-4936-b190-ebf9d1862a5c
  - bfc1274b-98b7-4f64-8e40-f5abfe97fbbb
  - c60d3b22-7944-4e5b-a42b-d9c8ffd1629a
  - cdca1193-49ee-47d1-a8d6-51181c047016
  - e1c4209d-5349-4e90-a078-f874428e5952
  - ef084ea8-ca5e-4fa8-9709-92e3ea8f5a83
  - efc69a14-641f-4475-8a64-89eb16ea16d4

## Old-version cohort
- 23 previously inspected and unverified ledger rows (last_error NULL, attempt 0, current version matches ledger, missing P3 artifact, Core summary present) all have a physical vector tagged with a different older version. The existing repair operator validates input hash and previous immutable provenance before reuse and checks R2 cache before generation.
- `embedding-repair-stale-20261208-d` exact 23-target run, maxNew=23. Started 06:22:27.489Z, ended 06:25:29.118Z, Workflow complete, operation deferred: scanned=23, embedded=23, newCalls=23, failed=0, verified=0, all vector_pending. Generation/cache verification and vector mutation submission succeeded; no proof yet at submission.

## Final readback
- At 06:26:29Z exact readback of 33 pending IDs found 12 current-version vectors: the remaining 10 public-only targets and stale cohort IDs 02b539a7-8607-4a49-a3f9-19356f4eb890 and 15560a96-c510-427c-aaf4-a5d57ef5bd50. All 12 were due.
- `embedding-repair-confirm-20261208-f` completed 06:26:58.801Z: scanned/reused/verified=12, coreMatched=2, publicOnly=10, newCalls=0, failed=0. Subsequent exact readback of the other 21 pending IDs found no current version visible yet; no additional generation or duplicate upsert.
- Authoritative D1 aggregate at 06:27:47Z: total=2,500, published=2,480, current artifact missing=1,209, present=1,271, raw missing Core=15, public-only verified=15, ledger verified=38, vector_pending=21, other errors=0. All 15 raw missing Core rows have NULL summaries and verified public proof with no invented Core embedding. Vectorize count=1,281, processedUpToDatetime=06:22:38.133Z. Count is not a full ID-set revalidation. Shared provider lease/cooldown clear. Aggregate rows_read=18,890; avoid repeated full scans.
- This checkpoint final proof count=17 (4 prior generated, 11 newly generated public-only, 2 stale); 34 new calls total (11+23), 21 stale mutations awaiting actual visibility. No new source code, deployment, or content/approval changes. P3-M3 still open.

## Acceptance rules
- Only commit the public artifact after actual matching Vectorize readback; a successful submission/archived generation is not proof. Confirm using maxNew=0 on visible exact IDs; avoid repeating upserts while the index watermark has not advanced.
- Do not change mutable NULL summaries, existing article provenance, publication/review status, or historical scheduled failure records to make the readiness counter look complete.
- No premature France retry before 07:30:18.965Z. Continue bounded recovery and separate public-only evidence in operational readiness; actual semantic/hybrid candidate version/content/input metadata guard and D1 periodic parity optimization are still outstanding.
