# WorldCons Collection P4: Spanish HJ official-advisory correction

**Date:** 2026-12-04 KST
**Repository/worktree:** worldcons-p0-20261201 / fix/worldcons-ops-p0-20261201
**Policy:** spain-official-notice-recheck-v1

## Verified cause and scope

The crawler previously interpreted the official HJ informational notice *"Este auto no incorpora doctrina constitucional"* as an internet-publication restriction. The actual HJ JSON has a distinct field, `CONTENIDO_IRRELEVANTE_PARA_INTERNET`. The official sources must be assessed by their actual text and that field rather than by treating a doctrinal-relevance advisory as a blanket release ban.

- Live official HJ JSON rechecked for all 24 historical `official_metadata_requires_review` articles: 24/24 HTTP 200, 20 substantive source texts and 4 source records with no official text sections. No official `CONTENIDO_IRRELEVANTE_PARA_INTERNET: true` values among the 24.
- Of the 20 with complete official text and existing Korean summaries, 17 had no recorded summary risk flags. The other three (HJ32155, HJ32154, HJ32170) retained their risk flags and were **not** automatically reclassified.
- Four records with no source text (HJ32171–32174) retained their metadata-only states. No synthetic source or translation was generated.
- Source checks included matching official HJ identity, case title, decision date, normalized text and exact SHA256 hash against saved Core. For example HJ32159/AUTO57 has 9,112 characters and matching stored digest `c6cdec4951343e8bc95313551db86b789b9545dfa7db536f4a1c5165e39947b6`. HJ32141/SENTENCIA62 has 108,195 characters with digest `9fae6995deaa2e05c7d427f069910aebe15acea99a8b3a144bea0120ed68abd0`. HJ32174 has zero source characters.

## Implementation

- Corrected the HJ full-source and short-AUTO verification paths so an advisory about new constitutional doctrine is not a web restriction; explicit internet restriction and all other identity/date/body/security checks remain.
- Added strict preview/apply parsing and per-article immutable proof `source_metadata.officialNoticeRecheck`; a changed official source, operator decision, risky summary, missing source, ambiguous owner, existing P3 version or modified DB snapshot fails closed.
- The lifecycle change and metadata update use an atomic conditional D1 transaction; source text, saved summary and content hash remain untouched. The recorded provenance explicitly says no human approval.
- Existing `public-judgment` dead-letter jobs are redriven with their exact current content hash, article ID and fencing token using the ordinary existing 10-successful-redrives-per-operator/hour budget. The normal approval/publish/Search gates re-evaluate the documents; reclassification is not itself publication.

## Verification and deployment

- Targeted source/recheck tests 73/73; full native crawler tests 217/217; Ingest stage tests and D1 migration tests passed. Both typechecks, generated Root build and both deploy dry-runs passed.
- Source commit `a26c815133ab88e4afd51981a9a8680468b2220a`.
- Production Root version `a4616b2f-ea4c-477a-a164-bcf25f901828` (100%).
- Production Ingest version `c26b4e14-3d5e-439b-8a66-b53384466ce8` (100%).
- Ingest Root-verifier reference pinned in commit `5de140391d85885d3b4e5eda2d87038b0ed159d9`.

## Live operator Workflow evidence

The initial preview instance `spain-hj-official-notice-preview-20261204` was rejected before execution because Cloudflare received a JSON *string* as the payload rather than an object; it made no Core changes. A proper object payload in `spain-hj-official-notice-preview2-20261204` completed all 24 read-only rechecks: 17 eligible, 3 risky, 4 incomplete.

Two operator-directed apply batches, `spain-hj-official-notice-apply-20261204-a` (10 selected, 9 corrected/9 redriven, 1 risk-held) and `spain-hj-official-notice-apply-20261204-b` (2 selected, 1 corrected/1 redriven, 1 risk-held), both completed successfully. D1 readback: 10 corrected, 10/10 source hashes matched and existing Korean summaries remained, 10 lifecycle review states changed to `unreviewed`, 10 audited `redriven` outcomes, no duplicate jobs. One first `public-judgment` job succeeded and registered a standard `publish` job; remaining requeued stage jobs are subject to the existing 15-minute dispatcher.

Read-only follow-up Workflow `spain-hj-official-notice-after10-preview-20261204` completed with 14 remaining original advisories: **7 eligible**, **3 risk-held**, **4 source-incomplete**. The remaining 7 were not altered or redriven in this step, to honor the existing per-operator hourly budget. Future recovery runs must not blindly resend AI requests or override risk flags.

No manual dual-review requirement, source-length automatic publication veto, extra observation interval, or invented approval was introduced.
