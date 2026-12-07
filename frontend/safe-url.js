// Links in source cards and the footnote list come from retrieval metadata and
// from shared items written by other users, so only http(s) (or relative) URLs
// may become an href. Anything else (javascript:, data:, vbscript:...) is dropped.
const PLACEHOLDER_BASE = "http://relative.invalid/";

export function safeHttpUrl(value) {
  if (value === null || value === undefined) return "";
  const text = String(value).trim();
  if (!text) return "";
  try {
    const parsed = new URL(text, PLACEHOLDER_BASE);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? text : "";
  } catch {
    return "";
  }
}
