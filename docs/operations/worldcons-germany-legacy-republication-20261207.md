# German legacy republication

The production-only policy `worldcons.bverfg-legacy-source-correction.v1` binds ten public German website decisions to the [published-source audit](worldcons-germany-published-source-audit-20261206.md), its JSON ledger SHA-256 `6c554c3197b572c48504684c5acc395fd39657e31701e8a7dc8718e0aef22dc2`, and base commit `12e622e956fd0e951dd5ed10f75a59f349e02075`.

The [target manifest](../../lib/ingest/germany-legacy-correction-targets.json) records the immutable version and publication IDs, revisions, Core and historical row hashes, canonical identity, archive references, byte sizes, official receipts, and resulting Korean summary hashes. [Editorial drafts](../../lib/ingest/germany-legacy-correction-drafts.ts) cover the PEPP summary and the signed separate opinion. The remaining eight summaries were checked field by field and are carried forward byte-for-byte.

| Target | Corrected decision date or content | Prior publication → successor |
| --- | --- | --- |
| 1 BvR 2124/25 | 2025-11-26 | 3 → 4 |
| 1 BvR 2317/25 | 2025-11-25 | 3 → 4 |
| 2 BvR 334/25 | 2025-11-14 | 3 → 4 |
| 1 BvR 1236/25 | 2025-10-01 | 3 → 4 |
| 1 BvR 2182/25 | 2025-11-14 | 3 → 4 |
| 1 BvR 1440/25 | 2025-11-20 | 3 → 4 |
| 2 BvR 1743/25 | 2025-11-26 | 3 → 4 |
| 2 BvE 7/20 and 2 BvR 420/21 | Complete Korean summary of joinder, procedural inadmissibility and refusal of costs | 1 → 2 |
| 1 BvR 2098/26 | Case number, case key and docket identifier | 1 → 2 |
| 1 BvL 10/20 | Signed separate opinion by Ott, Eifert and Meßling | 1 → 2 |

- The date corrections use the announced date in each archived decision heading, corroborated by the official URL and stored title. The exact raw JSON decodes to both stored bodies. The November date for 2 BvR 334/25 preserves the February election date in the summary. The 1 BvR 1440/25 heading also includes 1 BvR 1441/25.
- PEPP's archived decision sections differ in nine outline labels, from Greek in Core to Latin in the prior public render. The fresh official HTML recorded in the audit has both dockets in the decision header, the corrected first docket in the citation widget and all 157 numbered paragraphs. This supports clearing the Core summary's incomplete-source flag. The successor uses the current Core body and its exact R2 linkage, including the historical citation widget typo `2 BvE 5/26`. The old public render and its own R2 link stay in the old version.
- For 1 BvR 2098/26, the raw R2 source, staged crawl payload and immutable version agree on the docket. Paragraphs 1–6 support the existing Korean summary of the refusal to admit an assistant, non-admission of the constitutional complaint and the resulting mootness of interim relief. The correction projects the verified docket into Core, P3 and Search.
- The robots-checked response for 1 BvL 10/20 was captured at `2026-12-06T22:06:22.060Z` with HTML SHA-256 `43a7110bab709e12bdc476c5226aa6928953c96d34302220a05215fefba4384a`. Its entire normalized decision section matches Core and public P3. The operative order, 103 majority paragraphs and 21 separate-opinion paragraphs through the signature block support clearing the incomplete-source flag. The live catalog row is withdrawn at revision 2. Its authoritative anchor, catalog metadata and withdrawn decision remain intact. Both P3 and v4 heads point to public version revision 2, so the corrected P3 publication becomes revision 2 and the corrected version becomes revision 3. Core's historical null content hash is preserved.

## Read-only reproduction

```powershell
pnpm exec tsx scripts/capture-germany-legacy-corrections.ts
pnpm exec tsx scripts/preflight-germany-legacy-owners.ts
pnpm exec tsx scripts/audit-germany-published-sources.ts --remote --only=c5ad4bb4-ffee-4cfb-b2e4-19fba7acaaa4 --live=c5ad4bb4-ffee-4cfb-b2e4-19fba7acaaa4 --out=.wrangler/germany-legacy-dissent-official.json
pnpm exec tsx scripts/compile-germany-legacy-corrections.ts
pnpm exec tsx --test tests/germany-legacy-correction.test.ts
```

The capture reads production D1 and eleven R2 objects into `.wrangler/germany-legacy-corrections/`. The compiler writes a candidate manifest there. The audit command requires an unused output path and each new court response has its own observation time. The repository manifest contains the reviewed receipt from this pass. The SQLite and API tests use the captured rows and R2 bytes when present.

## Verification results

| Check | Result | Local log |
| --- | --- | --- |
| Production read-only ownership preflight | 10 targets, 0 competing owners | `.wrangler/germany-legacy-production-preflight.log` |
| Focused Germany, Spain, NeuRIS, E2E and catalog visibility regressions | 90 passed, 0 failed, 9 optional Spain and NeuRIS fixture tests skipped. All ten German decisions reached `completed_verified` in local SQLite through the Search and public API handler. | `.wrangler/germany-legacy-focused.log` |
| Baseline catalog-staleness test at `12e622e` | Both assertions reproduce the existing missing `a.collection_publishable` fixture column error | `.wrangler/germany-legacy-baseline-catalog.log` |
| `pnpm typecheck` and `pnpm m8:typecheck` | Passed | `.wrangler/germany-legacy-root-typecheck.log`, `.wrangler/germany-legacy-ingest-typecheck.log` |
| `pnpm build:vinext` | Passed | `.wrangler/germany-legacy-build.log` |
| App Wrangler dry run using `dist/server/wrangler.json` and Ingest `pnpm m8:dry-run` | Both passed. The source-config App invocation encountered the known unresolved Vinext virtual entry and OpenTelemetry imports. | `.wrangler/germany-legacy-root-generated-dry-run.log`, `.wrangler/germany-legacy-ingest-dry-run.log` |
| `git diff --check` | Passed | |

## Controller rollout

The existing IAM workflow `worldcons-operator-canary-v1` accepts one target at a time in the production environment.

```json
{"mode":"repair-german-legacy-publication","articleId":"<full article ID from manifest>"}
```

The workflow checks the fixed snapshot and current ownership, verifies the pinned R2 objects and staged job as applicable, and commits through the private P3 publication transition. Approval evidence, Core mutation, immutable successor, P3 and v4 heads, publication history, verification generation and outboxes commit in one D1 batch. The guard pins the pre-existing catalog row and authoritative version where present. The Search consumer applies the generated outbox and the E2E verifier checks the approval, Search and FTS fingerprints, public detail, Korean summary, and decision date. Approval evidence records automated source and snapshot checks and makes no claim of human approval or legal certification.

Use the returned `generationId` to check `completed_verified` for every target and confirm the expected date and docket in the public API. Compare prior immutable row hashes against the manifest and confirm the 1 BvL 10/20 catalog withdrawal and source anchor are still current. This work used production reads and local verification only.
