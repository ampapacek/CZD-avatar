import { describe, expect, it } from "vitest";

import {
  CONVERSATION_SETTINGS_VERSION,
  effectiveConversationSettings,
  hasCurrentConversationSettings,
  hasUsableConversationSettings,
  mergeChangedSettings,
} from "./conversation-settings.js";

describe("conversation settings format", () => {
  it("accepts only the current explicit settings version", () => {
    expect(hasCurrentConversationSettings({ settings_version: CONVERSATION_SETTINGS_VERSION })).toBe(true);
    expect(hasCurrentConversationSettings({})).toBe(false);
    expect(hasCurrentConversationSettings(null)).toBe(false);
  });

  it("keeps version-less settings usable without calling them current", () => {
    expect(hasUsableConversationSettings({ model: "legacy-model" })).toBe(true);
    expect(hasCurrentConversationSettings({ model: "legacy-model" })).toBe(false);
    expect(hasUsableConversationSettings(null)).toBe(false);
    expect(hasUsableConversationSettings([])).toBe(false);
  });

  it("lets settings-less legacy conversations borrow the live fallback", () => {
    const fallback = {
      settings_version: CONVERSATION_SETTINGS_VERSION,
      model: "live-model",
      prompt_preset_id: "wp1-default",
    };

    expect(effectiveConversationSettings(null, fallback)).toEqual(fallback);
    expect(effectiveConversationSettings(null, fallback)).not.toBe(fallback);
  });

  it("fills only the missing retrieval settings from the live fallback", () => {
    const older = {
      model: "older-model",
      retrieval: { collection: "c-old", top_k: 7 },
    };
    const fallback = {
      model: "live-model",
      use_sources: true,
      retrieval: { retriever: "local", collection: null, top_k: 20, options: { min_relative_score: 0.25 } },
    };

    expect(effectiveConversationSettings(older, fallback)).toEqual({
      model: "older-model",
      use_sources: true,
      // Its own collection, so not the fallback's retriever (another one's).
      retrieval: { collection: "c-old", top_k: 7, options: { min_relative_score: 0.25 } },
    });
    expect(older).toEqual({ model: "older-model", retrieval: { collection: "c-old", top_k: 7 } });
    // Without a collection of its own it takes the fallback's, with its retriever.
    expect(effectiveConversationSettings({ model: "m" }, fallback).retrieval).toEqual(fallback.retrieval);
  });

  it("preserves explicit retrieval values, including false, zero and null", () => {
    const settings = {
      use_sources: false,
      retrieval: { retriever: "msearch", collection: null, top_k: 0, options: { rescore: false, min_confidence: null } },
    };
    const fallback = {
      use_sources: true,
      retrieval: { retriever: "local", collection: "x", top_k: 20, options: { rescore: true } },
    };

    expect(effectiveConversationSettings(settings, fallback)).toEqual(settings);
  });
});
