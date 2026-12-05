# WorldCons Spain P3-3 batch 2 — production completion

Final E2E verification: 2026-12-05T06:26:49.288Z (2026-12-05 KST).

## Scope and results

- 35 exact HJ decisions already published; correction proposals and source checks prepared in the existing working tree.
- Preflight: 35/35 verified; current Core/publication snapshots matched all 35 targets before execution.
- Focused unit tests: 5 passed, 0 failed, 1 optional remote-corpus test skipped. Root and Ingest type checks, Vinext build, both Worker dry-runs passed.
- Root v165 `386c5c0d-1538-4c66-9587-bb2026b47a70`, Ingest v181 `97dac929-00d9-452b-b256-82632a6fa5fc`, both 100% production. Binding parity: Root 84/84, Ingest 60/60 with only intended verifier deployment reference change. No cron changes.
- Implementation commit `b4e1a6d6dcaa0045cfeea0e09463a0dee452f790`; verifier reference commit `b8a5cb619b484e7b5b3fd0c63b84631f47abd863`.
- All 35 exact-target operator workflows completed; each projected one Search document and one FTS row with verified projection. Workflow IDs use `spain-p3-3-b2-hj{HJ}-20261205`.
- Final independent Core/Search readback: 35/35 published, original archived version retained, original body unchanged, corrected summary changed, current Core matches new publication, prior-version proof matches, riskFlags empty, generation head matches publication, outbox verified, E2E completed_verified, Search guard and evidence fingerprints match, exactly one Search document and FTS row per target; 0 errors.
- Prior 17 corrections plus 35 new corrections: 52/52 current correction-policy generations completed_verified; no new LLM calls or human legal accuracy certification. No main merge or remote push.
- Core/Search country totals unchanged: DE 1464, FR 420, US 138, ES 458 public (ES 478 registered), 2480 public of 2500 registered.

## Exact correction receipts

| HJ | Previous version | New published version | Publication revision | E2E generation |
|---|---|---|---:|---|
| 31392 | 23ac2d35-ac66-533c-a139-45094b7e8015 | ec323c88-2b46-5c9a-a3e7-17375564e743 | 3 | 67c04057f643a7050fe97e99a84cbbd11cdd039af2486fa8db6d2467e5feda27 |
| 32032 | 9364a0f6-f921-5399-a600-029c429858ad | 5e9043dc-aee7-51c3-af1e-b6739680971e | 3 | 8e684d48c33a9bf68c0211da5542f8d20875c3d364f53e0a64bdfccd6e9e7580 |
| 32072 | 298ad769-ea39-5d97-afb7-652ee91da1fb | 37695711-a482-51c3-aa1e-6ab7b84c01aa | 3 | cc3cb2f90b2140f35c7938a44a9658deb4c51b6a01869710b3d3de0745b2ac16 |
| 32020 | f773b68b-f428-57da-a10d-57e1d708c367 | 47880c15-1c8a-5d8e-ae09-04aa499fc0d3 | 3 | 1f24fdffa26fecdf5821315db927aa03aa418787ada193040d7544bd363300fe |
| 31970 | 478646be-8600-5b12-a50b-48aed00f59d5 | c86ba88c-e52d-5ec5-a04f-2d08c050d195 | 4 | 361ed7cb2488a3c554ecc0306ad1c56b158a1f209729ba797b11ae5c077d6397 |
| 31481 | b3d68a73-b3fc-584f-a5d8-1ad29e63086f | 98de31e0-99b2-5fbf-a17e-838156fee591 | 3 | 81dd685de957fde578a1408bc40e4d4e4214a879cbb401297fd4f96c62ca7df3 |
| 31996 | 1b1e17a9-4826-5050-a750-dad05b52a130 | bca86367-f314-52d9-a32e-d5458b1ee2e5 | 3 | bc2a5b90bf34eb668ac01470a805fb8c7c02c72106c3594a383598c9c79966bc |
| 31525 | 59e52f76-6612-5257-a691-9be5e662a1bd | 92667f65-91ab-5e4f-a8de-15e8b077f8ff | 3 | bdea843881a987875028833108036f2c31eefcaef9536e42fe885d291673191f |
| 32049 | 04969140-04cf-54ab-a82a-8f0355795724 | b6a0e194-f204-5856-ae30-cd820f3cba16 | 3 | 0ecc02dd6af2ee8cf9eb90aaa4b72c7f8407dab4afd9287c661598f763d0aa91 |
| 31462 | ff9f1df3-286d-5a93-a046-ddb345c2371c | a8a59523-9f8f-5708-a93b-c6cfd941c980 | 3 | 972066f5e648668500d320400a28d0bceb8a3391fa97ebf483017bb7b0f2d333 |
| 32000 | 790ea6d7-5a2f-5c03-aa83-118b1c18ff01 | 5b42bb50-6fd7-55a5-af75-84b396673f9d | 3 | 44982ea9f190d0679d21038f5582233c6a813c3d91a60909be998e85d7eda4df |
| 31999 | cbdf1c31-73f5-5f90-abbb-40699d7c41b6 | 1b2aa85a-7f04-524c-a343-4285485cbce7 | 3 | 7a77d7e8d8f1ee319024dd3b379f3cf8a16ae0e5335afccfb992e2aa6791114f |
| 32065 | 25ffb7d3-41e5-5e6d-a391-cd7d4d8b539a | 451c7fb8-8ba4-5337-ad94-2499542d8855 | 3 | 56ad6482d31db7ddab7a31dc778a76219d464af16174a776def434ce123ee03f |
| 31998 | 343d4b13-7422-5c8b-a00e-d8ba59762976 | ec591e7b-d661-5013-a3e0-a6541d09df23 | 3 | b41af365de3113f14edec7f64ae6a914b97b7d38234b9bdb40527a4a1620d2f1 |
| 32001 | 91fefd40-1eb2-505f-a809-83b3faeb2286 | 81669456-4c42-51ea-ab60-70da0f1bdaee | 3 | adabafcc5eaa6db110b2d800f0a85e48d4aa386eae9e1a39367a41daa36e6ab9 |
| 31993 | aca990ea-534b-55e2-a669-8a89e5cb32ee | 88d95336-6503-5f4a-a00e-8fa5e6ff6af3 | 3 | 9e1c1d488e711f37e3762fc1ce2d73283c580d182dfd4f979ef49851e127a925 |
| 32066 | b18406d4-a0c1-5438-a364-d514781ca76e | e5047198-bf18-502e-aafa-55328f73f3d5 | 3 | 31770f48b852d8a4da1a7f5694fe6b0ca28c29909821b005010d6def51afa57d |
| 32019 | 949ea3ab-116e-5edf-acf9-26b42181b361 | e973168c-f2da-5dec-afd6-fa1e44ca3dca | 3 | 5a8bd296ff860dc4f50ffb36e2e7707be153fa92f1c9fea21fd8aa716bbdd6f7 |
| 32069 | 2db51a2f-605d-5539-a248-7c7f6c3ae94c | 0d4f8b24-eca7-5ff2-a792-37b4f9b501a1 | 3 | 21b80fc4591695fc3207af7f4143311121574a55e48e6d9d373babf9f0a18f69 |
| 32033 | 2c8d90e0-2b94-56c3-a5c2-661aebd5d774 | 19ff81d2-544c-5f08-a473-51a4bfa2bcf5 | 4 | 55113970c075fd887ae4899ca425eaa503feb35f9983aadabe9de87a431452e9 |
| 32034 | 96d5b237-5c0f-5d69-ad66-85058e6c9c98 | 6ac7abbd-b930-5e73-a35d-3b1d9c7b5c6c | 4 | 830f7294747ffd8586f0d230deeb631a61da589f9540f484e8abf441376ec097 |
| 31427 | d826709d-55b3-5e22-a9d3-73451af373df | 73a81b81-628d-5b49-a991-cc622954409e | 3 | ac3c9975cd785e19db80d6dd93cbec54f2b2c74e0bcae66d9a2ae9121ba4dd11 |
| 31571 | e3bfbd97-0719-5882-a06a-244be9f5805e | 387a5223-6f7d-5a08-a5cc-51bac598994b | 3 | 4a909dbaff68ae9fb232f993f49b39ee63938a71733d96de8a9f2cd868f6b581 |
| 31539 | a637dd2d-eac2-5d1e-aa71-006ca88b8bde | caa22f54-6a44-589c-abf6-6a43e1947410 | 4 | cbc89a485c296c0a728ec4a2d1e34adea47fd17e1a89dcee792d29503574d5b1 |
| 31403 | f39e980e-f00a-5463-a5cd-456de50e36d0 | f3971309-8e9c-5391-a77d-f73b7f40f729 | 3 | f646a741ee400bf912bdd1b53c305322e7b5bf33aea1705d075d8faac37aef01 |
| 31504 | 7f61e645-97ed-5324-a7b7-4eda87892886 | 6b0f1bc2-e750-5818-a6e2-998ac575a433 | 3 | 4ae3d18924dbc6613d96614401aa90a1f4ce8359b07dc6769fea38647e4c7476 |
| 31442 | da67da07-3e34-54e4-af1a-44f5b6d85fda | acc562ca-d280-5802-a8a7-184ef29a6ead | 4 | 16f20e5fc1aff068790b5caa76d76dc3326fb461aa4603b515eb528dec92a90b |
| 32014 | 467ef149-11d8-5571-a17b-c01130d955ec | ef21c712-aaf2-54d0-a551-154a2a426eef | 4 | 11755bdc3aaf132ecb578ff7be781cdbeeda7d5e978142ad2a8abac807444c53 |
| 31801 | 4e6f7fa2-0580-5f97-a34a-140a3e8ab410 | b7511eed-b4a6-5197-add9-6ece86e378e2 | 3 | 8b1104c76ae3b0736553c78077d75fa40b7728130b34508adc05032feb8249da |
| 31964 | 4dea5a8b-efd5-5368-a1ea-ef8a49815d0c | d43c141b-10ed-545c-af33-37ca8020665d | 4 | 1f518ea760e0d2157c0fe1826f64c900d78b640e20aca3c33b62e884a833ace3 |
| 31533 | 5f22b7d7-03e7-568b-a1b7-0e49db1a1d93 | 6df54c18-ded8-51f4-adf3-6a52b2e3fef7 | 4 | e7ca0ee9eb23625f385ab2c4fb1b0876406aa65bff414d77f9c1273957ba76b8 |
| 31965 | 3063a60c-e906-5566-ac92-e9f66effdf1e | 057f6b05-e9b9-5359-aed9-dbc9cfe7fbfb | 4 | 2a9c471ed0a60af92aa25f5ad0f587293fb185b8325ccb1122914cafc4e31567 |
| 31853 | 380cce50-6d05-503c-ac44-cac8ea5c7e2f | 58ddea1d-d375-58a9-ad38-924909a7c793 | 3 | ab65fb32819b6e2b43aa70dd9b8f719f8b690aa4e05ba0c61ddb653c4320e63f |
| 31413 | d9df300d-bbfd-58b8-a7d9-faf0561a2f3d | 752048de-ffdf-5b47-ac8c-b1416c637307 | 4 | acf530bc64a15114a0341a486bc5d5efe07340848784f7ec894399d80b76a126 |
| 32021 | 851ae1c4-3eda-5e00-a76c-009d49a2796d | 73f5d96a-ad2f-5ec1-a4fe-1fa84e1b96dd | 3 | e7bf5e927c2fc95cd24276d67db081566e5b377207a3bb97fb9c3c61d285a6f7 |

## Next work

P3-3 six snapshot-mismatch cases: reconcile official HJ, archived source, current Core summary/body and public version, then make only source-bound verified corrections. Remaining 117 cases require quality review; they are not all confirmed errors.

