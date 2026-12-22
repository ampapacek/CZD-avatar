// Analytics ids and the fetch wrapper that sends them with every request to
// this server.
import { getBrowserOwnerId } from "./browser-id.js";

const ANALYTICS_SESSION_ID_STORAGE_KEY = "czdemos4ai-analytics-session-id";

export function newAnalyticsId() {
  return globalThis.crypto?.randomUUID?.()
    || `fallback-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function analyticsSessionId() {
  let value = sessionStorage.getItem(ANALYTICS_SESSION_ID_STORAGE_KEY);
  if (!value) {
    value = newAnalyticsId();
    sessionStorage.setItem(ANALYTICS_SESSION_ID_STORAGE_KEY, value);
  }
  return value;
}

// Replaces window.fetch. Must run before the first request. `onResponse` gets
// every response from this server. Requests may pass `analyticsTurnId` and
// `analyticsAppOpen` in their fetch options.
export function installAnalyticsFetch({ onResponse }) {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function analyticsFetch(input, init = {}) {
    const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
    if (url.origin !== window.location.origin) {
      return nativeFetch(input, init);
    }
    const { analyticsTurnId = null, analyticsAppOpen = false, ...fetchInit } = init;
    const headers = new Headers(fetchInit.headers || (input instanceof Request ? input.headers : undefined));
    headers.set("X-Client-Id", getBrowserOwnerId());
    headers.set("X-Session-Id", analyticsSessionId());
    if (analyticsTurnId) {
      headers.set("X-Turn-Id", analyticsTurnId);
    }
    if (analyticsAppOpen) {
      headers.set("X-App-Open", "1");
    }
    return nativeFetch(input, { ...fetchInit, headers }).then((response) => {
      onResponse(response);
      return response;
    });
  };
}
