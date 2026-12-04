# WorldCons France: Légifrance CONSTIT API transport

Date: 2026-12-04 (KST)

## Scope

WorldCase's Judilibre integration is the Cour de cassation API and uses JUDILIBRE_KEY_ID.
WorldCase's Conseil d'État source is official ZIP/XML. Neither is the Conseil constitutionnel API.
WorldCons France's native/staged daily source has been the Conseil website. Historical DILA CONSTIT
bulk XML collection is a separate lane and is unchanged.

References:
- https://www.data.gouv.fr/dataservices/api-legifrance/
- https://piste.gouv.fr/
- https://echanges.dila.gouv.fr/OPENDATA/CONSTIT/

## New transport

- OAuth client_credentials with scope openid against the fixed production PISTE token URL.
- POST /search with fond CONSTIT, all-content wildcard and decision-date interval only.
- Counted pagination: reject incomplete, inconsistent or duplicated inventory rather than claiming zero.
- POST /consult/juri with exact CONSTEXT ID. Validate the title, full case-number group, decision date,
  optional ECLI and nonempty original body. Retain official identity and body hash.
- Match old Conseil owner by exact decision URL stem and decision year, not unreliable listing date.
  Preserve already stored historical rows, titles, slugs, approvals and versions. New records use
  the exact public Légifrance CONSTIT URL. Different IDs are not deduplicated merely by equal bodies.
- Existing official publication, translation, source-text and Search/FTS verification pipeline remains.
  No constitutional-relevance or new-doctrine filter; no new human-approval requirement.
  Existing common source-text length/quality policy is not modified here.
- Public CCLrag2 source URI validator allows only the exact official CONSTIT detail path at Légifrance.
- Existing website crawl arriving after an API owner exists preserves that owner.

## Credential and cutover blocker

Cloudflare production Worker settings and Secrets Store name inspection found no Légifrance OAuth
credentials. Do not use the Judilibre key. Create or select a PISTE production application with
Légifrance subscription and accepted terms. Store its client ID and secret as Worker secrets on
worldcons-ingest: LEGIFRANCE_CLIENT_ID and LEGIFRANCE_CLIENT_SECRET.
Never include credential values or access tokens in code, logs, documentation, chat or workflow payloads.

The deployed/default configuration is intentionally WORLDCONS_FRANCE_LEGIFRANCE_MODE=website
until a real authenticated inventory and detail probe succeeds. API mode does not silently fall back
to HTML or fabricate success. No new production corpus writes or mass date corrections were requested
or attempted. The live provider response schema and coverage remain unverified without credentials.

Read-only account-IAM probe Workflow: worldcons-france-legifrance-probe-v1
Payload example: {"schemaVersion":1,"from":"2026-11-20","to":"2026-12-04"}.
Reports authentication readiness, observed result counts, matching stored owners, bounded missing ID
sample and one detail body length; never returns tokens or judgment bodies. No per-record approval gate.
After actual probe succeeds, compare API inventory and stored IDs, check pending legacy jobs, set the
production config to api, deploy, and verify actual staged collection and public projection.
Rollback the discovery mode to website; existing API jobs retain their pinned identity and require
the corresponding credentials. Do not remove the credential bindings while such jobs remain.

## Tests

98/98 passed: tests/france-legifrance.test.ts, tests/e2e-p0-m4-verification.test.ts,
tests/cclrag2-capabilities.test.ts, tests/native-crawler.test.ts, tests/e2e-p0-m5-discovery.test.ts.
CONSTIT fixtures are synthetic API responses, not an authenticated live service result.
The first new end-to-end fixture identified the legacy official-host restriction; fixed the
CCLrag2 contract/URI validation and reran the whole selected suite successfully.

