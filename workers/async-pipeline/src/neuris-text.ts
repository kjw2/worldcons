// Receipts written before this field existed must replay byte-for-byte.
export const NEURIS_TEXT_POLICY = "bverfg-neuris-pinpoints-v2";
export type NeurisTextPolicy = typeof NEURIS_TEXT_POLICY | "legacy";

export function receiptTextPolicy(receipt: { textPolicy?: unknown }): NeurisTextPolicy {
  if (!Object.hasOwn(receipt, "textPolicy")) return "legacy";
  if (receipt.textPolicy !== NEURIS_TEXT_POLICY) throw Error("neuris.invalid_text_policy");
  return NEURIS_TEXT_POLICY;
}

// NeuRIS mixes actual markup and unescaped legal references. Quote only
// recognized pinpoints before tag removal or HTML parsing. Already encoded
// references are left to the normal one-pass entity decoder.
export function protectPinpoints(text: string, policy: NeurisTextPolicy) {
  if (policy === "legacy") return text;
  // An isolated parliamentary page column (S. 22284 <B>) is not a
  // paired HTML bold tag. Preserve it only in that citation context.
  const columns = /<\/[a-d]\s*>/iu.test(text) ? text :
    text.replace(/(S\.[ \t\u00a0]*\d{1,6}[ \t\u00a0]+)<([A-D])>/gu, "$1&lt;$2&gt;");
  return columns.replace(/<(C|\d[^<>\r\n]{0,94})>/gu, (token, value: string) => {
    const normalized = value.replace(/[ \t\u00a0]+/gu, " ");
    // Compact "288ff.", lists "368, 379" and "102 f.Rn. 206 ff."
    // all occur in the archive. Validate a copy, preserve original spacing.
    const unit = /^\d{1,6}(?: ?f{1,2}\.)?(?: ?Rn\. ?\d{1,6}(?: ?f{1,2}\.)?)?$/u;
    return value === "C" || normalized.split(/, ?/u).every(part => unit.test(part))
      ? "&lt;" + value + "&gt;" : token;
  });
}
