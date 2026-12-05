# 2026-12-05 독일 NeuRIS 수집 오류 복구 완료

최종 운영 확인: 2026-12-05 13:29:35 KST. 작업 범위는 당일 독일 정규화 실패 2건이다. 스페인 P3-3 35건의 미커밋 교정안은 이번 배포에 포함하지 않았다.

## 1. 2 BvR 524/24 외 2건 — 동일 판례 연결

- 기존 공개 소유자 65c31d36-ebbe-4d49-bdd7-6ee83f3bb343, 공개 버전 8144ef8c-cc1a-50c3-ae60-c6374da12fc6.
- ECLI ECLI:DE:BVerfG:2026:rk20261008.2bvr052424, 동일 주문 및 78개 번호 문단, 정규화 판결 이유 60,242자 일치.
- Workflow de-website-duplicate-20261205 완료. 원래 normalize job 4336833d-770c-4c12-95d9-04c8dfc14b45 실제 Queue 재처리 succeeded, attempt 2, 12:03:06.974 KST. 기존 공개 버전 유지, 신규 기사 생성 없음.
- 증거 stages/private-neuris/bverfg-verified-website-duplicate-v1/d5e1642186b2c82bcdedf922cc9518c9c85cacea1f435af8cf7d383379bfb194.json.

## 2. 2 BvE 15/25 — 공식 별개의견 보완

- 소유자 efc69a14-641f-4475-8a64-89eb16ea16d4, ECLI ECLI:DE:BVerfG:2026:es20261202.2bve001525, 결정일 2026-12-02.
- 최신 NeuRIS API HTTP 200에도 별개의견 필드 제목 144자만 존재. 재판소 웹사이트 HTTP 200, 전체 65,676자, 보관본과 해시 일치.
- 기존 불변 공개 원문 49,115자를 그대로 접두부로 유지하고, 구분 개행 2자 및 공식 별개의견 본문 13,162자(번호 문단 17개, 서명 포함)를 추가. 새 공개 원문 62,279자.
- 이전 공개 버전 4ebf133a-4bba-5a3e-ab91-c8f97dcf75df 및 원래 NeuRIS release, AI 결과, Core seal 보존.
- 신규 공개 버전 ae417004-f5b6-5111-a0f9-af1328a84022, revision 2, generation e9a62ee045dc017e60bb446757deb7fd9238e8dd2b5e379927495661ae5c5222.
- Workflow de-dissent-supplement-20261205-balanced 완료. Search 문서 1개, FTS 1개 갱신 및 projection verified=true. 공개 상세 HTTP 200, 전문검색 HTTP 200, 정확한 소유자 1건, 별개의견 설명 확인.
- E2E completed_verified 13:28:30.726 KST. 이후 de-dissent-supplement-20261205-finalize 완료. 원래 normalize job d90be343-5772-4909-865b-eacd8449ecf8 실제 Queue 재처리 succeeded, attempt 2, 13:29:28.821 KST, 오류 null.
- 증거 stages/private-neuris/bverfg-verified-dissent-supplement-v1/bbc2f9202cddc4b08966f26c3ea6b0e3aedac5230ea50c49ad86c12d67366e1b.json.
- 원본 공개 원문 SHA-256 797822c89770fd1f9eb910627a8473c2d17cab87185b08d27d67764b571a6646, 이전 요약 4ad1f4e464f810d9dbf9449a873355db2712ae030feec5199820590521c95bfe, 추가 본문 85bcd0fe92183117617371570b2d069c6eb762219c560b3f01e598fcbd98c6ce 재확인.

## 3. 검증과 운영 변경

- 중복 및 제목 전용 별개의견 검사 관련 시험 3개 통과. 보완 전용 시험 3개 통과(실제 운영 자료의 읽기 전용 스냅샷을 복제한 SQLite 트랜잭션, 이전 자료 변경 차단, 롤백, 공개 API/Search). E2E 회귀시험 28개 통과. Root/Ingest 타입 검사, Root 빌드 및 양쪽 dry-run 성공.
- 전체 NeuRIS 회귀시험의 장시간 실행은 제한에 의해 중단되었다. 실행 완료 항목은 통과했지만 전체 통과로 기록하지 않는다.
- 0024 Core 마이그레이션 적용 후 실제 D1의 표현식 깊이 제한(100) 때문에 보완 INSERT/공개 UPDATE가 실패하였다. 실패한 재발행은 전부 원자적으로 취소되고 기존 공개 버전 유지. 읽기 전용 EXPLAIN에서도 동일 제한 재현. 0025에서 0024의 개별 조건을 유지하고 AND 논리식을 균형 이진 트리로 괄호화하였다. 보완 전용 시험 3개 재통과. 0025 운영 적용 후 실제 D1 EXPLAIN INSERT/UPDATE 모두 성공하고 재발행 성공. 적용 사이 다른 공개 쓰기에도 영향을 줄 수 있었던 운영 제약이며, 오늘 최종 dead_letter 0으로 확인하였다. 일반적인 모든 과거 실패가 해결됐다는 주장은 아니다.
- 기존 원문과 새 별개의견의 해시 및 주문을 검증한 직접 편집 요약이다. 신규 AI 모델 호출과 사람의 법률 정확성 인증으로 기록하지 않는다.
- 코드 커밋 0ed939774ed6bfc5fd95b6508c7f6843677f81bf, 88d3888f4dcee9882391ddaeee1444565eacc869; verifier pin 614d02eb64f1f1a301b14a32a30b7f1cc09485ea; 진단 f13e6016f99e427e4a8f535cef935255b2d99e6e, 9a24539416f7bb3c527be3ad482262c714a4e9cc; D1 균형화 88eceaf73e20d2cdfb69919532869ada8c74f8a5.
- 운영 Root 46f3d3e1-f02d-4fb5-b7a2-6be1511e24b0, Ingest b15a3bdc-593a-492c-945a-8d80427c0e76 각각 100%. 기존 크론 유지. Git 원격 push/main 병합 없음.

## 4. 운영 최종 집계

| 국가 | 등록 | 공개 | 검색 |
|---|---:|---:|---:|
| 미국 | 138 | 138 | 138 |
| 프랑스 | 420 | 420 | 420 |
| 독일 | 1464 | 1464 | 1464 |
| 스페인 | 478 | 458 | 458 |
| 합계 | 2500 | 2480 | 2480 |

13:29:35 KST 기준 active stage jobs 0, 오늘 생성 작업 중 dead_letter 0. 별개의견 제목 전용 감지 기능은 새 수집을 차단하고 추가 확인 대상으로 분류한다. 이번 보완 재발행 경로는 검증한 특정 사건에만 허용되므로 다른 유형의 원문 누락에 대한 일반 자동 보완 구현 완료로 간주하지 않는다.

다음 기존 작업: 스페인 P3-3의 검증 완료 교정안 35건 배포·재발행·E2E, 불일치 6건 별도 정합성 복구, 추가 검토 117건.
