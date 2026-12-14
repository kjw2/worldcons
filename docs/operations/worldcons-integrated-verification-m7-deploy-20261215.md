# WorldCons M7 보완 배포 및 수락 보류 기록

2026-12-15 KST. M7 검증 문서: `worldcons-integrated-verification-m7-20261215.md`.
- 구현 및 운영 검증 기록 커밋: `0e8cbd04cef3fbe02d041b2c35c339fa84d89de5`.
- 참조 커밋: `fc7b24ec4298e4c77cf6ceb41d23fd569477c113`.
- 최종 회귀시험 657/657, 실패·취소·건너뛰기 0. 양쪽 타입, 변경 파일 ESLint, diff check, Ingest dry-run 통과.
- Ingest 요청 간격 조기 타이머 복귀 수정 Production 배포: 08:07:09 KST, `2798c45b-d982-4f27-88bf-c4a5af35c9ee` 100%. Root 변경 없음: `95488e6d-c40c-4ad7-90d1-5f17e796762c` 100%.
- 08:07:29 Core/Ingest 재확인: 종료 69, 대기 프랑스 1, 시도 1, `legifrance.rate_limited`, 다음 재시도 하한 09:00:01.159. 공급자 제한과 스케줄은 유지.
- 양쪽 HTTP 200, Ingest 스케줄러/소유권 정상. MasterDash degraded, 미국 정상, 독일 과거 실패 연결, 프랑스 delayed, 스페인 과거 검색 세대 불일치. 누적 69, 복구26/중복4/정책12/외부5/미해결22/불명0, 열린39. 활성1, 기한 초과/실패/발송함/브리지 종료0, 정지 Workflow0. 공개2491, 공개 임베딩 누락0.
- 배포 전 전수 ID 대조: 공개/Search/FTS/Vectorize 각2491, 차집합0. 엄격 공개 증적 누락0. 물리 벡터·메타데이터 직접 대조는 7건.
- M7 로컬 수정 및 배포 검증 완료, 최종 운영 수락은 보류. 프랑스 자연 재시도, 12/15 10:30 임베딩, 12/16 05:17 admin-health·06:00 정기 수집, 신규 적격 코호트의 M2/M5 시간 목표, M1 자연 정합성 경보 상세, 열린39건의 개별 근거는 별도 확인 필요.
- Ingest 복귀 버전 `9cb4ce3d-71fd-4cf1-bee1-714b06935742`; Root 동일 유지. 강제 실행/재시도/AI 호출/운영 데이터 수동 변경/Preview/push 없음.
