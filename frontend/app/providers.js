// LLM providers and models: the selectors, their options including reasoning effort, the labels of
// used models and the LLM settings stored in the browser.
import { modelDisplayLabels, shortenModelName } from "../model-display.js";
import { modelSelectorView, restoredModel } from "../model-filter.js";
import { escapeHtml } from "../util.js";
import { isAdmin, viewingAsUser } from "./admin-access.js";
import { LLM_SETTINGS_STORAGE_KEY, trySetLocalStorageJson } from "./browser-storage.js";
import { renderCacheButton } from "./cache-admin.js";
import { modelDisplayName } from "./conversation-settings-sync.js";
import {
  customModel,
  customProviderBaseUrl,
  customProviderDefaultModel,
  customProviderModels,
  customProviderName,
  llmApiKey,
  llmBaseUrl,
  llmProvider,
  llmUnlockPassword,
  model,
  reasoningEffort,
  reasoningEffortField,
  showAllCuratedModels,
} from "./dom.js";
import { appState } from "./state.js";
import { updateContextWindowForSelectedModel } from "./token-budget-fields.js";
import { getWpConfig } from "./wp-select.js";

const curatedModelFilter = document.querySelector("#curatedModelFilter");
const curatedModelFilterNote = document.querySelector("#curatedModelFilterNote");
const customModelField = document.querySelector("#customModelField");
const llmPolicyNote = document.querySelector("#llmPolicyNote");

export const CUSTOM_PROVIDER_ID = "custom";
const DEFAULT_CUSTOM_PROVIDER_LABEL = "Custom provider";
export const CUSTOM_MODEL_VALUE = "__custom__";

export function normalizeProviderId(providerId) {
  return String(providerId || "").trim().toLowerCase();
}

// Whether the selected provider may receive this WP's collection content. The
// restriction lives on the WP (allowed_providers in the instance config), not on
// individual collection ids, which change as new collection versions are
// published. A custom provider never matches a configured one.
export function wpAllowsSelectedProvider(wp) {
  const allowed = wp?.allowed_providers;
  if (!Array.isArray(allowed)) {
    return true;
  }
  const selected = normalizeProviderId(llmProvider.value);
  return selected !== CUSTOM_PROVIDER_ID && allowed.includes(selected);
}

export function loadLlmSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(LLM_SETTINGS_STORAGE_KEY) || "{}");
    if (raw.provider_settings && typeof raw.provider_settings === "object") {
      return {
        selected_provider: typeof raw.selected_provider === "string" ? normalizeProviderId(raw.selected_provider) : "",
        provider_settings: raw.provider_settings,
        admin_password: typeof raw.admin_password === "string" ? raw.admin_password : "",
      };
    }
    const legacyProvider = typeof raw.llm_provider === "string" ? normalizeProviderId(raw.llm_provider) : "";
    const legacySettings = legacyProvider
      ? {
          [legacyProvider]: {
            base_url: typeof raw.llm_base_url === "string" ? raw.llm_base_url : "",
            api_key: typeof raw.llm_api_key === "string" ? raw.llm_api_key : "",
            custom_model: typeof raw.llm_custom_model === "string" ? raw.llm_custom_model : "",
          },
        }
      : {};
    return {
      selected_provider: legacyProvider,
      provider_settings: legacySettings,
      admin_password: typeof raw.admin_password === "string" ? raw.admin_password : "",
    };
  } catch {
    return { selected_provider: "", provider_settings: {}, admin_password: "" };
  }
}

export function customProviderSettings() {
  return (appState.llmSettingsState.provider_settings || {})[CUSTOM_PROVIDER_ID] || {};
}

// Without a base URL the custom provider cannot be called, so a name or key
// alone (for example one a password manager filled in) does not offer it.
function customProviderConfigured() {
  return Boolean(String(customProviderSettings().base_url || "").trim());
}

function customProviderConfig() {
  const settings = customProviderSettings();
  const defaultModel = String(settings.default_model || settings.custom_model || "").trim();
  const configuredModels = splitModelList(settings.models || "");
  const modelPresets = Array.from(new Set([defaultModel, settings.custom_model, ...configuredModels].filter(Boolean)));
  return {
    id: CUSTOM_PROVIDER_ID,
    label: String(settings.label || "").trim() || DEFAULT_CUSTOM_PROVIDER_LABEL,
    base_url: String(settings.base_url || "").trim(),
    default_model: defaultModel,
    model_presets: modelPresets,
    public_models: [],
    supports_streaming: true,
    api_key_label: "API key",
  };
}

export function getLlmProviders(settings = appState.appSettings) {
  const configuredProviders = Array.isArray(settings.llm_providers) ? settings.llm_providers : [];
  const providers = configuredProviders.filter((provider) => provider?.id !== CUSTOM_PROVIDER_ID);
  return customProviderConfigured() ? [...providers, customProviderConfig()] : providers;
}

export function configuredEnvProviders(settings = appState.appSettings) {
  return (Array.isArray(settings.llm_providers) ? settings.llm_providers : []).filter(
    (provider) => provider?.id !== CUSTOM_PROVIDER_ID,
  );
}

// Writes the settings to localStorage; false when it is full. The view as a regular user keeps
// changes in memory only: hiding the admin models moves the selection, and that must not replace
// the admin's own choice.
function storeLlmSettings() {
  if (viewingAsUser()) {
    return true;
  }
  return trySetLocalStorageJson(LLM_SETTINGS_STORAGE_KEY, {
    selected_provider: appState.llmSettingsState.selected_provider,
    provider_settings: appState.llmSettingsState.provider_settings,
    admin_password: appState.llmSettingsState.admin_password,
  });
}

export function persistLlmSettings() {
  const providerId = normalizeProviderId(llmProvider.value);
  const providerSettings = { ...(appState.llmSettingsState.provider_settings || {}) };
  const selectedSettings = { ...(providerSettings[providerId] || {}) };
  selectedSettings.custom_model = customModel.value.trim();
  // The selector's value ("__custom__" for "Jiný"), restored after a reload or
  // when switching back to this provider. Empty before the options are filled.
  if (model.value) {
    selectedSettings.model = model.value;
  }
  providerSettings[providerId] = selectedSettings;
  providerSettings[CUSTOM_PROVIDER_ID] = {
    ...(providerSettings[CUSTOM_PROVIDER_ID] || {}),
    label: customProviderName.value.trim(),
    base_url: customProviderBaseUrl.value.trim(),
    default_model: customProviderDefaultModel.value.trim(),
    models: customProviderModels.value.trim(),
  };
  if (providerId === CUSTOM_PROVIDER_ID) {
    providerSettings[CUSTOM_PROVIDER_ID] = {
      ...providerSettings[CUSTOM_PROVIDER_ID],
      custom_model: customModel.value.trim(),
    };
  }
  appState.llmSettingsState = {
    // On a provider-restricted WP the select may hold an auto-picked provider;
    // keep the user's saved choice (an explicit change updates it first).
    selected_provider: activeWpAllowedProviders() ? appState.llmSettingsState.selected_provider || providerId : providerId,
    provider_settings: providerSettings,
    admin_password: llmUnlockPassword.value,
  };
  // Quota-safe: a full localStorage must NOT throw here. This runs inside the
  // admin-unlock try/catch, where a raw setItem throw would be misreported as a
  // failed login. Returns whether the settings were actually persisted.
  return storeLlmSettings();
}

// Returns whether the change could be stored, as clearProviderApiKey does.
export function saveProviderApiKey(providerId, apiKey) {
  const normalizedProviderId = normalizeProviderId(providerId);
  const nextApiKey = String(apiKey || "").trim();
  if (!normalizedProviderId || !nextApiKey) {
    return false;
  }
  const providerSettings = { ...(appState.llmSettingsState.provider_settings || {}) };
  providerSettings[normalizedProviderId] = {
    ...(providerSettings[normalizedProviderId] || {}),
    api_key: nextApiKey,
    api_key_saved: true,
  };
  appState.llmSettingsState = {
    ...appState.llmSettingsState,
    provider_settings: providerSettings,
  };
  // Quota-safe like persistLlmSettings: with a full localStorage the change
  // holds for this page only.
  return storeLlmSettings();
}

export function clearProviderApiKey(providerId) {
  const normalizedProviderId = normalizeProviderId(providerId);
  if (!normalizedProviderId) {
    return false;
  }
  const providerSettings = { ...(appState.llmSettingsState.provider_settings || {}) };
  providerSettings[normalizedProviderId] = {
    ...(providerSettings[normalizedProviderId] || {}),
  };
  delete providerSettings[normalizedProviderId].api_key;
  delete providerSettings[normalizedProviderId].api_key_saved;
  appState.llmSettingsState = {
    ...appState.llmSettingsState,
    provider_settings: providerSettings,
  };
  // Quota-safe like persistLlmSettings: with a full localStorage the change
  // holds for this page only.
  return storeLlmSettings();
}

function selectedProviderSettings(providerId = llmProvider.value) {
  return (appState.llmSettingsState.provider_settings || {})[normalizeProviderId(providerId)] || {};
}

export function selectedProviderApiKey(providerId = llmProvider.value) {
  const settings = selectedProviderSettings(providerId);
  return settings.api_key_saved === true ? String(settings.api_key || "").trim() : "";
}

export function selectedProviderBaseUrl(providerId = llmProvider.value) {
  const normalizedProviderId = normalizeProviderId(providerId);
  if (normalizedProviderId === CUSTOM_PROVIDER_ID) {
    return String(customProviderSettings().base_url || "").trim();
  }
  const provider = getLlmProviders(appState.appSettings).find((item) => item.id === normalizedProviderId);
  return provider?.base_url || "";
}

function splitModelList(value) {
  return String(value || "")
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function customModelAllowed(provider = selectedProviderConfig()) {
  return Boolean(provider?.id === CUSTOM_PROVIDER_ID || isAdmin() || selectedProviderApiKey(provider?.id).trim());
}

// Reasoning support is server-declared data, per provider — the instance config
// plus whatever the provider's own catalogue publishes — not something the
// client knows how to guess. A model that declares nothing gets no control at
// all and no reasoning parameter is sent, which is the old behaviour.
export const REASONING_DEFAULT_VALUE = "";

function selectedModelReasoning(modelName = selectedModelValue(), provider = selectedProviderConfig()) {
  const byModel = provider?.model_reasoning && typeof provider.model_reasoning === "object"
    ? provider.model_reasoning
    : {};
  const modelKey = String(modelName || "").trim();
  const support = byModel[modelKey] || provider?.reasoning_default || null;
  return support && Array.isArray(support.efforts) && support.efforts.length ? support : null;
}

const REASONING_EFFORT_LABELS = {
  none: "vypnuto",
  minimal: "minimální",
  low: "nízké",
  medium: "střední",
  high: "vysoké",
  xhigh: "velmi vysoké",
  max: "maximální",
};

export function refreshReasoningEffortOptions() {
  if (!reasoningEffortField || !reasoningEffort) {
    return;
  }
  const support = selectedModelReasoning();
  if (!support) {
    reasoningEffortField.hidden = true;
    reasoningEffort.innerHTML = "";
    return;
  }
  const previous = reasoningEffort.value;
  const defaultLabel = support.default
    ? `Výchozí (${REASONING_EFFORT_LABELS[support.default] || support.default})`
    : "Výchozí";
  const options = [`<option value="${REASONING_DEFAULT_VALUE}">${escapeHtml(defaultLabel)}</option>`].concat(
    support.efforts.map(
      (effort) => `<option value="${escapeHtml(effort)}">${escapeHtml(REASONING_EFFORT_LABELS[effort] || effort)}</option>`,
    ),
  );
  reasoningEffort.innerHTML = options.join("");
  reasoningEffort.value = support.efforts.includes(previous) ? previous : REASONING_DEFAULT_VALUE;
  reasoningEffortField.hidden = false;
}

// The active WP's provider restriction (allowed_providers) hides every other
// provider, including the custom one, from the select.
function activeWpAllowedProviders() {
  const allowed = getWpConfig(appState.activeWpId)?.allowed_providers;
  return Array.isArray(allowed) ? allowed : null;
}

export function populateProviderOptions(providers, currentProvider) {
  const allowed = activeWpAllowedProviders();
  const uniqueProviders = Array.isArray(providers)
    ? providers
      .filter(Boolean)
      .filter((provider, index, items) => items.findIndex((item) => item.id === provider.id) === index)
      .filter((provider) => !allowed || allowed.includes(provider.id))
    : [];
  llmProvider.innerHTML = uniqueProviders
    .map((provider) => `<option value="${escapeHtml(provider.id)}">${escapeHtml(provider.label || provider.id)}</option>`)
    .join("");
  const resolvedCurrentProvider = normalizeProviderId(currentProvider);
  llmProvider.value = uniqueProviders.some((provider) => provider.id === resolvedCurrentProvider)
    ? resolvedCurrentProvider
    : uniqueProviders[0]?.id || "";
}

// Rebuild the provider options after a WP change. The preferred provider (by
// default the user's saved choice) comes back when it is allowed again;
// otherwise the first allowed provider is used.
export function syncProviderOptionsToWp(preferredProvider = appState.llmSettingsState.selected_provider || llmProvider.value) {
  const before = llmProvider.value;
  populateProviderOptions(getLlmProviders(appState.appSettings), preferredProvider);
  if (llmProvider.value !== before) {
    loadProviderValues(llmProvider.value, { preferStored: true });
    refreshModelOptions(appState.appSettings, {
      currentModel: rememberedModelForProvider(selectedProviderConfig(appState.appSettings)),
    });
    updateContextWindowForSelectedModel();
  }
}

export function selectedProviderConfig(settings = appState.appSettings) {
  const providers = getLlmProviders(settings);
  const providerId = normalizeProviderId(llmProvider?.value || settings.llm_provider || "");
  return providers.find((provider) => provider.id === providerId) || providers[0] || null;
}

export function providerPublicModels(provider = selectedProviderConfig(), settings = appState.appSettings) {
  if (!provider) {
    return [];
  }
  const providerModels = new Set(Array.isArray(provider?.model_presets) ? provider.model_presets.filter(Boolean) : []);
  const publicModels = Array.isArray(provider?.public_models) ? provider.public_models.filter(Boolean) : [];
  return publicModels.filter((model) => providerModels.has(model));
}

export function loadProviderValues(providerId, { preferStored = false } = {}) {
  const provider = getLlmProviders(appState.appSettings).find((item) => item.id === providerId) || null;
  const providerSettings = (appState.llmSettingsState.provider_settings || {})[providerId] || {};
  const baseUrl = preferStored && providerSettings.base_url ? providerSettings.base_url : provider?.base_url || "";
  const customModelValue = providerSettings.custom_model || "";
  llmProvider.value = providerId || provider?.id || "";
  llmBaseUrl.value = baseUrl;
  llmApiKey.value = "";
  customModel.value = customModelValue;
}

export function providerLabelForId(providerId) {
  const normalized = normalizeProviderId(providerId);
  const provider = getLlmProviders(appState.appSettings).find((item) => item.id === normalized);
  return provider?.label || normalized || "—";
}

function populateModels(presets, currentModel, allowCustom = false) {
  const uniqueModels = Array.from(new Set(presets.filter(Boolean)));
  // Compact labels as in conversation mode; the raw id stays as the value and tooltip.
  const labels = modelDisplayLabels(uniqueModels);
  const options = uniqueModels.map((modelName, index) => (
    `<option value="${escapeHtml(modelName)}" title="${escapeHtml(modelName)}">${escapeHtml(labels[index] || modelName)}</option>`
  ));
  if (allowCustom) {
    options.push(`<option value="${escapeHtml(CUSTOM_MODEL_VALUE)}">Jiný</option>`);
  }
  model.innerHTML = options.join("");

  let selectedModel = currentModel;
  if (allowCustom && ((currentModel && !uniqueModels.includes(currentModel)) || (!currentModel && customModel.value.trim()))) {
    selectedModel = CUSTOM_MODEL_VALUE;
    customModel.value = currentModel || customModel.value.trim();
  } else if (!allowCustom && !uniqueModels.includes(currentModel)) {
    selectedModel = uniqueModels[0] || currentModel;
  }
  model.value = selectedModel || "";
  updateCustomModelVisibility(allowCustom);
}

export function selectedModelValue() {
  return model.value === CUSTOM_MODEL_VALUE ? customModel.value.trim() : model.value;
}

export function refreshModelOptions(settings = appState.appSettings, { currentModel: forcedModel = null } = {}) {
  // Every change of admin access ends up here.
  renderCacheButton();
  const provider = selectedProviderConfig(settings);
  const browserApiKeyProvided = Boolean(selectedProviderApiKey(provider?.id));
  const unlocked = customModelAllowed(provider);
  // An empty selector (the first fill after a page load) restores the model
  // remembered for this provider.
  const currentModel = forcedModel !== null
    ? forcedModel
    : model.value === CUSTOM_MODEL_VALUE ? customModel.value.trim() : model.value || rememberedModelForProvider(provider);
  const view = modelSelectorView(provider, { unlocked, showAll: showAllCuratedModels.checked, currentModel });
  curatedModelFilter.hidden = !view.filterAvailable;
  curatedModelFilterNote.hidden = !view.filterAvailable || showAllCuratedModels.checked;
  curatedModelFilterNote.textContent = "V seznamu zobrazeno: Nejnovější GPT, Gemini, Claude Sonnet/Haiku a DeepSeek"
    + (view.selectedOutsideFilter ? " Aktuálně vybraný model je ponechán mimo filtr." : "");
  populateModels(view.models, currentModel, unlocked);
  const providerBaseUrl = provider?.base_url || "";
  llmBaseUrl.value = selectedProviderBaseUrl(provider?.id) || providerBaseUrl;
  updateLlmPolicyNote(settings.llm_policy, unlocked, browserApiKeyProvided);
  updateContextWindowForSelectedModel();
}

// The model this browser last chose for `provider` while the selector still
// offers it, else the provider's default.
export function rememberedModelForProvider(provider) {
  const stored = selectedProviderSettings(provider?.id);
  const storedModel = String(stored.model || "");
  const storedCustomModel = String(stored.custom_model || "");
  const unlocked = customModelAllowed(provider);
  const view = modelSelectorView(provider, {
    unlocked,
    showAll: showAllCuratedModels.checked,
    currentModel: storedModel === CUSTOM_MODEL_VALUE ? storedCustomModel : storedModel,
  });
  return restoredModel(provider, view.models, {
    storedModel,
    storedCustomModel,
    allowCustom: unlocked,
    customChoice: CUSTOM_MODEL_VALUE,
  });
}

function updateLlmPolicyNote(policy, unlocked = false, browserApiKeyProvided = false) {
  if (!llmPolicyNote) {
    return;
  }
  const provider = selectedProviderConfig();
  const providerLabel = provider.label || provider.id || "vybraného poskytovatele";
  if (browserApiKeyProvided) {
    llmPolicyNote.textContent = `Vlastní API klíč přepisuje uložený klíč pro ${providerLabel}. Při odeslání se ověří, že klíč patří k vybranému poskytovateli.`;
    return;
  }
  if (unlocked) {
    llmPolicyNote.textContent = `Admin přístup je aktivní: pro ${providerLabel} jsou dostupné všechny načtené modely a vlastní model.`;
    return;
  }
  const publicModels = providerPublicModels(provider, appState.appSettings);
  if (publicModels.length > 0) {
    llmPolicyNote.textContent = `Bez admin přístupu jsou pro ${providerLabel} dostupné aktuálně načtené veřejné modely: ${publicModels.join(", ")}.`;
    return;
  }
  llmPolicyNote.textContent = `Pro ${providerLabel} zadej API klíč v Nastavení, nebo nastav veřejné modely v .env.`;
}

export function updateCustomModelVisibility(unlocked) {
  // The options show compact names, so the exact id goes in the tooltip.
  model.title = model.value === CUSTOM_MODEL_VALUE ? "" : model.value;
  if (!customModelField) {
    return;
  }
  const showCustomField = unlocked && model.value === CUSTOM_MODEL_VALUE;
  customModelField.hidden = !showCustomField;
  customModelField.classList.toggle("is-hidden", !showCustomField);
}

// The requested id carries a host prefix ("LLM3.") the upstream server never
// echoes back, so the same model would otherwise be listed twice.
function sameModelId(requestedModel, upstreamModel) {
  return shortenModelName(requestedModel) === shortenModelName(upstreamModel);
}

export function formatModelUsageLabel(requestedModel, upstreamModel) {
  const requested = modelDisplayName(requestedModel);
  const upstream = modelDisplayName(upstreamModel);
  if (requested && upstream && requested !== upstream && !sameModelId(requestedModel, upstreamModel)) {
    return `${requested} · ${upstream}`;
  }
  return requested || upstream || "";
}

// The untouched ids behind formatModelUsageLabel, for a tooltip.
export function rawModelUsageLabel(requestedModel, upstreamModel) {
  const requested = String(requestedModel || "").trim();
  const upstream = String(upstreamModel || "").trim();
  if (requested && upstream && requested !== upstream && !sameModelId(requested, upstream)) {
    return `${requested} · ${upstream}`;
  }
  return requested || upstream || "";
}
