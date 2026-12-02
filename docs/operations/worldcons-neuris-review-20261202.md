# NeuRIS first inventory review and admission readiness — 2026-12-02

## Production evidence
- At 17:46 KST, all 22 archived crawl and private normalization jobs succeeded. Final dispositions: 9 held_for_approval, 7 existing_owner, 6 needs_review. No production Core promotion, AI claim, AI result or publication was performed.
- Review inventory (all 22, job IDs, official identity, normalized/receipt/raw references, body hashes when available, preliminary screening counts, existing owner readback and exception field lengths) archived in R2: `operations/worldcons/20261202/neuris-review-inventory-2026-12-02T08-52-44-187Z.json`. Read-back equality verified. Approval count 0; this artifact is an inventory, not an approval.
- Actual runNeurisCorePromotion read-only inspections against Wrangler-authenticated production D1 and R2 bytes: 9/9 candidate inspections returned held_for_approval. Initial sequential batch reached 4 candidates before its workspace execution limit; targeted read-only second pass passed 5/5, errors 0. No private credential extraction, source refetch, remote AI call, publication, or database write. All 9 evidence hashes computed by the real inspector; re-inspect at admission to obtain current exact evidence and ownership fence.
- Existing 7 owners all translated, published, with exactly one Search document and one FTS row; leave unchanged. The inventory's eighth verified existing owner is the separate ECLI conflict, not an eighth exact match.

## Admission review queue
| NeuRIS document | Docket(s) | Decision date | Normalize job | Official body chars | AI input length |
|---|---|---|---|---:|---|
| KVRE467532601 | 2 BvR 2197/26 | 2026-11-10 | e78de9bc-576e-487a-981e-129da51479c7 | 10738 | within limit |
| KVRE467412601 | 2 BvR 1421/26 | 2026-10-23 | 12cb155a-34a5-4164-8470-544fe8c9b639 | 7728 | within limit |
| KVRE467142601 | 2 BvR 1788/26 | 2026-10-15 | e1bc2ae4-3e06-4756-b76f-91b668ad457a | 4792 | within limit |
| KVRE467422601 | 1 BvR 2737/26 | 2026-10-23 | f0db3ab9-3663-4064-b315-1b69ba520494 | 981 | within limit |
| KVRE467542601 | 1 BvR 833/26 | 2026-10-15 | b50078e2-578d-45aa-a298-3441ae41099e | 22861 | within limit |
| KVRE467462601 | 1 BvQ 58/26 | 2026-10-29 | 9b1b93fd-e099-410e-b986-3f5e8d0700ee | 576 | within limit |
| KVRE467432601 | 2 BvR 524/24; 2 BvR 1577/23; 2 BvR 1629/23 | 2026-10-08 | 972a7357-b0c3-4779-869f-4e6f05fc5c77 | 69326 | exceeds 40000 |
| KVRE467082601 | 2 BvQ 66/26 | 2026-10-13 | e0bb95ed-67ce-466a-8604-3c660efc5180 | 11939 | within limit |
| KVRE467452601 | 2 BvR 1553/26 | 2026-10-30 | 64aed3b2-0c6c-4ecd-a116-b8c9dc26738e | 6660 | within limit |

Preliminary regex screening of the nine exact normalized bodies found no matches to the checked email, German IBAN, explicit contact, birth-date or address-marker patterns. Three sensitive-context keyword hits in each of KVRE467532601 and KVRE467142601 warrant source-specific review. This is not a comprehensive PII detector or a legal certification. Do not convert screening into an approval. Prefer the shortest straightforward eligible documents for an approved private canary; confirm complete official body and substantive reason rather than relying on character count alone. Review long document input capacity separately; no silent truncation.

## Exceptions
| Doc | Docket | Reason |
|---|---|---|
| KVRE467372601 | 2 BvR 36/26 | short |
| KVRE467112601 | 2 BvR 331/26 | short |
| KVRE467522601 | 2 BvR 2198/26 | order_only |
| KVRE467402601 | 1 BvR 1965/23 - Vz 1/26 | core_identity_conflict |
| KVRE467272601 | 2 BvQ 66/26 (2026-10-21) | order_only |
| KVRE467502601 | 2 BvL 8/26 | short |

All six raw API documents exist; none is an acquisition failure. Retain them as private evidence without invented reasons or padded text. The conflict's existing owner 8288da70-78dd-4725-b146-94e5583575e9 is published and indexed. API ECLI ECLI:DE:BVerfG:2026:rk20261014.1bvr196523 vs website ECLI ECLI:DE:BVerfG:2026:vb20261014.vz000126; both decision dates 2026-10-14; API reports no alternate ECLI or document. Read-only text comparison (NFKC, lower-case, stripped HTML, unique 5-word shingles) yields 2622 shared out of 2710 API and 2831 website shingles, Jaccard 0.89825, API containment 0.96753. High overlap suggests possible identity alias; not conclusive authority. Do not merge, rewrite ECLI or register duplicate.

## Actual next operation and boundary
- The private Core canary still requires an actual private-only source review and evidence-bound approval, and the explicit enable flag. It does not need to wait seven days. Use the existing scoped operator command and approved credential path. Prior authenticated smoke was blocked by the tool safety check, not passed; do not bypass that block.
- The seven fully elapsed scheduled windows and two signed reviewer roles were selected operational safeguards in the earlier implementation, not independently established statutory requirements. Earliest possible observation acceptance is 2026-12-09 06:00 KST, if all seven windows are verified. Reviewer keys and actual approvals are still unconfigured/unissued; no invented reviewers.
- All acquisition/normalization tasks are complete for this batch. Do not initiate another refetch or add implementation scope simply to avoid the outstanding approval boundary. No production Worker deployment or data mutation except the R2 inventory archive in this step.

## Technical metadata admission

The operator instructed continuation to actual Core intake. Distinguish technical registration of public official decision identifiers from source-text/privacy review and release. The existing Cloudflare-IAM operator Workflow now has two narrow commands, `inspect-neuris-metadata-one` and `admit-neuris-metadata-one`, for the explicitly configured nine successful normalize job IDs. Apply requires the exact verified evidenceHash, repeats all lineage and identity checks, and uses the same atomic Core writer and immutable identity ledger. The IAM Workflow instance ID is the technical audit reference. The stored receipt states `decision=admit_metadata`, `scope=private_metadata`, `humanApproval=false`, `piiReviewed=false`, `dataSafetyReviewed=false`, `aiAuthorized=false`, `publicationAuthorized=false`. It does not create a reviewer approval. No source body or summary is written to Core; existing closed_private and publication/AI seals remain unchanged. No new public route, token access, or general canary authorization. The existing bearer-controlled review path is unchanged and disabled. The seven-day observation and independently signed AI/publication approvals still apply to all source-body processing and release. The allowlist grants no authority outside the original nine cases.

Validation: NeuRIS 38/38 and ingest stages 67/67; Worker typecheck, types check, dry-run and diff check passed. Initial test fixture count assertion fixed to compare the existing row set and identify the newly admitted row by its actual receipt. No schema migration required.

### Production result, 2026-12-02 18:23 KST

- Code `926c9b607af25737686936853c4c888653f8de9a`, Ingest Worker version `195898b0-1436-49f6-a41c-dccc81d1bde5` active at 100%. Root unchanged. Preflight recovery bookmarks and baseline counts archived and read-back verified at `operations/worldcons/20261202/neuris-metadata-admission-preflight-2026-12-02T09-17-51-616Z.json`.
- Actual IAM Workflow preview and one-case admission succeeded for 2 BvR 2197/26. Remaining eight exact evidence-bound commands completed; all nine workflow outputs agree with the immutable promotion rows. Concurrent operations incurred 14 identity-epoch retries and eventually all completed. Preserve the guard; prefer sequential admissions for subsequent batches to reduce contention.
- Final production audit archived and read-back verified at `operations/worldcons/20261202/neuris-metadata-admission-2026-12-02T09-23-37-947Z.json`: nine unique ECLIs, nine metadata_only / closed_private records, no raw/cleaned text or summary in Core; all technical receipts explicitly deny human approval, AI and publication authorization. No new downstream stage, publication, AI claim/result or Search/FTS entry. Core 2477 -> 2486; Germany 1449 -> 1458; P3 published 2431 unchanged; Search/FTS 2430 each unchanged; no identity conflicts or pending translations. The 18:21:59 full public/search ID comparison had zero missing, excess or duplicate IDs; 37 legacy-only differences all explained.
- The IAM admission allowlist is limited to the nine completed normalize IDs; replay is idempotent and it cannot admit later candidates. Private-review bearer, AI and publication enable flags remain false. No human or privacy approval is asserted by metadata admission. The separately configured seven-day observation and signed reviewer release requirements remain in force. Actual downstream AI and public release are not yet executed.
