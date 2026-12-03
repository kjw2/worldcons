# WorldCons 수집 안정화 P3 — 진단 개선 배포 완료

완료일: 2026-12-04 (KST)

## 완료 판정

전날 원격 명령 시간 초과로 끝내지 못했던 P3 검증을 재개하여 관련 시험, Root/Ingest 타입 검사, 새 Vinext 빌드, 양쪽 Worker dry-run, 실제 배포와 운영 API 확인을 완료했습니다. 원격 Git 조회와 명령 실행이 정상 응답하는 것을 확인했으며, 서버 재시작이나 접근 범위 변경은 하지 않았습니다. 전날 지연의 정확한 원인은 확정하지 않았습니다.

| 항목 | 결과 |
| --- | --- |
| ingest-stage 회귀시험 | 84 통과, 실패 0, 취소/건너뜀 0 |
| Root 타입 검사 | 통과 |
| Ingest 타입 검사 | 통과 |
| Vinext 새 빌드 | 통과 |
| Root generated-config dry-run | 통과 |
| Ingest dry-run | 통과 |
| 실제 진단 API 확인 | 10개 확인 항목 모두 통과 |
| 공개 검색·상세 | 스페인 AUTO 55/2026 및 독일 ECLI 사례 정상 |

전날의 SQL 보조검증 27개에 더해 이번에는 전체 관련 TypeScript 시험과 실제 D1/API 경로를 검증했습니다.

## 구현과 호환성

- Pending을 due/deferred/exhausted로, lease를 active/expired/missingExpiry로 구분합니다.
- 서버가 만든 observedAt을 시각 비교 기준으로 사용합니다.
- oldestPending은 시각이 도래하고 시도 예산이 남은 pending의 생성 시각 기준입니다. 실제 우선순위 실행 순서를 의미하지 않습니다.
- 만료/누락 임대는 별도로 보여 주며, 진단 조회가 작업을 재획득하지 않습니다.
- GET의 jobId는 stage 및 dead_letter 상태와 함께 정확한 작업을 제한합니다. 기본 최신 목록은 최대 50개입니다.
- exact-ID GET에서도 counts와 분류는 stage 전체를 나타냅니다.
- 하나의 observedAt은 원자적 DB 스냅샷을 뜻하지 않습니다. status와 category는 별도 SELECT입니다.

기존 사용처를 app/components/lib/scripts/workers/tests에서 검색했습니다. jobId를 보내면서 전체 목록을 기대하는 관리자 UI 사용처는 발견되지 않았습니다. 인증, POST 재처리, fencing, 자동 승인 정책은 수정하지 않았습니다.

## 커밋과 실제 배포

| 구분 | 값 |
| --- | --- |
| 진단 코드 커밋 | `224f12db563f33274e5a86f80e540b3866411bda` |
| Ingest 검증 참조 커밋 | `35ae4761fe8906d152a960bb78e170b18ca8b4ff` |
| Root Worker 버전 | `ca009954-30f0-44da-aa54-b0e46e92ca96` |
| Ingest Worker 버전 | `46e78a24-4604-4101-9fa4-1d74247891f3` |

Root는 2026-12-04 05:59:09 KST, Ingest는 06:01:10 KST에 배포되었으며, Cloudflare 배포 API에서 각각 단일 버전 100%를 확인했습니다.

Ingest의 Root 검증 참조:

```text
git:224f12db563f33274e5a86f80e540b3866411bda;worldcons:ca009954-30f0-44da-aa54-b0e46e92ca96
```

Root의 비밀값을 제외한 바인딩/변수는 변경 0개였습니다. Ingest는 위 검증 참조 1개만 달라졌습니다. 양쪽 compatibility date/flags와 비밀 바인딩 이름 목록은 일치했고, Ingest의 기존 cron 8개도 그대로였습니다. 비밀값 자체는 조회하거나 비교하지 않았습니다.

원문 2,000자 미만 자동 승인 거부 조건을 삭제한 기존 변경은 유지됩니다.

## 운영 진단 API 실측

Worker 응답 기준 2026-12-04 06:01:20 KST에 확인했습니다. 운영자 PC 로그의 최상위 로컬 시각은 Worker 시각과 차이가 있어, 이 문서의 운영 시각은 Worker 응답 및 Cloudflare API 시각을 사용했습니다.

- 7개 stage 모두 HTTP 200 및 서버 observedAt 반환.
- 모든 stage에 pending 3분류와 lease 3분류가 정수로 반환.
- public-judgment 기본 목록은 55개 이력 중 최신 50개 반환.
- 현재 목록 순위 55번인 `ad2369d1-b3c8-414d-a316-c2e8fc898eb3`는 기본 목록에 없고 정확한 jobId 조회에서는 1개 반환.
- exact-ID 조회에서도 stage의 deadLetterCount는 55 유지.
- 같은 ID를 crawl stage로 조회하면 빈 목록 반환.
- 인증 없는 요청은 HTTP 401.

이 확인은 GET으로 수행했습니다. 운영자 재처리 POST나 기존 이력 삭제를 실행하지 않았습니다.

## 공개 기능 확인

- AUTO 55/2026 검색에서 공식 HJ 32148 문서를 확인하고, 해당 문서의 상세 조회가 full/current/available인지 확인했습니다. 같은 번호의 SENTENCIA 55/2026과 구분했습니다.
- `ECLI:DE:BVerfG:2026:es20261202.2bve001525`는 exact-case 검색으로 `germany-neuris-kvre467392601` 한 건을 반환했고 상세도 full/current/available이었습니다.
- 새 판례를 강제로 발행하지 않고 기존 공개 판례로 확인했습니다.

## 대기 상태와 다음 수집 정비

06:03:21 KST 조회에서 06:00에 생성된 프랑스·스페인·독일 discovery 요청 3개가 pending이었습니다. 모두 시도 횟수 0, next_attempt_at 도래, 오류 코드 없음입니다. 진단 API는 이를 due=3으로 표시했습니다. 유효/만료/누락 lease는 0이었고 기존 dead-letter 이력은 80개였습니다.

전날 80개 작업 대사의 49개 공개 문서 연결 이력과 31개 다른 조건 분류는 별도 대사 기록에 있습니다. 이번 배포가 그 31개 조건을 해소하거나 기존 실패 이력을 삭제한 것은 아닙니다.

다음 수집 정비 대상은 공식 메타데이터 검토 조건이 남은 문서의 현재 공식 근거 대조, 불완전 원문 회복, NeuRIS 식별 충돌 해소입니다. 저장된 검토 플래그만으로 사람 승인이 필수라고 단정하지 않습니다.
