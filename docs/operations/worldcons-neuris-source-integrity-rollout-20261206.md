# NeuRIS official-source completeness and recovery — 2026-12-06

## Implementation and verification

- Implementation commit 5a0ec81f927aa64f23ba99da806e0cc0bedf8f17; verifier pin 1701fbb21994f89fcd0618acabd9b4d4588afcbb.
- Primary NeuRIS acquisition obtains bounded official court HTML using exact ECLI/date, existing request pacing and robots rules. Original API bytes and independently hash-bound official HTML are archived. Normalization, promotion replay and downstream approval revalidate the proof.
- Exact identity, all docket IDs, order, majority reasoning and lead notes must agree. Automatic supplementation supports one explicitly delimited, numbered and signed dissent missing in the API or supplied only as the matching title; it preserves legal pinpoints and never fabricates text. Truncated/conflicting opinions, unsupported layouts, unavailable sources and direct-identifier hits remain private/review or retry per the existing error classification. Multiple dissent layouts and general historical republication are not implemented. A mismatched published owner is explicitly flagged rather than overwritten.
- Existing case-specific proofs preserved. Subworker live read-only check recovered 17 dissent paragraphs for 2 BvE 15/25 and verified the existing 78-paragraph duplicate proof for 2 BvR 524/24.
- Focused tests 54 passed; broader suite 98 passed, 0 failed, one optional historical remote fixture skipped (subworker results). Independent direct source-integrity plus existing dissent test: 22 passed, 0 failed, one optional fixture skipped; Ingest typecheck passed. Both typechecks, Root build, both deploy dry-runs and diff check passed. Controller rebuilt Root before upload.
- Additional read-only live samples 2 BvR 2197/26 and 2 BvL 8/26 could not be compared: NeuRIS transport timeout and subsequent request deferral respectively. Do not describe these as successful official comparisons.

## Production

- Root v168 28c0b422-c402-4d3d-90ff-cc1478311b83, Ingest v184 22bea221-710d-4ba2-b9bf-cfba44290294, both 100% traffic. Previous versions d194c66c-0534-49a3-a05c-9f0737df9603 and a45bb1d9-1030-4ce3-a60d-61051d6a9bc1.
- Root bindings 84/84 unchanged; Ingest bindings 60/60 with only the expected E2E deployment ref change; script runtime unchanged. No trigger, queue, cron, schema, AI provider or user data changes.
- D1 readback 2026-12-06T13:21:44.114Z: all 15 NeuRIS public owners have completed_verified current generation, matching version, verified outbox, exactly one Search and FTS document. All 172 Spain corrections remain completed_verified. 2,500 registered, 2,480 public, 2,480 Search, 2,480 FTS. No active ingest jobs; 57 historical dead letters, 1,668 succeeded. Health endpoints Root /api/mcp/health and Ingest /health HTTP 200; DB/search ready and scheduler enabled.
- No newly acquired German case was available after deployment at the observed time; production fresh-case source-to-public E2E remains unverified. Do not fabricate a new record to prove it. Next verification: ordinary acquisition of a real new source and review the comparison outcome distribution; improve supported official layouts/partial-opinion repair and historical mismatch recovery based on evidence, without overriding prior sealed releases.
- No new paid application AI calls in this implementation and smoke. No remote Git push or main merge.
