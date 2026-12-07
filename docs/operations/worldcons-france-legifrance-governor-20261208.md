# France Légifrance API request governor — 2026-12-08 KST

## Incident and scope
- France discovery job `bbe9a167-1af5-4c2e-a7b6-96170a08300e` returned HTTP 429 twice, then HTTP 401 at 07:15:17.095 KST. The previous implementation did not identify the failing endpoint or preserve Retry-After. PISTE application quota and the cause of the 401 remain unconfirmed.
- Added a durable shared governor for OAuth/search/detail using existing Ingest D1 state, without schema changes. Requests have 3s spacing and a 35s hold; HTTP transport/body deadline is 20s. Numeric/date Retry-After is honored. Rate/auth rejections have a minimum one-hour shared cooldown (a conservative local policy, not a provider quota), with stage retry backoff increasing by attempt and longer provider instructions preserved.
- FR API discovery/crawl dispatch is gated before consuming another attempt; other source/stage work is unaffected. Existing probe and recovery routes use the same governor. No credentials, cron, source scope, approval policy or publication records changed.

## Verification and deployments
- 158 related regression tests passed; one additional fenced consumer regression passed separately. Root and Ingest typechecks, root build, both dry-runs and diff check passed.
- Implementation commit: `6a42742698e5eca476785715f681aee46f5b7244`; deployment pin: `140140a1632324adf9d4033c6ce0e9fdeafa3353`.
- Root `6aa08d14-a2af-450e-8eec-24fbb37350f8` at 07:25:10 KST, Ingest `3d03317f-da83-49b3-8376-19f69e2ffec2` at 07:25:57 KST; both at 100%. Both health endpoints HTTP 200.
- Production workflow `france-governor-cooldown-verification-20261208` completed with `state=request_deferred`, `endpoint=oauth`, `mutated=false` (corpus), and `requestGovernorManaged=true`. No provider request was sent. The endpoint is the preflight gate, not proof of the earlier 401 endpoint.
- D1 readback 07:28:38.713 KST: France pending, attempt 3/8, old error HTTP 401. Shared governor `legifrance-constit-api-v1` has NULL last_request_started_at and next_request_not_before 08:15:17.095 KST, inherited from the observed rejection. Dispatch eligibility 0 despite the earlier job retry timestamp. First nominal regular slot after the deadline is 08:30 KST; actual execution depends on the existing dispatcher.
- Spain daily crawl: 3 succeeded, 8 pending of 11, discovery succeeded; no failures in this batch at readback. Successful crawls are not necessarily new publications.
- Core D1 analytics 07:14–07:26 KST: 3,432 reads/min at normal samples, 87,736 at 07:15. Periodic spike remains; no sustained recurrence of the earlier high-read baseline.

## Remaining acceptance
- Provider-side successful authenticated discovery is not yet verified. Do not force an external call during the cooldown. Inspect the next actual run after eligibility resumes; diagnose any persistent 401 from the newly recorded endpoint and confirm PISTE entitlement without exposing credentials.
- Continue Spain official-body verification for four metadata-only decisions and admin-health lifecycle review after France recovery. Follow up on semantic index backlog and periodic D1 read spikes separately.
- No push or main merge performed.
