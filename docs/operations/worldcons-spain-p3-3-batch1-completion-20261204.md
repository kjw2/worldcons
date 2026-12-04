# P3-3 — 스페인 장문 판례 우선 검토 및 1차 교정

2026-12-04 21:04:17 KST 최종 운영 조회: 대상 12건 모두 completed_verified, 오류 0건. 아래 표는 21:03:18 KST 중간 관측을 보존한 것이다.

## 감사 범위 및 판결 결론 검토

- P3-2의 기존 교정 5건을 제외한 공개 장문 판례 170건의 현재 불변 공개 버전을 전수 재검사. 대상 버전 변경 없음.
- 우선 검토 64건 및 저장 원문의 주문 영역 미식별 26건(중복 1건 제외, 총 89건)을 공식 HJ API와 비교. 89건 모두 사건 식별·결정일·주문 일치, 예외 0건.
- 64건의 공개 요약과 주문을 직접 대조하여 결론 역전 2건, 결론 누락·심리 중 서술 41건, 구제 범위·판단 보완 10건, 주요 결론 일치 및 추가 품질 검토 11건으로 분류. 전체 판결의 모든 법적 논증에 대한 정확성 인증은 아니다.
- 소스·요약 변경이 감지된 대상은 기존 버전과 현재 상태의 별도 정합성 확인 없이 변경하지 않는다. 우선 검토 대상 중 현재 본문 불일치 6건, 요약 불일치 7건(중복 포함).
- 근거: worldcons-spain-p3-3-disposition-audit-20261204.json, worldcons-spain-p3-3-official-orders-20261204.json, worldcons-spain-p3-3-priority-review-20261204.json.

## 1차 운영 교정 결과

결론 역전 2건과 누락 10건, 총 12건의 요약을 주문·판결 이유·별개의견(존재 시) 근거를 직접 대조해 교체하였다. 신규 모델 호출 없음. 사람 승인이나 법률 정확성 인증으로 기록하지 않는다. 전체 저장 원문·최신 공식 원문에 대한 해시 구간 검증을 실시하며 추출 서식의 차이는 유지한다. 공식 주문·판결 이유·의견 각각의 해시와 교정 근거를 결부하였다.

| HJ | 판례 | 공개 revision | 신규 공개 버전 | 21:03:18 KST E2E |
|---|---|---:|---|---|
| 31390 | STC 12/2025 | 3 | bc47bcbd-cb6c-58e5-a4ee-067402bcf6ff | completed_verified |
| 31486 | ATC 24/2025 | 3 | d4b253ae-f4d7-518e-a707-f857e7fe2c89 | search_pending |
| 31544 | ATC 59/2025 | 3 | bf4a9f5e-104d-5579-af86-3a423541d71b | search_pending |
| 31573 | STC 135/2025 | 3 | 36f86787-e137-5d47-aa1d-241bf6cf015a | completed_verified |
| 32011 | ATC 113/2025 | 3 | 44ae7ba5-bf52-5c4d-a1b6-38d2f9144897 | search_pending |
| 32017 | Declaración 1/2025 | 3 | 1e96f181-2a96-5ac6-a25d-20d34d850925 | search_pending |
| 32051 | STC 13/2026 | 3 | 6876e372-62af-5bd0-a296-2bc7d8baa7c0 | search_pending |
| 32056 | ATC 14/2026 | 3 | 97476a27-5c2f-5a05-a21c-392fce35bc64 | completed_verified |
| 32059 | ATC 17/2026 | 4 | 7157f099-679d-5cef-ad2e-a30c5c1f10e2 | search_pending |
| 32062 | ATC 20/2026 | 3 | bc9c6d26-beea-5652-abb2-05098093d5ef | search_pending |
| 32068 | STC 20/2026 | 3 | 88d1f22f-d379-54d1-adc1-ae8db5c415ab | search_pending |
| 32073 | STC 23/2026 | 4 | 3a36c105-e109-5d1b-a5e5-3b13aca62b8c | completed_verified |

12개 운영 워크플로 complete, 검색 문서 및 FTS 각 1건 갱신·projection verified=true. 12건 모두 published, 이전 버전 보존, 저장 원문 동일, riskFlags 0, 새 generation head 일치. 중간 조회는 E2E 별도 재검증 4건 완료, 8건 search_pending이었으며, 21:04:17 KST 최종 조회에서 12건 모두 completed_verified 및 오류 코드 없음으로 확인하였다.

## 시험·배포

- m8:typecheck, typecheck, 실제 17개 불변 운영 원문 대상 검증 포함 테스트 6개, vinext build, root/ingest dry-run 통과.
- 구현 커밋 38a4c8b053646184004e4542f12efd232ecfb315, pin 커밋 f37f159c25306d1f55e961798cbc7c99b20ae8ba.
- 운영 Root Worker 20c1cb1d-6897-4cc3-9615-aa877a9fc107, ingest 0544d489-32bb-479f-b191-d267da4eb314. 원격 push/main 병합 없음.
- 신규 등록이 아니라 기존 공개 요약 교정. P3-2의 5건 포함 누적 교정·재발행 17건.

## 잔여 작업

이번 64건 중 구체적인 교정/보완 필요 53건에서 12건 재발행, 남은 41건(결론 누락 31건 + 부분/부정확한 구제 범위 10건). 주요 결론 일치 11건은 추가 품질 검토가 필요하다. 그 외 추가 검토 99건, 초기 신호 미검출 7건 포함 아직 교정하지 않은 전체 코호트 158건은 오류 확정 건수와 동일하지 않다. 기존 요약과 공식 주문의 대조만으로 모든 판결 이유의 정확성을 인증하지 않는다.

