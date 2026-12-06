export function neurisOfficialFixture(options: {
  ecli: string;
  dockets: string[];
  tenor: string;
  reasons?: string;
  leitsatz?: string;
  dissent?: { heading: string; paragraphs: string[]; signer: string };
}) {
  const { ecli, dockets, tenor, reasons, leitsatz, dissent } = options;
  const signatures = "<ul class=c-decision__judges><li class=c-decision__judge>" + (dissent?.signer ?? "Muster") + "</li></ul>";
  return [
    "<html><body><main><div class=c-decision>",
    leitsatz ? "<div class=c-decision__principles>" + leitsatz + "</div>" : "",
    "<div class=c-decision__rubrum><p>BUNDESVERFASSUNGSGERICHT</p>",
    ...dockets.map(docket => "<p>- " + docket + " -</p>"),
    "<h2>In den Verfahren</h2><p>hat das Gericht durch " + (dissent?.signer ?? "Muster") + " beschlossen:</p></div>",
    "<div class=c-decision__tenor>" + tenor + "</div>",
    reasons ? "<div class=c-decision__reasons><p>G r ü n d e :</p>" + reasons + "</div>" : "",
    signatures,
    ...(dissent ? [
      "<ul class=c-decision__sondervota><li class=c-decision__sondervotum><h2>" + dissent.heading + "</h2>",
      ...dissent.paragraphs.map((text, i) => '<p class="is-anchor" id="' + (i + 1) + '">' + (i + 1) + "</p><p>" + text + "</p>"),
      signatures, "</li></ul>",
    ] : []),
    "</div><div class=l-widget><h2 class=l-widget__headline>European Case Law Identifier (ECLI):</h2>",
    "<div class=l-widget__content><p>" + ecli + "</p></div></div></main></body></html>",
  ].join("\n");
}
