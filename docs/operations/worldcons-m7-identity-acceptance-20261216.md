# WorldCons 공개 정보 정정과 M7 운영 재검증

2026년 12월 16일, 한국 표준시 기준. [직전 정정과 대조 결과](worldcons-m7-corrections-20261216.md)에서 남긴 프랑스 10건, 독일 신규 공개 2건, 독일 기존 소유자 2건과 스페인 검색 연결 4건을 확인했다. 시각은 운영 DB와 HTTP 응답, Workflow에서 읽었다. 실행 ID 안의 시각은 UTC다.

## 프랑스 정정 공개

[검토 대상과 해시](worldcons-m7-reviewed-releases-20261216.json)를 고정했다. Légifrance 결정일, 원문 제목, ECLI와 보관 원문을 대조했다. 실행 중에도 보관 자료의 바이트 수와 SHA-256, 공개 버전과 이전 상태를 확인했다. 날짜는 결정일 기준이다. 기존 URL과 이전 버전을 유지했다. URL에 들어 있는 과거 날짜는 변경하지 않았다.

| 사건과 원문 | 이전 값 | 정정 날짜 또는 번호 | 공개 차수 | 공개 | 검색 확인 | 벡터 확인 | 공개 후 벡터 확인(초 올림) |
|---|---|---|---:|---|---|---|---:|
| [2026-1233 QPC](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000055127821) | 2026-11-27 | 2026-11-20 | [3](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-11-20-decision-n-2026-1233-qpc-du-20-novembre-2026-m-maide-n-information-des-represent-457ce5) | 18:59:24 | 18:59:27 | 19:06:00 | 397 |
| [2026-335 L](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054998626) | 2026-10-15 | 2026-10-08 | [4](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-10-08-decision-n-2026-335-l-du-8-octobre-2026-nature-juridique-de-certaines-dispositio-47bcbf) | 18:59:57 | 19:00:00 | 19:03:40 | 223 |
| [2026-1223 QPC](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054952966) | 2026-09-24 | 2026-10-01 | [3](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-09-24-decision-n-2026-1223-qpc-du-1er-octobre-2026-m-magomed-s-composition-du-tribunal-f78f4b) | 18:59:58 | 19:00:00 | 19:06:00 | 362 |
| [2026-169 ORGA](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054998622) | 2019-169 | 2026-169 ORGA | [3](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-10-08-decision-n-2019-169-orga-du-8-octobre-2026-nomination-de-rapporteurs-adjoints-au-e18c2e) | 18:59:45 | 18:59:47 | 19:06:00 | 376 |
| [2026-16 LOM](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054998623) | 2026-16 | 2026-16 LOM | [3](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-10-08-decision-n-2026-16-lom-du-8-octobre-2026-dispositions-relatives-aux-controles-en-3d0d34) | 18:59:59 | 19:00:01 | 19:06:01 | 362 |
| [2026-910-1 DR DC](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054952974) | 2026-910-1 | 2026-910-1 DR DC | [6](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-08-14-decision-n-2026-910-1-dr-dc-du-14-aout-2026-17ff6f) | 19:00:11 | 19:00:13 | 19:07:14 | 424 |
| [2026-910-2 DR DC](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054952975) | 2026-910-2 | 2026-910-2 DR DC | [6](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-08-14-decision-n-2026-910-2-dr-dc-du-14-aout-2026-0ba9c0) | 19:00:11 | 19:00:13 | 19:06:00 | 350 |
| [2026-15 LOM](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054952967) | 2026-15 | 2026-15 LOM | [4](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-08-06-decision-n-2026-15-lom-du-6-aout-2026-b53a02) | 19:00:12 | 19:00:15 | 19:07:15 | 423 |
| [2026-9 LP](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054617308) | 2026-9 | 2026-9 LP | [4](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-07-09-decision-n-2026-9-lp-du-9-juillet-2026-fe3d03) | 19:00:13 | 19:00:15 | 19:07:14 | 421 |
| [2026-7 RIP](https://www.legifrance.gouv.fr/cons/id/CONSTEXT000054293154) | 2026-7 | 2026-7 RIP | [3](https://worldcons.cclib.workers.dev/articles/france-fr-conseil-constitutionnel-2026-06-17-decision-n-2026-7-rip-du-17-juin-2026-a8018f) | 19:00:14 | 19:00:16 | 19:07:15 | 421 |

- 공개 이력은 건별로 하나만 늘었다. 본문 10건은 직전 공개본과 동일하다. 2026-1223 QPC는 서로 다른 내부 편집본과 공개본을 분리해 유지했다. ORGA는 원어 제목과 요약 내 원어 사건 표기에서 연도를 바로잡았다. 다른 9건은 요약도 이전과 같다. 2026-9 LP는 사전 처리 승인 상태를 확인하고 승인 전환 이력을 남겼다.
- 프랑스 사건번호에서 ORGA, LOM, DR DC, LP, RIP와 하위 번호를 구분했다. 1er 날짜 처리를 보완했다. 과거 잘못된 날짜 세 건의 직접 원인을 모두 같은 파싱 오류로 단정하지 않는다.

## 독일 공개와 검토 시점

기존 공개 두 건은 보관 원문, 판례 식별자, 검색 작업의 성공 이벤트와 실행 번호를 확인한 뒤 승인 근거와 검색 세대를 연결했다. 공개 시각과 버전, 공개 이력 1건씩을 유지했다. 아래 검색 성공은 당시 작업의 시각이고, 현행 검색 검증은 이번에 확인한 시각이다. 승인 기록은 자료와 공개본의 일치 여부를 자동 검증했다는 의미다. 법률적 정확성이나 사람의 승인으로 기록하지 않았다.

| 사건 | 공개 | 검색 성공 | 승인 근거 기록 | 현행 검색 검증 | 기존 벡터 확인 |
|---|---|---|---|---|---|
| [1 BvQ 68/26](https://worldcons.cclib.workers.dev/articles/germany-de-bverfg-2026-11-19-beschluss-vom-19-november-2026-940c84) | 06:12:34 | 06:13:34 | 18:59:44 | 18:59:46 | 06:19:20 |
| [1 BvR 548/26](https://worldcons.cclib.workers.dev/articles/germany-de-bverfg-2026-10-21-beschluss-vom-21-oktober-2026-926c3e) | 10:15:32 | 10:18:29 | 18:59:58 | 19:00:01 | 10:17:47 |

- 06:05:16.441 발견 완료부터 원래 검색 성공까지 각각 498.505초, 15,192.850초다. 두 번째 건은 실제 경과 시간이 두 시간 목표를 초과했다. 06:08:45.769 번역 실패부터 10:06:05.443 검토 후 재처리까지 14,239.674초를 뺀 적격 시간은 953.176초다. 재처리 기록은 `ffd62a5d-0549-477e-80aa-bc62ebe045f7`이다.
- 대시보드는 발견 작업 생성부터 재므로 최장 경과 15,509초, 검토 대기 제외 1,269초를 표시한다. 초 단위 표시는 소수점 이하를 버린다. 이 지표는 새 승인 증거를 확보한 시점까지의 시간이 아니다. 이후 신규 공개에서 동시 기록 여부를 따로 확인해야 한다.

## 수집 경로별 검증

| 출처 | 발견 | 기존 처리 | 예약 | 확인한 내용 |
|---|---:|---:|---:|---|
| 독일 | 17 | 9 | 8 | 기존 소유자 2, 사후 검증한 검색 2, 별도 종료 기록 4 |
| 프랑스 | 72 | 71 | 1 | 기존 소유자 1 |
| 스페인 | 88 | 61 | 27 | 원문 대기 20, 기존 검색 7 중 같은 세대 3과 다음 세대 4 |
| 미국 | 1 | 1 | 해당 없음 | 기존 수집 경로에서 변경 없음 |

- 독일 KVRE467492601, KVRE467482601은 보관된 정규화 자료의 바이트 해시와 기존 웹 공개본의 주소·버전·해시를 대조했다. 스페인 HJ 32138·32152·32153·32168은 양쪽 세대의 검색 증거, 같은 공개 이력, 연속 차수와 직전 버전·세대의 명시적 연결을 확인했다. 여섯 건을 새 공개 실적에 더하지 않았다.
- 19:00:22 대시보드에서 단계별 수집 세 곳 모두 완료였다. 독일 판정 불명 2건과 스페인 4건은 모두 해소됐다. 이때 새 임베딩 10건은 반영 전이었다. 19:00 정기 점검은 19:00:26에 위반 없이 끝났다.
- 누적 종료 61건 중 복구 28, 중복 5, 열린 이력 28이다. 열려 있는 정책 보류 12, 외부 대기 4, 후속 버전 대체 12는 재처리하거나 강제 종결하지 않았다. 스페인 원문 대기 20은 당일 단계 집계다. 별도의 종료 이력과 합산하지 않는다.

## 배포와 시험

- 구현 `230d7ce0`과 수집 판정 `d9f06264`를 순차 푸시했다. Root `e7db8417-8dd9-4761-a854-b726d81232ef`, Ingest `dbc76ef7-487f-4631-bbdc-1c1a6da983a9`에 각 100%를 배포했다. 바인딩 이름과 종류, 점검 대상 설정은 Ingest의 배포 참조 갱신 외에 변동이 없었다. 참조는 두 번째 커밋과 해당 Root 버전이다.
- 개별 실행은 `worldcons-operator-canary-v1`의 `verify-reviewed-publication`으로 처리했다. 대상과 검증 해시는 고정했다. 12건의 승인 증거와 현행 세대, 공개 버전, 검색 확인 기록의 승인 키가 일치했다. 독일 과거 작업 ID와 실행 번호, 성공 시각은 그대로 유지했다.
- 운영 사본과 원문으로 공개 전 시험 14건을 통과했다. 12건 각각 원문이 없을 때 거부, 마지막 쓰기 실패 시 롤백, 정상 실행과 재실행, 검색 노출을 확인했다. 공개 전용 시험은 이전 버전 상태를 전제로 한다. 별도 수집 판정 시험 63건, [M6 시험](worldcons-integrated-health-m6-20261215.md)에 프랑스를 더한 54개 파일의 통합 시험 666건이 통과했다. 통합 시험에서 실패·취소·건너뜀은 0건이고 162.192초 걸렸다. 회차별 중복을 합산하지 않았다.
- 양쪽 타입 검사와 변경 파일 ESLint, 웹 빌드, 두 Worker 모의 배포와 Git 공백 검사를 통과했다. Core 마이그레이션 29건을 확인했다. 미적용·누락·거부가 없고 이번 실행에서 적용한 변경도 없다.

## 최종 대조

- 19:07:28 Core의 현행 공개본, 해당 버전의 임베딩 산출물과 검증 기록은 각각 2,493건이다. 변경 전후에 Core 공개 목록, 검색 문서, 전문 색인, Vectorize의 ID를 전부 대조했다. 각 집합은 2,493개로 중복·누락·초과가 없었다. 벡터 목록은 1,000개, 1,000개, 493개로 나누어 읽었다. 벡터 값과 버전 정보는 대상 18건만 읽어 1,536차원과 현행 버전 ID를 확인했다.
- 프랑스 새 버전의 벡터 검증은 공개 후 222.454~423.338초 걸렸다. 10건 모두 목표인 900초 이내였다. 자동 처리 6건과 별도 지정한 나머지 4건을 확인했다. 후자 4건은 기존 벡터를 재사용했다. 새 버전이 인덱스에 나타난 뒤 1건, 5건, 4건씩 확인한 작업에서 생성·재제출·실패는 없었다.
- 19:07:39 [운영 대시보드](https://worldcons.cclib.workers.dev/api/masterdash/health)는 **healthy**였다. [수집 상태](https://worldcons-ingest.cclib.workers.dev/health)와 함께 HTTP 200이었다. 네 출처 모두 성공했고 경보, 단계 지연, 배차·연결 실패, 멈춘 정기 작업이 없었다. 현행 공개 임베딩 누락·대기·실패·미해결은 각 0건이다. 일반 조회의 누락 15건은 모두 검증된 공개 전용 버전이다.
- 일반 공개 API와 CCLrag2 연동 API에서 18건 각각 상세와 사건번호 전문 검색을 실행했다. 72개 응답이 모두 HTTP 200이었다. 사건별로 대상 ID가 검색 결과에 한 번 나왔고 두 API의 제목·날짜·사건번호가 각각 맞았다. 복수 번호의 독일 사건은 대표 번호로 조회했다.

## M7 수락 상태

운영 재검증은 마쳤다. [최종 수락 기준](worldcons-integrated-verification-m7-20261215.md) 중 실제 실행을 더 관찰해야 하는 항목은 남겨 둔다.

| 구분 | 확인 결과와 후속 확인 |
|---|---|
| M1 정합성 | [후속 관측](worldcons-m7-watchdog-followup-20261216.md)에서 10:00·10:15 실제 경보 2건의 상세 기록과 이후 36회의 정합성 경보 해소를 확인했다. |
| M2 처리 시간 | 독일 2건의 적격 처리 시간은 목표를 충족했다. 두 건 모두 승인 근거는 사후에 연결했다. 한 건은 복구 공개가 단계별 판단보다 56.274초 앞섰다. 다음 신규 공개에서도 순서와 최초 승인·검색 연결을 확인한다. |
| M3 프랑스 | 요청 제한 후 09:01 재시도 성공과 이후 정기 점검을 확인했다. 12월 17일 05:17 첫 후속 일일 검사에서 최신성을 대조해야 한다. |
| M4 종료 이력 | 즉시 확인할 경보 0건이다. 열린 기록 28건은 각각의 근거에 따라 유지한다. |
| M5 임베딩 | 10:30 정기 실행에서 160건을 재사용해 검증했다. 생성·제출·실패는 없었다. 새 프랑스 공개본의 반영 시간은 위 표에 별도로 기록했다. |
| M6 통합 상태 | 05:17 일일 점검은 가용 상태로 강제 위반 0건이었다. 공식 원문 미제공 건의 최장 재확인 경과 154,007초는 경고 기준 129,600초를 넘었다. 해당 시점은 당일 06시 수집과 저녁 배포 전이다. 다음 06시 수집에서 네 출처의 처리 경로와 경보를 다시 확인한다. |
