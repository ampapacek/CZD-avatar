import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import {
  collectionKey,
  declaredOptions,
  matchingCollectionKey,
  optionValues,
  parseCollectionKey,
  readOptionControls,
  renderOptionControls,
  upgradeLegacyEntry,
  upgradeLegacyRetrievalSettings,
} from "./retrieval-options.js";
import { NO_SOURCES_COLLECTION } from "./source-mode.js";

const MSEARCH = {
  id: "msearch",
  options: [
    { name: "min_relative_score", label: "Min. vůči nejlepšímu", kind: "number", default: 0.3, minimum: 0, maximum: 1, step: 0.05, shown: true, note: "Blízko nejlepšímu." },
    { name: "min_confidence", label: "Min. confidence", kind: "number", default: null, minimum: 0, maximum: 1, step: 0.05, nullable: true, shown: true },
    { name: "rescore", label: "Re-ranking", kind: "boolean", default: false, shown: true, warning: "Pozor na škálu." },
    { name: "mode", label: "Režim", kind: "choice", default: "hybrid", choices: ["hybrid", "keyword"], shown: false },
  ],
};
const LOCAL = {
  id: "local",
  options: [
    { name: "min_relative_score", label: "Min. vůči nejlepšímu", kind: "number", default: 0.5, minimum: 0, maximum: 1, step: 0.05, shown: true },
    { name: "dense_weight", label: "Váha", kind: "number", default: 0.7, minimum: 0, maximum: 1, shown: false },
  ],
};

describe("collection keys", () => {
  it("round-trip a retriever and its collection", () => {
    expect(parseCollectionKey(collectionKey("msearch", "c1"))).toEqual({ retriever: "msearch", collection: "c1" });
    expect(parseCollectionKey(collectionKey("local", null))).toEqual({ retriever: "local", collection: null });
    expect(parseCollectionKey(NO_SOURCES_COLLECTION)).toBeNull();
    expect(parseCollectionKey("garbage")).toBeNull();
  });

  it("find a WP collection, by collection id alone when the retriever is not known", () => {
    const collections = [
      { id: "a", retriever: "msearch", collection: "c1" },
      { id: "b", retriever: "local", collection: null },
    ];
    expect(matchingCollectionKey(collections, { retriever: "local", collection: null })).toBe(collectionKey("local", null));
    expect(matchingCollectionKey(collections, { collection: "c1" })).toBe(collectionKey("msearch", "c1"));
    expect(matchingCollectionKey(collections, { retriever: "local", collection: "c1" })).toBeNull();
    expect(matchingCollectionKey(collections, null)).toBeNull();
  });
});

describe("option values", () => {
  it("are the shown options with their defaults", () => {
    expect(optionValues(MSEARCH)).toEqual({ min_relative_score: 0.3, min_confidence: null, rescore: false });
  });

  it("keep what another retriever shares when it is valid here", () => {
    expect(optionValues(LOCAL, { min_relative_score: 0.4, rescore: true })).toEqual({ min_relative_score: 0.4 });
    expect(optionValues(LOCAL, { min_relative_score: 7 })).toEqual({ min_relative_score: 0.5 });
    expect(optionValues(MSEARCH, { min_confidence: 0.2, rescore: "yes" }).rescore).toBe(false);
  });
});

describe("declared options", () => {
  it("drop what the retriever does not declare", () => {
    expect(declaredOptions(LOCAL, { min_relative_score: 0.2, rescore: true, dense_weight: 0.5 }))
      .toEqual({ min_relative_score: 0.2, dense_weight: 0.5 });
    expect(declaredOptions(null, { rescore: true })).toEqual({ rescore: true });
  });
});

describe("option controls", () => {
  function box() {
    return new JSDOM("<div id=box></div>").window.document.querySelector("#box");
  }

  it("draw the shown options and read back what they hold", () => {
    const container = box();
    renderOptionControls(container, MSEARCH, { min_relative_score: 0.45, min_confidence: null, rescore: true });

    expect([...container.querySelectorAll("[data-option]")].map((input) => input.dataset.option))
      .toEqual(["min_relative_score", "min_confidence", "rescore"]);
    expect(container.textContent).toContain("Blízko nejlepšímu.");
    expect(container.querySelector(".rescore-threshold-note").hidden).toBe(false);
    // A nullable option left at null stays null until it is moved.
    expect(readOptionControls(container, MSEARCH)).toEqual({ min_relative_score: 0.45, min_confidence: null, rescore: true });
    const confidence = container.querySelector('[data-option="min_confidence"]');
    confidence.value = "0.2";
    confidence.dispatchEvent(new container.ownerDocument.defaultView.Event("input"));
    expect(readOptionControls(container, MSEARCH).min_confidence).toBe(0.2);
  });

  it("leave the notes out when compact, and draw nothing without a retriever", () => {
    const container = box();
    renderOptionControls(container, MSEARCH, {}, { compact: true });
    expect(container.textContent).not.toContain("Blízko nejlepšímu.");
    renderOptionControls(container, null);
    expect(container.childElementCount).toBe(0);
  });
});

describe("settings saved before retrievers were named", () => {
  it("become a retrieval object", () => {
    expect(upgradeLegacyRetrievalSettings({
      question: "q",
      top_k: 8,
      retrieval_backend: "msearch",
      msearch_collection: "c1",
      msearch_mode: "hybrid",
      msearch_min_confidence: 0.1,
      msearch_rescore: true,
      min_relative_score: 0.3,
      rerank_enabled: false,
      use_sources: true,
    })).toEqual({
      question: "q",
      use_sources: true,
      retrieval: {
        collection: "c1",
        top_k: 8,
        options: { mode: "hybrid", min_confidence: 0.1, rescore: true, min_relative_score: 0.3 },
        rerank: { enabled: false },
      },
    });
  });

  it("turn the no-sources collection into use_sources and bump a version-2 snapshot", () => {
    expect(upgradeLegacyRetrievalSettings({ settings_version: 2, msearch_collection: NO_SOURCES_COLLECTION, top_k: 5 }))
      .toEqual({ settings_version: 3, use_sources: false, retrieval: { top_k: 5 } });
    expect(upgradeLegacyRetrievalSettings({ settings_version: 2, msearch_collection: "c1" }).use_sources).toBe(true);
  });

  it("leave current settings and entries alone", () => {
    const current = { use_sources: true, retrieval: { retriever: "msearch", collection: "c1" } };
    expect(upgradeLegacyRetrievalSettings(current)).toBe(current);
    const entry = { id: 1, settings: current };
    expect(upgradeLegacyEntry(entry)).toBe(entry);
    expect(upgradeLegacyEntry({ id: 2, settings: { top_k: 3 } })).toEqual({ id: 2, settings: { retrieval: { top_k: 3 } } });
    expect(upgradeLegacyEntry({ id: 3, settings: current, messages: [{ role: "assistant", settings: { msearch_rescore: false } }] }))
      .toEqual({ id: 3, settings: current, messages: [{ role: "assistant", settings: { retrieval: { options: { rescore: false } } } }] });
  });
});
