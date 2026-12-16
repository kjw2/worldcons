/** Read-only comparison of two held decisions. No correction is returned or persisted. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { getObject } from "./audit-germany-published-sources";
import { sha } from "./lib/germany-audit-official";
import { pinpointTarget } from "../lib/ingest/neuris-pinpoint";
import { parseNeurisDetail } from "../workers/async-pipeline/src/neuris-bverfg";
import { compareNeurisOfficialSource } from "../workers/async-pipeline/src/neuris-source-integrity";

const cases = [
  {
    article: "6c1885ff-b137-4936-b190-ebf9d1862a5c", doc: "KVRE467542601",
    normalized: "e5cbdc849c90324c30d4946c1b556287bf72d2b7986129f86431f0ad694b5d2c",
    expected: "b76962d8db4a0561c16ef46161db4006363a71553593a25c87caac60bfef4f8c",
  },
  {
    article: "1c913329-74f6-48c5-848e-824afff3d782", doc: "KVRE467412601",
    normalized: "495d02e180d79aa4b2fa1119b1a47141a442dcd36f6caec0f79bcb8231b05e85",
    expected: "aeefcaf28d434341044ddde99c9590ae6fdee426a053ebffdb262d383e4f5e9e",
  },
] as const;

async function read(ref: string) {
  const bytes = await getObject(ref);
  assert.equal(ref.split("/").pop(), sha(bytes) + (ref.endsWith(".html") ? ".html" : ".json"));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// These offsets apply only to the archived API reasons, not the public body.
// Try each edit separately so the report cannot mask a redundant edit.
export function reasonTrials(doc: string, reasons: string) {
  if (doc === "KVRE467542601") {
    const token = "Gerichtshofsnoch";
    assert.equal(reasons.indexOf(token), 7616);
    assert.equal(reasons.lastIndexOf(token), 7616);
    return { partial: [], full: reasons.replace(token, "Gerichtshofs noch") };
  }
  assert.equal(doc, "KVRE467412601");
  assert.ok(reasons.startsWith("1. a) Das Landgericht Bonn "));
  const boundary = "sei. I. Der Antrag auf Unterbrechung der Strafvollstreckung";
  assert.equal(reasons.indexOf(boundary), 4154);
  assert.equal(reasons.lastIndexOf(boundary), 4154);
  const second = reasons.replace(boundary, boundary.replace(" I. ", " II. "));
  return { partial: ["I. " + reasons, second], full: "I. " + second };
}

async function replay(row: typeof cases[number]) {
  const t = pinpointTarget(row.article);
  assert.ok(t?.hold && t.doc === row.doc && t.approved === false);
  const ref = "stages/private-neuris/bverfg-neuris-normalize-private-v1/" + row.normalized + ".json";
  const n = JSON.parse(await read(ref));
  assert.equal(n.collectionPublishable, false);
  assert.equal(n.state, "needs_review");
  assert.deepEqual(n.reviewReasons, ["reasons_mismatch"]);
  assert.equal(n.identity.documentNumber, t.doc);
  assert.equal(n.identity.ecli, t.ecli);
  assert.equal(n.identity.decisionDate, t.date.slice(0, 10));
  const court = n.officialSource;
  assert.equal(court.state, "fetched");
  const html = await read(court.rawRef);
  assert.equal(sha(html), court.sha256);
  assert.notEqual(n.rawRef, t.apiRef);
  for (const key of [t.apiRef, n.rawRef]) {
    const raw = JSON.parse(await read(key));
    const parsed = parseNeurisDetail(raw, n.identity, true);
    assert.ok(parsed.identityVerified);
    assert.equal(sha(parsed.body), t.afterSha256);
    assert.equal(sha(parseNeurisDetail(raw, n.identity, true, "legacy").body), t.beforeSha256);
    const trial = reasonTrials(t.doc, raw.gruende);
    const compare = (gruende: string) => compareNeurisOfficialSource(n.identity, { ...raw, gruende }, { html, url: court.url });
    for (const value of [raw.gruende, ...trial.partial, trial.full + " Test."]) {
      const result = compare(value);
      assert.ok(result.state === "rejected" && result.reason === "reasons_mismatch");
    }
    const result = compare(trial.full);
    assert.ok(result.state === "equal" && !result.appendix);
    assert.equal(sha(result.body), row.expected);
    assert.notEqual(row.expected, t.afterSha256);
  }
  return { doc: t.doc, held: t.hold, references: t.references, apiSnapshots: 2,
    original: "reasons_mismatch", isolatedComparison: "equal", isolatedBodySha256: row.expected, courtSha256: court.sha256 };
}

async function main() {
  assert.deepEqual(process.argv.slice(2), ["--remote"]);
  const results = [];
  for (const item of cases) results.push(await replay(item));
  console.log(JSON.stringify({ results, writes: 0 }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => {
    // Assertion details can contain extracts of the decision.
    console.error("neuris_held_reasons_verification_failed");
    process.exitCode = 1;
  });
}
