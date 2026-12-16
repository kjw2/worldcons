import { bverfgDecisionIdentity } from "./official-source-verify";

// A listing's surrounding text can include the next or previous decision.
// Only accept a number actually printed there and encoded by this decision's ECLI.
export function matchingBverfgDocket(text: string, url: string): string | undefined {
  const suffix = bverfgDecisionIdentity(url)?.ecli.split(".").at(-1);
  if (!suffix) return;
  for (const m of text.matchAll(/\b([12])\s+(Bv[A-Za-z]+)\s+(\d{1,6})\s*\/\s*(\d{4}|\d{2})\b/g)) {
    const serial = String(Number(m[3]));
    const year = m[4].slice(-2);
    if (m[1] + m[2].toLowerCase() + serial.padStart(4, "0") + year === suffix)
      return m[1] + " " + m[2] + " " + serial + "/" + year;
  }
}

// Limit the match to the operative formula, not a quotation in the reasons.
export function germanNonAcceptance(text: string): boolean {
  const opening = text.slice(0, 8000).split(/\bG\s*r\s*ü\s*n\s*d\s*e\s*:/i)[0];
  return /beschlossen\s*:\s*Die\s+Verfassungsbeschwerde\s+wird\s+nicht\s+zur\s+Entscheidung\s+angenommen\s*\./i.test(opening);
}

export function germanPanel(text: string): string | undefined {
  // Use only the signature formula in the opening, never a cited decision in the reasons.
  const m = /\bhat\s+die\s+([1-9])\.\s+Kammer\s+des\s+(Ersten|Zweiten)\s+Senats\s+des\s+Bundesverfassungsgerichts\s+durch\b/i.exec(text.slice(0, 4000));
  if (m) return "제" + (m[2].toLowerCase() === "ersten" ? "1" : "2") + "재판부 제" + m[1] + "지정재판부";
}
