# France CONSTIT missing-record recovery — 2026-12-04

At 17:06:45 KST (08:06:45 UTC), all six missing 2026-10-01 CONSTIT decisions were collected from the official Légifrance API, normalized, summarized, published, indexed and verified. France Core and published counts are both 420 (previously 414).

| Official ID | Decision | Core article ID | Cleaned characters |
|---|---|---|---:|
| CONSTEXT000054952965 | 2026-1222 QPC | f7b4fd3c-4238-4e9b-b0f2-757afb1212b7 | 11783 |
| CONSTEXT000054952968 | 2026-328 L | a2d719ca-5c6c-46f6-a6ce-227af6e08dca | 2997 |
| CONSTEXT000054952969 | 2026-329 L | c8979d13-ca52-4fe7-904a-77200948f58a | 2443 |
| CONSTEXT000054952970 | 2026-330 L | e3901d62-6676-408e-9213-6ce09d523b3f | 3006 |
| CONSTEXT000054952971 | 2026-331 L | 3ca3d06a-b8ea-46c7-8a9d-d135dc7423c3 | 3128 |
| CONSTEXT000054952972 | 2026-332 L | a037b100-33d2-494e-8ab8-293d1fd511c0 | 2529 |

Exact-date inventory had seven decisions; one already existed. All six new records passed identity/date/ECLI and source/body/R2 hash comparisons. Final D1 readback: all 36 ordinary stage jobs succeeded (six per crawl, normalize, translate, public-judgment, publish and search); six published generations completed_verified, six published Search documents and six FTS rows. The direct public detail/search API checks for 330 L both returned HTTP 200 with matching article identity.

330 L initially failed the deterministic child-claim lexical check because enfance was missing from the French vocabulary. Fixed the lexical matcher without removing the absence check. The IAM-only targeted retry validates original machine failure history, the same source snapshot, absence of existing publications/manual-review metadata, fresh audited summary and applicable risk flags before resolving only that hold; then uses normal fenced redrive. Production retry completed with no applicable risk flags, unchanged content hash and no human approval. Other five summaries used gemini-3.5-flash-lite; retry used gemini-3.6-flash through AI Gateway. Initial transient search verification failures recovered under ordinary retry.

Implementation commits: 256b19e1f2b0acf1f01b3a58aed5472f56792e5d (exact missing-record recovery), 35e26c38b5795fed5a809fe54b28e02377d36f7e (lexical correction and guarded retry), a75ee8b3a4f8fc7aceddd92b3c78ea95a2470256 (deployed verifier reference). Focused test batches 14/14 and 26/26 passed. Root and ingest type checks, root build, both dry-run deployments passed. Root 76dc017a-1db7-420d-98bd-16f98e025dbb and ingest 59e23275-bc62-4ccf-baf3-67d37fc9c541 verified at 100%. Workflows constit-missing-six-recovery-20261204 and constit-330l-enfance-retry-20261204 completed. No schedule, dispatch-limit, other-country filtering or WorldCase changes.

The six previously proven gaps are closed. This is not a claim of complete coverage beyond the previously probed API inventory or a claim of human legal accuracy certification.
