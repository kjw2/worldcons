# WorldCons — automatic approval source-length rule removed

- Date: 2026-12-03 (KST).
- User instruction: "원문길이조건자동승인거부조건삭제".
- Runtime commit: `43a5bc5743c7db1413e699700c80c5e096d55985`.
- Ingest version: `e415472d-d29c-437a-901c-543df181a795`, 100%, deployed 22:02:19 KST.
- Live outcome: HJ 32148 received automatic approval, was published, and reached `completed_verified` at 22:06:30 KST.

## Change and scope

Removed only `input.cleanedSourceText.length < 2000` from `recordAutomaticApproval` in `lib/cloudflare/e2e/automatic-approval.ts`. The shared FR/ES path no longer rejects automatic approval solely because of source length. No replacement length threshold or per-article exception was added.

Official source identity, Core/source equality, collection readiness, translation and summary completion, review and private states, risk flags, case-number agreement, artifact lineage and immutable approval evidence remain enforced. Collection-side source-quality rules are unchanged.

The receipt schema and policy identifier remain `worldcons.automatic-approval.v1` and `worldcons.fr-es-staged-approval.v1` to preserve the existing Search contract. The commit, deployment version and execution times in this record distinguish the new implementation from older v1 decisions.

## Verification before deployment

- `pnpm test:e2e-p0-m4`: 31 passed, 0 failed.
- `pnpm m8:typecheck`: passed.
- `pnpm m8:dry-run`: passed.
- New full-path cases cover FR and ES at 500, 1,773, 1,999 and 2,000 characters, through automatic approval, publication and Search verification.
- New short-source rejection cases cover risk flags, invalid summary, private/review/processing state, source-body mismatch, unofficial host, case mismatch and collection rejection.

## Existing failed job reprocessed through the normal operator API

Target: `c8982dbe-f7e8-4dae-934b-047d7378c8ba`, AUTO 55/2026, decision date 2026-09-22.

Official URL: https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/32148

The existing authenticated `POST /api/admin/ingest/dead-letter` operator path returned `redriven / pending` for public-judgment job `a81158b9-29a8-431e-bad2-99aa86a28285`. Its current fence was read immediately before the request. Audit record `48941966-1614-4c9a-857a-f9e9382c983b` preserves the prior `dead_letter`, attempt 1, fence 1 and `e2e.automatic_approval_review_required`.

The existing Spain workflow then followed the original immutable request `p2-es-hj32148-short-auto-20261203` to the next pending stage. Instances `length-gate-es-hj32148-20261203-01`, `-02` and `-03` dispatched public judgment, publish and Search respectively. No direct database status reset or human approval receipt was used.

| Stage | Job | Result |
|---|---|---|
| Public judgment | `a81158b9-29a8-431e-bad2-99aa86a28285` | Succeeded, attempt/fence 2, 22:04:58 KST |
| Publish | `c0499a89-08cd-4f3b-ae34-188185592da6` | Succeeded, attempt 1, 22:05:57 KST |
| Search | `b2a6cd13-3228-45fd-8610-1e26190a11fd` | Succeeded, attempt 1 |
| E2E verifier | Generation below | `completed_verified`, 22:06:30 KST |

Previously completed crawl, normalize and translation jobs remain at attempt 1 with unchanged completion times. Core text/hash/summary/update time are unchanged. Stage attempt counts do not measure AI provider requests.

## Publication and public retrieval evidence

- Core and published version both contain 1,773 characters; source and summary snapshots match.
- Approval mode: `automatic`; receipt schema: `worldcons.automatic-approval.v1`.
- Approval key: `169c2d4222b083eb597aaf43e823d83505fa641714889f03b71de9735f8686e1`.
- Publication: `d8533d67-aa08-4ce3-a090-0a8f73fb86f5`, published at 22:05:54 KST, revision 1.
- Content version: `44266c2b-d7a5-50c7-a6e4-db2c50428d89`, revision 1.
- Generation: `7bc3231b43f06fb70ef63451357dd9f3ef620e724a3d6d60b3d60ebbb45f69d2`, sequence 1.
- Exactly one version, publication, generation, approval, canonical owner, Search document and FTS row.
- P3/v4 heads, expected generation/publication IDs and revisions, receipt hashes, Search document fingerprint and FTS fingerprint all agree.
- Search outbox: `verified`, attempt 1, no error.
- Public search for `AUTO 55/2026` and fetch of the returned target ID confirm official HJ 32148, current Korean summary and all 1,773 source characters. SENTENCIA 55/2026 (HJ 32121) is a separate search result.

Public page: https://worldcons.cclib.workers.dev/articles/spain-es-tribunal-constitucional-undated-auto-55-2026-41e4db

## Replay and unaffected cohort

Workflow `length-gate-es-hj32148-20261203-04` completed at 22:08:28 KST with `created:false`, `enqueued:0`, and terminal succeeded Search. Snapshots at 22:08:25 and 22:09:13 match exactly for Core, all 11 scoped historical jobs, counts, the 24 protected articles and Search guard. No duplicate publication or approval was created.

All 24 pre-existing `official_metadata_requires_review` records match the 21:55:08 KST baseline on ID, status, review state, lifecycle review state, content hash and update time.

Root remains `52566354-b5c9-4a19-9ba0-660c6764fdbf`; the verifier's Root deployment reference and all eight Ingest schedules are unchanged.

## Correction to the earlier approval explanation

The previous P2 follow-up presented authenticated human approval as the only next action. The system already had a working automatic-approval path; the collection-side short-source policy and the old 2,000-character approval condition were inconsistent. The user explicitly authorized removing that condition, and the normal automatic path now completes for this case.

The 21:46–21:48 KST read-only audit of 2,446 current publications found 87 current generations marked automatic: 23 FR staged, 1 ES staged, 48 ES date-only corrections and 15 NeuRIS operator publications. The remaining 2,359 have no current generation and cannot be classified as manual or automatic from that field. Current publication actor labels are legacy backfill/compatibility/system labels, not proof of a human decision.

There is one historical human publication transition for an FR article, and separate legacy US human-review metadata. Therefore neither "all published cases were manually approved" nor "human review never occurred" is supported. Date-only correction and operator-triggered automatic receipts also do not independently prove how every original publication was approved.

This record supersedes the manual-only follow-up in [the P2 recovery record](worldcons-collection-p2-spain-short-auto-20261203.md).
