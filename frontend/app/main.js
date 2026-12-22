import { cachedAnswerStatus, isCachedAnswer } from "../answer-cache.js";
import { setModelDisplayNames } from "../model-display.js";
import {
  collectionKey,
  findRetriever,
  matchingCollectionKey,
  optionValues,
  parseCollectionKey,
  readOptionControls,
  renderOptionControls,
} from "../retrieval-options.js";
import {
  NO_SOURCES_COLLECTION,
  NO_SOURCES_LABEL,
  collectionUsesSources,
  promptUsesSources,
  queryTransformNeeded,
  retrievalEnabled,
} from "../source-mode.js";
import { abandonedSourcesView, createSourcesView } from "../sources-panel.js";
import { nextTabIndex, wpTopicLabel } from "../ui-state.js";
import { escapeHtml, nullableString, safeJson, shortenText } from "../util.js";
import {
  accountIsAdmin,
  applyAccount,
  currentAccount,
  handleAccountResponse,
  initAccount,
} from "./account.js";
import { installAnalyticsFetch, newAnalyticsId } from "./analytics.js";
import {
  collapseReasoning,
  initAnswerView,
  renderAnswer,
  renderReasoning,
  updateAnswerActions,
} from "./answer-view.js";
import { ownerQuery } from "./browser-id.js";
import { initBrowserStorage } from "./browser-storage.js";
import { initCacheAdmin } from "./cache-admin.js";
import { initCitationsView, setActiveCitation } from "./citations-view.js";
import {
  cancelScheduledSettingsDialogSync,
  captureSettingsSnapshot,
  flushActiveConversationSettingsPersist,
  flushSettingsDialogEdits,
  initConversationSettingsSync,
  scheduleActiveConversationSettingsPersist,
  syncSettingsDialogEditToOwners,
} from "./conversation-settings-sync.js";
import { initConversationTurn } from "./conversation-turn.js";
import { initConversationView, renderConversationWorkspace } from "./conversation-view.js";
import { initConversations } from "./conversation.js";
import {
  baselineSourcesEl,
  convRetrievalCollection,
  convRetrievalOptionsBox,
  convTopK,
  convWpSelect,
  historyFilterWp,
  llmProvider,
  llmUnlockPassword,
  model,
  question,
  reasoningEffort,
  retrievalCollection,
  retrievalOptionsBox,
  retrieveButton,
  settingsDialog,
  sourcesEl,
  statusEl,
  systemPrompt,
  topK,
  topKValue,
  userPromptTemplate,
  wpSelect,
} from "./dom.js";
import { sanitizeHistorySettings, saveHistoryEntry } from "./history-data.js";
import { initHistoryDetail, promptPresetIdFromSettings } from "./history-detail.js";
import {
  accountHistoryMode,
  activateHistoryMode,
  historyModeChoiceAvailable,
  initHistoryMode,
  renderAccountHistoryMode,
} from "./history-mode.js";
import { activeHistoryTab, initHistory, renderHistory } from "./history.js";
import { chatRequest, streamRetrieveWithHandlers } from "./llm-client.js";
import {
  initPlaceholderEditor,
  renderGlobalPlaceholderDefs,
  renderInlinePlaceholderDefs,
} from "./placeholder-editor.js";
import {
  applyPlaceholderSelections,
  effectivePlaceholderDefsForRequest,
  loadLocalPlaceholderDefs,
  placeholderSelections,
  renderPlaceholderControls,
  updatePromptTemplateWarning,
} from "./placeholders.js";
import {
  initPromptEditor,
  promptEditorDirty,
  resolvePendingPromptEdits,
  setPromptEditMode,
  setPromptPresetStatus,
} from "./prompt-editor.js";
import {
  activePromptPresetId,
  activePromptPresetMetadata,
  applyPromptPresetById,
  defaultPromptPresetId,
  getPromptPresetById,
  loadPromptPresets,
  presetWpId,
  promptPresetExists,
  renderPromptPresets,
  settingsWpScope,
} from "./prompt-presets.js";
import {
  initProviderSettings,
  logLlmModelRefresh,
  populateCustomProviderFields,
  renderProviderApiKeyFields,
  verifyUnlockPassword,
} from "./provider-settings.js";
import {
  formatModelUsageLabel,
  getLlmProviders,
  loadLlmSettings,
  loadProviderValues,
  normalizeProviderId,
  populateProviderOptions,
  rawModelUsageLabel,
  refreshModelOptions,
  selectedModelValue,
  selectedProviderApiKey,
  selectedProviderBaseUrl,
  syncProviderOptionsToWp,
  wpAllowsSelectedProvider,
} from "./providers.js";
import {
  initQueryTransformEditor,
  renderQueryTransformSettings,
} from "./query-transform-editor.js";
import {
  formatTimingLabel,
  onRerankProgressUpdate,
  stopRerankCountdown,
} from "./request-status.js";
import {
  fetchSharedItemFromUrl,
  initSharedHistory,
  openSharedItemFromUrl,
} from "./shared-history.js";
import {
  getLocalAuthorName,
  initSharing,
  renderAnswerShare,
  saveAccountAuthorName,
} from "./sharing.js";
import {
  chunksToSources,
  completeMainSources,
  initSourceCards,
  renderBaselineComparison,
  renderSources,
  updateMainSourcesPanel,
} from "./source-cards.js";
import { appState } from "./state.js";
import { initStorageDialog, refreshStoragePressure } from "./storage-dialog.js";
import {
  currentTokenBudgetSettings,
  initTokenBudgetFields,
  populateTokenBudgetFields,
} from "./token-budget-fields.js";

const form = document.querySelector("#chatForm");
const questionStatus = document.querySelector("#questionStatus");
const queryTransformSection = document.querySelector("#queryTransformSection");
const queryTransformApplyToggle = document.querySelector("#queryTransformApplyToggle");
const queryTransformRowsEl = document.querySelector("#queryTransformRows");
const appliedQueryTransformNote = document.querySelector("#appliedQueryTransformNote");
const predefinedQuestionWrap = document.querySelector("#predefinedQuestionWrap");
const predefinedQuestionButton = document.querySelector("#predefinedQuestionButton");
const predefinedQuestionList = document.querySelector("#predefinedQuestionList");
const settingsWpSelect = document.querySelector("#settingsWpSelect");
const promptSourcesLockNote = document.querySelector("#promptSourcesLockNote");
const convPromptSourcesLockNote = document.querySelector("#convPromptSourcesLockNote");
const submitButton = document.querySelector("#submitButton");
const cancelButton = document.querySelector("#cancelButton");
const randomQuestionButton = document.querySelector("#randomQuestionButton");
const loadingIndicator = document.querySelector("#loadingIndicator");
const answerPanel = document.querySelector("#answerPanel");
const answerWelcome = document.querySelector("#answerWelcome");
const answerWelcomeWp = document.querySelector("#answerWelcomeWp");
const answerWelcomeExamples = document.querySelector("#answerWelcomeExamples");
const answerWelcomeList = document.querySelector("#answerWelcomeList");
const answerWelcomeGuide = document.querySelector("#answerWelcomeGuide");
const settingsButton = document.querySelector("#settingsButton");
const closeSettingsButton = document.querySelector("#closeSettingsButton");
const settingsCategoryTabs = document.querySelector("#settingsCategoryTabs");
const settingsCategoryButtons = Array.from(document.querySelectorAll("[role='tab'][data-settings-category]"));
const settingsCategoryPanels = Array.from(document.querySelectorAll("[role='tabpanel'][data-settings-panel]"));
const helpButton = document.querySelector("#helpButton");
const helpDialog = document.querySelector("#helpDialog");
const closeHelpButton = document.querySelector("#closeHelpButton");
const themeToggle = document.querySelector("#themeToggle");
const themeToggleLabel = document.querySelector("#themeToggleLabel");

installAnalyticsFetch({ onResponse: handleAccountResponse });

let welcomeDismissed = false;
// Per-action UI state for the inline "Upravit dotaz" rows, keyed by action id.
// Rebuilt whenever the question text or the resolved set of actions changes.
export let queryTransformRowState = {};
// The collection a prompt without {retrieved_snippets} replaced with "Bez
// zdrojů" ({ wpId, collection }), restored when a prompt with sources returns.
let collectionBeforePromptLock = null;
// Prepared questions are static for a page load. Cache successful loads so a WP
// switch can identify whether the current text is managed without another
// request. These revisions guard asynchronous loads against stale UI updates.
const predefinedQuestionsByWp = new Map();
const predefinedQuestionLoadsByWp = new Map();
let predefinedQuestionsRenderRevision = 0;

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

// Query transforms belong to prompt presets. Built-in WP configuration does
// not provide a fallback.
function resolvedQueryTransformConfig() {
  const preset = getPromptPresetById(activePromptPresetId);
  const raw = preset?.query_transform;
  if (!raw || typeof raw !== "object" || raw.enabled !== true) {
    return null;
  }
  const actions = Array.isArray(raw.actions)
    ? raw.actions.filter((action) => (
      action
      && typeof action === "object"
      && String(action.id || "").trim()
      && String(action.description || "").trim()
      && ["lindat", "llm"].includes(String(action.type || "").toLowerCase())
    ))
    : [];
  return actions.length ? {
    ...raw,
    auto_apply: raw.auto_apply !== false,
    actions,
  } : null;
}

export function clearAppliedQueryTransform({ refreshButton = true } = {}) {
  appState.appliedQueryTransform = null;
  appState.queryTransformSelectedActionId = null;
  appState.queryTransformApplyEnabled = null;
  // Forces renderQueryTransformSection() to rebuild the rows from scratch.
  appState.queryTransformRowsQuestion = null;
  if (refreshButton) {
    renderQueryTransformSection();
  }
}

function queryTransformRunLabel(action) {
  return String(action.type).toLowerCase() === "lindat" ? "Přeložit" : "Upravit pomocí LLM";
}

function buildQueryTransformRowsDom(config) {
  if (!queryTransformRowsEl) {
    return;
  }
  queryTransformRowsEl.innerHTML = config.actions
    .map((action) => {
      const actionId = String(action.id);
      const state = queryTransformRowState[actionId] || {};
      const isLlm = String(action.type).toLowerCase() === "llm";
      const hasInstructionField = isLlm && String(action.prompt_template || "").includes("{instruction}");
      const collapsed = Boolean(state.collapsed);
      const hasResult = Boolean(String(state.result || "").trim());
      return `
        <div class="query-transform-row${collapsed ? " is-collapsed" : ""}" data-action-row="${escapeHtml(actionId)}">
          <div class="query-transform-row-header">
            <button
              class="query-transform-row-select"
              type="button"
              data-role="select"
              title="Vybrat tuto transformaci"
              aria-label="Vybrat tuto úpravu"
            ><span class="query-transform-row-select-dot" aria-hidden="true"></span></button>
            <button class="query-transform-row-toggle" type="button" data-role="toggle" aria-expanded="${collapsed ? "false" : "true"}" title="Sbalit / rozbalit">
              <strong>${escapeHtml(queryTransformActionLabel(action))}</strong>
              <span class="query-transform-row-chevron" aria-hidden="true">▾</span>
            </button>
          </div>
          <div class="query-transform-row-body" data-role="body" ${collapsed ? "hidden" : ""}>
            <p class="field-note query-transform-row-description">${escapeHtml(action.description)}</p>
            ${hasInstructionField ? `
              <label class="field">
                <span>Instrukce pro LLM</span>
                <textarea data-role="instruction" rows="2" placeholder="Např. Přelož dotaz do angličtiny.">${escapeHtml(state.instruction || "")}</textarea>
              </label>
            ` : ""}
            <div class="query-transform-row-controls">
              <button class="secondary" type="button" data-role="run">${escapeHtml(queryTransformRunLabel(action))}</button>
              <p class="field-note query-transform-row-status" data-role="status" role="status" aria-live="polite"></p>
            </div>
            <label class="field" data-role="result-field" ${hasResult ? "" : "hidden"}>
              <span>Upravený dotaz</span>
              <textarea data-role="result" rows="2">${escapeHtml(state.result || "")}</textarea>
            </label>
            <label class="field inline-field" title="Ve výchozím nastavení se upravený dotaz používá pouze k vyhledání podkladů v databázi. Model generující odpověď dostane původní dotaz.">
              <input type="checkbox" data-role="use-for-answer" ${state.useForAnswer ? "checked" : ""} />
              <span>Použít i pro generování odpovědi (nejen pro vyhledání v databázi)</span>
            </label>
          </div>
        </div>`;
    })
    .join("");
  updateQueryTransformRowSelectionUi();
}

export function updateQueryTransformRowSelectionUi() {
  queryTransformRowsEl?.querySelectorAll("[data-action-row]").forEach((row) => {
    const actionId = row.dataset.actionRow;
    const isSelected = actionId === appState.queryTransformSelectedActionId;
    row.classList.toggle("is-selected", isSelected);
    const selectButton = row.querySelector('[data-role="select"]');
    if (selectButton) {
      const title = isSelected ? "Vybraná transformace" : "Vybrat tuto transformaci";
      selectButton.title = title;
      selectButton.setAttribute("aria-label", title);
    }
  });
}

function findQueryTransformRow(actionId) {
  return [...(queryTransformRowsEl?.querySelectorAll("[data-action-row]") || [])].find(
    (row) => row.dataset.actionRow === actionId,
  ) || null;
}

function setRowCollapsed(actionId, collapsed) {
  const state = queryTransformRowState[actionId];
  if (state) {
    state.collapsed = collapsed;
  }
  const row = findQueryTransformRow(actionId);
  if (!row) {
    return;
  }
  row.classList.toggle("is-collapsed", collapsed);
  const body = row.querySelector('[data-role="body"]');
  if (body) {
    body.hidden = collapsed;
  }
  const toggle = row.querySelector('[data-role="toggle"]');
  if (toggle) {
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }
}

// Selecting a transform collapses the others down to just their header, so
// the user isn't juggling several open result boxes at once; each stays
// reachable by expanding it again (and re-running it re-selects it).
export function collapseOtherRows(selectedActionId) {
  Object.keys(queryTransformRowState).forEach((id) => {
    setRowCollapsed(id, id !== selectedActionId);
  });
}

function syncAppliedQueryTransformFromRow(actionId) {
  const state = queryTransformRowState[actionId];
  if (!state) {
    return;
  }
  const retrievalQuery = String(state.result || "").trim();
  if (!retrievalQuery) {
    if (appState.queryTransformSelectedActionId === actionId) {
      appState.queryTransformSelectedActionId = null;
      appState.appliedQueryTransform = null;
      updateQueryTransformRowSelectionUi();
      renderQueryTransformSection();
    }
    return;
  }
  appState.appliedQueryTransform = {
    originalQuestion: question.value,
    retrievalQuery,
    useForAnswer: Boolean(state.useForAnswer),
    actionId,
  };
  renderQueryTransformSection();
}

// Shared by a live run (executeQueryTransformRow) and restoring a history entry
// (applyHistoryEntryToForm): pushes a resolved result into both the row's state
// and its DOM so the two paths render identically.
export function applyQueryTransformRowResult(actionId, resultText, useForAnswer) {
  const state = queryTransformRowState[actionId];
  if (!state) {
    return;
  }
  state.result = resultText;
  if (useForAnswer !== undefined) {
    state.useForAnswer = Boolean(useForAnswer);
  }
  const row = findQueryTransformRow(actionId);
  const resultField = row?.querySelector('[data-role="result"]');
  const resultFieldWrap = row?.querySelector('[data-role="result-field"]');
  const selectButton = row?.querySelector('[data-role="select"]');
  const useForAnswerCheckbox = row?.querySelector('[data-role="use-for-answer"]');
  if (resultField) {
    resultField.value = resultText;
  }
  if (resultFieldWrap) {
    resultFieldWrap.hidden = false;
  }
  if (selectButton) {
    selectButton.disabled = false;
  }
  if (useForAnswer !== undefined && useForAnswerCheckbox) {
    useForAnswerCheckbox.checked = state.useForAnswer;
  }
}

function setQueryTransformSectionBusy(busy) {
  queryTransformRowsEl?.querySelectorAll('[data-role="run"]').forEach((button) => {
    button.disabled = busy;
  });
}

async function executeQueryTransformRow(
  action,
  { signal = null, propagateError = false, manageBusy = true, turnId = null } = {},
) {
  const actionId = String(action.id);
  const state = queryTransformRowState[actionId];
  if (!state) {
    throw new Error("Vybraná transformace není dostupná.");
  }
  const row = findQueryTransformRow(actionId);
  const statusEl = row?.querySelector('[data-role="status"]');
  const actionType = String(action.type || "").toLowerCase();
  const instruction = actionType === "llm" ? String(state.instruction || "").trim() : null;
  if (manageBusy) {
    setQueryTransformSectionBusy(true);
  }
  if (statusEl) {
    statusEl.textContent = actionType === "lindat" ? "Překládám dotaz..." : "Upravuji dotaz pomocí LLM...";
    statusEl.classList.remove("error");
  }
  const effectiveTurnId = turnId || newAnalyticsId();
  try {
    const transformStarted = performance.now();
    const activePrompt = activePromptPresetMetadata();
    const response = await fetch("query-transform", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      analyticsTurnId: effectiveTurnId,
      body: JSON.stringify({
        question: question.value,
        wp_id: appState.activeWpId,
        prompt_preset_id: activePrompt.id,
        action_id: action.id,
        // Local browser personas do not exist on the server, so include their
        // resolved action definition as well as its stable id.
        action,
        instruction,
        model: selectedModelValue(),
        llm_provider: llmProvider.value,
        llm_base_url: nullableString(selectedProviderBaseUrl()),
        llm_api_key: nullableString(selectedProviderApiKey()),
        admin_password: appState.llmModelsUnlocked ? nullableString(llmUnlockPassword.value) : null,
      }),
    });
    const data = await safeJson(response);
    if (!response.ok) {
      throw new Error(data.detail || `Dotaz se nepodařilo upravit (HTTP ${response.status}).`);
    }
    applyQueryTransformRowResult(actionId, String(data.transformed_query || ""));
    state.durationMs = Math.max(0, Math.round(performance.now() - transformStarted));
    state.turnId = effectiveTurnId;
    appState.queryTransformSelectedActionId = actionId;
    appState.queryTransformApplyEnabled = true;
    if (queryTransformApplyToggle) {
      queryTransformApplyToggle.checked = true;
    }
    syncAppliedQueryTransformFromRow(actionId);
    updateQueryTransformRowSelectionUi();
    collapseOtherRows(actionId);
    if (statusEl) {
      statusEl.textContent = "Upravený dotaz je připravený. Můžeš ho ještě ručně změnit.";
    }
  } catch (error) {
    if (statusEl) {
      statusEl.textContent = error.name === "AbortError"
        ? "Úprava dotazu byla zrušena."
        : (error.message || "Dotaz se nepodařilo upravit.");
      statusEl.classList.toggle("error", error.name !== "AbortError");
    }
    if (propagateError) {
      throw error;
    }
  } finally {
    if (manageBusy) {
      setQueryTransformSectionBusy(false);
    }
  }
}

export function renderQueryTransformSection() {
  if (!queryTransformSection) {
    return;
  }
  const config = resolvedQueryTransformConfig();
  queryTransformSection.hidden = !config;
  if (!config) {
    refreshAppliedQueryTransformNote(false);
    return;
  }
  const questionChanged = appState.queryTransformRowsQuestion !== question.value;
  const actionIds = config.actions.map((action) => String(action.id));
  const idsChanged = actionIds.length !== Object.keys(queryTransformRowState).length
    || actionIds.some((id) => !queryTransformRowState[id]);
  if (questionChanged || idsChanged) {
    const initialActionId = actionIds.includes(String(config.default_action || ""))
      ? String(config.default_action)
      : actionIds[0];
    queryTransformRowState = {};
    config.actions.forEach((action) => {
      queryTransformRowState[action.id] = {
        result: "",
        useForAnswer: Boolean(action.use_transformed_for_answer),
        instruction: "",
        collapsed: String(action.id) !== initialActionId,
      };
    });
    appState.queryTransformRowsQuestion = question.value;
    appState.queryTransformSelectedActionId = initialActionId;
    appState.queryTransformApplyEnabled = config.auto_apply;
    buildQueryTransformRowsDom(config);
  }
  if (queryTransformApplyToggle) {
    queryTransformApplyToggle.checked = appState.queryTransformApplyEnabled !== false;
  }
  queryTransformSection.classList.toggle("is-disabled", appState.queryTransformApplyEnabled === false);
  const hasAppliedQuery = Boolean(
    appState.appliedQueryTransform
    && appState.appliedQueryTransform.originalQuestion === question.value
    && appState.appliedQueryTransform.retrievalQuery,
  );
  queryTransformSection.classList.toggle("is-applied", hasAppliedQuery);
  refreshAppliedQueryTransformNote(hasAppliedQuery);
}

queryTransformRowsEl?.addEventListener("click", (event) => {
  const selectButton = event.target.closest('[data-role="select"]');
  if (selectButton) {
    const row = selectButton.closest("[data-action-row]");
    const actionId = row?.dataset.actionRow;
    const state = actionId ? queryTransformRowState[actionId] : null;
    if (state) {
      appState.queryTransformSelectedActionId = actionId;
      appState.appliedQueryTransform = null;
      if (String(state.result || "").trim()) {
        syncAppliedQueryTransformFromRow(actionId);
      }
      updateQueryTransformRowSelectionUi();
      collapseOtherRows(actionId);
    }
    return;
  }
  const toggleButton = event.target.closest('[data-role="toggle"]');
  if (toggleButton) {
    const row = toggleButton.closest("[data-action-row]");
    const actionId = row?.dataset.actionRow;
    const state = actionId ? queryTransformRowState[actionId] : null;
    if (state) {
      setRowCollapsed(actionId, !state.collapsed);
    }
    return;
  }
  const runButton = event.target.closest('[data-role="run"]');
  if (!runButton) {
    return;
  }
  const row = runButton.closest("[data-action-row]");
  const actionId = row?.dataset.actionRow;
  const config = resolvedQueryTransformConfig();
  const action = config?.actions.find((item) => String(item.id) === actionId);
  if (action) {
    executeQueryTransformRow(action);
  }
});

queryTransformApplyToggle?.addEventListener("change", () => {
  appState.queryTransformApplyEnabled = queryTransformApplyToggle.checked;
  if (!appState.queryTransformApplyEnabled) {
    appState.appliedQueryTransform = null;
  } else if (appState.queryTransformSelectedActionId) {
    syncAppliedQueryTransformFromRow(appState.queryTransformSelectedActionId);
  }
  renderQueryTransformSection();
});

queryTransformRowsEl?.addEventListener("input", (event) => {
  const row = event.target.closest("[data-action-row]");
  const actionId = row?.dataset.actionRow;
  const state = actionId ? queryTransformRowState[actionId] : null;
  if (!state) {
    return;
  }
  if (event.target.dataset.role === "result") {
    state.result = event.target.value;
    if (appState.queryTransformSelectedActionId === actionId) {
      syncAppliedQueryTransformFromRow(actionId);
    }
  } else if (event.target.dataset.role === "instruction") {
    state.instruction = event.target.value;
  }
});

queryTransformRowsEl?.addEventListener("change", (event) => {
  if (event.target.dataset.role !== "use-for-answer") {
    return;
  }
  const row = event.target.closest("[data-action-row]");
  const actionId = row?.dataset.actionRow;
  const state = actionId ? queryTransformRowState[actionId] : null;
  if (!state) {
    return;
  }
  state.useForAnswer = event.target.checked;
  if (appState.queryTransformSelectedActionId === actionId) {
    syncAppliedQueryTransformFromRow(actionId);
  }
});

function refreshAppliedQueryTransformNote(hasAppliedQuery) {
  if (!appliedQueryTransformNote) {
    return;
  }
  if (!hasAppliedQuery) {
    appliedQueryTransformNote.hidden = true;
    appliedQueryTransformNote.textContent = "";
    return;
  }
  const usage = appState.appliedQueryTransform.useForAnswer
    ? "použije se i pro generování odpovědi"
    : "použije se jen pro vyhledávání zdrojů";
  appliedQueryTransformNote.textContent = `Upravený dotaz: „${appState.appliedQueryTransform.retrievalQuery}“ — ${usage}.`;
  appliedQueryTransformNote.hidden = false;
}

function activeQueryTransformPayload({ includeAnswerFlag = true } = {}) {
  if (
    appState.queryTransformApplyEnabled === false
    || !appState.appliedQueryTransform
    || appState.appliedQueryTransform.originalQuestion !== question.value
    || !String(appState.appliedQueryTransform.retrievalQuery || "").trim()
  ) {
    return {};
  }
  const payload = {
    retrieval_query: appState.appliedQueryTransform.retrievalQuery.trim(),
    query_transform_ms: queryTransformRowState[appState.appliedQueryTransform.actionId]?.durationMs ?? null,
    query_transform_kind: resolvedQueryTransformConfig()?.actions
      ?.find((action) => String(action.id) === String(appState.appliedQueryTransform.actionId))?.type === "llm"
      ? "llm"
      : "other",
  };
  if (includeAnswerFlag) {
    payload.use_retrieval_query_for_answer = Boolean(appState.appliedQueryTransform.useForAnswer);
  }
  return payload;
}

// Not sent to the server (it has no use for it) — only recorded in history so
// that reloading the entry can re-select the exact row that produced it.
function activeQueryTransformActionId() {
  if (
    appState.queryTransformApplyEnabled === false
    || !appState.appliedQueryTransform
    || appState.appliedQueryTransform.originalQuestion !== question.value
    || !String(appState.appliedQueryTransform.retrievalQuery || "").trim()
  ) {
    return null;
  }
  return appState.appliedQueryTransform.actionId || null;
}

function activeQueryTransformTurnId() {
  const actionId = activeQueryTransformActionId();
  return actionId ? queryTransformRowState[actionId]?.turnId || null : null;
}

function pendingAutomaticQueryTransform() {
  const config = resolvedQueryTransformConfig();
  if (!config || appState.queryTransformApplyEnabled === false) {
    return null;
  }
  const action = config.actions.find(
    (item) => String(item.id) === appState.queryTransformSelectedActionId,
  );
  if (!action) {
    return null;
  }
  const state = queryTransformRowState[String(action.id)];
  const hasCurrentResult = Boolean(
    state
    && String(state.result || "").trim()
    && appState.appliedQueryTransform
    && appState.appliedQueryTransform.originalQuestion === question.value
    && appState.appliedQueryTransform.actionId === String(action.id),
  );
  if (hasCurrentResult) {
    return null;
  }
  // Without sources ("Bez zdrojů" or 0 documents) a search-only transform
  // changes nothing, and the answer-cache key leaves its query out anyway.
  const useForAnswer = state ? state.useForAnswer : action.use_transformed_for_answer;
  return queryTransformNeeded({ retrievalEnabled: currentRetrievalEnabled(), useForAnswer }) ? action : null;
}

async function prepareAutomaticQueryTransform(signal, turnId) {
  const action = pendingAutomaticQueryTransform();
  if (!action) {
    return;
  }
  statusEl.className = "status";
  statusEl.textContent = "Upravuji dotaz před vyhledáváním...";
  await executeQueryTransformRow(action, {
    signal,
    propagateError: true,
    manageBusy: false,
    turnId,
  });
}

export function wpDefaultCollectionKey(wp) {
  if (!wp) {
    return "";
  }
  const collections = wp.collections || [];
  const chosen = collections.find((collection) => collection.id === wp.default_collection_id) || collections[0];
  return chosen ? collectionKey(chosen.retriever, chosen.collection) : "";
}

function populateWpSelect() {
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
function syncSettingsWp(wpId) {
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

function restorePromptSettings(settings) {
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

async function loadSettings() {
  const response = await fetch(`settings?${ownerQuery()}`, { analyticsAppOpen: true });
  const settings = await response.json();
  logLlmModelRefresh("page-load", settings);
  appState.appSettings = settings;
  setModelDisplayNames(settings.llm_providers);
  applyAccount(settings.account);
  const historyReady = activateHistoryMode(accountHistoryMode(settings.account), { initial: true });
  appState.localPlaceholderDefs = loadLocalPlaceholderDefs();
  appState.llmSettingsState = loadLlmSettings();
  const providers = getLlmProviders(settings);
  const selectedProvider =
    normalizeProviderId(appState.llmSettingsState.selected_provider || settings.llm_provider || providers[0]?.id || "");
  // Remember the starting choice so leaving a provider-restricted WP restores it.
  appState.llmSettingsState.selected_provider = selectedProvider;
  populateProviderOptions(providers, selectedProvider);
  populateCustomProviderFields();
  renderProviderApiKeyFields();
  loadProviderValues(selectedProvider, { preferStored: true });
  llmUnlockPassword.value = appState.llmSettingsState.admin_password || "";
  populateTokenBudgetFields(settings);
  if (llmUnlockPassword.value.trim() && !accountIsAdmin()) {
    await verifyUnlockPassword({ silent: true });
  }
  refreshModelOptions(settings);
  appState.activeWpId = resolveWpId(settings.default_wp);
  syncProviderOptionsToWp(selectedProvider);
  populateWpSelect();
  populateCollections(wpDefaultCollectionKey(getWpConfig(appState.activeWpId)));
  // Start the active WP's prepared-question request as soon as the WP is known.
  // It must not wait behind prompt-profile loading before prefilling the main
  // question field.
  const initialQuestionsPromise = loadPredefinedQuestions(appState.activeWpId, {
    initializeQuestion: true,
    questionSnapshot: question.value,
    questionRevisionSnapshot: appState.questionEditRevision,
  });
  topK.value = settings.retrieval?.top_k ?? 10;
  systemPrompt.value = settings.prompt_defaults?.system_prompt || "";
  userPromptTemplate.value = settings.prompt_defaults?.user_prompt_template || "";
  updatePromptTemplateWarning();
  topKValue.value = topK.value;
  applyTheme(localStorage.getItem("theme") || "light");
  await historyReady;
  renderAccountHistoryMode();
  // A name typed in this browser before accounts becomes the account's name.
  if (historyModeChoiceAvailable() && !currentAccount.user.author_name && getLocalAuthorName()) {
    saveAccountAuthorName(getLocalAuthorName());
  }
  // A `?shared=<id>` link may already have the dialog open on the Shared tab.
  if (activeHistoryTab === "mine") {
    renderHistory();
  }
  await loadPromptPresets();
  renderGlobalPlaceholderDefs();
  // A first conversation must inherit the resolved WP prompt, not the generic
  // prompt defaults that are visible before prompt profiles finish loading.
  renderConversationWorkspace();
  await initialQuestionsPromise;
}

function runQueryStatusText(retrieveOnlyMode) {
  if (retrieveOnlyMode) {
    return "Vyhledávám zdroje...";
  }
  return currentRetrievalEnabled() ? "Vyhledávám zdroje a generuji odpověď..." : "Generuji odpověď...";
}

// Shared by the "Odpovědět" form submit (full answer) and the "Pouze vyhledat
// zdroje" button (retrieval only). `retrieveOnlyMode` picks the branch.
// `bypassCache`: "Vygenerovat znovu" after an answer from the answer cache.
async function runQuery(retrieveOnlyMode, { bypassCache = false } = {}) {
  // A second submit (Ctrl+Enter bypasses the disabled button) must not start a
  // second stream while one is running.
  if (appState.activeQueryController) {
    return;
  }
  // Whitespace only is no question; the textarea's `required` accepts it.
  if (!question.value.trim()) {
    question.focus();
    return;
  }
  const controller = new AbortController();
  // The question as asked now: the box can be edited while the answer streams.
  const askedQuestion = question.value.trim();
  const turnId = activeQueryTransformTurnId() || newAnalyticsId();
  appState.activeQueryController = controller;
  submitButton.disabled = true;
  retrieveButton.disabled = true;
  setQueryTransformSectionBusy(true);
  cancelButton.hidden = false;
  cancelButton.disabled = false;
  dismissWelcome();
  questionStatus.hidden = true;
  statusEl.hidden = false;
  statusEl.className = "status";
  statusEl.textContent = runQueryStatusText(retrieveOnlyMode);
  appState.streamedAnswerText = "";
  appState.currentAnswerSources = [];
  appState.currentRetrievedChunks = [];
  appState.currentRetrievalQuery = askedQuestion;
  appState.currentAnswerQuestion = "";
  appState.currentOmittedChunks = [];
  appState.currentBaselineChunks = [];
  appState.baselineVisible = false;
  // mSearch's own rescoring reorders the sources; the panel says so.
  appState.currentMsearchRescoreUsed = currentRetrievalOptionValues().rescore === true;
  appState.currentBudgetWarnings = [];
  appState.currentTokenBudget = null;
  appState.currentConversationSummary = "";
  appState.currentReasoning = "";
  appState.currentAnswerContinuation = null;
  appState.currentAnswerHistoryId = null;
  appState.answerSharePanelOpen = false;
  renderAnswerShare();
  // The settings as they are right now are the ones this answer is produced
  // with; the controls may have moved on by the time it is continued.
  const settingsSnapshot = captureSettingsSnapshot();
  renderReasoning("");
  // `Pouze vyhledat zdroje` produces no answer, so there is nothing to reorder by.
  appState.mainSourcesView = createSourcesView({ canFlip: !retrieveOnlyMode });
  appState.activeCitation = null;
  renderAnswer("");
  sourcesEl.innerHTML = "";
  baselineSourcesEl.innerHTML = "";
  appState.mainSourcesCollapsed = false;
  updateMainSourcesPanel(null);
  renderBaselineComparison();
  stopRerankCountdown();
  loadingIndicator.hidden = false;
  const promptNoteSnapshot = activePromptPresetMetadata().note;

  try {
    await prepareAutomaticQueryTransform(controller.signal, turnId);
    statusEl.textContent = runQueryStatusText(retrieveOnlyMode);
    if (retrieveOnlyMode) {
      const payload = buildRetrievePayload({ question: askedQuestion });
      appState.currentRetrievalQuery = payload.retrieval_query || payload.question;
      const data = await streamRetrieveWithHandlers(payload, {
        onPreliminarySources(prelimData) {
          appState.currentRetrievalQuery = prelimData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentRetrievedChunks = prelimData.retrieved_chunks || [];
          appState.currentBaselineChunks = [];
          appState.currentAnswerSources = prelimData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${appState.currentRetrievedChunks.length} dokumentů, přeřazuji (re-ranking)...`;
        },
        onRerankProgress(progress) {
          statusEl.textContent = "Přeřazuji (re-ranking)...";
          onRerankProgressUpdate(progress);
        },
        onSources(sourceData) {
          appState.currentRetrievalQuery = sourceData.retrieval_query || appState.currentRetrievalQuery;
          stopRerankCountdown();
          appState.currentRetrievedChunks = sourceData.retrieved_chunks || [];
          appState.currentBaselineChunks = sourceData.baseline_chunks || [];
          appState.currentAnswerSources = sourceData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${appState.currentRetrievedChunks.length} chunků.`;
        },
      }, { signal: controller.signal, turnId });
      renderAnswer("Zobrazuji pouze nalezené dokumenty. Generování odpovědi bylo vypnuté.");
      statusEl.textContent = `Nalezeno ${data.retrieved_chunks.length} chunků.`;
      appState.currentRetrievedChunks = data.retrieved_chunks || appState.currentRetrievedChunks;
      appState.currentRetrievalQuery = data.retrieval_query || appState.currentRetrievalQuery;
      appState.currentBaselineChunks = data.baseline_chunks || [];
      appState.currentAnswerSources = data.sources || chunksToSources(appState.currentRetrievedChunks);
      completeMainSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
      appState.currentAnswerHistoryId = saveHistoryEntry({
        question: askedQuestion,
        mode: "retrieve",
        answer: "Zobrazuji pouze nalezené dokumenty. Generování odpovědi bylo vypnuté.",
        sourceCount: appState.currentRetrievedChunks.length,
        settings: { ...payload, prompt_preset_note: promptNoteSnapshot },
        query_transform_action_id: activeQueryTransformActionId(),
        retrieved_chunks: appState.currentRetrievedChunks,
        sources: appState.currentAnswerSources,
      });
      renderAnswerShare();
    } else {
      const payload = buildRequestPayload({ question: askedQuestion });
      appState.currentRetrievalQuery = payload.retrieval_query || payload.question;
      // Record the verbatim prompt actually used so history/sharing can always
      // show it. The payload sends null when the prompt equals the built-in
      // default (the server fills it in), so read the resolved text directly.
      const promptsUsed = {
        prompt_preset_note: promptNoteSnapshot,
        system_prompt: systemPrompt.value,
        user_prompt_template: userPromptTemplate.value,
      };
      const data = await chatRequest(bypassCache ? { ...payload, bypass_cache: true } : payload, {
        onPreliminarySources(prelimData) {
          appState.currentRetrievalQuery = prelimData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentAnswerQuestion = prelimData.answer_question || appState.currentAnswerQuestion;
          // First-stage hits shown while the cross-encoder runs; replaced by the
          // reranked order once the "sources" event arrives.
          appState.currentRetrievedChunks = prelimData.retrieved_chunks || [];
          appState.currentBaselineChunks = [];
          appState.currentAnswerSources = prelimData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${appState.currentRetrievedChunks.length} dokumentů, přeřazuji (re-ranking)...`;
        },
        onRerankProgress(progress) {
          statusEl.textContent = "Přeřazuji (re-ranking)...";
          onRerankProgressUpdate(progress);
        },
        onSources(sourceData) {
          appState.currentRetrievalQuery = sourceData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentAnswerQuestion = sourceData.answer_question || appState.currentAnswerQuestion;
          stopRerankCountdown();
          appState.currentRetrievedChunks = sourceData.retrieved_chunks || [];
          appState.currentBaselineChunks = sourceData.baseline_chunks || [];
          appState.currentOmittedChunks = sourceData.omitted_chunks || [];
          appState.currentBudgetWarnings = sourceData.chunk_budget_warnings || [];
          appState.currentTokenBudget = sourceData.token_budget || null;
          appState.currentConversationSummary = sourceData.conversation_summary || "";
          appState.currentAnswerSources = sourceData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
          statusEl.textContent = payload.use_sources && payload.retrieval.top_k > 0
            ? `Nalezeno ${appState.currentRetrievedChunks.length} chunků, odpovídám...`
            : "Odpovídám...";
        },
        onReasoning(delta) {
          appState.currentReasoning += delta;
          renderReasoning(appState.currentReasoning, { streaming: true });
        },
        onToken(token) {
          if (!appState.streamedAnswerText) {
            collapseReasoning();
          }
          appState.streamedAnswerText += token;
          renderAnswer(appState.streamedAnswerText);
        },
        onDone(doneData) {
          appState.currentRetrievalQuery = doneData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentAnswerQuestion = doneData.answer_question || appState.currentAnswerQuestion;
          const modelLabel = formatModelUsageLabel(doneData.model, doneData.upstream_model);
          if (isCachedAnswer(doneData)) {
            statusEl.textContent = cachedAnswerStatus(doneData, modelLabel);
            statusEl.append(" ", regenerateAnswerButton());
          } else {
            statusEl.textContent = formatTimingLabel(doneData, modelLabel);
          }
          if (doneData.finish_reason && doneData.finish_reason !== "stop") {
            statusEl.prepend("Odpověď nebyla dokončena (neuložena do cache) · ");
          }
          statusEl.title = rawModelUsageLabel(doneData.model, doneData.upstream_model);
          appState.currentAnswerSources = doneData.sources || appState.currentAnswerSources;
          appState.currentRetrievedChunks = doneData.retrieved_chunks || appState.currentRetrievedChunks;
          appState.currentBaselineChunks = doneData.baseline_chunks || appState.currentBaselineChunks;
          appState.currentOmittedChunks = doneData.omitted_chunks || appState.currentOmittedChunks;
          appState.currentBudgetWarnings = doneData.chunk_budget_warnings || appState.currentBudgetWarnings;
          appState.currentTokenBudget = doneData.token_budget || appState.currentTokenBudget;
          appState.currentConversationSummary = doneData.conversation_summary || appState.currentConversationSummary;
          appState.currentReasoning = doneData.reasoning || appState.currentReasoning;
          renderReasoning(appState.currentReasoning);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
        },
      }, { signal: controller.signal, turnId });
      appState.streamedAnswerText = data.answer || appState.streamedAnswerText;
      renderAnswer(appState.streamedAnswerText);
      appState.currentAnswerSources = data.sources || appState.currentAnswerSources;
      appState.currentRetrievedChunks = data.retrieved_chunks || appState.currentRetrievedChunks;
      appState.currentRetrievalQuery = data.retrieval_query || appState.currentRetrievalQuery;
      appState.currentAnswerQuestion = data.answer_question || appState.currentAnswerQuestion;
      appState.currentBaselineChunks = data.baseline_chunks || appState.currentBaselineChunks;
      appState.currentOmittedChunks = data.omitted_chunks || appState.currentOmittedChunks;
      appState.currentBudgetWarnings = data.chunk_budget_warnings || appState.currentBudgetWarnings;
      appState.currentTokenBudget = data.token_budget || appState.currentTokenBudget;
      appState.currentConversationSummary = data.conversation_summary || appState.currentConversationSummary;
      appState.currentReasoning = data.reasoning || appState.currentReasoning;
      renderReasoning(appState.currentReasoning);
      completeMainSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
      appState.currentAnswerContinuation = {
        title: shortenText(askedQuestion, 64),
        question: askedQuestion,
        answer: data.answer || appState.streamedAnswerText,
        settings: settingsSnapshot,
        requestSettings: sanitizeHistorySettings({ ...payload, ...promptsUsed }),
        retrievalInfo: {
          original_question: data.original_question || askedQuestion,
          retrieval_query: appState.currentRetrievalQuery,
          retrieval_query_was_rewritten: data.retrieval_query_was_rewritten === true,
          retrieval_query_rewrite_attempted: data.retrieval_query_rewrite_attempted === true,
          retrieval_query_rewrite_skip_reason: data.retrieval_query_rewrite_skip_reason ?? null,
        },
        sources: data.sources || appState.currentAnswerSources,
        retrievedChunks: data.retrieved_chunks || appState.currentRetrievedChunks,
        omittedChunks: data.omitted_chunks || [],
        tokenBudget: data.token_budget || null,
        chunkBudgetWarnings: data.chunk_budget_warnings || [],
        reasoning: data.reasoning || appState.currentReasoning,
        modelUsed: data.model || model.value,
        upstreamModel: data.upstream_model || null,
        responseTimeSeconds: data.response_time_seconds ?? null,
      };
      updateAnswerActions();
      appState.currentAnswerHistoryId = saveHistoryEntry({
        question: askedQuestion,
        mode: "chat",
        answer: data.answer || appState.streamedAnswerText,
        sourceCount: data.retrieved_chunks?.length || 0,
        settings: { ...payload, ...promptsUsed },
        query_transform_action_id: activeQueryTransformActionId(),
        retrieved_chunks: data.retrieved_chunks || [],
        omitted_chunks: data.omitted_chunks || [],
        token_budget: data.token_budget || null,
        chunk_budget_warnings: data.chunk_budget_warnings || [],
        conversation_summary: data.conversation_summary || null,
        reasoning: data.reasoning || appState.currentReasoning,
        sources: data.sources || [],
        model_used: data.model || model.value,
        upstream_model: data.upstream_model || null,
        response_time_seconds: data.response_time_seconds,
        rerank_time_seconds: data.rerank_time_seconds ?? null,
        generation_time_seconds: data.generation_time_seconds ?? null,
        cache_hit: isCachedAnswer(data),
      });
      renderAnswerShare();
    }
  } catch (error) {
    // The answer will not finish, so the sources keep their retrieved order
    // and lose the "will be reordered" notice.
    appState.mainSourcesView = abandonedSourcesView(appState.mainSourcesView);
    renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
    if (error.name === "AbortError") {
      statusEl.className = "status";
      statusEl.textContent = "Zrušeno.";
    } else {
      statusEl.className = "status error";
      statusEl.textContent = error.message;
      // The error may be above or below the visible part of a long page.
      statusEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  } finally {
    if (appState.activeQueryController === controller) {
      appState.activeQueryController = null;
    }
    stopRerankCountdown();
    loadingIndicator.hidden = true;
    cancelButton.hidden = true;
    submitButton.disabled = false;
    retrieveButton.disabled = false;
    setQueryTransformSectionBusy(false);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  runQuery(false);
});

function regenerateAnswerButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "status-action";
  button.textContent = "Vygenerovat znovu";
  button.title = "Nechat model odpovědět znovu místo uložené odpovědi. Nová odpověď uloženou nahradí.";
  button.addEventListener("click", () => runQuery(false, { bypassCache: true }));
  return button;
}

retrieveButton.addEventListener("click", () => runQuery(true));

function queryTransformActionLabel(action) {
  if (action.label) {
    return String(action.label);
  }
  if (String(action.type).toLowerCase() === "lindat") {
    const source = String(action.source_language || "").toUpperCase();
    const target = String(action.target_language || "").toUpperCase();
    return source && target ? `Přeložit ${source} → ${target}` : "Přeložit";
  }
  return "Upravit pomocí LLM";
}

question.addEventListener("input", () => {
  appState.questionEditRevision += 1;
  appState.managedQuestion = null;
  clearAppliedQueryTransform();
  questionStatus.hidden = true;
});

cancelButton.addEventListener("click", () => {
  cancelButton.disabled = true;
  statusEl.className = "status";
  statusEl.textContent = "Ruším...";
  appState.activeQueryController?.abort();
});

randomQuestionButton.addEventListener("click", async () => {
  randomQuestionButton.disabled = true;
  questionStatus.hidden = false;
  questionStatus.className = "status";
  questionStatus.textContent = "Vybírám náhodnou otázku...";
  const requestedWpId = appState.activeWpId;
  const questionRevisionSnapshot = appState.questionEditRevision;
  try {
    const params = new URLSearchParams({ wp_id: requestedWpId });
    const response = await fetch(`questions/random?${params.toString()}`);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || "Nepodařilo se vybrat náhodnou otázku.");
    }
    if (appState.activeWpId !== requestedWpId || appState.questionEditRevision !== questionRevisionSnapshot) {
      questionStatus.hidden = true;
      questionStatus.textContent = "";
      return;
    }
    question.value = data.question || "";
    appState.questionEditRevision += 1;
    appState.managedQuestion = { wpId: requestedWpId, value: question.value };
    clearAppliedQueryTransform();
    question.focus();
    questionStatus.textContent = "Náhodná otázka je vložená. Spusť odpověď tlačítkem Odpovědět.";
  } catch (error) {
    questionStatus.className = "status error";
    questionStatus.textContent = error.message;
  } finally {
    randomQuestionButton.disabled = false;
  }
});

function closePredefinedQuestions() {
  if (!predefinedQuestionList) {
    return;
  }
  predefinedQuestionList.hidden = true;
  predefinedQuestionButton?.setAttribute("aria-expanded", "false");
}

function openPredefinedQuestions() {
  if (!predefinedQuestionList || !predefinedQuestionList.children.length) {
    return;
  }
  predefinedQuestionList.hidden = false;
  predefinedQuestionButton?.setAttribute("aria-expanded", "true");
}

async function questionsForWp(wpId) {
  if (predefinedQuestionsByWp.has(wpId)) {
    return { questions: predefinedQuestionsByWp.get(wpId), error: false };
  }
  if (predefinedQuestionLoadsByWp.has(wpId)) {
    return predefinedQuestionLoadsByWp.get(wpId);
  }

  const load = (async () => {
    try {
      const params = new URLSearchParams({ wp_id: wpId || "" });
      const response = await fetch(`questions?${params.toString()}`);
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || "Nepodařilo se načíst otázky.");
      }
      const questions = (data.questions || [])
        .map((item) => String(item).trim())
        .filter(Boolean);
      predefinedQuestionsByWp.set(wpId, questions);
      return { questions, error: false };
    } catch {
      return { questions: [], error: true };
    } finally {
      predefinedQuestionLoadsByWp.delete(wpId);
    }
  })();
  predefinedQuestionLoadsByWp.set(wpId, load);
  return load;
}

function questionMatchesPreparedList(value, questions) {
  const normalized = String(value || "").trim();
  return Boolean(normalized) && questions.some((item) => item === normalized);
}

// Fills the "Připravené otázky" dropdown with the same question list used for
// random questions. It also inserts the first question initially and replaces
// a previous WP's prepared question on WP changes, while preserving custom text.
export async function loadPredefinedQuestions(
  wpId = wpSelect.value || "",
  {
    previousWpId = "",
    initializeQuestion = false,
    questionSnapshot = question.value,
    questionRevisionSnapshot = appState.questionEditRevision,
    managedQuestionSnapshot = appState.managedQuestion?.value === question.value,
  } = {},
) {
  if (!predefinedQuestionList) {
    return;
  }
  const renderRevision = ++predefinedQuestionsRenderRevision;
  closePredefinedQuestions();
  const destinationPromise = questionsForWp(wpId);
  const previousPromise = previousWpId && previousWpId !== wpId
    ? questionsForWp(previousWpId)
    : Promise.resolve({ questions: [], error: false });
  const [destination, previous] = await Promise.all([destinationPromise, previousPromise]);

  if (renderRevision !== predefinedQuestionsRenderRevision || appState.activeWpId !== wpId) {
    return;
  }

  if (destination.error || !destination.questions.length) {
    predefinedQuestionList.innerHTML =
      `<li class="predefined-question-empty">Žádné připravené otázky.</li>`;
  } else {
    predefinedQuestionList.innerHTML = destination.questions
      .map((q) => `<li role="option" title="${escapeHtml(q)}">${escapeHtml(q)}</li>`)
      .join("");
  }

  const questionUnchanged = appState.questionEditRevision === questionRevisionSnapshot
    && question.value === questionSnapshot;
  const initialEmptyQuestion = initializeQuestion && !String(questionSnapshot).trim();
  const initialQuestionStillPending = previousWpId
    && previousWpId !== wpId
    && questionRevisionSnapshot === 0
    && !String(questionSnapshot).trim();
  const previousPreparedQuestion = previousWpId
    && previousWpId !== wpId
    && questionMatchesPreparedList(questionSnapshot, previous.questions);
  if (
    questionUnchanged
    && (managedQuestionSnapshot || initialEmptyQuestion || initialQuestionStillPending || previousPreparedQuestion)
  ) {
    question.value = destination.questions[0] || "";
    appState.managedQuestion = { wpId, value: question.value };
    clearAppliedQueryTransform();
  }
  renderWelcomeState(wpId, destination.error ? [] : destination.questions);
}

const WELCOME_EXAMPLE_COUNT = 3;

export function dismissWelcome() {
  welcomeDismissed = true;
  if (answerWelcome) {
    answerWelcome.hidden = true;
  }
  if (answerWelcomeExamples) {
    answerWelcomeExamples.hidden = true;
  }
  if (answerWelcomeGuide) {
    answerWelcomeGuide.hidden = true;
  }
  if (answerPanel) {
    answerPanel.hidden = false;
  }
}

function renderWelcomeState(wpId, preparedQuestions = []) {
  if (!answerWelcome || welcomeDismissed) {
    return;
  }
  answerWelcome.hidden = false;
  if (answerWelcomeGuide) {
    answerWelcomeGuide.hidden = false;
  }
  if (answerWelcomeWp) {
    answerWelcomeWp.textContent = wpTopicLabel(getWpConfig(wpId)?.label);
  }
  const currentQuestion = question.value.trim();
  const examples = preparedQuestions
    .filter((item) => item.trim() && item.trim() !== currentQuestion)
    .slice(0, WELCOME_EXAMPLE_COUNT);
  if (answerWelcomeExamples) {
    answerWelcomeExamples.hidden = examples.length === 0;
  }
  if (answerWelcomeList) {
    answerWelcomeList.innerHTML = examples
      .map((item) => `<li><button type="button" class="answer-welcome-example">${escapeHtml(item)}</button></li>`)
      .join("");
  }
}

answerWelcomeList?.addEventListener("click", (event) => {
  const button = event.target.closest(".answer-welcome-example");
  if (!button) {
    return;
  }
  question.value = button.textContent || "";
  appState.questionEditRevision += 1;
  appState.managedQuestion = { wpId: appState.activeWpId, value: question.value };
  clearAppliedQueryTransform();
  form.requestSubmit(submitButton);
});

predefinedQuestionButton?.addEventListener("click", () => {
  if (predefinedQuestionList?.hidden) {
    openPredefinedQuestions();
  } else {
    closePredefinedQuestions();
  }
});

predefinedQuestionList?.addEventListener("click", (event) => {
  const item = event.target.closest("li");
  if (!item || item.classList.contains("predefined-question-empty")) {
    return;
  }
  question.value = item.textContent;
  appState.questionEditRevision += 1;
  appState.managedQuestion = { wpId: appState.activeWpId, value: question.value };
  clearAppliedQueryTransform();
  questionStatus.hidden = true;
  closePredefinedQuestions();
  question.focus();
});

document.addEventListener("click", (event) => {
  if (predefinedQuestionWrap && !predefinedQuestionWrap.contains(event.target)) {
    closePredefinedQuestions();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    closePredefinedQuestions();
    setActiveCitation(null);
  }
});

helpButton.addEventListener("click", () => {
  helpDialog.showModal();
});
closeHelpButton.addEventListener("click", () => {
  helpDialog.close();
});
helpDialog.addEventListener("click", (event) => {
  if (event.target === helpDialog) {
    helpDialog.close();
  }
});

function selectSettingsCategory(category, { focus = false } = {}) {
  const selectedButton = settingsCategoryButtons.find(
    (button) => button.dataset.settingsCategory === category,
  ) || settingsCategoryButtons[0];
  if (!selectedButton) {
    return;
  }
  for (const button of settingsCategoryButtons) {
    const selected = button === selectedButton;
    button.setAttribute("aria-selected", selected ? "true" : "false");
    button.tabIndex = selected ? 0 : -1;
  }
  for (const panel of settingsCategoryPanels) {
    panel.hidden = panel.dataset.settingsPanel !== selectedButton.dataset.settingsCategory;
  }
  if (focus) {
    selectedButton.focus();
  }
}

settingsCategoryTabs?.addEventListener("click", (event) => {
  const button = event.target.closest("[role='tab'][data-settings-category]");
  if (button) {
    selectSettingsCategory(button.dataset.settingsCategory);
  }
});

settingsCategoryTabs?.addEventListener("keydown", (event) => {
  const current = event.target.closest("[role='tab'][data-settings-category]");
  const currentIndex = settingsCategoryButtons.indexOf(current);
  if (currentIndex < 0) {
    return;
  }
  const nextIndex = nextTabIndex(currentIndex, event.key, settingsCategoryButtons.length);
  if (nextIndex === currentIndex && !["Home", "End"].includes(event.key)) {
    return;
  }
  event.preventDefault();
  selectSettingsCategory(settingsCategoryButtons[nextIndex].dataset.settingsCategory, { focus: true });
});

settingsButton.addEventListener("click", () => {
  if (appState.conversationSettingsActive) {
    flushActiveConversationSettingsPersist();
  }
  renderProviderApiKeyFields();
  populateCustomProviderFields();
  // Scope the Settings editors to the active WP on open; the user can switch.
  syncSettingsWp(appState.activeWpId);
  appState.settingsDialogPreviousSnapshot = appState.conversationSettingsActive ? captureSettingsSnapshot() : null;
  appState.settingsDialogOwnerPromptSnapshot = appState.settingsDialogPreviousSnapshot;
  renderGlobalPlaceholderDefs();
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
  selectSettingsCategory("profiles");
  settingsDialog.showModal();
});
// Every user-initiated close goes through here so unsaved profile edits are
// either saved or dropped before the dialog goes away.
async function requestCloseSettings() {
  if (await resolvePendingPromptEdits()) {
    settingsDialog.close();
  }
}
closeSettingsButton.addEventListener("click", requestCloseSettings);
settingsDialog.addEventListener("click", (event) => {
  if (event.target === settingsDialog) {
    requestCloseSettings();
  }
});
settingsDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  requestCloseSettings();
});
settingsDialog.addEventListener("close", () => {
  cancelScheduledSettingsDialogSync();
  // Edits the user chose not to save must not keep steering the main page's
  // queries, so the stored text comes back and the editor is locked again.
  if (promptEditorDirty()) {
    applyPromptPresetById(activePromptPresetId);
  } else if (appState.promptEditMode) {
    setPromptEditMode(false);
  }
  // If the user edited a different WP in Settings, restore the shared editor to the
  // main page's active WP so the main page (which shares the prompt editor state)
  // is left consistent with its own #wpSelect.
  if (appState.settingsWpId && appState.settingsWpId !== appState.activeWpId) {
    appState.settingsWpId = appState.activeWpId;
    if (appState.conversationSettingsActive && appState.settingsDialogPreviousSnapshot) {
      restorePromptSettings(appState.settingsDialogOwnerPromptSnapshot || appState.settingsDialogPreviousSnapshot);
    } else if (presetWpId(getPromptPresetById(activePromptPresetId)) !== appState.activeWpId) {
      applyPromptPresetById(defaultPromptPresetId(appState.activeWpId));
    } else {
      renderPromptPresets(activePromptPresetId);
    }
  }
  syncSettingsDialogEditToOwners();
  appState.settingsDialogPreviousSnapshot = null;
  appState.settingsDialogOwnerPromptSnapshot = null;
});
initConversationSettingsSync();

initHistory();
initSharedHistory();
initSharing();

initConversations();
initConversationView();

initConversationTurn();
initBrowserStorage();
initCitationsView();
initPlaceholderEditor();
initQueryTransformEditor();
initPromptEditor();
question.addEventListener("keydown", (event) => maybeSubmitOnCommandEnter(event, form));

topK.addEventListener("input", () => {
  topKValue.value = topK.value;
  updateSourceModeUi();
});

// The retriever options of the main page and the conversation settings show
// the same values. An edit in one box is read back and drawn into the other.
function handleRetrievalOptionEdit(event) {
  const box = event.currentTarget;
  if (!event.target.dataset?.option) {
    return;
  }
  const retriever = currentRetrieverDescriptor();
  retrievalOptionState = { ...retrievalOptionState, values: readOptionControls(box, retriever) };
  const other = box === retrievalOptionsBox ? convRetrievalOptionsBox : retrievalOptionsBox;
  if (other) {
    renderOptionControls(other, retriever, retrievalOptionState.values, { compact: other === convRetrievalOptionsBox });
    updateSourceModeUi();
  }
  if (box === convRetrievalOptionsBox) {
    if (event.type === "input") {
      scheduleActiveConversationSettingsPersist();
    } else {
      flushActiveConversationSettingsPersist({ force: true });
    }
  }
}

for (const box of [retrievalOptionsBox, convRetrievalOptionsBox]) {
  box?.addEventListener("input", handleRetrievalOptionEdit);
  box?.addEventListener("change", handleRetrievalOptionEdit);
}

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
retrievalCollection.addEventListener("change", () => {
  syncRetrievalOptionsToCollection();
  updateSourceModeUi();
});

themeToggle.addEventListener("click", () => {
  const nextTheme = document.body.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(nextTheme);
  localStorage.setItem("theme", nextTheme);
});
initProviderSettings();
initTokenBudgetFields();

export function buildRequestPayload(overrides = {}) {
  const activePrompt = activePromptPresetMetadata();
  const payload = {
    question: question.value,
    // wp_id / prompt_preset_id / prompt_preset_name are carried for the saved
    // history entry's labels (rendered client-side); the server ignores them and
    // resolves prompts/collections from system_prompt + retrieval.
    wp_id: appState.activeWpId,
    prompt_preset_id: activePrompt.id,
    prompt_preset_name: activePrompt.name,
    // Generic placeholder values + the FULLY RESOLVED effective defs (inline ->
    // browser-local global -> shared overlay) so the server substitutes exactly
    // what the user configured, including browser-local globals it cannot see.
    selections: { ...placeholderSelections },
    placeholder_defs: effectivePlaceholderDefsForRequest(),
    system_prompt: promptOverride(systemPrompt.value, appState.appSettings.prompt_defaults?.system_prompt),
    user_prompt_template: promptOverride(userPromptTemplate.value, appState.appSettings.prompt_defaults?.user_prompt_template),
    conversation_history: [],
    ...currentTokenBudgetSettings(),
    model: selectedModelValue(),
    llm_provider: llmProvider.value,
    llm_base_url: nullableString(selectedProviderBaseUrl()),
    llm_api_key: nullableString(selectedProviderApiKey()),
    reasoning_effort: nullableString(reasoningEffort?.value),
    admin_password: appState.llmModelsUnlocked ? nullableString(llmUnlockPassword.value) : null,
    // The collection selector carries the mode ("Bez zdrojů"); a conversation
    // passes its own in `overrides`.
    use_sources: currentUsesSources(),
    retrieval: currentRetrievalPayload(),
    ...activeQueryTransformPayload(),
    ...overrides,
  };
  return payload;
}

function buildRetrievePayload(overrides = {}) {
  const activePrompt = activePromptPresetMetadata();
  return {
    question: question.value,
    wp_id: appState.activeWpId,
    prompt_preset_id: activePrompt.id,
    prompt_preset_name: activePrompt.name,
    retrieval: currentRetrievalPayload(),
    ...activeQueryTransformPayload({ includeAnswerFlag: false }),
    ...overrides,
  };
}

// Collection options are scoped to the active WP. Each WP currently has a
// single collection, but the data model already supports several per WP.
export function populateCollections(currentCollection) {
  const wp = getWpConfig(appState.activeWpId);
  const collections = wp?.collections || [];
  const wpGated = !wpAllowsSelectedProvider(wp);
  const collectionOptions = collections
    .map((collection) => {
      const value = collectionKey(collection.retriever, collection.collection);
      const label = collection.label || collection.collection || collection.id;
      const disabled = wpGated ? " disabled" : "";
      return `<option value="${escapeHtml(value)}"${disabled}>${escapeHtml(label)}</option>`;
    })
    .join("");
  // "Bez zdrojů" sends nothing from a collection, so the provider restriction
  // never disables it.
  retrievalCollection.innerHTML = `${collectionOptions}<option value="${NO_SOURCES_COLLECTION}">${escapeHtml(NO_SOURCES_LABEL)}</option>`;
  const options = Array.from(retrievalCollection.options);
  const realOptions = options.filter((option) => collectionUsesSources(option.value));
  if (currentCollection === NO_SOURCES_COLLECTION) {
    retrievalCollection.value = NO_SOURCES_COLLECTION;
  } else {
    // A gated WP keeps showing its (disabled) collection rather than silently
    // falling back to "Bez zdrojů".
    const enabledCurrent = realOptions.find((option) => option.value === currentCollection && !option.disabled);
    const firstEnabled = realOptions.find((option) => !option.disabled);
    retrievalCollection.value = enabledCurrent?.value || firstEnabled?.value || realOptions[0]?.value || NO_SOURCES_COLLECTION;
  }
  syncRetrievalOptionsToCollection();
  updateSourceModeUi();
}

export function currentUsesSources() {
  return collectionUsesSources(retrievalCollection.value);
}

// The retriever whose options are drawn and their values. "Bez zdrojů" keeps
// the last retriever, so its values come back with a collection.
let retrievalOptionState = { retriever: null, values: {} };

export function retrieverDescriptors() {
  return appState.appSettings.retrieval?.retrievers || [];
}

function currentRetrieverDescriptor() {
  return findRetriever(retrieverDescriptors(), retrievalOptionState.retriever);
}

function currentRetrievalOptionValues() {
  return { ...retrievalOptionState.values };
}

function renderRetrievalOptions() {
  const retriever = currentRetrieverDescriptor();
  renderOptionControls(retrievalOptionsBox, retriever, retrievalOptionState.values);
  if (convRetrievalOptionsBox) {
    renderOptionControls(convRetrievalOptionsBox, retriever, retrievalOptionState.values, { compact: true });
  }
}

// After the selected collection changed: a collection on another retriever
// draws that retriever's options, keeping the values of the options both
// have. `values` (a restored entry's) replace the current ones.
export function syncRetrievalOptionsToCollection(values = null) {
  const selected = parseCollectionKey(retrievalCollection.value);
  const retrieverId = selected?.retriever ?? retrievalOptionState.retriever
    ?? parseCollectionKey(wpDefaultCollectionKey(getWpConfig(appState.activeWpId)))?.retriever ?? null;
  if (retrieverId === retrievalOptionState.retriever && values === null) {
    return;
  }
  const retriever = findRetriever(retrieverDescriptors(), retrieverId);
  retrievalOptionState = {
    retriever: retrieverId,
    values: optionValues(retriever, values ?? retrievalOptionState.values),
  };
  renderRetrievalOptions();
}

// A snapshot keeps where and how to retrieve, not the reranker.
export function snapshotRetrieval({ retriever, collection, top_k: count, options }) {
  return { retriever, collection, top_k: count, options };
}

// What the request sends as `retrieval`: the selected collection's retriever,
// the shown options and no reranker (the browser never offers one).
export function currentRetrievalPayload() {
  const selected = parseCollectionKey(retrievalCollection.value);
  return {
    retriever: selected?.retriever ?? retrievalOptionState.retriever ?? null,
    collection: selected?.collection ?? null,
    top_k: Number(topK.value),
    options: currentRetrievalOptionValues(),
    rerank: { enabled: false },
  };
}

// A saved `retrieval` (and whether sources were used) back into the controls.
// A collection that is no longer offered falls back to the WP's default.
export function applyRetrievalSettings(retrieval, useSources) {
  const saved = retrieval || {};
  const wp = getWpConfig(appState.activeWpId);
  const key = useSources === false
    ? NO_SOURCES_COLLECTION
    : matchingCollectionKey(wp?.collections, saved) || wpDefaultCollectionKey(wp);
  populateCollections(key);
  if (saved.retriever && !parseCollectionKey(retrievalCollection.value)) {
    retrievalOptionState = { ...retrievalOptionState, retriever: saved.retriever };
  }
  syncRetrievalOptionsToCollection(saved.options || {});
  if (saved.top_k !== undefined && saved.top_k !== null) {
    topK.value = Number(saved.top_k);
    topKValue.value = topK.value;
  }
}

// "Bez zdrojů" and zero documents both mean no retrieval at all.
function currentRetrievalEnabled() {
  return retrievalEnabled({ collection: retrievalCollection.value, topK: topK.value });
}

// The prompt in the editor is the active one.
export function activePromptUsesSources() {
  return promptUsesSources(
    { systemPrompt: systemPrompt.value, userPromptTemplate: userPromptTemplate.value },
    appState.appSettings.prompt_defaults,
  );
}

// Retrieval-only controls are pointless without sources, and a prompt without
// {retrieved_snippets} holds Kolekce on "Bez zdrojů". The conversation twins
// follow the main controls.
export function updateSourceModeUi() {
  const useSources = currentUsesSources();
  const locked = collectionBeforePromptLock !== null;
  retrieveButton.hidden = !currentRetrievalEnabled();
  const optionControls = [retrievalOptionsBox, convRetrievalOptionsBox]
    .flatMap((box) => Array.from(box?.querySelectorAll("[data-option]") || []));
  for (const control of [topK, convTopK, ...optionControls]) {
    if (control) {
      control.disabled = !useSources;
    }
  }
  for (const control of [retrievalCollection, convRetrievalCollection]) {
    if (control) {
      control.disabled = locked;
    }
  }
  for (const note of [promptSourcesLockNote, convPromptSourcesLockNote]) {
    if (note) {
      note.hidden = !locked;
    }
  }
}

// Called whenever the active prompt changes (picked, loaded or edited): a
// prompt without {retrieved_snippets} holds Kolekce on "Bez zdrojů" and locks
// it; the next prompt with sources restores the collection it replaced (the
// WP's default after a WP switch).
export function syncCollectionWithPrompt() {
  const preset = getPromptPresetById(activePromptPresetId);
  const usesSources = !preset || presetWpId(preset) !== appState.activeWpId || activePromptUsesSources();
  if (!usesSources) {
    if (currentUsesSources()) {
      collectionBeforePromptLock = { wpId: appState.activeWpId, collection: retrievalCollection.value };
      populateCollections(NO_SOURCES_COLLECTION);
      return;
    }
    collectionBeforePromptLock ??= { wpId: appState.activeWpId, collection: NO_SOURCES_COLLECTION };
  } else if (collectionBeforePromptLock !== null) {
    const previous = collectionBeforePromptLock;
    collectionBeforePromptLock = null;
    populateCollections(
      previous.wpId === appState.activeWpId ? previous.collection : wpDefaultCollectionKey(getWpConfig(appState.activeWpId)),
    );
    return;
  }
  updateSourceModeUi();
}

function applyTheme(theme) {
  document.body.dataset.theme = theme;
  themeToggle.title = theme === "dark" ? "Přepnout na světlý motiv" : "Přepnout na tmavý motiv";
  themeToggle.setAttribute("aria-label", themeToggle.title);
  if (themeToggleLabel) {
    themeToggleLabel.textContent = theme === "dark" ? "Světlý" : "Tmavý";
  }
}

initStorageDialog();

initHistoryMode();

export function promptOverride(value, defaultValue) {
  const current = String(value || "").trim();
  const baseline = String(defaultValue || "").trim();
  if (!current || current === baseline) {
    return null;
  }
  return current;
}

initSourceCards();
initAnswerView();

export function maybeSubmitOnCommandEnter(event, targetForm) {
  // The composer advertises this shortcut, so accept the modifier each platform
  // actually offers rather than Command only.
  const modifier = event.metaKey || event.ctrlKey;
  if (event.key !== "Enter" || !modifier || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  // requestSubmit skips the disabled state of the button, so mirror it here.
  if (targetForm.querySelector('[type="submit"]')?.disabled) {
    return;
  }
  targetForm.requestSubmit();
}

initHistoryDetail();

initAccount();

initCacheAdmin();

// Each dialog's "?" button toggles its help panel; the panel starts closed.
for (const [buttonId, panelId] of [["accountHelpButton", "accountHelpPanel"], ["cacheHelpButton", "cacheHelpPanel"]]) {
  const helpToggle = document.querySelector(`#${buttonId}`);
  const helpPanel = document.querySelector(`#${panelId}`);
  helpToggle.addEventListener("click", () => {
    helpPanel.hidden = !helpPanel.hidden;
    helpToggle.setAttribute("aria-expanded", String(!helpPanel.hidden));
  });
}

const sharedItemRequest = fetchSharedItemFromUrl();
refreshStoragePressure();
const settingsLoaded = loadSettings();
settingsLoaded.catch((error) => {
  statusEl.hidden = false;
  statusEl.className = "status error";
  statusEl.textContent = error.message;
});
openSharedItemFromUrl(sharedItemRequest, settingsLoaded);
