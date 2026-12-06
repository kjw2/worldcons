type FixtureOpinion = { heading: string; paragraphs: string[]; signer: string };

export function neurisOfficialFixture(options: {
  ecli: string;
  dockets: string[];
  tenor: string;
  reasons?: string;
  leitsatz?: string;
  dissent?: FixtureOpinion | FixtureOpinion[];
}) {
  const { ecli, dockets, tenor, reasons, leitsatz, dissent } = options;
  const opinions = Array.isArray(dissent) ? dissent : dissent ? [dissent] : [];
  const signers = opinions.length ? [...new Set(opinions.map(opinion => opinion.signer))] : ["Muster"];
  const signatures = (names: string[]) => "<ul class=c-decision__judges>" + names.map(name =>
    `<li class=c-decision__judge>${name}</li>`).join("") + "</ul>";
  return [
    "<html><body><main><div class=c-decision>",
    leitsatz ? "<div class=c-decision__principles>" + leitsatz + "</div>" : "",
    "<div class=c-decision__rubrum><p>BUNDESVERFASSUNGSGERICHT</p>",
    ...dockets.map(docket => "<p>- " + docket + " -</p>"),
    "<h2>In den Verfahren</h2><p>hat das Gericht durch " + signers.join(" und ") + " beschlossen:</p></div>",
    "<div class=c-decision__tenor>" + tenor + "</div>",
    reasons ? "<div class=c-decision__reasons><p>G r ü n d e :</p>" + reasons + "</div>" : "",
    signatures(signers),
    ...(opinions.length ? [
      "<ul class=c-decision__sondervota>", ...opinions.flatMap(opinion => [
        "<li class=c-decision__sondervotum><h2>" + opinion.heading + "</h2>",
        ...opinion.paragraphs.map((text, i) => '<p class="is-anchor" id="' + (i + 1) + '">' + (i + 1) + "</p><p>" + text + "</p>"),
        signatures([opinion.signer]), "</li>",
      ]), "</ul>",
    ] : []),
    "</div><div class=l-widget><h2 class=l-widget__headline>European Case Law Identifier (ECLI):</h2>",
    "<div class=l-widget__content><p>" + ecli + "</p></div></div></main></body></html>",
  ].join("\n");
}
