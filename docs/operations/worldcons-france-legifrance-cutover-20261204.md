# France CONSTIT API production cutover — 2026-12-04

Secrets Store: both user-provisioned LEGIFRANCE_CLIENT_ID and LEGIFRANCE_CLIENT_SECRET are active, bound to worldcons-ingest as secrets_store_secret. Resolve using binding.get() only inside OAuth client_credentials; no values or tokens read into operator logs/chat/repository.

Production: root 079f3164-092a-4f06-8f21-f1383681d664; ingest 41a1d01a-4ce7-414d-9aab-c55941dfd8d9; Cloudflare deployment API verified both 100%, mode api. Cron and dispatch limit unchanged. WorldCase unaffected. API date overlap 180 days. Historical bulk lane unchanged.

Live response corrections: search date=null with decision date in title; official detail supplies dateTexte, ECLI, court, text. Handle ORGA-rapp, recusal subnumbers DR DC (do not conflate with principal DC), R AN. Actual initial broad query returned duplicate IDs across pages; recursively partition disjoint date intervals, reconcile parent/child counts and unique IDs. Single-day multi-page results still fail closed on duplicate/incomplete counts. All 11 focused API tests passed after partition change; prior selected regression batch 96/96 passed, both Worker dry-runs and root build passed.

Final IAM read-only probe constit-cutover-verify-partition-20261204 completed: 2025-01-01–2026-12-04, 411 unique API records, 15 search requests, 405 existing owners, 6 missing. Detail CONSTEXT000055127821 / 2026-1233 QPC, decision date 2026-11-20, body 12061 characters. Core independently confirmed absence of all six via case title and URL lookup. No actual missing-case import performed in this cutover. The ordinary next scheduled API discovery overlaps their dates.

Missing records (all 2026-10-01):
- CONSTEXT000054952965 / 2026-1222 QPC
- CONSTEXT000054952968 / 2026-328 L
- CONSTEXT000054952969 / 2026-329 L
- CONSTEXT000054952970 / 2026-330 L
- CONSTEXT000054952971 / 2026-331 L
- CONSTEXT000054952972 / 2026-332 L

At 16:01 KST Core still has 414 FR records, latest date 2026-12-03. API latest 2026-11-20. Nine Core records not matched by the current API inventory (414 - 405); do not delete them or infer permanent provider omissions. Provider lag/coverage remains a limitation, not an authorization or relevance filter. The next daily scheduled run has not yet been observed. No constitutional relevance screening.
