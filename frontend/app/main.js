import { cachedAnswerStatus, isCachedAnswer } from "../answer-cache.js";
import { setModelDisplayNames } from "../model-display.js";
import { abandonedSourcesView, createSourcesView } from "../sources-panel.js";
import { nextTabIndex, wpTopicLabel } from "../ui-state.js";
import { escapeHtml, nullableString, shortenText } from "../util.js";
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
  initConversationSettingsSync,
  syncSettingsDialogEditToOwners,
} from "./conversation-settings-sync.js";
import { initConversationTurn } from "./conversation-turn.js";
import { initConversationView, renderConversationWorkspace } from "./conversation-view.js";
import { initConversations } from "./conversation.js";
import {
  baselineSourcesEl,
  llmProvider,
  llmUnlockPassword,
  model,
  question,
  reasoningEffort,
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
import { initHistoryDetail } from "./history-detail.js";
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
  effectivePlaceholderDefsForRequest,
  loadLocalPlaceholderDefs,
  placeholderSelections,
  updatePromptTemplateWarning,
} from "./placeholders.js";
import {
  initPromptEditor,
  promptEditorDirty,
  resolvePendingPromptEdits,
  setPromptEditMode,
} from "./prompt-editor.js";
import {
  activePromptPresetId,
  activePromptPresetMetadata,
  applyPromptPresetById,
  defaultPromptPresetId,
  getPromptPresetById,
  loadPromptPresets,
  presetWpId,
  renderPromptPresets,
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
} from "./providers.js";
import {
  initQueryTransformEditor,
  renderQueryTransformSettings,
} from "./query-transform-editor.js";
import {
  activeQueryTransformActionId,
  activeQueryTransformPayload,
  activeQueryTransformTurnId,
  clearAppliedQueryTransform,
  initQueryTransform,
  prepareAutomaticQueryTransform,
  setQueryTransformSectionBusy,
} from "./query-transform.js";
import {
  formatTimingLabel,
  onRerankProgressUpdate,
  stopRerankCountdown,
} from "./request-status.js";
import {
  currentRetrievalEnabled,
  currentRetrievalOptionValues,
  currentRetrievalPayload,
  currentUsesSources,
  initRetrievalControls,
  populateCollections,
} from "./retrieval-controls.js";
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
import {
  getWpConfig,
  initWpSelect,
  populateWpSelect,
  resolveWpId,
  restorePromptSettings,
  syncSettingsWp,
  wpDefaultCollectionKey,
} from "./wp-select.js";

const form = document.querySelector("#chatForm");
const questionStatus = document.querySelector("#questionStatus");
const predefinedQuestionWrap = document.querySelector("#predefinedQuestionWrap");
const predefinedQuestionButton = document.querySelector("#predefinedQuestionButton");
const predefinedQuestionList = document.querySelector("#predefinedQuestionList");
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
// Prepared questions are static for a page load. Cache successful loads so a WP
// switch can identify whether the current text is managed without another
// request. These revisions guard asynchronous loads against stale UI updates.
export const predefinedQuestionsByWp = new Map();
const predefinedQuestionLoadsByWp = new Map();
let predefinedQuestionsRenderRevision = 0;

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

export function questionMatchesPreparedList(value, questions) {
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
initQueryTransform();
initPromptEditor();
question.addEventListener("keydown", (event) => maybeSubmitOnCommandEnter(event, form));

initRetrievalControls();

initWpSelect();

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
