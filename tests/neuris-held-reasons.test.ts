import assert from "node:assert/strict";
import test from "node:test";
import { reasonTrials } from "../scripts/verify-neuris-held-reasons";

test("spacing trial is confined to one occurrence at the expected location", () => {
  const value = " ".repeat(7616) + "Gerichtshofsnoch nicht";
  const trial = reasonTrials("KVRE467542601", value);
  assert.equal(trial.full, " ".repeat(7616) + "Gerichtshofs noch nicht");
  assert.throws(() => reasonTrials("KVRE467542601", value + " Gerichtshofsnoch"));
  assert.throws(() => reasonTrials("KVRE467542601", " " + value));
  assert.throws(() => reasonTrials("KVRE467542601", trial.full));
  assert.throws(() => reasonTrials("unknown", value));
});

test("each outline change has a separate negative control", () => {
  const first = "1. a) Das Landgericht Bonn ".padEnd(4154);
  const value = first + "sei. I. Der Antrag auf Unterbrechung der Strafvollstreckung";
  const trial = reasonTrials("KVRE467412601", value);
  assert.deepEqual(trial.partial, ["I. " + value, value.replace(" I. ", " II. ")]);
  assert.equal(trial.full, "I. " + trial.partial[1]);
  assert.throws(() => reasonTrials("KVRE467412601", trial.full));
  assert.throws(() => reasonTrials("KVRE467412601", value + value));
  assert.throws(() => reasonTrials("KVRE467412601", trial.partial[1]));
});
