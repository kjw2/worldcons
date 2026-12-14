# WorldCons M4 · 수집 단계 누적 실패 69건 관리대장

2026년 12월 14일 18시 33분 KST 인수 수치와 동일한 69개 작업을 대조했다. 기준 커밋은 `6803a82af096d63d55c247d63bd92f8b3aed99ad`다. 기존 Wrangler 인증으로 운영 Ingest·Core·Search D1에서 SELECT만 실행했다. Ingest가 반환한 19시 12분 27초와 19시 28분 00초 KST 집계는 모두 대기 0, 임대 0, 최종 실패 69였다. 첫 상세 조회와 마지막 조회에서 작업 ID, 단계, 출처, 입력 식별자, 버전, 해시, 펜스, 종료 시각, 코드, 재시도 표시가 모두 같았다. 18시 33분의 원본 ID 목록은 전달받지 않아 그 시각의 구성까지 소급 보증할 수 없다. 아래 Z 시각은 UTC다.

| 출처 | 누적 실패 | 후속 성공 | 검증된 중복 | 정책 보류 | 외부 대기 | 미해결 | 이번 일반 재시도 가능 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 독일 | 14 | 3 | 0 | 1 | 4 | 6 | 0 |
| 스페인 | 50 | 21 | 4 | 11 | 1 | 13 | 0 |
| 프랑스 | 5 | 2 | 0 | 0 | 0 | 3 | 0 |
| **합계** | **69** | **26** | **4** | **12** | **5** | **22** | **0** |

**작업 단위로 30건은 추가 조치가 필요 없고 39건은 열어 둔다.** 39건에 정책 보류와 외부 대기도 포함했다. 동일 기사·후보가 여러 번 나타난다. 종결 판정은 관측 당시의 진단이며 원래 작업은 모두 `dead_letter`다. 이 대장이 승인·공개·검색이나 경보 제외 권한을 부여하지 않는다.

[전체 식별자와 근거를 담은 JSONL 69행](worldcons-dead-letter-m4-20261214.jsonl)의 UTF-8, 줄바꿈 LF 기준 SHA-256은 `bb4eccf17a840be7fbd0642400bede4a617e78d70531c098eff2dbf932b9669a`다. 번호는 아래 표와 같다. 각 행의 `eventId`는 Ingest 종료 이벤트, `core`는 대조한 현행 또는 후보 자료, `owner`는 중복 정본, `laterStage`는 별도 작업에서 확인한 같은 단계의 마지막 후속 성공이다. `core`에 현재 성공이 있어도 `resolved`는 개별 실패에 대한 판정이다. 각 국가별 표 아래에서 전체 입력 버전과 해시를 펼칠 수 있다. 이 날짜의 기록은 보존하고 재관측 시 새 증적을 추가한다.

## 판단 기준과 주의 사항

- 69개 모두 `ingest_stage_jobs`의 단계·종료 시각·시도·펜스·코드가 마지막 `job_dead_lettered` 이벤트와 일치했다. 펜스는 시도 번호와 같고 임대·다음 시도 시각이 없다. 관련 발송함 69개는 발송 완료였고 종료된 발송함·브리지 항목은 없었다. 재시도 1은 당시 일시 오류, 0은 차단, 미기록은 과거 자료다. 27·28번은 기존 재시도 각 1회 후 두 번째 실패가 남았다. 감사 ID는 JSONL에 보존했다.
- **성공 26건** 중 24건은 동일 출처·기사와 두 입력 해시가 현행과 일치한다. Core 본문·요약과 공개 버전, P3 이력·헤드·리비전·공개 적격성, 현행 세대 및 투영 입력, 승인 키·스냅숏·원문 해시, 검증 증적 문서 해시, 적용·검증 펜스와 발송함, Search 보호 행·문서·전문 색인 지문을 대조했다. 공개 판단은 후속 승인, 공개 단계는 후속 세대, 검색 단계는 후속 검증 시각을 확인했다. 이전 승인물을 새 승인으로 전환하지 않는다. 67·69번은 기존 세대의 검증이 실패 뒤에 완료된 경우다.
- 나머지 성공 2건은 **독일 구형 404 수집**이다. 원래 입력 해시는 URL의 SHA-256이었다. 후속 수집 결과 URL에서 기존 해시와 출처별 후보 ID를 모두 재현했다. 같은 후보의 수집 종료와 정규화 생성 시각이 일치하고 정규화 결과는 현행 Core ID다. 현재 해시로 번역·공개 판단·공개·검색 작업이 성공했고 P3가 공개 중이다. 구형 경로에는 E2E 세대가 없어 수집 문제까지만 종결한다.
- **중복 4건**은 [M1 기준](worldcons-parity-m1-20261214.md)에 따라 스페인 ACTION 별칭과 단일 공식 정본의 HJ 번호·URL·본문·원문 해시·언어·날짜를 확인했다. 별칭에 공개·세대·승인·카탈로그 공개 행이 없고 정본은 현행 P3 공개 적격이다. 54번은 기존 번역 불필요 기록의 정본 버전도 일치한다. 별칭 관계 확인은 정본의 이전 실패를 해결하지 않는다. 특히 41번은 별도 검토 대상이다.
- **정책 보류 12건** 중 스페인 11건은 현행 철회 이력, 제거 권한, `withdrawal_verified`, 검색 삭제 표시와 문서·색인 부재를 확인했다. 철회 이후의 날짜 차이는 공개 근거가 아니다. 14번은 NeuRIS 정규화 작업·기술 등록·영수증 해시와 현재 비공개 소유자가 일치한다. 한도 초과의 원문 길이는 D1에서 재측정하지 않았다. 축약·강제 공개를 하지 않는다.
- **외부 대기 5건**은 독일 525 재확인 2건, 정규화 선행 작업과 공식 원문 부재 기록이 있는 독일 2건, 스페인 HJ 32174 한 건이다. 마지막 저장 관측만 근거로 삼았다. 현재 공급자 응답, R2 원문, 모델 출력은 새로 요청하지 않았다.
- **미해결 22건**은 입력 해시 변경 12건, 공개본과 Core 본문·요약이 다르고 세대 증적이 없는 3건, 독일 식별·소유자·이유 불일치 5건, 프랑스 과거 발견 범위 미확인 2건이다. 변경된 해시의 현재 세대 성공은 참고용이다. 독일 웹 경로에서 ECLI와 대조한 소유자도 후보로만 기록했다. 해시 종류가 다른 원문과 영수증을 직접 비교해 중복으로 확정하지 않는다.
- D1 간 공유 트랜잭션은 없다. Ingest를 앞뒤로 확인하고 세대 검증 시 Search 관측 후 Core 헤드·영수증·게시 상태를 다시 확인했다. 이 검사는 시점별 증적이며 이후 변경을 막지 않는다. 기존 공개 API 검증 영수증을 사용했다. 실시간 API 호출이나 재검증 워크플로 실행은 없었다.

## 운영자 재평가와 적용 순서

1. 컨트롤러가 변경 내역과 아래 개별 근거를 검토한다. 스키마 변경이나 데이터 이관은 없다. [M2 주기·페이싱·소유권](worldcons-staged-throughput-m2-20261214.md), M1 기준, P3-M3 완료 상태와 12월 15일 M3 정기 검증 범위를 유지한다. 기존 릴리스 절차로 Root를 빌드하고 적용한 뒤 해당 버전과 검토된 소스 리비전을 Ingest의 배포 참조에 맞춘다. 공유 코드가 포함된 Ingest 번들과 활성 버전을 검증한다. 이 작업에서는 배포하지 않았다.
2. 인증된 관리자 `GET /api/admin/ingest/dead-letter?stage=search&jobId=642d92d6-5729-42c2-ac1c-d688d53554b5` 또는 아래 명령으로 한 건을 읽는다. 정확한 작업 조회만 재평가하며 목록의 누적 수는 유지한다. 명령은 기존 Wrangler 인증을 사용한다. `--record`를 붙이면 성공·중복만 로컬 `docs/operations/worldcons-ingest-resolution-<sha256>.json`에 최초 한 번 저장한다. 동일 관측은 기존 파일을 확인하고 내용이 다르면 중단한다. 종결 근거가 바뀌면 새 파일을 만든다. 기록은 재시도 입력이나 영구 면제 목록으로 사용하지 않는다.

```powershell
pnpm exec tsx scripts/audit-ingest-dead-letter.ts --remote search 642d92d6-5729-42c2-ac1c-d688d53554b5
```

3. `action=none`은 추가 조치 없음, `keep_private`는 비공개 유지, `observe`는 정상 관측 대기, `investigate`는 개별 확인이다. 오류·누락·변경은 종결하지 않는다. 검색 검증 자체가 종료됐다면 기존 Core `redriveSearchVerification`의 영수증·펜스 요건부터 따로 검토한다. 미확인 버전·승인·중복·차단·종료 전송함은 일반 재시도 대상에서 제외한다.
4. **이 69건에는 POST할 대상이 없다.** 향후 `action=redrive`가 반환되는 경우에만 별도 운영 판단 후 기존 관리자 POST에 `stage`, `jobId`, `fencingToken`, `reviewToken`, 사유 `reason`, `confirmation="redrive"`를 보낸다. 기존 인증·CSRF와 시간당 10건 제한을 유지한다. 기존 직접 호출자는 새 조회 토큰이 필요하다. 현행 21시 UTC 정기 프랑스 요청의 제한·지연 오류만 허용한다. 시도 8회 소진, 재시도 1, 스냅숏 미등록, 동일한 키·페이로드 참조·종료 이벤트·펜스, 기존 재시도 및 새 요청 부재, 임대·냉각·전송함 조건을 확인한다. Ingest 한 배치에서 감사 기록과 대기 전환을 묶고 기존 펜스 번호를 재사용하지 않는다. 이미 처리됐거나 근거가 바뀌면 거부한다. 특정 복구 워크플로의 별도 검증과 자동 예약 절차는 유지한다.
5. 정기 감시와 관리자 집계는 누적 실패·전송함 경보를 계속 표시한다. 상세 조회에서 해결 여부를 분리했다. 정기 작업에 전수 조회를 추가하지 않았고 M6 Health·임계치·경보 억제는 변경하지 않았다. 이상 시 일반 POST 사용을 중단하고 직전 검증 버전으로 복귀한다. 이전 버전의 관리자 POST에는 추가 보호가 없으므로 검토 전 사용하지 않는다. 작업·펜스·기존 감사·증적·전송함은 모두 보존한다.

## 로컬 검증 기록

재실행을 중복 합산하지 않았다. 총 485개 중 484개 통과, 실패 0개, 원격 보관 자료 시험 1개 제외다.

| 범위 | 통과 | 제외 |
|---|---:|---:|
| `pnpm test:ingest-stages` | 118 | 0 |
| `pnpm test:m8` | 76 | 0 |
| E2E 검증·단계·발견·승인, 카나리, M11 공개 권한, 요약 처리, P3 공개, 보안 | 150 | 0 |
| 프랑스·NeuRIS·원문 정합성·반대의견·로컬 E2E D1 | 140 | 1 |

첫 묶음에 신규 11개를 포함했다. 실제 SQLite 마이그레이션과 분리된 Core·Search·Ingest로 검증했다. 로컬 Workerd에서 감사 INSERT가 D1 식 깊이 100을 넘는 문제를 발견해 기존 `allPredicates`로 조건을 묶었다. 수정 후 동시 재시도 2건 중 1건만 승인되고 다음 펜스가 9로 증가했다. 정상 경로와 트랜잭션 실패, 버전·식별·승인·펜스·임대·전송함 변경, 검색 색인 변조, 중복, 철회, 증적 재저장을 시험했다. 원격 자료가 필요한 `WORLDCONS_TEST_NEURIS_SUPPLEMENT_REMOTE`는 켜지 않았다.

두 타입 검사, 변경 파일 ESLint, `git diff --check`, `pnpm build:vinext`, `pnpm exec wrangler deploy --dry-run --config dist/server/wrangler.json`, `pnpm m8:dry-run`을 통과했다. 압축 크기는 Root 1,956.61 KiB, Ingest 2,328.68 KiB다. 빌드의 기존 브라우저 데이터 및 경로 분류 경고는 남아 있다. 운영 조회에서는 위 명령의 67번 사례가 `current_verified`로 재현됐다. 관리대장 69행의 두 시점 식별자·종료 이벤트, 분류 합계, SHA-256을 별도로 검사했다.

## 독일 14건 · `de-bverfg`

| 번호 | 작업 ID와 단계 | 종료 시각과 원인 | 분류 | 대조 결과와 후속 조치 |
| --- | --- | --- | --- | --- |
| 01 | `18f50a68-371e-4fb7-bd0b-d35402d4eba6`<br>crawl | 2026-10-31T23:45:13.026Z<br>`crawler.source_unavailable_404`<br>시도 8/8 · 재시도 미기록 | 성공 | 동일 공식 URL의 12월 1일 재수집 56ee29be-7cbe-57c2-aa0f-fddbb86c40a4 성공. 정규화·현행 해시 검색까지 연결. 수집 단계만 종결. |
| 02 | `aea574aa-ca32-402b-9f51-21ba61a0e525`<br>crawl | 2026-11-01T23:45:14.238Z<br>`crawler.source_unavailable_404`<br>시도 8/8 · 재시도 미기록 | 성공 | 동일 공식 URL의 12월 1일 재수집 56ee29be-7cbe-57c2-aa0f-fddbb86c40a4 성공. 정규화·현행 해시 검색까지 연결. 수집 단계만 종결. |
| 03 | `cae2e37e-05f5-4d62-bbe1-35dc19990bbd`<br>crawl | 2026-12-12T09:00:17.494Z<br>`neuris.http_525`<br>시도 8/8 · 재시도 1 | 외부 대기 | KVRE467142601 재확인 예약과 8회 소진 확인. 기존 12월 2일 공개 검증은 525 이전. 정상 관측 대기. |
| 04 | `e5c977af-f9d2-4660-a0e4-e885a7b6d21e`<br>crawl | 2026-12-14T09:00:16.941Z<br>`neuris.http_525`<br>시도 8/8 · 재시도 1 | 외부 대기 | KVRE467542601 재확인 예약과 8회 소진 확인. 기존 12월 2일 공개 검증은 525 이전. 정상 관측 대기. |
| 05 | `3d98f862-c044-490f-ae66-b56c524cc2fa`<br>normalize | 2026-12-10T02:00:15.435Z<br>`neuris.core_identity_conflict`<br>시도 1/8 · 재시도 0 | 미해결 | rk20261111_2bvr219826.html · 공식 경로의 날짜·사건 식별자가 기존 NeuRIS ECLI와 겹침. 원문 일치 미입증. 기존 공개본 보존. |
| 06 | `8c3bd48a-0e78-4b8b-9a41-6063e33655f5`<br>normalize | 2026-12-10T02:30:17.185Z<br>`neuris.core_identity_conflict`<br>시도 1/8 · 재시도 0 | 미해결 | lk20261104_2bvl000826.html · 공식 경로의 날짜·사건 식별자가 기존 NeuRIS ECLI와 겹침. 원문 일치 미입증. 기존 공개본 보존. |
| 07 | `8313916e-403a-445b-8ac4-867fca23bf0f`<br>normalize | 2026-12-10T03:00:15.864Z<br>`neuris.core_identity_conflict`<br>시도 1/8 · 재시도 0 | 미해결 | rk20261110_2bvr219726.html · 공식 경로의 날짜·사건 식별자가 기존 NeuRIS ECLI와 겹침. 원문 일치 미입증. 기존 공개본 보존. |
| 08 | `a67fcc39-07b8-4a68-b0a9-0bcd4fd5cae8`<br>publish | 2026-11-14T00:30:13.475Z<br>`ingest_stage.publish_ineligible`<br>시도 1/8 · 재시도 미기록 | 성공 | 후속 공개 및 현행 공개본·검색 일치. 검증 2026-12-07T08:46:18.981Z |
| 09 | `fcec88f3-66cc-463a-86aa-11036f60915b`<br>publish | 2026-11-19T03:45:14.288Z<br>`ingest_stage.publish_ineligible`<br>시도 1/8 · 재시도 미기록 | 미해결 | 공개본은 current이나 Core와 본문·요약이 다르고 세대 검증이 없음. 현행본과 과거 실패의 연결 재검토. |
| 10 | `24de5571-8533-4576-b524-9baf9e75d717`<br>translate | 2026-12-10T06:30:18.916Z<br>`neuris.existing_owner_source_mismatch`<br>시도 1/8 · 재시도 0 | 미해결 | KVRE467532601 · 기존 소유자와 원문 불일치로 중단. 기존 공개본 보존. |
| 11 | `d8574d60-598f-42fe-ac49-3abd0568a48b`<br>translate | 2026-12-08T23:00:21.518Z<br>`neuris.identity_or_source_review_required`<br>시도 1/8 · 재시도 0 | 외부 대기 | KVRE467562601 · 선행 비공개 정규화와 official_source_unavailable 확인. 동일 URL 소유자·후속 성공 미확인. 원문 대기. |
| 12 | `168a16ab-1ae8-4f3c-9720-1d84380525b8`<br>translate | 2026-12-10T02:00:21.213Z<br>`neuris.identity_or_source_review_required`<br>시도 1/8 · 재시도 0 | 외부 대기 | KVRE467582601 · 선행 비공개 정규화와 official_source_unavailable 확인. 동일 URL 소유자·후속 성공 미확인. 원문 대기. |
| 13 | `b927ff0c-1fa7-44ca-9c78-3ffc83c231e1`<br>translate | 2026-12-11T03:45:18.335Z<br>`neuris.identity_or_source_review_required`<br>시도 1/8 · 재시도 0 | 미해결 | KVRE467412601 · 기록된 사유는 reasons_mismatch. 이유 부분 불일치 재검토. 기존 공개본 보존. |
| 14 | `c2772c29-c0ae-4040-b9a2-49875c32108f`<br>translate | 2026-12-10T03:45:39.092Z<br>`neuris.source_exceeds_summary_limit`<br>시도 1/8 · 재시도 0 | 정책 보류 | KVRE467552601 · 입력 한도 초과로 중단. 해당 작업의 메타데이터 등록과 closed_private·공개 불가 확인. 현재 길이는 재측정하지 않음. |

<details>
<summary>독일 작업별 입력 식별자·종료 이벤트·현재 버전 전체 보기</summary>

| 번호 | 입력 article_id와 종료 이벤트 ID | source_version과 content_hash | 대조한 Core ID와 P3 버전 ID |
| --- | --- | --- | --- |
| 01 | `native:8bab0c183adb601a035e13cc2af7d746`<br>`effd6fc0-f386-492f-a836-6a87aa19f5cf` | `discovery-request-v1:2026-10-31`<br>`c151866cce2cf05accc23eb382968c72e028cccc93ca804c8e1a48622bff5c68` | `0fe891c5-2e9c-4a0e-b0c2-33ce9404f5a5`<br>88f5d165-d2fb-5965-a4e5-a07ad12cff67 |
| 02 | `native:8bab0c183adb601a035e13cc2af7d746`<br>`74c78b35-8090-466c-bf25-8b5f84bcf0f2` | `discovery-request-v1:2026-11-01`<br>`c151866cce2cf05accc23eb382968c72e028cccc93ca804c8e1a48622bff5c68` | `0fe891c5-2e9c-4a0e-b0c2-33ce9404f5a5`<br>88f5d165-d2fb-5965-a4e5-a07ad12cff67 |
| 03 | `native:2f226e1b550fa6cb1e6dcb1130c5e334`<br>`d55c89bd-683c-4eb8-b6c1-0ac5464e16a9` | `discovery-snapshot-v1:cc29fd62b6e355aa5f9eff87e42eca922d1f1bb1612b0230b57cb8251db642fb:recheck:2026-12-11`<br>`cc29fd62b6e355aa5f9eff87e42eca922d1f1bb1612b0230b57cb8251db642fb` | `bfc1274b-98b7-4f64-8e40-f5abfe97fbbb`<br>1b034b51-654c-5522-ae74-2da62cbaf8d9 |
| 04 | `native:483c33e09173c0216be441d7afe6aa59`<br>`64b398bb-70cc-46db-8516-d66d97f280c5` | `discovery-snapshot-v1:4c42c4a463ab80abe491fe54033fa7ab3bcd04e72da36b6ecef05811b1223cd9:recheck:2026-12-13`<br>`4c42c4a463ab80abe491fe54033fa7ab3bcd04e72da36b6ecef05811b1223cd9` | `6c1885ff-b137-4936-b190-ebf9d1862a5c`<br>177e0469-b850-54ab-a0ee-41559230d4ba |
| 05 | `native:3f64744378a345c40198342b5fc50cb8`<br>`d98fd134-ce1c-4d9f-9cd7-5da129244b1d` | `2026-11-11T00:00:00.000Z`<br>`61c329a73bb04aeaaa4671491cc31dfa0715055ef565e958ab3f03510d747486` | 대조 후보 `1de97511-6bc1-4796-b03a-50b2855425e3`<br>9ed7f3a3-5323-5e83-acbd-69507f79280c |
| 06 | `native:862725ef3e60bcc4c66801c340d38d92`<br>`ee68a70c-2620-48ad-abb9-741b146acee0` | `2026-11-04T00:00:00.000Z`<br>`8902140744d3375436b47ea9dcadb0975cd46deb61b378a0c5b1dbbe724f9f35` | 대조 후보 `c60d3b22-7944-4e5b-a42b-d9c8ffd1629a`<br>0d11a734-e58d-5580-a5f8-9a52792ace19 |
| 07 | `native:82f14c1d3b1a345bae02e983590b1e12`<br>`9fe896b0-cfe0-4cc2-93e8-5dc3792a1ba4` | `2026-11-10T00:00:00.000Z`<br>`56e19d70c535335bc0cd98eb0ce8781bda7793d60a60a8d435050df36b35a6ed` | 대조 후보 `cdca1193-49ee-47d1-a8d6-51181c047016`<br>d4b082eb-ce07-5839-a47b-1561c7c0d639 |
| 08 | `83efc521-32cc-4880-9fd1-38272abe969d`<br>`7a721ba4-3b5e-457a-930b-1d9529013a00` | 두 값 동일<br>`fb1347b4fbe934c78c84c778531ee02dfa63942db01345256d0458a791dd9ced` | `83efc521-32cc-4880-9fd1-38272abe969d`<br>6f145cc0-f34b-55de-ae98-d8c67e6d8683 |
| 09 | `1911f63c-734a-4a8a-88f6-f4c98a798903`<br>`0f2b3621-28f1-48a5-8424-052b98a7d19c` | 두 값 동일<br>`f691a4a91507efc70ed86a2c65b15e8c627763d794bb75a771dc1a4449d4df15` | `1911f63c-734a-4a8a-88f6-f4c98a798903`<br>6d65ebe0-0e17-5634-a3e3-c64d99808efd |
| 10 | `native:bfb402b2047a2f85251d01372359cd19`<br>`d4a5aa98-2772-4b52-b983-c53e3ee2faf6` | `neuris-auto-v1:5e9afd20-1471-4267-b4e1-3563d21cafe2`<br>`31e84cfead3b2b07e5889af39e54db3dafe05750c62f91d9506e3f2c6d9d70b2` | `cdca1193-49ee-47d1-a8d6-51181c047016`<br>d4b082eb-ce07-5839-a47b-1561c7c0d639 |
| 11 | `native:2fc6ab9fe5e38327abd050a0842694e6`<br>`f539a5b4-b121-49e2-a805-1be2e1844659` | `neuris-auto-v1:0c05da4d-35d9-44b4-a207-fe20add49019`<br>`cdd98ab966c27ce9cd6531959621be70688db5bc5621c17ad893d559c88b7b9e` | 연결 미확인 |
| 12 | `native:3a6b25c5eaf6f365a46fa31882961546`<br>`bd2abf71-23d2-427d-b6cf-de5b5436bdf4` | `neuris-auto-v1:39584771-9a95-4523-9d29-e0e76527f81a`<br>`4e6c8996ab161dc6446a6d5b4244f54263fc1b875c8005d59e5df1fd565777c5` | 연결 미확인 |
| 13 | `native:1bb2145efdfbbf67bfbb3a7d45061ae6`<br>`efaf9274-cc14-493b-be5f-87a7e3611b99` | `neuris-auto-v1:ca87473e-dc35-458e-97ad-72b4cdbd84c8`<br>`60d254061154d1efc7fe48d10064147e200f12e1123bf093c9e8e3c1a6842cb3` | `1c913329-74f6-48c5-848e-824afff3d782`<br>73463d7e-b122-5a7f-a131-19d3478d6fe8 |
| 14 | `native:13fe690ea7d90ca3626d48e4e00ff90c`<br>`51e97d40-3048-4462-9256-6c270dbd3617` | `neuris-auto-v1:795ab3ef-dbe4-43ae-9b0e-135fd9209b5b`<br>`d8a0f05a1284ba48539e7e4efe255695b713800c2d8b82a4b125a199910892d7` | `c99a4fd4-ef3f-43e8-8fec-4b363d9d1b24`<br>공개본 없음 |

</details>

## 스페인 50건 · `es-tribunal-constitucional`

| 번호 | 작업 ID와 단계 | 종료 시각과 원인 | 분류 | 대조 결과와 후속 조치 |
| --- | --- | --- | --- | --- |
| 15 | `ad2369d1-b3c8-414d-a316-c2e8fc898eb3`<br>public-judgment | 2026-10-11T23:45:50.661Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32085 · 철회 이력과 검색 삭제 검증 2026-10-12T06:01:39.044Z. 비공개 유지. |
| 16 | `0c845c25-5e11-4e0d-a890-41125111bddf`<br>public-judgment | 2026-10-12T00:15:48.903Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32097 · 철회 이력과 검색 삭제 검증 2026-10-12T04:40:52.721Z. 비공개 유지. |
| 17 | `a2c2bcc6-f808-4c54-b612-58d5c835fba7`<br>public-judgment | 2026-10-12T01:00:50.907Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32102 · 철회 이력과 검색 삭제 검증 2026-10-12T06:01:54.011Z. 비공개 유지. |
| 18 | `2e499a65-3878-4bab-bda3-760b13cf29e3`<br>public-judgment | 2026-10-12T01:15:49.306Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32106 · 철회 이력과 검색 삭제 검증 2026-10-12T06:02:15.835Z. 비공개 유지. |
| 19 | `e94dce29-a8d1-4cf5-ba9b-64fc870bc237`<br>public-judgment | 2026-10-12T02:00:50.808Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32103 · 철회 이력과 검색 삭제 검증 2026-10-12T06:02:09.240Z. 비공개 유지. |
| 20 | `8151a6d0-6f5d-400a-b222-8621647fca8c`<br>public-judgment | 2026-10-12T02:31:03.518Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32125 · 철회 이력과 검색 삭제 검증 2026-10-12T06:02:12.868Z. 비공개 유지. |
| 21 | `b5da354b-96fa-419e-9136-01cc79ab93cb`<br>public-judgment | 2026-10-12T02:45:49.702Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32107 · 철회 이력과 검색 삭제 검증 2026-10-12T06:02:02.514Z. 비공개 유지. |
| 22 | `4b98d33b-c99a-4522-aed9-e3ee97260618`<br>public-judgment | 2026-10-12T03:01:08.038Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32115 · 철회 이력과 검색 삭제 검증 2026-10-12T06:02:22.653Z. 비공개 유지. |
| 23 | `61923dac-e8f6-4852-8b22-7ce31e0495be`<br>public-judgment | 2026-10-12T03:15:49.046Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32119 · 철회 이력과 검색 삭제 검증 2026-10-12T06:02:29.251Z. 정본과 본문이 달라 중복 판정도 보류. 비공개 유지. |
| 24 | `2fb0022d-41ed-4aca-8300-26044f770b0f`<br>public-judgment | 2026-10-12T03:31:08.757Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32135 · 철회 이력과 검색 삭제 검증 2026-10-12T06:02:19.568Z. 비공개 유지. |
| 25 | `f33db9cb-4f72-43d8-a4f8-0dc70e354090`<br>public-judgment | 2026-10-12T04:15:52.375Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 정책 보류 | HJ 32095 · 철회 이력과 검색 삭제 검증 2026-10-12T06:01:46.214Z. 비공개 유지. |
| 26 | `a82ab536-16fc-4fce-bd19-e8b21381315c`<br>public-judgment | 2026-10-12T04:30:56.566Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 검증된 중복 | HJ 32123 · 공식 ID·본문·해시·날짜가 정본 ae6d497c-ecc2-4bd0-b828-2b1702342a4f와 일치. 별칭 재처리 금지. |
| 27 | `d32ef7fa-8817-4a5a-a95f-83031b90d93a`<br>public-judgment | 2026-10-12T06:31:29.165Z<br>`e2e.automatic_approval_review_required`<br>시도 2/8 · 재시도 미기록 | 성공 | HJ 32120 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T07:40:52.531Z |
| 28 | `9afa176d-df73-4fcf-a125-3679d87b1fb3`<br>public-judgment | 2026-10-12T07:01:38.033Z<br>`e2e.automatic_approval_review_required`<br>시도 2/8 · 재시도 미기록 | 성공 | HJ 32122 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:14:03.911Z |
| 29 | `3d9eaa46-b634-4045-9eaa-ed60cfcb2833`<br>public-judgment | 2026-10-12T07:46:12.043Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32089 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:10:20.787Z |
| 30 | `2deda79b-aa8f-4165-9b5e-7d47982990e8`<br>public-judgment | 2026-10-12T10:00:44.381Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32091 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:11:52.911Z |
| 31 | `f93865d3-f222-4136-914a-c334c561659d`<br>public-judgment | 2026-10-12T10:45:38.715Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32092 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T07:41:17.536Z |
| 32 | `039ad37e-9032-4062-9362-7bc97afad370`<br>public-judgment | 2026-10-12T12:15:42.761Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32101 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T07:41:04.223Z |
| 33 | `eca4203a-ec54-4019-b7e0-5bd1b45ecdf5`<br>public-judgment | 2026-10-12T13:00:39.960Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32103 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:11:30.736Z |
| 34 | `c6a7c1a3-fea9-4b5a-a5db-dc1ccb9d2fad`<br>public-judgment | 2026-10-12T19:15:39.904Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32106 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:11:41.848Z |
| 35 | `e49017b1-6686-4010-bbf6-67b43f333d4d`<br>public-judgment | 2026-10-12T20:00:40.049Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32134 · 원문 변경. 현행 공개본은 2026-12-05T09:11:42.757Z에 검증. 과거 입력과의 동등성 미확인. |
| 36 | `b4a943af-f909-440e-8886-817aa2e3bf28`<br>public-judgment | 2026-10-13T00:31:13.643Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32088 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:10:36.942Z |
| 37 | `ad2e7b31-cbca-441e-8050-23614997d359`<br>public-judgment | 2026-10-13T01:30:39.544Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32090 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:12:41.946Z |
| 38 | `432230b3-b989-45ec-a514-02031cb6b14b`<br>public-judgment | 2026-10-13T02:46:08.096Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32100 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T07:41:30.343Z |
| 39 | `85ae16c6-4bc2-4468-a6a0-c424ae4ecb4c`<br>public-judgment | 2026-10-13T03:01:24.818Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32095 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:12:08.645Z |
| 40 | `6e7576bc-ab81-4505-93d9-d8541de4d45e`<br>public-judgment | 2026-10-13T22:30:21.051Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32085 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T07:40:28.579Z |
| 41 | `ed4ea97a-208c-480b-8616-32a42b9b3afe`<br>public-judgment | 2026-10-14T22:30:18.303Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32109 · 공개본은 current이나 Core와 본문·요약이 다르고 세대 검증이 없음. 현행본과 과거 실패의 연결 재검토. |
| 42 | `b76dc38e-48bc-4544-802d-184f5852aae0`<br>public-judgment | 2026-10-19T22:45:19.093Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32141 · 원문 변경. 다른 버전에서 같은 단계 성공 45a8f5f4-6f29-4531-b604-b726489ae5eb. 현행 공개본은 2026-12-05T09:14:15.065Z에 검증. 과거 입력과의 동등성 미확인. |
| 43 | `e26ab626-3003-466b-8f7a-fa65d7aeb593`<br>public-judgment | 2026-10-21T22:30:13.979Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32119 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:12:31.595Z |
| 44 | `5b1cb032-61d9-4def-88a4-9becd7a0fa09`<br>public-judgment | 2026-11-10T09:15:13.547Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32134 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:11:42.757Z |
| 45 | `6a21d91c-e2c6-4872-b293-b83394514d28`<br>public-judgment | 2026-11-12T02:45:13.411Z<br>`e2e.automatic_approval_review_required`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32151 · 후속 승인 및 현행 공개본·검색 일치. 검증 2026-12-05T09:13:29.219Z |
| 46 | `302422dc-4622-4195-a4ef-626434e9a081`<br>public-judgment | 2026-10-12T07:16:02.874Z<br>`e2e.duplicate_official_case`<br>시도 1/8 · 재시도 미기록 | 검증된 중복 | HJ 32086 · 공식 ID·본문·해시·날짜가 정본 dfb6cee1-447b-498c-a5a6-1cc91d3aaddc와 일치. 별칭 재처리 금지. |
| 47 | `af77e12b-618f-46c9-ac08-6d746879b363`<br>public-judgment | 2026-10-12T07:31:05.446Z<br>`e2e.duplicate_official_case`<br>시도 1/8 · 재시도 미기록 | 검증된 중복 | HJ 32114 · 공식 ID·본문·해시·날짜가 정본 724d57d3-723d-4450-ad01-0a049688fc6a와 일치. 제목 문자열은 다름. 별칭 재처리 금지. |
| 48 | `5d7a5a00-20ea-44ab-a993-6ec76ded4881`<br>publish | 2026-10-13T03:15:38.381Z<br>`e2e.staged_publication_failed`<br>시도 8/8 · 재시도 미기록 | 성공 | HJ 32093 · 후속 공개 및 현행 공개본·검색 일치. 검증 2026-12-05T07:40:41.073Z |
| 49 | `1396c51b-26a1-4a27-b7cf-bde2ce9b1912`<br>search | 2026-10-12T10:00:48.866Z<br>`e2e.staged_dead_letter`<br>시도 3/8 · 재시도 미기록 | 성공 | HJ 32114 · 검색 재검증 및 현행 공개본·검색 일치. 검증 2026-11-10T01:08:53.444Z |
| 50 | `f45e6fd1-fad6-4614-8f1f-299b5e75697f`<br>search | 2026-10-12T10:30:45.423Z<br>`e2e.staged_dead_letter`<br>시도 2/8 · 재시도 미기록 | 미해결 | HJ 32119 · 원문 변경. 현행 공개본은 2026-12-05T09:12:31.595Z에 검증. 과거 입력과의 동등성 미확인. |
| 51 | `9d2f4aa7-cdff-4717-9287-7ed3f3a41fd3`<br>search | 2026-10-12T10:45:42.259Z<br>`e2e.staged_dead_letter`<br>시도 1/8 · 재시도 미기록 | 성공 | HJ 32111 · 검색 재검증 및 현행 공개본·검색 일치. 검증 2026-11-10T01:09:38.927Z |
| 52 | `0ac4cadb-5a08-418d-8c6e-265354930df1`<br>search | 2026-10-12T11:00:49.950Z<br>`e2e.staged_dead_letter`<br>시도 3/8 · 재시도 미기록 | 성공 | HJ 32086 · 검색 재검증 및 현행 공개본·검색 일치. 검증 2026-12-05T09:10:55.829Z |
| 53 | `11a033f0-4d9e-4d2a-bf07-46398946c5a5`<br>search | 2026-10-12T11:30:47.691Z<br>`e2e.staged_dead_letter`<br>시도 2/8 · 재시도 미기록 | 성공 | HJ 32094 · 검색 재검증 및 현행 공개본·검색 일치. 검증 2026-12-05T09:11:19.563Z |
| 54 | `9e4b9ed6-4ff3-4185-a318-999b96396009`<br>translate | 2026-10-12T03:45:51.405Z<br>`ingest_stage.translate_skipped`<br>시도 2/8 · 재시도 미기록 | 검증된 중복 | HJ 32109 · 공식 ID·본문·해시·날짜가 정본 448fa96e-7514-4684-8c15-f1f40c135797와 일치. 번역 불필요 처분도 확인. 별칭 재처리 금지. |
| 55 | `77dffce8-e0a4-496a-acae-33eb1b8e9fcd`<br>translate | 2026-10-12T18:30:39.905Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32148 · 원문 변경. 다른 버전에서 같은 단계 성공 77ceccd7-d800-4da6-9cae-d46f27774bba. 현행 공개본은 2026-12-03T13:06:30.192Z에 검증. 과거 입력과의 동등성 미확인. |
| 56 | `27e1318f-77eb-425c-900b-f48572ba57db`<br>translate | 2026-10-12T21:30:39.823Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32110 · 공개본은 current이나 Core와 본문·요약이 다르고 세대 검증이 없음. 현행본과 과거 실패의 연결 재검토. |
| 57 | `c6a47564-ae64-4d25-97f1-acfabc79046d`<br>translate | 2026-10-12T22:30:39.245Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32148 · 원문 변경. 다른 버전에서 같은 단계 성공 77ceccd7-d800-4da6-9cae-d46f27774bba. 현행 공개본은 2026-12-03T13:06:30.192Z에 검증. 과거 입력과의 동등성 미확인. |
| 58 | `a494211a-0d5f-48e6-b10e-69eafa49f3ed`<br>translate | 2026-11-10T03:15:18.271Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32154 · 원문 변경. 다른 버전에서 같은 단계 성공 41c356d2-b940-4f9e-9f12-fce7a01c4a9e. 현행 공개본은 2026-12-04T04:46:34.849Z에 검증. 과거 입력과의 동등성 미확인. |
| 59 | `74bbe944-378d-4587-9b5d-b90688530643`<br>translate | 2026-11-10T03:30:17.231Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32155 · 원문 변경. 다른 버전에서 같은 단계 성공 fe4ec279-ab79-4cec-aa1c-146286a63dfe. 현행 공개본은 2026-12-04T05:01:32.470Z에 검증. 과거 입력과의 동등성 미확인. |
| 60 | `61146009-0c2f-4955-b256-0d29939db77a`<br>translate | 2026-11-10T03:45:18.309Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32152 · 원문 변경. 다른 버전에서 같은 단계 성공 08029d0b-01da-442c-9f98-875b4830e2e3. 현행 공개본은 2026-12-05T09:11:10.458Z에 검증. 과거 입력과의 동등성 미확인. |
| 61 | `d61ebb85-417d-4788-bd4d-8538122af6e6`<br>translate | 2026-11-10T04:00:17.000Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32156 · 원문 변경. 다른 버전에서 같은 단계 성공 81219394-1b49-4ecd-b8ec-450a8a82a5de. 현행 공개본은 2026-12-05T09:12:43.595Z에 검증. 과거 입력과의 동등성 미확인. |
| 62 | `f3153314-cdc8-4399-9d79-6b00ca110d49`<br>translate | 2026-11-10T04:15:15.533Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 미기록 | 미해결 | HJ 32153 · 원문 변경. 다른 버전에서 같은 단계 성공 09d9dc56-072e-4648-8631-90b25e825c63. 현행 공개본은 2026-12-05T09:13:06.479Z에 검증. 과거 입력과의 동등성 미확인. |
| 63 | `60084464-d410-403b-8012-4c75d7d401b9`<br>translate | 2026-11-24T22:15:15.250Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 0 | 미해결 | HJ 32173 · 원문 변경. 다른 버전에서 같은 단계 성공 73ccdc82-b693-4556-a655-910b2acc476b. 현행 공개본은 2026-12-12T01:31:34.358Z에 검증. 과거 입력과의 동등성 미확인. |
| 64 | `1e54229c-ff55-4b91-a5aa-c73b10112abe`<br>translate | 2026-12-01T22:15:17.702Z<br>`ingest_stage.translate_skipped`<br>시도 1/8 · 재시도 0 | 외부 대기 | HJ 32174 · 2026-12-14T03:00:12.883Z 관측. 공식 본문 대기·메타데이터 전용·검토 필요. 원문 확인 전 번역 보류. |

<details>
<summary>스페인 작업별 입력 식별자·종료 이벤트·현재 버전 전체 보기</summary>

| 번호 | 입력 article_id와 종료 이벤트 ID | source_version과 content_hash | 대조한 Core ID와 P3 버전 ID |
| --- | --- | --- | --- |
| 15 | `5f158de3-8033-4a79-b59a-d89452063bee`<br>`7a2286a8-a8c3-492d-9c12-6983699ea587` | 두 값 동일<br>`3db8d26b8920204558530987dbc0f20d942ba2704eeebe287bae7d984e3dddbb` | `5f158de3-8033-4a79-b59a-d89452063bee`<br>31a4eeca-8c01-533e-aa5a-c9a84d5778a0 |
| 16 | `8b828790-1c70-4038-b90b-ee3774147c1a`<br>`cba67db2-e742-461b-8c86-590d2f714ee1` | 두 값 동일<br>`97093dda6e4127739f2e382dde8ccbcf5276e9b1d325ef8968b1322413e45734` | `8b828790-1c70-4038-b90b-ee3774147c1a`<br>00852b7f-a88e-53c5-a0d9-99cb0e34f042 |
| 17 | `4b139529-3431-4794-82e0-e552e91ee195`<br>`97fd414f-4ac7-43bf-b28c-e52f1bdfade3` | 두 값 동일<br>`54cf6498bf2bddbb1868e4839e8f4a9131b5955717af40b041bc3e294d650a19` | `4b139529-3431-4794-82e0-e552e91ee195`<br>f9949304-b763-56f2-a893-a81af6ffe586 |
| 18 | `bac3c408-6e60-4cdb-b489-c3ed06146b71`<br>`4b9accd7-3a17-488a-9dd4-c34ede6b8dcc` | 두 값 동일<br>`2ac575c99dad79f1639167234fcbb866e778a5e85c63555f2cc90e3ff5265e8d` | `bac3c408-6e60-4cdb-b489-c3ed06146b71`<br>3a546105-0621-5a3c-a981-0702d980f998 |
| 19 | `facb3a5f-21d9-4cf4-a936-f63b6c7a2e5c`<br>`34e03486-903b-4639-a067-fb5a7ad3a2b5` | 두 값 동일<br>`ea4ed230aed3a8c0e096fc92466f535da35aa330283d476f341b9416cb4504e7` | `facb3a5f-21d9-4cf4-a936-f63b6c7a2e5c`<br>2daf69f6-8d02-5e4f-a9e1-fad6bea6f0b9 |
| 20 | `fb1d6f9a-aedf-46fd-9f90-e69df37b19c1`<br>`fbbc1af6-71a7-4648-bf82-7a2116845ee8` | 두 값 동일<br>`e73d7b972c06e2c45b5f2b21655cc12ea713f99f5019878312d368db9fea84dc` | `fb1d6f9a-aedf-46fd-9f90-e69df37b19c1`<br>8a92223d-b0fe-5c96-a30c-a63354f59292 |
| 21 | `a314a607-112d-4c52-912f-b7ff51489c0e`<br>`aa97e225-2b5b-40e8-811d-8f9a0a97fb76` | 두 값 동일<br>`c7dce0e5c21b76c7465d0c77c3c82662b43b1943b6dd946ac48a4b31d2418eab` | `a314a607-112d-4c52-912f-b7ff51489c0e`<br>969c85b0-9881-5f83-aec0-4c06256faa12 |
| 22 | `23450418-153b-455b-8aa6-1d750db0da96`<br>`42a10fbc-43e6-43c6-bdee-875bdf34ecdf` | 두 값 동일<br>`96a68dd1edc0ad7695f38c464695ab092e716d54ebd2495ef4dbf737652dece5` | `23450418-153b-455b-8aa6-1d750db0da96`<br>8216a1f2-46aa-51fb-acfe-cdbed620c670 |
| 23 | `4989743b-b2df-41c8-a082-eb0212265d9e`<br>`583785c9-923c-4935-a590-7f8617a6a00f` | 두 값 동일<br>`8d4f8b579ff84134e426c85e0a33fad8ddc213d44b6cb870fd15212867a2a81a` | `4989743b-b2df-41c8-a082-eb0212265d9e`<br>08d75c0c-321c-5ec7-a12b-8ac525cf8e41 |
| 24 | `2ffd5274-9469-4a89-9617-9dd9feed2c7e`<br>`23c75378-302c-4bc2-be47-5e4b81e00d6a` | 두 값 동일<br>`d48a7bcdbb49040eadd0ff986d324972879ce5cd7e7222c4824deb129a08b546` | `2ffd5274-9469-4a89-9617-9dd9feed2c7e`<br>21694fa6-4ec3-52ad-a570-8c9b7d41caf2 |
| 25 | `911de19f-a80d-4702-a2e7-7dfb39b84875`<br>`b9000709-8c1d-4d30-a8dc-b5d73b7e2e95` | 두 값 동일<br>`9173f56f1eac00f95cd1f1094391f3da4f8127b93402b5ce6bd8300f42afd1a6` | `911de19f-a80d-4702-a2e7-7dfb39b84875`<br>6f2fc2b5-c878-569e-adaa-c061b38c75a9 |
| 26 | `43096f36-67dd-4339-8ffc-a30dadd3ad7d`<br>`512484db-8306-46cc-99d1-fde6dc6049c4` | 두 값 동일<br>`aee9879a1c6896337e5ffdb6ad6b85caa2b3f5fe09fc2e0a2585c4e8fef82cf1` | 정본 `ae6d497c-ecc2-4bd0-b828-2b1702342a4f`<br>30c2c6b5-7de9-53e4-add7-5148e1dc81e1 |
| 27 | `a643203c-c5f5-4781-b87f-cc7737b39432`<br>`a8e14a35-533a-4505-a51c-05850f0f0ad4` | 두 값 동일<br>`ffbfd01a450a87015638a3682334dbfd7b3580f9527af5eab6e8cb8ea8d5bf02` | `a643203c-c5f5-4781-b87f-cc7737b39432`<br>6966bc54-132a-5d31-a8af-8ab332e241a2 |
| 28 | `b7adb6ff-61a7-4166-b2a5-d0a9aaa762bd`<br>`4e9b26bb-7f2b-474d-8005-d89652c43235` | 두 값 동일<br>`3a1202c5559a8e5f644aba5637e845b4fbdd3c85fe94e6b47e675ae243e5123c` | `b7adb6ff-61a7-4166-b2a5-d0a9aaa762bd`<br>e82fcfef-4e60-5ad2-a39d-0417d0ff828a |
| 29 | `9c59ffd5-ea4d-4cae-b334-4865cbbf2253`<br>`d38a539f-58d6-473a-a7a3-ef208d25311c` | 두 값 동일<br>`c2eecfb2b640990f22a5d81340a065ed4587320e9bb9ec3fdb97a7240e64624e` | `9c59ffd5-ea4d-4cae-b334-4865cbbf2253`<br>b1d5af5a-e3c0-53ea-a483-c0c62ccfbbbc |
| 30 | `eccd7fae-7606-42e0-808a-2ade103ca0c9`<br>`8720d430-ad40-4da2-bf6b-102a44c01174` | 두 값 동일<br>`2729a79a7c874e7a08c8016fe0e0a5a7d03bc3401e657c761396eaaf8268c305` | `eccd7fae-7606-42e0-808a-2ade103ca0c9`<br>85c0f5f1-51c7-5179-a367-db6f3883c79b |
| 31 | `dfb04619-3a7f-4b82-8405-24d171b2abd3`<br>`36b5ff4e-4f7b-4124-8ee9-87860a3d807d` | 두 값 동일<br>`2d649e091973e6dc5cabdd3b61a28179da0a0572e00a812f2b93466bcd7139d0` | `dfb04619-3a7f-4b82-8405-24d171b2abd3`<br>973f7026-e351-5ed7-afac-e3b81b3059c5 |
| 32 | `e5d20a1e-5d32-40b7-b5ef-d9fc2b1d706a`<br>`8050af6e-7143-41f4-8c8a-0fa9d9f65668` | 두 값 동일<br>`b80c7292a28e3b74e1fe0a5f69fc4cbcbdd48117897c55670f343dcf23ca98d5` | `e5d20a1e-5d32-40b7-b5ef-d9fc2b1d706a`<br>ff48d56e-3e99-5d1f-a30d-4c1b5e6bb97b |
| 33 | `543a9ab4-0fd5-4ed7-ada9-a5b388383093`<br>`4bed005e-27aa-48df-8f30-160150be269d` | 두 값 동일<br>`ea4ed230aed3a8c0e096fc92466f535da35aa330283d476f341b9416cb4504e7` | `543a9ab4-0fd5-4ed7-ada9-a5b388383093`<br>5e4a6b99-98a5-58c7-a518-e65a8dcf9c27 |
| 34 | `807d7d15-fe0d-4379-8773-7062ff0cfd56`<br>`c3d677fe-5830-4500-89b8-24a1b739f1ed` | 두 값 동일<br>`2ac575c99dad79f1639167234fcbb866e778a5e85c63555f2cc90e3ff5265e8d` | `807d7d15-fe0d-4379-8773-7062ff0cfd56`<br>6ad83546-9390-57b1-a639-eb1b09ea7372 |
| 35 | `e33225f2-d2d5-4d58-b568-86831788e81b`<br>`0218c5a1-f427-49bf-bb02-8b5ed9a5e2ef` | 두 값 동일<br>`a1356eb498f4791a24434036df913e5e3b53deca68bec6029b2f85bc9daaa182` | `e33225f2-d2d5-4d58-b568-86831788e81b`<br>e8ce6ae3-b53e-537e-ac7b-61d1b9db2e7c |
| 36 | `2179fced-3130-473a-bfba-5fb5175a8761`<br>`df20b6ed-7b06-4e23-9ab5-78c7fdc5ae3c` | 두 값 동일<br>`c546c492a89aa43fafcb15e5b5a8f28d156012c413dd7b92186895cdde8a28b5` | `2179fced-3130-473a-bfba-5fb5175a8761`<br>79224748-e90e-542e-a395-fbf3dd060366 |
| 37 | `a72a7d68-e720-469a-b074-5a572c9fdcb0`<br>`f2570ad7-be4b-41ea-8aa5-c1d70dcf576b` | 두 값 동일<br>`c0f7842c8e442ab6e1b65ef1d3ee32dbc4feb381ecc227e9f78d32d66e0e80f0` | `a72a7d68-e720-469a-b074-5a572c9fdcb0`<br>35e0d297-1664-5152-a37d-b7113248efb0 |
| 38 | `b6b43d8b-98cf-4fe1-9604-9ee5e09f2624`<br>`9ab06ff0-124e-4d8e-954b-be37f05134fa` | 두 값 동일<br>`59f83e14ac0272be6074f6c084a85b68cfcc3f94bb9bf2bd5c806ab39bd643e6` | `b6b43d8b-98cf-4fe1-9604-9ee5e09f2624`<br>275fe8f1-ec49-52fd-aa61-287054795e59 |
| 39 | `06afbff5-01e5-4e2e-b7f7-ed218810f46c`<br>`21d66ed5-f03a-4d18-b03d-016f3d97bfaf` | 두 값 동일<br>`9173f56f1eac00f95cd1f1094391f3da4f8127b93402b5ce6bd8300f42afd1a6` | `06afbff5-01e5-4e2e-b7f7-ed218810f46c`<br>12b64f90-2ebb-5881-a384-2d4d296ae959 |
| 40 | `500129ec-521b-4747-a580-6e44c23016b8`<br>`a7d5061c-765c-4b32-b15e-13938cb295d3` | 두 값 동일<br>`3db8d26b8920204558530987dbc0f20d942ba2704eeebe287bae7d984e3dddbb` | `500129ec-521b-4747-a580-6e44c23016b8`<br>9c1985a3-6ab9-55f4-a997-f8191aa33df7 |
| 41 | `448fa96e-7514-4684-8c15-f1f40c135797`<br>`a3509a24-b3d2-47db-90c0-f140a8ff5364` | 두 값 동일<br>`e0d89564e5b2e005230c0838855244454be6cae5db598f75ebbb6f7a5bb9c24f` | `448fa96e-7514-4684-8c15-f1f40c135797`<br>6d4b229a-5a59-5f36-a94f-36313f38d45a |
| 42 | `be2d86a5-6c1c-41bf-9063-684e0867837e`<br>`cc65d1e2-c4af-4144-a3a7-07e452aa8469` | 두 값 동일<br>`9b6466630f6dfca055c3bdb43b81e576033d2c9044277a74eb3cbd43eed809d6` | `be2d86a5-6c1c-41bf-9063-684e0867837e`<br>c44a999b-de50-54d7-ad3a-3a05a5386848 |
| 43 | `906a356a-b2bb-4a15-8b9f-79b6ca30d3be`<br>`f97a3a82-fcab-4ca3-9f72-253004f87632` | 두 값 동일<br>`994e97ab37537036adfc6beff7111eeacd3b4a4199ff4508de524b16782892a0` | `906a356a-b2bb-4a15-8b9f-79b6ca30d3be`<br>80be92ac-a14b-5c77-af1b-999316aa95fc |
| 44 | `e33225f2-d2d5-4d58-b568-86831788e81b`<br>`74356070-a6b2-4b5f-91a6-42b817df58a1` | 두 값 동일<br>`b14edfe91e534e0094243d6622e9caef0b0a80ad5c3fccc108ebe2aa17d02a62` | `e33225f2-d2d5-4d58-b568-86831788e81b`<br>e8ce6ae3-b53e-537e-ac7b-61d1b9db2e7c |
| 45 | `c10d71c6-4ac8-4602-804a-721289ecaa03`<br>`63109831-25d3-4878-ba5a-47c448c2ffbf` | 두 값 동일<br>`bef9907b677cfe16ac7c7145d0bdbc9d741906f73a07b8bbe92896a0030ac43f` | `c10d71c6-4ac8-4602-804a-721289ecaa03`<br>064b84f5-7043-583e-ad72-ea03c9958886 |
| 46 | `4db181a0-e676-4f5b-8605-cbcc4d9ca8a3`<br>`55ad05ce-af53-4ae7-9f7e-355d9930db9f` | 두 값 동일<br>`5b4f904bf03844e8bd836d6605429c816d510c1dd1e436bb693834f421a4b8fd` | 정본 `dfb6cee1-447b-498c-a5a6-1cc91d3aaddc`<br>cb4a6156-07b2-5838-a08d-38f410963457 |
| 47 | `28084dcf-d39c-457b-a4ff-c0782539f2ef`<br>`a25c8dd0-05c1-4c4b-998f-9432ab770db5` | 두 값 동일<br>`e8a8d09bbd7629ebd940fba5be1c663b671de27572405691d517b55696005c1e` | 정본 `724d57d3-723d-4450-ad01-0a049688fc6a`<br>d4221c60-28a1-5ee2-ad77-b855ec1e70d9 |
| 48 | `7932d759-18bd-434b-b14a-87c2684a49f9`<br>`abae6cbc-9281-4f51-9f5b-80790ce551c3` | 두 값 동일<br>`b9842400c10fb5d6a6a375b900cc7b99d3ad23a9803a0044fb7786bbb604b1c4` | `7932d759-18bd-434b-b14a-87c2684a49f9`<br>ad272cbe-84ff-569f-a79c-140daa4a8a89 |
| 49 | `724d57d3-723d-4450-ad01-0a049688fc6a`<br>`b79ec4b7-53b2-444a-ad44-7d2a0a2fdc33` | 두 값 동일<br>`e8a8d09bbd7629ebd940fba5be1c663b671de27572405691d517b55696005c1e` | `724d57d3-723d-4450-ad01-0a049688fc6a`<br>d4221c60-28a1-5ee2-ad77-b855ec1e70d9 |
| 50 | `906a356a-b2bb-4a15-8b9f-79b6ca30d3be`<br>`dc2f0215-e02d-4f4d-b356-6c1d38da068c` | 두 값 동일<br>`8d4f8b579ff84134e426c85e0a33fad8ddc213d44b6cb870fd15212867a2a81a` | `906a356a-b2bb-4a15-8b9f-79b6ca30d3be`<br>80be92ac-a14b-5c77-af1b-999316aa95fc |
| 51 | `02b539a7-8607-4a49-a3f9-19356f4eb890`<br>`3c9b0825-9a4f-4fe8-901f-80fdb5cd59d9` | 두 값 동일<br>`588ad8ca575c06d19d965fc57db612a4c6c1ab4e654182a6d2c71c6864fa9948` | `02b539a7-8607-4a49-a3f9-19356f4eb890`<br>7e75c1a9-cc93-5b1c-a673-7a0df5fd7bf3 |
| 52 | `dfb6cee1-447b-498c-a5a6-1cc91d3aaddc`<br>`c473f998-4833-4e8b-bd79-20db21129382` | 두 값 동일<br>`5b4f904bf03844e8bd836d6605429c816d510c1dd1e436bb693834f421a4b8fd` | `dfb6cee1-447b-498c-a5a6-1cc91d3aaddc`<br>cb4a6156-07b2-5838-a08d-38f410963457 |
| 53 | `53d766a7-40c4-4176-9d65-9dfc47b4a56d`<br>`26cd0b61-0586-43df-8ee7-9eacbfa1ecaa` | 두 값 동일<br>`5bf714c7dd4324442da35c084d4b28124674faaceff4cb19b077e8c7e6fb0161` | `53d766a7-40c4-4176-9d65-9dfc47b4a56d`<br>179f8e22-66a7-550d-a300-39a915535a9a |
| 54 | `1d16aaba-01d8-4be9-a6d1-638a1b974d49`<br>`0246e1ea-4a67-4644-968a-9ee728f6ec21` | 두 값 동일<br>`e0d89564e5b2e005230c0838855244454be6cae5db598f75ebbb6f7a5bb9c24f` | 정본 `448fa96e-7514-4684-8c15-f1f40c135797`<br>6d4b229a-5a59-5f36-a94f-36313f38d45a |
| 55 | `c8982dbe-f7e8-4dae-934b-047d7378c8ba`<br>`70fa3ab3-1511-4d98-8acb-990341f15f58` | 두 값 동일<br>`f8f4c1b569ed0cb16cc8baddfddd7f30f245fcc07d9b8760257b9626d702a953` | `c8982dbe-f7e8-4dae-934b-047d7378c8ba`<br>44266c2b-d7a5-50c7-a6e4-db2c50428d89 |
| 56 | `23db1158-ec4f-4499-8000-cf4288f0a723`<br>`22e70dc0-c4ce-4922-b510-f7332edf8f4f` | 두 값 동일<br>`e99df9f33fd9b438225d9d245e42fa55ef038774bea96594dcb0165bd27b0c11` | `23db1158-ec4f-4499-8000-cf4288f0a723`<br>d818bb79-da4b-562d-ad65-c77e433ad0bb |
| 57 | `c8982dbe-f7e8-4dae-934b-047d7378c8ba`<br>`40e1833b-95f0-432d-b1bd-f677d73c8fe5` | 두 값 동일<br>`158a598f3e29a12aa3b97d58e95b775d44c3518256007786dd71f1142d172d12` | `c8982dbe-f7e8-4dae-934b-047d7378c8ba`<br>44266c2b-d7a5-50c7-a6e4-db2c50428d89 |
| 58 | `0165a410-5581-466e-bd6e-16806c4590d2`<br>`747c6663-4087-4b30-ad52-e8e6e385a27c` | 두 값 동일<br>`9ec0a21cba8186a074ad00a90ab2ba0a6e01ff6f281cb2944b222d9908a03572` | `0165a410-5581-466e-bd6e-16806c4590d2`<br>cfa10480-e08e-506c-af93-c8bc54c43d04 |
| 59 | `f7ce44db-9d7c-48fc-8130-7098fe44b88a`<br>`b0e957fb-5fee-4346-8c75-be8a5a5bdc47` | 두 값 동일<br>`cdc55e6e8204acc5c6437917126f0816003e7553e7c60c6dbd2545aebc7e71b9` | `f7ce44db-9d7c-48fc-8130-7098fe44b88a`<br>13ab5dd9-7b66-557d-ab62-9cd9422638f5 |
| 60 | `f9aca50f-952f-446c-bb46-2a738443a4de`<br>`8e6fcab2-bbdd-462d-be76-b0d8dd29fd40` | 두 값 동일<br>`e7e8e3519a0fac9c478b63ce862374b4f08fda54ba05a062f9105aefb561ccb4` | `f9aca50f-952f-446c-bb46-2a738443a4de`<br>95864d23-f946-58c3-ae88-fe0218e8a3c0 |
| 61 | `73938362-5e0f-4695-8dd5-5528d28586e4`<br>`8ad31a7f-8ddf-4dd5-a6c7-d1693606e06c` | 두 값 동일<br>`91367ebb0155275de8f4b655bd64ebabd252fc576edce374c13928731689dfb9` | `73938362-5e0f-4695-8dd5-5528d28586e4`<br>f74624a6-bba4-5559-a116-63fc4e84584b |
| 62 | `b2989269-6779-4b3b-ba12-6c348a4cb62c`<br>`837969c8-5268-4857-a85e-792406fadda9` | 두 값 동일<br>`014e6afa1e8d96c42a408c869d66ef40a3557b042c3ce1046667c8f38b255715` | `b2989269-6779-4b3b-ba12-6c348a4cb62c`<br>925c1eac-5377-5273-a5e0-a61d9a816f4a |
| 63 | `733f744a-b363-4c0a-9965-60a87472fdc2`<br>`15f3d75b-050b-43ee-a3e6-c162c44c9156` | 두 값 동일<br>`573ebb221ba90d8889aecab5b7a9259a91d67adb250ebe254f6b6ff8a55ec498` | `733f744a-b363-4c0a-9965-60a87472fdc2`<br>631491b7-e624-558b-a449-da7d8e191747 |
| 64 | `21fb794b-98cb-453e-9feb-03117c7826a4`<br>`0a28d80b-0743-4cfd-bc85-d0a4235c1fa9` | 두 값 동일<br>`e40049802a1da7470c47adb3e6e99c33343ab37da8f1aeb013d2d9a2addec62e` | `21fb794b-98cb-453e-9feb-03117c7826a4`<br>공개본 없음 |

</details>

## 프랑스 5건 · `fr-conseil-constitutionnel`

| 번호 | 작업 ID와 단계 | 종료 시각과 원인 | 분류 | 대조 결과와 후속 조치 |
| --- | --- | --- | --- | --- |
| 65 | `a5c2ea16-8c90-4c66-8236-9bc128367e2e`<br>discovery | 2026-12-11T23:30:20.269Z<br>`ingest_stage.discovery_failed`<br>시도 8/8 · 재시도 1 | 미해결 | legifrance.invalid_decision_identity. 다음 정기 요청 0dc86fdb-99cc-4d39-ac23-7c35880fa9ab 성공. 실패한 날짜의 개별 목록·범위 회복 미입증. |
| 66 | `9e63a041-6d6e-44fc-b6a3-075923d3139b`<br>discovery | 2026-12-12T23:30:19.966Z<br>`ingest_stage.discovery_failed`<br>시도 8/8 · 재시도 1 | 미해결 | legifrance.invalid_decision_identity. 다음 정기 요청 0dc86fdb-99cc-4d39-ac23-7c35880fa9ab 성공. 실패한 날짜의 개별 목록·범위 회복 미입증. |
| 67 | `642d92d6-5729-42c2-ac1c-d688d53554b5`<br>search | 2026-11-28T00:00:15.043Z<br>`e2e.public_api_unavailable`<br>시도 3/8 · 재시도 0 | 성공 | 검색 재검증 및 현행 공개본·검색 일치. 검증 2026-12-01T04:59:20.226Z |
| 68 | `a5e4da18-434c-4588-8397-fbdfb2cf71a4`<br>search | 2026-10-16T00:01:06.305Z<br>`e2e.staged_dead_letter`<br>시도 3/8 · 재시도 미기록 | 미해결 | 원문 변경. 현행 공개본은 2026-12-01T04:59:14.597Z에 검증. 과거 입력과의 동등성 미확인. |
| 69 | `36935005-b133-4879-b387-690cb1f8c869`<br>search | 2026-10-24T00:15:14.563Z<br>`e2e.staged_dead_letter`<br>시도 5/8 · 재시도 미기록 | 성공 | 검색 재검증 및 현행 공개본·검색 일치. 검증 2026-12-01T04:59:14.597Z |

<details>
<summary>프랑스 작업별 입력 식별자·종료 이벤트·현재 버전 전체 보기</summary>

| 번호 | 입력 article_id와 종료 이벤트 ID | source_version과 content_hash | 대조한 Core ID와 P3 버전 ID |
| --- | --- | --- | --- |
| 65 | `scheduled-discovery:fr-conseil-constitutionnel:1:default`<br>`f9724239-2b53-4794-b81a-c3007da9c922` | `discovery-request-v1:2026-12-11`<br>`7de48f4c1f26460f14d2500e94107453c739d77d13e49b639da240c859815383` | 연결 미확인 |
| 66 | `scheduled-discovery:fr-conseil-constitutionnel:1:default`<br>`2e49dc63-5215-4a4a-a241-d2da1fd38be2` | `discovery-request-v1:2026-12-12`<br>`7de48f4c1f26460f14d2500e94107453c739d77d13e49b639da240c859815383` | 연결 미확인 |
| 67 | `d8b5ca89-34bc-420c-8ab5-dfd43d74efa7`<br>`9b045bb0-8797-4623-a80a-6ed65cb9987e` | 두 값 동일<br>`10978b2bfd2214aa029645bc67789c16c4fe5e64daa152a920fd9034dab67638` | `d8b5ca89-34bc-420c-8ab5-dfd43d74efa7`<br>bfdfc52f-6805-50d8-a05c-07dd41179c0d |
| 68 | `bfb93fc9-edd7-4495-a40c-aaafaeaad99b`<br>`8765cf7b-df52-43e6-b35d-565ea2a01dbd` | 두 값 동일<br>`1e5bc6ccce0e06955cbaaceebd10fd21c9c5be8d799db010e2fe38251ee9e03c` | `bfb93fc9-edd7-4495-a40c-aaafaeaad99b`<br>b4b4f6ba-7716-5d25-aa4a-5832f6e8de60 |
| 69 | `bfb93fc9-edd7-4495-a40c-aaafaeaad99b`<br>`c1ae509e-7187-4ac4-987f-5e68c9f01e67` | 두 값 동일<br>`648a6fffb2c5ac05b4964f4b341042868cb17bc7f7edfd5ab4699494aba4ea2f` | `bfb93fc9-edd7-4495-a40c-aaafaeaad99b`<br>b4b4f6ba-7716-5d25-aa4a-5832f6e8de60 |

</details>

### 프랑스 다음 주기 교차 확인

12월 13일 21:00 UTC 요청은 21:15:24.449 UTC에 종료됐다. 스냅숏 관측 74개 중 예약은 7개였다. 아래 6건은 후속 검색 성공 작업과 현행 Core 세대·원문 해시 및 검증 결과가 일치한다. 예약과 신규 공개는 모집단이 다르다. 두 실패 요청의 개별 복구 증적으로 합산하지 않았다.

| Core ID | 검색 작업 ID | 현재 버전 ID | 검증 시각 |
| --- | --- | --- | --- |
| cab9c194-4b73-4f38-bf9c-aa9b0100c393 | af4bd72a-83b4-4662-a736-a1a03f20878c | dd1b5a01-43ff-54e7-a91a-1cd7afdff159 | 2026-12-14T01:01:30.466Z |
| c0ff00bb-85b6-475b-9cd0-a52de32a3281 | 34b59e8d-9a0c-4e9c-aeb6-06474475339d | 17323156-4925-5c5f-aae9-feeef62ba1d4 | 2026-12-14T01:16:29.216Z |
| 7fb930d1-29be-43da-8aa3-c7ea63b85dc2 | c57a4b21-1c6c-41b8-84ab-8c8c2a091506 | 73e2a86b-0b65-50f1-a75d-34dc6cea14c1 | 2026-12-14T01:31:29.387Z |
| 78320fb6-5264-4250-ad9c-ae130f477170 | 100761ca-a78b-42e9-8493-7a58b5a89d98 | ad06b1b3-ad94-59f3-aeff-14f671c234d6 | 2026-12-14T01:46:29.133Z |
| 769acaef-f635-4743-bd06-5582aa2173c6 | bf13557e-cc32-4a9c-9159-8bbda042bcb3 | e624964d-293d-51e7-ade3-c702ccd27503 | 2026-12-14T02:01:31.548Z |
| be6b0b1e-198f-4034-916d-8563097be738 | 45727e91-820c-4f85-b19b-50960bf43031 | 963fe232-7649-55d9-a0ea-1225b69a408d | 2026-12-14T02:16:30.102Z |
