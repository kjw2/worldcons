# BVerfG NeuRIS collection

Worldcons collects from the federal NeuRIS trial API under the private acquisition policy `bverfg-neuris-private-v1`. The German source key remains `de-bverfg`. [Official OpenAPI reference](https://docs.rechtsinformationen.bund.de/v3/api-docs)

| `WORLDCONS_BVERFG_NEURIS_MODE` | Daily staged discovery |
| --- | --- |
| `legacy` or unset | Existing German discovery and acquisition. |
| `shadow` | Existing German discovery and acquisition plus an independent, idempotent private NeuRIS discovery job. The probe records a counted inventory and verifies a rotating ECLI-bearing detail when the inventory contains one. |
| `primary` | NeuRIS inventory first, followed by a bounded official court-site supplement. If the API is unavailable, the court listing can still feed the ordinary staged pipeline. A fenced snapshot pins both sets of candidates for the existing reservation tick. API crawl receipts feed private normalization. |

Any other value blocks German staged collection. The Worker configuration selects `primary` for the explicitly authorized, private-acquisition-only cutover (2026-12-01). The existing production stage gates, source ownership, cron, and dispatch limits apply. The court-site supplement honors robots and at least 30 seconds between listing probes. It uses the court's own pages and official detail verification. Its collection continues through the approved website path.

Each UTC discovery day searches 60 inclusive decision dates, ending on the job's scheduled day. Up to four pages of 50 results are accepted. The adapter checks the provider count and strict ID order, reconstructs each request from the original filters and rejects redirects. A shared D1 governor allows one in-flight API request with at least 10 seconds between starts. Requests have a 15-second deadline and an 8 MiB response limit. The trial API guide reports a limit of 600 requests per minute per IP and HTTP 503 when exceeded. Worldcons uses its own pacing and persists the provider's `Retry-After` deadline across queues.

The private Worker R2 binding keeps the exact JSON bytes under `stages/private-neuris/bverfg-neuris-private-v1/`. Daily manifests reference raw search pages and record inventory completeness and coverage. The shadow manifest refers to its detail receipt. In primary, the fenced discovery snapshot links to the manifest, and each reserved API crawl links to its own receipt and raw detail. Receipts report the Core comparison, API identity conflicts, and missing, short, order-only, or fuller authoritative text. The raw JSON is retained for short orders. Discovery and acquisition run independent Core identity checks. A verified legacy court URL can supply a missing ECLI. Ambiguous same-date dockets and duplicate API IDs for an ECLI remain available for review.

The trial inventory has incomplete coverage and offers no corpus completeness guarantee. The earlier comparison observed 22 API records and eight German Core records in the window, with seven exact matches and 15 additional API candidates. One of those candidates, `1 BvR 1965/23 - Vz 1/26`, had a different ECLI and requires review. Changes and deletions via changelog, bulk ZIP ingestion, and historical expansion are outside this 60-day collection policy. The approved German historical policy applies to historical collection.

The operator enabled primary for private acquisition on 2026-12-01 with the approved court-site supplement and fallback. On 2026-12-02 the operator explicitly removed the observation delay and the requirement for two distinct designated reviewers. An authorized operator may approve both exact-evidence-bound actions separately. Collection monitoring remains diagnostic, not a timed release gate. To roll back primary collection and private normalization, set the mode to `shadow` or `legacy`. Previously captured API evidence stays private.

## Private downstream processing

In primary mode, a successful NeuRIS detail crawl hands its receipt to the existing normalize stage. The existing dispatch tick also registers at most one previously completed receipt per pass. Both paths use the same normalize job identity, derived from the candidate, policy and receipt SHA-256. Normalize reads the pinned discovery payload and both content-addressed R2 objects. It verifies the original candidate, receipt and detail before reading current Core identities. The raw detail remains in the acquisition archive.

`bverfg-neuris-normalize-private-v1` accepts BVerfG judgments and decisions with an exact court, ECLI, date, type and full docket set. It retains tenor, the official `leitsatz` field, facts, reasons and dissent. The reasons, facts and dissent must provide at least 500 characters of substantive text after cleanup. Orientation notes, miscellaneous long text and embedded auxiliary content are excluded. The private record carries the exact API URL and date, complete dockets, source and processing policy versions, receipt hash and source-text hash when applicable.

Section 5 of the German Copyright Act covers decisions and officially authored headnotes. The trial API is designed for reuse and covers part of the federal legal corpus. [UrhG § 5](https://www.gesetze-im-internet.de/urhg/__5.html) · [DigitalService trial announcement](https://digitalservice.bund.de/blog/neuris-service-fuer-rechtsinformationen-in-der-testphase-veroeffentlicht) · [Trial portal](https://testphase.rechtsinformationen.bund.de/)

- `held_for_approval` contains the private source text and the hash needed to bind a later approval to those exact bytes.
- `existing_owner` records the matching Core identity without adding an article or reprocessing it.
- `needs_review` records the reasons and original evidence references for unresolved identity, document type or text. Archive integrity and identity failures are recorded on the normalize job.

Every output remains in the private R2 namespace. The dispatcher uses the existing normalize lease and queue limits. No new service, cron, or schema is required for this phase. The rollout uses the existing primary source ownership and normalize-stage enable.

The `bverfg-neuris-core-private-v1` policy supports an explicitly reviewed single-record Core canary. It binds the decision to the verified discovery snapshot, inventory pages, acquisition receipt, raw detail, normalized result and exact source body hash. Core records the attribution and evidence references in a closed private ownership row. The source body stays in the private archive. The existing website owner wins an exact match, and conflicts require review. See the operator procedure for activation and rollback. [Private Core canary](operations/worldcons-neuris-downstream-20261202.md#private-core-canary)

Watchdog links the verified first-run recovery to its original daily slot using the recorded failed job, recovery job, matching request identity and archived evidence. It preserves both historical rows. New snapshots record API-window or website-fallback coverage. Website-only fallback is degraded coverage for that slot.
