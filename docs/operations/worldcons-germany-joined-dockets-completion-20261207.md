# German joined-docket correction — production completion

All 97 allowlisted corrections from the 99-record review are published and have current-generation E2E evidence. The two previously correct records were not republished.

- This rollout resumed at 50 verified records and completed the remaining 47, with no failed or remaining targets.
- The existing fenced E2E verifier now runs immediately after Search projection for this operator mode, with the existing durable queue retry path retained.
- All 47 newly processed records passed separate public detail and exact secondary-docket Search checks; the complete docket array matched the pinned manifest. All 97 current generations have completed verification, a verified outbox, and matching Search/FTS receipt fingerprints. See the accompanying JSON evidence.
- The earlier 19 German correction generations, including the two predecessor generations superseded by this rollout, retain their completed verification and evidence. The 172 current Spanish correction heads and 15 NeuRIS release/supplement heads remain verified. The German catalog still has 1 published and 1,101 withdrawn rows. Production P3 published count remains 2,480.
- Ingest typecheck, 183 related regression tests and Wrangler dry run passed before deployment. Root remained on 055f3039-b54d-419c-9773-2d447650a3b4. Ingest deployed version 7e12734f-c71a-40f6-b038-1c487ddae8d4. Both are at 100%. Implementation commit: 9511679c5ce7b057827aed043f15b7899b38e421; deployment reference commit: 27f7acd172c220b8292e84666308fa3307836b68.
- Final workflow inspection: zero queued, running or waiting joined-docket instances. No schema migration or manual direct database update was required.

This completes the joined-docket milestone, not the entire German source-content audit. The separate 38-record incomplete-source/dissent review remains next; in particular the joined-docket correction did not alter existing summaries or fill missing source paragraphs.
