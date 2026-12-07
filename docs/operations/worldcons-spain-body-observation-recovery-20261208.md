# Spain body observation recovery and P5 operational lifecycle classification   2026-12-08

## Scope
Preserve current official HJ observations even when the normalized metadata-only placeholder hash equals an older observation. Do not republish or summarize absent decision bodies, reset historical review age, or alter full P5 retirement criteria.

## Production evidence
- Implementation: 2289d60937a0d1705ca8c1e2da5161befe76ba3e.
- Production pin commit: a9a110947b3bbf735a9d96fe46b5eb9c680558aa.
- Root version: 810f2bcf-ed55-4571-8f3d-800de0afc516.
- Ingest version: c182240f-f78a-4e86-9c27-89c02af51d0b.
- Root and ingest build, typecheck, deployment dry runs passed; 236 regression tests passed, no skips.
- All four archived crawl artifacts passed canonical JSON SHA-256 verification and were recovered through the ordinary normalize consumer using bounded operator recovery. No external HJ refetch and no AI summary generation.
- D1 readback at 2026-12-07T23:50:06.925Z: 4/4 normalize succeeded, attempt_count=1 each; exactly job_leased, job_dispatched, job_succeeded for each, no downstream advancement. Existing review holds and content hashes remain unchanged. No summary, publication, content version, generation head, or case catalog publication.

| HJ | Official observation UTC | Normalize job | Core content hash |
| --- | --- | --- | --- |
| 32171 | 2026-12-07T21:45:14.840Z | 3b9e00bc-144c-4328-bf2d-cd829810435d | df423513e067f30e4684bda85519f52fc78e610ed40f8644d477e65275697611 |
| 32172 | 2026-12-07T22:15:14.523Z | dde19859-6634-461d-89aa-f7e037f7836b | aa346a865f353195389396ecbaa3a4d3fe2e8214064428276f750f7130387da0 |
| 32173 | 2026-12-07T22:00:16.161Z | ff69d0e5-077c-4528-b6bb-e38175ace40b | 573ebb221ba90d8889aecab5b7a9259a91d67adb250ebe254f6b6ff8a55ec498 |
| 32174 | 2026-12-07T22:30:14.137Z | d6a8b890-5619-4bd0-b135-4cd7bc98d43f | e40049802a1da7470c47adb3e6e99c33343ab37da8f1aeb013d2d9a2addec62e |

## Operational lifecycle evidence
At 2026-12-07T23:50:05.087Z, executing the implemented operational SQL against production D1 and applying classifyP5Lifecycle locally classified all 4 backlog records as verified HJ source waiting; actionable count 0; anomaly count 0. Raw metric independently agrees: count 4, oldest age 1820986.667 seconds (~21.08 days). Oldest recheck age 7490.247 seconds (~2h 5m); below default 36h warning / 72h critical thresholds. Direct classification query read 2514 rows versus raw query 2501 rows. This is not a new scheduled admin-health heartbeat and is not proof of overall health or full retirement eligibility. Full-scope raw age remains unchanged. Scheduled follow-up must still verify watchdog/admin-health. Missing/invalid evidence or stale official observation is not treated as healthy.

## Outstanding
France search returned HTTP 429 after OAuth at 08:30 KST, job pending attempt 4/8 until 2026-12-08T07:30:18.965Z; no early retries. Spain daily crawl batch 9 succeeded, 2 pending, 0 failed at readback. Official decision bodies for the 4 HJ records remain unavailable. Embedding readiness and historic stage failure classification remain open. P3-M3 remains in progress.
