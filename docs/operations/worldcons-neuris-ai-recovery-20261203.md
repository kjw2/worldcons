# WorldCons scheduled NeuRIS AI result recovery — 2026-12-03

## Scope

This change completes the P0-2 recovery path for scheduled NeuRIS AI claims whose final Core result write was interrupted. It preserves existing source, summary, publication and Search checks. It does not authorize a second provider request when the first request's outcome is unknown.

Baseline: 41b934b684c5a09d279cc4d43f17c1c311318747. Before deployment, production has 14 NeuRIS claims, 14 results and 14 releases, with zero claims missing results. This is preventive recovery work; no real missing-result incident is being fabricated.

## Recovery contract

- A scheduled claim seals the source identity, normalized artifact, body/evidence hashes, full source-input hash, request hash and recovery policy.
- Additive Core migration 0023 records the request state. The prepared-to-request_started compare-and-set owns the application-level provider invocation.
- A valid received Gateway completion is first archived in a private, create-only R2 receipt bound to that exact claim and request. A per-attempt nonce stays in Core; the R2 payload contains its commitment and an HMAC verified on every read. A different completion cannot become acceptable on a later delivery merely by recalculating its public digest.
- Current source/claim guards and the current stage lease are checked before committing the recovered summary to Core. The existing stage consumer fencing remains authoritative for downstream transitions.
- If Core storage fails, redelivery reads and validates the archived response and stores the same result without sending another AI request.
- A late response may still be archived after its original stage lease expires. A current valid stage attempt can recover it; the old attempt cannot advance the pipeline. Unknown request outcomes use the existing finite retry budget to check only for a late receipt, without sending a new AI request.
- A prepared request can resume only with its still-valid permit. A response received within the original permit can be recovered after that permit expires.
- A rejected response, unknown transport outcome, changed source input or invalid receipt has an explicit reason. Route/prompt mismatch only rechecks for the original receipt within the finite retry budget and never authorizes a changed request. Legacy consumed claims without recovery evidence are not inferred to be unsent.
- A terminal stage can use the existing audited single-job redrive after a valid late receipt becomes available. Source and publication review criteria remain intact.

The Gateway's existing dynamic route may have its own upstream fallback behavior. The guarantee here is that stage redelivery does not add another application-level AI invocation for the same consumed request. Gateway payload logging remains disabled; an unreceived response is not assumed recoverable from Gateway logs.

## Verification plan

Use the existing local D1 and real stage dispatcher/consumer test harness with a mocked Gateway:

1. Core result insert fails after the response was archived; redelivery recovers the same result and publishes once.
2. Core commits but its acknowledgement is lost; replay converges to the stored result.
3. Concurrent or duplicate deliveries produce one application-level AI invocation.
4. The lease expires during the request; the old worker archives evidence but a new fenced attempt performs the commit.
5. Corrupt, mismatched or replaced receipts and changed source/request identities are rejected.
6. Invalid/empty output and transport uncertainty do not trigger blind retries.
7. Prepared requests, legacy claims, original signed/IAM behavior and migration guards retain their distinct semantics.

Runtime and deployment results will be recorded below after verification.

## Deployment order

1. Validate the targeted NeuRIS suite, Core migration contract and both TypeScript entrypoints.
2. Build the Root Worker and check both Worker deployment artifacts.
3. Apply/verify additive migration 0023 before activating code that reads it.
4. Deploy Root, update the Ingest verifier reference to that exact Root version and code commit, then deploy Ingest.
5. Verify active versions, flags, schema, existing 14 releases and a read-only operator inspection. Keep new production AI execution distinct from local fault-injection evidence.

## Validation and rollout

- Full NeuRIS suite: 67/67 passed, zero failed/cancelled/skipped; 268865.8061 ms. This includes all 20 new recovery cases, existing signed/IAM compatibility, actual Workerd D1 publication and verified Search.
- Final focused recovery run: 20/20 passed; 13007.6643 ms. Faults cover Core result INSERT and archive journal UPDATE, lost commit acknowledgement, first-claim/CAS concurrency, late response with changed route and a new consumer arriving first, source-input drift, and repeated forged-receipt rejection.
- D1 migration-tool suite: 18/18 passed.
- Root and Ingest TypeScript checks passed. A strictly typed optional-title handoff and five optional-error-code assertions were corrected without changing runtime behavior.
- `pnpm build:vinext` and both Worker deployment dry-runs passed. `git diff --check` passed.
- Production migration preflight verified 0002 through 0022; only additive 0023 is pending. No other migration is queued for application.
- Independent final code review found no remaining recovery blocker.

An earlier full-suite attempt was stopped by the work facade's 120-second execution limit; the final 67-test run used a long-running process and completed normally. The successful final run, not the interrupted attempt, is the regression evidence.

## Production rollout and verification

- Runtime code commit: b0a5fa3d3c855917a64a3ab42c1c68eaf7538a24.
- Core migration 0023 applied and verified; exactly one migration applied, zero pending. The attempts table and four guards were confirmed through the production API.
- Root `worldcons`: version `93cb2e85-6d36-4c62-8183-589ae1927d3c`, activated 2026-12-03 14:21:19 KST, 100% traffic.
- Ingest `worldcons-ingest`: version `d8654f7c-a9bc-4c36-89e0-8022c221f1ce`, activated 14:21:50 KST, 100% traffic.
- Ingest `WORLDCONS_E2E_DEPLOYMENT_REF` matches the exact runtime commit and Root version. Existing eight Ingest crons, one-item dispatch limit, 300-second lease, and automatic-processing flags are retained.
- At 14:22 KST, production had 14 claims, 14 results, 14 releases and zero missing results. All 14 releases matched current publication versions, generation heads, verification evidence, verified outboxes and Search document/FTS fingerprints. All verification queries reported zero rows written.
- Recovery journal rows: zero. Existing 14 releases remain IAM releases; no new production scheduled-AI result or real storage-fault recovery is claimed from this rollout.
- Read-only Workflow `neuris-ai-recovery-inspect-20261203` completed at 14:22:40 KST for article `cdca1193-49ee-47d1-a8d6-51181c047016`: published, completed_verified, actual version `d4b082eb-ce07-5839-a47b-1561c7c0d639`, zero legal findings, no automatic summary issue.
- Public connector query `2 BvR 2197/26` returned exactly `germany-neuris-kvre467532601`; fetch returned current/available enrichment with the matching official source.
- At 14:23 KST the archive handoff had 20 successes, one preexisting identity-conflict dead letter and one unregistered handoff out of 22 normalized records. The remaining normalize job `e78de9bc-576e-487a-981e-129da51479c7` is the already-published, verified article inspected above. The existing bounded recovery schedule handles that handoff.

## Remaining observations

P0-2 implementation, tests and production rollout are complete. P1-1 still requires observing a genuinely new scheduled document through publication and public Search; existing IAM releases and owner reuse do not supply that evidence.

The public connector smoke also found that the full identifier query `ECLI:DE:BVerfG:2026:rk20261110.2bvr219726` returned unrelated results without the target in its returned page. The docket query and fetch succeeded. This is recorded as a separate identifier-search follow-up; its cause was not diagnosed in this recovery change.

A permanently unreceived/unarchived response remains outcome_unknown and exhausts the existing retry budget without another application-level provider call. A valid receipt arriving after that budget is exhausted requires the existing audited redrive. Core result storage and Ingest lease completion remain separate database operations guarded by the existing consumer fence.
