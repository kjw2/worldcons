# P3-M3 embedding bulk expansion — 2026-12-08 KST

## Batch H final confirmation
- Base HEAD `0bbfc85db5a6169e57d8efe022d4f3b8223cbadc`, clean. Existing deployed Root `54ed10ee-75a3-4ff0-9f2a-85228587f7b0` and Ingest `00964fe0-ab69-42dc-bc3a-3f7830ddd8a2` unchanged.
- All 31 prior pending H targets returned actual matching current-version vectors. `embedding-repair-durable-confirm-20261208-j`, 10:02:15.172Z–10:02:35.550Z, scanned/reused/verified/coreMatched=31, newCalls/submitted/failed/awaitingVisibility=0. Independent D1 join verified 31/31 with exact version/article/content and Core input hashes (215 rows read). Ledger total/verified=91, pending=0. Physical count=1,313.

## Physical gap audit
- Single D1 artifact-ID query (5,129 rows read), Vectorize list pagination 14 pages of 100, distinct listed IDs=1,313, stable totalCount=1,313 during pagination. Current-version artifacts=1,324. Targeted REST get_by_ids confirmed absence of the following 11 IDs even though version-scoped D1 evidence exists. No physical-gap claim based on counts alone. This audit does not verify all existing vector metadata, and was taken while a separate missing-artifact batch ran.
- Targeted D1 query (55 rows read): all 11 summarized and current published, lifecycle attention clear, no repair ledger, older September 2026 provenance. Countries DE=2, ES=2, FR=6, US=1.

| Article ID | Current version |
|---|---|
| fbfe0f53-faf8-4e33-a728-ff71e15f06e3 | cb725079-f116-5a51-ab13-823dbb681d93 |
| fc547ed2-2eba-4c67-a402-6c26e936bd81 | 234c091a-2319-5ce8-ad7b-f653860940f9 |
| fca20c30-2a44-42f6-8093-9da90dc3d953 | 93215a42-c375-550c-ad8b-4dde0e235c89 |
| fd4a7519-154e-4628-810a-6210a1ee799d | 87de6abe-cd7f-5183-a0e4-2404ac0d9c65 |
| fdd5df69-22d8-4e87-806c-84df7fde1f31 | cb75c382-ed8c-5e22-a393-6adc2b14e7fe |
| fe02280e-811d-4a64-9092-e9ab70f13084 | 37434a8d-a1c1-5b58-a550-29d968969538 |
| fe7d3f2b-306a-401c-801d-bb5d954888e9 | 4b49d189-90fe-5726-a22c-90bf9d2a5b5a |
| fe909f29-f697-479d-a7da-2867b71d7a28 | dfd03666-f513-550c-ad78-ab5053ed6a35 |
| fed95479-05c4-4ead-b65d-18737a8c276e | 6268cc63-ecdd-55ea-a19f-c1aad2c79535 |
| ff418b32-7761-4704-a282-bff589fe8636 | 6157b779-7759-5d11-ace3-f17ca53a0796 |
| ff7197be-8c01-4c2a-9123-3665ce9edc75 | ead872b9-8531-5ee4-ace3-a04e908f45c7 |

## Native bounded run K
- Invoke existing `worldcons-async-v1` with genuine operator instance `embedding-backfill-operator-20261208-k`, schemaVersion=1, kind=embedding-backfill, scheduledFor=2026-12-08T10:03:00.000Z, matching idempotencyKey, NO cron trigger. Not a scheduled-heartbeat receipt. Uses existing automatic candidate selection, max 160 and 240s bounded pass. No cron change, no provider bypass, no concurrent generation batch. Started 10:03:40.966Z.
- Completed at 10:07:41.967Z: actual wall time 241.001s, scanned=87, embedded/newCalls/submitted/awaitingVisibility=87, verified=0, failed/skipped=0; stoppedReason=embedding.bounded_runtime, operation deferred, Workflow complete. Readiness published=2,480, missing current artifacts=1,156, raw missing Core=15. Do not treat wall-limit deferral as failure or a scheduled-heartbeat success.

## Exact physical-gap run L and confirmation M
- After K terminal receipt, `embedding-repair-physical-gap-20261208-l` executed the 11 exact IDs above, maxNew=11. 10:08:10.498Z–10:08:39.777Z (29.279s); scanned/embedded/newCalls/submitted/awaitingVisibility=11, verified=0, failed/skipped=0. Existing artifact rows do not prove physical visibility. No concurrent generation or early resubmission.
- At first exact pending readback (98 IDs), one new current-version vector was visible; 97 still unverified. `embedding-repair-confirm-20261208-m`, 10:09:05.817Z–10:09:07.161Z, exact ID `0165a410-5581-466e-bd6e-16806c4590d2`, version `cfa10480-e08e-506c-af93-c8bc54c43d04`; verified/reused/coreMatched=1, newCalls/submitted/failed=0.
- At 10:09:27Z final D1 aggregate (9,334 rows read): 2,480 published, 1,325 current artifacts present, 1,155 missing, ledger verified=92, pending=97, other errors=0. Actual Vectorize count=1,314 and last mutation processed at 10:03:44.324Z (observed 10:09:15Z). This is not a final full parity audit. This checkpoint confirmed 32 records (31 from H, one from K), generated/submitted 98 (K=87, L=11), zero failures and zero duplicate calls during confirmation. Existing raw 15 Core NULL summaries remain distinct.
- Next: no-generation confirmation of all visible pending 97 IDs in bounded groups of <=50 using exact current-version readback; then continue automatic bounded runs without overlapping provider generation. Consider a bounded durable multi-pass recovery/verification coordinator to avoid operator-by-operator repetition, retaining retry deadlines, provider quota and explicit global budgets. Existing P3-M3 search provenance, full parity, Health and D1 read optimization acceptance remain open. No new implementation or deploy, no push/merge, no Preview.
