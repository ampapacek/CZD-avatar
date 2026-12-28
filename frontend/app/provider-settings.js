// The access and model tabs of Settings: API keys, the custom provider, admin unlock and logout,
// and refreshing the model lists.
import { setModelDisplayNames } from "../model-display.js";
import { cssEscape, escapeHtml, formatErrorDetail, safeJson } from "../util.js";
import { isAdminAccount, setSharedPasswordVerified, viewingAsUser } from "./admin-access.js";
import {
  persistActiveConversationSettings,
  syncConversationControlsFromMain,
  syncSettingsDialogEditToOwners,
} from "./conversation-settings-sync.js";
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
  promptPreset,
  retrievalCollection,
  showAllCuratedModels,
  statusEl,
} from "./dom.js";
import { renderPlaceholderControls } from "./placeholders.js";
import { renderPromptPresets, updatePromptActionButtonStates } from "./prompt-presets.js";
import {
  CUSTOM_MODEL_VALUE,
  CUSTOM_PROVIDER_ID,
  clearProviderApiKey,
  configuredEnvProviders,
  customModelAllowed,
  customProviderSettings,
  getLlmProviders,
  loadProviderValues,
  normalizeProviderId,
  persistLlmSettings,
  populateProviderOptions,
  providerPublicModels,
  refreshModelOptions,
  rememberedModelForProvider,
  saveProviderApiKey,
  selectedModelValue,
  selectedProviderApiKey,
  selectedProviderConfig,
  updateCustomModelVisibility,
} from "./providers.js";
import { renderQueryTransformSettings } from "./query-transform-editor.js";
import { populateCollections } from "./retrieval-controls.js";
import { appState } from "./state.js";
import { updateContextWindowForSelectedModel } from "./token-budget-fields.js";
import { getWpConfig } from "./wp-select.js";

const unlockModelsButton = document.querySelector("#unlockModelsButton");
const logoutAdminButton = document.querySelector("#logoutAdminButton");
const toggleUnlockPasswordButton = document.querySelector("#toggleUnlockPasswordButton");
const unlockModelsStatus = document.querySelector("#unlockModelsStatus");
const refreshModelsButton = document.querySelector("#refreshModelsButton");
const modelRefreshStatus = document.querySelector("#modelRefreshStatus");
const providerApiKeyList = document.querySelector("#providerApiKeyList");
const customProviderApiKeyStatus = document.querySelector("#customProviderApiKeyStatus");
const apiKeyStorageNote = document.querySelector("#apiKeyStorageNote");
const customProviderApiKey = document.querySelector("#customProviderApiKey");
const saveCustomProviderApiKeyButton = document.querySelector("#saveCustomProviderApiKeyButton");
const clearCustomProviderApiKeyButton = document.querySelector("#clearCustomProviderApiKeyButton");

export function renderProviderApiKeyFields() {
  const providers = configuredEnvProviders(appState.appSettings);
  providerApiKeyList.innerHTML = providers
    .map((provider) => {
      const savedKey = selectedProviderApiKey(provider.id);
      const placeholder = savedKey ? "Klíč je nastavený" : provider.api_key_label || "API key";
      const providerLabel = provider.label || provider.id || "vybraného poskytovatele";
      const publicModels = providerPublicModels(provider, appState.appSettings);
      const policyNote =
        publicModels.length > 0
          ? `Bez admin přístupu jsou pro ${providerLabel} dostupné aktuálně načtené veřejné modely: ${publicModels.join(", ")}.`
          : `Pro ${providerLabel} zadej API klíč v Nastavení, nebo nastav veřejné modely v .env.`;
      return `
        <label class="field provider-key-row">
          <span>${escapeHtml(provider.label || provider.id)}</span>
          <div class="inline-actions">
            <div class="secret-field">
              <input type="password" data-provider-api-key="${escapeHtml(provider.id)}" value="${escapeHtml(savedKey)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" />
              <button class="secret-toggle" type="button" data-toggle-secret aria-label="Zobrazit API klíč" title="Zobrazit API klíč">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"></path>
                  <circle cx="12" cy="12" r="3"></circle>
                </svg>
              </button>
            </div>
            <button class="secondary" type="button" data-save-provider-api-key="${escapeHtml(provider.id)}">Uložit klíč</button>
            <button class="secondary danger-lite" type="button" data-clear-provider-api-key="${escapeHtml(provider.id)}">Smazat klíč</button>
          </div>
          <span class="field-note unlock-status" data-provider-api-key-status="${escapeHtml(provider.id)}" role="status" aria-live="polite"></span>
          <span class="field-note">${escapeHtml(policyNote)}</span>
        </label>
      `;
    })
    .join("");
}

export function populateCustomProviderFields() {
  const settings = customProviderSettings();
  customProviderName.value = String(settings.label || "").trim();
  customProviderBaseUrl.value = String(settings.base_url || "").trim();
  customProviderDefaultModel.value = String(settings.default_model || "").trim();
  customProviderModels.value = String(settings.models || "").trim();
  customProviderApiKey.value = selectedProviderApiKey(CUSTOM_PROVIDER_ID);
  customProviderApiKey.placeholder = selectedProviderApiKey(CUSTOM_PROVIDER_ID)
    ? "Klíč je nastavený"
    : "Uložit klíč pro vlastního providera";
}

function toggleSecretField(button) {
  const field = button.closest(".secret-field");
  const input = field?.querySelector("input");
  if (!input) {
    return;
  }
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  const label = show ? "Skrýt hodnotu" : "Zobrazit hodnotu";
  button.setAttribute("aria-label", label);
  button.title = label;
}

export async function verifyUnlockPassword({ silent = false } = {}) {
  const password = llmUnlockPassword.value.trim();
  if (!password) {
    setSharedPasswordVerified(false);
    refreshModelOptions(appState.appSettings);
    updatePromptActionButtonStates(promptPreset.value);
    renderQueryTransformSettings();
    if (!silent) {
      setUnlockStatus("Zadej admin heslo.", "error");
      statusEl.className = "status error";
      statusEl.textContent = "Zadej admin heslo.";
    }
    return false;
  }
  unlockModelsButton.disabled = true;
  if (!silent) {
    setUnlockStatus("Ověřuji heslo...");
  }
  try {
    const response = await fetch("unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await response.json();
    if (!response.ok || !data.unlocked) {
      // 429: the shared password is blocked for a while after repeated wrong guesses.
      throw new Error(response.status === 429 && data.detail ? data.detail : "Admin heslo není správné.");
    }
    setSharedPasswordVerified(true);
    // Unlock already succeeded server-side; persisting is best-effort, so a full
    // localStorage must not turn a valid login into a failure.
    const persisted = persistLlmSettings();
    refreshModelOptions(appState.appSettings);
    if (appState.conversationSettingsActive) {
      syncConversationControlsFromMain({ refreshOptions: true });
      // Locking can drop the selected model from the list and move model.value;
      // the thread's stored settings must follow, or the next turn silently runs
      // on a model the user no longer sees selected.
      persistActiveConversationSettings();
    }
    updatePromptActionButtonStates(promptPreset.value);
    renderQueryTransformSettings();
    if (!silent) {
      if (persisted) {
        setUnlockStatus("Admin přístup je aktivní.", "success");
        statusEl.className = "status";
        statusEl.textContent = "Admin přístup je aktivní.";
      } else {
        setUnlockStatus(
          "Admin přístup je aktivní pro tuto relaci, ale nepodařilo se ho uložit (plné úložiště prohlížeče – zkus smazat historii).",
          "success",
        );
        statusEl.className = "status";
        statusEl.textContent = "Admin přístup je aktivní (neuložen – plné úložiště).";
      }
    }
    return true;
  } catch (error) {
    setSharedPasswordVerified(false);
    refreshModelOptions(appState.appSettings);
    if (appState.conversationSettingsActive) {
      syncConversationControlsFromMain({ refreshOptions: true });
      // Locking can drop the selected model from the list and move model.value;
      // the thread's stored settings must follow, or the next turn silently runs
      // on a model the user no longer sees selected.
      persistActiveConversationSettings();
    }
    updatePromptActionButtonStates(promptPreset.value);
    renderQueryTransformSettings();
    if (!silent) {
      setUnlockStatus(error.message, "error");
      statusEl.className = "status error";
      statusEl.textContent = error.message;
    }
    return false;
  } finally {
    unlockModelsButton.disabled = viewingAsUser();
  }
}

// The view as a regular user must not touch the stored password, so its controls are off.
export function showUserViewInSettings() {
  for (const control of [llmUnlockPassword, unlockModelsButton, logoutAdminButton, toggleUnlockPasswordButton]) {
    control.disabled = true;
  }
  setUnlockStatus("Při zobrazení jako běžný uživatel nejde admin přístup měnit.");
  apiKeyStorageNote.textContent =
    "Při zobrazení jako běžný uživatel se změny API klíčů a vlastního poskytovatele neukládají, platí jen do jeho konce.";
}

function logoutAdminAccess() {
  setSharedPasswordVerified(false);
  llmUnlockPassword.value = "";
  persistLlmSettings();
  refreshModelOptions(appState.appSettings);
  renderPromptPresets();
  renderPlaceholderControls();
  renderQueryTransformSettings();
  const message = isAdminAccount()
    ? "Sdílené heslo bylo zapomenuto. Admin účet má přístup dál."
    : "Admin přístup byl odhlášen.";
  setUnlockStatus(message, "success");
  statusEl.className = "status";
  statusEl.textContent = message;
  if (appState.conversationSettingsActive) {
    syncConversationControlsFromMain({ refreshOptions: true });
    persistActiveConversationSettings();
  }
}

export function setUnlockStatus(message, variant = "") {
  if (!unlockModelsStatus) {
    return;
  }
  unlockModelsStatus.textContent = message;
  unlockModelsStatus.classList.toggle("success", variant === "success");
  unlockModelsStatus.classList.toggle("error", variant === "error");
}

// Stores the typed key, or deletes the saved one when `apiKey` is empty, redraws
// that part of the settings and says next to the key what happened.
function changeProviderApiKey(providerId, apiKey) {
  const hadKey = Boolean(selectedProviderApiKey(providerId));
  const saving = Boolean(apiKey.trim());
  const stored = saving ? saveProviderApiKey(providerId, apiKey) : clearProviderApiKey(providerId);
  const provider = getLlmProviders(appState.appSettings).find((item) => item.id === providerId);
  const label = provider?.label || (providerId === CUSTOM_PROVIDER_ID ? "vlastního poskytovatele" : providerId);
  let message = `Klíč pro ${label} je ${saving ? "uložený" : "smazaný"}.`;
  let variant = "success";
  if (!saving && !hadKey) {
    message = `Pro ${label} není uložený žádný klíč.`;
    variant = "";
  } else if (viewingAsUser()) {
    message = `Klíč pro ${label} je ${saving ? "nastavený" : "odebraný"} jen do konce zobrazení jako běžný uživatel.`;
  } else if (!stored) {
    message = `Klíč pro ${label} je ${saving ? "nastavený" : "odebraný"} jen do obnovení stránky, úložiště prohlížeče je plné.`;
    variant = "error";
  }
  let status = customProviderApiKeyStatus;
  if (providerId === CUSTOM_PROVIDER_ID) {
    populateCustomProviderFields();
  } else {
    renderProviderApiKeyFields();
    status = providerApiKeyList.querySelector(`[data-provider-api-key-status="${cssEscape(providerId)}"]`);
  }
  refreshModelOptions(appState.appSettings);
  status.textContent = message;
  status.classList.toggle("success", variant === "success");
  status.classList.toggle("error", variant === "error");
}

function setModelRefreshStatus(message, variant = "") {
  if (!modelRefreshStatus) {
    return;
  }
  modelRefreshStatus.textContent = message;
  modelRefreshStatus.classList.toggle("success", variant === "success");
  modelRefreshStatus.classList.toggle("error", variant === "error");
}

async function refreshProviderModels() {
  const previousProvider = normalizeProviderId(llmProvider.value);
  const previousModel = selectedModelValue();
  const originalLabel = refreshModelsButton.textContent;
  console.info("[rag-avatar] LLM model refresh requested", {
    trigger: "manual-refresh",
    provider: previousProvider,
  });
  refreshModelsButton.disabled = true;
  refreshModelsButton.textContent = "Obnovuji...";
  setModelRefreshStatus("Obnovuji modely a kolekce...");
  try {
    const response = await fetch("llm-providers/refresh", { method: "POST" });
    const data = await safeJson(response);
    if (!response.ok) {
      throw new Error(formatErrorDetail(data.detail || "Nepodařilo se obnovit seznam modelů."));
    }
    logLlmModelRefresh("manual-refresh", data);
    applyLlmSettingsUpdate(data, previousProvider);
    refreshModelOptions(appState.appSettings);
    if (Array.isArray(data.wps)) {
      // Live mSearch collections came back too; refresh the selector in place,
      // keeping the current collection selected when it still exists.
      appState.appSettings.wps = data.wps;
      populateCollections(retrievalCollection.value);
    }
    if (previousModel && Array.from(model.options).some((option) => option.value === previousModel)) {
      model.value = previousModel;
      updateContextWindowForSelectedModel();
    }
    renderProviderApiKeyFields();
    if (appState.conversationSettingsActive) {
      syncSettingsDialogEditToOwners();
      syncConversationControlsFromMain({ refreshOptions: true });
    }
    const provider = selectedProviderConfig(appState.appSettings);
    const modelCount = Array.isArray(provider?.model_presets) ? provider.model_presets.length : 0;
    const collectionCount = getWpConfig(appState.activeWpId)?.collections?.length ?? 0;
    setModelRefreshStatus(
      `Aktualizováno: ${modelCount} modelů, ${collectionCount} kolekcí v této WP.`,
      "success",
    );
  } catch (error) {
    console.error("[rag-avatar] LLM model refresh failed", {
      trigger: "manual-refresh",
      provider: previousProvider,
      error,
    });
    setModelRefreshStatus(error.message, "error");
  } finally {
    refreshModelsButton.disabled = false;
    refreshModelsButton.textContent = originalLabel;
  }
}

export function logLlmModelRefresh(trigger, settings) {
  const providers = Array.isArray(settings?.llm_providers) ? settings.llm_providers : [];
  console.info("[rag-avatar] LLM provider models loaded", {
    trigger,
    provider: settings?.llm_provider || "",
    model: settings?.llm_model || "",
    cache_ttl_seconds: settings?.llm_policy?.models_cache_ttl_seconds ?? null,
    providers: providers.map((provider) => ({
      id: provider.id,
      label: provider.label || provider.id,
      models: Array.isArray(provider.model_presets) ? provider.model_presets.length : 0,
      public_models: Array.isArray(provider.public_models) ? provider.public_models.length : 0,
      discover_models: provider.discover_models === true,
    })),
  });
}

function applyLlmSettingsUpdate(data, preferredProvider = llmProvider.value) {
  appState.appSettings = {
    ...appState.appSettings,
    llm_provider: data.llm_provider ?? appState.appSettings.llm_provider,
    llm_base_url: data.llm_base_url ?? appState.appSettings.llm_base_url,
    llm_model: data.llm_model ?? appState.appSettings.llm_model,
    llm_providers: Array.isArray(data.llm_providers) ? data.llm_providers : appState.appSettings.llm_providers,
    model_presets: Array.isArray(data.model_presets) ? data.model_presets : appState.appSettings.model_presets,
    all_model_presets: Array.isArray(data.all_model_presets) ? data.all_model_presets : appState.appSettings.all_model_presets,
    llm_policy: data.llm_policy && typeof data.llm_policy === "object" ? data.llm_policy : appState.appSettings.llm_policy,
  };
  setModelDisplayNames(appState.appSettings.llm_providers);
  const providers = getLlmProviders(appState.appSettings);
  const selectedProvider = providers.some((provider) => provider.id === normalizeProviderId(preferredProvider))
    ? normalizeProviderId(preferredProvider)
    : normalizeProviderId(appState.appSettings.llm_provider || providers[0]?.id || "");
  populateProviderOptions(providers, selectedProvider);
  // The active WP may hide the preferred provider; load what the select shows.
  loadProviderValues(llmProvider.value, { preferStored: true });
}

export function initProviderSettings() {
  llmProvider.addEventListener("change", () => {
    const providerId = normalizeProviderId(llmProvider.value);
    appState.llmSettingsState.selected_provider = providerId;
    loadProviderValues(providerId, { preferStored: true });
    // Start from the model remembered for the new provider, else its default;
    // never the previous provider's model.
    refreshModelOptions(appState.appSettings, {
      currentModel: rememberedModelForProvider(selectedProviderConfig(appState.appSettings)),
    });
    updateContextWindowForSelectedModel();
    populateCollections(retrievalCollection.value);
    persistLlmSettings();
  });
  llmBaseUrl.addEventListener("input", () => {
    persistLlmSettings();
    populateCollections(retrievalCollection.value);
  });
  llmApiKey.addEventListener("input", () => {
    persistLlmSettings();
    refreshModelOptions(appState.appSettings);
  });
  providerApiKeyList.addEventListener("click", (event) => {
    const toggleButton = event.target.closest("[data-toggle-secret]");
    if (toggleButton) {
      toggleSecretField(toggleButton);
      return;
    }
    const clearButton = event.target.closest("[data-clear-provider-api-key]");
    if (clearButton) {
      changeProviderApiKey(clearButton.dataset.clearProviderApiKey, "");
      return;
    }
    const button = event.target.closest("[data-save-provider-api-key]");
    if (!button) {
      return;
    }
    const providerId = button.dataset.saveProviderApiKey;
    const input = providerApiKeyList.querySelector(`[data-provider-api-key="${cssEscape(providerId)}"]`);
    if (!input) {
      return;
    }
    changeProviderApiKey(providerId, input.value);
  });
  refreshModelsButton.addEventListener("click", refreshProviderModels);
  showAllCuratedModels.addEventListener("change", () => refreshModelOptions(appState.appSettings));
  customModel.addEventListener("input", () => {
    persistLlmSettings();
    updateContextWindowForSelectedModel();
  });
  model.addEventListener("change", () => {
    updateCustomModelVisibility(customModelAllowed());
    refreshModelOptions(appState.appSettings);
    persistLlmSettings();
    updateContextWindowForSelectedModel();
    if (model.value === CUSTOM_MODEL_VALUE) {
      customModel.focus();
    }
  });
  llmUnlockPassword.addEventListener("input", () => {
    setSharedPasswordVerified(false);
    setUnlockStatus("");
    persistLlmSettings();
    refreshModelOptions(appState.appSettings);
    updatePromptActionButtonStates(promptPreset.value);
  });
  customProviderName.addEventListener("input", () => {
    persistLlmSettings();
    populateProviderOptions(getLlmProviders(appState.appSettings), llmProvider.value);
  });
  customProviderBaseUrl.addEventListener("input", () => {
    persistLlmSettings();
    loadProviderValues(llmProvider.value, { preferStored: true });
    populateCollections(retrievalCollection.value);
  });
  saveCustomProviderApiKeyButton.addEventListener("click", () => {
    changeProviderApiKey(CUSTOM_PROVIDER_ID, customProviderApiKey.value);
  });
  clearCustomProviderApiKeyButton.addEventListener("click", () => {
    changeProviderApiKey(CUSTOM_PROVIDER_ID, "");
  });
  customProviderDefaultModel.addEventListener("input", () => {
    persistLlmSettings();
    refreshModelOptions(appState.appSettings);
  });
  customProviderModels.addEventListener("input", () => {
    persistLlmSettings();
    refreshModelOptions(appState.appSettings);
  });

  unlockModelsButton.addEventListener("click", () => verifyUnlockPassword());
  logoutAdminButton.addEventListener("click", logoutAdminAccess);
  toggleUnlockPasswordButton.addEventListener("click", () => {
    toggleSecretField(toggleUnlockPasswordButton);
  });

  document.querySelectorAll("[data-toggle-secret]").forEach((button) => {
    button.addEventListener("click", (event) => {
      if (event.currentTarget === toggleUnlockPasswordButton) {
        return;
      }
      toggleSecretField(event.currentTarget);
    });
  });
}
