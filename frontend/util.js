// Small helpers shared by the page code.
import { formatRequestErrorDetail } from "./token-budget.js";

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function cssEscape(value) {
  if (window.CSS?.escape) {
    return window.CSS.escape(String(value || ""));
  }
  return String(value || "").replace(/["\\]/g, "\\$&");
}

export async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export function formatErrorDetail(detail) {
  return formatRequestErrorDetail(detail);
}

export function requestError(detail, fallback) {
  const error = new Error(formatErrorDetail(detail || fallback));
  error.detail = detail;
  return error;
}

export function nullableNumber(value) {
  if (value === "") {
    return null;
  }
  return Number(value);
}

export function nullableInteger(value) {
  if (value === "") {
    return null;
  }
  return Number.parseInt(value, 10);
}

export function nullableString(value) {
  const trimmed = String(value || "").trim();
  return trimmed ? trimmed : null;
}

export function shortenText(text, limit = 80) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (compact.length <= limit) {
    return compact;
  }
  return `${compact.slice(0, limit - 1).trimEnd()}…`;
}
