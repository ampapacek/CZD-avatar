import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installAnalyticsFetch } from "./analytics.js";
import { getBrowserOwnerId } from "./browser-id.js";

function fakeStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

describe("installAnalyticsFetch", () => {
  const original = window.fetch;
  let nativeFetch;
  let onResponse;

  beforeEach(() => {
    vi.stubGlobal("localStorage", fakeStorage());
    vi.stubGlobal("sessionStorage", fakeStorage());
    nativeFetch = vi.fn(async () => new Response("{}"));
    onResponse = vi.fn();
    window.fetch = nativeFetch;
    installAnalyticsFetch({ onResponse });
  });

  afterEach(() => {
    window.fetch = original;
    vi.unstubAllGlobals();
  });

  it("adds the ids to requests to this server and keeps their own options", async () => {
    const response = await window.fetch("chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      analyticsTurnId: "turn-1",
      analyticsAppOpen: true,
    });

    const [url, init] = nativeFetch.mock.calls[0];
    expect(url).toBe("chat");
    expect(init.method).toBe("POST");
    expect(init).not.toHaveProperty("analyticsTurnId");
    expect(init.headers.get("Content-Type")).toBe("application/json");
    expect(init.headers.get("X-Client-Id")).toBe(getBrowserOwnerId());
    expect(init.headers.get("X-Session-Id")).toBeTruthy();
    expect(init.headers.get("X-Turn-Id")).toBe("turn-1");
    expect(init.headers.get("X-App-Open")).toBe("1");
    expect(onResponse).toHaveBeenCalledWith(response);
  });

  it("sends no ids to other servers", async () => {
    await window.fetch("https://example.test/api", { method: "POST" });

    expect(nativeFetch).toHaveBeenCalledWith("https://example.test/api", { method: "POST" });
    expect(onResponse).not.toHaveBeenCalled();
  });
});
