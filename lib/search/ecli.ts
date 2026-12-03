/** A complete ECLI is one identity; its punctuation is never reduced to a docket. */
export function normalizeEcliQuery(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.normalize("NFKC").trim().toLowerCase();
  if (normalized.length > 200) return null;
  return /^ecli:[a-z]{2}:[a-z0-9.]+:[0-9]{4}:[a-z0-9._-]+$/u.test(normalized)
    ? normalized
    : null;
}
