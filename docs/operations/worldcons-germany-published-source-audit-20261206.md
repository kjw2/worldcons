# German published-source audit — 2026-12-06

The production snapshot covers 1,464 published German articles, including 1,449 website articles and 15 NeuRIS releases. The audit pins each article to its immutable P3 version and reads Core and archive evidence by exact IDs and content-addressed refs. It checks the cohort again after the scan. The ledger retains IDs, hashes, source metadata, and marker offsets. Court text and Korean summary bodies stay out of the ledger.

```powershell
pnpm exec tsx scripts/audit-germany-published-sources.ts --remote `
  --out=.wrangler/germany-published-source-ledger.json `
  --live=1911f63c-734a-4a8a-88f6-f4c98a798903 `
  --live=83efc521-32cc-4880-9fd1-38272abe969d
```

Omit `--live` for an archive and D1 rerun. `--drifts-only` limits D1 and archive inspection to the two IDs above. The script uses remote D1 `SELECT` and R2 object `GET`. Live requests use the exact ECLI/date court URL, check robots, allow at most six explicitly named article IDs, and space requests at least 30 seconds apart. An archive match establishes the scope of the recorded capture. The court text, reasons, signatures, and separate opinions require their own evidence. Length and marker hits are triage signals.

The [corpus ledger](worldcons-germany-published-source-audit-20261206.json) records the complete 13:30:52–13:44:08 UTC scan and the 13:48:54–13:50:42 UTC readback that re-pinned all immutable versions, rechecked the drifts, replayed the NeuRIS archive evidence, and inspected staged website captures. `--reuse=<full-audit-ledger.json>` performs that readback without repeating successful court requests. The [priority check](worldcons-germany-priority-source-checks-20261206.json) and [retry](worldcons-germany-priority-source-retry-20261206.json) ledgers preserve the follow-up transport outcomes.

## Corpus findings

- All 338 referenced website R2 objects passed the recorded size and SHA-256 checks. Of these, 319 decode byte-for-byte to the immutable cleaned text and lack an ECLI footer in the archive. The other 19 retain the in-body ECLI and match the published decision section after whitespace normalization. The 1,111 remaining website versions have neither a raw reference nor inline raw text. The second read also inspected 21 linked staged crawl objects for 19 website owners. Twenty staged decision sections match the current public section. The other is an alternate PEPP render.
- The controller's 38 candidates reproduce as 25 `source_text_incomplete` flags and 14 literal dissent-text hits, with one overlap. The structured heading scan found six signed-opinion candidates and five summaries with no explicit separate-opinion marker. A prose hit can refer to another decision. For example, `e63940b4-decb-4976-89c7-70833ebd8153` cites Judge Sommer's separate opinion in an earlier case in its reasons. The stored decision for `1 BvL 10/20` has a separately headed and signed opinion through its signature block. The remaining heading and risk candidates need case-specific comparison.
- 156 public bodies exceed 40,000 characters and 73 are below 1,500. The 1,008-character `2 BvC 17/25` matches its R2 capture exactly. Its signed order contains a one-paragraph explanation and expressly dispenses with further reasons under the cited provisions. Its capture lacks the ECLI footer and the fresh details were unavailable. The separately served NeuRIS order `2 BvQ 66/26` is another short-form example. The official API receipt preserves the order and states that reasons are transmitted separately.
- The inventory surfaced ten date conflicts, six immutable public body ECLI versus URL conflicts, and 99 potential incomplete docket sets. The date readback below checks the decision text separately from the URL. The six ECLI-conflict records lack raw references and need independent comparison. Joined-docket and citation-widget discrepancies require inspection of the decision header and order.
- The corpus ledger records 34 archive-verified public decisions (19 website and 15 NeuRIS), 319 website records requiring an independent source comparison, and 1,111 website records with missing raw evidence. The separate mismatch findings are compatible with archive verification, since the preserved source can establish a downstream summary or metadata error.
- All 15 NeuRIS archive chains were read and hash-verified. Five early short-form normalization receipts withheld their body. The script rebuilt three short reasons and two order-only decisions from the official API details and matched the approved body hashes. It also replayed the existing exact 17-paragraph court appendix for `2 BvE 15/25` against the original and current immutable versions. All 15 intentional Core seals and their current `completed_verified` public generations were confirmed. Spain's three correction policies still have 52, 6 and 114 `completed_verified` heads, totaling 172.

## Legacy drift review

| Article | Public version | ECLI | Website archive findings |
| --- | --- | --- | --- |
| `1911f63c-734a-4a8a-88f6-f4c98a798903` | `6d65ebe0-0e17-5634-a3e3-c64d99808efd` | `ECLI:DE:BVerfG:2026:es20261014.2bve000526` | Both archives carry `2 BvE 5/26`, the 14 October 2026 interim removal order and reasons through paragraph 37. The archived reasons report a 6–2 vote. The public summary describes the interim relief and six-month cap. |
| `83efc521-32cc-4880-9fd1-38272abe969d` | `6fc42574-0e35-5feb-af7a-de26df431a8b` | `ECLI:DE:BVerfG:2026:es20261014.2bve000720` | Both archives carry `2 BvE 7/20` and `2 BvR 420/21` in the decision header and operative order, with reasons through paragraph 157. The citation widget gives a conflicting first docket `2 BvE 5/26`. Use the decision header and operative order for the joined dockets. The public summary misstates the procedural outcome and the extent of the court's ruling. |

- **2 BvE 5/26.** Core archive SHA-256 `19c3544bc07bedba1e151da50099f06cdcfe06cb2ad2ba8d885cebec58130bd4`, public archive SHA-256 `34a4c511709da7627e6183fa5fa0360fde7213119dc877b6838b0142b963d897`. [Court decision](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/es20261014_2bve000526.html?nn=68112)
- **2 BvE 7/20 and 2 BvR 420/21.** Core archive SHA-256 `cc6d6bd5ee99273de2d7ac98dad1c99d90e89834120648f753f474dcf79ae02e`, public archive SHA-256 `7bf5c2d5fdfb945b5a8870738990b140e5a5e00d7b541c1f0367e990838a3b8b`. Operative items 1–3 and reasons at paragraphs 74–75 and 157 establish joinder, inadmissibility and refusal of costs. The current Core summary also needs review. Its truncation assertion at paragraph 45 conflicts with the archived reasons through paragraph 157. [Court decision](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/10/es20261014_2bve000720.html?nn=68112)

Both drift URLs returned independent official HTML in the first robots-checked pass. For `2 BvE 5/26` the whitespace-normalized decision section SHA-256 is `dc94874c406267b8c75ba6cddbf922910c83bfd4048f2c1a80110938881485b3` across both archives, both stored bodies, and the fresh page. For PEPP the fresh page confirms the decision ECLI, date, both joined dockets and paragraph sequence 1–157. The normalized full section hashes differ. Comparing the two archived decision renders identified nine Greek-to-Latin outline label substitutions in the reasons. The fresh citation widget displays `2 BvE 7/20`, whereas both archives show `2 BvE 5/26` in the citation widget. The decision header retains both joined dockets. Fresh HTML SHA-256 values and exact comparisons are in the corpus ledger. Two follow-up batches hit `ECONNRESET` at the robots request, before any decision-page GET in those batches. The follow-up receipts name each selected article and error.

### Korean correction draft for controller review

**유럽중앙은행의 팬데믹 긴급매입프로그램 관련 기관쟁송·헌법소원 각하**

독일 연방헌법재판소 제2재판부는 2026년 10월 14일 유럽중앙은행(ECB)의 팬데믹 긴급매입프로그램(PEPP)과 담보 요건 완화 조치를 둘러싼 기관쟁송(2 BvE 7/20)과 헌법소원(2 BvR 420/21)을 병합하고, 두 사건을 부적법 각하했다. 양측의 필요비용 상환 신청도 받아들이지 않았다.

재판부는 연방하원 교섭단체가 자기 권리 침해를 주장한 부분에서 다툴 수 있는 기관의 권리가 제시되지 않아 신청적격이 없다고 보았다. 연방하원의 예산에 관한 총괄책임 침해 주장과 담보 요건 완화 조치에 대한 헌법소원도 해당 부분의 신청·소원적격을 충족하지 못했다. 나머지 주장은 구체적인 논증이 부족했다. 결정 요지는 권한 유월 여부를 주장할 때 관계 기관이 제시한 논거를 검토해야 하며, 통합책임을 지는 헌법기관이 해당 조치를 실질적으로 심의한 경위가 그 판단에서 중요하다고 설명한다.

**1 BvR 2098/26 — 사건번호 정정.** 2026년 9월 9일 독일 연방헌법재판소가 결정한 사건의 사건번호는 `1 BvR 2098/26`이다. 재판부는 보조인 허가 신청을 기각하고 헌법소원을 심리 대상으로 채택하지 않았다. 이에 따라 가처분 신청은 대상이 소멸했다.

Article `e57b654b-b46b-4b5a-90db-18453e428d68`, version `09d95fcf-76f3-5b5f-a5de-715deb090d6f`. The public metadata says `1 BvR 1090/24`; the verified website archive, staged capture and immutable text agree on `1 BvR 2098/26`. Public archive SHA-256 `3e491ac303d027065c17abef69f3d7e16d4df6a1be3ac32c384155f420cfd932`. The existing Korean summary already describes the recorded dispositions. [Court decision](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/09/rk20260909_1bvr209826.html?nn=68112)

**1 BvL 10/20 — 별개의견 보완 문안.** 오트·아이페르트·메슬링 재판관은 결론과 이유 모두에 반대했다. 세 재판관은 인격권상 특별한 사정이 있어도 약한 효력의 성년입양을 받은 사람이 출생성을 단독 가족성으로 계속 사용할 수 없게 하는 구법이 일반적 인격권에 어긋난다고 보았다. 복성 사용 가능성으로 침해가 완화되지 않으며, 새로 생긴 부모·자녀 관계를 드러내려는 공익만으로 그 제한을 정당화할 수 없다고 판단했다.

Article `c5ad4bb4-ffee-4cfb-b2e4-19fba7acaaa4`, version `baa8b839-113d-5564-aab4-a357050a3533`. The immutable text has the three judges' signed opinion. The public summary omits it. The draft is grounded in its opening paragraphs and signature block. Stored body SHA-256 `151f9d89d086912cb593737711bb9e0593f18645c259c9dcdfaa5157e19976c5`. Independent source comparison remains pending for this article. [Court decision](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2024/10/ls20241024_1bvl001020.html?nn=68112)

Controller validation gates any correction or republication.

### 결정일 메타데이터 정정안

Ten exact-version readbacks matched their R2 archives byte-for-byte. In seven cases the date in the archived decision heading agrees with the official URL and conflicts with the stored date. The full ledger carries the version IDs and R2 hashes for each article. Use the target values below in the decision-date metadata draft.

| 사건번호 | Article ID | 현재 저장일 | 결정일 정정안 |
| --- | --- | --- | --- |
| `1 BvR 2124/25` | `08c8abf4-cdeb-4249-9b81-b8cce2279987` | 2025-08-14 | 2025-11-26 |
| `1 BvR 2317/25` | `6834d643-32f5-4d61-8be2-30a36133b870` | 2025-10-09 | 2025-11-25 |
| `2 BvR 334/25` | `81f88e04-79ef-4e7b-984c-c35e84114c05` | 2025-02-18 | 2025-11-14 |
| `1 BvR 1236/25` | `c57f69c4-5206-4241-a99d-36ed1c2b7b8e` | 2025-09-01 | 2025-10-01 |
| `1 BvR 2182/25` | `d308396a-035f-4ab9-8aae-ed83fd4626ef` | 2025-09-29 | 2025-11-14 |
| `1 BvR 1440/25` | `e546789e-61ec-4cf7-8932-dd14bf6724be` | 2025-03-13 | 2025-11-20 |
| `2 BvR 1743/25` | `f091e598-1acf-4621-94e7-85a022344c43` | 2025-10-01 | 2025-11-26 |

The archives for `1 BvR 1473/25` (`1d3437dd-7523-4279-b478-c156bbe0409a`), `1 BvR 573/25` (`6d6a9c09-95f1-4dc3-a996-9f51c45a615f`), and `2 BvR 2270/22` (`c6fe7795-1d90-4155-a82d-56c28761dc59`) start at the reasons. Their date, order and source coverage remain unresolved pending the decision headings and operative text from an independent official source. Replay any of the ten focused checks with `--remote --only=<article-id> --out=<new-ledger.json>`.

## Recovery and verification

The NeuRIS comparison now accepts multiple independently delimited, numbered, signed court opinions in court order. It can recover a missing opinion or an exact API prefix ending at a complete numbered paragraph. The official appendix is used once, with the majority sections preserved. Changed orders or reasons, mismatched dockets, conflicting opinion content, moved paragraph boundaries and ambiguous headings remain review outcomes.

The final focused NeuRIS comparison, supplement and Spain tests passed 55 assertions with one optional historical release test skipped. The focused acquisition, identity and ownership suite passed 10 assertions. Root and Ingest typechecks and `git diff --check` passed. The real historical supplement was verified through D1 and R2 reads, with its first immutable version still bound to the release receipt.
