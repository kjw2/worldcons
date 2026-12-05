import assert from "node:assert/strict";
import test from "node:test";
import {suspectNeurisDissentHeadingOnly,compareChurchBurdenDecision} from "../workers/async-pipeline/src/neuris-source-integrity";
test("heading-only dissent is not a complete opinion; short substantive text is not blocked",()=>{
  const heading='Abweichende Meinung der Richterin Wallrabenstein zum Urteil des Zweiten Senats vom 2. Dezember 2026 - 2 BvE 15/25 "Stoffstrombilanzverordnung" -';
  assert.equal(suspectNeurisDissentHeadingOnly(heading),true);
  assert.equal(suspectNeurisDissentHeadingOnly('<h2>'+heading+'</h2>'),true);
  assert.equal(suspectNeurisDissentHeadingOnly(heading+'\n1\nIch widerspreche der Mehrheit.'),false);
  assert.equal(suspectNeurisDissentHeadingOnly("Ich widerspreche."),false);
  assert.equal(suspectNeurisDissentHeadingOnly(null),false);
  assert.equal(compareChurchBurdenDecision("",{}),null);
});
