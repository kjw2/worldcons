import test from "node:test";
import assert from "node:assert/strict";
import type { IngestStageJobRow } from "../lib/cloudflare/ingest-stages/repository";
import { compareShortDecision, shortDuplicateTarget, verifyShortDuplicate } from "../workers/async-pipeline/src/neuris-short-duplicate";

const order = shortDuplicateTarget("3d98f862-c044-490f-ae66-b56c524cc2fa")!;
const short = shortDuplicateTarget("8c3bd48a-0e78-4b8b-9a41-6063e33655f5")!;
const head = (t: typeof short) => ["Court", "Ruling", "PDF-Download", "Court", "- " + t.docket + " -",
  "Richter Adler, Baum und Clemens", t.decisionLine];
const tail = (t: typeof short) => ["Adler", "Baum", "Clemens", "European Case Law Identifier (ECLI):", t.ecli.toUpperCase()];
const plain = [...head(order), "Erster Satz.", "Zweiter – Satz.", ...tail(order)].join("\n");
const two = [...head(short), "Antrag abgelehnt.", "G r ü n d e :", "1", "Teil 5.", "2", "Teil 6.", ...tail(short)].join("\n");
const api = { tenor: "Antrag abgelehnt.", gruende: "Teil 5. Teil 6." };

test("sealed orders and numbered decisions match only complete text, allowing dash typography", () => {
  assert.deepEqual(compareShortDecision(plain, { tenor: "Erster Satz. Zweiter - Satz." }, order),
    { paragraphs: 0, tenor: "Erster Satz. Zweiter - Satz.", reasons: "" });
  assert.equal(compareShortDecision(two, api, short).paragraphs, 2);
  assert.throws(() => compareShortDecision(plain, { tenor: "Erster Satz." }, order), /order/);
  assert.throws(() => compareShortDecision(plain, { tenor: "Erster Satz. Zweiter - Satz.", gruende: "extra" }, order), /order/);
  assert.throws(() => compareShortDecision(plain, api, short), /structure/);
});

test("identity changes, incomplete reasons, altered signatories and extra sections fail closed", () => {
  for (const web of [two.replace("5.", "6."), two.replace("Teil 6.", "Teil 7."), two.replace("\n2\n", "\n3\n"),
    two.replace(short.docket, order.docket), two.replace(short.ecli.toUpperCase(), order.ecli),
    two.replace(short.decisionLine, order.decisionLine), two.replace("\nBaum\n", "\nNebel\n"),
    two.replace("Teil 5.", "Teil 5. <13>"), two.replace("\nAdler\n", "\nWeitere Gründe\nAdler\n"),
    two.replace("Teil 6.", ""), two.replace("Teil 6.", "Teil6.")])
    assert.throws(() => compareShortDecision(web, api, short), /short_duplicate/);
  for (const key of ["leitsatz", "tatbestand", "abweichendeMeinung", "entscheidungsgruende", "sonstigerLangtext"])
    assert.throws(() => compareShortDecision(two, { ...api, [key]: "extra" }, short), /sections/);
});

test("only pinned terminal jobs or a matching audited lease can reach the archive", async () => {
  assert.equal(shortDuplicateTarget("8313916e-403a-445b-8ac4-867fca23bf0f"), undefined);
  const job = { id: order.job, source_key: "de-bverfg", source_version: order.day + "T00:00:00.000Z",
    article_id: "native:3f64744378a345c40198342b5fc50cb8", stage: "normalize", status: "dead_letter",
    last_error_code: "neuris.core_identity_conflict", result_ref: null, attempt_count: 1,
    claimed_fencing_token: "1", payload_ref: order.webRef, content_hash: order.webHash } as IngestStageJobRow;
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) };
  const bindings = { ingestDb: db, bucket: { get: async () => { throw Error("read_archive"); } } };
  const call = (change: Partial<IngestStageJobRow>) =>
    verifyShortDuplicate(bindings as never, db as never, { ...job, ...change });
  await assert.rejects(call({}), /read_archive/);
  await assert.rejects(call({ id: short.job }), /duplicate_job/);
  await assert.rejects(call({ content_hash: short.webHash }), /duplicate_job/);
  await assert.rejects(call({ last_error_code: "other" }), /duplicate_terminal/);
  await assert.rejects(call({ claimed_fencing_token: "2" }), /duplicate_terminal/);
  await assert.rejects(call({ status: "leased", attempt_count: 2, claimed_fencing_token: "2" }), /duplicate_redrive/);
  await assert.rejects(call({ status: "succeeded" }), /duplicate_lease/);
});
