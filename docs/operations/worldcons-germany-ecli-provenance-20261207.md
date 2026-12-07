# German decision ECLI discrepancies

The six-case production policy `worldcons.bverfg-footer-provenance-correction.v1` is prepared for controller rollout. Fresh court HTML matches the production German text from the court heading through the citation footer for all six decisions after NFC and whitespace normalization. All six HTML footers still print the discrepancies recorded in the December 6 diagnostics. The court PDF for the joined July cases independently prints the full ECLI. The other five court PDFs identify the decisions by header, docket and announced date and carry no ECLI. Those five URL-derived candidates remain unverified.

The [fixed manifest](../../lib/ingest/germany-ecli-correction-targets.json) pins base commit `a28880d789487df969818b30200408dcd6df3424`, the [priority diagnostics](worldcons-germany-priority-diagnostics-20261206.md) hash, all six current snapshots, both historical versions per case, the Korean summary decisions, and the source byte receipts.

Manifest SHA-256 is `d0827f916e263bccee811d0de9f8020c5dd58be0b212252e97def65bf01b2b1e`.

## Individual decisions

In the identifier columns, each suffix follows `ECLI:DE:BVerfG:2024:`. The complete printed and candidate values appear in the manifest. The order and full numbered reasons, including signatures, were compared in every case.

| Court heading and date | Printed HTML footer suffix, archived and fresh | URL-derived candidate suffix | Official identity decision |
| --- | --- | --- | --- |
| 2 BvR 79/21 and 2 BvR 1766/21, July 23 | `rk20240723.2bvr0079` | `rk20240723.2bvr007921` | The PDF prints the full candidate on p. 4 and cites both dockets. The HTML citation names 2 BvR 79/21 alone. Publish the PDF-confirmed ECLI and both verified dockets, with 2 BvR 79/21 as primary. [Court HTML](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2024/07/rk20240723_2bvr007921.html) · [Court PDF](https://www.bundesverfassungsgericht.de/SharedDocs/Downloads/DE/2024/07/rk20240723_2bvr007921.pdf?__blob=publicationFile&v=1) |
| 2 BvR 823/24, September 18 | `rk20240918.2bvl082324` | `rk20240918.2bvr082324` | The HTML footer prints BvL, while the court heading, citation and PDF identify a BvR case. Record the discrepancy and leave the authoritative ECLI empty. [Court HTML](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2024/09/rk20240918_2bvr082324.html) · [Court PDF](https://www.bundesverfassungsgericht.de/SharedDocs/Downloads/DE/2024/09/rk20240918_2bvr082324.pdf?__blob=publicationFile&v=3) |
| 2 BvL 19/23, September 27 | `ls20240927.2bvl001924` | `ls20240927.2bvl001923` | The docket year is /23 in both formats. Record the discrepancy and leave the authoritative ECLI empty. [Court HTML](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2024/09/ls20240927_2bvl001923.html) · [Court PDF](https://www.bundesverfassungsgericht.de/SharedDocs/Downloads/DE/2024/09/ls20240927_2bvl001923.pdf?__blob=publicationFile&v=2) |
| 2 BvC 48/23, November 13 | `cs20240927.2bvc004323` | `cs20241113.2bvc004823` | The printed footer points to a different date and docket. Both formats identify the November 13 decision in 2 BvC 48/23, concerning Bundestag decision WP 46/21. Record the discrepancy and leave the authoritative ECLI empty. [Court HTML](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2024/11/cs20241113_2bvc004823.html) · [Court PDF](https://www.bundesverfassungsgericht.de/SharedDocs/Downloads/DE/2024/11/cs20241113_2bvc004823.pdf?__blob=publicationFile&v=2) |
| 1 BvR 1710/24, October 15 | `rk20241015.2bvr171024` | `rk20241015.1bvr171024` | Both formats identify the First Senate’s Second Chamber and docket 1 BvR 1710/24. Record the discrepancy and leave the authoritative ECLI empty. [Court HTML](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2024/10/rk20241015_1bvr171024.html) · [Court PDF](https://www.bundesverfassungsgericht.de/SharedDocs/Downloads/DE/2024/10/rk20241015_1bvr171024.pdf?__blob=publicationFile&v=1) |
| 2 BvL 13/23, September 27 | `ls20240927.2bvl0001323` | `ls20240927.2bvl001323` | The HTML footer has an extra zero. Both formats identify the same May 10 referral. Record the discrepancy and leave the authoritative ECLI empty. [Court HTML](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2024/09/ls20240927_2bvl001323.html) · [Court PDF](https://www.bundesverfassungsgericht.de/SharedDocs/Downloads/DE/2024/09/ls20240927_2bvl001323.pdf?__blob=publicationFile&v=2) |

- **2 BvR 79/21 and 2 BvR 1766/21.** Both orders and all eight reasons match. The revised summary records joinder for a joint decision and non-admission (심리 불수리) of both constitutional complaints. It identifies the objection for violation of the right to be heard and the separate admissibility defect in challenging the order disposing of that objection.
- **2 BvR 823/24.** All three orders and seven reasons match. The revised summary distinguishes inadmissibility of the judicial recusals (각하), denial of legal aid (기각) and non-admission of the constitutional complaint (심리 불수리). It identifies the two challenged judges and the distinct reasons for inadmissibility.
- **2 BvL 19/23.** The termination order and sole reason match. The revised summary identifies the referring Amtsgericht München and its July 28 order. It states that withdrawal of the referral ended the proceedings without a ruling on the constitutionality of the criminal statute.
- **2 BvC 48/23.** The rejection order and sole reason match. The title and disposition are retained. The revised summary removes speculation about the legal basis set out in the reporting judge’s June 14 letter. The published reasons refer to the letter and omit further reasoning under § 24 sentence 2 BVerfGG.
- **1 BvR 1710/24.** Both orders and all seventeen reasons match. The revised summary records non-admission (심리 불수리) and that the interim request became moot. It distinguishes the lower court’s assessment of delay from the Constitutional Court’s finding that the complaint did not adequately substantiate a possible violation. One existing article-tag link changes from `헌법소원 각하` to `헌법소원 불수리`.
- **2 BvL 13/23.** The termination order and sole reason match. The Korean summary already accurately distinguishes withdrawal of the referral and termination of the proceeding from the underlying constitutional question. Its serialized bytes are carried forward.

The court’s printed short links corroborate how its URLs identify the six decisions. The five links without a separately printed ECLI supply no independent confirmation of the candidate. The NeuRIS test endpoint’s robots rules excluded the search route, so no decision requests were sent there.

## Core, Search and historical records

Production Core and P3 had matching decision text and summary bytes. The inline `raw_text` fields on Core, the public version and the authoritative anchor are all NULL, as are their external raw references. The stored German `cleaned_text` is the archived comparison source. The correction preserves those bytes and NULL raw fields. It leaves the historical Core `content_hash` NULL while the new immutable edition receives its own hash. It leaves the catalog row byte-for-byte withdrawn at revision 2 and retains the authoritative anchor and old public version.

The transaction advances P3 publication revision 1 to 2 and the P3 and v4 version heads from 2 to 3. It retains the original discovery-record identifier with its provenance, makes the court-heading docket the sole primary identifier, and records the second docket for the joined decision. The owner predicate checks competing URLs, the candidate ECLI and both same-date dockets again inside the commit. The Core and successor metadata label the archived and current HTML readings, URL-derived candidate and PDF evidence. The successor’s identifier snapshot and exact ECLI Search use only the PDF-confirmed ECLI. The literal bad footer remains in the German body and may appear in ordinary full-text results.

The Search baseline contained the primary docket for each row and lacked 2 BvR 1766/21. The standard correction outbox carries the new edition and both joined dockets to Search and FTS. Core approval evidence, docket writes, the one tag correction, publication history, verification generation and outboxes share the guarded D1 batch. The controller should expect `completed_verified` only after the Search and public API checks.

## Controller upload

Use the production `worldcons-artifacts` bucket. The files below live at `.wrangler/germany-ecli/<article-id>.html` and `.wrangler/germany-ecli/<article-id>.pdf`. The complete SHA-256 is the object-key filename before its extension. Upload the captured bytes as-is, using `text/html` for HTML and `application/pdf` for PDF. Check the exact object key first. Reuse an existing byte-identical object and stop on any mismatch or indeterminate read. For a missing key, upload the raw file and download the result to verify its length and SHA-256. The correction requires both objects for each case.

| Local filename | R2 key | Bytes |
| --- | --- | ---: |
| `35bd5456-1428-4aa6-a42d-f761c6299aab.html` | `stages/bverfg-footer-provenance-v1/html/962331024a3417f4d8ddaeca1316ebc86146298d99a24b71cc5e1953b5e43d88.html` | 106448 |
| `35bd5456-1428-4aa6-a42d-f761c6299aab.pdf` | `stages/bverfg-footer-provenance-v1/pdf/fd9c94e9ede525bcb9f9adb174728ead16bc83ee5b96c4ed6a30c24fe2b8dfc2.pdf` | 31201 |
| `7e389ed4-651d-4c22-af28-69384ad3cb1e.html` | `stages/bverfg-footer-provenance-v1/html/34af7085fed17df7afe98429446a415d3ebb6b84c6ffdb963900001d3d0cddc9.html` | 104742 |
| `7e389ed4-651d-4c22-af28-69384ad3cb1e.pdf` | `stages/bverfg-footer-provenance-v1/pdf/cda4b877c961a0e7003594094e845c9cdb729168c28403939510c5164e04ef11.pdf` | 25482 |
| `a79ed654-6204-41da-b709-ac8252ea78f7.html` | `stages/bverfg-footer-provenance-v1/html/1f1042690a22290667bcbab47fc451338ce8ffda98d336501128bd22912ec1c2.html` | 101919 |
| `a79ed654-6204-41da-b709-ac8252ea78f7.pdf` | `stages/bverfg-footer-provenance-v1/pdf/624c2470ca7d17049d9f3e84e0c4d285f1797af9db71635687b69db99cd03cf9.pdf` | 18272 |
| `c7a66080-da18-446b-b0db-eb6618e01914.html` | `stages/bverfg-footer-provenance-v1/html/2c89c9d50e3c333e7b09e0365a072609f2f3f1826db7d51cfc26f70fbe17261c.html` | 102007 |
| `c7a66080-da18-446b-b0db-eb6618e01914.pdf` | `stages/bverfg-footer-provenance-v1/pdf/7090834a79324e60f5bf5c8478848614bb60df9af9d26f0bc4a2e3e075f6c0ea.pdf` | 18093 |
| `dd2fe5b3-5fb7-4960-b08c-5debf5d7b19b.html` | `stages/bverfg-footer-provenance-v1/html/3798e7769b01c48e0fff70123097b8e4e290b22232eae6f4d38a15184257aeb2.html` | 117655 |
| `dd2fe5b3-5fb7-4960-b08c-5debf5d7b19b.pdf` | `stages/bverfg-footer-provenance-v1/pdf/e47151026eb55ef006791563a5f0df1b6b884dbcecdd0517192ec39fa2457bec.pdf` | 24934 |
| `de7240c8-335d-4726-95ad-2601f3c62309.html` | `stages/bverfg-footer-provenance-v1/html/43f8cc7c3e23dc0e5eeb4a1f8fa5acfbc8581ceab6db0cdbc79b882d2a1dbec1.html` | 101879 |
| `de7240c8-335d-4726-95ad-2601f3c62309.pdf` | `stages/bverfg-footer-provenance-v1/pdf/b883f9a3ae22139a81fcddc9911c81e642d9f702a8f8d0ee79e1eab00773097a.pdf` | 18307 |

After the controller has deployed the code, use the production IAM workflow `worldcons-operator-canary-v1` once per manifest ID. The ownership preflight command is `pnpm exec tsx scripts/preflight-germany-legacy-owners.ts --ecli`.

```json
{"mode":"repair-german-ecli-provenance","articleId":"<full article ID from manifest>"}
```

For each returned generation, confirm `completed_verified`, the withdrawn catalog row and historical version hashes. Verify exact lookup under both joined dockets and the PDF-confirmed ECLI. Check that none of the six printed HTML footer values selects its corresponding article as an exact ECLI and that the five unverified candidates are absent from authoritative identity. Verify the corrected 1 BvR 1710/24 tag and public Korean summary.

## Verification

- Production reads captured all six Core snapshots and the current Search docket projection. The ownership preflight found six targets and zero competing owners.
- The HTML and PDF capture used the existing bounded reader with robots checks and at least 30 seconds between starts on the court origin. HTML receipts run from `2026-12-07T01:21:10.792Z` through `2026-12-07T01:23:40.794Z`. PDF receipts run from `2026-12-07T01:24:44.564Z` through `2026-12-07T01:27:14.581Z`. All 12 disk files were rehashed against their receipts.
- `pnpm exec tsx scripts/compile-germany-ecli-correction.ts` reproduces the candidate manifest from the local captures. It uses PyMuPDF via `py` for the court PDF text. The PDF citation page and the other five final pages were also rendered and inspected.
- The focused SQLite and public API suite passed 136 tests with zero skips or failures. All six new and thirteen prior captured decisions reached `completed_verified`. Checks covered wrong or missing R2 bytes, competing merged docket ownership, catalog and tag races, late batch rollback, replay, and exact ECLI eligibility.
- Both typechecks, Vinext build, App dry run from `dist/server/wrangler.json`, Ingest dry run and `git diff --check` passed. The earlier German manifest and draft blobs remain unchanged.

Production upload, deployment, workflow execution and post-rollout verification remain controller steps. The work used production reads and local verification only.
