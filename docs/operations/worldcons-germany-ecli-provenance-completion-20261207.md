# German ECLI provenance correction — production completion

Observed at 2026-12-07T01:49:23.090Z.

All six reviewed targets republished serially and completed_verified. Twelve old immutable versions and six withdrawn catalogs match the original canonical hashes. German body bytes unchanged; five Korean summaries corrected and one retained; the original source record identifier remains, seven verified dockets and one PDF-confirmed ECLI are indexed. One tag correction verified.

All six archived and current HTML footers contain source discrepancies. The July 23 joined decision has the full ECLI in its official PDF; the remaining five PDFs contain no ECLI, and NeuRIS alternative access was disallowed by robots. Those five URL-derived candidates are explicitly unverified, not registered as authoritative ECLI. The exact official text is preserved. Ordinary full-text search may still show the printed footer.

All 19 production exact API lookup probes returned HTTP 200 with expected membership. All seven docket lookups and the one confirmed ECLI returned the intended article; the six erroneous footer identifiers and five unconfirmed candidate ECLIs did not return the affected article. The source-collision case was not merged.

Root v172 and Ingest v188 active at 100%; implementation b4aea26, verifier 054c868. Twelve newly archived official HTML/PDF objects read back with exact SHA-256 and size. No prior objects overwritten. 136 focused tests passed, independently reran 50 tests, both typechecks, build and both dry runs passed. No preview, schema, Cron or Queue changes, or new application translation/summary calls. Independent human legal certification not claimed.

Earlier 13 German and 172 Spain correction proofs and 15 NeuRIS releases are preserved. Next milestone: review 99 joined-docket candidates, excluding verified corrections by exact article ID only after validating membership; review candidates are not automatically errors.
