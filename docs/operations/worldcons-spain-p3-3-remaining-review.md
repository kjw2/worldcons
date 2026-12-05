# Spain P3-3 remaining review at `0cf925a`

The remaining cohort contains 117 current public HJ versions from the tracked disposition audit. Its article IDs, HJ IDs and immutable version IDs are pinned independently of the review bundle. The 52 batch corrections and six priority corrections use their existing policies and proofs.

## Compile the review

Run from the repository root with the captured files in the scratch directory. The alias reader is needed only when the seven `alias-HJ.json` files are missing or the controller is deliberately recapturing them. It uses production Core and Search SELECTs.

```powershell
$fixtureDir = Join-Path $env:LOCALAPPDATA 'Temp/worldcons-p3-rest117'
node --import tsx scripts/read-spain-remaining-aliases.ts $fixtureDir
node --import tsx scripts/compile-spain-remaining-review.ts $fixtureDir
node --import tsx scripts/compile-spain-remaining-review.ts $fixtureDir --write
```

The compiler reads `cohort.json`, `source-index.json`, all matching `core-HJ.json` and `official-HJ.json` files, and nine `review-shard-N.json` files. Each shard has `shard` and `records` fields. It covers exactly 13 assigned targets in the cohort sorted by numeric HJ ID. Record order within a shard is flexible. Each record carries `hj`, `id`, `versionId`, `decision` and nonempty `findings`. A keep or correction also carries the reviewed operative order in `orderKo` and literal `reasonAnchors` and `opinionAnchors` from the corresponding official and archived sections. Use an empty opinion array when the identified decision has no separate opinions.

- `keep` records review of the current immutable public version, with the Core and immutable snapshots independently bound even when they differ. The entry carries no draft or publication authority. The existing risk state stays in place.
- `correct` requires a Korean `draft` with `koreanTitle` and the complete `SummarySchema.summary` object. The compiler combines it with the observed Core classification fields, removes the old AI metadata and resolves only the `source_text_incomplete` flag. It rejects a draft with unchanged editorial content, invalid schema, unsupported anchors or a non-passing deterministic evidence audit.
- `blocked` requires specific findings and carries no draft. The block and any unresolved source exception appear in the ledger. A malformed target, input snapshot, or incorrect submitted anchor still causes a compilation error.

The default invocation checks inputs and reports missing or invalid evidence by file and HJ ID. It exits nonzero on any error. A successful `--write` atomically replaces [the versioned bundle](worldcons-spain-p3-3-remaining-review.json) with the 117-row ledger and the exact evidence and drafts for accepted corrections. The ledger hashes the cohort, source index, nine shards and each reviewed Core and official input. It binds each accepted correction by its evidence-and-draft hash. Full bodies and row dumps stay in the scratch directory. An empty bundle authorizes zero writes. After review, the controller should version the generated bundle with the implementation and keep that ledger hash stable through publication and E2E verification.

## Evidence gates

Core and immutable titles must identify the same case as the official API and detail heading. The date and HJ URL must match. An exact observed original URL with an HJ query parameter is allowed when its canonical URL identifies the same case. The proof records the official detail ECLI and the stored ECLI separately. This covers the ten missing Core ECLIs and the legacy explicitly derived AUTO identifiers whose authoritative detail has an `A` suffix. The route preserves the exact observed Core metadata and binds the authoritative value in the proof.

The published source is the exact current Core body. It must either match the fresh official API text byte for byte or equal the immutable HTML archive with ordered, delimited HJ sections, a matching normalized operative order and exact shared reason and opinion anchors. For API body drift the older archive also needs independently delimited evidence. For HJ 32119 the archived API has an exact shared reasons/order/opinions suffix. For HJ 32151 the archived API shares the exact prefix through the operative order. The altered sections remain bound by their full hashes, and the opinion text must carry the reviewed shared anchors. The checks bind complete bodies and sections. Editorial review is targeted to the disposition, cited reasons and opinions.

HJ 32134 is the observed order exception. The archived HTML and official API place the closing quotation differently. The compiler recognizes the independent shard's recorded finding by its exact hash and attaches that finding to the two pinned order hashes. An updated editorial finding can carry the hashes explicitly in `orderReconciliation` with `archivedOrderHash`, `officialOrderHash` and a `reason` explaining the discrepancy and the authoritative reading. The compiler reports both normalized order hashes if a correction lacks reconciliation. The route accepts reconciliation only for the pinned pair of full bodies and orders at HJ 32134, with exact official API bytes in Core. An unresolved discrepancy belongs in a `blocked` record.

The commit compares the full observed rows for the article, immutable version, publication, P3 and V4 heads, and generation head. Managed cases also compare the exact generation, approval, progress and verified outbox for the completed date-only or staged policy. The compare-and-swap guards execute in the same Core batch as the revised summary, new immutable version, publication, approval and Search repair outbox. Prior immutable content, completed generation evidence and existing lifecycle holds are preserved.

The owner check uses official HJ URLs and source HJ metadata, and rejects any owner outside the exact captured set. HJ 32086 has one nonpublic alias with no publication or immutable/generation history. The other six known aliases have withdrawn publications and completed removal outboxes. Those Core rows are hash-bound and guarded in the transaction. Alias Search document and FTS absence is checked before the batch and again in E2E verification. Search is a separate D1 database, so that read cannot be atomic with the Core write.

## Publication and verification

After the controller deploys the approved bundle, the existing IAM operator workflow `worldcons-operator-canary-v1` accepts one allowlisted correction per invocation. Its payload is an object with `mode: "repair-remaining-spain-snapshot"`, `articleId` and the exact compiled `ledgerHash`. The workflow re-fetches the paced HJ API and detail heading. A changed source, case, owner, Core row or prior evidence blocks the correction. A replay with matching current proof returns the same version, generation and outbox IDs.

The normal Search repair path checks the compiled proof again against the new immutable version, old immutable version, approval evidence and owner set. For each generation, confirm `completed_verified`, a verified Search repair outbox, and the corresponding `e2e_verification_evidence_v1` record. The verifier checks Search and FTS fingerprints and the public API response. Approval and proof both record `humanApproval: false` and `legalAccuracyVerified: false`.

```powershell
$env:WORLDCONS_SPAIN_REMAINING_FIXTURE_DIR = $fixtureDir
node --import tsx --test tests/spain-remaining-review.test.ts tests/spain-priority-correction.test.ts tests/spain-published-correction.test.ts tests/spain-date-only-republication.test.ts
node node_modules/typescript/bin/tsc -p workers/async-pipeline/tsconfig.json --pretty false
```

The fixture tests write to in-memory SQLite Core and Search, using captured inputs and the public API handler. Once all nine shards are complete, the final test recompiles them and runs each accepted correction through publication, Search repair and verification. It also compares the compiled output with the versioned bundle if the controller has already written it. The offline compiler and fixture tests do not deploy or trigger workflows.
