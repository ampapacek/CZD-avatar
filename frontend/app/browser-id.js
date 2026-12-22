// The random id of this browser, which marks the items it shared as its own.
const BROWSER_OWNER_ID_STORAGE_KEY = "czdemos4ai-browser-owner-id";

// Query string carrying this browser's owner id, so the server can mark which
// shared records are this browser's own ("mine") without revealing other owners.
export function ownerQuery() {
  return new URLSearchParams({ owner_id: getBrowserOwnerId() }).toString();
}

export function getBrowserOwnerId() {
  let ownerId = "";
  try {
    ownerId = localStorage.getItem(BROWSER_OWNER_ID_STORAGE_KEY) || "";
  } catch {
    ownerId = "";
  }
  if (!ownerId) {
    ownerId = generateBrowserOwnerId();
    try {
      localStorage.setItem(BROWSER_OWNER_ID_STORAGE_KEY, ownerId);
    } catch {
      // localStorage may be unavailable; fall back to an in-memory id for this session.
    }
  }
  return ownerId;
}

function generateBrowserOwnerId() {
  if (window.crypto?.randomUUID) {
    return `owner-${window.crypto.randomUUID()}`;
  }
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `owner-${Date.now().toString(36)}-${randomPart}`;
}
