import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { modelDisplayLabels } from "./model-display.js";
import { modelSelectorView, restoredModel } from "./model-filter.js";

const read = (path) => readFileSync(path, "utf8").replace(/^export /gm, "");
const providers = read("frontend/app/providers.js");
const listeners = read("frontend/app/provider-settings.js");

// Run the actual selector functions and change listeners with the real
// filter modules and page markup. Stub only unrelated settings, token-budget and API work.
function selector({ stored = {} } = {}) {
  const dom = new JSDOM(readFileSync("app/static/index.html", "utf8"), { runScripts: "outside-only" });
  const w = dom.window;
  Object.assign(w, { modelDisplayLabels, modelSelectorView, restoredModel });
  for (const id of ["model", "customModel", "llmBaseUrl", "curatedModelFilter", "showAllCuratedModels", "curatedModelFilterNote"]) {
    w[id] = w.document.getElementById(id);
  }
  w.appState = { appSettings: {} };
  w.CUSTOM_MODEL_VALUE = "__custom__";
  w.provider = {
    id: "router", curated_model_filter: true, default_model: "openrouter/free", public_models: ["openrouter/free"],
    model_presets: ["openrouter/free", "openai/gpt-5.6-luna", "openai/gpt-6-luna", "anthropic/claude-opus-5.5"],
  };
  w.unlocked = true;
  w.selectedProviderConfig = () => w.provider;
  w.customModelAllowed = () => w.unlocked;
  w.selectedProviderApiKey = w.selectedProviderBaseUrl = () => "";
  // What the browser remembered for the provider (`provider_settings[id]`).
  w.selectedProviderSettings = () => stored;
  w.escapeHtml = (value) => String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  w.updateCustomModelVisibility = w.updateLlmPolicyNote = w.updateContextWindowForSelectedModel = w.persistLlmSettings = w.renderCacheButton = () => {};
  w.eval(providers.slice(providers.indexOf("function populateModels("), providers.indexOf("function updateLlmPolicyNote(")));
  w.eval(listeners.match(/^\s*showAllCuratedModels.addEventListener.*$/m)[0]);
  w.eval(listeners.slice(listeners.indexOf('model.addEventListener("change"'), listeners.indexOf('llmUnlockPassword.addEventListener("input"')));
  w.refreshModelOptions();
  return w;
}

describe("curated model selector integration", () => {
  it("starts compact and the real toggle opens the full catalogue", () => {
    const w = selector();
    expect(w.model.value).toBe("openrouter/free");
    expect(w.curatedModelFilter.hidden).toBe(false);
    expect([...w.model.options].map((o) => o.value)).toEqual(["openrouter/free", "openai/gpt-6-luna", "__custom__"]);
    w.showAllCuratedModels.checked = true;
    w.showAllCuratedModels.dispatchEvent(new w.Event("change"));
    expect([...w.model.options].map((o) => o.value)).toContain("anthropic/claude-opus-5.5");
    expect(w.model.value).toBe("openrouter/free");
  });

  it("retains an older selection on collapse, then removes it after choosing a current model", () => {
    const w = selector();
    w.showAllCuratedModels.checked = true;
    w.showAllCuratedModels.dispatchEvent(new w.Event("change"));
    w.model.value = "openai/gpt-5.6-luna";
    w.model.dispatchEvent(new w.Event("change"));
    w.showAllCuratedModels.checked = false;
    w.showAllCuratedModels.dispatchEvent(new w.Event("change"));
    expect(w.model.value).toBe("openai/gpt-5.6-luna");
    expect(w.curatedModelFilterNote.textContent).toContain("mimo filtr");
    w.model.value = "openai/gpt-6-luna";
    w.model.dispatchEvent(new w.Event("change"));
    expect([...w.model.options].map((o) => o.value)).not.toContain("openai/gpt-5.6-luna");
    expect(w.model.value).toBe("openai/gpt-6-luna");
  });

  it("removes paid choices and hides the toggle when access is locked again", () => {
    const w = selector();
    w.model.value = "openai/gpt-6-luna";
    w.showAllCuratedModels.checked = true;
    w.unlocked = false;
    w.refreshModelOptions();
    expect(w.curatedModelFilter.hidden).toBe(true);
    expect([...w.model.options].map((o) => o.value)).toEqual(["openrouter/free"]);
    expect(w.model.value).toBe("openrouter/free");
  });

  it("preserves a custom model choice and leaves other providers unfiltered", () => {
    const w = selector();
    w.customModel.value = "vendor/custom";
    w.model.value = "__custom__";
    w.model.dispatchEvent(new w.Event("change"));
    expect(w.model.value).toBe("__custom__");
    expect(w.customModel.value).toBe("vendor/custom");
    w.provider = { ...w.provider, id: "other", curated_model_filter: false };
    w.refreshModelOptions();
    expect(w.curatedModelFilter.hidden).toBe(true);
    expect([...w.model.options].map((o) => o.value)).toContain("anthropic/claude-opus-5.5");
  });

  it("restores the model remembered for the provider on a page load", () => {
    const w = selector({ stored: { model: "openai/gpt-6-luna" } });
    expect(w.model.value).toBe("openai/gpt-6-luna");
  });

  it("restores a remembered model hidden by the filter and keeps it visible", () => {
    const w = selector({ stored: { model: "openai/gpt-5.6-luna" } });
    expect(w.model.value).toBe("openai/gpt-5.6-luna");
    expect(w.curatedModelFilterNote.textContent).toContain("mimo filtr");
  });

  it("restores a remembered free-text model as Jiný", () => {
    const w = selector({ stored: { model: "__custom__", custom_model: "vendor/custom" } });
    expect(w.model.value).toBe("__custom__");
    expect(w.customModel.value).toBe("vendor/custom");
  });

  it("falls back to the provider default when the remembered model is no longer offered", () => {
    expect(selector({ stored: { model: "openai/gone" } }).model.value).toBe("openrouter/free");
    const locked = selector({ stored: { model: "__custom__", custom_model: "vendor/custom" } });
    locked.model.value = "";
    locked.unlocked = false;
    locked.refreshModelOptions();
    expect(locked.model.value).toBe("openrouter/free");
  });
});
