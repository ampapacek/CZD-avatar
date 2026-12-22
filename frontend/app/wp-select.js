// Work packages: looking up their config, the WP selectors on the page and in Settings, and
// switching the active WP.
import { collectionKey } from "../retrieval-options.js";
import { NO_SOURCES_COLLECTION } from "../source-mode.js";
import { escapeHtml } from "../util.js";
import { flushSettingsDialogEdits } from "./conversation-settings-sync.js";
import {
  convWpSelect,
  historyFilterWp,
  question,
  settingsDialog,
  systemPrompt,
  userPromptTemplate,
  wpSelect,
} from "./dom.js";
import { promptPresetIdFromSettings } from "./history-detail.js";
import {
  applyPlaceholderSelections,
  renderPlaceholderControls,
  updatePromptTemplateWarning,
} from "./placeholders.js";
import { resolvePendingPromptEdits, setPromptPresetStatus } from "./prompt-editor.js";
import {
  activePromptPresetId,
  applyPromptPresetById,
  defaultPromptPresetId,
  getPromptPresetById,
  presetWpId,
  promptPresetExists,
  renderPromptPresets,
  settingsWpScope,
} from "./prompt-presets.js";
import { syncProviderOptionsToWp } from "./providers.js";
import {
  loadPredefinedQuestions,
  predefinedQuestionsByWp,
  questionMatchesPreparedList,
} from "./questions.js";
import { currentUsesSources, populateCollections } from "./retrieval-controls.js";
import { appState } from "./state.js";

const settingsWpSelect = document.querySelector("#settingsWpSelect");

export function getWpConfigs() {
  return Array.isArray(appState.appSettings.wps) ? appState.appSettings.wps : [];
}

export function getWpConfig(wpId) {
  return getWpConfigs().find((wp) => wp.id === wpId) || null;
}

export function resolveWpId(wpId) {
  const configs = getWpConfigs();
  if (configs.some((wp) => wp.id === wpId)) {
    return wpId;
  }
  if (appState.appSettings.default_wp && configs.some((wp) => wp.id === appState.appSettings.default_wp)) {
    return appState.appSettings.default_wp;
  }
  return configs[0]?.id || "";
}

export function wpDefaultCollectionKey(wp) {
  if (!wp) {
    return "";
  }
  const collections = wp.collections || [];
  const chosen = collections.find((collection) => collection.id === wp.default_collection_id) || collections[0];
  return chosen ? collectionKey(chosen.retriever, chosen.collection) : "";
}

export function populateWpSelect() {
  const options = getWpConfigs()
    .map((wp) => `<option value="${escapeHtml(wp.id)}">${escapeHtml(wp.label || wp.id)}</option>`)
    .join("");
  wpSelect.innerHTML = options;
  wpSelect.value = appState.activeWpId;
  if (settingsWpSelect) {
    settingsWpSelect.innerHTML = options;
    settingsWpSelect.value = settingsWpScope();
  }
  applyWpSelectorVisibility();
}

// With a single WP there is nothing to choose: every WP selector is hidden,
// together with the block that labels it.
function applyWpSelectorVisibility() {
  const single = getWpConfigs().length <= 1;
  const selectors = [
    [wpSelect, ".topic-controls"],
    [convWpSelect, ".field"],
    [settingsWpSelect, ".settings-wp-section"],
    [historyFilterWp, null],
    [document.querySelector("#cacheWpFilter"), ".field"],
    [document.querySelector("#cacheWarmWp"), ".field"],
  ];
  for (const [select, containerSelector] of selectors) {
    const container = (containerSelector && select?.closest(containerSelector)) || select;
    if (container) {
      container.hidden = single;
    }
  }
  // The welcome guide starts with "Vyber Oblast" only when there is a choice.
  const guideWp = document.querySelector("#answerWelcomeGuideWp");
  const guideSingleWp = document.querySelector("#answerWelcomeGuideSingleWp");
  if (guideWp && guideSingleWp) {
    guideWp.hidden = single;
    guideSingleWp.hidden = !single;
  }
}

// Open the Settings dialog scoped to a WP: initialize settingsWpId to the active
// WP, reflect it in the selector, and load that WP's prompts into the editor.
export function syncSettingsWp(wpId) {
  setPromptPresetStatus("");
  appState.settingsWpId = resolveWpId(wpId);
  if (settingsWpSelect) {
    settingsWpSelect.value = appState.settingsWpId;
  }
  // A temporary Settings-dialog excursion to another WP must not select that
  // WP's default prompt for the open conversation when the user comes back.
  if (
    appState.conversationSettingsActive
    && settingsDialog.open
    && appState.settingsWpId === appState.activeWpId
    && appState.settingsDialogOwnerPromptSnapshot
  ) {
    restorePromptSettings(appState.settingsDialogOwnerPromptSnapshot);
    return;
  }
  // Load the Settings-scoped WP's currently-selected (or default) prompt into the
  // shared editor. Keep the loaded prompt if it already belongs to this WP.
  const keepCurrent = presetWpId(getPromptPresetById(activePromptPresetId)) === appState.settingsWpId;
  if (keepCurrent) {
    // In a conversation the editor already holds that thread's prompt text, so
    // only re-render the options; reloading the preset would discard its
    // overrides. On the main page opening Settings still reloads the stored
    // text over local edits, exactly as it always has.
    if (appState.conversationSettingsActive) {
      renderPromptPresets(activePromptPresetId);
    } else {
      applyPromptPresetById(activePromptPresetId);
    }
    return;
  }
  applyPromptPresetById(defaultPromptPresetId(appState.settingsWpId));
}

export function restorePromptSettings(settings) {
  const savedPromptId = promptPresetIdFromSettings(settings);
  applyPromptPresetById(
    promptPresetExists(savedPromptId) ? savedPromptId : defaultPromptPresetId(appState.activeWpId),
  );
  systemPrompt.value = String(settings.system_prompt ?? "");
  userPromptTemplate.value = String(settings.user_prompt_template ?? "");
  renderPlaceholderControls();
  applyPlaceholderSelections(settings.selections);
  updatePromptTemplateWarning();
}

// Switch the active work package: pick its default collection and prompt, which
// in turn loads the WP's length definitions and re-renders the WP-filtered
// prompt options. Pass explicit ids when restoring a saved conversation.
export function selectWp(wpId, { promptId, collectionId } = {}) {
  const previousWpId = appState.activeWpId;
  const questionSnapshot = question.value;
  const questionRevisionSnapshot = appState.questionEditRevision;
  const matchesCachedPreparedQuestion = questionMatchesPreparedList(
    questionSnapshot,
    predefinedQuestionsByWp.get(previousWpId) || [],
  );
  const managedQuestionSnapshot = appState.managedQuestion?.value === questionSnapshot
    || matchesCachedPreparedQuestion;
  if (matchesCachedPreparedQuestion && appState.managedQuestion?.value !== questionSnapshot) {
    appState.managedQuestion = { wpId: previousWpId, value: questionSnapshot };
  }
  appState.activeWpId = resolveWpId(wpId);
  wpSelect.value = appState.activeWpId;
  syncProviderOptionsToWp();
  const wp = getWpConfig(appState.activeWpId);
  // Switching WP keeps "Bez zdrojů" on; otherwise the WP's default collection.
  const keepNoSources = !collectionId && !currentUsesSources();
  populateCollections(
    collectionId || (keepNoSources ? NO_SOURCES_COLLECTION : wpDefaultCollectionKey(wp)),
  );
  const targetPrompt = promptId && promptPresetExists(promptId)
    ? promptId
    : defaultPromptPresetId(appState.activeWpId);
  applyPromptPresetById(targetPrompt);
  loadPredefinedQuestions(appState.activeWpId, {
    previousWpId,
    questionSnapshot,
    questionRevisionSnapshot,
    managedQuestionSnapshot,
  });
}

export function initWpSelect() {
  wpSelect.addEventListener("change", async () => {
    const nextWpId = wpSelect.value;
    if (!(await resolvePendingPromptEdits())) {
      wpSelect.value = appState.activeWpId;
      return;
    }
    selectWp(nextWpId);
  });
  settingsWpSelect?.addEventListener("change", async () => {
    const nextWpId = settingsWpSelect.value;
    if (!(await resolvePendingPromptEdits())) {
      settingsWpSelect.value = settingsWpScope();
      return;
    }
    flushSettingsDialogEdits();
    syncSettingsWp(nextWpId);
  });
}
