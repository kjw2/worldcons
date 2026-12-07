# WorldCons D1 read normalization — 2026-12-07

## Production changes

- P0: migration 0026 adds generation lookup indexes. The E2E dispatcher uses indexed article/generation anti-joins and evaluates expensive checks only for missing outboxes. Existing repair/retry and verification rules remain enabled.
- Migration 0027 adds the article/type identifier index and an article-scoped NeuRIS conflict view. Four website/catalog write guards use the scoped view; global promotion and epoch guards remain intact. A production scoped PEPP lookup read 282 rows and found no conflicts. This is not a full write-transaction cost measurement.
- Public article reads: bounded ID hydration forces the identity index; source-filtered exact/fallback requests use set-based publication eligibility rather than enumerating all public IDs. Existing authorization, generation freshness, filtering, ordering and exact-count semantics remain covered by tests.
- Production root version d0df7166-b9aa-43e4-9565-02debd86b7ea at 100% (18:50:22 KST); Ingest 13de96f1-1c57-4629-9fef-96cba957ec14 at 100% (18:51:14 KST). Deployment provenance pinned to implementation 2318536921b4d24a866673ec570d548a9b90307f and root version in 5ac1349b08b343918ac7540979d7f3e4e0d9e737.

## Measurements and acceptance

- Cloudflare Core baseline approximately 194,844 rows/minute before mitigation. 18:37–18:44 KST: 7 minutes at 3,352 and 1 at 5,913 rows (average 3,672.125/minute). 18:47–18:49: 3,356/minute. The separate public traffic spikes at 18:35–36 and 18:45 occurred before final root deployment. Analytics reporting is delayed; this is evidence of scheduler normalization, not a guarantee of future traffic or a full post-release hour.
- Missing-outbox check: prior mean approximately 95,369 rows; production indexed check 782 rows, zero missing. Outbox states 490 verified and two superseded, no pending/failed rows.
- Exact 60-ID lookup: 2,497 rows before versus 64 with identity-index access, same result IDs. This measures the lookup, not the entire HTTP request.
- Production P3 published count remains 2,480. Current heads remain completed_verified for 97 joined-docket, 172 Spanish correction and 15 NeuRIS release/supplement generations. No further article corrections were made.
- Public exact German article API returned HTTP 200 and ten items, MCP health HTTP 200. 72 repair/verification regression tests, 54 public read tests and four focused NeuRIS guard tests passed. Root and Ingest typechecks and build/deploy checks passed. The broad German/NeuRIS combined test command exceeded its 240-second timeout; it is not recorded as a pass. Direct source-config root dry-run hit the known Vinext virtual entry/OpenTelemetry resolution issue; generated dist/server/wrangler.json dry-run and production deploy passed.

Do not interpret one-minute samples as a billing guarantee. Keep subsequent German source-completeness review separate; no new correction cohort was started in this mitigation.
