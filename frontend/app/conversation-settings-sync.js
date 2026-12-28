// Settings owned by each conversation: snapshots, keeping them in step with the main page, the
// Settings dialog and the composer's settings popover, and the chips that summarise them.
import {
  CONVERSATION_SETTINGS_VERSION,
  effectiveConversationSettings,
  mergeChangedSettings,
} from "../conversation-settings.js";
import { modelDisplayLabels, shortenModelName } from "../model-display.js";
import { NO_SOURCES_COLLECTION } from "../source-mode.js";
import { nullableInteger, shortenText } from "../util.js";
import { viewingAsUser } from "./admin-access.js";
import { formatTokenCount } from "./answer-view.js";
import {
  activePromptPreset,
  contextWindowTokens,
  convContextWindowTokens,
  convRetrievalCollection,
  convTopK,
  convWpSelect,
  conversationSettingsToggle,
  customModel,
  llmProvider,
  model,
  placeholderControls,
  reasoningEffort,
  reasoningEffortField,
  retrievalCollection,
  settingsDialog,
  systemPrompt,
  topK,
  topKValue,
  userPromptTemplate,
  wpSelect,
} from "./dom.js";
import { getConversationEntries, setConversationEntries } from "./history-data.js";
import {
  currentPromptPresetLabelFromSettings,
  promptPresetIdFromSettings,
} from "./history-detail.js";
import {
  applyPlaceholderSelections,
  effectivePlaceholderDefsForRequest,
  placeholderSelections,
  renderPlaceholderControls,
  updatePromptTemplateWarning,
} from "./placeholders.js";
import {
  activePromptPresetId,
  activePromptPresetMetadata,
  applyPromptPresetById,
  defaultPromptPresetId,
  promptPresetExists,
} from "./prompt-presets.js";
import {
  CUSTOM_MODEL_VALUE,
  REASONING_DEFAULT_VALUE,
  customModelAllowed,
  getLlmProviders,
  loadProviderValues,
  normalizeProviderId,
  providerPublicModels,
  refreshModelOptions,
  refreshReasoningEffortOptions,
  selectedModelValue,
  syncProviderOptionsToWp,
  updateCustomModelVisibility,
} from "./providers.js";
import { loadPredefinedQuestions } from "./questions.js";
import {
  applyRetrievalSettings,
  currentRetrievalPayload,
  currentUsesSources,
  populateCollections,
  snapshotRetrieval,
  syncRetrievalOptionsToCollection,
  updateSourceModeUi,
} from "./retrieval-controls.js";
import { appState } from "./state.js";
import {
  defaultContextWindowTokens,
  selectedModelContextWindow,
  setContextWindowTokensValue,
  updateModelContextWindowNote,
} from "./token-budget-fields.js";
import { getWpConfig, resolveWpId, wpDefaultCollectionKey } from "./wp-select.js";

const conversationSettingsPopover = document.querySelector("#conversationSettingsPopover");
const conversationSettingsClose = document.querySelector("#conversationSettingsClose");
const conversationChipModel = document.querySelector("#conversationChipModel");
const conversationChipWp = document.querySelector("#conversationChipWp");
const conversationChipPrompt = document.querySelector("#conversationChipPrompt");
const convPromptSelect = document.querySelector("#convPromptSelect");
const convProvider = document.querySelector("#convProvider");
const convModel = document.querySelector("#convModel");
const convAdvancedModel = document.querySelector("#convAdvancedModel");
const convCustomModelField = document.querySelector("#convCustomModelField");
const convCustomModel = document.querySelector("#convCustomModel");
const convModelContextWindowNote = document.querySelector("#convModelContextWindowNote");
const convTopKValue = document.querySelector("#convTopKValue");
const convReasoningEffortField = document.querySelector("#convReasoningEffortField");
const convReasoningEffort = document.querySelector("#convReasoningEffort");
const convPlaceholderControls = document.querySelector("#convPlaceholderControls");

let settingsDialogSyncTimer = null;
let conversationSettingsPersistTimer = null;
let conversationSettingsPersistPending = false;

// ---------------------------------------------------------------------------
// Per-conversation settings (WP / prompt / provider+model / context window /
// placeholders). Each conversation owns its settings; the main page is left
// untouched. While conversation mode is on the global settings state
// represents the active conversation, so the existing prompt/placeholder/model
// machinery resolves everything; the main page's own settings are backed up on
// entering the mode and restored on leaving it.
// ---------------------------------------------------------------------------

// Snapshot the current global settings state into a plain settings object that
// mirrors the chat-request fields a conversation owns.
export function captureSettingsSnapshot() {
  const activePrompt = activePromptPresetMetadata();
  return {
    settings_version: CONVERSATION_SETTINGS_VERSION,
    wp_id: appState.activeWpId,
    prompt_preset_id: activePromptPresetId,
    prompt_preset_name: activePrompt.name,
    prompt_preset_note: activePrompt.note,
    system_prompt: systemPrompt.value,
    user_prompt_template: userPromptTemplate.value,
    selections: { ...placeholderSelections },
    placeholder_defs: effectivePlaceholderDefsForRequest(),
    llm_provider: llmProvider.value,
    model: selectedModelValue(),
    use_sources: currentUsesSources(),
    retrieval: snapshotRetrieval(currentRetrievalPayload()),
    context_window_tokens: nullableInteger(contextWindowTokens.value),
    reasoning_effort: reasoningEffort?.value || "",
  };
}

// The main page's settings: the backup taken when conversation mode opened, or
// the live state otherwise. New conversations inherit this complete snapshot.
export function currentMainSettings() {
  return appState.mainSettingsSnapshot || captureSettingsSnapshot();
}

export function cancelScheduledSettingsDialogSync() {
  if (settingsDialogSyncTimer !== null) {
    window.clearTimeout(settingsDialogSyncTimer);
    settingsDialogSyncTimer = null;
  }
}

function scheduleSettingsDialogSync() {
  if (!appState.conversationSettingsActive) {
    return;
  }
  cancelScheduledSettingsDialogSync();
  settingsDialogSyncTimer = window.setTimeout(() => {
    settingsDialogSyncTimer = null;
    syncSettingsDialogEditToOwners();
  }, 250);
}

export function flushSettingsDialogEdits() {
  cancelScheduledSettingsDialogSync();
  syncSettingsDialogEditToOwners();
}

const CONVERSATION_PROMPT_SETTING_KEYS = [
  "prompt_preset_id",
  "prompt_preset_name",
  "prompt_preset_note",
  "system_prompt",
  "user_prompt_template",
  "selections",
  "placeholder_defs",
];

function settingsWithPromptFrom(settings, promptOwner) {
  const restored = { ...settings };
  for (const key of CONVERSATION_PROMPT_SETTING_KEYS) {
    restored[key] = promptOwner[key];
  }
  return restored;
}

export function syncSettingsDialogEditToOwners() {
  if (!appState.conversationSettingsActive || !appState.settingsDialogPreviousSnapshot || !appState.mainSettingsSnapshot) {
    return;
  }
  // Prompt editors can temporarily show another WP. Keep that WP's prompt out
  // of the owner snapshot while still propagating model/API changes made in
  // the other Settings categories.
  const editingOwnerPrompt = !appState.settingsWpId || appState.settingsWpId === appState.activeWpId;
  const observed = captureSettingsSnapshot();
  const current = editingOwnerPrompt
    ? observed
    : settingsWithPromptFrom(observed, appState.settingsDialogOwnerPromptSnapshot);
  appState.mainSettingsSnapshot = mergeChangedSettings(
    appState.mainSettingsSnapshot,
    appState.settingsDialogPreviousSnapshot,
    current,
  );
  appState.settingsDialogPreviousSnapshot = current;
  if (editingOwnerPrompt) {
    appState.settingsDialogOwnerPromptSnapshot = current;
  }
  persistActiveConversationSettings(current);
  syncConversationControlsFromMain({
    refreshOptions: true,
    excludeKeys: editingOwnerPrompt ? [] : ["prompt"],
  });
  updateConvModelContextWindowNote();
}

export function saveCurrentSettingsSession() {
  flushSettingsDialogEdits();
  if (!appState.conversationSettingsActive) {
    appState.mainSettingsSnapshot = captureSettingsSnapshot();
    return;
  }
  flushActiveConversationSettingsPersist();
}

function loadSettingsSession(settings, container) {
  appState.activePlaceholderContainer = container;
  applySettingsToGlobals(settings);
}

// Apply a settings object onto the global state. Reused for both applying a
// conversation (placeholders render into the conversation container) and
// restoring the main page (placeholders render into the main container). Mirrors
// the relevant subset of applyHistoryEntryToForm without touching retrieval
// controls or the question field.
function applySettingsToGlobals(settings) {
  const s = settings;
  const providerValue = normalizeProviderId(s.llm_provider || llmProvider.value || "");
  if (providerValue) {
    loadProviderValues(providerValue, { preferStored: true });
  }
  appState.activeWpId = resolveWpId(s.wp_id);
  wpSelect.value = appState.activeWpId;
  syncProviderOptionsToWp(providerValue || undefined);
  loadPredefinedQuestions(appState.activeWpId);
  applyRetrievalSettings(s.retrieval, s.use_sources);
  const savedPromptId = promptPresetIdFromSettings(s);
  if (promptPresetExists(savedPromptId)) {
    applyPromptPresetById(savedPromptId);
  } else {
    applyPromptPresetById(defaultPromptPresetId(appState.activeWpId));
  }
  // Re-apply saved prompt-text overrides (which can change the active tokens),
  // then re-render controls before restoring the saved selection values.
  systemPrompt.value = String(s.system_prompt ?? "");
  userPromptTemplate.value = String(s.user_prompt_template ?? "");
  renderPlaceholderControls();
  applyPlaceholderSelections(s.selections);
  updatePromptTemplateWarning();
  refreshModelOptions(appState.appSettings);
  const modelValue = s.model || "";
  const unlocked = customModelAllowed();
  if (modelValue && Array.from(model.options).some((option) => option.value === modelValue)) {
    model.value = modelValue;
  } else if (unlocked && modelValue) {
    customModel.value = modelValue;
    model.value = CUSTOM_MODEL_VALUE;
  } else if (model.options.length > 0) {
    model.value = model.options[0].value;
  }
  updateCustomModelVisibility(unlocked);
  setContextWindowTokensValue(s.context_window_tokens ?? "");
  updateModelContextWindowNote();
  refreshReasoningEffortOptions();
  if (reasoningEffort) {
    const wanted = String(s.reasoning_effort || "");
    reasoningEffort.value = Array.from(reasoningEffort.options).some((option) => option.value === wanted)
      ? wanted
      : REASONING_DEFAULT_VALUE;
  }
}

// Apply a WP for conversation mode: WP + its default collection + default
// prompt, without touching the shared retrieval controls (unlike selectWp).
function applyConvWp(wpId) {
  const keepNoSources = !currentUsesSources();
  appState.activeWpId = resolveWpId(wpId);
  wpSelect.value = appState.activeWpId;
  syncProviderOptionsToWp();
  loadPredefinedQuestions(appState.activeWpId);
  populateCollections(
    keepNoSources ? NO_SOURCES_COLLECTION : wpDefaultCollectionKey(getWpConfig(appState.activeWpId)),
  );
  applyPromptPresetById(defaultPromptPresetId(appState.activeWpId));
}

const CONVERSATION_CONTROL_BINDINGS = [
    { key: "wp", main: wpSelect, twins: [convWpSelect], event: "change", options: "raw" },
    { key: "prompt", main: activePromptPreset, twins: [convPromptSelect], event: "change", options: "raw" },
    { key: "provider", main: llmProvider, twins: [convProvider], event: "change", options: "raw" },
    {
      key: "model",
      main: model,
      twins: [convModel, convAdvancedModel],
      event: "change",
      optionsFor: (twin) => twin === convModel ? "compact-model" : "raw",
    },
    { key: "custom-model", main: customModel, twins: [convCustomModel], event: "input" },
    { key: "context-window", main: contextWindowTokens, twins: [convContextWindowTokens], event: "input" },
    { key: "collection", main: retrievalCollection, twins: [convRetrievalCollection], event: "change", options: "raw" },
    { key: "top-k", main: topK, twins: [convTopK], event: "input" },
    { key: "reasoning", main: reasoningEffort, twins: [convReasoningEffort], event: "change", options: "raw" },
].filter((binding) => binding.main && binding.twins.every(Boolean));

function copyConversationSelectOptions(source, target, mode = "raw") {
  const options = Array.from(source.options);
  const compactLabels = mode === "compact-model" ? conversationModelLabelMap(options) : null;
  target.replaceChildren(...options.map((option, index) => {
    const copy = option.cloneNode(true);
    if (mode === "compact-model" && option.value !== CUSTOM_MODEL_VALUE) {
      copy.textContent = compactLabels.get(option.value) || option.textContent;
    }
    return copy;
  }));
}

function conversationModelLabelMap(options = Array.from(model?.options || [])) {
  const modelOptions = options.filter((option) => option.value !== CUSTOM_MODEL_VALUE);
  const labels = modelDisplayLabels(modelOptions.map((option) => option.value));
  return new Map(modelOptions.map((option, index) => [option.value, labels[index]]));
}

function syncConversationControl(binding, { refreshOptions = false } = {}) {
  for (const twin of binding.twins) {
    if (twin instanceof HTMLSelectElement && binding.main instanceof HTMLSelectElement) {
      if (refreshOptions) {
        const mode = binding.optionsFor ? binding.optionsFor(twin) : binding.options;
        copyConversationSelectOptions(binding.main, twin, mode);
      }
      twin.value = binding.main.value;
    } else if (twin.type === "checkbox") {
      twin.checked = binding.main.checked;
    } else {
      twin.value = binding.main.value;
    }
  }
}

export function syncConversationControlsFromMain({
  refreshOptions = false,
  optionKeys = [],
  excludeKeys = [],
} = {}) {
  const refreshedKeys = new Set(optionKeys);
  const excludedKeys = new Set(excludeKeys);
  for (const binding of CONVERSATION_CONTROL_BINDINGS) {
    if (excludedKeys.has(binding.key)) {
      continue;
    }
    syncConversationControl(binding, {
      refreshOptions: refreshOptions || refreshedKeys.has(binding.key),
    });
  }
  if (convTopKValue) {
    convTopKValue.value = topKValue.value;
  }
  if (convReasoningEffortField) {
    convReasoningEffortField.hidden = reasoningEffortField ? reasoningEffortField.hidden : true;
  }
  updateConvCustomModelVisibility();
}

function writeConversationControlToMain(binding, source) {
  if (binding.main.type === "checkbox") {
    binding.main.checked = source.checked;
  } else {
    binding.main.value = source.value;
  }
}

function handleConversationControlEvent(event) {
  const binding = CONVERSATION_CONTROL_BINDINGS.find((item) => item.twins.includes(event.target));
  if (!binding || binding.event !== event.type) {
    return;
  }
  if (binding.key === "context-window") {
    setContextWindowTokensValue(event.target.value);
  } else {
    writeConversationControlToMain(binding, event.target);
  }
  const optionKeys = [];
  if (binding.key === "wp") {
    applyConvWp(event.target.value);
    optionKeys.push("prompt", "collection", "provider", "model", "reasoning");
  } else if (binding.key === "prompt") {
    applyPromptPresetById(event.target.value);
  } else if (binding.key === "collection") {
    syncRetrievalOptionsToCollection();
    updateSourceModeUi();
  } else if (binding.key === "provider") {
    loadProviderValues(event.target.value, { preferStored: true });
    refreshModelOptions(appState.appSettings);
    resetConvContextWindowToSelectedModel();
    optionKeys.push("model", "reasoning");
  } else if (binding.key === "model") {
    updateCustomModelVisibility(customModelAllowed());
    resetConvContextWindowToSelectedModel();
    refreshReasoningEffortOptions();
    optionKeys.push("reasoning");
  } else if (binding.key === "context-window") {
    updateModelContextWindowNote();
  } else if (binding.key === "top-k") {
    topKValue.value = topK.value;
    updateSourceModeUi();
  }
  syncConversationControlsFromMain({ optionKeys });
  updateConvModelContextWindowNote();
  if (event.type === "input") {
    scheduleActiveConversationSettingsPersist();
  } else {
    flushActiveConversationSettingsPersist({ force: true });
  }
}

function updateConvCustomModelVisibility() {
  if (!convCustomModelField) {
    return;
  }
  const showCustom = model?.value === CUSTOM_MODEL_VALUE && customModelAllowed();
  convCustomModelField.hidden = !showCustom;
}

function resetConvContextWindowToSelectedModel() {
  if (!convContextWindowTokens) {
    return;
  }
  const nextWindow = selectedModelContextWindow() ?? defaultContextWindowTokens();
  setContextWindowTokensValue(nextWindow ?? "");
}

// Context-window note for the conversation bar: compares the conversation's own
// context window against the conversation model's known maximum.
function updateConvModelContextWindowNote() {
  if (!convModelContextWindowNote) {
    return;
  }
  const knownWindow = selectedModelContextWindow();
  const currentWindow = nullableInteger(convContextWindowTokens?.value);
  convModelContextWindowNote.classList.remove("warning");
  if (knownWindow) {
    if (currentWindow && currentWindow > knownWindow) {
      convModelContextWindowNote.classList.add("warning");
      convModelContextWindowNote.textContent =
        `Známé maximum pro tento model: ${formatTokenCount(knownWindow)} tokenů. `
        + `Aktuálně používáte ${formatTokenCount(currentWindow)} tokenů, takže se kontext nemusí vejít.`;
      return;
    }
    const suffix =
      currentWindow && currentWindow !== knownWindow
        ? ` Aktuálně používáte ${formatTokenCount(currentWindow)} tokenů.`
        : "";
    convModelContextWindowNote.textContent = `Známé maximum pro tento model: ${formatTokenCount(knownWindow)} tokenů.${suffix}`;
    return;
  }
  convModelContextWindowNote.textContent =
    `Pro tento model nemáme uložené maximum. Výchozí hodnota aplikace: ${formatTokenCount(defaultContextWindowTokens())} tokenů.`;
}

// Apply a conversation's settings to the global state and reflect them into the
// conversation settings bar. Called only on selection changes (open, switch,
// new), never during streaming re-renders.
export function applyConversationSettings(conversation) {
  const settings = effectiveConversationSettings(conversation?.settings, currentMainSettings());
  if (!settings) {
    return;
  }
  loadSettingsSession(settings, convPlaceholderControls);
  syncConversationControlsFromMain({ refreshOptions: true });
  updateConvModelContextWindowNote();
  if (viewingAsUser()) {
    updateConversationChips(conversation);
  }
}

// The settings a turn of this conversation runs with. In the view as a regular user the controls
// decide: the stored settings stay as they are and may name a model only an admin may use.
export function conversationTurnSettings(conversation) {
  const stored = effectiveConversationSettings(conversation?.settings, currentMainSettings());
  return stored && viewingAsUser() && appState.conversationSettingsActive ? captureSettingsSnapshot() : stored;
}

// Once admin models are hidden: the model selects of the open conversation follow, and so does the
// main page's snapshot, which new conversations inherit.
export function refreshConversationModelAccess() {
  if (!appState.conversationSettingsActive) {
    return;
  }
  appState.mainSettingsSnapshot = settingsWithOfferedModel(appState.mainSettingsSnapshot);
  syncConversationControlsFromMain({ refreshOptions: true });
  updateConvModelContextWindowNote();
  const selected = getConversationEntries().find((entry) => entry.id === appState.selectedConversationId);
  if (selected) {
    updateConversationChips(selected);
  }
}

function settingsWithOfferedModel(settings) {
  const provider = getLlmProviders().find((item) => item.id === normalizeProviderId(settings?.llm_provider));
  if (!provider || customModelAllowed(provider)) {
    return settings;
  }
  const offered = providerPublicModels(provider);
  if (offered.includes(settings.model)) {
    return settings;
  }
  return {
    ...settings,
    model: offered[0] || "",
    context_window_tokens: selectedModelContextWindow(offered[0], provider) ?? defaultContextWindowTokens(),
    reasoning_effort: REASONING_DEFAULT_VALUE,
  };
}

// Persist the current global state (plus the conversation context-window input)
// onto the active conversation's settings, without bumping updatedAt or
// reordering the list under the user.
export function persistActiveConversationSettings(snapshot = captureSettingsSnapshot()) {
  if (conversationSettingsPersistTimer !== null) {
    window.clearTimeout(conversationSettingsPersistTimer);
    conversationSettingsPersistTimer = null;
  }
  conversationSettingsPersistPending = false;
  if (!appState.conversationSettingsActive || appState.selectedConversationId === null) {
    return;
  }
  const entries = getConversationEntries();
  const selected = entries.find((entry) => entry.id === appState.selectedConversationId);
  if (!selected) {
    return;
  }
  if (viewingAsUser()) {
    // The view as a regular user changes the controls only; the thread keeps its own settings.
    updateConversationChips(selected);
    return;
  }
  const next = entries.map((entry) =>
    entry.id === appState.selectedConversationId ? { ...entry, settings: snapshot } : entry,
  );
  setConversationEntries(next);
  updateConversationChips(next.find((entry) => entry.id === appState.selectedConversationId));
}

export function scheduleActiveConversationSettingsPersist() {
  conversationSettingsPersistPending = true;
  if (conversationSettingsPersistTimer !== null) {
    window.clearTimeout(conversationSettingsPersistTimer);
  }
  conversationSettingsPersistTimer = window.setTimeout(() => {
    conversationSettingsPersistTimer = null;
    flushActiveConversationSettingsPersist();
  }, 180);
}

export function flushActiveConversationSettingsPersist({ force = false } = {}) {
  if (conversationSettingsPersistTimer !== null) {
    window.clearTimeout(conversationSettingsPersistTimer);
    conversationSettingsPersistTimer = null;
  }
  if (!conversationSettingsPersistPending && !force) {
    return;
  }
  conversationSettingsPersistPending = false;
  persistActiveConversationSettings();
}

export function setConversationSettingsPopover(open) {
  if (!conversationSettingsPopover) {
    return;
  }
  conversationSettingsPopover.hidden = !open;
  conversationSettingsToggle?.setAttribute("aria-expanded", open ? "true" : "false");
}

// Restore the main page's own settings after leaving conversation mode.
export function restoreMainSettings() {
  saveCurrentSettingsSession();
  appState.conversationSettingsActive = false;
  if (!appState.mainSettingsSnapshot) {
    return;
  }
  const restoreSnapshot = appState.mainSettingsSnapshot;
  loadSettingsSession(restoreSnapshot, placeholderControls);
  appState.mainSettingsSnapshot = null;
}

// The composer answers "which settings apply?" where the question arises, so the
// chips mirror the conversation's own settings rather than the main page's.
export function updateConversationChips(conversation) {
  const settings = conversationTurnSettings(conversation);
  const chips = [
    [conversationChipModel, settings?.model, "Model", true],
    [conversationChipWp, getWpConfig(settings?.wp_id)?.label || settings?.wp_id, "Oblast", false],
    [conversationChipPrompt, settings ? currentPromptPresetLabelFromSettings(settings) : "", "Profil", false],
  ];
  for (const [element, value, label, compactModel] of chips) {
    if (!element) {
      continue;
    }
    const text = String(value || "").trim();
    const display = compactModel ? modelDisplayName(text) : text;
    element.textContent = display ? shortenText(display, 28) : "—";
    element.title = `${label}: ${text || "—"}`;
  }
}

// Compact model label for display; the raw id stays available as a tooltip.
// Uses the select's collision-aware labels when the model is offered there.
export function modelDisplayName(rawModel) {
  const raw = String(rawModel || "").trim();
  return conversationModelLabelMap().get(raw) || shortenModelName(raw);
}

export function initConversationSettingsSync() {
  settingsDialog.addEventListener("input", scheduleSettingsDialogSync);
  settingsDialog.addEventListener("change", () => queueMicrotask(flushSettingsDialogEdits));

  conversationSettingsToggle?.addEventListener("click", () => {
    setConversationSettingsPopover(conversationSettingsPopover?.hidden !== false);
  });
  conversationSettingsClose?.addEventListener("click", () => {
    setConversationSettingsPopover(false);
    conversationSettingsToggle?.focus();
  });
  // Click-outside closes the settings popover. The popover is a detail of the
  // composer, not the mode, so dismissing it never leaves the conversation.
  document.addEventListener("click", (event) => {
    if (conversationSettingsPopover?.hidden !== false) {
      return;
    }
    if (event.target.closest("#conversationSettingsPopover, #conversationSettingsToggle")) {
      return;
    }
    setConversationSettingsPopover(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || conversationSettingsPopover?.hidden !== false) {
      return;
    }
    setConversationSettingsPopover(false);
    conversationSettingsToggle?.focus();
  });

  conversationSettingsPopover?.addEventListener("input", handleConversationControlEvent);
  conversationSettingsPopover?.addEventListener("change", handleConversationControlEvent);
  // Placeholder controls update the global placeholderSelections via their own
  // listeners; this delegated listener persists the result after they run.
  convPlaceholderControls?.addEventListener("input", scheduleActiveConversationSettingsPersist);
  convPlaceholderControls?.addEventListener("change", () => flushActiveConversationSettingsPersist({ force: true }));
}
