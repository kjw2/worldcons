# WorldCons collection reconciliation — 2026-12-03

## Scope and result

P0-1 reconciliation was completed against production D1/R2 and the deployed operator Workflow on 2026-12-03, 13:16–13:27 KST. Baseline code: eb0716aa378171ebb13b08af97926cdf7aa000c6.

All 80 dead-letter stage jobs (69 article identifiers), all 29 lifecycle attention/review rows, and all 22 NeuRIS normalized archives were classified. The single verified US collection/processing mismatch was repaired using the existing private-summary Workflow. This does not close the separate scheduled-AI recovery work or prove a new end-to-end automatic NeuRIS publication.

## Dead-letter reconciliation

| Current outcome | Jobs | Article identifiers |
| --- | ---: | ---: |
| Already published; current P3/head/Search agree | 30 | 27 |
| Earlier German 404 repaired by a successful successor | 2 | 1 |
| Alias with a published canonical owner | 15 | 15 |
| Official-source review policy | 26 | 20 |
| Protected draft with source-review reasons | 2 | 2 |
| Metadata-only source-review reasons | 4 | 3 |
| NeuRIS/official-court identity conflict | 1 | 1 |
| Total | 80 | 69 |

47 jobs have a completed successor or published owner. The other 33 have explicit source/review/identity reasons. Unclassified jobs: 0. Historical terminal jobs were not reset or deleted.

All eight historical Search failures (ES 5, FR 3) have a verified successor generation and matching Search guard. Legacy publications without an E2E generation were checked using current P3/head/Search and were not labelled completed_verified.

The 53 ES public-judgment review errors comprise 18 already published jobs, 12 aliases, 21 policy-review jobs representing 20 documents, and 2 protected drafts. The policy-review documents contain the official notice "Este auto no incorpora doctrina constitucional." Three also retain source_text_incomplete. HJ32139/32140 drafts also contain that notice and source_text_incomplete; their older draft snapshots do not authorize publishing the later AI result.

## US repair performed

- Article: 20353a3d-af47-44de-baa3-98d8fca1bdde; docket 26A560.
- Verified official PDF provenance: artifacts/scotus_pdf/c8dcdbba8c419cded45bd9e042b8b53ab8c7b3002a3345633700994c10e7327b.pdf; 64,875 bytes; existing extracted text 7,911 characters.
- Workflow: worldcons-operator-canary-v1.
- Instance: collection-reconcile-us-private-20353a3d-20261203.
- Payload mode: prepare-us-private-summary-one.
- Operator ID: worldcons-collection-reconciliation-20261203.
- Workflow completed successfully with status summarized, lifecycleSynced=true.
- Existing AI Gateway route produced the summary; reported model gemini-3.5-flash-lite.
- Verified post-state at 13:25 KST: status summarized, translation translated, translation_attempt_count=1, riskFlags=[], collection source_text_ready, processing complete, attention clear/code null, lifecycle revision 2.0.
- Original content_hash was unchanged: 955c57d5226b7b49a1444a2078107b7fa90673893edbbed5b74e666ad64c54f9.
- collection.publishable=false and review.required=true remain; P3 publication, approval receipt and E2E head counts are each zero.

The old collection.pdf_text_unavailable diagnostic is resolved. This is private processing recovery, not public approval. The review backlog remains 29 because the repaired item correctly remains needs_review. Active attention rows after the repair: 6.

## Lifecycle reconciliation

The exact health predicate is active/anomaly attention OR needs_review. The 29 rows comprise ES 26, US 2, DE 1, with no unclassified row.

- ES: 17 official-notice reviews, 3 official-notice reviews with AI risk, 4 official-notice metadata-only rows, 1 strict-source-text failure, 1 invalid HJ0 placeholder.
- US: 1 existing public-judgment review and the 1 collection/processing mismatch repaired above.
- DE: 1 historical summary-recovery review residue, article 876038b1-911f-4ecb-9c35-d9d4356001e6. Missing content hash/official ECLI and withdrawn catalog state prevent treating legacy summarized/translated flags as verified publication readiness.
- HJ0 article e513ba8c-8fe0-4ae9-8aba-d8ef87162274 is an invalid search placeholder under the current crawler policy. It must not be re-fetched or summarized as a court decision; its old private review record remains a targeted administrative cleanup item.

The oldest review is HJ32141, article be2d86a5-6c1c-41bf-9063-684e0867837e, with a 2026-09-30 basis. The approximately 63.8-day warning was not an infrastructure execution failure or a proven age-calculation false positive.

## NeuRIS archive reconciliation

22 archived normalizations are accounted for: 14 existing NeuRIS releases, 7 existing published official-court owners, and 1 explicit source identity conflict.

At 13:25 KST, 17 auto translate jobs existed: 16 succeeded and 1 identity-conflict dead letter. Five handoffs remained to be registered, down from 14 in the previous report. They represent three already released articles and two existing published owners, not five unpublished decisions. The unchanged one-item/15-minute recovery should reach the last existing item around 14:30 KST if no new backlog/errors intervene; this is an estimate.

Conflict: official owner 8288da70-78dd-4725-b146-94e5583575e9 is already published and present in Search. The official court uses ECLI:DE:BVerfG:2026:vb20261014.vz000126, while NeuRIS KVRE467402601 supplies ECLI:DE:BVerfG:2026:rk20261014.1bvr196523. The conflicting NeuRIS copy remains separated; no new owner or publication was created.

## Next work

1. Implement the previously identified scheduled_pipeline AI-claim/result recovery path; existing iam_workflow retry is not sufficient.
2. Retain source-policy review distinctions, and resolve HJ0/legacy DE cleanup through truthful, auditable state transitions.
3. Observe an actual new normal document through the complete scheduled pipeline and public Search verification.
4. Complete country-level observed-ID/inventory/owner reconciliation and measured capacity adjustment.

No new queues, crons, publication approvals, or waiting-period requirements were introduced.

## Reproducibility and evidence

Standalone evidence bundle: WorldCons_Collection_Reconciliation_20261203.json. It contains all 80 job records, all 29 lifecycle pre-state rows, all 22 NeuRIS records, raw bounded query results, and the US Workflow/pre/post receipts.

Relevant code:
- lib/cloudflare/summary/us-private-summary.ts
- lib/cloudflare/ingest-stages/canary-workflow-payload.ts
- lib/cloudflare/ingest-stages/redrive.ts
- lib/cloudflare/e2e/automatic-approval.ts
- lib/admin/p5/d1-health-repository.ts
- workers/async-pipeline/src/neuris-auto-contract.ts
- workers/async-pipeline/src/native-crawler.ts

Evidence validation checked exact row counts, unique job IDs, classification totals, non-empty reasons/actions, and the US post-state invariants. No application source was changed for this operation.
