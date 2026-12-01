# WorldCons 운영 안정화 P2 — 2026-12-01

## 범위 및 기준
- 기준 커밋: `a5fac3c6b4cfee409951c60d3da1dfca1f8bb052`. P0/P1 전용 작업공간에서 수행. 원본 개발 트리, 운영 승인 정책, 기존 공개 버전은 변경하지 않음.
- P2는 누적 오류의 사실관계 확인, 증거 보존, 안전한 운영 복구 및 코드 수정. P3 운영 배포 및 재검증은 별도 승인 단계. **운영 복구까지 전부 완료된 것으로 판단하지 않음.**
- 작업 전 D1 Time Travel bookmark 확보: Core `00000767-00000004-00005134-34764ac58d2ae0b9d217087de69f55ff`, Ingest `000006a8-00000000-00005134-d0717cbc0c0cb1a1e40333a1decf6c2f`. 계정의 복구 가능 기간 정책에 따름.

## M1 — 78개 과거 dead-letter 전수 감사
R2 `worldcons-artifacts/operations/worldcons/p2/20261201/dead-letter-inventory.json`에 78개 개별 작업, 현재 Core 상태, generation, Search/FTS 수량, 판정 근거 저장. GET 재조회 일치. 원본 실패 작업 삭제 또는 상태 일괄 변경 없음.
| 분류 | 건수 | 처분 |
|---|---:|---|
| 현재 공개 및 검색 일치(관리 generation verified 또는 legacy index 일치) | 27 | 과거 오류 보존 |
| 승인·정책 검토 | 32 | 승인 우회 금지, 검토 대기 유지 |
| 기존 철회 | 11 | 철회 상태 유지 |
| 중복 제외 | 3 | 별칭 원본/기존 처리 보존 |
| 실제 검증 미완료 | 3 | 프랑스 2개 article, 아래 참조 |
| 공식 원문 재검증 | 2 | 동일 독일 2 BvR 1702/26 과거 실패, 신규 일반 crawl 예약 |
| 미분류 | 0 | 전수 분류 완료 |

프랑스 2026-340 L (bfb93fc9-edd7-4495-a40c-aaafaeaad99b), 2026-6575 AN (d8b5ca89-34bc-420c-8ab5-dfd43d74efa7): 현재 P3 published, Search/FTS 각각 1, 공개 cclrag2 검색 exact query 200 및 대상 ID 일치, 상세 API 404 (NOT_FOUND, route does not exist). 두 실제 slug는 `--` 포함. provider route 및 별도 SLUG_PATTERN이 이를 거부함. 내부 연속 하이픈 허용, 시작/종료 하이픈·슬래시·밑줄 거부 유지. 상세 및 source-text 정상/미공개 회귀 테스트 추가. 배포 전 verifier 재시도 반복 금지.

P3 배포 후 절차:
1. 현재 generation/outbox/receipt, 실제 배포 버전 및 public detail/search identity 재조회. 두 대상 모두 현재 검증 fence 16, outbox fence 1, attempt_count 8/8을 관측. 변경되면 새로운 실제 fence로 재평가.
2. `lib/cloudflare/e2e/verification-redrive.ts`의 `redriveSearchVerification` 및 실제 `verifySearchRepair` 실행. 현행 outbox ID: `e7fb1b6bda490e3b69d8054a03d1b16686b9f3f1d742d014344b144d350382de`, `057c890a0e686302c7a12a30631c314e7f15d16d083cf454ca14ba08a1bb57e6`. 최신 API deploymentRef로 실제 API 응답/immutable approval/version/fingerprints 검증 후 completed_verified. 기존 human approval·P3 승인·Search budget 변경 금지.
3. 관련 stage 이력은 보존하고 후속 검증 결과 기록. 실제 검증 완료를 확인한 뒤에만 남은 물리 search DLQ 메시지의 정확한 본문/identity/fence를 대조하고 개별 정리.

## M2 — 물리 DLQ
- 초기 집계 crawl 3, search 2. 실제 peek 결과와 D1 job의 idempotency key, sourceVersion, contentHash, article ID, stage, fence를 비교.
- crawl의 세 메시지 `b8873af920e018e8c4c18c5058ff8451`, `7d4b8506d1e91d6519cdfb093e70c45d`, `975c898ce336719865b091a2d94b486a`: 실제 job succeeded, fence 증가 및 completion/result_ref 확인. R2 `operations/worldcons/p2/20261201/dlq/<id>.json`에 본문 및 job 보존 후 GET 일치, 정확한 peek ref별 purge 성공. Queue 전체 purge 미실행. 후속 crawl backlog 0.
- search DLQ 2: `13db9fd1d71103feba8dd7deec65dc94`, `60f344f2f44f4dc164544838ceee9b79` 모두 d8b5ca89 관련 job 642d92d6-5729-42c2-ac1c-d688d53554b5. `operations/worldcons/p2/20261201/dlq-retained/<id>.json`에 보존 및 GET 일치. 실제 verifier 완료 전 삭제 금지.

## M3 — 장기 원문 미수집 후보 12건
### 완료 5건
- US 0b9e2e05-d8c4-42fd-b2e0-b05fa1ec1823 / 26a388_q86b.pdf: exact canonical URL의 Core 원문 8,915자, translated, sourceUrlVerified/sourceTextAvailable=true. officialPdf SHA256 및 R2 PDF 파일 존재/크기 63,361 bytes 확인. 후보만 CAS fetched 전환.
- US eea51c2e-379a-4b6c-85f0-0b4bccae8d8d / 26a308_pok0.pdf: exact canonical URL의 Core 원문 37,179자, translated, sourceUrlVerified/sourceTextAvailable=true. 단 officialPdf 신규 provenance 필드는 없음. 기존 확보 상태에 따라 legacy 후보만 fetched 전환, 신규 PDF 검증했다고 주장하지 않음.
- ES bb33ac69-d219-4703-b43b-c44ee93da2d8 / Show/0: 유효한 HJ 판결 식별자 아님. Core metadata_only 보존, legacy 후보 CAS ignored, 오류 SPAIN_INVALID_HJ_ID. 새 수집에서도 차단.
- DE 2415897e-f522-43f6-99c9-c8e5e616d664 (2 BvE 4/26, 45회) 및 87c30ba6-f0f4-4653-be01-c615f6925609 (2 BvQ 47/26, 44회): [BVerfG 공식 사건 공지](https://www.bundesverfassungsgericht.de/DE/Verfahren/Ausgew%C3%A4hlte%20Neueing%C3%A4nge/vs_2021/Ausgew%C3%A4hlte%20Neueing%C3%A4nge_2021.html)에서 2026-07-09 가처분 신청 각하와 BVerfGG §32(5) 2문에 따른 결정 이유 별도 전달 명시. 검증된 공개 전체 본문 없음. 무기한 legacy 재시도에서 CAS ignored, BVERFG_REASONS_SEPARATELY_TRANSMITTED. 이후 일반 공식 발견은 차단하지 않음. 영구 미공개 단정하지 않음.
- R2 `operations/worldcons/p2/20261201/legacy-candidate-dispositions.json` 및 `germany-recovery-plan.json` 변경 전 기록 저장 및 읽기 검증. Core 기사/승인/요약 데이터 변경 없음.

### 신규 일반 crawl 등록 5건 (실제 성공 미확인)
공식 도메인에서 판례 URL 색인 확인, 직접 본문 요청은 403. 신규 원문 검증을 기존 일반 staged crawler에 맡김. 기존 후보와 Core exact/docket 충돌 및 active crawl 여부 확인 후 R2 후보 payload 원문 보존, 기존 idempotency key 계약, bounded attempt=8, pending 등록. sourceUrlVerified, sourceTextAvailable, publishable 모두 false로 시작; 공식 ECLI/원문 게이트가 진짜 검증할 때만 변경. Queue 직접 발송, 스케줄 변경, 승인 우회 없음.
| 사건 | 신규 crawl job ID |
|---|---|
| 2 BvR 1702/26 | 56ee29be-7cbe-57c2-aa0f-fddbb86c40a4 |
| 1 BvR 1811/26 | 5efc8b98-e4ac-5be9-8075-9882c11a5af8 |
| 1 BvR 349/26 | 9d7d2b90-11df-5d12-a2b3-688ad05fcc7e |
| 2 BvR 1286/25 | da90a3f3-00c7-5b45-9cf8-238c8967ffad |
| 2 BvR 1588/26 | e406b57c-1cbf-5fc6-adb5-0fb045104e51 |
모든 source_version `operator-p2-official-recheck:2026-12-01`, 최종 확인 pending 5. 정상 원문 검증/normalize result UUID, 공식 ECLI, source_text_ready 확인 후에만 기존 후보 CAS fetched 처리. 실패 시 실제 사유 보존. 기존 동일 사례 dead-letter 2건은 역사 증거 유지.

### 미확정 2건
- 47cff05b-50c6-421a-b04c-cec2c0d223a6, 2 BvR 1097/22: 기존 404 및 직접 공식 주소 접근 실패.
- d4a0447c-4d44-44ba-a7b8-bc2b2f375966, 2 BvR 1430/26: 기존 404 및 직접 공식 요청 403.
공개 원문 존재·부재를 단정할 근거 부족. legacy retrying 유지, 성공·영구 실패로 강제 변경 없음. 합계 legacy retrying 7 (신규 일반 crawl 진행 5 + 불확정 2).

## M4 — 수집 신뢰성
- US 공식 2026 Term slip-opinion list 2건 (2026-10-14, 2026-11-09) Core 등록 확인. 최근 8일 신규 발견 0은 이 목록 기준 정상. US review 정책은 유지.
- 11/24~12/1 KST 관측 FR 8 scans / observed 44 / items 44, ES 8 scans / observed 557 / items 557, pending 0. 해당 제한된 수집 창의 발견 journal 증거이며 각국 전체 역사 corpus 검증 아님.
- ES 12/1 observed 70: covered 66, reserved 4. 32146/32149은 실제 succeeded normalize result `f2d0716e-c7d6-4f0b-9e3f-90c7289fd7cb`, `cbe99053-ee25-4596-93bf-b949b10d0bdc`의 ACTION URL 형식으로 이미 존재, source_text_ready. 32127은 existing refresh, 32148은 metadata-only로 처리됨. normalized lineage에서 Core UUID 및 canonical HJ identity 검증 후 기존 등록 연결, 신규 snapshot에서 중복 예약 방지. 0번/타 호스트 candidate 차단. 기존 7일 recheck 및 review gate 유지.
- 독일은 제한된 발견 창에서 하루 1개 선택; 전체 후보 무누락 증거가 아님. 404/410 legacy error codes도 동일 주간 cooldown/52회 제한 로직에 포함. 명시적 retryable 및 정책 차단은 terminal recheck 대상 아님.
- FR/ES 독립적인 전체 공식 사이트 원문 대조는 수행하지 않음; 공식 수집 snapshot에 한정.

## 검증
- `pnpm exec tsx --test tests/e2e-p0-m5-discovery.test.ts tests/cclrag2-provider-route.test.ts tests/e2e-p0-m4-verification.test.ts`: 64/64.
- `pnpm test:ingest-stages`: 60/60.
- `pnpm test:native-crawler`: 42/42.
- `pnpm test:m8`: 62/62.
- 합계 228/228 실행 결과, 실패 0, skip 0. `pnpm m8:typecheck`, `git diff --check` 통과. 초기 신규 slug fixture 1건은 실제 fixture slug를 설정하지 않아 실패했으며 fixture를 정확한 slug로 수정 후 전체 통과.
- P3에 필요한 실운영 검증/복구는 위 절차로 이어가며 새 배포 없이 P2 전체 운영 완료 주장 금지. 기존 P0/P1 미배포 상태 및 P0 `scripts/check.ts` baseline 문제 유지. 신규 원격 push/Worker 배포/새 DB 마이그레이션 없음.

