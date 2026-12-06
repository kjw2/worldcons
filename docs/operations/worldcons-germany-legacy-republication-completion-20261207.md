# Germany legacy republication completion — 2026-12-07

Final production audit: 2026-12-06T22:42:45.077Z.

All ten exact manifest targets are republished and completed_verified. Core, P3/V4 heads, dates, body and summary hashes, search generation guards, FTS rows and E2E evidence agree. All 25 prior immutable rows match the original canonical hashes.

Root v170 and Ingest v186 deployed at 100%. Implementation ddce7f0; verifier pin 4d5eade. Both health endpoints passed.

Seven dates corrected; PEPP disposition and costs corrected; 1 BvR 2098/26 docket corrected; 1 BvL 10/20 dissent restored from verified official text. Original slugs and immutable prior versions preserved. Withdrawn catalog authority for 1 BvL 10/20 remains withdrawn. No artificial human approval or legal certification.

Seven concurrent workflow attempts initially failed from D1 overload; all seven succeeded serially. The remaining 2 BvR 334/25 projection was recovered by idempotent replay after lease expiry, with the same generation, version and revision. No state was forced.

Tests: 90 focused passes, zero failures, nine optional fixture skips. Independent controller fixtures: 21/21. Two catalog-stale fixture failures also reproduced at the original baseline (missing fixture column). Both typechecks, build, diff check and both dry-runs passed.

Earlier baseline check at 22:37:08 UTC: 172 Spain proofs and 15 NeuRIS proofs unchanged; 2,500 registered and 2,480 published/search/FTS. No new AI calls, schema migration, cron or queue changes.

Per-case receipt: docs/operations/worldcons-germany-legacy-republication-completion-20261207.json

Next: source recovery for the three remaining date candidates, then the six ECLI discrepancies and other audit candidates. Candidate signals are not confirmed legal errors.

