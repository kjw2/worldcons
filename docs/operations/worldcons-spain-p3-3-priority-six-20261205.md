# WorldCons Spain P3-3 priority snapshot correction

This pass covers the six priority records left after batch 2. The worker command is `repair-priority-spain-snapshot` with one exact `articleId`. Each attempt checks the pinned Core and immutable public snapshots and re-fetches the official HJ JSON and detail heading with the existing crawler pacing. The new immutable version uses the verified current Core title, decision date and body. The transaction commits the Korean summary, approval evidence, version, publication heads and Search outbox together. The approval evidence records the mechanical source checks with `humanApproval` and `legalAccuracyVerified` both false.

[Exact diagnostic and hashes](worldcons-spain-p3-3-priority-six-evidence-20261205.json) · [Korean replacement drafts and source anchors](worldcons-spain-p3-3-priority-six-drafts-20261205.json)

| HJ | Decision | Comparison and correction |
| --- | --- | --- |
| 32085 | STC 34/2026, 27 April | The published summary adds an equality-rights violation. The Core summary describes the heightened standard and omits the complete remedy. The order finds both aspects of Article 24.1 violated, annuls both decisions and restores proceedings to before the first order. |
| 32092 | STC 41/2026, 26 May | Both summaries say the final result is unavailable. The order ends the challenge to the portions already annulled by STC 79/2024 and dismisses the rest. The draft distinguishes the Catalan Parliament’s case and the dissent over the surviving provisions. |
| 32093 | STC 40/2026, 26 May | The public summary says the order is unavailable. The Core summary describes the competing arguments and omits the disposition despite having no incomplete-source flag. The court annuls the second additional and fifth final provisions of Royal Decree-Law 32/2021 and dismisses the rest. |
| 32100 | STC 44/2026, 10 June | The Core summary says the result is unavailable. The archived summary describes the competence dispute without the precise partial relief. The court annuls one phrase in Article 22.3 and upholds the other challenged text subject to the specified interpretations. |
| 32101 | STC 43/2026, 9 June | Both summaries focus on arguments and procedure. The order ends the challenge to Article 1.1 and the second paragraph of Article 1.3 to the extent stated in FJ 2(b), then dismisses the rest. The draft distinguishes the prior rulings and the separate opinions from the majority. |
| 32120 | STC 53/2026, 8 July | Both summaries say the result is unavailable. The order ends part of the Catalan Government’s challenge and dismisses the rest. The draft covers the majority’s reasons on national housing plans and the dissent. The existing date-only generation and verified outbox are retained as historical records. |

The official detail headings, ECLIs, decision dates, and normalized HJ body hashes matched the six current Core records. Byte-for-byte body matches also held. All archived orders matched the official orders after normalization. The five HTML archives have formatting or content differences in their reasoning sections and, where present, their opinions sections. The diagnostic records the individual section hashes and the draft anchors were verified in both copies. For HJ 32120 the archived body is the same API text as Core, and the official parts account for the full normalized archived body.

## HJ 32085 ownership

The canonical target `500129ec-521b-4747-a580-6e44c23016b8` had a published P3 version, an HTTP 200 public detail API response, one Search document and one FTS row. The exact `?ACTION=resoluciones-de-organos-judiciales-impugnadas` alias `5f158de3-8033-4a79-b59a-d89452063bee` had a withdrawn P3 publication at revision 2. The null decision date belongs to its immutable version. Its Core decision date and historical publication timestamp are populated. Its `worldcons.private-transition.v1` generation is blocked and expects withdrawal. Its detail API returned 404 and Search had zero document and FTS rows. The public HTML response for the alias was a generic noindex page. Public case-number search also returned HJ 32111, which has a distinct official URL.

The correction checks the target and exact alias as the complete owner set, verifies the alias’s observed Core state and Search absence, and checks its Core state again inside the write transaction. Search is a separate D1 database, so its read cannot join that transaction. The correction has no write path for the alias.

## HJ 32120 prior generation

The source-bound route requires exactly generation `9223d47549cbfa7d53ffdd58485dc16147f6f9263c6857e8b971766d0d81179a` under the date-only policy. It compares the full generation, head, progress, approval evidence and verified outbox snapshots, including their hashes at commit time. Every other target requires an absent generation head.

The evidence records production reads only. Production publication and end-to-end verification are controller steps.

## Local verification

The focused test uses in-memory SQLite Core and Search databases and the public provider handler. The snapshot fixture reader collects the six pinned input rows, the known alias, and the official HJ text in a caller-specified scratch directory. It uses production SELECTs and official source reads. The tests apply corrections only in SQLite.

```powershell
$env:WORLDCONS_SPAIN_PRIORITY_SNAPSHOT_DIR = Join-Path $env:TEMP 'worldcons-p3-six'
pnpm exec tsx scripts/read-spain-priority-correction-fixtures.ts
pnpm exec tsx --test tests/spain-priority-correction.test.ts tests/spain-published-correction.test.ts tests/spain-date-only-republication.test.ts tests/e2e-p0-m4-verification.test.ts
pnpm typecheck
pnpm m8:typecheck
```
