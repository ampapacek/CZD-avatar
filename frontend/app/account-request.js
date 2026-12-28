// Calls to the account endpoints and their status lines, for the app and the admin page.
import { requestError, safeJson } from "../util.js";

export async function accountRequest(url, { method = "POST", body } = {}) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? {} : await safeJson(response);
  if (!response.ok) {
    throw requestError(data.detail, "Požadavek se nepovedl.");
  }
  return data;
}

export function setAccountStatus(element, message, variant = "") {
  element.textContent = message;
  element.className = variant ? `status ${variant}` : "status";
}
