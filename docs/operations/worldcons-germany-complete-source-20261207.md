# 독일 연방헌법재판소 결정 3건의 원문 및 결정일 정정

기준 작업 트리는 `1721235b054cd8746c074e23949cd2594127b384`이다. 운영 Core와 R2를 읽어 기존 상태를 확보했고, 법원 `robots.txt` 확인 후 대상 공식 URL 3개를 각각 30초 이상 간격으로 한 번씩 조회했다. 세 응답에서 결정 표제와 당사자·재판부 표시, 주문 전부, 이유, 서명, ECLI와 인용 정보를 확인했다. Core와 공개 rev3의 본문 및 요약은 각 사건 안에서 동일했고, 기존 R2의 JSON 문자열을 역직렬화한 결과도 기존 본문과 정확히 일치했다.

| 사건 | 기존 → 공식 결정일 | ECLI | 이유 문단 | 공식 HTML 수집 시각 (UTC) |
| --- | --- | --- | ---: | --- |
| 1 BvR 1473/25 | 2025-05-01 → 2025-08-27 | `ECLI:DE:BVerfG:2025:rk20250827.1bvr147325` | 27/27 | 2026-12-07 00:48:36.288 |
| 1 BvR 573/25 | 2025-12-03 → 2025-11-03 | `ECLI:DE:BVerfG:2025:rk20251103.1bvr057325` | 64/64 | 2026-12-07 00:49:06.629 |
| 2 BvR 2270/22 | 2025-08-01 → 2025-12-17 | `ECLI:DE:BVerfG:2025:rk20251217.2bvr227022` | 40/40 | 2026-12-07 00:49:36.268 |

공식 HTML의 이유 영역과 기존 원문을 문단 번호 순서 및 문단별 문자열로 비교했다. NFC와 공백 정규화만 적용했으며, 이유 머리말부터 마지막 문단까지 별도로 다시 비교했다. 실질적인 본문 차이는 0건이다. 세 사건에서 기존 본문 바깥에 있던 표제부, 주문, 서명과 인용 푸터를 새 본문에 포함했다. 정규화 비교 해시, 주문 해시, 기존 스냅샷 및 새 원문/HTML의 해시는 [고정 대상 매니페스트](../../lib/ingest/germany-complete-source-targets.json)에 있다.

매니페스트 파일의 SHA-256은 `b702e467cf6ae20398d8d5f8c390add15bfe583f1f9278e42c9794a470153b87`이다.

- **1 BvR 1473/25.** 첫 주문은 심리 불수리이며 이유는 기본권 침해 가능성이 충분히 소명되지 않아 부적법하다고 판단했다는 것이다. 둘째 주문과 이유 26항에 따라 임시명령 신청이 판단 대상을 잃었음을 추가했다. 이유 3~5항과 20~24항에 맞춰 가정법원이 채택한 판단 근거, 임시절차의 제한적 심사와 별도로 진행 중인 양육권 본안의 감정 신뢰성 문제를 구분했다. [법원 결정문](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2025/08/rk20250827_1bvr147325.html)
- **1 BvR 573/25.** 주문 5개를 확인했다. 뮌헨 고등법원 결정이 표현·언론의 자유를 침해하여 취소·환송되었고, 연방대법원 결정은 판단 대상을 잃었으며 나머지 청구는 심리 불수리되었다. 바이에른 자유주의 필요비용 상환과 변호사 보수 기준 사건가액 25,000유로를 반영했다. 이유 47~64항에 따라 첫 기사의 의혹 보도 기준, 두 번째 기사의 문맥과 가치판단, 사진 보도의 독자적인 형량을 명시했다. 12월 3일은 연결된 보도자료 날짜이며 결정일은 11월 3일이다. [법원 결정문](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2025/11/rk20251103_1bvr057325.html)
- **2 BvR 2270/22.** 주문 제1항 본문과 후속 문단 및 제2항을 확인했다. 기본법 제101조 제1항 제2문과 제19조 제3항에 따른 위헌 판단, 2022년 12월 1일 결정 취소와 단독판사에게의 환송, 2023년 1월 5일 결정의 잔여 부분 실효, 니더작센주의 필요비용 상환을 반영했다. 이유 29~40항에 따라 환송 후 합의부 이송 검토와 개별 채권자의 즉시항고 적법 여부 및 실효적 권리구제 쟁점의 유보를 명시했다. [법원 결정문](https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2025/12/rk20251217_2bvr227022.html)

## 기록 및 재현

작업 경로 `.wrangler/germany-complete-decisions/`에 운영 행 `rows.json`, 기존 R2 JSON 3개, 공식 `<article-id>.html`과 `<article-id>.proof.json` 3쌍, 새 `<SHA-256>.json` 3개를 보관했다. 같은 경로의 `capture.ts`와 `fetch.ts`는 기존 운영 읽기 전용 감사 함수와 법원 reader를 사용하는 이번 캡처용 스크립트다. 공식 사이트 재수집은 새 응답과 새 해시가 생길 수 있으므로 별도 보관 경로에서 수행한다. 기존 캡처로 `pnpm exec tsx scripts/compile-germany-complete-source.ts`를 실행하면 로컬 `manifest.json`과 새 원문 바이트를 재현한다.

## 컨트롤러 실행 순서

1. 운영 버킷 `worldcons-artifacts`에 아래 6개 객체의 존재 여부를 확인한다. 동일 키가 있으면 원격 바이트의 SHA-256과 크기를 대조하고 일치하는 객체를 사용한다. 누락된 키만 원본 파일 바이트로 생성한다. 충돌, 읽기 실패, 불일치 시 해당 사건 진행을 중단한다. 업로드 후 실제 원격 바이트를 다시 내려받아 같은 검사를 한다. JSON을 재직렬화하거나 HTML의 인코딩 또는 줄바꿈을 변경하면 해시가 달라진다.
2. 운영 `worldcons-operator-canary-v1`에 아래 형식으로 한 건씩 실행한다. 소유권 읽기 전용 재확인 명령은 `pnpm exec tsx scripts/preflight-germany-legacy-owners.ts --complete-source`이다. 작업 실행 중에도 워크플로가 현재 스냅샷과 소유권을 다시 검증한다.
3. 각 응답의 `generationId`로 `completed_verified`를 확인한 뒤 다음 사건을 실행한다. 공개 상세·검색의 결정일과 사건번호, 공개 본문의 주문 및 요약, 기존 버전과 원문 링크를 매니페스트와 대조한다.

```json
{"mode":"repair-german-complete-source","articleId":"<article-id>"}
```

아래 각 객체 경로의 파일명 stem이 정확한 SHA-256이다. 로컬 파일은 모두 `.wrangler/germany-complete-decisions/` 아래에 있다.
운영 R2의 읽기 전용 존재 확인 결과, 아래 6개 키는 모두 조회 시점에 없었다. 결과는 `r2-existence.log`에 있다.

| 사건 | 로컬 파일 | R2 객체 키 | 바이트 |
| --- | --- | --- | ---: |
| 1 BvR 1473/25 | `683fc11b999d46aa5c4ea9921d8b8b431bfc1d5c1318b325771fee36cc8050be.json` | `artifacts/article_raw/de-bverfg/683fc11b999d46aa5c4ea9921d8b8b431bfc1d5c1318b325771fee36cc8050be.json` | 20438 |
| 1 BvR 1473/25 | `1d3437dd-7523-4279-b478-c156bbe0409a.html` | `stages/bverfg-complete-source-v1/html/e30b1603fc2bdea8a94231365e4f3b808806f6bbc2d021047fe0b75bc9e94011.html` | 122473 |
| 1 BvR 573/25 | `c289fce08b768efb49d7a7033c339033014f3db87043a1a66618db33698c9362.json` | `artifacts/article_raw/de-bverfg/c289fce08b768efb49d7a7033c339033014f3db87043a1a66618db33698c9362.json` | 56604 |
| 1 BvR 573/25 | `6d6a9c09-95f1-4dc3-a996-9f51c45a615f.html` | `stages/bverfg-complete-source-v1/html/7daae2019e8482974f97ba556ede792d7a24854aebed5ea4b33314786739f09b.html` | 162004 |
| 2 BvR 2270/22 | `1724f4830e8ba22ae4109f47379e7df3750e6ff9cb614d179150d0df642a5316.json` | `artifacts/article_raw/de-bverfg/1724f4830e8ba22ae4109f47379e7df3750e6ff9cb614d179150d0df642a5316.json` | 32406 |
| 2 BvR 2270/22 | `c6fe7795-1d90-4155-a82d-56c28761dc59.html` | `stages/bverfg-complete-source-v1/html/e5e07cffdcc0c9ed031de2781471b3989ad103c8fae68919c800f22a13fef7da.html` | 135350 |

새 정책 `worldcons.bverfg-complete-source-correction.v1`은 위 3건에 한정된다. 기존 원문과 새 원문·HTML의 정확한 R2 바이트를 읽어 확인한 뒤, Core 본문·결정일·원문 링크·요약, P3 공개 버전과 헤드, v4 헤드, 자동 승인 증거, 세대 및 Search outbox를 한 Core 트랜잭션에서 반영한다. Search는 별도 D1 데이터베이스에 있으므로 outbox 적용과 E2E 검증이 이어진다. 실행 재시도는 승인·공개·세대·소유권 및 R2 바이트를 다시 확인한다. 기존 rev3 및 과거 버전과 원문은 그대로 보존한다. 새 요약은 기존 요약의 확인된 내용을 유지하면서 정정했으며, 이전 AI 생성 메타데이터는 새 요약에서 제거했다. 승인 레코드는 인간 승인이나 법적 검토 완료를 표시하지 않는다.

수정된 본문의 Core 콘텐츠 해시는 저장된 기존 행과 동일한 방식으로 공백을 정규화한 뒤 계산했다. 새 Core 요약에 이전 번역 모델과 벡터 입력의 메타데이터가 붙지 않도록 정정 트랜잭션에서 해당 필드를 비운다. 이번 Search 검증 범위는 검색 문서와 FTS, 공개 API이며 벡터 재생성은 별도 처리다.

## 검증 결과

| 검사 | 결과 | 로컬 로그 |
| --- | --- | --- |
| 운영 소유권 읽기 전용 검사 | 3건, 충돌 0건 | `preflight.log` |
| 독일 정정 테스트 | 35건 통과, 누락 0건. 신규 3건과 기존 10건 모두 로컬 Search·공개 API에서 `completed_verified`. 원문 변경, 스냅샷 변경, 소유권 경쟁, 롤백 및 재실행 검증 포함. | `focused.log` |
| 공통 E2E 및 스페인·NeuRIS 회귀 테스트 | 51건 통과, 실패 0건, 별도 캡처가 필요한 선택 테스트 9건 건너뜀 | `regression.log` |
| 타입 검사 | App, Ingest 통과 | `types.log`, `ingesttypes.log` |
| 빌드 및 Wrangler dry run | Vinext 빌드, 생성된 설정을 사용하는 App dry run, Ingest dry run 통과 | `build.log`, `appdry.log`, `ingestdry.log` |
| 변경 점검 | `git diff --check` 통과. 기존 10건 매니페스트와 요약 초안은 HEAD와 동일한 Git blob. | |

이 작업은 운영 읽기와 로컬 검증으로 수행했다. 운영 반영 및 운영 E2E 완료는 컨트롤러 실행 후 확인해야 한다.
