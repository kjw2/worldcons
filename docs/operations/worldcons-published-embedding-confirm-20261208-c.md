# Published embedding recovery — 2026-12-08 KST, checkpoint C

## Production acceptance of handoff §6.1
- Base HEAD `d9f9826c02781a990f17307150605316e60e9996`, clean, branch `fix/worldcons-ops-p0-20261201`, workspace `ws_6bc5e5147b`. AGENTS.md and existing handoff/roadmap verified.
- Existing production operator `worldcons-operator-canary-v1`, instance `embedding-repair-confirm-20261208-c`, params `mode=repair-published-embeddings`, `maxNew=0`, exact three article IDs below. Workflow queued 01:57:33.267Z, started 01:57:36.302Z, complete 01:57:38.736Z. Result completed, scanned=3, reused=3, verified=3, embedded=0, cached=0, failed=0, skipped=0, newCalls=0. No deployment or new AI request.

| Article ID | Current version | D1 verified_at (UTC) |
|---|---|---|
| 2cce580d-5c01-4d4a-bbfe-467fe33b6fe7 | 328fbb20-5a4d-507a-aa4d-5eb95bc3fd9f | 2026-12-08T01:57:37.427Z |
| 982fd010-1d1a-4327-aef9-8dbe3015ef02 | 8ae9c7c1-aad3-536a-a16e-9009a6523708 | 2026-12-08T01:57:38.027Z |
| df55ba31-ce5b-4fb2-8822-19cae23e27d1 | edb3c628-5fd6-56f1-a502-08ebe2c7da6f | 2026-12-08T01:57:38.638Z |

Independent production Core D1 SELECT confirms all three current version/article/content provenance matches and article input hash equals artifact input hash; model `gemini-embedding-001`, 1536 dimensions, no remaining error/attempt/backoff, mutable and published summaries equal. Exact seven-ID join used 38 rows read, zero written. One aggregate reconciliation (11,286 rows read, zero written) reports 2,480 published, 1,226 missing current published artifacts (model/provider/dimension/content/identity predicate), 15 summarized articles missing expected embedding provenance, 21 verified repair ledger rows, 0 vector_pending. These are D1 metrics, not a refreshed Vectorize full ID-set count. Handoff §6.1 complete. No repeated whole-corpus scan.

## §6.2 diagnosis — not yet repaired
Exact four-ID readback (16 rows read, zero written) proves all four mutable Core `summary_json` are SQL NULL, not just absent entities; all have `status=summarized`, `review_state=approved`, lifecycle review approved/attention clear, P3 state published and no Core embedding provenance. Public P3 summaries have entities arrays and lengths 721/1018/1077/958 respectively (order as in handoff). Current published artifacts absent, `embedding.invalid_summary`, attempt 1. No manual summary copy or proof fabrication.

P3 authority runbook establishes the immutable published version as the public content authority. Existing `repairPublishedEmbeddings` parses both summaries before vector reuse and writes article-level and version-level proof together. Existing `persistArticleEmbedding` writes Core provenance for Core input and only attaches the public version artifact if summaries match. Next: inspect runtime semantic/hybrid provenance guards, distinguish public-only evidence from mutable article evidence, preserve all publication/review/freshness/CAS guards and existing summary data; test NULL, malformed/missing-entities, divergent valid Core summaries, equivalent input, stale publication races, and automatic candidate starvation. Preserve true separate Core missing count until reconciled; do not silently count public-only repair as Core provenance. No source changes or deployment in this checkpoint. Native 10:30 failure, remaining embedding recovery, France backoff, Health, Queue and D1 optimization remain open; P3-M3 not closed.
