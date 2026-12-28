// The token budget and context window fields: filling them from stored settings and the selected
// model, and saving what the user types.
import { nullableInteger, nullableNumber } from "../util.js";
import { viewingAsUser } from "./admin-access.js";
import { formatTokenCount } from "./answer-view.js";
import { TOKEN_BUDGET_STORAGE_KEY } from "./browser-storage.js";
import { contextWindowTokens, convContextWindowTokens } from "./dom.js";
import {
  refreshReasoningEffortOptions,
  selectedModelValue,
  selectedProviderConfig,
} from "./providers.js";
import { appState } from "./state.js";

const mainContextWindowTokens = document.querySelector("#mainContextWindowTokens");
const modelContextWindowNote = document.querySelector("#modelContextWindowNote");
const outputBudgetShort = document.querySelector("#outputBudgetShort");
const outputBudgetMedium = document.querySelector("#outputBudgetMedium");
const outputBudgetLong = document.querySelector("#outputBudgetLong");
const minPromptChunks = document.querySelector("#minPromptChunks");
const tokenBudgetSafetyMargin = document.querySelector("#tokenBudgetSafetyMargin");
const conversationSummaryTriggerTokens = document.querySelector("#conversationSummaryTriggerTokens");

let contextWindowManuallyEdited = false;

export function populateTokenBudgetFields(settings = appState.appSettings, stored = loadTokenBudgetSettings()) {
  const defaults = settings.token_budget_defaults || {};
  contextWindowManuallyEdited = stored.context_window_tokens !== undefined && stored.context_window_tokens !== null;
  setContextWindowTokensValue(
    stored.context_window_tokens ?? selectedModelContextWindow() ?? defaultContextWindowTokens(settings),
  );
  outputBudgetShort.value = stored.output_token_budget_short ?? defaults.output_token_budget_short ?? 384;
  outputBudgetMedium.value = stored.output_token_budget_medium ?? defaults.output_token_budget_medium ?? 768;
  outputBudgetLong.value = stored.output_token_budget_long ?? defaults.output_token_budget_long ?? 1024;
  minPromptChunks.value = stored.min_prompt_chunks ?? defaults.min_prompt_chunks ?? 3;
  tokenBudgetSafetyMargin.value = stored.token_budget_safety_margin ?? defaults.token_budget_safety_margin ?? 0.1;
  conversationSummaryTriggerTokens.value =
    stored.conversation_summary_trigger_tokens ?? defaults.conversation_summary_trigger_tokens ?? 8000;
  updateModelContextWindowNote();
}

// Drops the browser-stored token budget so the fields fall back to the server
// defaults (and the selected model's context window), the values the cache
// warming builds its keys from.
function resetTokenBudgetSettings() {
  if (!viewingAsUser()) {
    try {
      localStorage.removeItem(TOKEN_BUDGET_STORAGE_KEY);
    } catch {
      // Storage unavailable: nothing stored to drop.
    }
  }
  populateTokenBudgetFields(appState.appSettings, {});
  refreshReasoningEffortOptions();
}

function loadTokenBudgetSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(TOKEN_BUDGET_STORAGE_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

// Not in the view as a regular user, whose context window belongs to another model.
function persistTokenBudgetSettings() {
  if (viewingAsUser()) {
    return;
  }
  localStorage.setItem(TOKEN_BUDGET_STORAGE_KEY, JSON.stringify(currentTokenBudgetSettings()));
}

export function currentTokenBudgetSettings() {
  return {
    context_window_tokens: nullableInteger(contextWindowTokens.value),
    output_token_budget_short: nullableInteger(outputBudgetShort.value),
    output_token_budget_medium: nullableInteger(outputBudgetMedium.value),
    output_token_budget_long: nullableInteger(outputBudgetLong.value),
    min_prompt_chunks: nullableInteger(minPromptChunks.value),
    token_budget_safety_margin: nullableNumber(tokenBudgetSafetyMargin.value),
    conversation_summary_trigger_tokens: nullableInteger(conversationSummaryTriggerTokens.value),
  };
}

export function defaultContextWindowTokens(settings = appState.appSettings) {
  return settings.token_budget_defaults?.context_window_tokens ?? 32768;
}

export function selectedModelContextWindow(modelName = selectedModelValue(), provider = selectedProviderConfig()) {
  const modelKey = String(modelName || "").trim();
  if (!modelKey) {
    return null;
  }
  const providerWindows =
    provider?.model_context_windows && typeof provider.model_context_windows === "object"
      ? provider.model_context_windows
      : {};
  const tokens = providerWindows[modelKey];
  const parsed = Number(tokens);
  if (Number.isFinite(parsed) && parsed >= 1024) {
    return parsed;
  }
  const providerDefault = Number(provider?.default_context_window_tokens);
  return Number.isFinite(providerDefault) && providerDefault >= 1024 ? providerDefault : null;
}

export function setContextWindowTokensValue(value) {
  const nextValue = value ?? "";
  if (contextWindowTokens) {
    contextWindowTokens.value = nextValue;
  }
  if (mainContextWindowTokens) {
    mainContextWindowTokens.value = nextValue;
  }
  if (convContextWindowTokens) {
    convContextWindowTokens.value = nextValue;
  }
}

function syncContextWindowTokenInputs(sourceInput) {
  const value = sourceInput?.value ?? "";
  if (sourceInput !== contextWindowTokens && contextWindowTokens) {
    contextWindowTokens.value = value;
  }
  if (sourceInput !== mainContextWindowTokens && mainContextWindowTokens) {
    mainContextWindowTokens.value = value;
  }
  if (sourceInput !== convContextWindowTokens && convContextWindowTokens) {
    convContextWindowTokens.value = value;
  }
}

export function updateContextWindowForSelectedModel({ force = false, persist = false } = {}) {
  if (!force && contextWindowManuallyEdited) {
    updateModelContextWindowNote();
    refreshReasoningEffortOptions();
    return;
  }
  setContextWindowTokensValue(selectedModelContextWindow() ?? defaultContextWindowTokens());
  if (persist) {
    persistTokenBudgetSettings();
  }
  updateModelContextWindowNote();
  refreshReasoningEffortOptions();
}

export function updateModelContextWindowNote() {
  if (!modelContextWindowNote) {
    return;
  }
  const knownWindow = selectedModelContextWindow();
  const currentWindow = nullableInteger(contextWindowTokens?.value);
  modelContextWindowNote.classList.remove("warning");
  if (knownWindow) {
    if (currentWindow && currentWindow > knownWindow) {
      modelContextWindowNote.classList.add("warning");
      modelContextWindowNote.textContent =
        `Známé maximum pro tento model: ${formatTokenCount(knownWindow)} tokenů. `
        + `Aktuálně používáte ${formatTokenCount(currentWindow)} tokenů, takže se kontext nemusí vejít.`;
      return;
    }
    const suffix =
      currentWindow && currentWindow !== knownWindow
        ? ` Aktuálně používáte ${formatTokenCount(currentWindow)} tokenů.`
        : "";
    modelContextWindowNote.textContent = `Známé maximum pro tento model: ${formatTokenCount(knownWindow)} tokenů.${suffix}`;
    return;
  }
  modelContextWindowNote.textContent =
    `Pro tento model nemáme uložené maximum. Výchozí hodnota aplikace: ${formatTokenCount(defaultContextWindowTokens())} tokenů.`;
}

export function initTokenBudgetFields() {
  [contextWindowTokens, mainContextWindowTokens].forEach((input) => {
    input?.addEventListener("input", () => {
      contextWindowManuallyEdited = true;
      syncContextWindowTokenInputs(input);
      persistTokenBudgetSettings();
      updateModelContextWindowNote();
    });
  });
  [outputBudgetShort, outputBudgetMedium, outputBudgetLong, minPromptChunks, tokenBudgetSafetyMargin, conversationSummaryTriggerTokens].forEach((input) => {
    input.addEventListener("input", persistTokenBudgetSettings);
  });
  document.querySelector("#resetTokenBudgetButton")?.addEventListener("click", resetTokenBudgetSettings);
}
