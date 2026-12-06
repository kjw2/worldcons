import assert from "node:assert/strict";
import test from "node:test";
import { compareChurchBurdenDecision, compareNeurisOfficialSource, suspectNeurisDissentHeadingOnly } from "../workers/async-pipeline/src/neuris-source-integrity";
import { bverfgOfficialDecisionUrl } from "../lib/ingest/official-source-verify";
import { neurisOfficialFixture } from "./helpers/neuris-official-fixture";
test("heading-only dissent is not a complete opinion; short substantive text is not blocked",()=>{
  const heading='Abweichende Meinung der Richterin Wallrabenstein zum Urteil des Zweiten Senats vom 2. Dezember 2026 - 2 BvE 15/25 "Stoffstrombilanzverordnung" -';
  assert.equal(suspectNeurisDissentHeadingOnly(heading),true);
  assert.equal(suspectNeurisDissentHeadingOnly('<h2>'+heading+'</h2>'),true);
  assert.equal(suspectNeurisDissentHeadingOnly(heading+'\n1\nIch widerspreche der Mehrheit.'),false);
  assert.equal(suspectNeurisDissentHeadingOnly("Ich widerspreche."),false);
  assert.equal(suspectNeurisDissentHeadingOnly(null),false);
  assert.equal(compareChurchBurdenDecision("",{}),null);
});

const identity = {
  ecli: "ECLI:DE:BVerfG:2026:rs20261103.1bvr006726",
  decisionDate: "2026-11-03",
  dockets: ["1 BvR 67/26", "1 BvR 350/25"],
};
const url = bverfgOfficialDecisionUrl(identity.ecli, identity.decisionDate)!;
const tenor = "Die Anträge werden verworfen. Die Gerichtsgebühr beträgt 1.000 Euro.";
const gruende = "Das Gericht prüft beide Anträge (vgl. Beispiel <C>). Die Anträge sind unzulässig.";
const dissent = {
  heading: "Sondervotum der Richterin Mustermann",
  paragraphs: ["Ich halte den ersten Antrag für zulässig.", "Über den zweiten Antrag ist gesondert zu entscheiden."],
  signer: "Mustermann",
};
const api = { tenor, gruende };
const html = neurisOfficialFixture({ ...identity, tenor: "<p>" + tenor + "</p>",
  reasons: '<h3>I.</h3><p class="is-anchor" id="1">1</p><p>' + gruende.replace("<C>", "&lt;C&gt;") + "</p>", dissent });

test("derives a single allowlisted HTTPS URL from the ECLI and calendar date", () => {
  assert.equal(url, "https://www.bundesverfassungsgericht.de/SharedDocs/Entscheidungen/DE/2026/11/rs20261103_1bvr006726.html?nn=68112");
  assert.equal(bverfgOfficialDecisionUrl(identity.ecli, "2026-11-04"), null);
  assert.equal(bverfgOfficialDecisionUrl(identity.ecli.replace("1103", "1131"), "2026-11-31"), null);
  assert.equal(bverfgOfficialDecisionUrl(identity.ecli + "/other", identity.decisionDate), null);
});

test("recovers missing and title-only dissent and distinguishes complete official equality", () => {
  const missing = compareNeurisOfficialSource(identity, api, { url, html });
  assert.equal(missing.state, "supplemented_missing_dissent");
  assert.ok("body" in missing && missing.body.includes("<C>"));
  assert.ok("appendix" in missing && missing.appendix.startsWith(dissent.heading + "\n1\n"));
  const titleOnly = compareNeurisOfficialSource(identity, { ...api, abweichendeMeinung: dissent.heading }, { url, html });
  assert.equal(titleOnly.state, "supplemented_title_only_dissent");
  assert.ok("appendix" in titleOnly && titleOnly.appendix.endsWith("\nMustermann") && !titleOnly.appendix.includes(dissent.heading));
  const full = compareNeurisOfficialSource(identity, { ...api,
    abweichendeMeinung: [dissent.heading, "1", dissent.paragraphs[0], "2", dissent.paragraphs[1], dissent.signer].join("\n"),
  }, { url, html });
  assert.deepEqual("dissentParagraphs" in full ? [full.state, full.dissentParagraphs, full.appendix] : full, ["equal", 2, ""]);
  const unlabeled = compareNeurisOfficialSource(identity, { ...api, abweichendeMeinung: dissent.paragraphs.join(" ") }, { url, html });
  assert.equal(unlabeled.state, "equal");
  assert.ok("body" in unlabeled && unlabeled.body.includes(dissent.heading + "\n" + dissent.paragraphs[0]));
  const withoutDissent = neurisOfficialFixture({ ...identity, tenor, reasons: gruende.replace("<C>", "&lt;C&gt;") });
  assert.equal(compareNeurisOfficialSource(identity, api, { url, html: withoutDissent }).state, "equal");
  assert.deepEqual(compareNeurisOfficialSource(identity, { ...api, abweichendeMeinung: dissent.heading }, { url, html: withoutDissent }),
    { state: "rejected", reason: "dissent_mismatch" });
});

test("rejects ambiguous or incomplete court renders and changed substantive text", async t => {
  const cases: [string, string, string, Record<string, unknown>?][] = [
    ["in-body ECLI", "official_identity", html.replace(identity.ecli, identity.ecli.replace("0067", "0068"))],
    ["second docket", "official_dockets", html.replace(identity.dockets[1], "1 BvR 351/25")],
    ["docket set", "official_dockets", html.replace("- 1 BvR 350/25 -", "- 1 BvR 350/25 - und 1 BvR 11/2026")],
    ["conflicting API docket", "official_dockets", html, { aktenzeichen: "1 BvR 351/25" }],
    ["ambiguous alternate API ECLI", "official_identity", html, { abweichendeEclis: [identity.ecli + "2"] }],
    ["changed order", "order_mismatch", html.replace("verworfen", "zugelassen")],
    ["partial order", "order_mismatch", html.replace("Die Gerichtsgebühr beträgt 1.000 Euro.", "")],
    ["same-length changed reasons", "reasons_mismatch", html.replace("beide", "keine")],
    ["partial reasons", "reasons_mismatch", html.replace("Die Anträge sind unzulässig.", "")],
    ["citation punctuation", "reasons_mismatch", html.replace("&lt;C&gt;", "&lt;B&gt;")],
    ["different dissent title", "dissent_mismatch", html, { abweichendeMeinung: "Sondervotum der Richterin Beispiel" }],
    ["dissent date", "dissent_mismatch", html.replace(dissent.heading, dissent.heading + " zum Urteil vom 2. November 2026")],
    ["different dissent text", "dissent_mismatch", html, { abweichendeMeinung: dissent.heading + "\nIch stimme zu." }],
    ["truncated API dissent", "dissent_truncated", html, { abweichendeMeinung: dissent.heading + "\n" + dissent.paragraphs[0] }],
    ["truncated court dissent", "dissent_truncated", html.replace('id="2">2', 'id="3">3')],
    ["title-only court dissent", "dissent_truncated", neurisOfficialFixture({ ...identity, tenor,
      reasons: gruende.replace("<C>", "&lt;C&gt;"), dissent: { ...dissent, paragraphs: [] } })],
    ["direct identifiers", "source_identifiers_require_review", html.replace(dissent.paragraphs[0], "Kontakt: person@example.invalid.")],
    ["ambiguous court dissent", "official_structure", html.replace("c-decision__sondervotum", "unsupported-dissent")],
    ["partial page", "official_structure", html.replace("</html>", "")],
  ];
  for (const [name, reason, page, overrides] of cases) await t.test(name, () => {
    assert.deepEqual(compareNeurisOfficialSource(identity, { ...api, ...overrides }, { url, html: page }), { state: "rejected", reason });
  });
  assert.deepEqual(compareNeurisOfficialSource(identity, api, { url: url.replace("www.", ""), html }),
    { state: "rejected", reason: "official_identity" });
});
