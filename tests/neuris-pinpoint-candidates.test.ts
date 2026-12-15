import assert from "node:assert/strict";
import test from "node:test";
import { verifyCandidate } from "../scripts/verify-neuris-pinpoint-candidates";
import { sha } from "../scripts/lib/germany-audit-official";
import { NEURIS_TEXT_POLICY } from "../workers/async-pipeline/src/neuris-text";

const old = "A B.";
const corrected = "A <27> B <4>.";
const appendix = "\n\nSeparate opinion";
const before = old + appendix;
const after = corrected + appendix;
const candidate: Parameters<typeof verifyCandidate>[0] = {
  schema: "worldcons.neuris-pinpoint-candidate.v1", textPolicy: NEURIS_TEXT_POLICY,
  approved: false, doc: "fixture", articleId: "article", versionId: "version",
  normalizedRef: "", apiRef: "", beforeSha256: sha(before), afterSha256: sha(after),
  beforeLength: before.length, afterLength: after.length, unchangedSuffixLength: appendix.length,
  unchangedSuffixSha256: sha(appendix), references: 2, replacements: [[1, 1, " <27> "], [3, 0, " <4>"]],
};

test("citation proposals replay in reverse while preserving the full appendix", () => {
  verifyCandidate(candidate, before, old, corrected);
  assert.throws(() => verifyCandidate(candidate, before + "!", old, corrected), /publication_changed/);
  assert.throws(() => verifyCandidate(candidate, before, old.slice(0, 3), corrected), /supplement_changed/);
  assert.throws(() => verifyCandidate(candidate, before, old, corrected + "!"), /replay_mismatch/);
  assert.throws(() => verifyCandidate({ ...candidate, approved: true }, before, old, corrected), /unexpected_policy/);
});

test("citation proposals cannot overwrite text, reorder offsets or add prose", () => {
  const edits: typeof candidate.replacements[] = [
    [[2, 1, " <27> "], [3, 0, " <4>"]],
    [[1, 1, " <27> "], [1, 0, " <4>"]],
    [[3, 0, " <4>"], [1, 1, " <27> "]],
    [[1, 1, " <27> "], [old.length, 0, " <4>"]],
    [[1, 1, " <27> "], [3, 0, " new text"]],
  ];
  for (const replacements of edits)
    assert.throws(() => verifyCandidate({ ...candidate, replacements }, before, old, corrected), /invalid_edit/);
});
