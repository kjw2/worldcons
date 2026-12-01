# WorldCons 운영 안정화 P0 — 2026-12-01

## 범위
- P0-M0 기준 상태/복구점, M1 자동 발행 적격성, M2 국가별 watchdog, M3 native Workflow heartbeat.
- P1~P3 작업(실제 검색 누락 복구, 공개 정합성/격리 37건, 번역 1건, DLQ, 전수 수집 복구, 운영 배포)은 수행하지 않는다.
- 승인/검토/공식출처 gate는 완화하지 않는다. 운영 D1/R2/Queue에 가짜 데이터를 넣거나 직접 상태를 바꾸지 않는다. 배포·push 금지.
- 기존 feat/worldcons-ai-gateway-p3 HEAD 0ba2398256ccc736fb883bf3cd70eab330d5f229 및 미커밋 27개를 보존한다.
- 격리 브랜치 fix/worldcons-ops-p0-20261201, 기준 e31f6130c4d67e53d81950f57eea318d6860c3ca. 소스/테스트만 추출했으며 제외된 대형 아티팩트는 skip-worktree로 관리한다.

## Production 기준 (2026-12-01 08:40 KST)
- 정기 crawler-daily 06:00:54~06:00:57 complete, US 발견 0·실패 0. 독일/프랑스/스페인은 staged discovery 수행. 독일 HTTP 525 1회 재시도 성공.
- 06:50 publication-drain status degraded: selected=1, published=0, failed=1, article 876038b1-911f-4ecb-9c35-d9d4356001e6 (DE 2022-09-17), publication_d1.transition:ineligible. review_state=summarized, lifecycle_review_state=needs_review. 00:50 및 반복 watchdog 동일 오류.
- Watchdog source-silent DE/FR/ES 오탐, heartbeat 5종 이전 GitHub 경로 상태 노후화. P5 parity=37 (불일치+격리), review age 장기. 해당 실제 경고를 숨기지 않는다.
- Core 2470, published 2425, Search/FTS 2424, pending translation 1, staged dead_letter 78, physical DLQ 5, legacy retrying candidates 12.
- D1 4개 Time Travel bookmark 조회 성공. exact bookmark는 로컬 복구 증빙 파일에 별도로 저장한다(영구 백업이나 복구 시험 완료를 의미하지 않음).
- 기존 production versions: worldcons 6e2b8156-d0d4-4057-82c6-35ed9342e43d; worldcons-ingest 98ec4374-109c-4341-8d54-c6120b91709e. Cron 및 production vars 이전 보고서 확인.

## 검증 목표
M1: 후보/개별 발행/Watchdog probe의 공통 적격성 및 소유권 계약. 실제 authority를 완화하지 않고 permanent ineligible 반복 호출 방지. 경합·재시도·검토/콘텐츠 변경에 대한 회귀시험.
M2: 실제 ownership에 따라 US native 및 DE/FR/ES staged discovery/후속 작업의 근거를 구분; 정상 discovery와 실제 downstream 실패/정체를 분리, 0건 정상·실패·미실행·조회 불가·paused 및 진짜 backlog 경고 검증.
M3: 실제 scheduled Workflow instanceId, 시작/완료/실패, retry/replay/late completion 안전성, on-demand catalog 구분, 정확한 cadence 및 missing/failure 검증. 구형 기록을 가짜 성공으로 덮지 않는다.
P0 completion: 로컬 구현/관련 회귀/타입 검증, 변경 범위 및 근거 기록, 경로 지정 checkpoint commit. 운영 배포 및 실운영 검증은 계획의 P3-M2/M3에 남는다.

## P0 구현 및 로컬 근거

- **M1 자동 발행.** 일괄 선택, 개별 발행, Watchdog probe가 같은 SQL 적격성 및 소유권 규칙을 사용한다. 운영 기준의 `review_state=summarized` 및 `lifecycle_review_state=needs_review` 조합은 선택에서 제외되며, 검토나 콘텐츠가 갱신되면 다음 실행에서 다시 판정한다. US와 보호 소스 및 관리 generation은 기존 승인 경로를 사용한다. Core 트랜잭션의 assertion이 후보 행과 버전 및 발행 head를 확인하며, 경합 시 요청 이력과 outbox를 함께 보호한다. 로컬 테스트는 해당 운영 사례를 재현하고, 검토 변경 및 콘텐츠 변경 경합과 동시 재시도를 검증한다.
- **M2 소스별 Watchdog.** 현재 배치 설정에 따라 US는 예약 native 실행 기록을 읽고 DE·FR·ES는 예약 discovery job과 발견 건수를 읽는다. 신규 예약 discovery job에는 별도 식별자를 사용하며 기존 기록은 정확한 UTC 예약 시각과 기존 요청 식별자가 일치할 때 증거로 사용한다. 하루 주기에서 2시간이 지난 슬롯의 부재와 정상적인 0건 완료를 구분한다. discovery 완료는 후속 예약 처리, stage 작업, outbox 상태와 별도로 표시한다. 일시 정지 중에는 예약 부재와 신선도 경보를 유예하고 기록된 실패, 대기열, P5 parity 및 review 경보는 표시한다.
- **M3 native Workflow heartbeat.** Ops의 추가 마이그레이션 `0003_native_workflow_runs.sql`에 예약 슬롯과 실제 Cloudflare `instanceId`를 저장한다. Workflow checkpoint에서 시작, 완료, 실패를 기록하며, 이전 슬롯의 지연 완료와 같은 인스턴스의 중복 기록이 최신 결과를 덮어쓰지 않는다. Watchdog은 실제 UTC cron을 사용한다. Watchdog과 관리자 작업은 15분 주기, 번역과 발행은 6시간 주기, crawler·embedding·관리자 상태·analytics 보존 작업은 하루 주기다. 15분 작업에는 시작 유예 5분, 나머지에는 15분을 적용한다. 기존 GitHub heartbeat와 주문형 catalog는 예약 슬롯 판정에 사용하지 않는다. MasterDash는 기존 응답 필드에 native 실행 상태를 제공한다.

운영 적용 순서와 실운영 검증은 P3에서 진행한다. Ops 마이그레이션을 Worker 전환 전에 적용해야 하며 최초 native 예약 슬롯은 실제 실행에서 채운다. 이 체크포인트의 검증은 로컬 fixture에 한정한다.

로컬 회귀 213건이 통과했다. 발행/승인, staged pipeline, native Workflow 및 기존 heartbeat 경계, Watchdog, MasterDash, D1 마이그레이션 검증을 포함한다. 전체 `scripts/check.ts`는 기준 커밋의 `/admin` 페이지에 `AdminOperationsOverview`가 없다는 기존 단언에서 실패한다.

독립 운영 대조: 2026-11-30 21:00:39 UTC의 legacy default discovery 3건(DE/FR/ES)을 읽기 전용으로 확인했다. 위 M2의 초기 구현에서 정확한 초 일치 조건을 보완하여 기존 기록은 예약 분 및 UTC 일자, default 요청 식별자를 함께 확인하며, 명시적 신규 예약 기록이 있으면 우선한다. 과거 default 기록은 예약 분에 근거한 호환 추론이므로 명시적 예약 lineage와 동일한 수준의 증거는 아니다. 수동 기록이 다른 분에 생성되면 예약 증거로 인정하지 않는다. 회귀 fixture에 39초 지연 및 명시적 실패 우선 사례를 추가했다. D1에서 동적 LIKE 패턴이 거부됨을 확인하여 고정 문자열 prefix/suffix 비교로 교체했고, 운영 SELECT 결과 3개국 succeeded, rows_written=0을 확인했다. 새 자동 발행 후보 SELECT는 eligible_count=0, rows_written=0이다.

독립 최종 검증: `pnpm exec tsx --test tests/watchdog-d1.test.ts tests/m8-publication-recovery.test.ts tests/native-workflow-heartbeat.test.ts` 10/10 PASS, `pnpm m8:typecheck` PASS, `git -c core.whitespace=cr-at-eol diff --check` PASS. 초기 구현의 213건 중 중복되는 핵심 테스트를 보완 후 재실행한 결과이며 합산하지 않는다. 운영 마이그레이션, 배포, push는 수행하지 않았다.
