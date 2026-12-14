# WorldCons M5 신규 공개 판례 임베딩 자동 연계

2026-12-14 KST 기준. 작업 기준은 `b55df441b5e91fd2c2667755546a9b878a8a8365`다. 이 문서는 로컬 구현과 시험, 운영 읽기 전용 관찰을 구분한다. 배포와 운영 정기 실행은 아직 검증하지 않았다.

## 운영에서 확인한 범위

- 21시 20분 인계 수치는 공개 2,491건, 엄격한 현행 공개 버전 증적 누락 3건, 대기·오류·임대 0건이다. 인계 시점에 `gemini-embedding-001`의 공급자 대기와 임대도 없었다. 전체 집계를 다시 실행하지 않았다.
- 운영 Core의 최근 캐시 outbox 64행을 제한 조회했다. 누락된 프랑스 공개 3건의 승인 증적과 Core 입력 해시가 있고 복구 대장 행은 없었다. 공개 시각은 12월 14일 10시 45분, 11시, 11시 15분경이다. D1은 381행 읽기와 0행 쓰기를 보고했다.
- 21시 36분 기준으로 구현된 72시간 선별 SQL을 그대로 감싸 종류별 수만 집계했다. 운영에서 `missing` 3건, `pending` 0건, 134행 읽기, 0행 쓰기, `changed_db=false`였다. 선별을 통과한 뒤에도 Root가 승인 해시와 현행 상태를 다시 확인한다. 실제 벡터 존재, 생성 필요량, 완료 시각은 아직 알 수 없다.
- 운영 AI·Vectorize·R2 호출, 운영 DB 쓰기, 수동 Workflow, 강제 재시도, Preview, 배포, 커밋, push, merge를 하지 않았다. 특정 판례 ID를 코드에 넣지 않았다.

## 정상 실행

| 시각 | 실행 내용 |
| --- | --- |
| 매시 01·04·07·10·13·16·19·22·25·28·31·34·37·40·43·46·49·52·55·58분 | Ingest의 기존 분 단위 작업과 단계 배차가 끝나면 Core에서 선별 SQL 한 번을 실행한다. 최근 30분을 본다. |
| 위 시각 중 01·16·31·46분 | 같은 선별의 outbox 범위를 72시간으로 넓힌다. 기존 3건도 이 경로에서 자연스럽게 선별될 수 있다. |
| 매시 00·15·30·45분 | 기존 15분 주기 배차·복구와 M8 Watchdog 등을 그대로 실행한다. M5를 중복 실행하지 않는다. |
| 매일 10시 30분 KST, UTC 01시 30분 | 기존 `embedding-backfill` 큐와 Workflow가 전체 준비 상태, 누락 복구, 최대 160건의 순환 재검증, 지연 확인과 정기 heartbeat를 담당한다. |

운영 환경, M8 스케줄러 활성화, 유효한 허용 목록과 `embedding-backfill` 허용을 모두 요구한다. M5는 기존 내부 서비스 바인딩으로만 연결한다. 후보가 없으면 RPC·큐·D1 쓰기·R2·Vectorize·AI 호출이 없다. 후보가 있으면 직렬로 대기 확인 최대 8건, 누락 처리 최대 6건을 각각 한 번 요청한다. 각 요청은 45초가 지나면 다음 항목을 시작하지 않는다. 이미 시작한 외부 작업에는 별도 시간이 들 수 있다.

정상 공급자와 소량 유입에서는 공개 후 다음 실행까지 통상 3분 이내, 제출 후 다음 확인까지 약 3분이다. 가시성이 늦으면 다음 실행에서 다시 확인한다. **15분은 운영 목표**다. 트리거 누락, 선행 작업 지연, 대기열, 임대, 공급자 제한, 승인 변경, Vectorize 반영 지연에 따라 초과할 수 있다. 한꺼번에 최근 64행을 넘거나 장시간 중단된 경우에는 정기 복구가 필요할 수 있다.

## 선택 근거와 안전 조건

1. 공개와 현행 버전 교체는 P3 트랜잭션에서 `article_cache_outbox_p3`를 기록한다. 초기 공개 시각은 버전 교체 때 유지될 수 있다. `article_cache_outbox_p3_claim_idx`에서 `available_at` 역순 최대 64행을 먼저 제한하고 공개 ID·개정·판례·버전을 대조한다. 전달 완료도 포함한다. 캐시 전달 상태, 시도 횟수, 소유권은 바꾸지 않는다. 캐시 재시도로 과거 행이 다시 들어와도 현행 조건을 다시 검사한다.
2. `published_embedding_repairs_v1_due_idx`에서 다음 시각이 NULL이 아니고 현재부터 15분 뒤까지인 최대 64행을 별도로 읽는다. 이미 제출한 건은 재제출 기한 전에도 확인한다. 기한이 지난 뒤에도 증분 경로는 확인만 하며 계속 보이지 않으면 확인 간격을 15분으로 늘린다. 일반 오류는 재시도 시각과 5회 상한을 지킨다. 두 범위를 먼저 제한해 합친 뒤 현행 유효 증적과 임대 중인 행을 제외한다. 전체 준비 상태 조회와 운영자 대량 복구는 호출하지 않는다.
3. 현행 증적은 판례·버전·본문 해시, Gemini 공급자와 모델, 1,536차원, 소문자 16진수 64자리 입력 해시, 유효한 생성 시각을 대조한다. 이미 유효하면 오래된 확인 시각만으로 재선정하지 않는다. 물리 벡터와 실제 입력 해시의 정기 재검증은 계속 매일 수행한다.
4. Root는 지정된 버전과 공개 개정, 소유권 스냅샷만 받는다. 공개 적격성, 심사·주의 상태, 현재 원본 연결을 검사한다. 관리 대상은 E2E 현행 세대, P3·V4 헤드, 승인 증적과 버전에서 재계산한 승인 키를 대조한다. 관리 필수 소스에 헤드가 없으면 거부한다. 대상 선점, AI 호출 직전, 제출 의도 기록 전후와 증적 일괄 커밋에서 현행 상태와 임대 증표를 확인한다. 변경·철회 시 과거 응답으로 새 공개를 인증할 수 없다.
5. 요약 단계의 기존 문서 임베딩을 비공개 R2 경로 `stages/private-embedding-repair-v1/{articleId}/{inputHash}.json`에 조건부 저장하고 재조회한다. Core 증적은 요약 저장의 조건부 갱신에 포함한다. 공개 전에는 이 경로로 공개 벡터나 공개 증적을 만들지 않는다. 요약 단계의 임베딩 실패는 요약을 막지 않는다. 비공개 캐시에는 벡터와 생성 정보가 남을 수 있다.
6. 공개 단계에서는 불변 버전의 실제 입력을 해시한다. 기존 벡터, 동일 판례의 이전 불변 버전과 입력이 정확히 일치하는 벡터, 무결성을 확인한 R2 캐시를 우선 사용한다. Core의 해시와 시각만으로 벡터 값을 복원할 수 없다. 재사용할 바이트가 없는 기존 3건은 각각 최초 생성이 필요할 수 있다. 가변 Core 입력이 다르면 해당 Core 증적은 덮어쓰지 않는다.
7. 판례 임대 120초, 공급자 임대 60초, 신규 생성 신호 제한 25초, 공급자 실패 시 최소 1시간과 더 긴 Retry-After를 유지한다. 생성 전후의 네트워크 장애와 저장 실패는 외부 서비스 전체에 걸쳐 원자적으로 처리할 수 없다. R2 저장 전 장애가 나면 이후 생성이 다시 필요할 수 있다.
8. 제출 의도를 먼저 남긴 뒤 Vectorize에 등록한다. 다음 실행의 `pending`은 `maxNew=0`이며 AI·재등록 없이 메타데이터와 벡터 값을 확인한다. 확인되면 D1의 조건부 일괄 쓰기로 공개 증적과 `verified_at`을 함께 남긴다. 일일 경로의 기한 후 제한된 복구는 유지한다. 철회나 권한 상실로 확인할 수 없는 과거 대기·오류는 임의로 삭제하거나 성공 처리하지 않는다. D1과 Vectorize 사이에 발생한 변경은 외부 등록 자체를 취소할 수 없으므로 현행 증적과 물리 상태를 구분한다.

기존 Core 0028까지의 테이블과 인덱스, 트리거, 버킷, 서비스만 쓴다. 스키마·바인딩·cron·큐 설정 변경이 없다. M5는 정기 heartbeat, MasterDash 판정, 검색 동기화, 검색 검증 영수증을 쓰지 않는다. P3-M3 완료 상태와 [M1 정합성 경보](worldcons-parity-m1-20261214.md), [M2 국가별 간격과 배차](worldcons-staged-throughput-m2-20261214.md), [M4 실패 69건의 관리대장](worldcons-dead-letter-m4-20261214.md)을 보존한다. M3 최종 정기 검증은 별도다.

## 로컬 비용과 시험

로컬 Miniflare의 Workerd D1에 Core 스키마와 승인·소유권 트리거를 올렸다. 로컬 호환 날짜는 2026-09-20이다. 합성 자료와 모의 공급자·버킷·Vectorize를 사용했다. 다음 수치는 M5 선별부터 해당 단계 결과까지 D1의 `rows_read`, `rows_written`을 합한 값이다. 자료 준비, 기존 분 단위 작업, 요약, 정기 경로, 외부 서비스 비용은 제외했다.

| 조건 | SQL 문 | 읽기 행 | 쓰기 행 |
| --- | ---: | ---: | ---: |
| 공개 이력 없음 | 1 | 1 | 0 |
| 과거 판례·공개·버전·증적·outbox·대장 각 5,000행, 대상 없음 | 1 | 8 | 0 |
| 관리 대상 신규 1건 생성·제출 | 12 | 115 | 10 |
| 1건 가시성 대기 | 6 | 72 | 3 |
| 1건 가시성 확인과 증적 커밋 | 10 | 90 | 11 |
| 최근 유효 증적 1건 | 1 | 15 | 0 |
| 과거 5,000건의 outbox 시각을 최근으로 이동, 상한 64행 적용 | 1 | 452 | 0 |

정상 간격이면 하루 480회다. 과거 5,000건만 있는 표본의 빈 실행 비용을 단순 환산하면 하루 SQL 480문, 읽기 3,840행, 쓰기 0행이다. 운영 비용은 유입과 대기, 쿼리 계획에 따라 달라진다. 요약의 신규 생성 시에는 기존 생성 외에 공급자 선점·해제, 캐시 확인과 조건부 저장·재조회 비용이 있다. 로그의 `newCalls`는 증분 처리의 논리적 생성 횟수이며 공급자 내부 라우팅이나 요약 호출까지 합친 청구 건수와 다를 수 있다.

| 실행 묶음 | 통과 |
| --- | ---: |
| `pnpm test:embeddings` | 82 |
| M8, 단계별 처리, E2E P0 M1~M5, 공개·검색 관련 추가 회귀 | 481 |
| 합계 | 563 |

신규 18건을 첫 묶음에 포함했다. SQLite에서 요약 저장 → 자동 승인 → P3 공개 → 전달 완료 outbox → 실제 선별·복구 함수를 연결했다. 요약의 1회 생성 뒤 추가 AI 0회와 등록 1회, 중복 실행·응답 유실·공개 변경·철회·권한 경합·지연 가시성·공급자 제한을 검증했다. Workerd D1에서도 중복 선점, 캐시 복구, 대기 기한, 정기 재검증, 벡터를 읽는 도중의 실제 P3 철회와 증적 커밋 차단을 확인했다. 서비스 경계는 로컬 어댑터로 연결했다.

두 번째 묶음은 다음과 같이 실행한다.

```powershell
$scripts = (Get-Content -Raw -Encoding utf8 package.json | ConvertFrom-Json).scripts
$groups = 'test:m8','test:ingest-stages','test:e2e-p0-m1','test:e2e-p0-m2','test:e2e-p0-m3','test:e2e-p0-m4','test:e2e-p0-m5'
$tests = @($groups | ForEach-Object { $scripts.$_ -split ' ' } | Where-Object { $_ -like 'tests/*.ts' })
$tests += 'article-publication-p3 m11-core-publication-write-authority us-manual-approval-publication spain-date-only-republication ingest-stage-canary embedding-query-gate d1-vector-search' -split ' ' | ForEach-Object { "tests/$_.test.ts" }
pnpm exec tsx --test --test-concurrency=4 @tests
```

두 시험 묶음 모두 실패·건너뛰기 0건이다. `pnpm typecheck`, `pnpm m8:typecheck`, `pnpm check`, `git diff --check`를 통과했다. 추가 검사에서 기준 커밋의 Ingest 타입 파일에 기존 프랑스 비밀 바인딩 두 개와 모드, Workflow 두 개의 선언이 빠져 있었다. 기존 설정에서 `pnpm m8:types`로 다시 생성해 `pnpm m8:types:check`를 통과했다. 비밀 값은 읽지 않았다. 변경된 TS와 생성 선언을 포함한 ESLint는 오류 0건이다. Root의 기존 익명 기본 내보내기와 미사용 변수 경고 두 건, 기본 제외된 생성 파일을 포함할 때 나오는 미사용 린트 지시문 경고 두 건은 남겨 뒀다.

`pnpm build:vinext`, `pnpm exec wrangler deploy --dry-run --config dist/server/wrangler.json`, `pnpm m8:dry-run`이 통과했다. 압축 크기는 Root 1,957.43 KiB, Ingest 2,331.02 KiB다. 빌드의 브라우저 자료 갱신과 일부 경로 자동 분류 경고는 남아 있다. 실서비스 배포나 공급자 부하 측정은 포함하지 않는다.

## 변경 파일

| 파일 | 역할 |
| --- | --- |
| `lib/ingest/published-embedding-incremental.ts` | 범위 제한, 현행 적격성 및 소유권 확인 |
| `lib/ingest/published-embedding-repair.ts` | 대상 고정, 임대·공급자 보호, 증적 커밋, 비공개 캐시 |
| `lib/cloudflare/summary/d1-summary-drain.ts` | 요약에서 생성한 벡터 보존과 Core 조건부 쓰기 |
| `worker/index.ts` | Root 서비스 RPC 및 요약 바인딩 연결 |
| `workers/async-pipeline/src/published-embedding-scheduled.ts` | 시각·허용 조건, 확인과 생성 분리, 결과 검사 |
| `workers/async-pipeline/src/index.ts` | 기존 분 단위 작업 뒤 호출 및 오류 격리 |
| `workers/async-pipeline/worker-configuration.d.ts` | 기존 프랑스 연동 설정과 일치하도록 Wrangler 타입 재생성 |
| `tests/published-embedding-incremental.test.ts`, `package.json` | SQLite·Workerd 회귀 시험과 기본 임베딩 시험 등록 |
| `docs/operations/worldcons-published-embedding-m5-20261214.md` | 이 운영 기록 |

## 컨트롤러 배포와 관찰

1. 검토한 변경과 현재 활성 버전, Core 0028, 서비스 바인딩, R2·Vectorize, M8 허용 목록, 국가별 소유권 설정을 확인한다. [M4 배포 기록](worldcons-dead-letter-m4-deploy-20261214.md)의 Root는 `c02e3034-0e4b-4517-a32c-5a3f924ed1d2`, Ingest는 `6e76cbde-7961-40f6-84c9-803b1d675482`였다. 실제 직전 버전과 참조를 별도로 기록한다.
2. Root를 먼저 배포해 전용 RPC와 비공개 캐시를 활성화한다. 실제 구현 커밋과 확인한 Root 버전으로 Ingest의 `WORLDCONS_E2E_DEPLOYMENT_REF`를 기존 절차에 따라 맞춘 뒤 Ingest를 배포한다. 기존 Root에는 신규 RPC가 없으므로 순서를 지킨다.
3. 정상 시각의 `published_embedding_incremental` 로그에서 `admitted`, `newCalls`, `cached`, `reused`, `submitted`, `awaitingVisibility`, `verified`, `failed`, `stoppedReason`을 확인한다. 빈 실행은 로그가 없다. `pending`에서 신규 호출과 등록은 모두 0이어야 한다. RPC 장애는 `published_embedding_incremental_failed`로 기록한다. 즉시 반복 호출하지 않는다.
4. 첫 확대 시각과 이후 확인 시각에 기존 3건의 현행 버전·해시, 대장 상태와 증적 시각을 제한 조회한다. 미해결이면 버전 변경, 승인, 임대와 대기 기한을 먼저 확인한다. 검색 검증·단계 배차·M1 경보·M4 관리대장과 다음 10시 30분 정기 결과도 따로 관찰한다. 이전 경보와 heartbeat를 수정하지 않는다.
5. 승인 불일치, 중복 생성·등록, 읽기 급증, 공급자 장애나 기존 작업 영향이 나타나면 Ingest부터 직전 버전으로 복원한다. 진행 중인 RPC와 임대를 확인하고 필요하면 Root와 배포 참조를 직전 쌍으로 복원한다. 스키마 롤백, 큐 비우기, 대장·캐시·증적 삭제, 수동 재시도는 필요 없다. 기존 정기 경로에서 남은 대기와 누락을 확인한다.
