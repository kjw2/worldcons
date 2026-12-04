# Spain pending HJ bodies — 2026-12-04

## Observed source and repair
- HJ 32171, 32172, 32173 and 32174: official JSON HTTP 200, six metadata fields, no response ID or decision body sections; internet restriction false. Current decision dates respectively 2026-11-16, 2026-11-18, 2026-11-19, 2026-11-30.
- Old successful crawl/normalize could suppress a fresh visit after the record disappeared from the discovery list. Existing review merging could also retain the machine-only unavailable-body reason after a body became available.
- Include tracked pending-body candidates in existing daily discovery; reuse existing ordinary crawl and normalization and retain the current bounded dispatch schedule. Reconcile only verified official snapshots and exact machine-only reasons; retain other review and publication protections. Metadata-only response without an ID is not proof of a body. Full body requires verified identity. No doctrine-based exclusion.
- Code commit ffadef87d021cf68dcb0ed07d9fd7001f12290b6. Native crawler 222/222; discovery and official notice tests 29/29; ingest stages 93/93; root and ingest typecheck and ingest dry run passed.
- Ingest Worker d02a3748-f383-4f7f-a9f3-bae3f2549018 deployed 100% at 2026-12-04T04:18:33Z. Root unchanged: 3f696be6-88df-4d2f-96cf-5558fd8baa4e.

## Production verification
- HJ 32172 targeted ordinary crawl f273f757-c67f-47d4-81d5-5dc515bf5839 and normalize 69a75f82-5adf-4144-9e33-7929d2818f90 succeeded; same workflow request reused for continuation.
- At 13:21 KST, original_title and original_published_at corrected to SENTENCIA 76/2026, 2026-11-18 and 2026-11-18T00:00:00.000Z. New official snapshot bodyAvailable=false, identityBasis=official_metadata_endpoint, reason=official_source_body_unavailable, collection=metadata_only, processing=not_ready, translation=not_required. No summary, publication or version created. Existing slug retained; metadata-derived placeholder hash refreshed, not evidence of a decision body.
- All four absent bodies verified directly against HJ. Daily recheck path tested and deployed, but the next scheduled daily execution has not yet been observed; only 32172 was processed via the targeted production pipeline in this operation.
- Recovered summaries at 13:21 KST: DECLARACIÓN 1/2026 published, Search D1 state published and FTS exists (search stage job still pending); SENTENCIA 63/2026 public-judgment succeeded, publish pending; three others public-judgment pending. No new stage errors observed. No manual bypass of publication gates.
- Remaining: verify final four publication/search results; four HJ body arrivals; inspect 175 potential historical long-source summary truncation candidates; Germany NeuRIS ECLI collision. No bulk regeneration undertaken.
