// The page entry point: initialises the feature modules, loads the server settings, wires the help
// dialog, the theme toggle and the "?" panels, and runs the startup sequence.
import { setModelDisplayNames } from "../model-display.js";
import {
  applyAccount,
  currentAccount,
  handleAccountResponse,
  initAccount,
} from "./account.js";
import { isAdminAccount } from "./admin-access.js";
import { installAnalyticsFetch } from "./analytics.js";
import { initAnswerView } from "./answer-view.js";
import { ownerQuery } from "./browser-id.js";
import { initBrowserStorage } from "./browser-storage.js";
import { initCacheAdmin } from "./cache-admin.js";
import { initCitationsView } from "./citations-view.js";
import { initConversationSettingsSync } from "./conversation-settings-sync.js";
import { initConversationTurn } from "./conversation-turn.js";
import { initConversationView, renderConversationWorkspace } from "./conversation-view.js";
import { initConversations } from "./conversation.js";
import {
  llmUnlockPassword,
  question,
  statusEl,
  systemPrompt,
  topK,
  topKValue,
  userPromptTemplate,
} from "./dom.js";
import { initHistoryDetail } from "./history-detail.js";
import {
  accountHistoryMode,
  activateHistoryMode,
  historyModeChoiceAvailable,
  initHistoryMode,
  renderAccountHistoryMode,
} from "./history-mode.js";
import { activeHistoryTab, initHistory, renderHistory } from "./history.js";
import { initPlaceholderEditor, renderGlobalPlaceholderDefs } from "./placeholder-editor.js";
import { loadLocalPlaceholderDefs, updatePromptTemplateWarning } from "./placeholders.js";
import { initPromptEditor } from "./prompt-editor.js";
import { loadPromptPresets } from "./prompt-presets.js";
import {
  initProviderSettings,
  logLlmModelRefresh,
  populateCustomProviderFields,
  renderProviderApiKeyFields,
  verifyUnlockPassword,
} from "./provider-settings.js";
import {
  getLlmProviders,
  loadLlmSettings,
  loadProviderValues,
  normalizeProviderId,
  populateProviderOptions,
  refreshModelOptions,
  syncProviderOptionsToWp,
} from "./providers.js";
import { initQueryRun } from "./query-run.js";
import { initQueryTransformEditor } from "./query-transform-editor.js";
import { initQueryTransform } from "./query-transform.js";
import { initQuestions, loadPredefinedQuestions } from "./questions.js";
import { initRetrievalControls, populateCollections } from "./retrieval-controls.js";
import { initSettingsDialog } from "./settings-dialog.js";
import {
  fetchSharedItemFromUrl,
  initSharedHistory,
  openSharedItemFromUrl,
} from "./shared-history.js";
import { getLocalAuthorName, initSharing, saveAccountAuthorName } from "./sharing.js";
import { initSourceCards } from "./source-cards.js";
import { appState } from "./state.js";
import { initStorageDialog, refreshStoragePressure } from "./storage-dialog.js";
import { initTokenBudgetFields, populateTokenBudgetFields } from "./token-budget-fields.js";
import { initViewAsUser } from "./view-as-user.js";
import {
  getWpConfig,
  initWpSelect,
  populateWpSelect,
  resolveWpId,
  wpDefaultCollectionKey,
} from "./wp-select.js";

const helpButton = document.querySelector("#helpButton");
const helpDialog = document.querySelector("#helpDialog");
const closeHelpButton = document.querySelector("#closeHelpButton");
const themeToggle = document.querySelector("#themeToggle");
const themeToggleLabel = document.querySelector("#themeToggleLabel");

installAnalyticsFetch({ onResponse: handleAccountResponse });

function applyTheme(theme) {
  document.body.dataset.theme = theme;
  themeToggle.title = theme === "dark" ? "Přepnout na světlý motiv" : "Přepnout na tmavý motiv";
  themeToggle.setAttribute("aria-label", themeToggle.title);
  if (themeToggleLabel) {
    themeToggleLabel.textContent = theme === "dark" ? "Světlý" : "Tmavý";
  }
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
  if (llmUnlockPassword.value.trim() && !isAdminAccount()) {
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

initQueryRun();
initQuestions();
initSettingsDialog();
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
initRetrievalControls();
initWpSelect();
initProviderSettings();
initTokenBudgetFields();
initStorageDialog();
initHistoryMode();
initSourceCards();
initAnswerView();
initHistoryDetail();
initAccount();
initCacheAdmin();
initViewAsUser();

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

themeToggle.addEventListener("click", () => {
  const nextTheme = document.body.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(nextTheme);
  localStorage.setItem("theme", nextTheme);
});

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
