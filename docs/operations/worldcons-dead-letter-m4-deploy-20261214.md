# M4 운영 적용 검증 (2026-12-14 KST)

- 구현 커밋: `bc950c0426836139d541119eba3f3c7e1d8a80de`
- 배포 참조 커밋: `902e701f6b48dc6413010cbb12449130e53d29f7`
- Root: 20:30:01 KST, `c02e3034-0e4b-4517-a32c-5a3f924ed1d2`, 활성 100%.
- Ingest: 21:10:09 KST, `6e76cbde-7961-40f6-84c9-803b1d675482`, 활성 100%.
- 운영 Ingest D1: dead_letter 69건 보존, pending/leased 0건. 21:00 Watchdog heartbeat success는 Ingest 신규 배포 전 실행.
- 관리대장 69건: 후속 성공 26, 검증된 중복 4, 정책 보류 12, 외부 대기 5, 미해결 22. 일반 관리자 재시도 허용 0건.
- 시험 484건 통과, 실패 0, 원격 자료 시험 1건 제외. 양쪽 타입 검사 및 배포 모의 실행 통과.
- 배포 후 Ingest Health 정상 응답, 스케줄러·국가 소유권 정상. Root MasterDash는 기존 임베딩 증적 미생성 3건으로 degraded 유지(공개 2491, 오류0, 정지 Workflow 없음).
- 관리자 API 비인증 GET 401 확인. 인증된 운영 HTTP GET/POST는 직접 실행하지 않았다.
- 새 코드의 Wrangler 읽기 전용 운영 재평가 확인: search 642d92d6-5729-42c2-ac1c-d688d53554b5 → current_verified / success / none; discovery 9e63a041-6d6e-44fc-b6a3-075923d3139b → window_unconfirmed / unresolved / investigate.
- 신규 마이그레이션, 운영 데이터 수정, 재시도 강제 실행, 추가 AI 호출, 과거 실패 삭제 없음. 누적 실패 경보와 정책 보류 유지.
- 롤백 이전 버전: Root 032839e7-7f5d-4d20-8a67-36b9f2d23fa3, Ingest 26e405a1-c09b-4eed-96e2-f411246a9540. 필요 시 일치하는 참조 복구 및 안전 검토.
- M4 전수 분류·보호 기능 구현·로컬 검증·운영 배포 완료. 개별 미해결 22건 및 보류·대기 17건은 별도 추적. M3 실제 정기 검증 잔여, M5 다음 개발 단계.
- Git push 및 merge 미수행.
