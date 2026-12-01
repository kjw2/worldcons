# WorldCons 운영 안정화 P1 — 2026-12-01

## 범위와 기준
- 기준 P0 커밋: 427cb48243fda5aa6f4d216683a7821f1f3226d9; 기존 작업공간 F:\dev\worldcons-p0-20261201 재사용.
- P1-M1 검색 적격 집합/FTS 검증, P1-M2 공개 정합성 분류, P1-M3 번역 대기 처리만 수행. P2 실패 작업 재처리 및 P3 운영 배포는 범위 외.
- 보호 출처 승인, 원문 정책, immutable 버전 및 발행·검토 이력 유지. 검토 승인이나 재발행을 자동으로 생성하지 않는다.

## M1 — 검색 집합 검증
- 원시 P3 published 2,425건. 현재 Gate 2 검색 적격 집합 2,424건.
- 운영 Core 적격 article ID, Search D1 및 FTS ID를 전체 집합 대조: 각각 2,424건, 누락 0, 초과 0, 중복 0.
- 이전 의심 문서 552950ac-de82-41f5-ae88-411efc5ae9b2(독일 2021-03-24 기후결정, 1 BvR 2656/18)는 catalog source_only/metadata_only 정책에 따른 의도된 제외.
- P3 legacy 버전 ab74a7d6-1cc8-5fc7-a522-97226a91f7dc(321,089자)와 권위 anchor cbd5c14b-6278-5f1b-ac03-947589f06ef5(329,222자)는 동일하지 않다. docs/worldcons-catalog-source-only-visibility-20261008.md의 비노출 결정을 유지. 검색 쓰기/재색인 0.
- 운영 worldcons Worker ADMIN_PUBLICATION_V4_READ_ENABLED=true, CASE_CATALOG_PUBLIC_ENABLED=false, CASE_CATALOG_SEARCH_ENABLED=false 확인.

## M2 — 운영 및 원시 parity 구분
- 운영 raw legacy 2,461 / explicit 2,424, 차이 37건(전부 legacy-only); 미해결 quarantine 0.
- 새 분류 SQL은 실제 운영 D1에서 37건 모두 근거 확보: source_only_review 1, protected_review 20, protected_draft 2, protected_withdrawn 11, verified_alias 3. 미설명 차이 0. 기존 raw parity 및 full retirement gate/digest 37건 불일치는 그대로 유지한다. 운영 전용 지표만 분리하고 근거 누락/위조/explicit-only 불일치 및 실제 quarantine은 경보를 유지한다.
- 보호 출처 FR/ES required 정책, 승인 근거 부재, 검토 상태, draft/withdrawn 발행 이력과 generation 일치, canonical HJ 별칭의 동일 원문·해시·날짜 및 정상 공개 원본을 검증한다. 철회된 중복 중 한 건은 본문 차이가 있으나 공식 철회 이력/일치하는 generation으로만 분류했다.
- D1의 CPU 제한에 걸린 초기 읽기 전용 SQL은 CTE MATERIALIZED 및 고정 prefix/suffix 검증으로 개선하였다. 생산 최종 조회 예시 SQL 70.9ms, rows_read=49,701(상세 분류 포함), rows_written=0. 모니터링 자체를 임의로 끄지 않는다. 운영 배포 전까지 신규 SLA 판정은 적용되지 않는다.
- 다음은 운영 데이터 기준 분류 전수 목록. 검토 대기는 계속 정당한 검토 업무로 남으며 사람 승인 없이 발행하지 않는다.

| article_id | source | classification |
|---|---|---|
| 2ded0b10-3bd5-4d03-afca-ffbea44f37bf | es-tribunal-constitucional | protected_draft |
| ea7fb8c7-22de-4d9b-9bef-9c05bb34d8dc | es-tribunal-constitucional | protected_draft |
| 0165a410-5581-466e-bd6e-16806c4590d2 | es-tribunal-constitucional | protected_review |
| 0193a7ab-0ab6-440c-9675-e3b988053ce1 | es-tribunal-constitucional | protected_review |
| 0804a7ad-a3d2-4e78-93bc-ef487186afe9 | es-tribunal-constitucional | protected_review |
| 0c70909a-b035-4c47-8d84-44e8cc199399 | es-tribunal-constitucional | protected_review |
| 12bc79e8-3e7f-40ce-a1ff-ddf1ec905ef0 | es-tribunal-constitucional | protected_review |
| 12d23f7c-bb1a-4ef9-b9fd-fca235b28e7b | es-tribunal-constitucional | protected_review |
| 40377a95-4a6f-49b3-8050-787921fb571b | es-tribunal-constitucional | protected_review |
| 405447d8-2df5-4f0c-a739-17d9ad9c85a3 | es-tribunal-constitucional | protected_review |
| 4aa6b0e6-c185-4fa5-9aca-d2478a67151d | es-tribunal-constitucional | protected_review |
| 73938362-5e0f-4695-8dd5-5528d28586e4 | es-tribunal-constitucional | protected_review |
| 7de14640-c4fd-4af5-b66d-a239ca3cd366 | es-tribunal-constitucional | protected_review |
| 8c17d5a1-a679-4133-8248-4053d7066774 | es-tribunal-constitucional | protected_review |
| 9a117391-34ac-4412-9686-50fd48a85d8e | es-tribunal-constitucional | protected_review |
| a3222ec8-aa86-410a-b992-bd94bf872a81 | es-tribunal-constitucional | protected_review |
| b2989269-6779-4b3b-ba12-6c348a4cb62c | es-tribunal-constitucional | protected_review |
| be2d86a5-6c1c-41bf-9063-684e0867837e | es-tribunal-constitucional | protected_review |
| caf3803b-7b51-4d17-ad70-cbba60220a3b | es-tribunal-constitucional | protected_review |
| cee4a12f-48c3-46a8-ae95-c1923be3c44c | es-tribunal-constitucional | protected_review |
| f7ce44db-9d7c-48fc-8130-7098fe44b88a | es-tribunal-constitucional | protected_review |
| f9aca50f-952f-446c-bb46-2a738443a4de | es-tribunal-constitucional | protected_review |
| 23450418-153b-455b-8aa6-1d750db0da96 | es-tribunal-constitucional | protected_withdrawn |
| 2ffd5274-9469-4a89-9617-9dd9feed2c7e | es-tribunal-constitucional | protected_withdrawn |
| 4989743b-b2df-41c8-a082-eb0212265d9e | es-tribunal-constitucional | protected_withdrawn |
| 4b139529-3431-4794-82e0-e552e91ee195 | es-tribunal-constitucional | protected_withdrawn |
| 5f158de3-8033-4a79-b59a-d89452063bee | es-tribunal-constitucional | protected_withdrawn |
| 8b828790-1c70-4038-b90b-ee3774147c1a | es-tribunal-constitucional | protected_withdrawn |
| 911de19f-a80d-4702-a2e7-7dfb39b84875 | es-tribunal-constitucional | protected_withdrawn |
| a314a607-112d-4c52-912f-b7ff51489c0e | es-tribunal-constitucional | protected_withdrawn |
| bac3c408-6e60-4cdb-b489-c3ed06146b71 | es-tribunal-constitucional | protected_withdrawn |
| facb3a5f-21d9-4cf4-a936-f63b6c7a2e5c | es-tribunal-constitucional | protected_withdrawn |
| fb1d6f9a-aedf-46fd-9f90-e69df37b19c1 | es-tribunal-constitucional | protected_withdrawn |
| 876038b1-911f-4ecb-9c35-d9d4356001e6 | de-bverfg | source_only_review |
| 28084dcf-d39c-457b-a4ff-c0782539f2ef | es-tribunal-constitucional | verified_alias |
| 43096f36-67dd-4339-8ffc-a30dadd3ad7d | es-tribunal-constitucional | verified_alias |
| 4db181a0-e676-4f5b-8605-cbcc4d9ca8a3 | es-tribunal-constitucional | verified_alias |

## M3 — AUTO 32/2026 중복 번역 제외 (운영 적용 완료)
- HJ 32109 alias: 1d16aaba-01d8-4be9-a6d1-638a1b974d49. Canonical owner: 448fa96e-7514-4684-8c15-f1f40c135797, 정상 공개 버전 6d4b229a-5a59-5f36-a94f-36313f38d45a.
- 동일 공식 식별자, 원문 URL의 ACTION 매개변수만 다름, 판결일/제목/언어/current normalized text 4,523자와 content hash 동일(e0d89564e5b2e005230c0838855244454be6cae5db598f75ebbb6f7a5bb9c24f). 기존 공개 immutable 버전 5,240자와 현재 normalized text는 다르므로 요약을 복사하거나 새로운 버전 승인하지 않았다.
- Alias: pending / failed_summary / job.stale_running; 기존 번역 시각과 요약 3,409자 남음. P3/immutable version/catalog/generation/approval 없음. admin job 없음, translate stage dead_letter 1건은 이력 유지(P2).
- 적용 전 Core Time Travel bookmark 00000767-00000000-00005134-a9b06b682d5576804266056bba858741. 이는 영구 백업이나 복구 훈련을 의미하지 않는다.
- 2026-12-01T01:31:56.302Z 기준 CAS 단일 alias 조건부 UPDATE 적용. RETURNING alias ID 1건, D1 meta.changes=2 (collection_publishable sync trigger 포함), rows_written=4(인덱스 포함). Source metadata에 duplicateTranslationDisposition(원본 ID/버전, hash, 변경 전 번역 오류·상태·시각) 추가, collection.publishable=false, translation_status=not_required, next_attempt=NULL, translation_error_code=e2e.duplicate_official_case. 원문·기존 요약·lifecycle·review_state·역사적 error_class 보존. canonical owner 변경 0. AI 호출 0.
- 사후 운영 D1: pending/failed/running 번역 0, translated=2,463, not_required=7, 전체=2,470; canonical 검색 1/alias 검색 0. Search 및 FTS 각각 2,424. raw parity 37/설명 37/미설명 0/격리 0 재확인.
- 재적용은 기존 disposition/updated_at 조건으로 0건 처리. 필요 시 적용 전 메타데이터와 CAS 조건으로 alias 단일 행 복구만 검토; 전체 DB time travel 복원은 동시 변경 손실 가능성이 있어 기본 복구 방법으로 사용하지 않는다.

## 시험 및 배포 계약
- 최초 관련 회귀 26/26 및 Worker typecheck, diff check 통과. 신규 P1 시험은 m8 회귀 목록에 포함한다.
- 최종 통합 검증: `pnpm test:m8` 62/62 PASS; `pnpm exec tsx --test tests/admin-governance-p5.test.ts tests/article-reads-repository.test.ts tests/public-read-cost-regression.test.ts tests/d1-search-projection.test.ts` 69/69 PASS; `pnpm m8:typecheck` PASS; `git -c core.whitespace=cr-at-eol diff --check` PASS. 두 최종 시험 실행 합계 131건, 실패 0(초기 26건을 중복 합산하지 않는다).
- Production `GET /api/articles/{slug}` 및 `/source-text`: 분류 유형별 표본 5건(protected_draft, protected_review, protected_withdrawn, source_only_review, verified_alias), stale_catalog 1건, translation_alias 1건은 모두 HTTP 404(14/14). Canonical AUTO 32/2026 원본 두 경로는 HTTP 200(2/2). 표본 API 검사 16/16 PASS이며 전체 37건에 대한 실제 API 호출을 의미하지 않는다. 검색 적격/FTS 집합은 전수 검증했다. HTTP 조회 중 서비스 자체의 일반 요청 계측 외에 별도 운영 변경은 수행하지 않았다.
- 후속 운영 DB 재조회: alias disposition 및 collection_publishable=0 유지, 원본 updated_at 불변, pending=0, translated=2,463, not_required=7, Search/FTS 2,424건 유지. 최종 read-only 분류 37/37 확인.
- P0과 동일하게 실제 Worker 배포, P0 신규 ops 마이그레이션, 원격 push는 P3 단계에서 처리한다. 기존 전체 scripts/check.ts의 AdminOperationsOverview 기준 오류는 P0 문서 참조.
