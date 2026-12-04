# Spain full-source resummary recovery — 2026-12-04 (KST)

## Scope and finding

Continuation of `worldcons-spain-inventory-reconciliation-20261204.md`. Five previously collected, unpublished decisions had the sole summary risk `source_text_incomplete`. Official HJ body, identity, decision date, normalized text and content hash were reverified before any mutation. The shared summary prompt previously selected only the first 40,000 characters, including for Spain. This is a concrete truncation defect; it does not prove what caused each historical model's risk label.

Changed the Spain prompt to send the full stored body, and explicitly instruct the model not to treat doctrinal novelty as a completeness/relevance criterion. Other sources retain their prior prompt behavior. The existing AI Gateway route, legal evidence audit, snapshot CAS, fenced redrive and ordinary staged publication gates remain in place. No public or human-controlled publication was overridden. The three exact machine review holds were cleared only after risk-free verified replacement summaries; two existing compatibility drafts were retained until normal publication.

## Tests and deployment

- Code: `8ef4896f9ec4a0bdbbe6f3b02db6e565bea9f80b`.
- Ingest deployment reference pin: `a12eaced53d7627085faad7b5ce829633edcf1af`.
- Focused tests 51/51; ingest stages 93/93; summary drain 21/21 (overlap, not additive). Root and Ingest type checks, Vinext build and both deployment dry-runs passed.
- Root `worldcons` version `3f696be6-88df-4d2f-96cf-5558fd8baa4e`, 100%, 12:48 KST.
- Ingest `worldcons-ingest` version `581c18ad-aa4b-4f01-997f-1e711d90c3c2`, 100%, 12:49 KST.
- Pre-mutation backup of five summaries and metadata in ignored local file `.wrangler/worldcons-p4-backups/spain-full-source-resummary-20261204-before.json` (59,209 bytes). No source body added to this backup.
- Initial preview instance rejected the string-encoded params (`spain_incremental.invalid_payload`); no mutation. Corrected object-valued params in `spain-full-source-resummary-preview-v2-20261204`: five ready, no writes.

## Production execution

Workflow: `worldcons-spain-incremental-recovery-v1`, instance `spain-full-source-resummary-apply-20261204`.
Completed 12:54:26 KST; selected 5, verified 5, redriven 5, no workflow error.
All new summaries were stored with provider `cloudflare-ai-gateway`, model `gemini-3.5-flash-lite`, riskFlags empty, lifecycle review unreviewed, review reason null. All original hashes and stored text lengths unchanged.

| HJ ID | Decision | Source chars | Content hash | Result |
| --- | --- | ---: | --- | --- |
| 32139 | DECLARACIÓN 1/2026 | 79540 | 50dd696aca375c980092e4cb93d3a0264af7f3d0b5ec3444168d35b42c57770f | verified; redriven |
| 32140 | SENTENCIA 63/2026 | 44986 | 0b25d23360574a36326a2fa375aa942bd7638a35447ddccf23904d61b18ed217 | verified; redriven |
| 32154 | SENTENCIA 71/2026 | 131412 | dc22881f2705e5626508975bc124dbbf824a5095900be89f9f6efd405baf8d7f | verified; redriven |
| 32155 | SENTENCIA 68/2026 | 113289 | b84059b74beb68926a5cc7ae476f443904d55e077ab732103e7ec1a42d8bdefd | verified; redriven |
| 32170 | AUTO 68/2026 | 77747 | 3138d43c49627ff1905f555ba7ec8a33f9536d0fd137c2c6370fa20ee5e03858 | verified; redriven |

Independent readback after completion: 5/5 redrive audit records, 5/5 public-judgment pending with no last error. Two draft publications (revision 3 and 2) unchanged; other three have no publication row. No search document observed for any of the five. **Publication and search verification remain outstanding**. The production ordinary stage dispatcher is on the */15 cron with limit one per stage; no cron/limit change or manual publication was made.

## Further findings / next work

Read-only count of already published Spain rows: 101/315 dated 2025 and 74/138 dated 2026 have stored bodies longer than 40,000 characters (175/453 combined). Maximum 1,344,083 characters. These are potential historical input-truncation candidates, not established summary errors. No bulk resummary was authorized or executed. Future very long cases need context/token-limit checks rather than silent truncation; not validated at the largest historical length by this run.

Check the five pending ordinary approval/publication/search chains before counting them as public. Continue unresolved official-source/date cases HJ 32171–32174 and Germany NeuRIS ECLI conflict as separately bounded work. Preserve independent source restrictions and avoid fabricated text.
