import { load } from "cheerio";

/** Extract only the exact public court rubrum and structurally verify its coverage. */
export function germanOfficialRubrum(html: string) {
  if (!/<\/main\s*>/iu.test(html) || !/<\/html\s*>\s*$/iu.test(html) || /[\u0000\ufffd]/u.test(html)) throw Error("german_rubrum.html_structure");
  const $=load(html),main=$("main"),decision=main.find(".c-decision");
  const rubrum=decision.children(".c-decision__rubrum");
  const order=decision.children(".c-decision__tenor"),reasons=decision.children(".c-decision__reasons");
  const judges=decision.children(".c-decision__judges");
  const list=rubrum.children("ol"),items=list.children("li");
  if(main.length!==1||decision.length!==1||rubrum.length!==1||order.length!==1||
     reasons.length!==1||judges.length!==1||list.length!==1||items.length!==67||
     rubrum.find("ol").length!==1||rubrum.find("li").length!==67||
     Object.keys(list.attr()??{}).length!==0||
     rubrum.find("script,style,template,noscript").length!==0)
    throw Error("german_rubrum.section_structure");
  const normalize=(s:string)=>s.normalize("NFC").split(/\r?\n/u).map(l=>l.replace(/[ \t\u00a0]+/gu," ").trim()).filter(Boolean).join("\n");
  const parties=items.toArray().map(x=>{
    if(Object.keys($(x).attr()??{}).length!==0)throw Error("german_rubrum.list_numbering");
    const t=normalize($(x).text());
    if(!/^der (?:Gemeinde|Stadt|Hansestadt|Landeshauptstadt) /u.test(t)||
       !/\bvertreten durch den Oberbürgermeister\b|\bvertreten durch den Bürgermeister\b|\bvertreten durch die Bürgermeisterin\b/u.test(t)||
       !/\b\d{5} [^\n]+/u.test(t))throw Error("german_rubrum.party_structure");
    return t;
  });
  if(new Set(parties.map(p=>p.split("\n")[0])).size!==67||
     !parties[0].startsWith("der Gemeinde Alpen,")||!parties[66].startsWith("der Stadt Wülfrath,"))
    throw Error("german_rubrum.party_identity");
  const blocks=rubrum.children().toArray().map(x=>{
    if($(x).is("ol"))return parties.map((p,i)=>String(i+1)+". "+p).join("\n\n");
    if($(x).is("br"))return "";
    if(!$(x).is("p,h2"))throw Error("german_rubrum.unexpected_block");
    return normalize($(x).text());
  }).filter(Boolean);
  const prefix=blocks.join("\n\n")+"\n\n";
  const tenor=normalize(order.text()),reasonText=normalize(reasons.text());
  const anchors=reasons.find(".is-anchor").toArray().map(x=>Number($(x).text().trim()));
  const signatures=judges.children("li").toArray().map(x=>normalize($(x).text()));
  if(!prefix.startsWith("BUNDESVERFASSUNGSGERICHT\n- 2 BvR 2097/16 -\n\n")||
     !prefix.includes("- Bevollmächtigte: (…) -")||
     !prefix.includes("am 7. Mai 2026 einstimmig beschlossen:")||
     tenor!=="Die Verfassungsbeschwerde wird nicht zur Entscheidung angenommen."||
     anchors.length!==70||anchors.some((n,i)=>n!==i+1)||
     signatures.join("|")!=="Wallrabenstein|Frank|Emmenegger"||
     !main.text().includes("ECLI:DE:BVerfG:2026:rk20260507.2bvr209716")||
     decision.children(".c-decision__sondervota").length!==0)
    throw Error("german_rubrum.decision_identity");
  return {prefix,parties,tenor,reasonText,paragraphs:anchors.length,signatures};
}
