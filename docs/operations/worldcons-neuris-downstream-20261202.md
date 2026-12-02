# NeuRIS downstream operation checkpoint — 2026-12-02

The existing primary acquisition schedule and dispatch limit were preserved. No raw API refetch was added to normalization.

## Deployed
- Root worker: 266d1411-447c-4a1e-8b22-a6f6bee0de51; code 7be14057779b6dd3cc9d6a472e8e002d260ae5cb.
- Ingest worker: 0f9a29b7-1dba-476d-a3e5-436763e5a3ac; code 5bf8bac6becb1c517e217e4b6f2d6846f7e53a9c.
- Previous versions for rollback: root 0c862da7-bbb4-4935-999f-69feb44b735d, ingest 65fe81c1-5e94-497d-bc98-040e40517aa8.
- Private normalize lane registers archived and new receipts using the existing normalize queue, checks the immutable discovery/receipt/raw chain and fresh Core identity, and writes content-addressed private R2 artifacts.
- Eight observed decision type labels are recognized: Urteil, Beschluss, Einstweilige Anordnung, Ablehnung einstweilige Anordnung, Kammerbeschluss, Gegenstandswertfestsetzung im verfassungsgerichtlichen Verfahren, Beschwerdekammerbeschluss, Nichtannahmebeschluss. Unknown types and insufficient substantive text remain under review.
- Watchdog and health use staged source ownership and narrowly verified daily-slot recovery; Spain metadata-only successful normalize does not enqueue translation.

## Verification
Focused regression 56/56 passed after the D1 predicate fix; additional targeted normalization tests 14/14 passed after the subtype change (overlapping suites). Worker typecheck, root build and deployment checks passed. The PostgreSQL-only test was skipped in the earlier agent verification.

Production readback 2026-12-02T00:25:15Z:
- Normalize job e78de9bc-576e-487a-981e-129da51479c7 succeeded on attempt 1 at 2026-12-02T00:24:43.687Z.
- 2 BvR 2197/26, ECLI:DE:BVerfG:2026:rk20261110.2bvr219726; 10,738 characters, no review reasons, state held_for_approval, collectionPublishable=false.
- Result: stages/private-neuris/bverfg-neuris-normalize-private-v1/d7769d5b3987688462c739c134f517cc730a74ae8853e375812f94b0e08e801e.json
- Core total 2477, Germany 1449, API-origin Germany 0. No public Core mutation or AI dispatch from this lane.
- Corrected read-only source observation query returned DE22/FR8/ES71/US0. First scheduled watchdog run after deployment was not yet observed at checkpoint.

## Next
Implement and verify receipt/body-bound privacy/data-safety approval and atomic cross-source identity ownership before Core promotion; then connect translation, public judgment, publication and search. The seven-day observation gate still applies to release; development need not wait for it. No release gate was relaxed.
