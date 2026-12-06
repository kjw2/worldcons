# WorldCons collection reconciliation — 2026-12-06

Scope: existing 20 unpublished ES Core rows and 57 terminal ingest-stage jobs. Production readback UTC: 2026-12-06T10:25:40.377Z.

## Results

- Unpublished ES: {"invalid_closed_private":1,"duplicate_private":15,"awaiting_official_body":4}.
- Historical dead-letter jobs: {"recovered_successor":2,"recovered_legacy":4,"recovered_verified":34,"duplicate_private":15,"awaiting_official_body":2}.
- A successful historical successor is not a new failure; retain original terminal job evidence. No bulk redrive or delete.
- Four HJ body-recheck crawl jobs from 2026-12-05 UTC (2026-12-06 KST) and their exact registered normalize successors were reconciled. Missing source bodies remain private, with the existing bounded recheck path. Independent workstation source re-fetch timed out; this finding is based on deployed pipeline and D1 evidence, not a new independent HTTP response.
- HJ 0 is not a valid decision. The source candidate was already ignored with SPAIN_INVALID_HJ_ID, and no Search/FTS, publication, content version, generation or catalog existed. Closed the exact private placeholder using a guarded Cloudflare D1 batch equivalent to the lifecycle transition's CAS and event mechanics after the local delegated launch timed out. Core content/hash and original metadata are preserved in the row; lifecycle revision 1→2, closed_private, attention clear, collection_publishable=0. System event 1796552630648061206; no human approval, deletion or new publication. The timed-out delegated launch was not verified, so no delegated implementation or deployment is claimed.
- Previous 172 corrected Spain versions remain completed_verified (52 + 6 + 114). Public and Search counts: [{"source_key":"de-bverfg","registered":1464,"published":1464},{"source_key":"es-tribunal-constitucional","registered":478,"published":458},{"source_key":"fr-conseil-constitutionnel","registered":420,"published":420},{"source_key":"us-scotus","registered":138,"published":138}] / [{"documents":2480,"fts":2480}].

Detailed per-record receipts: `worldcons-collection-reconciliation-20261206.json`.

