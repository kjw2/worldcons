# NeuRIS downstream operation checkpoint — 2026-12-02

**Current policy:** the operator explicitly removed the seven-day observation requirement and the two-distinct-reviewer requirement on 2026-12-02. All earlier checkpoints describing them are historical, not active instructions. Use the v2 procedure below. Do not reintroduce either gate without explicit operator instruction.

The subsequent operator instruction to continue private AI processing authorizes only the nine already admitted official-source cases. The existing account-IAM operator Workflow now supports `inspect-neuris-ai-one` and `summarize-neuris-ai-one`; Root and Ingest both enforce the exact normalize-job allowlist. The apply command requires articleId, normalizeJobId, evidenceHash, bodySha256, and a truthful source-specific review note. It repeats the original source lineage and direct-identifier screening before the existing one-use AI claim. The IAM instance is the authorization reference, not a human signature or an attestation of comprehensive privacy/legal review. The immutable audit explicitly records humanApproval=false and publicationAuthorized=false. The ordinary signed HTTP path is unchanged; no bearer secret is extracted or disclosed. All results remain in the private AI-result ledger; no IAM publication operation exists. No new waiting period or reviewer appointment is introduced.

The existing primary acquisition schedule and dispatch limit were preserved. No raw API refetch was added to normalization.

## Deployed
- Root worker: 266d1411-447c-4a1e-8b22-a6f6bee0de51; code 7be14057779b6dd3cc9d6a472e8e002d260ae5cb.
- Ingest worker: 0f9a29b7-1dba-476d-a3e5-436763e5a3ac; code 5bf8bac6becb1c517e217e4b6f2d6846f7e53a9c.
- Previous versions for rollback: root 0c862da7-bbb4-4935-999f-69feb44b735d, ingest 65fe81c1-5e94-497d-bc98-040e40517aa8.
- Private normalize lane registers archived and new receipts using the existing normalize queue, checks the immutable discovery/receipt/raw chain and fresh Core identity, and writes content-addressed private R2 artifacts.
- Eight observed decision type labels are recognized: Urteil, Beschluss, Einstweilige Anordnung, Ablehnung einstweilige Anordnung, Kammerbeschluss, Gegenstandswertfestsetzung im verfassungsgerichtlichen Verfahren, Beschwerdekammerbeschluss, Nichtannahmebeschluss. Unknown types and insufficient substantive text remain under review.
- Watchdog and health use staged source ownership and narrowly verified daily-slot recovery; Spain metadata-only successful normalize does not enqueue translation.

## Verification
Focused regression 56/56 passed after the D1 predicate fix; additional targeted normalization tests 14/14 passed after the subtype change (overlapping suites). Worker typecheck, root build and deployment checks passed. The PostgreSQL-only test was skipped in the earlier agent verification.

Production readback 2026-12-02T00:25:15Z:
- Normalize job e78de9bc-576e-487a-981e-129da51479c7 succeeded on attempt 1 at 2026-12-02T00:24:43.687Z.
- 2 BvR 2197/26, ECLI:DE:BVerfG:2026:rk20261110.2bvr219726; 10,738 characters, no review reasons, state held_for_approval, collectionPublishable=false.
- Result: stages/private-neuris/bverfg-neuris-normalize-private-v1/d7769d5b3987688462c739c134f517cc730a74ae8853e375812f94b0e08e801e.json
- Core total 2477, Germany 1449, API-origin Germany 0. No public Core mutation or AI dispatch from this lane.
- Corrected read-only source observation query returned DE22/FR8/ES71/US0. First scheduled watchdog run after deployment was not yet observed at checkpoint.

## Private Core canary

`bverfg-neuris-core-private-v1` is the private ownership policy. It verifies the successful normalize job, original successful crawl, pinned discovery candidate, fenced snapshot, complete raw API inventory and acquisition receipt from existing private storage. It checks the BVerfG court, official API URL, ECLI, decision date, full docket set, document type and official body digest. The ECLI must encode one of the verified dockets. Short, order-only, missing, unknown or conflicting evidence is ineligible. The command reports `held_for_approval`, `existing_owner`, `conflict` or `promoted_private`; archive corruption returns an integrity error.

The Core 0017 migration uses a German identity revision fence and an atomic Core insert plus approval audit. Both native website writes and historical Case Catalog writes advance the fence. Afterwards, D1 rejects website and Case Catalog writes that would duplicate a NeuRIS owner or introduce a divergent or missing ECLI for one of its same-date dockets. Older verified official URLs can establish an ECLI. Existing German rows and published versions keep their owners. The same docket on another date remains eligible as a distinct decision.

### Controller sequence

1. Review the local verification results, then apply the pending Core migration with `pnpm d1:migrate --database=worldcons_core --apply`. Confirm `0017_bverfg_neuris_private_ownership.sql` is applied and verified. Apply the migration before deploying the canary so every writer is already guarded when an API owner first commits.
2. Deploy the ingest Worker with `pnpm exec wrangler deploy --config workers/async-pipeline/wrangler.jsonc`. Keep its dedicated `WORLDCONS_CANARY_TOKEN` available to the operator and leave `WORLDCONS_BVERFG_NEURIS_PRIVATE_CORE_ENABLED` unset or `false` for evidence inspection. The root Worker needs no deployment for this phase. Keep existing discovery, scheduling, source ownership and FR/ES release settings.
3. Inspect the archived canary using the command below. Compare the response with the successful normalize job, and review the official body from its private `normalizedRef`. The checkpoint canary is KVRE467532601, 2 BvR 2197/26. Its recorded body SHA-256 is `2d48e59eecc72652f991d46f24abcf04e4cfcbe215c4241c0f080affee287734`. An existing owner needs no action. Stop and investigate `conflict` or an integrity error.
4. For a `held_for_approval` candidate, an authorized reviewer records a private-only PII and data-safety decision and prepares the approval JSON described below. Redeploy the ingest configuration with `--var WORLDCONS_BVERFG_NEURIS_PRIVATE_CORE_ENABLED:true` appended to the deploy command, then pass the approval file as the third command argument. A successful replay reports the same Core article ID. Return the flag to `false` after the canary.
5. Read back the matching `bverfg_neuris_promotions_v1` audit by `normalize_job_id`. Verify its evidence hash and Core ID, `metadata_only` status, `closed_private` review, `collection_publishable=0` and NULL `cleaned_text`. Verify zero rows for that ID in `article_publications_p3` and `case_catalog_publications_v1`, and zero downstream jobs in ingest. Repeating inspection is read-only.

```powershell
pnpm exec tsx scripts/promote-bverfg-neuris.ts $env:WORLDCONS_INGEST_ORIGIN e78de9bc-576e-487a-981e-129da51479c7
pnpm exec tsx scripts/promote-bverfg-neuris.ts $env:WORLDCONS_INGEST_ORIGIN e78de9bc-576e-487a-981e-129da51479c7 $env:WORLDCONS_NEURIS_APPROVAL_FILE
```

The approval file requires `policy: "bverfg-neuris-core-private-v1"`, `scope: "private_core"`, `decision: "approve"`, and the exact `evidenceHash` returned by inspection. The reviewer supplies `operatorId`, `reviewRef`, `reason`, `reviewedAt` and `expiresAt` as strings and attests `piiReviewed: true` and `dataSafetyReviewed: true` only after reviewing the source. Use UTC ISO timestamps. Keep personal information and case text out of the approval record. The inspection response carries the source identity and archive references. Approval expiry prevents a new write.

If activation causes a problem, disable the private Core flag and, if necessary, restore the prior ingest Worker version listed in the checkpoint. Keep migration 0017 and any ownership and audit rows in place so a rollback still protects an admitted private owner from the website and historical writers. The migration is additive and replayable. The raw and normalized source evidence remain private.

### Release limitation

The seven-day observation gate still applies to automated AI processing and publication, and to retirement of the existing website lane. The existing German legacy AI eligibility requires public-collection eligibility, and the protected staged automatic policy covers FR/ES. NeuRIS therefore stops at receipt-bound private Core ownership and registers no translate, public-judgment, publish or search job. Releasing an API owner requires the per-article restricted translation/summary handoff through the existing AI gateway, followed by a separate, explicit approval tied to the exact public version and the normal publication and search lineage. The private approval and its enable flag carry no authority for those steps.

## Private ownership production preflight (2026-12-02)

- Existing first-run recovery predates the explicit api-window marker. Accept only its exact archived recovery job, manifest reference and source version; the complete raw page inventory and candidate/receipt/detail hashes are still verified by the same parser. No migration of old artifacts or new source fetch.
- Preserve the latest content hash on a stale normalize success without registering downstream work. E2E M5 rerun 69/69, NeuRIS 35/35, ingest stages 67/67, Worker typecheck and dry-run passed. Prior native crawler 43/43, E2E M4 29/29, US privacy 44/44, canary 49/49 passed.
- Recovery bookmark archive read-back verified: `operations/worldcons/20261202/neuris-private-core-preflight-2026-12-02T02-17-38-331Z.json`. Core migration 0017 applied and schema verified; existing rows and publications unchanged. Prior Worker version 0f9a29b7-1dba-476d-a3e5-436763e5a3ac is the code rollback point.
- Live read-only inspection of job e78de9bc-576e-487a-981e-129da51479c7 using the normal Wrangler authenticated session and actual R2 bytes succeeded: held_for_approval, no inventory conflicts, exact ECLI/docket and body evidence, no existing Core owner. No approval or Core row written. Explicit default private Core enable=false; the operator CLI permits only the approved production origin or local test origins.

- Ingest production version `14b33ba3-fab3-4d99-bc11-b29fd61e6020` (code `54673994f2eae27e08aec5de30e0518a10f11042`) is active at 100%. Health HTTP 200; unauthenticated POST to the existing stage-canary route HTTP 401. Existing scheduler/ownership settings and dispatch limit 1 preserved. `WORLDCONS_CANARY_TOKEN` is not configured in the deployed Worker; no new secret was created or existing auth altered. The real read-only inspection used Wrangler D1/R2, not this unavailable authenticated HTTP path.
- 11:26 KST readback: 17/22 crawls succeeded, 5 pending, 9 private normalizations succeeded (4 held_for_approval, 5 existing_owner), 8 pending. All 18 physical queues empty. Core 2,477, German 1,449, P3 published 2,431, Search/FTS 2,430 each, translation pending 0. New ownership ledger rows 0; no production private promotion, AI invocation, or publication was authorized or performed. Embedding-backfill 10:30, analytics-retention 11:00 and latest watchdog/admin heartbeats succeeded.
- Current work is a partial downstream implementation: atomic ownership and private metadata admission are implemented, deployed and inspected; a real approval-bound Core promotion remains unexecuted, and the restricted per-article AI and exact-version publication handoff is not yet implemented. Keep the current disabled release boundary; do not treat tests, a successful inspection, or the seven-day observation alone as approval.

## Restricted AI and publication handoff

Use the Core article UUID from a successful private ownership promotion. The downstream command revalidates the promotion, the successful normalize job, the archived discovery and acquisition chain, and the exact normalized R2 bytes before using any approval. The ordinary German website collection, public host policy and scheduled AI lanes continue to use their existing rules.

Current policy (explicit operator instruction, 2026-12-02): no seven-day observation delay and no requirement for two different reviewers. Earlier checkpoints describing those gates are historical and superseded. Per-article lineage, archive integrity, distinct AI/publication authorization events and exact-version checks remain. Inspection reports `observationRequired: false`; no observation hash is required in a review.

The controller applies Core migrations 0018 and 0019 before enabling this code. The existing authenticated ingest canary route relays a single article request through the root Ops service binding. Provision the same dedicated `WORLDCONS_NEURIS_OPERATOR_TOKEN` on both Workers through the existing secret management workflow; this credential authorizes only NeuRIS operations, never generic canary actions. The original generic canary credential remains independent and disabled when absent. A valid operator credential does not authorize AI or publication.

Configure the following on the root Worker:

- One authorized operator may use `WORLDCONS_NEURIS_REVIEWER` with JSON containing `id` and a P-256 public `publicKey` JWK. Either existing scope-specific reviewer setting alone is also sufficient; both are not required. The same operator and key may sign both actions.
- `WORLDCONS_NEURIS_AI_ENABLED=true` and `WORLDCONS_NEURIS_PUBLIC_ENABLED=true` independently enable their respective write operations. Both default to disabled. The AI operation requires the existing G1 Workers AI Gateway binding and sends one request with payload logging and caching disabled.

Run these commands from an authorized operator terminal:

```powershell
pnpm exec tsx scripts/neuris-downstream.ts inspect $env:WORLDCONS_INGEST_ORIGIN $env:WORLDCONS_NEURIS_ARTICLE_ID
pnpm exec tsx scripts/neuris-downstream.ts ai $env:WORLDCONS_INGEST_ORIGIN $env:WORLDCONS_NEURIS_ARTICLE_ID $env:WORLDCONS_NEURIS_AI_REVIEW_FILE
pnpm exec tsx scripts/neuris-downstream.ts inspect $env:WORLDCONS_INGEST_ORIGIN $env:WORLDCONS_NEURIS_ARTICLE_ID
pnpm exec tsx scripts/neuris-downstream.ts publish $env:WORLDCONS_INGEST_ORIGIN $env:WORLDCONS_NEURIS_ARTICLE_ID $env:WORLDCONS_NEURIS_PUBLIC_REVIEW_FILE
pnpm exec tsx scripts/neuris-downstream.ts inspect $env:WORLDCONS_INGEST_ORIGIN $env:WORLDCONS_NEURIS_ARTICLE_ID
```

The operator CLI accepts the approved ingest Worker origin and loopback for local testing. Treat the inspection response as private because it includes the summary after AI processing. The reviewer reads the official source body at the private `normalizedRef`. The source text is not sent to the operator terminal by the command.

Each reviewer supplies a JSON envelope with `review` and `signature`. The signature is the lowercase hex encoding of the 64-byte P-256 ECDSA IEEE P1363 signature over UTF-8 `canonicalJson(review)`, using SHA-256. The repository canonicalizer sorts object keys recursively and writes compact JSON. The operator's bearer authenticates the request. The reviewer's signature authorizes the specific action.

Both signed reviews require the following fields:

- `policy` equal to `bverfg-neuris-restricted-downstream-v2`, `scope` equal to `ai` or `publish`, and `decision` equal to `approve`.
- The exact `articleId`, `normalizeJobId`, `evidenceHash`, `bodySha256` and `normalizedRef` from inspection.
- `reviewerId`, an opaque `reviewRef`, a concise `note`, and UTC `reviewedAt` and `expiresAt`. Expiry must be within 24 hours of review. Keep case text and personal information out of the review record.
- Explicitly attest `piiReviewed` and `dataSafetyReviewed` by setting each to `true` after review.

The AI reviewer also attests `gatewayProcessingAllowed: true`. The publication reviewer signs the exact `summaryHash` and `approvalSnapshotHash` from the new inspection and attests `redistributionAllowed`, `legalAccuracyReviewed` and `riskFlagsReviewed`. The publication note should record the disposition of any risk flags. The deterministic legal evidence audit must pass.

The AI permit is consumed before the Gateway call. On `ai_permit_consumed` or `neuris.ai_attempt_unconfirmed`, use inspection to look for a committed result. A replay cannot issue another Gateway call, including when the Worker cannot establish whether the first call completed. The article stays private until separately approved for publication.

Publication atomically records the human approval, exact P3 version, publication, generation and Search repair outbox entry. The existing Search consumer and public API verifier complete the generation. Check `searchState` for `completed_verified`. The P3 transaction commits before the asynchronous verification. The public provider accepts the NeuRIS URL only through the matching current human-approved release. To stop new writes, disable the corresponding root flag. An existing release can use the normal E2E withdrawal authority. Restoring it requires a new release mechanism and authorization.

Controller verification: NeuRIS 37/37, E2E M5 69/69, ingest stages 67/67, provider Search 21/21, D1 migrations 18/18. Gateway config test failed only on the old comment in strict-JSON parsing; removed that comment and preserved the G1-G4 bindings (4/4). Added scoped NeuRIS bearer and explicitly disabled root AI/publication flags; targeted private promotion and restricted release Workerd tests 2/2 passed, including denial of a generic canary action with the NeuRIS credential. Root/ingest typechecks and generated type checks passed. Local Gateway was mocked, not a live provider call.

### Production deployment checkpoint, 2026-12-02 13:30 KST

- Preflight archive read-back verified: `operations/worldcons/20261202/neuris-restricted-release-preflight-2026-12-02T04-24-41-939Z.json`. Core, Ingest and Search D1 recovery bookmarks preserved. Applied only pending migration 0018, verified all required tables and replacement seals. Root build, both deployment dry-runs, and diff check passed.
- Code checkpoint `d731899e2df1e4be958a844b430d7bfe99b3fe5d`; Root version `1f3e6578-5577-4e72-9852-b3ff176258b6` and Ingest version `832c64fd-1c01-4ecf-9e93-d2f4d36020c1` active at 100%. Ingest verifier reference updated in `00fd5bf3f2ceb6b5b5abf2efbf8b694107cfc5ba`. Existing source ownership, cron and dispatch limit unchanged.
- Provisioned a newly generated dedicated `WORLDCONS_NEURIS_OPERATOR_TOKEN` in both Workers; the new local credential is encrypted with current-user Windows DPAPI under LocalAppData/WorldCons/neuris-operator.dpapi. Generic canary token remains absent. No preexisting credential read or changed. Secret values never printed or committed. Authenticated smoke was blocked by tool safety checks before execution; do not bypass or claim it passed. Local scoped authentication tests passed, both live health endpoints succeeded, unauthenticated stage-canary POST returned 401.
- At 13:30 KST: acquisition 22/22, normalize 18 successful / 4 pending; 7 held_for_approval, 6 existing_owner, 5 needs_review. Core 2477, German 1449, P3 published 2431, Search/FTS 2430 each, pending translation 0, all 18 physical queues empty. No NeuRIS promotion, AI claim, AI result, or public release row. 13:30 admin and watchdog heartbeats success.
- Private Core, AI and public enable flags remain false. Distinct signed reviewer roles and their public keys are not provisioned; actual approval decisions and seven completed observation windows are not yet available. Do not equate deployed implementation and local E2E fixture with actual production release. Existing 7-day observation and real approval gates preserved. Rollback references before migration/deploy: Root 266d1411-447c-4a1e-8b22-a6f6bee0de51, Ingest 14b33ba3-fab3-4d99-bc11-b29fd61e6020. Do not drop ownership/approval audit data. If required, disable the new scoped credential and release flags; preserve the additive protection schema.

### Full-source AI preparation, 2026-12-02 18:35 KST

- All nine metadata-only Core admissions are present. The original generic prompt used a 40,000-character slice. The NeuRIS-specific full-source prompt now accepts at most 80,000 UTF-16 code units and 240,000 UTF-8 bytes, rejects over-limit input without truncating or consuming an AI permit, and leaves the legacy prompt unchanged. The existing G1 Gateway route `gemini-flash-fallback` is retained; actual provider context-window acceptance is not yet proven.
- Real archived normalized body KVRE467432601, 69,326 code units / 70,239 bytes: downloaded through the normal authenticated R2 session, verified content-addressed artifact SHA-256 and body SHA-256, generated full prompt and verified extracted source equals the complete body and its original hash. Prompt size 71,770 bytes. No provider request was made. All nine bodies (135,601 code units, 137,435 bytes total) satisfy the new limits.
- Targeted full-source and signed E2E tests 2/2 passed; Gateway and summary regressions 24/24 passed. Root/Ingest typechecks, Root build, both deploy dry-runs, and diff check passed.
- Readiness inventory (all nine actual Core IDs, exact source references, hashes, input sizes, unsigned review inputs) saved and read-back verified at `operations/worldcons/20261202/neuris-ai-review-readiness-2026-12-02T09-35-45-044Z.json`. No actual reviewer attestation, signature, or observation hash was issued.
- Both reviewer public keys remain unconfigured and both release flags remain false. Earliest possible seven elapsed windows: 2026-12-09 06:00 KST, contingent on successful verification. These are prior operator-policy safeguards, not independent statutory requirements. No AI claim/result/release created. The remaining decision is real reviewer/observation approval under the existing policy, or explicit authorization to revise that policy; do not manufacture human approvals.

### Independent continuation verification, 2026-12-02 evening KST

- Verified the actual dedicated checkout at `6895329134bf03f36293000705ef7f5a1bd042c2`, rather than the older unrelated dirty base checkout. Fresh `pnpm test:bverfg-neuris` 39/39 and `pnpm test:ingest-stages` 67/67 passed; zero failures/skips. The full-source test, signed release E2E and seven-window observation guard passed locally. This is not a production Gateway invocation.
- Independent Cloudflare API readback: Root `785ac463-9843-454d-b8b7-d29ffd5d9813` and Ingest `d3526e46-0ae6-4f6b-bd46-5ab6c38d8643` active at 100%. Core 2486, Germany 1458, NeuRIS promotions 9 and private metadata seals 9, P3 published 2431, Search/FTS 2430 each, NeuRIS Search documents 0. AI claims, results and release rows all 0. Live AI/public flags false; neither reviewer binding is present.
- The first scheduled discovery and its recovery both show succeeded in Ingest D1, but the first full observation window has not elapsed. No source re-fetch, AI call, data mutation, approval, policy relaxation or deployment was performed in this verification. The remaining blockers are the existing observation/reviewer policy and actual provider acceptance; the nine-document input preparation and local regression gate are complete.

### Operator-directed policy revision, 2026-12-02 20:01 KST

- Removed the timed observation gate and distinct-reviewer requirement from the runtime. One authorized operator can sign two separate exact-evidence-bound actions. No observation hash or daily-slot expiration fence is required. Approval expiry, source/identity integrity, private seals, one-use AI claims and exact-version publication checks remain.
- Core migration 0019 replaces only the release guard's distinct-reviewer condition. The replacement was installed before dropping the old trigger; existing tables and audit rows were preserved. The legacy observation JSON field is retained for schema compatibility and records `required:false` for new v2 events.
- NeuRIS 38/38, D1 migration 18/18, ingest stages 67/67, Root and Ingest typechecks passed. Same-day single-reviewer AI/publication/Search integration passed with a mocked Gateway. Vinext build and generated-config Wrangler dry-run passed (raw source config dry-run is not a valid Vinext deployment path); Ingest dry-run passed.
- Production 0019 applied and verified, Root version `8bef807a-9c10-4d9c-8dac-4178e55b68ad` active at 100%. Cloudflare API confirms only release guard v2 remains; Core 2486, Germany 1458, promotions 9, published 2431, Search/FTS 2430 each, AI claims/results/releases 0. AI and public enable flags unchanged (false). No production AI request, publication, or review attestation was issued in this policy revision.

### Production private AI completion, 2026-12-02 21:07 KST

- Operator-directed execution authorized the nine existing NeuRIS private cases only. Account IAM workflow invocation provides the operator evidence; no human review signature was synthesized. Full archived source hashes verified, direct-identifier screening and source sampling performed; this is not comprehensive privacy or legal certification.
- Scoped IAM AI/inspection implementation `e7c5881177b4621fe1f801fea2aee31ab83709aa`; response normalization and one audited recovery implementation `0e475e2f17ccc362c7bbc87af09f5c734f91ca34`. Migration 0020 applied. Root deployment `dfb1c09a-b93c-4580-8cda-f7aa52458625`, Ingest `71b8ed68-3843-453f-94e5-56b0bf31c834`. NeuRIS 40/40 and Ingest 67/67 tests passed before recovery fix; recovery-focused 3/3 and D1 migration 18/18 passed afterward, with typecheck/build/dry runs successful.
- First workflow `neuris-ai-v2-63fe6fb5-20261202` received HTTP 200 (Gateway log `01a2369c-b3a2-7574-a971-4342fe2e0532`) but no stored summary. Exact internal failure cause was not established. Added normalization and classified errors, preserved the original claim, and recovered once using the terminal failure and exact log ID. All eight other cases succeeded without recovery.
- Final D1 readback: nine claims, one recovery, nine private summaries, zero releases. All nine actual models `gemini-3.5-flash-lite`; ten Gateway calls including recovery, all HTTP 200, payload logging disabled and uncached. Long source 69326 UTF-16 code units / 70239 bytes was within the full-source limits and processed with 19055 input / 1978 output tokens. Output is Korean title and structured summary, not a full translation of the entire decision.
- Nine read-only inspection workflows completed successfully: all states `summarized_private`, summary hashes verified, full-source mode within limits, automated legal finding count zero for every case. Automated checks are not human legal approval.
- Core 2486, Germany 1458, nine sealed metadata-only Core records, published 2431, Search/FTS 2430 each; zero NeuRIS releases/index entries. AI enabled for the exact nine-item allowlist; publication remains disabled. No new observation-period or distinct-reviewer condition. No public release was performed in this phase.

### Production publication and Search completion, 2026-12-02 21:39 KST

- Supersedes the earlier private-only checkpoint and human-signed-only release restriction for the exact nine authorized normalized jobs. The scoped account-IAM workflow now accepts `publish-neuris-one` with the source identity, evidence and body hashes, original private summary hash, editorial summary, and source-review note. Policy `worldcons.neuris-operator-publication.v1` records system/operator-directed approval, not a human legal attestation. Existing signed-human release remains supported. No observation interval or distinct-reviewer requirement was reintroduced.
- Migration 0021 applied and verified; publication/creation guards preserve exact-version and source-evidence bindings. Code commit `8b44eeb5f571fa66dd21d38ca4da9db8dc47ffa3`; Root deployment `4d759abb-213e-4d0f-9e8f-b5e13f0e6c77`; Ingest deployment `78f461cf-6a72-4068-acba-2959990d0855`; verifier references that Root code/deployment. Root public flag enabled for the exact nine-job allowlist. Existing private AI results retained unchanged; no additional Gateway requests were needed for editorial publication.
- Source-grounded editorial summaries correct unsupported chamber attribution and distinguish procedural nonacceptance, dismissal and interim relief from a merits judgment. Unnecessary identifying details were omitted from summaries. Direct identifier screening and automated legal checks are not comprehensive privacy/legal certification or human review. Source archive and private AI hashes remain intact.
- Targeted signed and IAM real Workerd D1/Search integration tests passed individually; parser/private IAM tests and D1 migration tests 18/18 passed. Both typechecks, Root build, both deploy dry-runs and whitespace-aware diff check passed. Initial combined integration run exceeded the command timeout; the two integration tests were verified separately. A full regression suite was not rerun for this milestone.
- All nine actual IAM publication workflows reached `complete` with `published` output. Core readback: 9 distinct releases, 9 matching published P3 versions, 9 system actors, 9 retained private AI results, 2486 total Core articles and 2440 published P3 records (baseline 2431). Search documents and FTS each 2439 (baseline 2430); nine distinct NeuRIS documents and nine distinct FTS rows, no duplicate NeuRIS FTS rows. All nine generation, repair and verification states reached completed/verified with no last-error codes; final verification 2026-12-02T12:38:58.338Z. The verifier checks exact public article identity, approved summary, body prefix, case-number search membership and document/FTS fingerprints via the production Root provider service binding.
- Completed cohort: 1 BvQ 58/26; 1 BvR 2737/26; 1 BvR 833/26; 2 BvQ 66/26; 2 BvR 1421/26; 2 BvR 1553/26; 2 BvR 1788/26; 2 BvR 2197/26; 2 BvR 524/24 et al. Remaining scope: six separately reviewed acquisition exceptions and generalized scheduled processing for subsequent new NeuRIS records have not been completed/verified by this nine-item release. No remote Git push was performed.
