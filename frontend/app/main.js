import {
  PASSWORD_MIN_LENGTH,
  REGISTRATION_MODE_LABELS,
  USER_STATUS_LABELS,
  accountWithRemaining,
  defaultAuthorName,
  formatAccountDate,
  passwordProblem,
  quotaText,
} from "../account.js";
import {
  cacheCountOptions,
  cacheDeleteConfirmations,
  cacheFilterBody,
  cacheFilterOptions,
  cacheFilterQuery,
  cacheListModeButtonLabel,
  cacheProfileLabel,
  cacheSettingsSummary,
  cacheStatsText,
  cacheWarmBody,
  cacheWarmConfirmText,
  cacheWarmStatusText,
  cachedAnswerStatus,
  formatBytes,
  formatCachedAt,
  isCachedAnswer,
  nextCacheListMode,
  normalizeCacheListMode,
} from "../answer-cache.js";
import { answerForCopy } from "../answer-export.js";
import { createCitationReturn } from "../citation-return.js";
import {
  continuationFromHistoryEntry,
  conversationFromSingleTurn,
} from "../conversation-bridge.js";
import {
  CONVERSATION_SETTINGS_VERSION,
  effectiveConversationSettings,
  hasCurrentConversationSettings,
  mergeChangedSettings,
} from "../conversation-settings.js";
import {
  assistantMessageIndexes,
  conversationSourcesBinding,
  conversationTurnRailItems,
  conversationTurnRailSignature as turnRailSignature,
  conversationTurnTarget,
} from "../conversation-turns.js";
import {
  HISTORY_GROUPINGS,
  HISTORY_PERIODS,
  facetOptions,
  filterHistory,
  groupHistory,
} from "../history-filters.js";
import {
  HISTORY_MODE_NOTES,
  HISTORY_MODE_SHORT,
  PageHistoryStore,
  browserHistoryNotice,
  browserHoldsHistory,
  conversationStorageHint as storageHintText,
  conversationsWithMessages,
  defaultHistoryMode,
  entriesMissingOnServer,
  historyImportText as formatHistoryImport,
  historyUsageText,
} from "../history-store.js";
import { extractCitationIds, renderMarkdown } from "../markdown-renderer.js";
import { modelDisplayLabels, setModelDisplayNames, shortenModelName } from "../model-display.js";
import { modelSelectorView, restoredModel } from "../model-filter.js";
import {
  captureReasoningPanels,
  restoreReasoningPanels,
  updateStreamingReasoning,
} from "../reasoning-panel.js";
import {
  collectionKey,
  declaredOptions,
  findRetriever,
  matchingCollectionKey,
  optionValues,
  parseCollectionKey,
  readOptionControls,
  renderOptionControls,
  upgradeLegacyEntry,
} from "../retrieval-options.js";
import { safeHttpUrl } from "../safe-url.js";
import { updateFollowingBottom } from "../scroll-follow.js";
import {
  NO_SOURCES_COLLECTION,
  NO_SOURCES_LABEL,
  collectionUsesSources,
  promptUsesSources,
  queryTransformNeeded,
  retrievalEnabled,
} from "../source-mode.js";
import {
  CITATION_ORDER,
  RETRIEVED_ORDER,
  abandonedSourcesView,
  completedSourcesView,
  createSourcesView,
  extractOrderedCitationIds,
  layoutSources,
  sourceCardLabel,
  sourceScoreParts,
} from "../sources-panel.js";
import {
  STORAGE_BUDGET_BYTES,
  bytesFreed,
  conversationBreakdown,
  dropByIds,
  dropOldest,
  formatMiB,
  historyBreakdown,
  jsonBytes,
  rankBySize,
  storagePressure,
  stripConversationReasoning,
  stripHistoryReasoning,
  textBytes,
  withoutSharedEntries,
} from "../storage-usage.js";
import {
  approximateLocalStorageMiB,
  compactConversationForStorage,
  saveJsonEntryList,
} from "../storage.js";
import {
  conversationQueryRewriteView,
  formatRequestErrorDetail,
  isTokenBudgetErrorDetail,
  removeLegacyTokenBudgetRejectedTurns,
  requestStatusMessage,
  rollbackRejectedTurn,
  tokenBudgetView,
} from "../token-budget.js";
import { nextTabIndex, sourcePanelPresentation, wpTopicLabel } from "../ui-state.js";

const form = document.querySelector("#chatForm");
const shellEl = document.querySelector(".shell");
const question = document.querySelector("#question");
const questionStatus = document.querySelector("#questionStatus");
const placeholderControls = document.querySelector("#placeholderControls");
const llmProvider = document.querySelector("#llmProvider");
const model = document.querySelector("#model");
const curatedModelFilter = document.querySelector("#curatedModelFilter");
const showAllCuratedModels = document.querySelector("#showAllCuratedModels");
const curatedModelFilterNote = document.querySelector("#curatedModelFilterNote");
const customModelField = document.querySelector("#customModelField");
const customModel = document.querySelector("#customModel");
const llmBaseUrl = document.querySelector("#llmBaseUrl");
const llmApiKey = document.querySelector("#llmApiKey");
const llmUnlockPassword = document.querySelector("#llmUnlockPassword");
const unlockModelsButton = document.querySelector("#unlockModelsButton");
const logoutAdminButton = document.querySelector("#logoutAdminButton");
const toggleUnlockPasswordButton = document.querySelector("#toggleUnlockPasswordButton");
const unlockModelsStatus = document.querySelector("#unlockModelsStatus");
const refreshModelsButton = document.querySelector("#refreshModelsButton");
const modelRefreshStatus = document.querySelector("#modelRefreshStatus");
const mainContextWindowTokens = document.querySelector("#mainContextWindowTokens");
const modelContextWindowNote = document.querySelector("#modelContextWindowNote");
const reasoningEffortField = document.querySelector("#reasoningEffortField");
const reasoningEffort = document.querySelector("#reasoningEffort");
const reasoningPanel = document.querySelector("#reasoningPanel");
const reasoningText = document.querySelector("#reasoningText");
const contextWindowTokens = document.querySelector("#contextWindowTokens");
const outputBudgetShort = document.querySelector("#outputBudgetShort");
const outputBudgetMedium = document.querySelector("#outputBudgetMedium");
const outputBudgetLong = document.querySelector("#outputBudgetLong");
const minPromptChunks = document.querySelector("#minPromptChunks");
const tokenBudgetSafetyMargin = document.querySelector("#tokenBudgetSafetyMargin");
const conversationSummaryTriggerTokens = document.querySelector("#conversationSummaryTriggerTokens");
const providerApiKeyList = document.querySelector("#providerApiKeyList");
const customProviderName = document.querySelector("#customProviderName");
const customProviderBaseUrl = document.querySelector("#customProviderBaseUrl");
const customProviderApiKey = document.querySelector("#customProviderApiKey");
const saveCustomProviderApiKeyButton = document.querySelector("#saveCustomProviderApiKeyButton");
const clearCustomProviderApiKeyButton = document.querySelector("#clearCustomProviderApiKeyButton");
const customProviderDefaultModel = document.querySelector("#customProviderDefaultModel");
const customProviderModels = document.querySelector("#customProviderModels");
const retrieveButton = document.querySelector("#retrieveButton");
const copyAnswerWithSourcesButton = document.querySelector("#copyAnswerWithSourcesButton");
const queryTransformSection = document.querySelector("#queryTransformSection");
const queryTransformApplyToggle = document.querySelector("#queryTransformApplyToggle");
const queryTransformRowsEl = document.querySelector("#queryTransformRows");
const appliedQueryTransformNote = document.querySelector("#appliedQueryTransformNote");
const predefinedQuestionWrap = document.querySelector("#predefinedQuestionWrap");
const predefinedQuestionButton = document.querySelector("#predefinedQuestionButton");
const predefinedQuestionList = document.querySelector("#predefinedQuestionList");
const retrievalCollection = document.querySelector("#retrievalCollection");
const retrievalOptionsBox = document.querySelector("#retrievalOptions");
const wpSelect = document.querySelector("#wpSelect");
const settingsWpSelect = document.querySelector("#settingsWpSelect");
const activePromptPreset = document.querySelector("#activePromptPreset");
const promptPreset = document.querySelector("#promptPreset");
const newPromptButton = document.querySelector("#newPromptButton");
const editPromptButton = document.querySelector("#editPromptButton");
const promptNameField = document.querySelector("#promptNameField");
const promptNoteField = document.querySelector("#promptNoteField");
const newPromptDialog = document.querySelector("#newPromptDialog");
const newPromptForm = document.querySelector("#newPromptForm");
const newPromptName = document.querySelector("#newPromptName");
const newPromptCopyLabel = document.querySelector("#newPromptCopyLabel");
const newPromptError = document.querySelector("#newPromptError");
const cancelNewPromptButton = document.querySelector("#cancelNewPromptButton");
const savePromptButton = document.querySelector("#savePromptButton");
const sharePromptButton = document.querySelector("#sharePromptButton");
const promptScopeBadge = document.querySelector("#promptScopeBadge");
const promptShareNote = document.querySelector("#promptShareNote");
const promptPresetStatus = document.querySelector("#promptPresetStatus");
const deletePromptButton = document.querySelector("#deletePromptButton");
const llmPolicyNote = document.querySelector("#llmPolicyNote");
const promptName = document.querySelector("#promptName");
const promptNote = document.querySelector("#promptNote");
const promptSourcesNote = document.querySelector("#promptSourcesNote");
const promptSourcesLockNote = document.querySelector("#promptSourcesLockNote");
const convPromptSourcesLockNote = document.querySelector("#convPromptSourcesLockNote");
const systemPrompt = document.querySelector("#systemPrompt");
const userPromptTemplate = document.querySelector("#userPromptTemplate");
const promptTemplateWarning = document.querySelector("#promptTemplateWarning");
const globalPlaceholderDefsList = document.querySelector("#globalPlaceholderDefsList");
const globalPlaceholderDefsStatus = document.querySelector("#globalPlaceholderDefsStatus");
const newGlobalPlaceholderButton = document.querySelector("#newGlobalPlaceholderButton");
const inlinePlaceholderDefsList = document.querySelector("#inlinePlaceholderDefsList");
const newInlinePlaceholderButton = document.querySelector("#newInlinePlaceholderButton");
const placeholderDefDialog = document.querySelector("#placeholderDefDialog");
const placeholderDefForm = document.querySelector("#placeholderDefForm");
const placeholderDefTitle = document.querySelector("#placeholderDefTitle");
const placeholderDefScopeNote = document.querySelector("#placeholderDefScopeNote");
const closePlaceholderDefButton = document.querySelector("#closePlaceholderDefButton");
const placeholderDefName = document.querySelector("#placeholderDefName");
const placeholderDefLabel = document.querySelector("#placeholderDefLabel");
const placeholderDefHelp = document.querySelector("#placeholderDefHelp");
const placeholderDefShareField = document.querySelector("#placeholderDefShareField");
const placeholderDefShareOnServer = document.querySelector("#placeholderDefShareOnServer");
const placeholderDefShareNote = document.querySelector("#placeholderDefShareNote");
const placeholderDefKind = document.querySelector("#placeholderDefKind");
const placeholderDefDefaultTextField = document.querySelector("#placeholderDefDefaultTextField");
const placeholderDefDefaultText = document.querySelector("#placeholderDefDefaultText");
const placeholderDefDefaultSelectField = document.querySelector("#placeholderDefDefaultSelectField");
const placeholderDefDefaultSelect = document.querySelector("#placeholderDefDefaultSelect");
const placeholderDefOptionsBlock = document.querySelector("#placeholderDefOptionsBlock");
const placeholderDefOptionsList = document.querySelector("#placeholderDefOptionsList");
const addPlaceholderOptionButton = document.querySelector("#addPlaceholderOptionButton");
const placeholderDefError = document.querySelector("#placeholderDefError");
const placeholderDefActions = document.querySelector("#placeholderDefActions");
const queryTransformEnabledToggle = document.querySelector("#queryTransformEnabledToggle");
const queryTransformAutoApplyToggle = document.querySelector("#queryTransformAutoApplyToggle");
const queryTransformDisabledNote = document.querySelector("#queryTransformDisabledNote");
const queryTransformSettingsBody = document.querySelector("#queryTransformSettingsBody");
const queryTransformActionDefsList = document.querySelector("#queryTransformActionDefsList");
const newQueryTransformActionButton = document.querySelector("#newQueryTransformActionButton");
const resetBuiltinQueryTransformButton = document.querySelector("#resetBuiltinQueryTransformButton");
const queryTransformActionDialog = document.querySelector("#queryTransformActionDialog");
const queryTransformActionTitle = document.querySelector("#queryTransformActionTitle");
const closeQueryTransformActionButton = document.querySelector("#closeQueryTransformActionButton");
const queryTransformActionType = document.querySelector("#queryTransformActionType");
const queryTransformActionId = document.querySelector("#queryTransformActionId");
const queryTransformActionLabelInput = document.querySelector("#queryTransformActionLabel");
const queryTransformActionDescription = document.querySelector("#queryTransformActionDescription");
const queryTransformActionLindatFields = document.querySelector("#queryTransformActionLindatFields");
const queryTransformActionSourceLang = document.querySelector("#queryTransformActionSourceLang");
const queryTransformActionTargetLang = document.querySelector("#queryTransformActionTargetLang");
const queryTransformActionModel = document.querySelector("#queryTransformActionModel");
const queryTransformActionLlmFields = document.querySelector("#queryTransformActionLlmFields");
const queryTransformActionPrompt = document.querySelector("#queryTransformActionPrompt");
const queryTransformActionUseForAnswer = document.querySelector("#queryTransformActionUseForAnswer");
const queryTransformActionError = document.querySelector("#queryTransformActionError");
const deleteQueryTransformActionButton = document.querySelector("#deleteQueryTransformActionButton");
const saveQueryTransformActionButton = document.querySelector("#saveQueryTransformActionButton");
const topK = document.querySelector("#topK");
const topKValue = document.querySelector("#topKValue");
const msearchRescoreNote = document.querySelector("#msearchRescoreNote");
const submitButton = document.querySelector("#submitButton");
const cancelButton = document.querySelector("#cancelButton");
const randomQuestionButton = document.querySelector("#randomQuestionButton");
const statusEl = document.querySelector("#status");
const loadingIndicator = document.querySelector("#loadingIndicator");
const rerankProgressEl = document.querySelector("#rerankProgress");
const rerankProgressFill = document.querySelector("#rerankProgressFill");
const rerankProgressLabel = document.querySelector("#rerankProgressLabel");
const answerPanel = document.querySelector("#answerPanel");
const answerEl = document.querySelector("#answer");
const answerWelcome = document.querySelector("#answerWelcome");
const answerWelcomeWp = document.querySelector("#answerWelcomeWp");
const answerWelcomeExamples = document.querySelector("#answerWelcomeExamples");
const answerWelcomeList = document.querySelector("#answerWelcomeList");
const answerWelcomeGuide = document.querySelector("#answerWelcomeGuide");
const answerQuestionInfo = document.querySelector("#answerQuestionInfo");
const answerQuestionText = document.querySelector("#answerQuestionText");
const sourcesEl = document.querySelector("#sources");
const sourcesPanel = document.querySelector("#sourcesPanel");
const sourcesBody = document.querySelector("#sourcesBody");
const sourcesCount = document.querySelector("#sourcesCount");
const sourcesCollapseButton = document.querySelector("#sourcesCollapse");
const sourcesReopenButton = document.querySelector("#sourcesReopen");
const sourcesReopenCount = document.querySelector("#sourcesReopenCount");
const answerActions = document.querySelector("#answerActions");
const copyAnswerStatus = document.querySelector("#copyAnswerStatus");
const continueInConversationButton = document.querySelector("#continueInConversationButton");
const shareAnswerButton = document.querySelector("#shareAnswerButton");
const answerSharePanel = document.querySelector("#answerSharePanel");
const retrievalQueryInfo = document.querySelector("#retrievalQueryInfo");
const retrievalQueryText = document.querySelector("#retrievalQueryText");
const baselineSourcesEl = document.querySelector("#baselineSources");
const baselineColumnEl = document.querySelector("#baselineColumn");
const rerankedColumnTitleEl = document.querySelector("#rerankedColumnTitle");
const toggleBaselineBtn = document.querySelector("#toggleBaseline");
const modeSingleButton = document.querySelector("#modeSingleButton");
const modeConversationButton = document.querySelector("#modeConversationButton");
const workspaceEl = document.querySelector(".workspace");
const conversationView = document.querySelector("#conversationView");
const historyButton = document.querySelector("#historyButton");
const historyDialog = document.querySelector("#historyDialog");
const historyList = document.querySelector("#historyList");
const historyDetail = document.querySelector("#historyDetail");
const clearHistoryButton = document.querySelector("#clearHistoryButton");
const closeHistoryButton = document.querySelector("#closeHistoryButton");
const historyTabMine = document.querySelector("#historyTabMine");
const historyTabShared = document.querySelector("#historyTabShared");
const historyAuthorName = document.querySelector("#historyAuthorName");
const historyAuthorNameLabel = document.querySelector("#historyAuthorNameLabel");
const historyShareStatus = document.querySelector("#historyShareStatus");
const historyBatchToggle = document.querySelector("#historyBatchToggle");
const historyBatchBar = document.querySelector("#historyBatchBar");
const historyBatchCount = document.querySelector("#historyBatchCount");
const historySelectShownButton = document.querySelector("#historySelectShownButton");
const shareSelectedListedButton = document.querySelector("#shareSelectedListedButton");
const shareSelectedLinkButton = document.querySelector("#shareSelectedLinkButton");
const deleteSelectedButton = document.querySelector("#deleteSelectedButton");
const historyFilterWp = document.querySelector("#historyFilterWp");
const historyFilterText = document.querySelector("#historyFilterText");
const historyFilterAuthor = document.querySelector("#historyFilterAuthor");
const historyFilterPrompt = document.querySelector("#historyFilterPrompt");
const historyFilterModel = document.querySelector("#historyFilterModel");
const historyFilterPeriod = document.querySelector("#historyFilterPeriod");
const historyFilterGroup = document.querySelector("#historyFilterGroup");
const historyFilterCount = document.querySelector("#historyFilterCount");
const historyFiltersToggle = document.querySelector("#historyFiltersToggle");
const historyBackButton = document.querySelector("#historyBackButton");
const conversationList = document.querySelector("#conversationList");
const conversationMeta = document.querySelector("#conversationMeta");
const conversationMessages = document.querySelector("#conversationMessages");
const conversationMessageList = document.querySelector("#conversationMessageList");
const conversationSources = document.querySelector("#conversationSources");
const conversationRetrievalInfo = document.querySelector("#conversationRetrievalInfo");
const conversationRewriteQuery = document.querySelector("#conversationRewriteQuery");
const conversationForm = document.querySelector("#conversationForm");
const conversationQuestion = document.querySelector("#conversationQuestion");
const conversationSubmitButton = document.querySelector("#conversationSubmitButton");
const conversationCancelButton = document.querySelector("#conversationCancelButton");
const conversationRequestStatus = document.querySelector("#conversationRequestStatus");
// Set when the reader sends a question: the next render of the thread scrolls
// to its end even if they had scrolled up. Otherwise the thread follows new
// text only while the reader is at its bottom.
let conversationScrollToEndOnRender = false;
const conversationStorageStatus = document.querySelector("#conversationStorageStatus");
const conversationStorageStatusText = document.querySelector("#conversationStorageStatusText");
const conversationCompatibilityStatus = document.querySelector("#conversationCompatibilityStatus");
const legacyHistoryStorageActions = document.querySelector("#legacyHistoryStorageActions");
const exportLegacyHistoryButton = document.querySelector("#exportLegacyHistoryButton");
const deleteLegacyHistoryButton = document.querySelector("#deleteLegacyHistoryButton");
const storagePressureNotice = document.querySelector("#storagePressureNotice");
const storagePressureText = document.querySelector("#storagePressureText");
const storagePressureOpen = document.querySelector("#storagePressureOpen");
const storageDialog = document.querySelector("#storageDialog");
const closeStorageButton = document.querySelector("#closeStorageButton");
const historyStorageButton = document.querySelector("#historyStorageButton");
const storageSummary = document.querySelector("#storageSummary");
const storageMeterFill = document.querySelector("#storageMeterFill");
const storagePendingWarning = document.querySelector("#storagePendingWarning");
const storageExportPending = document.querySelector("#storageExportPending");
const storageBreakdown = document.querySelector("#storageBreakdown");
const storageActions = document.querySelector("#storageActions");
const storageManualList = document.querySelector("#storageManualList");
const storageManualCount = document.querySelector("#storageManualCount");
const storageManualDelete = document.querySelector("#storageManualDelete");
const storageTitle = document.querySelector("#storageTitle");
const storageBrowserSection = document.querySelector("#storageBrowserSection");
const historyModeSection = document.querySelector("#historyModeSection");
const historyModeOptions = document.querySelector("#historyModeOptions");
const historyModeStatus = document.querySelector("#historyModeStatus");
const serverHistoryUsage = document.querySelector("#serverHistoryUsage");
const historyImportBox = document.querySelector("#historyImportBox");
const historyImportText = document.querySelector("#historyImportText");
const historyImportButton = document.querySelector("#historyImportButton");
const newConversationButton = document.querySelector("#newConversationButton");
const conversationSettingsPopover = document.querySelector("#conversationSettingsPopover");
const conversationSettingsToggle = document.querySelector("#conversationSettingsToggle");
const conversationSettingsClose = document.querySelector("#conversationSettingsClose");
const conversationChipModel = document.querySelector("#conversationChipModel");
const conversationChipWp = document.querySelector("#conversationChipWp");
const conversationChipPrompt = document.querySelector("#conversationChipPrompt");
const conversationSourcesHeading = document.querySelector("#conversationSourcesHeading");
const conversationSourcesLatest = document.querySelector("#conversationSourcesLatest");
const conversationSourcesPanel = document.querySelector("#conversationSourcesPanel");
const conversationSourcesCollapse = document.querySelector("#conversationSourcesCollapse");
const conversationSourcesReopen = document.querySelector("#conversationSourcesReopen");
const conversationSourcesReopenCount = document.querySelector("#conversationSourcesReopenCount");
const conversationTurnRail = document.querySelector("#conversationTurnRail");
const conversationTurnRailMarks = document.querySelector("#conversationTurnRailMarks");
const conversationSubmitShortcut = document.querySelector("#conversationSubmitShortcut");
const convWpSelect = document.querySelector("#convWpSelect");
const convPromptSelect = document.querySelector("#convPromptSelect");
const convProvider = document.querySelector("#convProvider");
const convModel = document.querySelector("#convModel");
const convAdvancedModel = document.querySelector("#convAdvancedModel");
const convCustomModelField = document.querySelector("#convCustomModelField");
const convCustomModel = document.querySelector("#convCustomModel");
const convContextWindowTokens = document.querySelector("#convContextWindowTokens");
const convModelContextWindowNote = document.querySelector("#convModelContextWindowNote");
const convRetrievalCollection = document.querySelector("#convRetrievalCollection");
const convTopK = document.querySelector("#convTopK");
const convTopKValue = document.querySelector("#convTopKValue");
const convRetrievalOptionsBox = document.querySelector("#convRetrievalOptions");
const convReasoningEffortField = document.querySelector("#convReasoningEffortField");
const convReasoningEffort = document.querySelector("#convReasoningEffort");
const convPlaceholderControls = document.querySelector("#convPlaceholderControls");
const settingsButton = document.querySelector("#settingsButton");
const settingsDialog = document.querySelector("#settingsDialog");
const closeSettingsButton = document.querySelector("#closeSettingsButton");
const settingsCategoryTabs = document.querySelector("#settingsCategoryTabs");
const settingsCategoryButtons = Array.from(document.querySelectorAll("[role='tab'][data-settings-category]"));
const settingsCategoryPanels = Array.from(document.querySelectorAll("[role='tabpanel'][data-settings-panel]"));
const helpButton = document.querySelector("#helpButton");
const helpDialog = document.querySelector("#helpDialog");
const closeHelpButton = document.querySelector("#closeHelpButton");
const themeToggle = document.querySelector("#themeToggle");
const themeToggleLabel = document.querySelector("#themeToggleLabel");
// History entries store placeholder choices in a `selections` map. Entries under
// LEGACY_HISTORY_STORAGE_KEY are not loaded; conversation mode offers to export
// and delete them while they still take up space.
const HISTORY_STORAGE_KEY = "czdemos4ai-history-v2";
const LEGACY_HISTORY_STORAGE_KEY = "czdemos4ai-history";
// Display name attached to items this browser shares to /shared-history.
const AUTHOR_NAME_STORAGE_KEY = "czdemos4ai-author-name";
const CONVERSATION_STORAGE_KEY = "czdemos4ai-conversations";
const LLM_SETTINGS_STORAGE_KEY = "czdemos4ai-llm-settings";
const TOKEN_BUDGET_STORAGE_KEY = "czdemos4ai-token-budget";
const LOCAL_PROMPT_PRESETS_STORAGE_KEY = "czdemos4ai-local-prompt-presets";
// Browser-local global placeholder defs (name -> def). Private to this browser,
// no password. In resolution they sit between inline (on the selected prompt) and
// the shared server overlay: inline -> browser-local -> shared overlay -> code floor.
const LOCAL_PLACEHOLDER_DEFS_STORAGE_KEY = "czdemos4ai-local-placeholder-defs";
const BROWSER_OWNER_ID_STORAGE_KEY = "czdemos4ai-browser-owner-id";
const ANALYTICS_SESSION_ID_STORAGE_KEY = "czdemos4ai-analytics-session-id";
const nativeFetch = window.fetch.bind(window);
// What /settings says about user accounts and the logged-in user; see the
// "User accounts" section near the end.
let currentAccount = { enabled: false };
// Where history and conversations live: "browser" (localStorage, as without
// accounts), "server" (the account's rows) or "none" (this page only). Until
// /settings tells which, it is "pending" and entries wait in memory.
let historyMode = "pending";
let pageHistory = new PageHistoryStore();
let serverHistoryUsageData = null;

function newAnalyticsId() {
  return globalThis.crypto?.randomUUID?.()
    || `fallback-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function analyticsSessionId() {
  let value = sessionStorage.getItem(ANALYTICS_SESSION_ID_STORAGE_KEY);
  if (!value) {
    value = newAnalyticsId();
    sessionStorage.setItem(ANALYTICS_SESSION_ID_STORAGE_KEY, value);
  }
  return value;
}

window.fetch = function analyticsFetch(input, init = {}) {
  const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
  if (url.origin !== window.location.origin) {
    return nativeFetch(input, init);
  }
  const { analyticsTurnId = null, analyticsAppOpen = false, ...fetchInit } = init;
  const headers = new Headers(fetchInit.headers || (input instanceof Request ? input.headers : undefined));
  headers.set("X-Client-Id", getBrowserOwnerId());
  headers.set("X-Session-Id", analyticsSessionId());
  if (analyticsTurnId) {
    headers.set("X-Turn-Id", analyticsTurnId);
  }
  if (analyticsAppOpen) {
    headers.set("X-App-Open", "1");
  }
  return nativeFetch(input, { ...fetchInit, headers }).then((response) => {
    handleAccountResponse(response);
    return response;
  });
};
const CUSTOM_PROVIDER_ID = "custom";
const DEFAULT_CUSTOM_PROVIDER_LABEL = "Custom provider";
const LEGACY_DEFAULT_PROMPT_PRESET_ID = "default";
const LOCAL_PROMPT_PREFIX = "local-";
// Profiles are read-only in Settings until "Upravit" turns edit mode on; any
// (re)load of a profile turns it off again.
let promptEditMode = false;
const COMPACT_STORED_CHUNK_TEXT_LIMIT = 1200;
// System placeholders are filled by the server and never warned about; the two
// parameter placeholders shipped in the code floor (length, custom_instructions)
// are also "known" so they do not trigger the unknown-variable warning.
const KNOWN_PROMPT_VARIABLES = new Set([
  "question",
  "retrieved_snippets",
  "current_date",
  "length",
  "custom_instructions",
]);
const CODE_FLOOR_PLACEHOLDERS = new Set(["length", "custom_instructions"]);
const SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE = "Proměnné jde upravit jen u vlastního profilu v režimu úprav (tlačítko „Upravit“). Vestavěný nebo cizí profil si nejdřív zkopíruj tlačítkem „Nový profil“.";
const SAVE_PROMPT_BEFORE_QUERY_TRANSFORM_MESSAGE = "Úpravu dotazu jde měnit jen u vlastního profilu v režimu úprav (tlačítko „Upravit“). Vestavěný nebo cizí profil si nejdřív zkopíruj tlačítkem „Nový profil“.";
const UNLOCK_BUILTIN_QUERY_TRANSFORM_MESSAGE = "Transformaci vestavěného profilu může upravit administrátor. Nejdřív aktivuj admin přístup.";
const CUSTOM_MODEL_VALUE = "__custom__";

let selectedHistoryId = null;
let selectedConversationId = null;
// History dialog tab ("mine" = local localStorage, "shared" = server) plus the
// state backing the Shared tab and the local multi-select-to-share flow.
let activeHistoryTab = "mine";
let selectedSharedId = null;
let sharedHistoryItems = [];
// Batch mode shows the row checkboxes and the batch bar; off by default, since
// most sharing is one item at a time from its detail.
let historyBatchMode = false;
const selectedShareIds = new Set();
let streamedAnswerText = "";
let currentAnswerSources = [];
let currentRetrievedChunks = [];
let currentRetrievalQuery = "";
let currentAnswerQuestion = "";
let currentOmittedChunks = [];
let currentReasoning = "";
// Sources-panel view state (order + uncited visibility). One object per panel,
// passed into renderSourceCards rather than read from it, so the main panel,
// conversation mode and history cannot desync.
let mainSourcesView = createSourcesView();
// The main Sources column is a session view only. A new request starts open;
// hiding the column never mutates the ordering/citation view above.
let mainSourcesCollapsed = false;
let lastMainSourcesLayout = null;
let welcomeDismissed = false;
// null means "not decided yet" — the panel derives the settled view from the
// stored answer on first render, and keeps whatever the user toggles after that.
let conversationSourcesView = null;
// Collapsing conversation sources is one view preference for conversation mode,
// independent of the single-question shell's sources-collapsed class.
let conversationSourcesCollapsed = false;
// Which assistant turn the conversation source panel is bound to. null means
// "follow the latest answer"; a citation click in an older turn pins it there so
// [A1] in turn 1 and [A1] in turn 3 stop resolving to the same cards.
let conversationSelectedAssistantIndex = null;
// The baseline column is a rank-vs-rank comparison, so it never flips.
const STATIC_SOURCES_VIEW = createSourcesView({ canFlip: false, complete: true });
let currentBaselineChunks = [];
let baselineVisible = false;
// Whether the last query asked mSearch to rescore server-side; drives the small
// "reordered by mSearch" note (which has no baseline comparison to show).
let currentMsearchRescoreUsed = false;
let currentBudgetWarnings = [];
let currentTokenBudget = null;
let currentConversationSummary = "";
// Everything a finished single-turn answer needs to become the first turn of a
// conversation, captured when the answer lands. Null while none is offered:
// before the first answer, during a stream, and after a retrieve-only run.
let currentAnswerContinuation = null;
// The local history entry behind the answer on the main page, for its share
// panel; null while streaming or when the answer was not saved.
let currentAnswerHistoryId = null;
let answerSharePanelOpen = false;
// Source card the user clicked to light up its citation markers in the answer,
// as { scope, citationId }. Kept outside the DOM because both the answer and the
// source cards are re-rendered from scratch (on every streamed token, even), so
// the highlight has to be reapplied after each render rather than live in it.
let activeCitation = null;
let appliedQueryTransform = null;
// Per-action UI state for the inline "Upravit dotaz" rows, keyed by action id.
// Rebuilt whenever the question text or the resolved set of actions changes.
let queryTransformRowState = {};
let queryTransformRowsQuestion = null;
let queryTransformSelectedActionId = null;
let queryTransformApplyEnabled = null;
let appSettings = {};
let promptPresets = [];
let localPromptPresets = [];
let activePromptPresetId = "";
let activeWpId = "";
// The collection a prompt without {retrieved_snippets} replaced with "Bez
// zdrojů" ({ wpId, collection }), restored when a prompt with sources returns.
let collectionBeforePromptLock = null;
// Prepared questions are static for a page load. Cache successful loads so a WP
// switch can identify whether the current text is managed without another
// request. These revisions guard asynchronous loads against stale UI updates.
const predefinedQuestionsByWp = new Map();
const predefinedQuestionLoadsByWp = new Map();
let predefinedQuestionsRenderRevision = 0;
let questionEditRevision = 0;
let managedQuestion = null;
// WP whose prompts/inline-defs the Settings dialog edits. Initialized to
// activeWpId when the dialog opens; the user can switch it inside Settings
// without touching the main page (which keeps using activeWpId).
let settingsWpId = "";
// Resolved parameter placeholder defs for the active prompt (name -> def) and the
// current control values (name -> value). Both are rebuilt on every prompt switch.
let activePlaceholderDefs = {};
let placeholderSelections = {};
// Placeholder controls render into whichever container is active: the main page
// by default, or the conversation settings bar while the conversation modal is
// open. Swapping this lets the existing prompt/placeholder machinery target the
// conversation container without duplicating it.
let activePlaceholderContainer = placeholderControls;
// The mutually exclusive modes share one live settings state. The main-page
// snapshot is retained while a conversation owns those controls.
let conversationSettingsActive = false;
let mainSettingsSnapshot = null;
let settingsDialogPreviousSnapshot = null;
let settingsDialogOwnerPromptSnapshot = null;
let settingsDialogSyncTimer = null;
let conversationSettingsPersistTimer = null;
let conversationSettingsPersistPending = false;
let conversationTurnRailSignature = "";
// Browser-local global placeholder defs (name -> def), loaded from localStorage.
let localPlaceholderDefs = {};
let llmModelsUnlocked = false;
let contextWindowManuallyEdited = false;
let llmSettingsState = {
  selected_provider: "",
  provider_settings: {},
  admin_password: "",
};

function normalizeProviderId(providerId) {
  return String(providerId || "").trim().toLowerCase();
}

function getWpConfigs() {
  return Array.isArray(appSettings.wps) ? appSettings.wps : [];
}

function getWpConfig(wpId) {
  return getWpConfigs().find((wp) => wp.id === wpId) || null;
}

function resolveWpId(wpId) {
  const configs = getWpConfigs();
  if (configs.some((wp) => wp.id === wpId)) {
    return wpId;
  }
  if (appSettings.default_wp && configs.some((wp) => wp.id === appSettings.default_wp)) {
    return appSettings.default_wp;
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

function clearAppliedQueryTransform({ refreshButton = true } = {}) {
  appliedQueryTransform = null;
  queryTransformSelectedActionId = null;
  queryTransformApplyEnabled = null;
  // Forces renderQueryTransformSection() to rebuild the rows from scratch.
  queryTransformRowsQuestion = null;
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

function updateQueryTransformRowSelectionUi() {
  queryTransformRowsEl?.querySelectorAll("[data-action-row]").forEach((row) => {
    const actionId = row.dataset.actionRow;
    const isSelected = actionId === queryTransformSelectedActionId;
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
function collapseOtherRows(selectedActionId) {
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
    if (queryTransformSelectedActionId === actionId) {
      queryTransformSelectedActionId = null;
      appliedQueryTransform = null;
      updateQueryTransformRowSelectionUi();
      renderQueryTransformSection();
    }
    return;
  }
  appliedQueryTransform = {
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
function applyQueryTransformRowResult(actionId, resultText, useForAnswer) {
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
        wp_id: activeWpId,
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
        admin_password: llmModelsUnlocked ? nullableString(llmUnlockPassword.value) : null,
      }),
    });
    const data = await safeJson(response);
    if (!response.ok) {
      throw new Error(data.detail || `Dotaz se nepodařilo upravit (HTTP ${response.status}).`);
    }
    applyQueryTransformRowResult(actionId, String(data.transformed_query || ""));
    state.durationMs = Math.max(0, Math.round(performance.now() - transformStarted));
    state.turnId = effectiveTurnId;
    queryTransformSelectedActionId = actionId;
    queryTransformApplyEnabled = true;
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

function renderQueryTransformSection() {
  if (!queryTransformSection) {
    return;
  }
  const config = resolvedQueryTransformConfig();
  queryTransformSection.hidden = !config;
  if (!config) {
    refreshAppliedQueryTransformNote(false);
    return;
  }
  const questionChanged = queryTransformRowsQuestion !== question.value;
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
    queryTransformRowsQuestion = question.value;
    queryTransformSelectedActionId = initialActionId;
    queryTransformApplyEnabled = config.auto_apply;
    buildQueryTransformRowsDom(config);
  }
  if (queryTransformApplyToggle) {
    queryTransformApplyToggle.checked = queryTransformApplyEnabled !== false;
  }
  queryTransformSection.classList.toggle("is-disabled", queryTransformApplyEnabled === false);
  const hasAppliedQuery = Boolean(
    appliedQueryTransform
    && appliedQueryTransform.originalQuestion === question.value
    && appliedQueryTransform.retrievalQuery,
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
      queryTransformSelectedActionId = actionId;
      appliedQueryTransform = null;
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
  queryTransformApplyEnabled = queryTransformApplyToggle.checked;
  if (!queryTransformApplyEnabled) {
    appliedQueryTransform = null;
  } else if (queryTransformSelectedActionId) {
    syncAppliedQueryTransformFromRow(queryTransformSelectedActionId);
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
    if (queryTransformSelectedActionId === actionId) {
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
  if (queryTransformSelectedActionId === actionId) {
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
  const usage = appliedQueryTransform.useForAnswer
    ? "použije se i pro generování odpovědi"
    : "použije se jen pro vyhledávání zdrojů";
  appliedQueryTransformNote.textContent = `Upravený dotaz: „${appliedQueryTransform.retrievalQuery}“ — ${usage}.`;
  appliedQueryTransformNote.hidden = false;
}

function activeQueryTransformPayload({ includeAnswerFlag = true } = {}) {
  if (
    queryTransformApplyEnabled === false
    || !appliedQueryTransform
    || appliedQueryTransform.originalQuestion !== question.value
    || !String(appliedQueryTransform.retrievalQuery || "").trim()
  ) {
    return {};
  }
  const payload = {
    retrieval_query: appliedQueryTransform.retrievalQuery.trim(),
    query_transform_ms: queryTransformRowState[appliedQueryTransform.actionId]?.durationMs ?? null,
    query_transform_kind: resolvedQueryTransformConfig()?.actions
      ?.find((action) => String(action.id) === String(appliedQueryTransform.actionId))?.type === "llm"
      ? "llm"
      : "other",
  };
  if (includeAnswerFlag) {
    payload.use_retrieval_query_for_answer = Boolean(appliedQueryTransform.useForAnswer);
  }
  return payload;
}

// Not sent to the server (it has no use for it) — only recorded in history so
// that reloading the entry can re-select the exact row that produced it.
function activeQueryTransformActionId() {
  if (
    queryTransformApplyEnabled === false
    || !appliedQueryTransform
    || appliedQueryTransform.originalQuestion !== question.value
    || !String(appliedQueryTransform.retrievalQuery || "").trim()
  ) {
    return null;
  }
  return appliedQueryTransform.actionId || null;
}

function activeQueryTransformTurnId() {
  const actionId = activeQueryTransformActionId();
  return actionId ? queryTransformRowState[actionId]?.turnId || null : null;
}

function pendingAutomaticQueryTransform() {
  const config = resolvedQueryTransformConfig();
  if (!config || queryTransformApplyEnabled === false) {
    return null;
  }
  const action = config.actions.find(
    (item) => String(item.id) === queryTransformSelectedActionId,
  );
  if (!action) {
    return null;
  }
  const state = queryTransformRowState[String(action.id)];
  const hasCurrentResult = Boolean(
    state
    && String(state.result || "").trim()
    && appliedQueryTransform
    && appliedQueryTransform.originalQuestion === question.value
    && appliedQueryTransform.actionId === String(action.id),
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

function wpDefaultCollectionKey(wp) {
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
  wpSelect.value = activeWpId;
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
  settingsWpId = resolveWpId(wpId);
  if (settingsWpSelect) {
    settingsWpSelect.value = settingsWpId;
  }
  // A temporary Settings-dialog excursion to another WP must not select that
  // WP's default prompt for the open conversation when the user comes back.
  if (
    conversationSettingsActive
    && settingsDialog.open
    && settingsWpId === activeWpId
    && settingsDialogOwnerPromptSnapshot
  ) {
    restorePromptSettings(settingsDialogOwnerPromptSnapshot);
    return;
  }
  // Load the Settings-scoped WP's currently-selected (or default) prompt into the
  // shared editor. Keep the loaded prompt if it already belongs to this WP.
  const keepCurrent = presetWpId(getPromptPresetById(activePromptPresetId)) === settingsWpId;
  if (keepCurrent) {
    // In a conversation the editor already holds that thread's prompt text, so
    // only re-render the options; reloading the preset would discard its
    // overrides. On the main page opening Settings still reloads the stored
    // text over local edits, exactly as it always has.
    if (conversationSettingsActive) {
      renderPromptPresets(activePromptPresetId);
    } else {
      applyPromptPresetById(activePromptPresetId);
    }
    return;
  }
  applyPromptPresetById(defaultPromptPresetId(settingsWpId));
}

function restorePromptSettings(settings) {
  const savedPromptId = promptPresetIdFromSettings(settings);
  applyPromptPresetById(
    promptPresetExists(savedPromptId) ? savedPromptId : defaultPromptPresetId(activeWpId),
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
function selectWp(wpId, { promptId, collectionId } = {}) {
  const previousWpId = activeWpId;
  const questionSnapshot = question.value;
  const questionRevisionSnapshot = questionEditRevision;
  const matchesCachedPreparedQuestion = questionMatchesPreparedList(
    questionSnapshot,
    predefinedQuestionsByWp.get(previousWpId) || [],
  );
  const managedQuestionSnapshot = managedQuestion?.value === questionSnapshot
    || matchesCachedPreparedQuestion;
  if (matchesCachedPreparedQuestion && managedQuestion?.value !== questionSnapshot) {
    managedQuestion = { wpId: previousWpId, value: questionSnapshot };
  }
  activeWpId = resolveWpId(wpId);
  wpSelect.value = activeWpId;
  syncProviderOptionsToWp();
  const wp = getWpConfig(activeWpId);
  // Switching WP keeps "Bez zdrojů" on; otherwise the WP's default collection.
  const keepNoSources = !collectionId && !currentUsesSources();
  populateCollections(
    collectionId || (keepNoSources ? NO_SOURCES_COLLECTION : wpDefaultCollectionKey(wp)),
  );
  const targetPrompt = promptId && promptPresetExists(promptId)
    ? promptId
    : defaultPromptPresetId(activeWpId);
  applyPromptPresetById(targetPrompt);
  loadPredefinedQuestions(activeWpId, {
    previousWpId,
    questionSnapshot,
    questionRevisionSnapshot,
    managedQuestionSnapshot,
  });
}

// Whether the selected provider may receive this WP's collection content. The
// restriction lives on the WP (allowed_providers in the instance config), not on
// individual collection ids, which change as new collection versions are
// published. A custom provider never matches a configured one.
function wpAllowsSelectedProvider(wp) {
  const allowed = wp?.allowed_providers;
  if (!Array.isArray(allowed)) {
    return true;
  }
  const selected = normalizeProviderId(llmProvider.value);
  return selected !== CUSTOM_PROVIDER_ID && allowed.includes(selected);
}

async function loadSettings() {
  const response = await fetch(`settings?${ownerQuery()}`, { analyticsAppOpen: true });
  const settings = await response.json();
  logLlmModelRefresh("page-load", settings);
  appSettings = settings;
  setModelDisplayNames(settings.llm_providers);
  applyAccount(settings.account);
  const historyReady = activateHistoryMode(accountHistoryMode(settings.account), { initial: true });
  localPlaceholderDefs = loadLocalPlaceholderDefs();
  llmSettingsState = loadLlmSettings();
  const providers = getLlmProviders(settings);
  const selectedProvider =
    normalizeProviderId(llmSettingsState.selected_provider || settings.llm_provider || providers[0]?.id || "");
  // Remember the starting choice so leaving a provider-restricted WP restores it.
  llmSettingsState.selected_provider = selectedProvider;
  populateProviderOptions(providers, selectedProvider);
  populateCustomProviderFields();
  renderProviderApiKeyFields();
  loadProviderValues(selectedProvider, { preferStored: true });
  llmUnlockPassword.value = llmSettingsState.admin_password || "";
  populateTokenBudgetFields(settings);
  if (llmUnlockPassword.value.trim() && !accountIsAdmin()) {
    await verifyUnlockPassword({ silent: true });
  }
  refreshModelOptions(settings);
  activeWpId = resolveWpId(settings.default_wp);
  syncProviderOptionsToWp(selectedProvider);
  populateWpSelect();
  populateCollections(wpDefaultCollectionKey(getWpConfig(activeWpId)));
  // Start the active WP's prepared-question request as soon as the WP is known.
  // It must not wait behind prompt-profile loading before prefilling the main
  // question field.
  const initialQuestionsPromise = loadPredefinedQuestions(activeWpId, {
    initializeQuestion: true,
    questionSnapshot: question.value,
    questionRevisionSnapshot: questionEditRevision,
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

// Shared by the "Odpovědět" form submit (full answer) and the "Pouze vyhledat
// zdroje" button (retrieval only). `retrieveOnlyMode` picks the branch.
// Tracks the in-flight main-panel request so the cancel button can abort it.
// Aborting the fetch also disconnects the SSE stream, which makes the backend
// generator stop retrieval / reranking / generation at its next yield.
let activeQueryController = null;

function runQueryStatusText(retrieveOnlyMode) {
  if (retrieveOnlyMode) {
    return "Vyhledávám zdroje...";
  }
  return currentRetrievalEnabled() ? "Vyhledávám zdroje a generuji odpověď..." : "Generuji odpověď...";
}

// `bypassCache`: "Vygenerovat znovu" after an answer from the answer cache.
async function runQuery(retrieveOnlyMode, { bypassCache = false } = {}) {
  // A second submit (Ctrl+Enter bypasses the disabled button) must not start a
  // second stream while one is running.
  if (activeQueryController) {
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
  activeQueryController = controller;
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
  streamedAnswerText = "";
  currentAnswerSources = [];
  currentRetrievedChunks = [];
  currentRetrievalQuery = askedQuestion;
  currentAnswerQuestion = "";
  currentOmittedChunks = [];
  currentBaselineChunks = [];
  baselineVisible = false;
  // mSearch's own rescoring reorders the sources; the panel says so.
  currentMsearchRescoreUsed = currentRetrievalOptionValues().rescore === true;
  currentBudgetWarnings = [];
  currentTokenBudget = null;
  currentConversationSummary = "";
  currentReasoning = "";
  currentAnswerContinuation = null;
  currentAnswerHistoryId = null;
  answerSharePanelOpen = false;
  renderAnswerShare();
  // The settings as they are right now are the ones this answer is produced
  // with; the controls may have moved on by the time it is continued.
  const settingsSnapshot = captureSettingsSnapshot();
  renderReasoning("");
  // `Pouze vyhledat zdroje` produces no answer, so there is nothing to reorder by.
  mainSourcesView = createSourcesView({ canFlip: !retrieveOnlyMode });
  activeCitation = null;
  renderAnswer("");
  sourcesEl.innerHTML = "";
  baselineSourcesEl.innerHTML = "";
  mainSourcesCollapsed = false;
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
      currentRetrievalQuery = payload.retrieval_query || payload.question;
      const data = await streamRetrieveWithHandlers(payload, {
        onPreliminarySources(prelimData) {
          currentRetrievalQuery = prelimData.retrieval_query || currentRetrievalQuery;
          currentRetrievedChunks = prelimData.retrieved_chunks || [];
          currentBaselineChunks = [];
          currentAnswerSources = prelimData.sources || chunksToSources(currentRetrievedChunks);
          renderSources(currentAnswerSources, currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${currentRetrievedChunks.length} dokumentů, přeřazuji (re-ranking)...`;
        },
        onRerankProgress(progress) {
          statusEl.textContent = "Přeřazuji (re-ranking)...";
          onRerankProgressUpdate(progress);
        },
        onSources(sourceData) {
          currentRetrievalQuery = sourceData.retrieval_query || currentRetrievalQuery;
          stopRerankCountdown();
          currentRetrievedChunks = sourceData.retrieved_chunks || [];
          currentBaselineChunks = sourceData.baseline_chunks || [];
          currentAnswerSources = sourceData.sources || chunksToSources(currentRetrievedChunks);
          renderSources(currentAnswerSources, currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${currentRetrievedChunks.length} chunků.`;
        },
      }, { signal: controller.signal, turnId });
      renderAnswer("Zobrazuji pouze nalezené dokumenty. Generování odpovědi bylo vypnuté.");
      statusEl.textContent = `Nalezeno ${data.retrieved_chunks.length} chunků.`;
      currentRetrievedChunks = data.retrieved_chunks || currentRetrievedChunks;
      currentRetrievalQuery = data.retrieval_query || currentRetrievalQuery;
      currentBaselineChunks = data.baseline_chunks || [];
      currentAnswerSources = data.sources || chunksToSources(currentRetrievedChunks);
      completeMainSources(currentAnswerSources, currentRetrievedChunks, "");
      currentAnswerHistoryId = saveHistoryEntry({
        question: askedQuestion,
        mode: "retrieve",
        answer: "Zobrazuji pouze nalezené dokumenty. Generování odpovědi bylo vypnuté.",
        sourceCount: currentRetrievedChunks.length,
        settings: { ...payload, prompt_preset_note: promptNoteSnapshot },
        query_transform_action_id: activeQueryTransformActionId(),
        retrieved_chunks: currentRetrievedChunks,
        sources: currentAnswerSources,
      });
      renderAnswerShare();
    } else {
      const payload = buildRequestPayload({ question: askedQuestion });
      currentRetrievalQuery = payload.retrieval_query || payload.question;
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
          currentRetrievalQuery = prelimData.retrieval_query || currentRetrievalQuery;
          currentAnswerQuestion = prelimData.answer_question || currentAnswerQuestion;
          // First-stage hits shown while the cross-encoder runs; replaced by the
          // reranked order once the "sources" event arrives.
          currentRetrievedChunks = prelimData.retrieved_chunks || [];
          currentBaselineChunks = [];
          currentAnswerSources = prelimData.sources || chunksToSources(currentRetrievedChunks);
          renderSources(currentAnswerSources, currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${currentRetrievedChunks.length} dokumentů, přeřazuji (re-ranking)...`;
        },
        onRerankProgress(progress) {
          statusEl.textContent = "Přeřazuji (re-ranking)...";
          onRerankProgressUpdate(progress);
        },
        onSources(sourceData) {
          currentRetrievalQuery = sourceData.retrieval_query || currentRetrievalQuery;
          currentAnswerQuestion = sourceData.answer_question || currentAnswerQuestion;
          stopRerankCountdown();
          currentRetrievedChunks = sourceData.retrieved_chunks || [];
          currentBaselineChunks = sourceData.baseline_chunks || [];
          currentOmittedChunks = sourceData.omitted_chunks || [];
          currentBudgetWarnings = sourceData.chunk_budget_warnings || [];
          currentTokenBudget = sourceData.token_budget || null;
          currentConversationSummary = sourceData.conversation_summary || "";
          currentAnswerSources = sourceData.sources || chunksToSources(currentRetrievedChunks);
          renderSources(currentAnswerSources, currentRetrievedChunks, streamedAnswerText);
          statusEl.textContent = payload.use_sources && payload.retrieval.top_k > 0
            ? `Nalezeno ${currentRetrievedChunks.length} chunků, odpovídám...`
            : "Odpovídám...";
        },
        onReasoning(delta) {
          currentReasoning += delta;
          renderReasoning(currentReasoning, { streaming: true });
        },
        onToken(token) {
          if (!streamedAnswerText) {
            collapseReasoning();
          }
          streamedAnswerText += token;
          renderAnswer(streamedAnswerText);
        },
        onDone(doneData) {
          currentRetrievalQuery = doneData.retrieval_query || currentRetrievalQuery;
          currentAnswerQuestion = doneData.answer_question || currentAnswerQuestion;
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
          currentAnswerSources = doneData.sources || currentAnswerSources;
          currentRetrievedChunks = doneData.retrieved_chunks || currentRetrievedChunks;
          currentBaselineChunks = doneData.baseline_chunks || currentBaselineChunks;
          currentOmittedChunks = doneData.omitted_chunks || currentOmittedChunks;
          currentBudgetWarnings = doneData.chunk_budget_warnings || currentBudgetWarnings;
          currentTokenBudget = doneData.token_budget || currentTokenBudget;
          currentConversationSummary = doneData.conversation_summary || currentConversationSummary;
          currentReasoning = doneData.reasoning || currentReasoning;
          renderReasoning(currentReasoning);
          renderSources(currentAnswerSources, currentRetrievedChunks, streamedAnswerText);
        },
      }, { signal: controller.signal, turnId });
      streamedAnswerText = data.answer || streamedAnswerText;
      renderAnswer(streamedAnswerText);
      currentAnswerSources = data.sources || currentAnswerSources;
      currentRetrievedChunks = data.retrieved_chunks || currentRetrievedChunks;
      currentRetrievalQuery = data.retrieval_query || currentRetrievalQuery;
      currentAnswerQuestion = data.answer_question || currentAnswerQuestion;
      currentBaselineChunks = data.baseline_chunks || currentBaselineChunks;
      currentOmittedChunks = data.omitted_chunks || currentOmittedChunks;
      currentBudgetWarnings = data.chunk_budget_warnings || currentBudgetWarnings;
      currentTokenBudget = data.token_budget || currentTokenBudget;
      currentConversationSummary = data.conversation_summary || currentConversationSummary;
      currentReasoning = data.reasoning || currentReasoning;
      renderReasoning(currentReasoning);
      completeMainSources(currentAnswerSources, currentRetrievedChunks, streamedAnswerText);
      currentAnswerContinuation = {
        title: shortenText(askedQuestion, 64),
        question: askedQuestion,
        answer: data.answer || streamedAnswerText,
        settings: settingsSnapshot,
        requestSettings: sanitizeHistorySettings({ ...payload, ...promptsUsed }),
        retrievalInfo: {
          original_question: data.original_question || askedQuestion,
          retrieval_query: currentRetrievalQuery,
          retrieval_query_was_rewritten: data.retrieval_query_was_rewritten === true,
          retrieval_query_rewrite_attempted: data.retrieval_query_rewrite_attempted === true,
          retrieval_query_rewrite_skip_reason: data.retrieval_query_rewrite_skip_reason ?? null,
        },
        sources: data.sources || currentAnswerSources,
        retrievedChunks: data.retrieved_chunks || currentRetrievedChunks,
        omittedChunks: data.omitted_chunks || [],
        tokenBudget: data.token_budget || null,
        chunkBudgetWarnings: data.chunk_budget_warnings || [],
        reasoning: data.reasoning || currentReasoning,
        modelUsed: data.model || model.value,
        upstreamModel: data.upstream_model || null,
        responseTimeSeconds: data.response_time_seconds ?? null,
      };
      updateAnswerActions();
      currentAnswerHistoryId = saveHistoryEntry({
        question: askedQuestion,
        mode: "chat",
        answer: data.answer || streamedAnswerText,
        sourceCount: data.retrieved_chunks?.length || 0,
        settings: { ...payload, ...promptsUsed },
        query_transform_action_id: activeQueryTransformActionId(),
        retrieved_chunks: data.retrieved_chunks || [],
        omitted_chunks: data.omitted_chunks || [],
        token_budget: data.token_budget || null,
        chunk_budget_warnings: data.chunk_budget_warnings || [],
        conversation_summary: data.conversation_summary || null,
        reasoning: data.reasoning || currentReasoning,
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
    mainSourcesView = abandonedSourcesView(mainSourcesView);
    renderSources(currentAnswerSources, currentRetrievedChunks, streamedAnswerText);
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
    if (activeQueryController === controller) {
      activeQueryController = null;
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
  questionEditRevision += 1;
  managedQuestion = null;
  clearAppliedQueryTransform();
  questionStatus.hidden = true;
});

cancelButton.addEventListener("click", () => {
  cancelButton.disabled = true;
  statusEl.className = "status";
  statusEl.textContent = "Ruším...";
  activeQueryController?.abort();
});

randomQuestionButton.addEventListener("click", async () => {
  randomQuestionButton.disabled = true;
  questionStatus.hidden = false;
  questionStatus.className = "status";
  questionStatus.textContent = "Vybírám náhodnou otázku...";
  const requestedWpId = activeWpId;
  const questionRevisionSnapshot = questionEditRevision;
  try {
    const params = new URLSearchParams({ wp_id: requestedWpId });
    const response = await fetch(`questions/random?${params.toString()}`);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || "Nepodařilo se vybrat náhodnou otázku.");
    }
    if (activeWpId !== requestedWpId || questionEditRevision !== questionRevisionSnapshot) {
      questionStatus.hidden = true;
      questionStatus.textContent = "";
      return;
    }
    question.value = data.question || "";
    questionEditRevision += 1;
    managedQuestion = { wpId: requestedWpId, value: question.value };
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
async function loadPredefinedQuestions(
  wpId = wpSelect.value || "",
  {
    previousWpId = "",
    initializeQuestion = false,
    questionSnapshot = question.value,
    questionRevisionSnapshot = questionEditRevision,
    managedQuestionSnapshot = managedQuestion?.value === question.value,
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

  if (renderRevision !== predefinedQuestionsRenderRevision || activeWpId !== wpId) {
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

  const questionUnchanged = questionEditRevision === questionRevisionSnapshot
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
    managedQuestion = { wpId, value: question.value };
    clearAppliedQueryTransform();
  }
  renderWelcomeState(wpId, destination.error ? [] : destination.questions);
}

const WELCOME_EXAMPLE_COUNT = 3;

function dismissWelcome() {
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
  questionEditRevision += 1;
  managedQuestion = { wpId: activeWpId, value: question.value };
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
  questionEditRevision += 1;
  managedQuestion = { wpId: activeWpId, value: question.value };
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
  if (conversationSettingsActive) {
    flushActiveConversationSettingsPersist();
  }
  renderProviderApiKeyFields();
  populateCustomProviderFields();
  // Scope the Settings editors to the active WP on open; the user can switch.
  syncSettingsWp(activeWpId);
  settingsDialogPreviousSnapshot = conversationSettingsActive ? captureSettingsSnapshot() : null;
  settingsDialogOwnerPromptSnapshot = settingsDialogPreviousSnapshot;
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
  } else if (promptEditMode) {
    setPromptEditMode(false);
  }
  // If the user edited a different WP in Settings, restore the shared editor to the
  // main page's active WP so the main page (which shares the prompt editor state)
  // is left consistent with its own #wpSelect.
  if (settingsWpId && settingsWpId !== activeWpId) {
    settingsWpId = activeWpId;
    if (conversationSettingsActive && settingsDialogPreviousSnapshot) {
      restorePromptSettings(settingsDialogOwnerPromptSnapshot || settingsDialogPreviousSnapshot);
    } else if (presetWpId(getPromptPresetById(activePromptPresetId)) !== activeWpId) {
      applyPromptPresetById(defaultPromptPresetId(activeWpId));
    } else {
      renderPromptPresets(activePromptPresetId);
    }
  }
  syncSettingsDialogEditToOwners();
  settingsDialogPreviousSnapshot = null;
  settingsDialogOwnerPromptSnapshot = null;
});
settingsDialog.addEventListener("input", scheduleSettingsDialogSync);
settingsDialog.addEventListener("change", () => queueMicrotask(flushSettingsDialogEdits));

historyButton.addEventListener("click", () => {
  syncedSharedIds.clear();
  renderAuthorName();
  historyFilters.wp = activeWpId;
  setHistoryFiltersOpen(false);
  setHistoryTab("mine");
  historyDialog.showModal();
});
// On a narrow screen the list and the detail are two screens and the filters
// fold away behind one button; on a wide one the CSS ignores both states.
function showHistoryPane(pane) {
  historyDialog.dataset.pane = pane === "detail" ? "detail" : "list";
  if (pane === "detail") {
    historyDetail.scrollTop = 0;
  }
}

function setHistoryFiltersOpen(open) {
  historyDialog.dataset.filters = open ? "open" : "";
  historyFiltersToggle?.setAttribute("aria-expanded", open ? "true" : "false");
}

historyFiltersToggle?.addEventListener("click", () => {
  setHistoryFiltersOpen(historyDialog.dataset.filters !== "open");
});
historyBackButton?.addEventListener("click", () => {
  showHistoryPane("list");
  historyList.querySelector(".history-item.active")?.scrollIntoView({ block: "nearest" });
});
closeHistoryButton.addEventListener("click", () => {
  historyDialog.close();
});
historyDialog.addEventListener("close", clearSharedItemLinkFromUrl);
// Notes and share state may have changed in the dialog.
historyDialog.addEventListener("close", () => renderAnswerShare());
historyDialog.addEventListener("click", (event) => {
  if (event.target === historyDialog) {
    historyDialog.close();
  }
});
for (const [element, field] of [
  [historyFilterWp, "wp"],
  [historyFilterAuthor, "author"],
  [historyFilterPrompt, "prompt"],
  [historyFilterModel, "model"],
  [historyFilterPeriod, "period"],
  [historyFilterGroup, "groupBy"],
]) {
  element?.addEventListener("change", () => {
    historyFilters[field] = element.value;
    rerenderHistoryTab();
  });
}
historyFilterText?.addEventListener("input", () => {
  historyFilters.text = historyFilterText.value;
  rerenderHistoryTab();
});
historyTabMine.addEventListener("click", () => setHistoryTab("mine"));
historyTabShared.addEventListener("click", () => setHistoryTab("shared"));
historyAuthorName.addEventListener("click", () => {
  const input = window.prompt("Jméno pro sdílení:", getAuthorName());
  if (input !== null) {
    setAuthorName(input);
    renderAuthorName();
  }
});
historyBatchToggle?.addEventListener("click", () => {
  setHistoryBatchMode(!historyBatchMode);
});
shareSelectedListedButton?.addEventListener("click", () => shareSelectedEntries("listed"));
shareSelectedLinkButton?.addEventListener("click", () => shareSelectedEntries("link"));
historySelectShownButton?.addEventListener("click", () => {
  const shownIds = applyHistoryFilters(getHistoryEntries()).filtered.map((entry) => entry.id);
  const allSelected = shownIds.length > 0 && shownIds.every((id) => selectedShareIds.has(id));
  for (const id of shownIds) {
    if (allSelected) {
      selectedShareIds.delete(id);
    } else {
      selectedShareIds.add(id);
    }
  }
  renderHistory();
});
deleteSelectedButton?.addEventListener("click", () => {
  const history = getHistoryEntries();
  const selected = history.filter((entry) => selectedShareIds.has(entry.id));
  if (!selected.length) {
    return;
  }
  const sharedCount = selected.filter((entry) => entry.shared_id).length;
  const warning = sharedCount ? `\n\n${sharedCount} z nich je sdílených; ty zůstanou sdílené, dokud nezrušíš sdílení.` : "";
  if (!window.confirm(`Smazat ${selected.length} vybraných položek z historie?${warning}`)) {
    return;
  }
  saveHistoryEntriesSafely(history.filter((entry) => !selectedShareIds.has(entry.id)));
  selectedShareIds.clear();
  renderHistory();
});

modeSingleButton?.addEventListener("click", () => {
  setAppMode(APP_MODE_SINGLE);
});
modeConversationButton?.addEventListener("click", () => {
  setAppMode(APP_MODE_CONVERSATION);
});
newConversationButton.addEventListener("click", () => {
  createConversation();
  if (conversationSettingsActive) {
    applyConversationSettings(ensureSelectedConversation());
  }
  renderConversationWorkspace();
  conversationQuestion.focus();
});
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
conversationSourcesLatest?.addEventListener("click", () => {
  selectConversationAssistantTurn(null);
});
conversationSourcesCollapse?.addEventListener("click", () => setConversationSourcesCollapsed(true, { focus: true }));
conversationSourcesReopen?.addEventListener("click", () => setConversationSourcesCollapsed(false, { focus: true }));
conversationTurnRail?.addEventListener("click", (event) => {
  const mark = event.target.closest("[data-conversation-assistant-index]");
  if (!mark) {
    return;
  }
  const target = conversationTurnTarget(mark.dataset);
  if (!target) {
    return;
  }
  selectConversationAssistantTurn(target.assistantIndex);
  conversationMessageList
    ?.querySelector(`.conversation-message[data-message-index="${target.scrollIndex}"]`)
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
});

conversationSettingsPopover?.addEventListener("input", handleConversationControlEvent);
conversationSettingsPopover?.addEventListener("change", handleConversationControlEvent);
// Placeholder controls update the global placeholderSelections via their own
// listeners; this delegated listener persists the result after they run.
convPlaceholderControls?.addEventListener("input", scheduleActiveConversationSettingsPersist);
convPlaceholderControls?.addEventListener("change", () => flushActiveConversationSettingsPersist({ force: true }));
conversationForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  await submitConversationTurn();
});
conversationCancelButton?.addEventListener("click", () => {
  conversationCancelButton.disabled = true;
  activeConversationController?.abort();
});
conversationRewriteQuery?.addEventListener("change", () => {
  const conversation = ensureSelectedConversation();
  updateConversation({
    ...conversation,
    rewrite_query_for_retrieval: conversationRewriteQuery.checked,
    updatedAt: new Date().toISOString(),
  });
  renderConversationWorkspace();
});
exportLegacyHistoryButton?.addEventListener("click", exportLegacyHistory);
deleteLegacyHistoryButton?.addEventListener("click", deleteLegacyHistory);
document.addEventListener("click", pulseSourceCardFromCitation);
document.addEventListener("click", toggleCitationHighlightFromSource);
question.addEventListener("keydown", (event) => maybeSubmitOnCommandEnter(event, form));
conversationQuestion.addEventListener("keydown", (event) => maybeSubmitOnCommandEnter(event, conversationForm));
conversationQuestion.addEventListener("input", () => autoGrowTextarea(conversationQuestion));
if (conversationSubmitShortcut) {
  conversationSubmitShortcut.textContent = isMacPlatform() ? "\u2318" : "Ctrl";
}

// Deletes only what the filter shows, so other WPs' history survives.
clearHistoryButton.addEventListener("click", () => {
  const history = getHistoryEntries();
  const shownIds = new Set(applyHistoryFilters(history).filtered.map((entry) => entry.id));
  if (!shownIds.size || !window.confirm(`Smazat ${shownIds.size} zobrazených položek historie?`)) {
    return;
  }
  saveHistoryEntriesSafely(history.filter((entry) => !shownIds.has(entry.id)));
  selectedHistoryId = null;
  renderHistory();
});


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

// Editing the prompt text can change which {tokens} are used, so re-render the
// main-page controls (resetting values to the resolved defaults) and refresh the
// unknown-variable warning.
systemPrompt.addEventListener("input", () => {
  renderPlaceholderControls();
  updatePromptTemplateWarning();
  syncCollectionWithPrompt();
});
userPromptTemplate.addEventListener("input", () => {
  renderPlaceholderControls();
  updatePromptTemplateWarning();
  syncCollectionWithPrompt();
});
wpSelect.addEventListener("change", async () => {
  const nextWpId = wpSelect.value;
  if (!(await resolvePendingPromptEdits())) {
    wpSelect.value = activeWpId;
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
activePromptPreset.addEventListener("change", () => switchPromptPreset(activePromptPreset.value));
promptPreset.addEventListener("change", () => switchPromptPreset(promptPreset.value));
newPromptButton.addEventListener("click", openNewPromptDialog);
newPromptForm.addEventListener("submit", submitNewPromptDialog);
cancelNewPromptButton.addEventListener("click", () => {
  newPromptDialog.hidden = true;
});
editPromptButton.addEventListener("click", startPromptEdit);
savePromptButton.addEventListener("click", () => runPromptAction(savePromptButton, saveSelectedPrompt));
sharePromptButton.addEventListener("click", () => runPromptAction(sharePromptButton, toggleSelectedPromptSharing));
deletePromptButton.addEventListener("click", async () => {
  deletePromptButton.disabled = true;
  try {
    await deleteSelectedPromptPreset();
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
  } finally {
    updateDeletePromptButtonState(promptPreset.value);
  }
});

themeToggle.addEventListener("click", () => {
  const nextTheme = document.body.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(nextTheme);
  localStorage.setItem("theme", nextTheme);
});
llmProvider.addEventListener("change", () => {
  const providerId = normalizeProviderId(llmProvider.value);
  llmSettingsState.selected_provider = providerId;
  loadProviderValues(providerId, { preferStored: true });
  // Start from the model remembered for the new provider, else its default;
  // never the previous provider's model.
  refreshModelOptions(appSettings, {
    currentModel: rememberedModelForProvider(selectedProviderConfig(appSettings)),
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
  refreshModelOptions(appSettings);
});
providerApiKeyList.addEventListener("click", (event) => {
  const toggleButton = event.target.closest("[data-toggle-secret]");
  if (toggleButton) {
    toggleSecretField(toggleButton);
    return;
  }
  const clearButton = event.target.closest("[data-clear-provider-api-key]");
  if (clearButton) {
    clearProviderApiKey(clearButton.dataset.clearProviderApiKey);
    renderProviderApiKeyFields();
    refreshModelOptions(appSettings);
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
  if (!input.value.trim()) {
    clearProviderApiKey(providerId);
    renderProviderApiKeyFields();
    refreshModelOptions(appSettings);
    return;
  }
  saveProviderApiKey(providerId, input.value);
  input.placeholder = "Klíč je uložený v tomto prohlížeči";
  renderProviderApiKeyFields();
  refreshModelOptions(appSettings);
});
refreshModelsButton.addEventListener("click", refreshProviderModels);
showAllCuratedModels.addEventListener("change", () => refreshModelOptions(appSettings));
customModel.addEventListener("input", () => {
  persistLlmSettings();
  updateContextWindowForSelectedModel();
});
model.addEventListener("change", () => {
  updateCustomModelVisibility(customModelAllowed());
  refreshModelOptions(appSettings);
  persistLlmSettings();
  updateContextWindowForSelectedModel();
  if (model.value === CUSTOM_MODEL_VALUE) {
    customModel.focus();
  }
});
llmUnlockPassword.addEventListener("input", () => {
  llmModelsUnlocked = accountIsAdmin();
  setUnlockStatus("");
  persistLlmSettings();
  refreshModelOptions(appSettings);
  updatePromptActionButtonStates(promptPreset.value);
});
customProviderName.addEventListener("input", () => {
  persistLlmSettings();
  populateProviderOptions(getLlmProviders(appSettings), llmProvider.value);
});
customProviderBaseUrl.addEventListener("input", () => {
  persistLlmSettings();
  loadProviderValues(llmProvider.value, { preferStored: true });
  populateCollections(retrievalCollection.value);
});
saveCustomProviderApiKeyButton.addEventListener("click", () => {
  if (!customProviderApiKey.value.trim()) {
    clearProviderApiKey(CUSTOM_PROVIDER_ID);
    populateCustomProviderFields();
    refreshModelOptions(appSettings);
    return;
  }
  saveProviderApiKey(CUSTOM_PROVIDER_ID, customProviderApiKey.value);
  customProviderApiKey.placeholder = "Klíč je uložený v tomto prohlížeči";
  refreshModelOptions(appSettings);
});
clearCustomProviderApiKeyButton.addEventListener("click", () => {
  clearProviderApiKey(CUSTOM_PROVIDER_ID);
  populateCustomProviderFields();
  refreshModelOptions(appSettings);
});
customProviderDefaultModel.addEventListener("input", () => {
  persistLlmSettings();
  refreshModelOptions(appSettings);
});
customProviderModels.addEventListener("input", () => {
  persistLlmSettings();
  refreshModelOptions(appSettings);
});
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

function buildRequestPayload(overrides = {}) {
  const activePrompt = activePromptPresetMetadata();
  const payload = {
    question: question.value,
    // wp_id / prompt_preset_id / prompt_preset_name are carried for the saved
    // history entry's labels (rendered client-side); the server ignores them and
    // resolves prompts/collections from system_prompt + retrieval.
    wp_id: activeWpId,
    prompt_preset_id: activePrompt.id,
    prompt_preset_name: activePrompt.name,
    // Generic placeholder values + the FULLY RESOLVED effective defs (inline ->
    // browser-local global -> shared overlay) so the server substitutes exactly
    // what the user configured, including browser-local globals it cannot see.
    selections: { ...placeholderSelections },
    placeholder_defs: effectivePlaceholderDefsForRequest(),
    system_prompt: promptOverride(systemPrompt.value, appSettings.prompt_defaults?.system_prompt),
    user_prompt_template: promptOverride(userPromptTemplate.value, appSettings.prompt_defaults?.user_prompt_template),
    conversation_history: [],
    ...currentTokenBudgetSettings(),
    model: selectedModelValue(),
    llm_provider: llmProvider.value,
    llm_base_url: nullableString(selectedProviderBaseUrl()),
    llm_api_key: nullableString(selectedProviderApiKey()),
    reasoning_effort: nullableString(reasoningEffort?.value),
    admin_password: llmModelsUnlocked ? nullableString(llmUnlockPassword.value) : null,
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
    wp_id: activeWpId,
    prompt_preset_id: activePrompt.id,
    prompt_preset_name: activePrompt.name,
    retrieval: currentRetrievalPayload(),
    ...activeQueryTransformPayload({ includeAnswerFlag: false }),
    ...overrides,
  };
}

function loadLlmSettings() {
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

function customProviderSettings() {
  return (llmSettingsState.provider_settings || {})[CUSTOM_PROVIDER_ID] || {};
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

function getLlmProviders(settings = appSettings) {
  const configuredProviders = Array.isArray(settings.llm_providers) ? settings.llm_providers : [];
  const providers = configuredProviders.filter((provider) => provider?.id !== CUSTOM_PROVIDER_ID);
  return customProviderConfigured() ? [...providers, customProviderConfig()] : providers;
}

function configuredEnvProviders(settings = appSettings) {
  return (Array.isArray(settings.llm_providers) ? settings.llm_providers : []).filter(
    (provider) => provider?.id !== CUSTOM_PROVIDER_ID,
  );
}

function renderProviderApiKeyFields() {
  const providers = configuredEnvProviders(appSettings);
  providerApiKeyList.innerHTML = providers
    .map((provider) => {
      const savedKey = selectedProviderApiKey(provider.id);
      const placeholder = savedKey ? "Klíč je uložený v tomto prohlížeči" : provider.api_key_label || "API key";
      const providerLabel = provider.label || provider.id || "vybraného poskytovatele";
      const publicModels = providerPublicModels(provider, appSettings);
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
          <span class="field-note">${escapeHtml(policyNote)}</span>
        </label>
      `;
    })
    .join("");
}

function populateCustomProviderFields() {
  const settings = customProviderSettings();
  customProviderName.value = String(settings.label || "").trim();
  customProviderBaseUrl.value = String(settings.base_url || "").trim();
  customProviderDefaultModel.value = String(settings.default_model || "").trim();
  customProviderModels.value = String(settings.models || "").trim();
  customProviderApiKey.value = selectedProviderApiKey(CUSTOM_PROVIDER_ID);
  customProviderApiKey.placeholder = selectedProviderApiKey(CUSTOM_PROVIDER_ID)
    ? "Klíč je uložený v tomto prohlížeči"
    : "Uložit klíč pro vlastního providera";
}

function persistLlmSettings() {
  const providerId = normalizeProviderId(llmProvider.value);
  const providerSettings = { ...(llmSettingsState.provider_settings || {}) };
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
  llmSettingsState = {
    // On a provider-restricted WP the select may hold an auto-picked provider;
    // keep the user's saved choice (an explicit change updates it first).
    selected_provider: activeWpAllowedProviders() ? llmSettingsState.selected_provider || providerId : providerId,
    provider_settings: providerSettings,
    admin_password: llmUnlockPassword.value,
  };
  // Quota-safe: a full localStorage must NOT throw here. This runs inside the
  // admin-unlock try/catch, where a raw setItem throw would be misreported as a
  // failed login. Returns whether the settings were actually persisted.
  return trySetLocalStorageJson(LLM_SETTINGS_STORAGE_KEY, {
    selected_provider: llmSettingsState.selected_provider,
    provider_settings: llmSettingsState.provider_settings,
    admin_password: llmSettingsState.admin_password,
  });
}

function saveProviderApiKey(providerId, apiKey) {
  const normalizedProviderId = normalizeProviderId(providerId);
  const nextApiKey = String(apiKey || "").trim();
  if (!normalizedProviderId || !nextApiKey) {
    return;
  }
  const providerSettings = { ...(llmSettingsState.provider_settings || {}) };
  providerSettings[normalizedProviderId] = {
    ...(providerSettings[normalizedProviderId] || {}),
    api_key: nextApiKey,
    api_key_saved: true,
  };
  llmSettingsState = {
    ...llmSettingsState,
    provider_settings: providerSettings,
  };
  // Quota-safe like persistLlmSettings: with a full localStorage the key is
  // kept for this page only.
  trySetLocalStorageJson(LLM_SETTINGS_STORAGE_KEY, {
    selected_provider: llmSettingsState.selected_provider,
    provider_settings: llmSettingsState.provider_settings,
    admin_password: llmSettingsState.admin_password,
  });
}

function clearProviderApiKey(providerId) {
  const normalizedProviderId = normalizeProviderId(providerId);
  if (!normalizedProviderId) {
    return;
  }
  const providerSettings = { ...(llmSettingsState.provider_settings || {}) };
  providerSettings[normalizedProviderId] = {
    ...(providerSettings[normalizedProviderId] || {}),
  };
  delete providerSettings[normalizedProviderId].api_key;
  delete providerSettings[normalizedProviderId].api_key_saved;
  llmSettingsState = {
    ...llmSettingsState,
    provider_settings: providerSettings,
  };
  // Quota-safe like persistLlmSettings: with a full localStorage the key is
  // kept for this page only.
  trySetLocalStorageJson(LLM_SETTINGS_STORAGE_KEY, {
    selected_provider: llmSettingsState.selected_provider,
    provider_settings: llmSettingsState.provider_settings,
    admin_password: llmSettingsState.admin_password,
  });
}

function selectedProviderSettings(providerId = llmProvider.value) {
  return (llmSettingsState.provider_settings || {})[normalizeProviderId(providerId)] || {};
}

function selectedProviderApiKey(providerId = llmProvider.value) {
  const settings = selectedProviderSettings(providerId);
  return settings.api_key_saved === true ? String(settings.api_key || "").trim() : "";
}

function selectedProviderBaseUrl(providerId = llmProvider.value) {
  const normalizedProviderId = normalizeProviderId(providerId);
  if (normalizedProviderId === CUSTOM_PROVIDER_ID) {
    return String(customProviderSettings().base_url || "").trim();
  }
  const provider = getLlmProviders(appSettings).find((item) => item.id === normalizedProviderId);
  return provider?.base_url || "";
}

function splitModelList(value) {
  return String(value || "")
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function customModelAllowed(provider = selectedProviderConfig()) {
  return Boolean(provider?.id === CUSTOM_PROVIDER_ID || llmModelsUnlocked || selectedProviderApiKey(provider?.id).trim());
}

function cssEscape(value) {
  if (window.CSS?.escape) {
    return window.CSS.escape(String(value || ""));
  }
  return String(value || "").replace(/["\\]/g, "\\$&");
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

async function verifyUnlockPassword({ silent = false } = {}) {
  const password = llmUnlockPassword.value.trim();
  if (!password) {
    llmModelsUnlocked = accountIsAdmin();
    refreshModelOptions(appSettings);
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
    llmModelsUnlocked = true;
    // Unlock already succeeded server-side; persisting is best-effort, so a full
    // localStorage must not turn a valid login into a failure.
    const persisted = persistLlmSettings();
    refreshModelOptions(appSettings);
    if (conversationSettingsActive) {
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
    llmModelsUnlocked = accountIsAdmin();
    refreshModelOptions(appSettings);
    if (conversationSettingsActive) {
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
    unlockModelsButton.disabled = false;
  }
}

function logoutAdminAccess() {
  llmModelsUnlocked = accountIsAdmin();
  llmUnlockPassword.value = "";
  persistLlmSettings();
  refreshModelOptions(appSettings);
  renderPromptPresets();
  renderPlaceholderControls();
  renderQueryTransformSettings();
  const message = accountIsAdmin()
    ? "Sdílené heslo bylo zapomenuto. Admin účet má přístup dál."
    : "Admin přístup byl odhlášen.";
  setUnlockStatus(message, "success");
  statusEl.className = "status";
  statusEl.textContent = message;
  if (conversationSettingsActive) {
    syncConversationControlsFromMain({ refreshOptions: true });
    persistActiveConversationSettings();
  }
}

function setUnlockStatus(message, variant = "") {
  if (!unlockModelsStatus) {
    return;
  }
  unlockModelsStatus.textContent = message;
  unlockModelsStatus.classList.toggle("success", variant === "success");
  unlockModelsStatus.classList.toggle("error", variant === "error");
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
    refreshModelOptions(appSettings);
    if (Array.isArray(data.wps)) {
      // Live mSearch collections came back too; refresh the selector in place,
      // keeping the current collection selected when it still exists.
      appSettings.wps = data.wps;
      populateCollections(retrievalCollection.value);
    }
    if (previousModel && Array.from(model.options).some((option) => option.value === previousModel)) {
      model.value = previousModel;
      updateContextWindowForSelectedModel();
    }
    renderProviderApiKeyFields();
    if (conversationSettingsActive) {
      syncSettingsDialogEditToOwners();
      syncConversationControlsFromMain({ refreshOptions: true });
    }
    const provider = selectedProviderConfig(appSettings);
    const modelCount = Array.isArray(provider?.model_presets) ? provider.model_presets.length : 0;
    const collectionCount = getWpConfig(activeWpId)?.collections?.length ?? 0;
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

function logLlmModelRefresh(trigger, settings) {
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
  appSettings = {
    ...appSettings,
    llm_provider: data.llm_provider ?? appSettings.llm_provider,
    llm_base_url: data.llm_base_url ?? appSettings.llm_base_url,
    llm_model: data.llm_model ?? appSettings.llm_model,
    llm_providers: Array.isArray(data.llm_providers) ? data.llm_providers : appSettings.llm_providers,
    model_presets: Array.isArray(data.model_presets) ? data.model_presets : appSettings.model_presets,
    all_model_presets: Array.isArray(data.all_model_presets) ? data.all_model_presets : appSettings.all_model_presets,
    llm_policy: data.llm_policy && typeof data.llm_policy === "object" ? data.llm_policy : appSettings.llm_policy,
  };
  setModelDisplayNames(appSettings.llm_providers);
  const providers = getLlmProviders(appSettings);
  const selectedProvider = providers.some((provider) => provider.id === normalizeProviderId(preferredProvider))
    ? normalizeProviderId(preferredProvider)
    : normalizeProviderId(appSettings.llm_provider || providers[0]?.id || "");
  populateProviderOptions(providers, selectedProvider);
  // The active WP may hide the preferred provider; load what the select shows.
  loadProviderValues(llmProvider.value, { preferStored: true });
}

async function streamChat(payload) {
  return streamChatWithHandlers(payload, {
    onSources(data) {
      currentRetrievedChunks = data.retrieved_chunks || [];
      currentOmittedChunks = data.omitted_chunks || [];
      currentBudgetWarnings = data.chunk_budget_warnings || [];
      currentTokenBudget = data.token_budget || null;
      currentConversationSummary = data.conversation_summary || "";
      currentAnswerSources = data.sources || chunksToSources(currentRetrievedChunks);
      renderSources(currentAnswerSources, currentRetrievedChunks, streamedAnswerText);
      statusEl.textContent = `Nalezeno ${currentRetrievedChunks.length} chunků, odpovídám...`;
    },
    onToken(token) {
      streamedAnswerText += token;
      renderAnswer(streamedAnswerText);
    },
  });
}

function populateTokenBudgetFields(settings = appSettings) {
  const defaults = settings.token_budget_defaults || {};
  const stored = loadTokenBudgetSettings();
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
  try {
    localStorage.removeItem(TOKEN_BUDGET_STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing stored to drop.
  }
  populateTokenBudgetFields();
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

function persistTokenBudgetSettings() {
  localStorage.setItem(TOKEN_BUDGET_STORAGE_KEY, JSON.stringify(currentTokenBudgetSettings()));
}

function currentTokenBudgetSettings() {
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

function defaultContextWindowTokens(settings = appSettings) {
  return settings.token_budget_defaults?.context_window_tokens ?? 32768;
}

function selectedModelContextWindow(modelName = selectedModelValue(), provider = selectedProviderConfig()) {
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

function formatTokenCount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toLocaleString("cs-CZ") : "";
}

function setContextWindowTokensValue(value) {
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

function updateContextWindowForSelectedModel({ force = false, persist = false } = {}) {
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

// Reasoning support is server-declared data, per provider — the instance config
// plus whatever the provider's own catalogue publishes — not something the
// client knows how to guess. A model that declares nothing gets no control at
// all and no reasoning parameter is sent, which is the old behaviour.
const REASONING_DEFAULT_VALUE = "";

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

function refreshReasoningEffortOptions() {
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

// Some models reason whether or not they are asked to. Showing the trace beats
// discarding it silently, but it is not part of the answer, so it stays folded.
//
// While it streams it is the exception: a reasoning model writes its whole
// trace before its first answer token, so for those seconds the trace is the
// only thing happening and the panel is worth having open. `collapseReasoning`
// folds it again as soon as the answer starts. While it streams the reader may
// fold it or scroll back up, and later deltas leave both alone.
function renderReasoning(text, { streaming = false } = {}) {
  if (!reasoningPanel || !reasoningText) {
    return;
  }
  const trimmed = String(text || "").trim();
  reasoningPanel.hidden = !trimmed;
  if (streaming) {
    updateStreamingReasoning(reasoningPanel, reasoningText, trimmed);
  } else {
    reasoningText.textContent = trimmed;
  }
}

function collapseReasoning() {
  if (reasoningPanel) {
    reasoningPanel.open = false;
  }
}

function updateModelContextWindowNote() {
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

async function chatRequest(payload, handlers = {}, { signal, turnId = null } = {}) {
  if (providerSupportsStreaming(payload.llm_provider)) {
    return streamChatWithHandlers(payload, handlers, { signal, turnId });
  }
  const data = await fetchChat(payload, { signal, turnId });
  handlers.onSources?.(data);
  if (data.answer) {
    handlers.onToken?.(data.answer, data);
  }
  handlers.onDone?.(data);
  return data;
}

async function fetchChat(payload, { signal, turnId = null } = {}) {
  const response = await fetch("chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
    analyticsTurnId: turnId,
  });
  const data = await safeJson(response);
  if (!response.ok) {
    throw new Error(formatErrorDetail(data.detail || "Request failed"));
  }
  return data;
}

async function streamRetrieveWithHandlers(payload, handlers = {}, { signal, turnId = null } = {}) {
  const response = await fetch("retrieve/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
    analyticsTurnId: turnId,
  });
  if (!response.ok) {
    const data = await safeJson(response);
    throw new Error(formatErrorDetail(data.detail || "Request failed"));
  }
  if (!response.body) {
    throw new Error("Streaming is not supported by this browser.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let donePayload = null;

  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
    }
    let separatorIndex = buffer.indexOf("\n\n");
    while (separatorIndex !== -1) {
      const rawEvent = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      const event = parseSseEvent(rawEvent);
      if (event.event === "status") {
        handlers.onStatus?.(event.data);
      } else if (event.event === "preliminary_sources") {
        handlers.onPreliminarySources?.(event.data);
      } else if (event.event === "rerank_progress") {
        handlers.onRerankProgress?.(event.data);
      } else if (event.event === "sources") {
        handlers.onSources?.(event.data);
      } else if (event.event === "done") {
        donePayload = event.data;
        handlers.onDone?.(donePayload);
      } else if (event.event === "error") {
        throw requestError(event.data.detail, "Streaming retrieve failed");
      }
      separatorIndex = buffer.indexOf("\n\n");
    }
    if (done) {
      break;
    }
  }

  if (!donePayload) {
    throw new Error("Streaming finished without retrieval results.");
  }
  return donePayload;
}

function providerSupportsStreaming(providerId = null) {
  const provider = getLlmProviders(appSettings).find(
    (item) => item.id === normalizeProviderId(providerId || llmProvider.value || appSettings.llm_provider || ""),
  );
  return provider?.supports_streaming !== false;
}

async function streamChatWithHandlers(payload, handlers = {}, { signal, turnId = null } = {}) {
  const response = await fetch("chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
    analyticsTurnId: turnId,
  });
  if (!response.ok) {
    const data = await safeJson(response);
    throw new Error(formatErrorDetail(data.detail || "Request failed"));
  }
  if (!response.body) {
    throw new Error("Streaming is not supported by this browser.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let donePayload = null;
  let firstOutputPainted = false;

  const yieldAfterFirstOutput = async () => {
    if (firstOutputPainted) {
      return;
    }
    firstOutputPainted = true;
    // If the gateway flushes several SSE events together, let the browser paint
    // the first reasoning/answer update before the final event is processed.
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
    }
    let separatorIndex = buffer.indexOf("\n\n");
    while (separatorIndex !== -1) {
      const rawEvent = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      const event = parseSseEvent(rawEvent);
      if (event.event === "status") {
        handlers.onStatus?.(event.data);
      } else if (event.event === "preliminary_sources") {
        handlers.onPreliminarySources?.(event.data);
      } else if (event.event === "rerank_progress") {
        handlers.onRerankProgress?.(event.data);
      } else if (event.event === "sources") {
        handlers.onSources?.(event.data);
      } else if (event.event === "reasoning") {
        handlers.onReasoning?.(event.data.text || "", event.data);
        await yieldAfterFirstOutput();
      } else if (event.event === "token") {
        handlers.onToken?.(event.data.text || "", event.data);
        await yieldAfterFirstOutput();
      } else if (event.event === "done") {
        donePayload = event.data;
        handlers.onDone?.(donePayload);
      } else if (event.event === "error") {
        throw requestError(event.data.detail, "Streaming failed");
      }
      separatorIndex = buffer.indexOf("\n\n");
    }
    if (done) {
      break;
    }
  }

  if (!donePayload) {
    throw new Error("Streaming finished without a final response.");
  }
  return donePayload;
}

function parseSseEvent(rawEvent) {
  const lines = rawEvent.split(/\r?\n/);
  let eventName = "message";
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  const dataText = dataLines.join("\n");
  let data = {};
  if (dataText) {
    try {
      data = JSON.parse(dataText);
    } catch {
      data = { text: dataText };
    }
  }
  return { event: eventName, data };
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

// The active WP's provider restriction (allowed_providers) hides every other
// provider, including the custom one, from the select.
function activeWpAllowedProviders() {
  const allowed = getWpConfig(activeWpId)?.allowed_providers;
  return Array.isArray(allowed) ? allowed : null;
}

function populateProviderOptions(providers, currentProvider) {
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
function syncProviderOptionsToWp(preferredProvider = llmSettingsState.selected_provider || llmProvider.value) {
  const before = llmProvider.value;
  populateProviderOptions(getLlmProviders(appSettings), preferredProvider);
  if (llmProvider.value !== before) {
    loadProviderValues(llmProvider.value, { preferStored: true });
    refreshModelOptions(appSettings, {
      currentModel: rememberedModelForProvider(selectedProviderConfig(appSettings)),
    });
    updateContextWindowForSelectedModel();
  }
}

function selectedProviderConfig(settings = appSettings) {
  const providers = getLlmProviders(settings);
  const providerId = normalizeProviderId(llmProvider?.value || settings.llm_provider || "");
  return providers.find((provider) => provider.id === providerId) || providers[0] || null;
}

function providerPublicModels(provider = selectedProviderConfig(), settings = appSettings) {
  if (!provider) {
    return [];
  }
  const providerModels = new Set(Array.isArray(provider?.model_presets) ? provider.model_presets.filter(Boolean) : []);
  const publicModels = Array.isArray(provider?.public_models) ? provider.public_models.filter(Boolean) : [];
  return publicModels.filter((model) => providerModels.has(model));
}

function loadProviderValues(providerId, { preferStored = false } = {}) {
  const provider = getLlmProviders(appSettings).find((item) => item.id === providerId) || null;
  const providerSettings = (llmSettingsState.provider_settings || {})[providerId] || {};
  const baseUrl = preferStored && providerSettings.base_url ? providerSettings.base_url : provider?.base_url || "";
  const customModelValue = providerSettings.custom_model || "";
  llmProvider.value = providerId || provider?.id || "";
  llmBaseUrl.value = baseUrl;
  llmApiKey.value = "";
  customModel.value = customModelValue;
}

function providerLabelForId(providerId) {
  const normalized = normalizeProviderId(providerId);
  const provider = getLlmProviders(appSettings).find((item) => item.id === normalized);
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

function selectedModelValue() {
  return model.value === CUSTOM_MODEL_VALUE ? customModel.value.trim() : model.value;
}

function refreshModelOptions(settings = appSettings, { currentModel: forcedModel = null } = {}) {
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
function rememberedModelForProvider(provider) {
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

// System placeholders are filled by the server and never surfaced as a control.
const SYSTEM_PLACEHOLDERS = new Set(["question", "retrieved_snippets", "current_date"]);

// System placeholders are filled by the server and cannot be edited or deleted.
// Surfaced read-only in the "Proměnné promptu" list for discoverability.
const SYSTEM_PLACEHOLDER_INFO = [
  { name: "question", label: "Otázka uživatele", note: "doplní server z dotazu" },
  { name: "retrieved_snippets", label: "Nalezený kontext", note: "doplní server z nalezených pasáží" },
  { name: "current_date", label: "Aktuální datum", note: "doplní server (datum na serveru)" },
];

// Minimal user template for a new blank prompt: keeps the {question} and
// {retrieved_snippets} system tokens so the draft works without manual setup.
const BLANK_USER_PROMPT_TEMPLATE = "Otázka:\n{question}\n\nNalezený kontext:\n{retrieved_snippets}";

// Merged effective global placeholder defs from /settings (DEFAULT_PLACEHOLDERS
// overlaid by placeholders.json), keyed by name.
function globalPlaceholderDefs() {
  const records = Array.isArray(appSettings.placeholders) ? appSettings.placeholders : [];
  const defs = {};
  for (const record of records) {
    if (record && record.name) {
      defs[String(record.name)] = record;
    }
  }
  return defs;
}

// Browser-local global placeholder defs (name -> def). These sit between the
// selected prompt's inline defs and the shared server overlay in resolution.
function localGlobalPlaceholderDefs() {
  return localPlaceholderDefs && typeof localPlaceholderDefs === "object" ? localPlaceholderDefs : {};
}

// Inline placeholder defs declared on the currently selected prompt; these
// override the global defs wholesale.
function activePromptInlinePlaceholderDefs() {
  const preset = getPromptPresetById(activePromptPresetId);
  const inline = preset && preset.placeholders;
  return inline && typeof inline === "object" && !Array.isArray(inline) ? inline : {};
}

// Resolve the parameter placeholders used by the current prompt text: parse the
// {tokens} from the system + user templates, drop system placeholders, and for
// each remaining token take its def wholesale from the most specific scope:
// inline (selected prompt) -> browser-local global -> shared server overlay
// (DEFAULT_PLACEHOLDERS already merged into appSettings.placeholders). Tokens with
// no def anywhere get no control (they render literally).
function resolveActivePlaceholderDefs() {
  const tokens = new Set([
    ...extractPromptVariables(systemPrompt.value),
    ...extractPromptVariables(userPromptTemplate.value),
  ]);
  const inline = activePromptInlinePlaceholderDefs();
  const local = localGlobalPlaceholderDefs();
  const globals = globalPlaceholderDefs();
  const resolved = {};
  for (const token of tokens) {
    if (SYSTEM_PLACEHOLDERS.has(token)) {
      continue;
    }
    const def = inline[token] || local[token] || globals[token];
    if (def) {
      resolved[token] = def;
    }
  }
  return resolved;
}

// Effective resolved def for a single placeholder name (inline -> local -> shared
// overlay). Used to build the chat request's effective placeholder_defs.
function effectivePlaceholderDef(name) {
  return activePromptInlinePlaceholderDefs()[name]
    || localGlobalPlaceholderDefs()[name]
    || globalPlaceholderDefs()[name]
    || null;
}

// Build the placeholder_defs map sent on a chat request. Carries the FULLY
// RESOLVED effective def (inline -> browser-local global -> shared overlay) for
// each parameter placeholder the prompt uses, not just inline defs. The server is
// stateless about localStorage, so it treats placeholder_defs as the highest
// precedence source; sending effective defs makes it substitute exactly what the
// user configured here (its own overlay + code floor remain a harmless fallback).
function effectivePlaceholderDefsForRequest() {
  const defs = {};
  for (const name of Object.keys(activePlaceholderDefs)) {
    const def = effectivePlaceholderDef(name);
    if (def) {
      defs[name] = def;
    }
  }
  return defs;
}

function placeholderDefaultValue(def) {
  return typeof def?.default === "string" ? def.default : "";
}

// ---------------------------------------------------------------------------
// Placeholder definition editor
//
// Manages placeholder DEFINITIONS (not the per-question selections) at two
// scopes: global (shared server overlay via /placeholders + browser-local in
// localStorage) and inline (on the selected prompt preset). Reuses one dialog
// editor for every scope.
// ---------------------------------------------------------------------------

function loadLocalPlaceholderDefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_PLACEHOLDER_DEFS_STORAGE_KEY) || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {};
    }
    const defs = {};
    for (const [name, def] of Object.entries(raw)) {
      const normalized = normalizePlaceholderDef(name, def);
      if (normalized) {
        defs[normalized.name] = normalized.def;
      }
    }
    return defs;
  } catch {
    return {};
  }
}

function persistLocalPlaceholderDefs() {
  localStorage.setItem(LOCAL_PLACEHOLDER_DEFS_STORAGE_KEY, JSON.stringify(localPlaceholderDefs));
}

// Coerce an arbitrary stored object into a clean {name, def} pair, or null.
function normalizePlaceholderDef(name, def) {
  const slug = slugifyPlaceholderName(name);
  if (!slug || !def || typeof def !== "object") {
    return null;
  }
  const kind = def.kind === "select" ? "select" : "text";
  const options = kind === "select" && Array.isArray(def.options)
    ? def.options
        .map((option) => {
          const optionName = String(option?.name || "").trim();
          if (!optionName) {
            return null;
          }
          return {
            name: optionName,
            label: String(option?.label || optionName).trim(),
            text: String(option?.text || ""),
          };
        })
        .filter(Boolean)
    : [];
  const help = def.help != null && String(def.help).trim() ? String(def.help).trim() : null;
  return {
    name: slug,
    def: {
      label: String(def.label || slug).trim(),
      kind,
      help,
      default: String(def.default || ""),
      options,
    },
  };
}

function slugifyPlaceholderName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

// After any def change (global or inline) re-fetch the merged globals from the
// server, then re-render the lists and the active main-page controls so changes
// show immediately.
async function refreshAfterPlaceholderDefChange() {
  try {
    const response = await fetch(`settings?${ownerQuery()}`);
    if (response.ok) {
      const settings = await response.json();
      appSettings = { ...appSettings, placeholders: settings.placeholders };
    }
  } catch (error) {
    console.warn("Could not refresh settings after placeholder def change", error);
  }
  renderPlaceholderControls();
  renderGlobalPlaceholderDefs();
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
  syncSettingsDialogEditToOwners();
}

// Describe where an effective global def currently comes from, for the list.
function globalPlaceholderDefSource(name) {
  if (Object.prototype.hasOwnProperty.call(localGlobalPlaceholderDefs(), name)) {
    return "local";
  }
  const record = globalSharedPlaceholderRecord(name);
  if (record && (record.mine || record.updated_at)) {
    return "shared";
  }
  return "builtin";
}

function globalSharedPlaceholderRecord(name) {
  return (Array.isArray(appSettings.placeholders) ? appSettings.placeholders : [])
    .find((item) => item && item.name === name && (item.mine || item.updated_at)) || null;
}

function canShareGlobalPlaceholder(name) {
  const slug = slugifyPlaceholderName(name);
  if (!slug) {
    return true;
  }
  const record = globalSharedPlaceholderRecord(slug);
  if (CODE_FLOOR_PLACEHOLDERS.has(slug)) {
    return llmModelsUnlocked;
  }
  if (!record) {
    return true;
  }
  return record.mine || llmModelsUnlocked;
}

function canDeleteGlobalPlaceholder(name, source) {
  if (source === "local") {
    return true;
  }
  if (source !== "shared") {
    return false;
  }
  const record = globalSharedPlaceholderRecord(name);
  return Boolean(record) && (record.mine || llmModelsUnlocked);
}

const PLACEHOLDER_SOURCE_LABELS = {
  local: "lokální (jen tento prohlížeč)",
  shared: "sdílená (server)",
  builtin: "vestavěná",
};

function placeholderDefDetailsHtml(def) {
  const help = def.help ? `<p><strong>Nápověda:</strong> ${escapeHtml(def.help)}</p>` : "";
  const defaultValue = def.default ? escapeHtml(def.default) : "nenastaveno";
  const options = Array.isArray(def.options) && def.options.length
    ? `<ul>${def.options.map((option) => `
        <li><code>${escapeHtml(option.name)}</code> ${escapeHtml(option.label || option.name)}<br><span>${escapeHtml(option.text || "")}</span></li>
      `).join("")}</ul>`
    : "";
  return `
    <div class="placeholder-def-details" hidden>
      ${help}
      <p><strong>Výchozí hodnota:</strong> ${defaultValue}</p>
      ${options}
    </div>`;
}

function renderGlobalPlaceholderDefs() {
  if (!globalPlaceholderDefsList) {
    return;
  }
  // Union of merged server globals + browser-local globals, deduped by name.
  const names = new Set([
    ...Object.keys(globalPlaceholderDefs()),
    ...Object.keys(localGlobalPlaceholderDefs()),
  ]);
  const sorted = Array.from(names).sort();
  const systemRows = SYSTEM_PLACEHOLDER_INFO
    .map((info) => `
        <div class="placeholder-def-row placeholder-def-row--system" data-system-placeholder="${escapeHtml(info.name)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(info.label)}</strong>
            <code>{${escapeHtml(info.name)}}</code>
            <span class="field-note">systémová · ${escapeHtml(info.note)}</span>
          </div>
        </div>`)
    .join("");
  globalPlaceholderDefsList.innerHTML = systemRows + sorted
    .map((name) => {
      const source = globalPlaceholderDefSource(name);
      const def = localGlobalPlaceholderDefs()[name] || globalPlaceholderDefs()[name] || {};
      const sourceLabel = PLACEHOLDER_SOURCE_LABELS[source] || source;
      const kindLabel = def.kind === "select" ? "výběr" : "text";
      const canDelete = canDeleteGlobalPlaceholder(name, source);
      return `
        <div class="placeholder-def-row" data-global-placeholder="${escapeHtml(name)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(def.label || name)}</strong>
            <code>{${escapeHtml(name)}}</code>
            <span class="field-note">${escapeHtml(kindLabel)} · ${escapeHtml(sourceLabel)}</span>
          </div>
          <div class="inline-actions">
            <button class="secondary" type="button" data-view-global="${escapeHtml(name)}">Zobrazit</button>
            <button class="secondary" type="button" data-edit-global="${escapeHtml(name)}">Upravit</button>
            ${!canDelete
              ? ""
              : `<button class="secondary danger-lite" type="button" data-delete-global="${escapeHtml(name)}" data-delete-scope="${source}">Smazat</button>`}
          </div>
          ${placeholderDefDetailsHtml(def)}
        </div>`;
    })
    .join("");
}

function renderInlinePlaceholderDefs() {
  if (!inlinePlaceholderDefsList) {
    return;
  }
  const preset = getPromptPresetById(activePromptPresetId);
  const editable = canEditPromptSpecificPlaceholders(activePromptPresetId);
  if (newInlinePlaceholderButton) {
    newInlinePlaceholderButton.disabled = !editable;
  }
  if (!preset) {
    inlinePlaceholderDefsList.innerHTML = `<p class="field-note">Nejdřív vyber prompt.</p>`;
    return;
  }
  const inline = activePromptInlinePlaceholderDefs();
  const names = Object.keys(inline).sort();
  const disabledNote = !editable
    ? `<p class="field-note unsaved-note">${SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE}</p>`
    : "";
  if (!names.length) {
    inlinePlaceholderDefsList.innerHTML = `<p class="field-note">Tento prompt nemá žádné vlastní proměnné.</p>${disabledNote}`;
    return;
  }
  inlinePlaceholderDefsList.innerHTML = `${names
    .map((name) => {
      const def = inline[name] || {};
      const kindLabel = def.kind === "select" ? "výběr" : "text";
      return `
        <div class="placeholder-def-row" data-inline-placeholder="${escapeHtml(name)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(def.label || name)}</strong>
            <code>{${escapeHtml(name)}}</code>
            <span class="field-note">${escapeHtml(kindLabel)}</span>
          </div>
          <div class="inline-actions">
            ${editable
              ? `<button class="secondary" type="button" data-edit-inline="${escapeHtml(name)}">Upravit</button>
                 <button class="secondary danger-lite" type="button" data-delete-inline="${escapeHtml(name)}">Smazat</button>`
              : ""}
          </div>
        </div>`;
    })
    .join("")}${disabledNote}`;
}

// --- query-transform settings (per prompt preset) --------------------------
// The config lives on preset.query_transform itself (same shape the backend
// resolves via resolvedQueryTransformConfig()); editing it mutates the preset
// object in place and persists it the same way inline placeholder defs do:
// immediately, via a local save or a shared "update selected" round-trip.

function activePromptQueryTransform() {
  const preset = getPromptPresetById(activePromptPresetId);
  const qt = preset && preset.query_transform;
  return qt && typeof qt === "object" ? qt : null;
}

function renderQueryTransformSettings() {
  if (!queryTransformEnabledToggle) {
    return;
  }
  const preset = getPromptPresetById(activePromptPresetId);
  const editable = canEditPromptQueryTransform(activePromptPresetId);
  queryTransformEnabledToggle.disabled = !preset || !editable;
  if (queryTransformDisabledNote) {
    queryTransformDisabledNote.hidden = !preset || editable;
    queryTransformDisabledNote.textContent = editable ? "" : queryTransformEditMessage(activePromptPresetId);
  }
  if (newQueryTransformActionButton) {
    newQueryTransformActionButton.disabled = !editable;
  }
  const qt = activePromptQueryTransform();
  if (resetBuiltinQueryTransformButton) {
    resetBuiltinQueryTransformButton.hidden = !(
      isUnshadowedBuiltInPromptPreset(activePromptPresetId)
      && llmModelsUnlocked
      && qt
    );
  }
  const enabled = Boolean(qt?.enabled);
  queryTransformEnabledToggle.checked = enabled;
  if (queryTransformAutoApplyToggle) {
    queryTransformAutoApplyToggle.checked = qt?.auto_apply !== false;
    queryTransformAutoApplyToggle.disabled = !preset || !editable || !enabled;
  }
  if (queryTransformSettingsBody) {
    queryTransformSettingsBody.hidden = !enabled;
  }
  if (!queryTransformActionDefsList) {
    return;
  }
  const actions = Array.isArray(qt?.actions) ? qt.actions : [];
  const disabledNote = !editable
    ? `<p class="field-note unsaved-note">${escapeHtml(queryTransformEditMessage(activePromptPresetId))}</p>`
    : "";
  if (!actions.length) {
    queryTransformActionDefsList.innerHTML = `<p class="field-note">Zatím žádné akce úpravy dotazu.</p>${disabledNote}`;
    return;
  }
  const defaultActionId = qt?.default_action;
  queryTransformActionDefsList.innerHTML = `${actions
    .map((action) => {
      const isDefault = action.id === defaultActionId;
      const typeLabel = action.type === "llm" ? "LLM" : "překlad";
      const answerBadge = action.use_transformed_for_answer ? " · i pro odpověď" : "";
      return `
        <div class="placeholder-def-row" data-query-transform-action="${escapeHtml(action.id)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(action.label || action.id)}</strong>
            <span class="field-note">${escapeHtml(typeLabel)}${isDefault ? " · výchozí" : ""}${answerBadge}</span>
            <label class="field inline-field query-transform-default-action">
              <input
                type="radio"
                name="queryTransformDefaultAction"
                value="${escapeHtml(action.id)}"
                data-default-query-transform-action
                ${isDefault ? "checked" : ""}
                ${editable ? "" : "disabled"}
              />
              <span>Výchozí automatická transformace</span>
            </label>
          </div>
          <div class="inline-actions">
            ${editable
              ? `<button class="secondary" type="button" data-edit-query-transform-action="${escapeHtml(action.id)}">Upravit</button>`
              : ""}
          </div>
        </div>`;
    })
    .join("")}${disabledNote}`;
}

async function updateActiveQueryTransform(mutator) {
  const preset = getPromptPresetById(activePromptPresetId);
  if (!preset) {
    throw new Error("Nejdřív vyber prompt.");
  }
  if (!canEditPromptQueryTransform(activePromptPresetId)) {
    throw new Error(queryTransformEditMessage(activePromptPresetId));
  }
  const builtinOverride = isUnshadowedBuiltInPromptPreset(activePromptPresetId);
  const previous = preset.query_transform ? JSON.parse(JSON.stringify(preset.query_transform)) : null;
  if (!preset.query_transform || typeof preset.query_transform !== "object") {
    preset.query_transform = { enabled: false, auto_apply: true, actions: [] };
  }
  mutator(preset.query_transform);
  if (!Array.isArray(preset.query_transform.actions)) {
    preset.query_transform.actions = [];
  }
  if (!preset.query_transform.actions.some((action) => action.id === preset.query_transform.default_action)) {
    preset.query_transform.default_action = preset.query_transform.actions[0]?.id || null;
  }
  try {
    if (builtinOverride) {
      const response = await fetch(
        `prompt-presets/builtin-overrides/${encodeURIComponent(activePromptPresetId)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query_transform: preset.query_transform,
            admin_password: llmUnlockPassword.value.trim() || null,
          }),
        },
      );
      const data = await safeJson(response);
      if (!response.ok) {
        throw new Error(data.detail || "Transformaci vestavěného profilu se nepodařilo uložit.");
      }
      setBuiltInPromptQueryTransform(activePromptPresetId, data.query_transform);
      setPromptPresetStatus("Transformace vestavěného profilu byla uložena na serveru.", "success");
    } else if (isLocalPromptPreset(activePromptPresetId)) {
      await savePromptMidEdit();
      setPromptPresetStatus("Transformace dotazu byla uložena lokálně.", "success");
    } else if (isServerPromptPreset(activePromptPresetId)) {
      await savePromptMidEdit();
      setPromptPresetStatus("Transformace dotazu byla uložena do sdíleného profilu.", "success");
    }
  } catch (error) {
    preset.query_transform = previous;
    throw error;
  } finally {
    renderQueryTransformSettings();
    // The edited config may have changed action ids/defaults, so force the
    // inline rows to rebuild instead of keeping stale per-action state.
    clearAppliedQueryTransform({ refreshButton: false });
    renderQueryTransformSection();
  }
}

let queryTransformActionEditorId = null;

function updateQueryTransformActionTypeVisibility() {
  const isLlm = queryTransformActionType.value === "llm";
  queryTransformActionLindatFields.hidden = isLlm;
  queryTransformActionLlmFields.hidden = !isLlm;
}

function setQueryTransformActionError(message) {
  if (!queryTransformActionError) {
    return;
  }
  queryTransformActionError.hidden = !message;
  queryTransformActionError.textContent = message || "";
}

function slugifyQueryTransformActionId(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function openQueryTransformActionEditor(actionId) {
  const qt = activePromptQueryTransform();
  const action = actionId ? (qt?.actions || []).find((item) => item.id === actionId) : null;
  queryTransformActionEditorId = actionId || null;
  queryTransformActionType.value = action?.type === "llm" ? "llm" : "lindat";
  queryTransformActionId.value = action?.id || "";
  queryTransformActionLabelInput.value = action?.label || "";
  queryTransformActionDescription.value = action?.description || "";
  queryTransformActionSourceLang.value = action?.source_language || "";
  queryTransformActionTargetLang.value = action?.target_language || "";
  queryTransformActionModel.value = action?.model || "";
  queryTransformActionPrompt.value = action?.prompt_template || "";
  queryTransformActionUseForAnswer.checked = Boolean(action?.use_transformed_for_answer);
  updateQueryTransformActionTypeVisibility();
  setQueryTransformActionError("");
  deleteQueryTransformActionButton.hidden = !actionId;
  queryTransformActionTitle.textContent = actionId ? "Upravit akci úpravy dotazu" : "Nová akce úpravy dotazu";
  queryTransformActionDialog.showModal();
  queryTransformActionId.focus();
}

newQueryTransformActionButton?.addEventListener("click", () => {
  if (!canEditPromptQueryTransform(activePromptPresetId)) {
    setPromptPresetStatus(queryTransformEditMessage(activePromptPresetId), "error");
    return;
  }
  openQueryTransformActionEditor(null);
});

queryTransformActionDefsList?.addEventListener("click", (event) => {
  const editId = event.target?.dataset?.editQueryTransformAction;
  if (editId) {
    openQueryTransformActionEditor(editId);
  }
});

queryTransformActionDefsList?.addEventListener("change", async (event) => {
  if (!event.target.matches("[data-default-query-transform-action]")) {
    return;
  }
  try {
    await updateActiveQueryTransform((qt) => {
      qt.default_action = event.target.value;
    });
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
  }
});

queryTransformActionType?.addEventListener("change", updateQueryTransformActionTypeVisibility);

closeQueryTransformActionButton?.addEventListener("click", () => queryTransformActionDialog.close());
queryTransformActionDialog?.addEventListener("click", (event) => {
  if (event.target === queryTransformActionDialog) {
    queryTransformActionDialog.close();
  }
});

saveQueryTransformActionButton?.addEventListener("click", async () => {
  const type = queryTransformActionType.value === "llm" ? "llm" : "lindat";
  const id = slugifyQueryTransformActionId(queryTransformActionId.value);
  if (!id) {
    setQueryTransformActionError("Zadej platné id (písmena, číslice, pomlčky).");
    return;
  }
  const qtForDuplicateCheck = activePromptQueryTransform();
  const duplicatesOtherAction = (qtForDuplicateCheck?.actions || []).some(
    (item) => item.id === id && item.id !== queryTransformActionEditorId,
  );
  if (duplicatesOtherAction) {
    setQueryTransformActionError("Toto id už jiná akce používá. Zvol jiné.");
    return;
  }
  const description = queryTransformActionDescription.value.trim();
  if (!description) {
    setQueryTransformActionError("Napiš popis transformace pro uživatele.");
    return;
  }
  const action = {
    id,
    label: queryTransformActionLabelInput.value.trim() || id,
    description,
    type,
    use_transformed_for_answer: queryTransformActionUseForAnswer.checked,
  };
  if (type === "lindat") {
    const lindatModel = queryTransformActionModel.value.trim();
    if (!isValidLindatModel(lindatModel)) {
      setQueryTransformActionError("Zadej platný LINDAT model, např. cs-en.");
      return;
    }
    action.model = lindatModel;
    action.source_language = queryTransformActionSourceLang.value.trim();
    action.target_language = queryTransformActionTargetLang.value.trim();
  } else {
    const promptTemplate = queryTransformActionPrompt.value.trim();
    if (!promptTemplate.includes("{question}")) {
      setQueryTransformActionError("Šablona promptu musí obsahovat {question}.");
      return;
    }
    action.prompt_template = promptTemplate;
  }
  try {
    await updateActiveQueryTransform((qt) => {
      const actions = Array.isArray(qt.actions) ? [...qt.actions] : [];
      const previousId = queryTransformActionEditorId;
      const existingIndex = actions.findIndex((item) => item.id === (previousId || id));
      if (existingIndex >= 0) {
        actions[existingIndex] = action;
      } else {
        actions.push(action);
      }
      qt.actions = actions;
      qt.enabled = true;
      if (previousId && qt.default_action === previousId) {
        qt.default_action = id;
      }
    });
    queryTransformActionDialog.close();
  } catch (error) {
    setQueryTransformActionError(error.message);
  }
});

deleteQueryTransformActionButton?.addEventListener("click", async () => {
  if (!queryTransformActionEditorId) {
    queryTransformActionDialog.close();
    return;
  }
  try {
    await updateActiveQueryTransform((qt) => {
      qt.actions = (qt.actions || []).filter((item) => item.id !== queryTransformActionEditorId);
    });
    queryTransformActionDialog.close();
  } catch (error) {
    setQueryTransformActionError(error.message);
  }
});

queryTransformEnabledToggle?.addEventListener("change", async () => {
  const enabled = queryTransformEnabledToggle.checked;
  try {
    await updateActiveQueryTransform((qt) => {
      qt.enabled = enabled;
    });
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
    renderQueryTransformSettings();
  }
});

queryTransformAutoApplyToggle?.addEventListener("change", async () => {
  const autoApply = queryTransformAutoApplyToggle.checked;
  try {
    await updateActiveQueryTransform((qt) => {
      qt.auto_apply = autoApply;
    });
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
    renderQueryTransformSettings();
  }
});

resetBuiltinQueryTransformButton?.addEventListener("click", async () => {
  if (!isUnshadowedBuiltInPromptPreset(activePromptPresetId) || !llmModelsUnlocked) {
    return;
  }
  if (!window.confirm("Odstranit uloženou transformaci a obnovit výchozí nastavení tohoto profilu?")) {
    return;
  }
  resetBuiltinQueryTransformButton.disabled = true;
  try {
    const response = await fetch(
      `prompt-presets/builtin-overrides/${encodeURIComponent(activePromptPresetId)}`,
      { method: "DELETE", headers: adminPasswordHeaders() },
    );
    if (!response.ok) {
      const data = await safeJson(response);
      throw new Error(data.detail || "Výchozí nastavení transformace se nepodařilo obnovit.");
    }
    deleteBuiltInPromptQueryTransform(activePromptPresetId);
    setPromptPresetStatus("Výchozí nastavení transformace bylo obnoveno.", "success");
    clearAppliedQueryTransform({ refreshButton: false });
    renderQueryTransformSettings();
    renderQueryTransformSection();
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
  } finally {
    resetBuiltinQueryTransformButton.disabled = false;
  }
});

function isValidLindatModel(modelValue) {
  return /^[a-z]{2,3}-[a-z]{2,3}$/i.test(modelValue || "");
}

// --- shared dialog editor ---------------------------------------------------
// editorContext describes where the result is saved:
//   { scope: "global" | "inline", originalName }
let placeholderEditorContext = null;

function openPlaceholderDefEditor(context, def) {
  placeholderEditorContext = context;
  const isNew = !context.originalName;
  placeholderDefName.value = context.originalName || "";
  placeholderDefLabel.value = def?.label || "";
  placeholderDefHelp.value = def?.help || "";
  placeholderDefKind.value = def?.kind === "select" ? "select" : "text";
  placeholderDefDefaultText.value = def?.kind === "select" ? "" : (def?.default || "");
  placeholderDefDefaultSelect.value = def?.kind === "select" ? (def?.default || "") : "";
  renderPlaceholderOptionRows(def?.kind === "select" && Array.isArray(def.options) ? def.options : []);
  updatePlaceholderKindVisibility();
  setPlaceholderDefError("");
  placeholderDefTitle.textContent = isNew ? "Nová proměnná" : "Upravit proměnnou";
  placeholderDefScopeNote.textContent = placeholderScopeNote(context.scope);
  if (placeholderDefShareOnServer) {
    placeholderDefShareOnServer.checked = context.scope === "global"
      && context.originalName
      && globalPlaceholderDefSource(context.originalName) === "shared"
      && canShareGlobalPlaceholder(context.originalName);
  }
  updatePlaceholderShareVisibility();
  renderPlaceholderDefActions(context.scope);
  placeholderDefDialog.showModal();
  placeholderDefName.focus();
}

function placeholderScopeNote(scope) {
  if (scope === "global") {
    return "Globální proměnná. Může být lokální jen pro tento prohlížeč, nebo sdílená na serveru.";
  }
  return "Promptová proměnná patří jen k vybranému promptu. Pokud má stejný název jako globální proměnná, použije se tato promptová verze.";
}

function updatePlaceholderShareVisibility() {
  if (!placeholderDefShareField || !placeholderDefShareOnServer || !placeholderDefShareNote) {
    return;
  }
  const context = placeholderEditorContext || {};
  const isGlobal = context.scope === "global";
  placeholderDefShareField.hidden = !isGlobal;
  placeholderDefShareNote.hidden = !isGlobal;
  if (!isGlobal) {
    placeholderDefShareOnServer.checked = false;
    return;
  }
  const slug = slugifyPlaceholderName(placeholderDefName.value || context.originalName);
  const shareAllowed = canShareGlobalPlaceholder(slug);
  placeholderDefShareField.hidden = !shareAllowed;
  placeholderDefShareNote.hidden = false;
  if (!shareAllowed) {
    placeholderDefShareOnServer.checked = false;
    placeholderDefShareNote.textContent = CODE_FLOOR_PLACEHOLDERS.has(slug)
      ? "Serverovou výchozí hodnotu vestavěné proměnné může změnit jen uživatel se sdíleným heslem. Bez něj se změna uloží lokálně."
      : "Tuto sdílenou proměnnou může na serveru změnit jen její vlastník nebo uživatel se sdíleným heslem. Bez oprávnění se změna uloží lokálně.";
    return;
  }
  placeholderDefShareNote.textContent = placeholderDefShareOnServer.checked
    ? "Uloží se na serveru pro všechny uživatele."
    : "Uloží se jen v tomto prohlížeči.";
}

function renderPlaceholderDefActions(scope) {
  const saveLabel = scope === "inline" ? "Uložit proměnnou promptu" : "Uložit";
  placeholderDefActions.innerHTML =
    `<button class="primary" type="button" data-def-action="save">${escapeHtml(saveLabel)}</button>`;
}

function updatePlaceholderKindVisibility() {
  const isSelect = placeholderDefKind.value === "select";
  placeholderDefDefaultTextField.hidden = isSelect;
  placeholderDefDefaultSelectField.hidden = !isSelect;
  placeholderDefOptionsBlock.hidden = !isSelect;
}

function renderPlaceholderOptionRows(options) {
  placeholderDefOptionsList.innerHTML = (options.length ? options : [{ name: "", label: "", text: "" }])
    .map((option) => placeholderOptionRowHtml(option))
    .join("");
}

function placeholderOptionRowHtml(option) {
  return `
    <div class="placeholder-def-option-row">
      <input type="text" data-option-field="name" placeholder="název" value="${escapeHtml(option?.name || "")}" autocomplete="off" />
      <input type="text" data-option-field="label" placeholder="popisek" value="${escapeHtml(option?.label || "")}" autocomplete="off" />
      <textarea data-option-field="text" rows="2" placeholder="vložený text">${escapeHtml(option?.text || "")}</textarea>
      <button class="secondary danger-lite" type="button" data-remove-option>×</button>
    </div>`;
}

function collectPlaceholderOptionRows() {
  return Array.from(placeholderDefOptionsList.querySelectorAll(".placeholder-def-option-row"))
    .map((row) => ({
      name: row.querySelector('[data-option-field="name"]')?.value || "",
      label: row.querySelector('[data-option-field="label"]')?.value || "",
      text: row.querySelector('[data-option-field="text"]')?.value || "",
    }))
    .filter((option) => option.name.trim());
}

function setPlaceholderDefError(message) {
  if (!placeholderDefError) {
    return;
  }
  placeholderDefError.hidden = !message;
  placeholderDefError.textContent = message || "";
}

function setGlobalPlaceholderDefsStatus(message, variant = "") {
  if (!globalPlaceholderDefsStatus) {
    return;
  }
  globalPlaceholderDefsStatus.textContent = message || "";
  globalPlaceholderDefsStatus.classList.toggle("success", variant === "success");
  globalPlaceholderDefsStatus.classList.toggle("error", variant === "error");
}

// Build a {name, def} from the dialog inputs, or null with an error shown.
function readPlaceholderDefFromEditor() {
  const slug = slugifyPlaceholderName(placeholderDefName.value);
  if (!slug) {
    setPlaceholderDefError("Zadej platný název (písmena, číslice, podtržítka).");
    return null;
  }
  const kind = placeholderDefKind.value === "select" ? "select" : "text";
  const options = kind === "select" ? collectPlaceholderOptionRows() : [];
  if (kind === "select" && !options.length) {
    setPlaceholderDefError("Výběr potřebuje aspoň jednu možnost.");
    return null;
  }
  const help = placeholderDefHelp.value.trim() ? placeholderDefHelp.value.trim() : null;
  const def = {
    label: placeholderDefLabel.value.trim() || slug,
    kind,
    help,
    default: kind === "select" ? placeholderDefDefaultSelect.value.trim() : placeholderDefDefaultText.value,
    options,
  };
  return { name: slug, def };
}

async function submitPlaceholderDefEditor() {
  const result = readPlaceholderDefFromEditor();
  if (!result) {
    return;
  }
  const context = placeholderEditorContext || {};
  const targetName = result.name;
  try {
    setPlaceholderDefError("");
    if (context.scope === "global") {
      if (placeholderDefShareOnServer.checked && canShareGlobalPlaceholder(targetName)) {
        await saveSharedGlobalPlaceholderDef(targetName, result.def);
        setGlobalPlaceholderDefsStatus(`Proměnná "{${targetName}}" byla uložena na serveru.`, "success");
      } else {
        saveLocalGlobalPlaceholderDef(targetName, result.def);
        setGlobalPlaceholderDefsStatus(`Proměnná "{${targetName}}" byla uložena lokálně.`, "success");
      }
    } else {
      await saveInlinePlaceholderDef(targetName, result.def);
    }
  } catch (error) {
    setPlaceholderDefError(error.message);
    return;
  }
  placeholderDefDialog.close();
  await refreshAfterPlaceholderDefChange();
}

function saveLocalGlobalPlaceholderDef(name, def) {
  const normalized = normalizePlaceholderDef(name, def);
  if (!normalized) {
    throw new Error("Proměnnou se nepodařilo uložit.");
  }
  localPlaceholderDefs = { ...localPlaceholderDefs, [normalized.name]: normalized.def };
  persistLocalPlaceholderDefs();
}

async function saveSharedGlobalPlaceholderDef(name, def) {
  const payload = {
    name,
    label: def.label,
    kind: def.kind,
    help: def.help,
    default: def.default,
    options: def.options,
    owner_id: getBrowserOwnerId(),
    admin_password: llmUnlockPassword.value.trim() || null,
  };
  const response = await fetch("placeholders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await safeJson(response);
  if (!response.ok) {
    throw new Error(data.detail || "Uložení sdílené proměnné selhalo.");
  }
}

// Prompt-scoped defs live on the selected prompt preset and can only change in
// edit mode. A change saves the whole profile at once, pending text included, so
// local and shared profiles behave the same.
async function saveInlinePlaceholderDef(name, def) {
  let preset = getPromptPresetById(activePromptPresetId);
  if (!preset) {
    throw new Error("Nejdřív vyber prompt.");
  }
  if (!canEditPromptSpecificPlaceholders(activePromptPresetId)) {
    throw new Error(SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE);
  }
  if (!preset.placeholders || typeof preset.placeholders !== "object" || Array.isArray(preset.placeholders)) {
    preset.placeholders = {};
  }
  const previousPlaceholders = { ...preset.placeholders };
  const normalized = normalizePlaceholderDef(name, def);
  if (!normalized) {
    throw new Error("Proměnnou se nepodařilo uložit.");
  }
  preset.placeholders[normalized.name] = normalized.def;
  try {
    await savePromptMidEdit();
  } catch (error) {
    preset.placeholders = previousPlaceholders;
    throw error;
  }
  setPromptPresetStatus(isLocalPromptPreset(activePromptPresetId)
    ? "Proměnná promptu byla uložena lokálně."
    : "Proměnná promptu byla uložena do sdíleného profilu.", "success");
}

function deleteLocalGlobalPlaceholderDef(name) {
  if (!Object.prototype.hasOwnProperty.call(localPlaceholderDefs, name)) {
    return;
  }
  const next = { ...localPlaceholderDefs };
  delete next[name];
  localPlaceholderDefs = next;
  persistLocalPlaceholderDefs();
}

async function deleteSharedGlobalPlaceholderDef(name) {
  const params = new URLSearchParams({ owner_id: getBrowserOwnerId() });
  const response = await fetch(`placeholders/${encodeURIComponent(name)}?${params.toString()}`, {
    method: "DELETE",
    headers: adminPasswordHeaders(),
  });
  if (!response.ok && response.status !== 404) {
    const data = await safeJson(response);
    throw new Error(data.detail || "Smazání sdílené proměnné selhalo.");
  }
}

async function deleteInlinePlaceholderDef(name) {
  const preset = getPromptPresetById(activePromptPresetId);
  if (!preset || !preset.placeholders) {
    return;
  }
  if (!canEditPromptSpecificPlaceholders(activePromptPresetId)) {
    throw new Error(SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE);
  }
  const previousPlaceholders = { ...preset.placeholders };
  delete preset.placeholders[name];
  try {
    await savePromptMidEdit();
  } catch (error) {
    preset.placeholders = previousPlaceholders;
    throw error;
  }
  setPromptPresetStatus(isLocalPromptPreset(activePromptPresetId)
    ? "Proměnná promptu byla smazána lokálně."
    : "Proměnná promptu byla smazána ze sdíleného profilu.", "success");
}

// --- editor event wiring ----------------------------------------------------
newGlobalPlaceholderButton?.addEventListener("click", () => {
  openPlaceholderDefEditor({ scope: "global", originalName: "" }, null);
});
newInlinePlaceholderButton?.addEventListener("click", () => {
  if (!canEditPromptSpecificPlaceholders(activePromptPresetId)) {
    setPromptPresetStatus(SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE, "error");
    return;
  }
  openPlaceholderDefEditor({ scope: "inline", originalName: "" }, null);
});

globalPlaceholderDefsList?.addEventListener("click", async (event) => {
  const viewButton = event.target.closest("[data-view-global]");
  if (viewButton) {
    const row = viewButton.closest(".placeholder-def-row");
    const details = row?.querySelector(".placeholder-def-details");
    if (details) {
      const isHidden = details.hidden;
      details.hidden = !isHidden;
      viewButton.textContent = isHidden ? "Skrýt" : "Zobrazit";
    }
    return;
  }
  const editButton = event.target.closest("[data-edit-global]");
  if (editButton) {
    const name = editButton.dataset.editGlobal;
    const def = localGlobalPlaceholderDefs()[name] || globalPlaceholderDefs()[name] || null;
    openPlaceholderDefEditor({ scope: "global", originalName: name }, def);
    return;
  }
  const deleteButton = event.target.closest("[data-delete-global]");
  if (deleteButton) {
    const name = deleteButton.dataset.deleteGlobal;
    const scope = deleteButton.dataset.deleteScope;
    if (!window.confirm(`Smazat proměnnou "${name}"?`)) {
      return;
    }
    try {
      if (scope === "local") {
        deleteLocalGlobalPlaceholderDef(name);
        setGlobalPlaceholderDefsStatus(`Proměnná "{${name}}" byla smazána z tohoto prohlížeče.`, "success");
      } else {
        await deleteSharedGlobalPlaceholderDef(name);
        setGlobalPlaceholderDefsStatus(`Proměnná "{${name}}" byla smazána ze serveru.`, "success");
      }
      await refreshAfterPlaceholderDefChange();
    } catch (error) {
      setGlobalPlaceholderDefsStatus(error.message, "error");
      statusEl.className = "status error";
      statusEl.textContent = error.message;
    }
  }
});

inlinePlaceholderDefsList?.addEventListener("click", async (event) => {
  const editButton = event.target.closest("[data-edit-inline]");
  if (editButton) {
    const name = editButton.dataset.editInline;
    const def = activePromptInlinePlaceholderDefs()[name] || null;
    openPlaceholderDefEditor({ scope: "inline", originalName: name }, def);
    return;
  }
  const deleteButton = event.target.closest("[data-delete-inline]");
  if (deleteButton) {
    const name = deleteButton.dataset.deleteInline;
    if (!window.confirm(`Smazat proměnnou promptu "${name}"?`)) {
      return;
    }
    try {
      await deleteInlinePlaceholderDef(name);
      await refreshAfterPlaceholderDefChange();
    } catch (error) {
      setPromptPresetStatus(error.message, "error");
    }
  }
});

placeholderDefKind?.addEventListener("change", updatePlaceholderKindVisibility);
placeholderDefName?.addEventListener("input", updatePlaceholderShareVisibility);
placeholderDefShareOnServer?.addEventListener("change", updatePlaceholderShareVisibility);
addPlaceholderOptionButton?.addEventListener("click", () => {
  placeholderDefOptionsList.insertAdjacentHTML("beforeend", placeholderOptionRowHtml({}));
});
placeholderDefOptionsList?.addEventListener("click", (event) => {
  const removeButton = event.target.closest("[data-remove-option]");
  if (removeButton) {
    removeButton.closest(".placeholder-def-option-row")?.remove();
  }
});
placeholderDefActions?.addEventListener("click", (event) => {
  const actionButton = event.target.closest("[data-def-action]");
  if (actionButton) {
    submitPlaceholderDefEditor();
  }
});
closePlaceholderDefButton?.addEventListener("click", () => placeholderDefDialog.close());
placeholderDefForm?.addEventListener("submit", (event) => event.preventDefault());

// Re-render the main-page controls for the active prompt and reset every value to
// its resolved def default. Called on every prompt switch and on prompt-text edits.
function renderPlaceholderControls() {
  activePlaceholderDefs = resolveActivePlaceholderDefs();
  placeholderSelections = {};
  if (!activePlaceholderContainer) {
    return;
  }
  const entries = Object.entries(activePlaceholderDefs);
  activePlaceholderContainer.innerHTML = entries
    .map(([name, def]) => renderPlaceholderControl(name, def))
    .join("");
  for (const [name, def] of entries) {
    placeholderSelections[name] = placeholderDefaultValue(def);
    const control = activePlaceholderContainer.querySelector(`[data-placeholder="${cssAttrEscape(name)}"]`);
    if (!control) {
      continue;
    }
    control.value = placeholderSelections[name];
    if (def.kind === "select") {
      // If the def default option name is unknown, the browser keeps the first
      // option selected; sync the stored value to whatever is actually selected.
      placeholderSelections[name] = control.value;
    }
    control.addEventListener(def.kind === "select" ? "change" : "input", () => {
      placeholderSelections[name] = control.value;
    });
  }
}

function renderPlaceholderControl(name, def) {
  const label = escapeHtml(def.label || name);
  const help = def.help ? `<small class="field-note">${escapeHtml(def.help)}</small>` : "";
  if (def.kind === "select") {
    const options = (Array.isArray(def.options) ? def.options : [])
      .map((option) => `<option value="${escapeHtml(option.name)}">${escapeHtml(option.label || option.name)}</option>`)
      .join("");
    return `
      <label class="field placeholder-control-field">
        <span>${label}</span>
        <select data-placeholder="${escapeHtml(name)}">${options}</select>
        ${help}
      </label>`;
  }
  return `
    <label class="field placeholder-control-field">
      <span>${label}</span>
      <textarea data-placeholder="${escapeHtml(name)}" rows="2"></textarea>
      ${help}
    </label>`;
}

function cssAttrEscape(value) {
  return String(value).replace(/["\\]/g, "\\$&");
}

// Apply saved history selections on top of freshly rendered controls: keep values
// for placeholders that still exist, ignore those whose placeholder is gone, and
// leave the def default where a saved value is missing.
function applyPlaceholderSelections(savedSelections) {
  const saved = savedSelections && typeof savedSelections === "object" ? savedSelections : {};
  for (const [name, def] of Object.entries(activePlaceholderDefs)) {
    if (!Object.prototype.hasOwnProperty.call(saved, name)) {
      continue;
    }
    const value = String(saved[name] ?? "");
    const control = activePlaceholderContainer?.querySelector(`[data-placeholder="${cssAttrEscape(name)}"]`);
    if (def.kind === "select") {
      const allowed = (Array.isArray(def.options) ? def.options : []).some((option) => option.name === value);
      if (!allowed) {
        continue;
      }
    }
    placeholderSelections[name] = value;
    if (control) {
      control.value = value;
    }
  }
}

function updatePromptTemplateWarning() {
  const unknownVariables = unknownPromptVariables([
    systemPrompt.value,
    userPromptTemplate.value,
  ]);
  if (promptSourcesNote) {
    promptSourcesNote.hidden = activePromptUsesSources();
  }
  if (!unknownVariables.length) {
    promptTemplateWarning.hidden = true;
    promptTemplateWarning.textContent = "";
    return;
  }
  promptTemplateWarning.hidden = false;
  promptTemplateWarning.textContent =
    `Neznámé proměnné v promptu: ${unknownVariables.map((name) => `{${name}}`).join(", ")}. ` +
    "Prompt lze uložit; neznámé proměnné zůstanou v odeslaném promptu beze změny.";
}

function unknownPromptVariables(templates) {
  const unknown = new Set();
  const inline = activePromptInlinePlaceholderDefs();
  const local = localGlobalPlaceholderDefs();
  const globals = globalPlaceholderDefs();
  templates.forEach((template) => {
    extractPromptVariables(template).forEach((name) => {
      // Known if it is a system/code-floor placeholder, or resolves to any def.
      const known = KNOWN_PROMPT_VARIABLES.has(name)
        || Object.prototype.hasOwnProperty.call(inline, name)
        || Object.prototype.hasOwnProperty.call(local, name)
        || Object.prototype.hasOwnProperty.call(globals, name);
      if (!known) {
        unknown.add(name);
      }
    });
  });
  return Array.from(unknown).sort();
}

function extractPromptVariables(template) {
  const variables = [];
  const pattern = /\{([A-Za-z_][A-Za-z0-9_]*)(?:![rsa])?(?::[^{}]*)?\}/g;
  let match;
  while ((match = pattern.exec(template || "")) !== null) {
    variables.push(match[1]);
  }
  return variables;
}

async function loadPromptPresets(selectedId = activePromptPresetId || defaultPromptPresetId()) {
  localPromptPresets = loadLocalPromptPresets();
  try {
    const response = await fetch(`prompt-presets?${ownerQuery()}`);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || "Prompt presets request failed");
    }
    promptPresets = Array.isArray(data) ? data : [];
  } catch (error) {
    promptPresets = [];
    console.warn("Could not load prompt presets", error);
  }
  applyPromptPresetById(selectedId);
}

function renderPromptPresets(selectedId = activePromptPresetId || defaultPromptPresetId()) {
  const resolvedId = normalizePromptPresetId(selectedId);
  // The main-page select lists the active WP's prompts; the Settings select lists
  // the Settings-scoped WP's prompts (defaults to activeWpId until the user
  // switches the Settings WP). Both reflect the same loaded prompt (resolvedId).
  renderPromptPresetSelect(activePromptPreset, resolvedId, activeWpId);
  renderPromptPresetSelect(promptPreset, resolvedId, settingsWpScope());
  activePromptPresetId = resolvedId;
  updatePromptActionButtonStates(resolvedId);
  if (newInlinePlaceholderButton) {
    newInlinePlaceholderButton.disabled = !canEditPromptSpecificPlaceholders(resolvedId);
  }
}

function renderPromptPresetSelect(selectEl, selectedId, wpId = activeWpId) {
  const builtinIds = new Set(builtInPromptPresets(wpId).map((preset) => preset.id));
  const serverIds = new Set(promptPresets.map((preset) => preset.id));
  const wpLocal = localPromptPresets.filter((preset) => (
    presetWpId(preset) === wpId
    && !builtinIds.has(preset.id)
    && !serverIds.has(preset.id)
  ));
  const wpServer = promptPresets.filter((preset) => presetWpId(preset) === wpId && !builtinIds.has(preset.id));
  const builtinOptions = builtInPromptPresets(wpId)
    .map((preset) => {
      const effective = getPromptPresetById(preset.id) || preset;
      return `<option value="${escapeHtml(preset.id)}"${promptNoteTitleAttribute(effective)}>${escapeHtml(effective.name || preset.name)}</option>`;
    })
    .join("");
  const localOptions = wpLocal.length
    ? `<optgroup label="Lokální profily">${wpLocal
        .map((preset) => `<option value="${escapeHtml(preset.id)}"${promptNoteTitleAttribute(preset)}>${escapeHtml(preset.name)}</option>`)
        .join("")}</optgroup>`
    : "";
  const serverOptions = wpServer.length
    ? `<optgroup label="Sdílené profily">${wpServer
        .map((preset) => {
          const ownedSuffix = isOwnedServerPromptPreset(preset.id) ? " (tvůj)" : "";
          return `<option value="${escapeHtml(preset.id)}"${promptNoteTitleAttribute(preset)}>${escapeHtml(preset.name)}${ownedSuffix}</option>`;
        })
        .join("")}</optgroup>`
    : "";
  selectEl.innerHTML = `<optgroup label="Vestavěné profily">${builtinOptions}</optgroup>${localOptions}${serverOptions}`;
  selectEl.value = normalizePromptPresetId(selectedId);
  selectEl.title = promptPresetNote(getPromptPresetById(selectEl.value));
}

function promptPresetNote(preset) {
  return String(preset?.note || "").trim();
}

function promptNoteTitleAttribute(preset) {
  const note = promptPresetNote(preset);
  return note ? ` title="${escapeHtml(note)}"` : "";
}

function presetWpId(preset) {
  // A WP this server does not offer is kept, so such a preset is listed under
  // no WP here instead of landing under the default one.
  const wpId = String(preset?.wp_id || "").trim();
  return wpId || resolveWpId("");
}

function promptPresetExists(presetId) {
  return Boolean(getPromptPresetById(presetId));
}

function normalizePromptPresetId(presetId) {
  if (presetId === LEGACY_DEFAULT_PROMPT_PRESET_ID) {
    return defaultPromptPresetId();
  }
  return promptPresetExists(presetId) ? presetId : defaultPromptPresetId();
}

function isBuiltInPromptPreset(presetId) {
  return allBuiltInPromptPresets().some((preset) => preset.id === presetId);
}

function isUnshadowedBuiltInPromptPreset(presetId) {
  return isBuiltInPromptPreset(presetId)
    && !isLocalPromptPreset(presetId)
    && !isServerPromptPreset(presetId);
}

function isLocalPromptPreset(presetId) {
  return localPromptPresets.some((preset) => preset.id === presetId);
}

function isServerPromptPreset(presetId) {
  return promptPresets.some((preset) => preset.id === presetId);
}

function canDeletePromptPreset(presetId) {
  return isLocalPromptPreset(presetId)
    || (isServerPromptPreset(presetId) && (isOwnedServerPromptPreset(presetId) || llmModelsUnlocked));
}

function updateDeletePromptButtonState(presetId) {
  deletePromptButton.hidden = !canDeletePromptPreset(presetId);
  // The click handler disables it while the delete runs; this re-enables it.
  deletePromptButton.disabled = false;
}

function canUpdatePromptPreset(presetId) {
  return isLocalPromptPreset(presetId)
    || (isServerPromptPreset(presetId) && (isOwnedServerPromptPreset(presetId) || llmModelsUnlocked));
}

function promptScopeInfo(presetId) {
  if (isLocalPromptPreset(presetId)) {
    return {
      scope: "local",
      badge: "Lokální",
      note: "Uložený jen v tomto prohlížeči. Tlačítkem „Sdílet s ostatními“ ho uložíš na server.",
    };
  }
  if (isServerPromptPreset(presetId)) {
    if (canUpdatePromptPreset(presetId)) {
      return {
        scope: "server-own",
        badge: isOwnedServerPromptPreset(presetId) ? "Sdílený (tvůj)" : "Sdílený (admin)",
        note: "Uložený na serveru, vidí ho všichni uživatelé. Upravovat ho může jen vlastník nebo administrátor.",
      };
    }
    return {
      scope: "server-foreign",
      badge: "Sdílený (cizí)",
      note: "Cizí sdílený profil nelze upravit. Tlačítkem „Nový profil“ si vytvoř vlastní kopii.",
    };
  }
  return {
    scope: "builtin",
    badge: "Vestavěný",
    note: "Vestavěný profil nelze upravit. Tlačítkem „Nový profil“ si vytvoř vlastní kopii.",
  };
}

// Shows what the selected profile allows: read-only text for everything, plus
// Upravit / Sdílet for editable ones, and Uložit while editing.
function updatePromptSaveShareState(presetId) {
  const info = promptScopeInfo(presetId);
  const editable = info.scope === "local" || info.scope === "server-own";
  const editing = promptEditMode && editable;
  promptScopeBadge.textContent = info.badge;
  promptShareNote.textContent = info.note;
  editPromptButton.hidden = !editable || editing;
  savePromptButton.hidden = !editing;
  // The instance config can turn shared presets off for the whole server.
  sharePromptButton.hidden = !editable || editing || appSettings.shared_presets === false;
  // runPromptAction disables a button while its request runs; this re-enables it.
  savePromptButton.disabled = false;
  sharePromptButton.disabled = false;
  sharePromptButton.textContent = info.scope === "server-own" ? "Přestat sdílet" : "Sdílet s ostatními";
  for (const field of [promptNote, systemPrompt, userPromptTemplate]) {
    field.readOnly = !editing;
  }
  promptNameField.hidden = !editing;
  promptNoteField.hidden = !editing && !promptNote.value.trim();
}

function updatePromptActionButtonStates(presetId) {
  updateDeletePromptButtonState(presetId);
  updatePromptSaveShareState(presetId);
}

function canEditPromptSpecificPlaceholders(presetId) {
  return promptEditMode && presetId === activePromptPresetId && canUpdatePromptPreset(presetId);
}

function canEditPromptQueryTransform(presetId) {
  return canEditPromptSpecificPlaceholders(presetId)
    || (isUnshadowedBuiltInPromptPreset(presetId) && llmModelsUnlocked);
}

function queryTransformEditMessage(presetId) {
  return isUnshadowedBuiltInPromptPreset(presetId)
    ? UNLOCK_BUILTIN_QUERY_TRANSFORM_MESSAGE
    : SAVE_PROMPT_BEFORE_QUERY_TRANSFORM_MESSAGE;
}

function setBuiltInPromptQueryTransform(presetId, queryTransform) {
  for (const wp of getWpConfigs()) {
    const preset = (wp.builtin_prompts || []).find((item) => item.id === presetId);
    if (preset) {
      preset.query_transform = queryTransform;
      return;
    }
  }
}

function deleteBuiltInPromptQueryTransform(presetId) {
  for (const wp of getWpConfigs()) {
    const preset = (wp.builtin_prompts || []).find((item) => item.id === presetId);
    if (preset) {
      delete preset.query_transform;
      return;
    }
  }
}

// Built-in prompts are shipped per WP by the backend (appSettings.wps). Each may
// carry an inline `placeholders` map that overrides the global defs wholesale.
function wpBuiltInPromptPresets(wp) {
  if (!wp) {
    return [];
  }
  return (wp.builtin_prompts || []).map((preset) => {
    const normalized = {
      id: preset.id,
      name: preset.name,
      wp_id: wp.id,
      note: String(preset.note || ""),
      system_prompt: preset.system_prompt || "",
      user_prompt_template: preset.user_prompt_template || "",
      placeholders: preset.placeholders && typeof preset.placeholders === "object" ? preset.placeholders : {},
    };
    if (Object.prototype.hasOwnProperty.call(preset, "query_transform")) {
      normalized.query_transform = preset.query_transform;
    }
    return normalized;
  });
}

function builtInPromptPresets(wpId = activeWpId) {
  return wpBuiltInPromptPresets(getWpConfig(wpId));
}

function allBuiltInPromptPresets() {
  return getWpConfigs().flatMap((wp) => wpBuiltInPromptPresets(wp));
}

function defaultPromptPresetId(wpId = activeWpId) {
  const wp = getWpConfig(wpId);
  return wp?.default_prompt_id || wpBuiltInPromptPresets(wp)[0]?.id || "";
}

function getPromptPresetById(presetId) {
  if (presetId === LEGACY_DEFAULT_PROMPT_PRESET_ID) {
    return getPromptPresetById(defaultPromptPresetId());
  }
  return localPromptPresets.find((preset) => preset.id === presetId)
    || promptPresets.find((preset) => preset.id === presetId)
    || allBuiltInPromptPresets().find((preset) => preset.id === presetId)
    || null;
}

function applyPromptPresetById(presetId) {
  newPromptDialog.hidden = true;
  promptEditMode = false;
  const resolvedId = normalizePromptPresetId(presetId);
  activePromptPresetId = resolvedId;
  const preset = getPromptPresetById(resolvedId);
  if (!preset) {
    resetPromptEditorValues();
    renderPromptPresets(defaultPromptPresetId());
    return;
  }
  promptName.value = preset.name || "";
  promptNote.value = preset.note || "";
  systemPrompt.value = preset.system_prompt || "";
  userPromptTemplate.value = preset.user_prompt_template || "";
  syncCollectionWithPrompt();
  clearAppliedQueryTransform({ refreshButton: false });
  // Switching prompts resets controls to the new prompt's resolved defaults; no
  // prior values (including text placeholders) are preserved across the switch.
  renderPlaceholderControls();
  updatePromptTemplateWarning();
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
  renderPromptPresets(resolvedId);
  renderQueryTransformSection();
}

function activePromptPresetMetadata() {
  const preset = getPromptPresetById(activePromptPresetId);
  return {
    id: preset?.id || activePromptPresetId || defaultPromptPresetId(),
    name: preset?.name || activePromptPresetId || "Výchozí",
    note: promptPresetNote(preset),
  };
}

function currentPromptDraft({ id = null, name }) {
  const draft = {
    id,
    name: name.trim(),
    wp_id: activePromptWpId(),
    note: promptNote.value,
    system_prompt: systemPrompt.value,
    user_prompt_template: userPromptTemplate.value,
    // Inline placeholder defs come from the live preset object, which the inline
    // def editor (14d) mutates in place; saving the prompt persists them.
    placeholders: structuredClone(activePromptInlinePlaceholderDefs()),
  };
  const sourcePreset = getPromptPresetById(promptPreset.value);
  if (sourcePreset && Object.prototype.hasOwnProperty.call(sourcePreset, "query_transform")) {
    draft.query_transform = structuredClone(sourcePreset.query_transform);
  }
  return draft;
}

function settingsWpScope() {
  // The Settings dialog edits the Settings-scoped WP; before it has been opened
  // (settingsWpId empty) it mirrors the active WP.
  return resolveWpId(settingsWpId || activeWpId);
}

function activePromptWpId() {
  // Drafts are saved under the WP currently selected in the Settings dialog.
  return settingsWpScope();
}

// Saves the editor to the shared server store. "update" rewrites the selected
// prompt in place; "create" stores it under a new id and, when `replacesLocalId`
// is given, drops that browser-local copy so the prompt exists in one place only.
async function saveCurrentPromptPreset({ mode, name = null, replacesLocalId = null }) {
  const isUpdate = mode === "update";
  const currentPreset = isUpdate ? getPromptPresetById(promptPreset.value) : null;
  if (isUpdate && !currentPreset) {
    throw new Error("Vyber uložený profil, který chceš aktualizovat.");
  }
  const resolvedName = String(name ?? promptName.value).trim();
  if (!resolvedName) {
    throw new Error("Zadej název profilu.");
  }
  // Only an admin may save under a built-in id (the server refuses others), so a
  // non-admin's update of a server copy of a built-in is saved as a new copy.
  const savesAsCopy = isUpdate && isBuiltInPromptPreset(currentPreset.id) && !llmModelsUnlocked;
  const payload = {
    ...currentPromptDraft({ id: isUpdate && !savesAsCopy ? currentPreset.id : null, name: resolvedName }),
    owner_id: getBrowserOwnerId(),
    admin_password: llmUnlockPassword.value.trim() || null,
  };
  const response = await fetch("prompt-presets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await safeJson(response);
  if (!response.ok) {
    throw new Error(data.detail || `Sdílený profil se nepodařilo uložit (HTTP ${response.status}).`);
  }
  removeLocalPromptPreset(data.id);
  removeLocalPromptPreset(replacesLocalId);
  await loadPromptPresets(data.id);
  setPromptPresetStatus(
    savesAsCopy
      ? "Vestavěný profil může přepsat jen správce. Změny jsou uložené sdíleně jako nová kopie."
      : "Uloženo sdíleně na serveru.",
    "success",
  );
  syncSettingsDialogEditToOwners();
  return data;
}

// Local counterpart of saveCurrentPromptPreset: "update" rewrites the selected
// local prompt, "create" stores the editor under a fresh local id.
function saveCurrentPromptPresetLocally({ mode, name = null, draft = null }) {
  const isUpdate = mode === "update";
  const currentPreset = isUpdate ? getPromptPresetById(promptPreset.value) : null;
  if (isUpdate && !currentPreset) {
    throw new Error("Vyber profil, který chceš aktualizovat.");
  }
  const resolvedName = String(name ?? promptName.value).trim();
  if (!resolvedName) {
    throw new Error("Zadej název profilu.");
  }
  const id = isUpdate ? currentPreset.id : createLocalPromptPresetId();
  const nextPreset = draft ? { ...draft, id, name: resolvedName } : currentPromptDraft({ id, name: resolvedName });
  const hasExistingLocal = localPromptPresets.some((preset) => preset.id === id);
  localPromptPresets = hasExistingLocal
    ? localPromptPresets.map((preset) => (preset.id === id ? nextPreset : preset))
    : [...localPromptPresets, nextPreset];
  persistLocalPromptPresets();
  applyPromptPresetById(id);
  setPromptPresetStatus("Uloženo lokálně v tomto prohlížeči.", "success");
  syncSettingsDialogEditToOwners();
  return id;
}

async function runPromptAction(button, action) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
  } finally {
    updatePromptActionButtonStates(promptPreset.value);
  }
}

async function saveSelectedPrompt() {
  const id = promptPreset.value;
  if (isLocalPromptPreset(id)) {
    saveCurrentPromptPresetLocally({ mode: "update" });
  } else if (isServerPromptPreset(id) && canUpdatePromptPreset(id)) {
    await saveCurrentPromptPreset({ mode: "update" });
  } else {
    throw new Error("Tento profil nejde upravit. Vytvoř si kopii tlačítkem „Nový profil“.");
  }
}

// Variable and query-transform changes save the whole profile straight away
// and leave the editor in edit mode.
async function savePromptMidEdit() {
  await saveSelectedPrompt();
  setPromptEditMode(true);
}

async function toggleSelectedPromptSharing() {
  const id = promptPreset.value;
  const name = promptName.value.trim();
  if (!name) {
    throw new Error("Zadej název profilu.");
  }
  if (isLocalPromptPreset(id)) {
    if (!window.confirm(`Sdílet profil „${name}“ s ostatními?\n\nUloží se na server a uvidí ho všichni uživatelé.`)) {
      return;
    }
    await saveCurrentPromptPreset({ mode: "create", name, replacesLocalId: id });
    setPromptPresetStatus("Profil je sdílený s ostatními.", "success");
    return;
  }
  if (isServerPromptPreset(id) && canUpdatePromptPreset(id)) {
    const message = isOwnedServerPromptPreset(id)
      ? `Přestat sdílet profil „${name}“?\n\nOstatním uživatelům zmizí ze seznamu. Tobě zůstane lokální kopie v tomto prohlížeči.`
      : `Profil „${name}“ patří jinému uživateli. Přestat ho sdílet?\n\nZmizí ze serveru všem, i jeho autorovi. Lokální kopie zůstane jen tobě v tomto prohlížeči.`;
    if (!window.confirm(message)) {
      return;
    }
    // Keep a local copy first so a failed server delete can never lose the prompt.
    const localId = createLocalPromptPresetId();
    const previousLocal = localPromptPresets;
    localPromptPresets = [...localPromptPresets, currentPromptDraft({ id: localId, name })];
    try {
      persistLocalPromptPresets();
      await deleteServerPromptPreset(id);
    } catch (error) {
      localPromptPresets = previousLocal;
      try {
        persistLocalPromptPresets();
      } catch {
        // Storage already refused the write; the in-memory list is restored.
      }
      throw error;
    }
    await loadPromptPresets(localId);
    setPromptPresetStatus("Sdílení ukončeno. Profil je teď jen lokální.", "success");
    syncSettingsDialogEditToOwners();
  }
}

function promptEditorDirty() {
  if (!promptEditMode) {
    return false;
  }
  const preset = getPromptPresetById(activePromptPresetId);
  if (!preset) {
    return false;
  }
  return promptName.value.trim() !== String(preset.name || "").trim()
    || promptNote.value !== String(preset.note || "")
    || systemPrompt.value !== String(preset.system_prompt || "")
    || userPromptTemplate.value !== String(preset.user_prompt_template || "");
}

// Leaving a profile with unsaved edits (switching profile or WP, closing
// Settings) asks once: OK saves them, Cancel drops them. Returns false only
// when the save failed, so the caller stays on the profile.
async function resolvePendingPromptEdits() {
  if (!promptEditorDirty()) {
    return true;
  }
  const name = promptName.value.trim() || getPromptPresetById(activePromptPresetId)?.name || "";
  if (!window.confirm(`Profil „${name}“ má neuložené změny. Uložit je?\n\nOK změny uloží, Zrušit je zahodí.`)) {
    return true;
  }
  try {
    // A profile switch has already moved the selects to the new choice, and the
    // save reads them, so point them back at the profile being edited first.
    renderPromptPresets(activePromptPresetId);
    await saveSelectedPrompt();
    return true;
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
    return false;
  }
}

async function switchPromptPreset(presetId) {
  if (!(await resolvePendingPromptEdits())) {
    renderPromptPresets(activePromptPresetId);
    return;
  }
  setPromptPresetStatus("");
  applyPromptPresetById(presetId);
}

function startPromptEdit() {
  if (!canUpdatePromptPreset(promptPreset.value)) {
    return;
  }
  setPromptPresetStatus("");
  setPromptEditMode(true);
  systemPrompt.focus();
}

function setPromptEditMode(on) {
  promptEditMode = on;
  updatePromptActionButtonStates(promptPreset.value);
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
}

// "Nový profil" asks for a name and whether to start from a copy of the editor
// (new profiles are mostly small variations of an existing one, so unsaved
// edits and the profile's own variables come along) or from a blank profile.
function openNewPromptDialog() {
  const baseName = promptName.value.trim() || getPromptPresetById(promptPreset.value)?.name || "";
  newPromptName.value = baseName ? `${baseName} (kopie)` : "";
  newPromptCopyLabel.textContent = baseName
    ? `Kopie vybraného profilu („${baseName}“)`
    : "Kopie vybraného profilu";
  newPromptForm.elements.newPromptSource.value = "copy";
  newPromptError.hidden = true;
  newPromptDialog.hidden = false;
  newPromptName.focus();
  newPromptName.select();
}

function submitNewPromptDialog(event) {
  event.preventDefault();
  const name = newPromptName.value.trim();
  if (!name) {
    newPromptError.textContent = "Zadej název profilu.";
    newPromptError.hidden = false;
    return;
  }
  const blank = newPromptForm.elements.newPromptSource.value === "blank";
  try {
    saveCurrentPromptPresetLocally({
      mode: "create",
      name,
      draft: blank
        ? {
            wp_id: activePromptWpId(),
            note: "",
            system_prompt: "",
            user_prompt_template: BLANK_USER_PROMPT_TEMPLATE,
            placeholders: {},
          }
        : null,
    });
  } catch (error) {
    newPromptError.textContent = error.message;
    newPromptError.hidden = false;
    return;
  }
  newPromptDialog.hidden = true;
  setPromptEditMode(true);
  setPromptPresetStatus("Nový lokální profil je vytvořený. Uprav ho a potvrď tlačítkem Uložit.", "success");
  systemPrompt.focus();
}

function setPromptPresetStatus(message, variant = "") {
  if (!promptPresetStatus) {
    return;
  }
  promptPresetStatus.textContent = message || "";
  promptPresetStatus.classList.toggle("success", variant === "success");
  promptPresetStatus.classList.toggle("error", variant === "error");
}

function removeLocalPromptPreset(presetId) {
  if (!presetId || !localPromptPresets.some((preset) => preset.id === presetId)) {
    return;
  }
  localPromptPresets = localPromptPresets.filter((preset) => preset.id !== presetId);
  persistLocalPromptPresets();
}

function createLocalPromptPresetId() {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `${LOCAL_PROMPT_PREFIX}${Date.now().toString(36)}-${randomPart}`;
}

// Query string carrying this browser's owner id, so the server can mark which
// shared records are this browser's own ("mine") without revealing other owners.
function ownerQuery() {
  return new URLSearchParams({ owner_id: getBrowserOwnerId() }).toString();
}

function getBrowserOwnerId() {
  let ownerId = "";
  try {
    ownerId = localStorage.getItem(BROWSER_OWNER_ID_STORAGE_KEY) || "";
  } catch {
    ownerId = "";
  }
  if (!ownerId) {
    ownerId = generateBrowserOwnerId();
    try {
      localStorage.setItem(BROWSER_OWNER_ID_STORAGE_KEY, ownerId);
    } catch {
      // localStorage may be unavailable; fall back to an in-memory id for this session.
    }
  }
  return ownerId;
}

// The typed shared admin password for a request without a body. It goes in a
// header, never the URL, which ends up in access logs.
function adminPasswordHeaders() {
  const password = llmUnlockPassword.value.trim();
  return password ? { "X-Admin-Password": password } : {};
}

function generateBrowserOwnerId() {
  if (window.crypto?.randomUUID) {
    return `owner-${window.crypto.randomUUID()}`;
  }
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `owner-${Date.now().toString(36)}-${randomPart}`;
}

function isOwnedServerPromptPreset(presetId) {
  if (!isServerPromptPreset(presetId)) {
    return false;
  }
  const preset = promptPresets.find((item) => item.id === presetId);
  return Boolean(preset?.mine);
}

function loadLocalPromptPresets() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_PROMPT_PRESETS_STORAGE_KEY) || "[]");
    return Array.isArray(raw) ? raw.map(normalizeLocalPromptPreset).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function normalizeLocalPromptPreset(item) {
  if (!item || typeof item !== "object") {
    return null;
  }
  const id = String(item.id || "");
  const name = String(item.name || "").trim();
  if (!id || id.startsWith("draft-") || !name) {
    return null;
  }
  const normalized = {
    id,
    name,
    wp_id: String(item.wp_id || appSettings.default_wp || ""),
    note: String(item.note || ""),
    system_prompt: String(item.system_prompt || ""),
    user_prompt_template: String(item.user_prompt_template || ""),
    // Inline placeholder defs are passed through as-is; the inline def editor
    // (14d) mutates them and persists via persistLocalPromptPresets().
    placeholders: item.placeholders && typeof item.placeholders === "object" && !Array.isArray(item.placeholders)
      ? item.placeholders
      : {},
  };
  if (Object.prototype.hasOwnProperty.call(item, "query_transform")) {
    normalized.query_transform = item.query_transform;
  }
  return normalized;
}

function persistLocalPromptPresets() {
  localStorage.setItem(LOCAL_PROMPT_PRESETS_STORAGE_KEY, JSON.stringify(localPromptPresets));
}

function resetPromptEditors() {
  resetPromptEditorValues();
  renderPromptPresets(defaultPromptPresetId(settingsWpScope()));
}

function resetPromptEditorValues() {
  promptEditMode = false;
  activePromptPresetId = defaultPromptPresetId(settingsWpScope());
  const defaultPrompt = getPromptPresetById(defaultPromptPresetId(settingsWpScope()));
  if (defaultPrompt) {
    promptName.value = defaultPrompt.name || "";
    promptNote.value = defaultPrompt.note || "";
    systemPrompt.value = defaultPrompt.system_prompt || "";
    userPromptTemplate.value = defaultPrompt.user_prompt_template || "";
    renderPlaceholderControls();
    updatePromptTemplateWarning();
  } else {
    promptName.value = "";
    promptNote.value = "";
  }
}

async function deleteServerPromptPreset(presetId) {
  const params = new URLSearchParams({ owner_id: getBrowserOwnerId() });
  const response = await fetch(
    `prompt-presets/${encodeURIComponent(presetId)}?${params.toString()}`,
    { method: "DELETE", headers: adminPasswordHeaders() },
  );
  if (!response.ok && response.status !== 404) {
    const data = await safeJson(response);
    throw new Error(data.detail || "Prompt preset delete failed");
  }
}

function confirmPromptDelete(presetId) {
  const name = getPromptPresetById(presetId)?.name || "";
  let detail = "Tuto akci nelze vrátit zpět.";
  if (isServerPromptPreset(presetId)) {
    detail = isOwnedServerPromptPreset(presetId)
      ? "Profil je sdílený, zmizí i ostatním uživatelům. Tuto akci nelze vrátit zpět."
      : "Profil patří jinému uživateli a zmizí všem, i jeho autorovi. Tuto akci nelze vrátit zpět.";
  }
  return window.confirm(`Smazat profil „${name}“?\n\n${detail}`);
}

async function deleteSelectedPromptPreset() {
  if (!confirmPromptDelete(promptPreset.value)) {
    return;
  }
  if (isLocalPromptPreset(promptPreset.value)) {
    localPromptPresets = localPromptPresets.filter((preset) => preset.id !== promptPreset.value);
    persistLocalPromptPresets();
    resetPromptEditors();
    setPromptPresetStatus("Lokální profil byl smazán.", "success");
    return;
  }
  if (!isServerPromptPreset(promptPreset.value)) {
    return;
  }
  await deleteServerPromptPreset(promptPreset.value);
  resetPromptEditors();
  setPromptPresetStatus("Sdílený profil byl smazán.", "success");
  await loadPromptPresets(defaultPromptPresetId(settingsWpScope()));
}

// Collection options are scoped to the active WP. Each WP currently has a
// single collection, but the data model already supports several per WP.
function populateCollections(currentCollection) {
  const wp = getWpConfig(activeWpId);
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

function currentUsesSources() {
  return collectionUsesSources(retrievalCollection.value);
}

// The retriever whose options are drawn and their values. "Bez zdrojů" keeps
// the last retriever, so its values come back with a collection.
let retrievalOptionState = { retriever: null, values: {} };

function retrieverDescriptors() {
  return appSettings.retrieval?.retrievers || [];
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
function syncRetrievalOptionsToCollection(values = null) {
  const selected = parseCollectionKey(retrievalCollection.value);
  const retrieverId = selected?.retriever ?? retrievalOptionState.retriever
    ?? parseCollectionKey(wpDefaultCollectionKey(getWpConfig(activeWpId)))?.retriever ?? null;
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
function snapshotRetrieval({ retriever, collection, top_k: count, options }) {
  return { retriever, collection, top_k: count, options };
}

// What the request sends as `retrieval`: the selected collection's retriever,
// the shown options and no reranker (the browser never offers one).
function currentRetrievalPayload() {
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
function applyRetrievalSettings(retrieval, useSources) {
  const saved = retrieval || {};
  const wp = getWpConfig(activeWpId);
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
function activePromptUsesSources() {
  return promptUsesSources(
    { systemPrompt: systemPrompt.value, userPromptTemplate: userPromptTemplate.value },
    appSettings.prompt_defaults,
  );
}

// Retrieval-only controls are pointless without sources, and a prompt without
// {retrieved_snippets} holds Kolekce on "Bez zdrojů". The conversation twins
// follow the main controls.
function updateSourceModeUi() {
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
function syncCollectionWithPrompt() {
  const preset = getPromptPresetById(activePromptPresetId);
  const usesSources = !preset || presetWpId(preset) !== activeWpId || activePromptUsesSources();
  if (!usesSources) {
    if (currentUsesSources()) {
      collectionBeforePromptLock = { wpId: activeWpId, collection: retrievalCollection.value };
      populateCollections(NO_SOURCES_COLLECTION);
      return;
    }
    collectionBeforePromptLock ??= { wpId: activeWpId, collection: NO_SOURCES_COLLECTION };
  } else if (collectionBeforePromptLock !== null) {
    const previous = collectionBeforePromptLock;
    collectionBeforePromptLock = null;
    populateCollections(
      previous.wpId === activeWpId ? previous.collection : wpDefaultCollectionKey(getWpConfig(activeWpId)),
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
  const publicModels = providerPublicModels(provider, appSettings);
  if (publicModels.length > 0) {
    llmPolicyNote.textContent = `Bez admin přístupu jsou pro ${providerLabel} dostupné aktuálně načtené veřejné modely: ${publicModels.join(", ")}.`;
    return;
  }
  llmPolicyNote.textContent = `Pro ${providerLabel} zadej API klíč v Nastavení, nebo nastav veřejné modely v .env.`;
}

function nullableNumber(value) {
  if (value === "") {
    return null;
  }
  return Number(value);
}

function formatErrorDetail(detail) {
  return formatRequestErrorDetail(detail);
}

function requestError(detail, fallback) {
  const error = new Error(formatErrorDetail(detail || fallback));
  error.detail = detail;
  return error;
}

function nullableInteger(value) {
  if (value === "") {
    return null;
  }
  return Number.parseInt(value, 10);
}

function nullableString(value) {
  const trimmed = String(value || "").trim();
  return trimmed ? trimmed : null;
}

function isStorageQuotaError(error) {
  const message = String(error?.message || "").toLowerCase();
  return (
    error?.name === "QuotaExceededError" ||
    error?.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    error?.code === 22 ||
    error?.code === 1014 ||
    message.includes("quota")
  );
}

function trySetLocalStorageJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (error) {
    if (!isStorageQuotaError(error)) {
      throw error;
    }
    return false;
  }
}

let conversationStorageFailure = "";
const storageSaveSucceeded = new Map();

function refreshConversationStorageStatus() {
  if (!conversationStorageStatus || !conversationStorageStatusText) {
    return;
  }
  let legacyHistory = "";
  try {
    legacyHistory = localStorage.getItem(LEGACY_HISTORY_STORAGE_KEY) || "";
  } catch {
    // Storage access itself may be disabled. The write failure below remains visible.
  }
  const messages = [];
  if (conversationStorageFailure) {
    messages.push(conversationStorageFailure);
  }
  if (legacyHistory) {
    const sizeMiB = approximateLocalStorageMiB(legacyHistory).toFixed(1);
    messages.push(
      `Stará, už nezobrazovaná historie zabírá přibližně ${sizeMiB} MiB. `
      + "Před smazáním ji můžete exportovat.",
    );
  }
  conversationStorageStatus.hidden = messages.length === 0;
  conversationStorageStatusText.textContent = messages.join(" ");
  if (legacyHistoryStorageActions) {
    legacyHistoryStorageActions.hidden = !legacyHistory;
  }
}

function reportStorageSaveFailure(key, label) {
  const message = "Změny se nepodařilo uložit: úložiště prohlížeče je plné. Žádná starší položka nebyla smazána. Otevřete Úložiště a uvolněte místo.";
  console.warn(`[rag-avatar] Could not save ${label}; browser localStorage quota is full. Existing entries were preserved.`);
  if (key === CONVERSATION_STORAGE_KEY) {
    conversationStorageFailure = message;
    refreshConversationStorageStatus();
  } else if (statusEl) {
    statusEl.className = "status error";
    statusEl.textContent = message;
  }
}

function clearStorageSaveFailure(key) {
  if (key !== CONVERSATION_STORAGE_KEY || !conversationStorageFailure) {
    return;
  }
  conversationStorageFailure = "";
  refreshConversationStorageStatus();
}

function compactStoredChunk(chunk) {
  if (!chunk || typeof chunk !== "object") {
    return chunk;
  }
  return {
    ...chunk,
    text: shortenText(chunk.text || "", COMPACT_STORED_CHUNK_TEXT_LIMIT),
  };
}

// Persisted history keeps only what a source card needs — the name + link (from
// metadata) and the score — never the passage text, which is by far the largest
// field. The live in-memory view (currentRetrievedChunks) still has full text;
// this only strips the localStorage copy. Detail/loaded-from-history source
// cards therefore show title + link + score, but no excerpt/highlighting.
function stripStoredChunkText(chunk) {
  if (!chunk || typeof chunk !== "object") {
    return chunk;
  }
  const metadata = { ...(chunk.metadata || {}) };
  delete metadata.original_text;
  return { ...chunk, text: "", metadata };
}

function compactStoredHistoryEntry(entry) {
  return {
    ...entry,
    retrieved_chunks: (entry.retrieved_chunks || []).map(compactStoredChunk),
    omitted_chunks: [],
  };
}

function historyEntryWp(entry) {
  return resolveWpId(entry?.settings?.wp_id);
}

// There is no entry-count cap. When localStorage fills up nothing is
// evicted: the entry waits in `storagePendingSaves` and the storage dialog asks
// the user what to free (see "Browser storage pressure" below).
function saveHistoryEntriesSafely(entries) {
  return saveEntryListSafely(HISTORY_STORAGE_KEY, entries, compactStoredHistoryEntry, "history entries");
}

function compactStoredConversation(entry) {
  return compactConversationForStorage(entry, {
    chunkTextLimit: COMPACT_STORED_CHUNK_TEXT_LIMIT,
  });
}

function saveEntryListSafely(key, entries, compactEntry, label) {
  if (!usesBrowserHistory()) {
    // The server copy is written in the background; a refused save is reported then.
    storageSaveSucceeded.set(key, true);
    return pageHistory.save(historyKindForKey(key), entries, compactEntry);
  }
  const result = saveJsonEntryList(localStorage, key, entries, compactEntry);
  if (result.saved) {
    storageSaveSucceeded.set(key, true);
    storagePendingSaves.delete(key);
    clearStorageSaveFailure(key);
    scheduleStoragePressureRefresh(key);
    return result.entries;
  }

  storageSaveSucceeded.set(key, false);
  storagePendingSaves.set(key, (Array.isArray(entries) ? entries : []).map(compactEntry));
  reportStorageSaveFailure(key, label);
  scheduleStoragePressureRefresh(key);
  return result.entries;
}

// ---------------------------------------------------------------------------
// Browser storage pressure. localStorage is ~5 MiB; when history and
// conversations approach it, the user is told how the space is used and asked
// what to free. Nothing is ever dropped silently: a list that does not fit is
// kept in `storagePendingSaves` (in memory only) until the user frees space.
// ---------------------------------------------------------------------------

const storagePendingSaves = new Map(); // storage key -> list that did not fit
const STORAGE_KEYS_TRACKED = new Set([HISTORY_STORAGE_KEY, CONVERSATION_STORAGE_KEY]);
const storageManualSelection = new Set(); // "h:<id>" / "c:<id>"
let storageRefreshTimer = null;
let storageAutoOpened = false;

function storageWorkingList(key) {
  if (storagePendingSaves.has(key)) {
    return storagePendingSaves.get(key);
  }
  return key === HISTORY_STORAGE_KEY ? getHistoryEntries() : getConversationEntries();
}

function measureStorage() {
  let otherBytes = 0;
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (STORAGE_KEYS_TRACKED.has(key)) {
        continue;
      }
      otherBytes += textBytes(key) + textBytes(localStorage.getItem(key));
    }
  } catch {
    // Storage may be unavailable; report what we can.
  }
  const history = storageWorkingList(HISTORY_STORAGE_KEY);
  const conversations = storageWorkingList(CONVERSATION_STORAGE_KEY);
  const historyStats = historyBreakdown(history);
  const conversationStats = conversationBreakdown(conversations);
  const used = otherBytes + historyStats.total + conversationStats.total;
  return {
    history,
    conversations,
    historyStats,
    conversationStats,
    otherBytes,
    used,
    pressure: storagePressure(used),
  };
}

function scheduleStoragePressureRefresh(key) {
  if (key && !STORAGE_KEYS_TRACKED.has(key)) {
    return;
  }
  // Streaming rewrites the conversation on every update; measure once it settles.
  window.clearTimeout(storageRefreshTimer);
  storageRefreshTimer = window.setTimeout(() => refreshStoragePressure({ autoOpen: true }), 300);
}

function storageUsageText(measured) {
  const percent = Math.round((measured.used / STORAGE_BUDGET_BYTES) * 100);
  return `${formatMiB(measured.used)} z ${formatMiB(STORAGE_BUDGET_BYTES)} (${percent} %)`;
}

function refreshStoragePressure({ autoOpen = false } = {}) {
  if (!usesBrowserHistory()) {
    // The browser budget does not apply to history on the server or in the page.
    if (storagePressureNotice) {
      storagePressureNotice.hidden = true;
    }
    if (historyStorageButton) {
      historyStorageButton.textContent = "Úložiště";
      historyStorageButton.title = "Kam se ukládá historie a konverzace";
    }
    if (storageDialog.open) {
      renderStorageDialog();
    }
    return;
  }
  const measured = measureStorage();
  const pending = storagePendingSaves.size > 0;
  if (storagePressureNotice) {
    storagePressureNotice.hidden = !pending && measured.pressure === "ok";
    storagePressureText.textContent = pending
      ? "Poslední změna se nevešla do úložiště prohlížeče a zatím není uložena. Uvolněte místo."
      : `Úložiště prohlížeče je téměř plné: ${storageUsageText(measured)}. Než se zaplní, uvolněte místo.`;
  }
  if (historyStorageButton) {
    historyStorageButton.textContent = `Úložiště ${Math.round((measured.used / STORAGE_BUDGET_BYTES) * 100)} %`;
    historyStorageButton.title = "Kolik místa v prohlížeči zabírá historie a konverzace, a jak ho uvolnit";
  }
  if (measured.pressure === "ok" && !pending) {
    storageAutoOpened = false;
  } else if (autoOpen && !storageAutoOpened && (pending || measured.pressure === "critical") && !storageDialog.open) {
    storageAutoOpened = true;
    storageDialog.showModal();
  }
  if (storageDialog.open) {
    renderStorageDialog(measured);
  }
}

function storageRow(label, bytes, { sub = false, count = null } = {}) {
  return `<tr class="${sub ? "sub" : "head"}"><td>${escapeHtml(label)}</td><td class="num">${count === null ? "" : count}</td><td class="num">${formatMiB(bytes)}</td></tr>`;
}

function storagePlan(action, param) {
  const historyKey = HISTORY_STORAGE_KEY;
  const conversationKey = CONVERSATION_STORAGE_KEY;
  const plans = {
    "history-reasoning": [historyKey, (list) => stripHistoryReasoning(list, param), "reasoning z historie"],
    "history-shared": [historyKey, (list) => withoutSharedEntries(list), "lokální kopie sdílených položek"],
    "history-oldest": [historyKey, (list) => dropOldest(list, param), "nejstarší položky historie"],
    "conversation-reasoning": [
      conversationKey,
      (list) => stripConversationReasoning(list, param),
      "reasoning z konverzací",
    ],
    "conversation-oldest": [conversationKey, (list) => dropOldest(list, param), "nejstarší konverzace"],
  };
  const [key, transform, label] = plans[action];
  const before = storageWorkingList(key);
  const next = transform(before);
  return { key, before, next, label, freed: bytesFreed(before, next), removed: before.length - next.length };
}

function renderStorageDialog(measured = null) {
  renderHistoryModeSection();
  const browser = usesBrowserHistory();
  if (storageBrowserSection) {
    storageBrowserSection.hidden = !browser;
  }
  if (!browser) {
    storageSummary.textContent = historyMode === "none"
      ? "Historie se neukládá: vydrží jen do zavření nebo obnovení stránky."
      : "Historie a konverzace se ukládají u tvého účtu na serveru.";
    return;
  }
  measured ??= measureStorage();
  const { historyStats: h, conversationStats: c } = measured;
  const fraction = Math.min(1, measured.used / STORAGE_BUDGET_BYTES);
  storageSummary.textContent = `Využito ${storageUsageText(measured)}. Odhad: prohlížeč dává stránce zhruba 5 MiB.`;
  storageMeterFill.style.width = `${(fraction * 100).toFixed(1)}%`;
  storageMeterFill.dataset.pressure = measured.pressure;
  storagePendingWarning.hidden = storagePendingSaves.size === 0;
  storageBreakdown.innerHTML = `<table>
    <thead><tr><th>Co</th><th class="num">Položek</th><th class="num">Místo</th></tr></thead>
    <tbody>
      ${storageRow("Historie", h.total, { count: h.count })}
      ${storageRow("odpovědi", h.answers, { sub: true })}
      ${storageRow("reasoning", h.reasoning, { sub: true })}
      ${storageRow("zdroje", h.sources, { sub: true })}
      ${storageRow("nastavení u položek", h.settings, { sub: true })}
      ${storageRow("ostatní (otázky, rozpočty tokenů, metadata)", h.other, { sub: true })}
      ${storageRow("z toho sdílené položky (už započteno výše)", h.sharedBytes, { sub: true, count: h.sharedCount })}
    </tbody><tbody>
      ${storageRow("Konverzace", c.total, { count: c.count })}
      ${storageRow("texty zpráv", c.text, { sub: true })}
      ${storageRow("reasoning", c.reasoning, { sub: true })}
      ${storageRow("zdroje", c.sources, { sub: true })}
      ${storageRow("nastavení (u konverzace a zpráv)", c.settings, { sub: true })}
      ${storageRow("ostatní (souhrny, metadata)", c.other, { sub: true })}
    </tbody><tbody>
      ${storageRow("Ostatní (nastavení, prompty, stará historie)", measured.otherBytes)}
    </tbody></table>`;

  for (const row of storageActions.querySelectorAll(".storage-action")) {
    const plan = storagePlan(row.dataset.action, Number(row.querySelector("[data-param]")?.value));
    row.querySelector("[data-hint]").textContent = plan.removed
      ? `Dotčených položek: ${plan.removed}, uvolní ${formatMiB(plan.freed)}.`
      : `Uvolní ${formatMiB(plan.freed)}.`;
    row.querySelector("[data-run]").disabled = plan.freed === 0 && plan.removed === 0;
  }

  const rows = rankBySize([
    ...measured.history.map((entry) => ({
      ref: `h:${entry.id}`,
      kind: "Historie",
      label: shortenText(entry.question, 70) || "(bez otázky)",
      bytes: jsonBytes(entry),
    })),
    ...measured.conversations.map((entry) => ({
      ref: `c:${entry.id}`,
      kind: "Konverzace",
      label: conversationDisplayTitle(entry),
      bytes: jsonBytes(entry),
    })),
  ]);
  const known = new Set(rows.map((row) => row.ref));
  for (const ref of [...storageManualSelection]) {
    if (!known.has(ref)) {
      storageManualSelection.delete(ref);
    }
  }
  storageManualList.innerHTML = rows.length
    ? rows
        .map(
          (row) => `<label class="storage-manual-row">
            <input type="checkbox" data-ref="${escapeHtml(row.ref)}"${storageManualSelection.has(row.ref) ? " checked" : ""} />
            <span><span class="kind">${row.kind}</span>${escapeHtml(row.label)}</span>
            <span class="size">${formatMiB(row.bytes)}</span>
          </label>`,
        )
        .join("")
    : '<p class="storage-hint" style="padding:8px 10px">Nic uloženo.</p>';
  const selectedBytes = rows.filter((row) => storageManualSelection.has(row.ref)).reduce((sum, row) => sum + row.bytes, 0);
  storageManualCount.textContent = storageManualSelection.size
    ? `Vybráno ${storageManualSelection.size} (${formatMiB(selectedBytes)})`
    : "";
  storageManualDelete.disabled = storageManualSelection.size === 0;
}

// Writes a freed-up list back, then repaints whatever shows it.
function commitStorageChange(changes) {
  for (const [key, list] of changes) {
    if (key === HISTORY_STORAGE_KEY) {
      const saved = saveHistoryEntriesSafely(list);
      if (!list.some((entry) => entry.id === selectedHistoryId)) {
        selectedHistoryId = saved[0]?.id ?? null;
      }
      for (const id of [...selectedShareIds]) {
        if (!saved.some((entry) => entry.id === id)) {
          selectedShareIds.delete(id);
        }
      }
    } else {
      const saved = setConversationEntries(list);
      if (!saved.some((entry) => entry.id === selectedConversationId)) {
        selectedConversationId = saved[0]?.id ?? null;
        conversationSourcesView = null;
        conversationSelectedAssistantIndex = null;
      }
    }
  }
  renderHistory();
  if (activeAppMode === APP_MODE_CONVERSATION && changes.some(([key]) => key === CONVERSATION_STORAGE_KEY)) {
    renderConversationWorkspace();
  }
  refreshStoragePressure();
}

storageActions?.addEventListener("click", (event) => {
  const run = event.target.closest("[data-run]");
  if (!run) {
    return;
  }
  const row = run.closest(".storage-action");
  const plan = storagePlan(row.dataset.action, Number(row.querySelector("[data-param]")?.value));
  const what = plan.removed ? `${plan.removed} položek (${plan.label})` : plan.label;
  if (!window.confirm(`Smazat ${what}? Uvolní ${formatMiB(plan.freed)}. Tuto akci nelze vrátit zpět.`)) {
    return;
  }
  commitStorageChange([[plan.key, plan.next]]);
});
storageActions?.addEventListener("input", () => renderStorageDialog());

storageManualList?.addEventListener("change", (event) => {
  const box = event.target.closest("input[data-ref]");
  if (!box) {
    return;
  }
  if (box.checked) {
    storageManualSelection.add(box.dataset.ref);
  } else {
    storageManualSelection.delete(box.dataset.ref);
  }
  renderStorageDialog();
});

storageManualDelete?.addEventListener("click", () => {
  const idsOf = (prefix) =>
    [...storageManualSelection].filter((ref) => ref.startsWith(prefix)).map((ref) => Number(ref.slice(2)));
  const historyIds = idsOf("h:");
  const conversationIds = idsOf("c:");
  if (!window.confirm(`Smazat vybrané položky (${storageManualSelection.size})? Tuto akci nelze vrátit zpět.`)) {
    return;
  }
  const changes = [];
  if (historyIds.length) {
    changes.push([HISTORY_STORAGE_KEY, dropByIds(storageWorkingList(HISTORY_STORAGE_KEY), historyIds)]);
  }
  if (conversationIds.length) {
    changes.push([
      CONVERSATION_STORAGE_KEY,
      dropByIds(storageWorkingList(CONVERSATION_STORAGE_KEY), conversationIds),
    ]);
  }
  storageManualSelection.clear();
  commitStorageChange(changes);
});

storageExportPending?.addEventListener("click", () => {
  const payload = {};
  for (const [key, list] of storagePendingSaves) {
    payload[key] = list;
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `czdemos4ai-unsaved-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
});

function openStorageDialog() {
  renderStorageDialog();
  if (!storageDialog.open) {
    storageDialog.showModal();
  }
}

// ---------------------------------------------------------------------------
// Where history is kept. Without accounts it is always the browser. With an
// account the user picks server (default), browser or none; switching never
// moves or deletes anything, it only changes where new entries go and which
// list is shown. See docs/accounts.md#history.
// ---------------------------------------------------------------------------

function usesBrowserHistory() {
  return historyMode === "browser";
}

function historyKindForKey(key) {
  return key === HISTORY_STORAGE_KEY ? "history" : "conversation";
}

function historyModeChoiceAvailable() {
  return Boolean(currentAccount.enabled && currentAccount.user);
}

// The mode to use for this page. Until the user chooses, a browser that already
// holds history keeps showing it, and the notice above "Moje historie" offers
// the server; a browser with nothing in it starts on the server.
function accountHistoryMode(account = currentAccount) {
  if (!account?.enabled || !account.user) {
    return "browser";
  }
  const holds = browserHoldsHistory(
    readBrowserEntries(HISTORY_STORAGE_KEY),
    readBrowserEntries(CONVERSATION_STORAGE_KEY),
  );
  return defaultHistoryMode(account.user.history_mode, holds);
}

let historyPageHiding = false;

async function historyRequest(method, url, body) {
  const response = await fetch(url, {
    method,
    // While the tab closes, only a keepalive request still goes out (small ones only).
    keepalive: historyPageHiding,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401) {
    goToLogin();
  }
  const data = response.status === 204 ? {} : await safeJson(response);
  if (!response.ok) {
    const error = requestError(data.detail, "Historii na serveru se nepodařilo uložit.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function reportServerHistoryError(error, { kind, deleted }) {
  const message = error.status === 413
    ? error.message
    : `${deleted ? "Smazání" : "Uložení"} historie na serveru se nepovedlo: ${error.message}`;
  console.warn(`[rag-avatar] Server history ${deleted ? "delete" : "save"} failed`, error);
  setHistoryModeStatus(message, "error");
  if (kind === "conversation") {
    conversationStorageFailure = message;
    refreshConversationStorageStatus();
  } else if (statusEl) {
    statusEl.hidden = false;
    statusEl.className = "status error";
    statusEl.textContent = message;
  }
}

function newServerHistoryStore() {
  return new PageHistoryStore({
    request: historyRequest,
    onError: reportServerHistoryError,
    onSaved: ({ kind }) => {
      if (kind === "conversation") {
        clearStorageSaveFailure(CONVERSATION_STORAGE_KEY);
      }
    },
    onUsage: (usage) => {
      serverHistoryUsageData = usage;
      if (storageDialog.open) {
        renderHistoryModeSection();
      }
    },
  });
}

// `initial`: the first switch from "pending" once /settings is known. Entries
// made before that (rare: only while the page was still loading) are kept.
async function activateHistoryMode(mode, { initial = false } = {}) {
  const earlier = pageHistory;
  historyMode = mode;
  const conversationStorageHint = document.querySelector("#conversationStorageHint");
  if (conversationStorageHint) {
    conversationStorageHint.textContent = storageHintText(mode);
  }
  serverHistoryUsageData = null;
  if (mode === "server") {
    pageHistory = newServerHistoryStore();
    if (initial) {
      pageHistory.items = { history: [...earlier.items.history], conversation: [...earlier.items.conversation] };
    }
    try {
      await pageHistory.load();
    } catch (error) {
      reportServerHistoryError(
        { status: error.status, message: `načtení se nepovedlo (${error.message})` },
        { kind: "history", deleted: false },
      );
    }
  } else if (mode === "none") {
    pageHistory = initial ? earlier : new PageHistoryStore();
  } else {
    pageHistory = new PageHistoryStore();
    if (initial) {
      for (const key of [HISTORY_STORAGE_KEY, CONVERSATION_STORAGE_KEY]) {
        const made = earlier.get(historyKindForKey(key));
        if (made.length) {
          const kept = entriesMissingOnServer(readBrowserEntries(key), made);
          const compact = key === HISTORY_STORAGE_KEY ? compactStoredHistoryEntry : compactStoredConversation;
          saveEntryListSafely(key, [...made, ...kept], compact, "history entries");
        }
      }
    }
  }
  refreshStoragePressure();
}

function setHistoryModeStatus(message, variant = "") {
  if (historyModeStatus) {
    setAccountStatus(historyModeStatus, message, variant);
  }
}

function renderAccountHistoryMode() {
  const line = document.querySelector("#accountHistoryMode");
  if (line) {
    line.textContent = HISTORY_MODE_SHORT[historyMode] || HISTORY_MODE_SHORT[accountHistoryMode()];
  }
}

// Browser entries the server copy lacks, for the "Nahrát" button.
function browserEntriesMissingOnServer() {
  return {
    history: entriesMissingOnServer(readBrowserEntries(HISTORY_STORAGE_KEY), pageHistory.get("history")),
    conversations: entriesMissingOnServer(
      readBrowserEntries(CONVERSATION_STORAGE_KEY),
      pageHistory.get("conversation"),
    ),
  };
}

function renderHistoryModeSection() {
  const available = historyModeChoiceAvailable();
  if (storageTitle) {
    storageTitle.textContent = available ? "Úložiště historie" : "Úložiště prohlížeče";
  }
  if (!historyModeSection) {
    return;
  }
  historyModeSection.hidden = !available;
  if (!available) {
    return;
  }
  for (const input of historyModeOptions.querySelectorAll("input[name=historyMode]")) {
    input.checked = input.value === historyMode;
  }
  for (const note of historyModeOptions.querySelectorAll("[data-mode-note]")) {
    note.textContent = HISTORY_MODE_NOTES[note.dataset.modeNote] || "";
  }
  serverHistoryUsage.hidden = historyMode !== "server";
  serverHistoryUsage.textContent = historyUsageText(serverHistoryUsageData);
  const missing = historyMode === "server" && pageHistory.loaded ? browserEntriesMissingOnServer() : null;
  if (missing) {
    missing.conversations = conversationsWithMessages(missing.conversations);
  }
  const count = missing ? missing.history.length + missing.conversations.length : 0;
  historyImportBox.hidden = count === 0;
  historyImportText.textContent = count
    ? `Dotazů: ${missing.history.length}, konverzací: ${missing.conversations.length}, které na serveru nejsou. Nahrají se k historii na serveru a kopie v prohlížeči zůstane.`
    : "";
}

function historyBusy() {
  return Boolean(activeQueryController || activeConversationController);
}

// Saves the user's choice and shows the chosen store. `importBrowser` first
// copies this browser's history to the server (the notice's "Ukládat na server").
// Returns the status message, or throws.
async function saveHistoryModeChoice(mode, { importBrowser = false } = {}) {
  if (historyBusy() && mode !== historyMode) {
    throw new Error("Počkej, až se dokončí rozpracovaná odpověď, a pak volbu změň.");
  }
  await accountRequest("me/prefs", { method: "PUT", body: { history_mode: mode } });
  currentAccount.user.history_mode = mode;
  let imported = null;
  if (importBrowser) {
    imported = await accountRequest("me/history/import", {
      method: "POST",
      body: {
        history: readBrowserEntries(HISTORY_STORAGE_KEY),
        conversations: conversationsWithMessages(readBrowserEntries(CONVERSATION_STORAGE_KEY)),
      },
    });
  }
  if (mode !== historyMode) {
    // Changes still on their way to the server go out before the switch.
    await pageHistory.flush();
    await activateHistoryMode(mode);
    selectedHistoryId = null;
    selectedShareIds.clear();
    selectedConversationId = null;
    conversationSourcesView = null;
    conversationSelectedAssistantIndex = null;
    renderConversationWorkspace();
    if (conversationSettingsActive) {
      applyConversationSettings(ensureSelectedConversation());
    }
  }
  renderHistory();
  renderAccountHistoryMode();
  renderHistoryBrowserNotice();
  const message = `Historie se teď ukládá ${HISTORY_MODE_SHORT[mode]}.`;
  return imported ? `${message} ${formatHistoryImport(imported)}` : message;
}

async function changeHistoryMode(mode) {
  if (mode === historyMode) {
    return;
  }
  historyModeOptions.querySelectorAll("input").forEach((input) => {
    input.disabled = true;
  });
  try {
    setHistoryModeStatus(await saveHistoryModeChoice(mode), "success");
  } catch (error) {
    setHistoryModeStatus(error.message, "error");
  } finally {
    historyModeOptions.querySelectorAll("input").forEach((input) => {
      input.disabled = false;
    });
    renderStorageDialog();
  }
}

// --- The notice above "Moje historie" about history in this browser -------

const HISTORY_UPLOAD_DISMISSED_KEY = "czdemos4ai-history-upload-dismissed";
const historyBrowserNotice = document.querySelector("#historyBrowserNotice");
const historyBrowserNoticeText = document.querySelector("#historyBrowserNoticeText");
const historyBrowserNoticePrimary = document.querySelector("#historyBrowserNoticePrimary");
const historyBrowserNoticeSecondary = document.querySelector("#historyBrowserNoticeSecondary");
let historyBrowserNoticeKind = null;

function historyUploadDismissed() {
  try {
    return localStorage.getItem(HISTORY_UPLOAD_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

// Reads the browser lists, so it runs when the dialog opens or the mode changes,
// not on every render of the list.
function renderHistoryBrowserNotice() {
  if (!historyBrowserNotice) {
    return;
  }
  let notice = null;
  if (historyModeChoiceAvailable() && activeHistoryTab === "mine") {
    notice = browserHistoryNotice({
      chosenMode: currentAccount.user.history_mode,
      mode: historyMode,
      browser: historyMode === "browser"
        ? { history: readBrowserEntries(HISTORY_STORAGE_KEY), conversations: readBrowserEntries(CONVERSATION_STORAGE_KEY) }
        : null,
      missing: historyMode === "server" && pageHistory.loaded ? browserEntriesMissingOnServer() : null,
      uploadDismissed: historyUploadDismissed(),
    });
  }
  historyBrowserNoticeKind = notice?.kind || null;
  historyBrowserNotice.hidden = !notice;
  if (notice) {
    historyBrowserNoticeText.textContent = notice.text;
    historyBrowserNoticePrimary.textContent = notice.primary;
    historyBrowserNoticeSecondary.textContent = notice.secondary;
  }
}

async function runHistoryBrowserNoticeAction(primary) {
  const kind = historyBrowserNoticeKind;
  if (kind === "upload" && !primary) {
    try {
      localStorage.setItem(HISTORY_UPLOAD_DISMISSED_KEY, "1");
    } catch {
      // Not remembered; the notice comes back next time.
    }
    historyBrowserNotice.hidden = true;
    return;
  }
  historyBrowserNoticePrimary.disabled = true;
  historyBrowserNoticeSecondary.disabled = true;
  try {
    let message;
    if (kind === "choose") {
      message = await saveHistoryModeChoice(primary ? "server" : "browser", { importBrowser: primary });
    } else {
      message = await importBrowserHistory();
    }
    setHistoryShareStatus(message, "success");
  } catch (error) {
    setHistoryShareStatus(error.message, "error");
  } finally {
    historyBrowserNoticePrimary.disabled = false;
    historyBrowserNoticeSecondary.disabled = false;
    renderHistoryBrowserNotice();
  }
}

historyBrowserNoticePrimary?.addEventListener("click", () => runHistoryBrowserNoticeAction(true));
historyBrowserNoticeSecondary?.addEventListener("click", () => runHistoryBrowserNoticeAction(false));

// Copies browser entries the server lacks; returns the status message.
async function importBrowserHistory() {
  const missing = browserEntriesMissingOnServer();
  missing.conversations = conversationsWithMessages(missing.conversations);
  await pageHistory.flush();
  const result = await accountRequest("me/history/import", { method: "POST", body: missing });
  await pageHistory.load();
  serverHistoryUsageData = result.usage || serverHistoryUsageData;
  renderHistory();
  renderConversationWorkspace();
  renderHistoryBrowserNotice();
  return formatHistoryImport(result);
}

async function importBrowserHistoryFromDialog() {
  historyImportButton.disabled = true;
  try {
    setHistoryModeStatus(await importBrowserHistory(), "success");
  } catch (error) {
    setHistoryModeStatus(error.message, "error");
  } finally {
    historyImportButton.disabled = false;
    renderStorageDialog();
  }
}

historyModeOptions?.addEventListener("change", (event) => {
  const input = event.target.closest("input[name=historyMode]");
  if (input?.checked) {
    changeHistoryMode(input.value);
  }
});
historyImportButton?.addEventListener("click", () => importBrowserHistoryFromDialog());
document.querySelector("#accountHistoryModeButton")?.addEventListener("click", () => {
  accountDialog.close();
  setHistoryModeStatus("");
  openStorageDialog();
});
window.addEventListener("pagehide", () => {
  historyPageHiding = true;
  pageHistory.flush();
});
window.addEventListener("pageshow", () => {
  historyPageHiding = false;
});

storagePressureOpen?.addEventListener("click", openStorageDialog);
historyStorageButton?.addEventListener("click", openStorageDialog);
closeStorageButton?.addEventListener("click", () => storageDialog.close());
storageDialog?.addEventListener("click", (event) => {
  if (event.target === storageDialog) {
    storageDialog.close();
  }
});

function updateCustomModelVisibility(unlocked) {
  // The options show compact names, so the exact id goes in the tooltip.
  model.title = model.value === CUSTOM_MODEL_VALUE ? "" : model.value;
  if (!customModelField) {
    return;
  }
  const showCustomField = unlocked && model.value === CUSTOM_MODEL_VALUE;
  customModelField.hidden = !showCustomField;
  customModelField.classList.toggle("is-hidden", !showCustomField);
}

function promptOverride(value, defaultValue) {
  const current = String(value || "").trim();
  const baseline = String(defaultValue || "").trim();
  if (!current || current === baseline) {
    return null;
  }
  return current;
}

function chunksToSources(chunks) {
  return chunks.map((chunk) => ({
    citation_id: chunk.citation_id,
    chunk_id: chunk.chunk_id,
    source_kind: chunk.metadata?.source_kind,
    title: chunk.metadata?.title,
    source_path: chunk.metadata?.source_path,
    source_path_display: chunk.metadata?.source_path_display,
    page_number: chunk.metadata?.page_number,
    url: chunk.metadata?.url,
    document_url: chunk.metadata?.document_url,
    source_url: chunk.metadata?.source_url,
    source_name: chunk.metadata?.source_name,
    source_citation: chunk.metadata?.source_citation,
    score: chunk.score,
  }));
}

function renderQueryUsedInfo() {
  const typedQuestion = question.value.trim();
  if (retrievalQueryInfo && retrievalQueryText) {
    const retrievalQuery = currentRetrievalQuery.trim();
    const changed = retrievalQuery && retrievalQuery !== typedQuestion;
    retrievalQueryInfo.hidden = !changed;
    retrievalQueryText.textContent = changed ? retrievalQuery : "";
  }
  if (answerQuestionInfo && answerQuestionText) {
    const answerQuestion = currentAnswerQuestion.trim();
    const changed = answerQuestion && answerQuestion !== typedQuestion;
    answerQuestionInfo.hidden = !changed;
    answerQuestionText.textContent = changed ? answerQuestion : "";
  }
}

// Chunks the token budget dropped are shown as ordinary cards inside the
// uncited group, badged, rather than buried in a separate details block: "the
// model did not cite it" and "the model never saw it" are different facts.
function withOmittedChunks(sources, chunks, omittedChunks) {
  const omitted = omittedChunks || [];
  return {
    sources: (sources || []).concat(chunksToSources(omitted)),
    chunks: (chunks || []).concat(omitted),
    omittedCitationIds: omitted.map((chunk) => chunk.citation_id).filter(Boolean),
  };
}

function updateMainSourcesPanel(layout = lastMainSourcesLayout) {
  lastMainSourcesLayout = layout;
  const count = layout?.entries?.length || 0;
  const presentation = sourcePanelPresentation(count, mainSourcesCollapsed);
  if (!presentation.hasSources) {
    mainSourcesCollapsed = false;
  }
  if (sourcesPanel) {
    sourcesPanel.hidden = presentation.panelHidden;
  }
  if (sourcesBody) {
    sourcesBody.hidden = presentation.bodyHidden;
  }
  if (sourcesReopenButton) {
    sourcesReopenButton.hidden = presentation.reopenHidden;
    sourcesReopenButton.setAttribute("aria-expanded", presentation.isCollapsed ? "false" : "true");
    sourcesReopenButton.setAttribute("aria-label", `Zobrazit ${presentation.label.toLowerCase()}`);
  }
  if (sourcesCollapseButton) {
    sourcesCollapseButton.setAttribute("aria-expanded", presentation.isCollapsed ? "false" : "true");
  }
  if (sourcesCount) {
    sourcesCount.textContent = presentation.hasSources ? `(${presentation.count})` : "";
  }
  if (sourcesReopenCount) {
    sourcesReopenCount.textContent = String(presentation.count);
  }
  shellEl?.classList.toggle("has-sources", presentation.hasSources);
  shellEl?.classList.toggle("sources-collapsed", presentation.isCollapsed);
}

function setMainSourcesCollapsed(collapsed) {
  mainSourcesCollapsed = Boolean(collapsed);
  updateMainSourcesPanel();
  if (mainSourcesCollapsed) {
    sourcesReopenButton?.focus();
  } else {
    sourcesCollapseButton?.focus();
  }
}

sourcesCollapseButton?.addEventListener("click", () => setMainSourcesCollapsed(true));
sourcesReopenButton?.addEventListener("click", () => setMainSourcesCollapsed(false));

function renderSources(sources, chunks, answerText = streamedAnswerText) {
  renderQueryUsedInfo();
  const combined = withOmittedChunks(sources, chunks, currentOmittedChunks);
  const layout = layoutSources(combined.sources, mainSourcesView, {
    orderedCitationIds: extractOrderedCitationIds(answerText),
    omittedCitationIds: combined.omittedCitationIds,
  });
  updateMainSourcesPanel(layout);
  renderSourceCards(
    sourcesEl,
    combined.sources,
    combined.chunks,
    currentRetrievalQuery || question.value,
    layout,
    "main-source",
    (patch) => {
      mainSourcesView = { ...mainSourcesView, ...patch };
      renderSources(sources, chunks, answerText);
    },
  );
  renderBudgetNotes(sourcesEl, currentBudgetWarnings, currentOmittedChunks, currentTokenBudget, currentConversationSummary);
  renderBaselineComparison();
}

// Settle the main panel once a stream finishes cleanly: flip to citation order
// and collapse the uncited group. Never called for an aborted or errored stream,
// where the citation set is incomplete.
function completeMainSources(sources, chunks, answerText) {
  mainSourcesView = completedSourcesView(mainSourcesView, extractOrderedCitationIds(answerText));
  renderSources(sources, chunks, answerText);
}

function renderBaselineComparison() {
  // Server-side mSearch rescoring returns only the reordered list, so there is no
  // baseline to compare — just confirm it ran with a small note.
  msearchRescoreNote.hidden = !(currentMsearchRescoreUsed && currentAnswerSources.length > 0);
  const hasBaseline = Array.isArray(currentBaselineChunks) && currentBaselineChunks.length > 0;
  toggleBaselineBtn.hidden = !hasBaseline;
  if (!hasBaseline) {
    baselineVisible = false;
  }
  const show = hasBaseline && baselineVisible;
  baselineColumnEl.hidden = !show;
  rerankedColumnTitleEl.hidden = !show;
  toggleBaselineBtn.setAttribute("aria-expanded", show ? "true" : "false");
  toggleBaselineBtn.textContent = show
    ? "Skrýt pořadí bez re-rankingu"
    : "Porovnat s pořadím bez re-rankingu";
  if (show) {
    const baselineSources = chunksToSources(currentBaselineChunks);
    renderSourceCards(
      baselineSourcesEl,
      baselineSources,
      currentBaselineChunks,
      currentRetrievalQuery || question.value,
      layoutSources(baselineSources, STATIC_SOURCES_VIEW),
      "baseline-source",
    );
  } else {
    baselineSourcesEl.innerHTML = "";
  }
}

conversationMessages?.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-copy-scope='conversation']");
  if (!button) {
    return;
  }
  const index = Number(button.closest(".conversation-message")?.dataset.messageIndex);
  const message = ensureSelectedConversation()?.messages?.[index];
  if (!message) {
    return;
  }
  copyAnswerText(message.content || "", message.sources || [], {
    includeSources: button.dataset.copySources === "1",
    statusEl: button.parentElement?.querySelector(".copy-status"),
  });
});

historyDetail?.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-copy-scope='history']");
  if (!button || !historyDetailEntry) {
    return;
  }
  const entry = historyDetailEntry;
  const sources =
    entry.sources && entry.sources.length ? entry.sources : chunksToSources(entry.retrieved_chunks || []);
  copyAnswerText(entry.answer || "", sources, {
    includeSources: button.dataset.copySources === "1",
    statusEl: button.parentElement?.querySelector(".copy-status"),
  });
});

continueInConversationButton?.addEventListener("click", () => {
  continueInConversation();
});

shareAnswerButton?.addEventListener("click", () => {
  answerSharePanelOpen = !answerSharePanelOpen;
  renderAnswerShare();
  if (answerSharePanelOpen) {
    answerSharePanel?.querySelector("[data-note-input]")?.focus();
  }
});

answerActions?.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-copy-scope='main']");
  if (!button) {
    return;
  }
  copyAnswerText(streamedAnswerText, currentAnswerSources, {
    includeSources: button.dataset.copySources === "1",
    statusEl: copyAnswerStatus,
  });
});

toggleBaselineBtn.addEventListener("click", () => {
  baselineVisible = !baselineVisible;
  renderBaselineComparison();
});

// Copy support. The clipboard gets the answer as displayed — citation markers
// as the `[Z3]` the reader saw, model-invented source lists gone — optionally
// followed by a key of the cited sources.
let copyStatusTimer = null;

function showCopyStatus(statusEl, message, isError = false) {
  if (!statusEl) {
    return;
  }
  statusEl.textContent = message;
  statusEl.classList.toggle("copy-status-error", isError);
  window.clearTimeout(copyStatusTimer);
  copyStatusTimer = window.setTimeout(() => {
    statusEl.textContent = "";
    statusEl.classList.remove("copy-status-error");
  }, 2500);
}

async function copyAnswerText(answerText, sources, { includeSources, statusEl }) {
  const text = answerForCopy(answerText, sources, { includeSources });
  if (!text) {
    showCopyStatus(statusEl, "Není co kopírovat.", true);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showCopyStatus(statusEl, includeSources ? "Zkopírováno se zdroji." : "Zkopírováno.");
  } catch (error) {
    showCopyStatus(statusEl, `Kopírování selhalo: ${error.message}`, true);
  }
}

// The main panel's buttons appear only once there is an answer to copy. The
// copy buttons work on a half-streamed answer; continuing into a conversation
// does not, so that one waits for the finished turn to be captured.
function updateAnswerActions() {
  if (answerActions) {
    answerActions.hidden = !streamedAnswerText.trim();
  }
  if (continueInConversationButton) {
    continueInConversationButton.hidden = currentAnswerContinuation === null;
  }
  // Nothing to append for an answer without sources ("Bez zdrojů", or nothing found).
  if (copyAnswerWithSourcesButton) {
    copyAnswerWithSourcesButton.hidden = !currentAnswerSources.length;
  }
  if (shareAnswerButton) {
    shareAnswerButton.hidden = currentAnswerHistoryId === null;
  }
}

// The "Sdílet" toggle beside the copy buttons and the panel it opens, used by
// the main answer (with the note inside the panel) and the History detail
// (which keeps its note in its own block). An already shared item opens the
// same panel, showing how it is shared, its link and the way back.
const SHARE_ICON_SVG = `<svg class="share-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>`;

function shareToggleLabel(entry) {
  if (!entry?.shared_id) {
    return "Sdílet";
  }
  return entry.shared_visibility === "link" ? "Sdíleno odkazem" : "Sdíleno";
}

function shareToggleContent(entry) {
  return `${SHARE_ICON_SVG}<span>${shareToggleLabel(entry)}</span>`;
}

function renderSharePanelContent(entry, { withNote }) {
  return `
    ${
      withNote
        ? `<div class="answer-share-note">
            <h4>Poznámka</h4>
            ${renderNoteField(entry.note, entry.note_edited_at, "Volitelná poznámka, sdílí se s odpovědí…")}
          </div>`
        : ""
    }
    ${
      entry.shared_id
        ? renderShareState(entry.shared_id, entry.shared_visibility)
        : `<div class="answer-share-actions">${renderShareButtons()}</div>
           <p class="field-note">${SHARE_VISIBILITY_HINT}</p>`
    }
    <p class="share-status" data-share-status role="status" aria-live="polite"></p>
  `;
}

// `rerender` redraws the panel after a share action and returns it, so the
// outcome message lands in the redrawn panel's status line.
function bindSharePanel(panel, entry, { withNote, rerender }) {
  const status = (container) => container?.querySelector("[data-share-status]");
  if (withNote) {
    bindNoteField(panel, (note) => saveHistoryEntryNote(entry.id, note));
  }
  bindSharedLinkRow(panel);
  bindShareActions(panel, {
    entryId: entry.id,
    setStatus: (message) => setInlineStatus(status(panel), message),
    onChange: (message, isError) => {
      setInlineStatus(status(rerender()), message, isError);
    },
  });
}

// Share panel under the main answer: the note and the same share controls as the
// history detail, so a fresh answer can be shared without opening the dialog.
function renderAnswerShare() {
  const entry = currentAnswerHistoryId === null ? null : findHistoryEntry(currentAnswerHistoryId);
  if (shareAnswerButton) {
    shareAnswerButton.hidden = !entry;
    shareAnswerButton.innerHTML = shareToggleContent(entry);
    shareAnswerButton.classList.toggle("is-shared", Boolean(entry?.shared_id));
    shareAnswerButton.setAttribute("aria-expanded", entry && answerSharePanelOpen ? "true" : "false");
  }
  if (!answerSharePanel) {
    return;
  }
  answerSharePanel.hidden = !entry || !answerSharePanelOpen;
  if (answerSharePanel.hidden) {
    answerSharePanel.innerHTML = "";
    return;
  }
  answerSharePanel.innerHTML = renderSharePanelContent(entry, { withNote: true });
  bindSharePanel(answerSharePanel, entry, {
    withNote: true,
    rerender: () => {
      renderAnswerShare();
      return answerSharePanel;
    },
  });
}

function renderAnswer(text) {
  renderQueryUsedInfo();
  updateAnswerActions();
  answerEl.innerHTML = renderMarkdown(text, currentAnswerSources, "main-source");
  updateUsedSourceHighlights(sourcesEl, extractCitationIds(text));
}

const CITE_TOGGLE_TITLE = "Zvýraznit místa v odpovědi, kde je zdroj citován";
const SOURCES_PROVISIONAL_ORDER_NOTE =
  "Zdroje jsou zatím řazené podle relevance vyhledávání; po dokončení odpovědi se seřadí podle citací.";

// Top slot of the panel: the provisional-order notice while the answer streams,
// then either the order toggle or — when nothing was cited — the reason why the
// panel did not reorder.
function sourcesOrderControlHtml(layout) {
  if (layout.showNotice) {
    return `<p class="sources-order-note">${escapeHtml(SOURCES_PROVISIONAL_ORDER_NOTE)}</p>`;
  }
  if (layout.showNoCitationsNotice) {
    return `<p class="sources-order-note sources-order-note-warning">Odpověď necituje žádný zdroj.</p>`;
  }
  if (!layout.showOrderToggle) {
    return "";
  }
  const label =
    layout.order === CITATION_ORDER ? "Seřadit podle relevance" : "Seřadit podle citací";
  return `<button type="button" class="ghost-button sources-order-toggle">${escapeHtml(label)}</button>`;
}

// Bottom slot: the uncited group's disclosure. Only meaningful in citation order.
function sourcesUncitedControlHtml(layout) {
  if (!layout.showUncitedToggle) {
    return "";
  }
  const label = layout.hiddenCount
    ? `Zobrazit necitované zdroje (${layout.uncitedCount})`
    : "Skrýt necitované";
  return `<button type="button" class="ghost-button sources-uncited-toggle">${escapeHtml(label)}</button>`;
}

/**
 * Render one sources panel.
 *
 * `layout` comes from `layoutSources` and carries the whole view
 * decision (order, which cards are visible, which are cited).
 * `onViewChange` receives a patch for the caller's own view state; panels that
 * have no controls (the baseline column, history) simply omit it.
 */
function renderSourceCards(container, sources, chunks, highlightQuery, layout, idPrefix = "source", onViewChange = null) {
  if (!sources.length) {
    container.textContent = "Žádné zdroje nebyly vráceny.";
    applyCitationHighlights();
    return;
  }
  const highlightTerms = extractHighlightTerms(highlightQuery);
  const chunkById = new Map((chunks || []).map((chunk) => [chunk.chunk_id, chunk]));
  const cards = layout.visible
    .map((entry) => {
      const source = entry.source;
      const chunk = chunkById.get(source.chunk_id);
      const title = escapeHtml(source.title || "Neznámý dokument");
      // mSearch ids are storage paths (version folder, `_page_N` suffix) that
      // mean nothing next to the title; the card keeps only the page and links.
      const path =
        source.source_kind === "msearch"
          ? ""
          : escapeHtml(source.source_path_display || trimSourcePath(source.source_path || ""));
      const page = source.page_number ? `str. ${escapeHtml(source.page_number)}` : "";
      const citationText = source.source_citation || chunk?.metadata?.source_citation || "";
      const citationLine = citationText ? `<p class="source-citation">${escapeHtml(citationText)}</p>` : "";
      const documentUrl = safeHttpUrl(source.document_url) || safeHttpUrl(source.url);
      const sourceUrl = source.source_url && source.source_url !== documentUrl ? safeHttpUrl(source.source_url) : "";
      const url = documentUrl ? `<a href="${escapeHtml(documentUrl)}" target="_blank" rel="noreferrer">Dokument</a>` : "";
      const metaUrl = sourceUrl ? `<a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noreferrer">Zdroj</a>` : "";
      const locationLine = [path, page, url, metaUrl].filter(Boolean).join(" · ");
      const fullText = chunk?.text || "";
      const excerptText = fullText.slice(0, 420);
      const excerpt = highlightText(excerptText, highlightTerms);
      const fullChunk = highlightText(fullText, highlightTerms);
      const canExpand = fullText.length > 420;
      const citationId = entry.citationId;
      const scoreLine = sourceScoreParts(source, chunk).join(" · ");
      const isUsed = entry.cited;
      // `cited-source` is the fact (click target, cite toggle); `used-source` is
      // the green, painted only where it tells the cited from the uncited.
      const citedClass = isUsed ? " cited-source" : "";
      const usedClass = isUsed && layout.highlightCited ? " used-source" : "";
      const budgetStatus = chunk?.metadata?.budget_status || "";
      const trimmedBadge = budgetStatus === "trimmed" ? `<span class="source-badge">zkráceno pro prompt</span>` : "";
      // The model never saw this chunk, which is a stronger statement than "did
      // not cite it" — worth its own badge rather than blending into the group.
      const omittedBadge = entry.omitted ? `<span class="source-badge">vynecháno z promptu</span>` : "";
      const originalText = chunk?.metadata?.original_text || "";
      // The label is the id the answer cites (`[Z3]`). Its button toggles the
      // highlight while the answer cites this source; otherwise it is disabled
      // and reads as plain text.
      const label = escapeHtml(sourceCardLabel(entry));
      const citeButton = label
        ? `<button type="button" class="source-cite-btn" aria-pressed="false" title="${CITE_TOGGLE_TITLE}"${isUsed ? "" : " disabled"}>${label}</button> `
        : "";
      return `
        <article class="source${citedClass}${usedClass}" id="${escapeHtml(idPrefix)}-${escapeHtml(citationId)}" data-citation-id="${escapeHtml(citationId)}">
          <strong>${citeButton}${title} ${trimmedBadge}${omittedBadge}</strong>
          ${citationLine}
          ${locationLine ? `<p>${locationLine}</p>` : ""}
          <p class="score">${escapeHtml(scoreLine)}</p>
          <p class="excerpt">${excerpt}${excerptText.length >= 420 ? "..." : ""}</p>
          ${
            canExpand
              ? `<details class="chunk-details">
                  <summary>Zobrazit celý úryvek</summary>
	                  <p class="full-chunk">${fullChunk}</p>
	                </details>`
	              : ""
	          }
          ${
            originalText
              ? `<details class="chunk-details">
                  <summary>Původní nalezený úryvek</summary>
                  <p class="full-chunk">${highlightText(originalText, highlightTerms)}</p>
                </details>`
              : ""
          }
        </article>
      `;
    })
    .join("");
  container.innerHTML = sourcesOrderControlHtml(layout) + cards + sourcesUncitedControlHtml(layout);
  if (onViewChange) {
    container.querySelector(".sources-order-toggle")?.addEventListener("click", () => {
      onViewChange({
        order: layout.order === CITATION_ORDER ? RETRIEVED_ORDER : CITATION_ORDER,
      });
    });
    container.querySelector(".sources-uncited-toggle")?.addEventListener("click", () => {
      onViewChange({ showUncited: layout.hiddenCount > 0 });
    });
  }
  applyCitationHighlights();
}

// The token budget as a subtraction the reader can follow: the context window
// is what the model has, the output reserve comes off the top, and the rest is
// what the prompt is allowed to fill. The old one-line version listed the same
// four numbers in an order that implied no relationship between them.
function tokenBudgetRow(label, value, { kind = "" } = {}) {
  if (value === null || value === undefined) {
    return "";
  }
  const className = kind ? ` class="budget-row-${kind}"` : "";
  return `<tr${className}><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(formatTokenCount(value))}</td></tr>`;
}

function renderTokenBudgetDetails(
  tokenBudget,
  { conversationSummary = "", foldedMessages = 0, className = "", showCompactionThreshold = false } = {},
) {
  const view = tokenBudgetView(tokenBudget, { conversationSummary, foldedMessages });
  if (!view) {
    return "";
  }
  const safetyMarginLabel =
    view.safetyMarginPercent !== null
      ? `− bezpečnostní rezerva ${view.safetyMarginPercent} %`
      : "− bezpečnostní rezerva";
  const headline =
    view.totalInput !== null && view.usableInput !== null
      ? `Tokenový rozpočet · ${formatTokenCount(view.totalInput)} z ${formatTokenCount(view.usableInput)} tokenů vstupu${view.inputUsagePercent !== null ? ` (${view.inputUsagePercent} %)` : ""}`
      : "Tokenový rozpočet";

  const chunkCounts = [
    view.usedChunks ? `${view.usedChunks} v promptu` : "",
    view.trimmedChunks ? `${view.trimmedChunks} zkráceno` : "",
    view.omittedChunks ? `${view.omittedChunks} vynecháno` : "",
  ].filter(Boolean);
  const detailsClass = ["budget-details", className].filter(Boolean).join(" ");
  const historyRow = view.historyTokens
    ? tokenBudgetRow("↳ z toho historie konverzace", view.historyTokens, { kind: "subset" })
    : "";
  const foldedNote = view.foldedMessages
    ? `<p class="budget-note-line">Ve shrnutí je ${escapeHtml(view.foldedMessages)} starších zpráv.</p>`
    : "";
  const historyCounts = view.historyMessages
    ? `<p class="budget-note-line">Historie: ${escapeHtml(view.usedHistoryMessages)} z ${escapeHtml(view.historyMessages)} zpráv v promptu${view.omittedHistoryMessages ? ` · ${escapeHtml(view.omittedHistoryMessages)} vynecháno` : ""}.</p>`
    : "";
  const compactionThreshold = showCompactionThreshold && view.effectiveCompactionTrigger !== null
    ? `<p class="budget-note-line">Efektivní kompresní práh: ${escapeHtml(formatTokenCount(view.effectiveCompactionTrigger))} tokenů nebo více než ${escapeHtml(view.compactionMessageTrigger)} zpráv.</p>`
    : "";
  const summaryBlock = view.conversationSummary
    ? `<div class="context-summary-block"><h4>Komprimovaný kontext konverzace</h4><p>${escapeHtml(view.conversationSummary)}</p></div>`
    : "";

  return `
    <details class="${escapeHtml(detailsClass)}">
      <summary>${escapeHtml(headline)}</summary>
      <table class="budget-table">
        <tbody>
          ${tokenBudgetRow("Kontextové okno", view.contextWindow)}
          ${tokenBudgetRow("− rezerva na odpověď", view.reservedOutput)}
          ${view.safetyMargin ? tokenBudgetRow(safetyMarginLabel, view.safetyMargin) : ""}
          ${tokenBudgetRow("= k dispozici pro vstup", view.usableInput, { kind: "subtotal" })}
        </tbody>
        <tbody>
          ${tokenBudgetRow("Prompt bez zdrojů celkem", view.nonSourceTokens)}
          ${historyRow}
          ${tokenBudgetRow("Zdroje odeslané modelu", view.sourceTokens)}
          ${tokenBudgetRow("= vstup celkem", view.totalInput, { kind: "subtotal" })}
        </tbody>
        <tbody>
          ${tokenBudgetRow("Nalezené zdroje před úpravou", view.retrievedSourceTokens)}
        </tbody>
      </table>
      ${chunkCounts.length ? `<p class="budget-note-line">Zdroje: ${escapeHtml(chunkCounts.join(" · "))}.</p>` : ""}
      ${view.summaryUsed ? `<p class="budget-note-line">Historie konverzace je poslána jako shrnutí.</p>` : ""}
      ${historyCounts}
      ${compactionThreshold}
      ${foldedNote}
      ${summaryBlock}
    </details>
  `;
}

function renderBudgetNotes(container, warnings = [], omittedChunks = [], tokenBudget = null, conversationSummary = "") {
  const parts = [];
  if (warnings.length) {
    parts.push(`
      <div class="budget-note">
        ${warnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join("")}
      </div>
    `);
  }
  const tokenBudgetHtml = renderTokenBudgetDetails(tokenBudget);
  if (tokenBudgetHtml) {
    parts.push(tokenBudgetHtml);
  }
  if (conversationSummary) {
    parts.push(`
      <details class="budget-details">
        <summary>Komprimovaný kontext konverzace</summary>
        <p>${escapeHtml(conversationSummary)}</p>
      </details>
    `);
  }
  if (omittedChunks.length) {
    // The chunks themselves render as badged cards in the uncited group; this
    // only says how many the budget dropped.
    parts.push(`
      <p class="budget-note-line">Token budget vynechal ${omittedChunks.length} nalezených chunků z promptu.</p>
    `);
  }
  if (parts.length) {
    container.insertAdjacentHTML("afterbegin", parts.join(""));
  }
}

function updateUsedSourceHighlights(container, usedCitationIds) {
  const cards = Array.from(container.querySelectorAll(".source"));
  const citedCount = cards.filter((card) => usedCitationIds.has(card.dataset.citationId || "")).length;
  // Same rule as the rendered layout: the green only means something while some
  // card on screen is still uncited.
  const highlightCited = citedCount > 0 && citedCount < cards.length;
  for (const card of cards) {
    const citationId = card.dataset.citationId || "";
    const isUsed = usedCitationIds.has(citationId);
    card.classList.toggle("cited-source", isUsed);
    card.classList.toggle("used-source", isUsed && highlightCited);
    // A card can become cited mid-stream, so its toggle is enabled here rather
    // than only at render time.
    const toggle = card.querySelector(".source-cite-btn");
    if (toggle) {
      toggle.disabled = !isUsed;
    }
  }
  applyCitationHighlights();
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function trimSourcePath(path) {
  return String(path).replace(/^data\/raw\//, "");
}

function extractHighlightTerms(text) {
  const stopwords = new Set([
    "a",
    "aby",
    "ale",
    "ano",
    "asi",
    "bez",
    "by",
    "byl",
    "byla",
    "byli",
    "bylo",
    "co",
    "do",
    "ho",
    "i",
    "jak",
    "jaký",
    "jaká",
    "jaké",
    "jakou",
    "jako",
    "je",
    "jeho",
    "její",
    "jejich",
    "jen",
    "jsme",
    "jsou",
    "jste",
    "k",
    "kde",
    "kdo",
    "když",
    "má",
    "mají",
    "mezi",
    "mi",
    "mně",
    "na",
    "nad",
    "ne",
    "nebo",
    "než",
    "o",
    "od",
    "on",
    "ona",
    "oni",
    "po",
    "pod",
    "pro",
    "proč",
    "proto",
    "před",
    "při",
    "se",
    "si",
    "s",
    "tak",
    "také",
    "tato",
    "ten",
    "tento",
    "této",
    "to",
    "toho",
    "tom",
    "u",
    "už",
    "v",
    "ve",
    "vy",
    "z",
    "za",
    "ze",
  ]);
  const tokens = String(text)
    .toLocaleLowerCase("cs-CZ")
    .match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu);
  if (!tokens) {
    return [];
  }
  return Array.from(new Set(tokens.filter((token) => token.length >= 4 && !stopwords.has(token)))).sort(
    (a, b) => b.length - a.length,
  );
}

function highlightText(text, terms) {
  if (!terms.length || !text) {
    return escapeHtml(text);
  }
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "giu");
  let lastIndex = 0;
  let result = "";

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const matchedText = match[0];
    result += escapeHtml(text.slice(lastIndex, start));
    result += `<mark class="source-highlight">${escapeHtml(matchedText)}</mark>`;
    lastIndex = start + matchedText.length;
  }

  result += escapeHtml(text.slice(lastIndex));
  return result;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pulseSourceCardFromCitation(event) {
  const trigger = event.target.closest(".footnote-ref a");
  if (!trigger) {
    return;
  }
  const citationId = trigger.dataset.citationId || "";
  if (!citationId) {
    return;
  }
  // Pair the answer the citation was clicked in with the panel that answer's
  // cards live in, via the same scope table the reverse direction uses. The
  // conversation panel is a sibling of the thread, not a descendant, so it has
  // to be looked up by scope rather than searched under the click.
  const scope = CITATION_SCOPES.find((entry) => trigger.closest(entry.answerSelector));
  const sourceSelector = sourceCardSelector(citationId);
  const sourceCard = scope
    ? document.querySelector(`${scope.sourcesSelector} ${sourceSelector}`)
    : document.querySelector(sourceSelector);
  if (!sourceCard) {
    return;
  }
  event.preventDefault();
  sourceCard.classList.remove("source-pulse");
  void sourceCard.offsetWidth;
  sourceCard.classList.add("source-pulse");
  sourceCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  window.setTimeout(() => {
    sourceCard.classList.remove("source-pulse");
  }, 1400);
  // Stacked, the sources are a long way below the sentence that cited them.
  if (stackedLayoutQuery.matches) {
    citationReturn.arm(trigger);
  }
}

// The width at which styles.css stacks the sources under the answer.
const stackedLayoutQuery = window.matchMedia("(max-width: 860px)");
const citationReturnButton = document.querySelector("#citationReturnButton");
const citationReturn = createCitationReturn({
  button: citationReturnButton,
  viewportHeight: () => window.innerHeight || document.documentElement.clientHeight,
});
citationReturnButton.addEventListener("click", () => citationReturn.returnToMarker());
// Capture catches the scrolling of the page and of dialogs' own scroll boxes.
document.addEventListener("scroll", () => citationReturn.update(), { capture: true, passive: true });

// The reverse of pulseSourceCardFromCitation: clicking a source card lights up
// every superscript in the answer that cites it. Each scope pairs a panel of
// source cards with the answer those cards belong to; the conversation and
// history entries come first because their panels sit inside their own dialogs.
const CITATION_SCOPES = [
  {
    name: "conversation",
    sourcesSelector: ".conversation-sources-panel",
    answerSelector: "#conversationMessages",
  },
  { name: "history", sourcesSelector: "#historySources", answerSelector: ".history-answer" },
  { name: "main", sourcesSelector: ".sources-panel", answerSelector: "#answer" },
];

function escapeSelectorValue(value) {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(value) : value;
}

function sourceCardSelector(citationId) {
  return `.source[data-citation-id="${escapeSelectorValue(citationId)}"]`;
}

function citationScopeForCard(card) {
  return CITATION_SCOPES.find((scope) => card.closest(scope.sourcesSelector)) || null;
}

function citationMarkers(scope, citationId) {
  const answerRoot = document.querySelector(scope.answerSelector);
  if (!answerRoot) {
    return [];
  }
  return Array.from(
    answerRoot.querySelectorAll(`.footnote-ref a[data-citation-id="${escapeSelectorValue(citationId)}"]`),
  );
}

// Repaints the sticky highlight from activeCitation. Safe to call after any
// render — it clears first, and drops the selection if the card it pointed at is
// gone (new answer, closed dialog, source no longer cited).
function applyCitationHighlights() {
  for (const marker of document.querySelectorAll(".footnote-ref a.citation-active")) {
    marker.classList.remove("citation-active");
  }
  for (const card of document.querySelectorAll(".source.active-source")) {
    card.classList.remove("active-source");
    card.querySelector(".source-cite-btn")?.setAttribute("aria-pressed", "false");
  }
  if (!activeCitation) {
    return;
  }
  const scope = CITATION_SCOPES.find((entry) => entry.name === activeCitation.scope);
  const card = scope
    ? document.querySelector(`${scope.sourcesSelector} ${sourceCardSelector(activeCitation.citationId)}`)
    : null;
  if (!card || !card.classList.contains("cited-source")) {
    activeCitation = null;
    return;
  }
  card.classList.add("active-source");
  card.querySelector(".source-cite-btn")?.setAttribute("aria-pressed", "true");
  for (const marker of citationMarkers(scope, activeCitation.citationId)) {
    marker.classList.add("citation-active");
  }
}

function setActiveCitation(next) {
  activeCitation = next;
  applyCitationHighlights();
}

function isCitationMarkerVisible(marker, answerRoot) {
  const rect = marker.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  if (rect.bottom <= 0 || rect.top >= viewportHeight) {
    return false;
  }
  // The conversation transcript and history detail scroll inside their own box,
  // so a marker can sit in the viewport yet be clipped out of its container.
  const bounds = answerRoot.getBoundingClientRect();
  return rect.bottom > bounds.top && rect.top < bounds.bottom;
}

function scrollToFirstCitationMarker(scope, citationId) {
  const answerRoot = document.querySelector(scope.answerSelector);
  const markers = citationMarkers(scope, citationId);
  if (!answerRoot || !markers.length) {
    return;
  }
  if (markers.some((marker) => isCitationMarkerVisible(marker, answerRoot))) {
    return;
  }
  markers[0].scrollIntoView({ behavior: "smooth", block: "center" });
}

function toggleCitationHighlightFromSource(event) {
  const card = event.target.closest(".source");
  if (!card) {
    // Empty space inside a sources panel clears the highlight. Clicks elsewhere
    // leave it alone, so it survives scrolling and selecting text in the answer.
    if (activeCitation && CITATION_SCOPES.some((scope) => event.target.closest(scope.sourcesSelector))) {
      setActiveCitation(null);
    }
    return;
  }
  // Let the card's own controls work, and ignore the click that ends a text
  // selection in the excerpt.
  if (event.target.closest("a, summary") || window.getSelection()?.isCollapsed === false) {
    return;
  }
  const citationId = card.dataset.citationId || "";
  const scope = citationScopeForCard(card);
  if (!citationId || !scope || !card.classList.contains("cited-source")) {
    return;
  }
  const isActive = activeCitation?.scope === scope.name && activeCitation.citationId === citationId;
  setActiveCitation(isActive ? null : { scope: scope.name, citationId });
  if (!isActive) {
    scrollToFirstCitationMarker(scope, citationId);
  }
}

function maybeSubmitOnCommandEnter(event, targetForm) {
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

function isMacPlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  return /mac/i.test(platform);
}

// Grow the composer with its content instead of a fixed rows="3", capped so a
// long draft never eats the thread.
function autoGrowTextarea(textarea, maxHeight = 220) {
  if (!textarea) {
    return;
  }
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
}

function getConversationEntries() {
  if (!usesBrowserHistory()) {
    return pageHistory.get("conversation");
  }
  return readBrowserEntries(CONVERSATION_STORAGE_KEY);
}

// Entries saved before retrievers were named come back in the current
// settings shape (see upgradeLegacyRetrievalSettings).
function readBrowserEntries(key) {
  try {
    const entries = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(entries) ? entries.map(upgradeLegacyEntry) : [];
  } catch {
    return [];
  }
}

function setConversationEntries(entries) {
  return saveEntryListSafely(
    CONVERSATION_STORAGE_KEY,
    entries,
    compactStoredConversation,
    "conversation entries",
  );
}

// Puts a freshly built conversation at the top of the list and selects it.
// Returns whether storage actually kept it: the selection falls back to what
// survived, so a quota-trimmed save cannot leave the workspace pointing at a
// thread that is no longer there.
function storeNewConversation(conversation) {
  const conversations = getConversationEntries();
  conversations.unshift(conversation);
  const savedConversations = setConversationEntries(conversations);
  const stored = savedConversations.some((entry) => entry.id === conversation.id);
  selectedConversationId = stored ? conversation.id : savedConversations[0]?.id ?? conversation.id;
  return stored;
}

function createConversation() {
  const conversation = {
    id: Date.now(),
    title: "Nová konverzace",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    conversation_summary: "",
    // How many leading messages the server has already folded into
    // conversation_summary. They stay on screen but are no longer uploaded, so
    // the running context shrinks instead of growing forever.
    conversation_compacted_through: 0,
    rewrite_query_for_retrieval: true,
    // New conversations inherit the main page's current settings, then own them.
    settings: currentMainSettings(),
    messages: [],
  };
  storeNewConversation(conversation);
  return conversation;
}

// The bridge out of single-turn mode: the question and answer on screen (or a
// stored one from History) become a conversation's first complete turn, under
// the settings that produced them rather than whatever the controls say now.
// Returns whether the thread was created and opened.
function continueInConversation(
  turn = currentAnswerContinuation,
  reportError = (message) => showCopyStatus(copyAnswerStatus, message, true),
) {
  const conversation = conversationFromSingleTurn(turn, { id: Date.now() });
  if (!conversation) {
    reportError("Není co převést do konverzace.");
    return false;
  }
  // From History the thread may open inside conversation mode; pending edits
  // belong to the conversation selected until now, not to the new one.
  if (conversationSettingsActive) {
    saveCurrentSettingsSession();
  }
  if (!storeNewConversation(conversation)) {
    refreshConversationStorageStatus();
    reportError("Konverzaci se nepodařilo uložit.");
    return false;
  }
  // A seeded thread is opened on its own turn, with the panel settling itself.
  conversationSelectedAssistantIndex = null;
  conversationSourcesView = null;
  if (activeAppMode === APP_MODE_CONVERSATION) {
    applyConversationSettings(ensureSelectedConversation());
    renderConversationWorkspace();
  } else {
    setAppMode(APP_MODE_CONVERSATION);
  }
  return true;
}

// A stored answer (local entry or shared item) as a turn to continue. Fields
// an older entry never recorded come from the current main-page settings.
function continuationFromStoredEntry(entry) {
  return continuationFromHistoryEntry(entry, {
    baseSettings: currentMainSettings(),
    title: shortenText(entry?.question || "", 64),
  });
}

function continueStoredEntryInConversation(entry) {
  const continued = continueInConversation(continuationFromStoredEntry(entry), (message) =>
    setHistoryShareStatus(message, "error"),
  );
  if (continued) {
    historyDialog.close();
  }
}

function continueStoredEntryButton(entry) {
  return continuationFromStoredEntry(entry)
    ? `<button id="continueHistoryButton" type="button" title="Založí konverzaci z této otázky a odpovědi, s nastavením, se kterým vznikla.">Pokračovat v konverzaci</button>`
    : "";
}

function ensureSelectedConversation() {
  const conversations = getConversationEntries();
  if (!conversations.length) {
    return createConversation();
  }
  if (!conversations.some((entry) => entry.id === selectedConversationId)) {
    selectedConversationId = conversations[0].id;
  }
  return conversations.find((entry) => entry.id === selectedConversationId) || conversations[0];
}

function conversationRewriteEnabled(conversation) {
  return conversation?.rewrite_query_for_retrieval !== false;
}

function updateConversation(updatedConversation, { select = true } = {}) {
  const conversations = getConversationEntries();
  const nextConversations = conversations.map((entry) =>
    entry.id === updatedConversation.id ? updatedConversation : entry,
  );
  nextConversations.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const savedConversations = setConversationEntries(nextConversations);
  if (select) {
    selectedConversationId = updatedConversation.id;
  }
  if (!savedConversations.some((entry) => entry.id === selectedConversationId)) {
    selectedConversationId = savedConversations[0]?.id ?? null;
  }
  return storageSaveSucceeded.get(CONVERSATION_STORAGE_KEY) === true;
}

// Updates from a streaming turn must not pull the view back to its thread when
// the reader has opened another one meanwhile.
function updateStreamingConversation(updatedConversation) {
  return updateConversation(updatedConversation, { select: false });
}

// Deleting is a per-item action in the list, so it names the thread it is about
// to destroy and asks first.
function deleteConversation(id) {
  const conversations = getConversationEntries();
  const target = conversations.find((entry) => entry.id === id);
  if (!target) {
    return;
  }
  const label = conversationDisplayTitle(target);
  if (!window.confirm(`Smazat konverzaci „${label}“? Tuto akci nelze vrátit zpět.`)) {
    return;
  }
  const remaining = conversations.filter((entry) => entry.id !== id);
  const savedConversations = setConversationEntries(remaining);
  if (id === selectedConversationId) {
    selectedConversationId = savedConversations[0]?.id ?? null;
    conversationSourcesView = null;
    conversationSelectedAssistantIndex = null;
  }
  renderConversationWorkspace();
  if (conversationSettingsActive) {
    applyConversationSettings(ensureSelectedConversation());
  }
}

function renderConversationWorkspace() {
  const conversations = getConversationEntries();
  if (!conversations.length) {
    createConversation();
  }
  const conversation = ensureSelectedConversation();
  const refreshed = getConversationEntries();
  renderConversationList(refreshed);
  renderConversationDetail(conversation);
}

// ---------------------------------------------------------------------------
// Per-conversation settings (WP / prompt / provider+model / context window /
// placeholders). Each conversation owns its settings; the main page is left
// untouched. While the conversation modal is open the global settings state
// represents the active conversation, so the existing prompt/placeholder/model
// machinery resolves everything; the main page's own settings are backed up on
// open and restored on close.
// ---------------------------------------------------------------------------

// Snapshot the current global settings state into a plain settings object that
// mirrors the chat-request fields a conversation owns.
function captureSettingsSnapshot() {
  const activePrompt = activePromptPresetMetadata();
  return {
    settings_version: CONVERSATION_SETTINGS_VERSION,
    wp_id: activeWpId,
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
function currentMainSettings() {
  return mainSettingsSnapshot || captureSettingsSnapshot();
}

function cancelScheduledSettingsDialogSync() {
  if (settingsDialogSyncTimer !== null) {
    window.clearTimeout(settingsDialogSyncTimer);
    settingsDialogSyncTimer = null;
  }
}

function scheduleSettingsDialogSync() {
  if (!conversationSettingsActive) {
    return;
  }
  cancelScheduledSettingsDialogSync();
  settingsDialogSyncTimer = window.setTimeout(() => {
    settingsDialogSyncTimer = null;
    syncSettingsDialogEditToOwners();
  }, 250);
}

function flushSettingsDialogEdits() {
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

function syncSettingsDialogEditToOwners() {
  if (!conversationSettingsActive || !settingsDialogPreviousSnapshot || !mainSettingsSnapshot) {
    return;
  }
  // Prompt editors can temporarily show another WP. Keep that WP's prompt out
  // of the owner snapshot while still propagating model/API changes made in
  // the other Settings categories.
  const editingOwnerPrompt = !settingsWpId || settingsWpId === activeWpId;
  const observed = captureSettingsSnapshot();
  const current = editingOwnerPrompt
    ? observed
    : settingsWithPromptFrom(observed, settingsDialogOwnerPromptSnapshot);
  mainSettingsSnapshot = mergeChangedSettings(
    mainSettingsSnapshot,
    settingsDialogPreviousSnapshot,
    current,
  );
  settingsDialogPreviousSnapshot = current;
  if (editingOwnerPrompt) {
    settingsDialogOwnerPromptSnapshot = current;
  }
  persistActiveConversationSettings(current);
  syncConversationControlsFromMain({
    refreshOptions: true,
    excludeKeys: editingOwnerPrompt ? [] : ["prompt"],
  });
  updateConvModelContextWindowNote();
}

function saveCurrentSettingsSession() {
  flushSettingsDialogEdits();
  if (!conversationSettingsActive) {
    mainSettingsSnapshot = captureSettingsSnapshot();
    return;
  }
  flushActiveConversationSettingsPersist();
}

function loadSettingsSession(settings, container) {
  activePlaceholderContainer = container;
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
  activeWpId = resolveWpId(s.wp_id);
  wpSelect.value = activeWpId;
  syncProviderOptionsToWp(providerValue || undefined);
  loadPredefinedQuestions(activeWpId);
  applyRetrievalSettings(s.retrieval, s.use_sources);
  const savedPromptId = promptPresetIdFromSettings(s);
  if (promptPresetExists(savedPromptId)) {
    applyPromptPresetById(savedPromptId);
  } else {
    applyPromptPresetById(defaultPromptPresetId(activeWpId));
  }
  // Re-apply saved prompt-text overrides (which can change the active tokens),
  // then re-render controls before restoring the saved selection values.
  systemPrompt.value = String(s.system_prompt ?? "");
  userPromptTemplate.value = String(s.user_prompt_template ?? "");
  renderPlaceholderControls();
  applyPlaceholderSelections(s.selections);
  updatePromptTemplateWarning();
  refreshModelOptions(appSettings);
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
  activeWpId = resolveWpId(wpId);
  wpSelect.value = activeWpId;
  syncProviderOptionsToWp();
  loadPredefinedQuestions(activeWpId);
  populateCollections(
    keepNoSources ? NO_SOURCES_COLLECTION : wpDefaultCollectionKey(getWpConfig(activeWpId)),
  );
  applyPromptPresetById(defaultPromptPresetId(activeWpId));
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

function syncConversationControlsFromMain({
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
    refreshModelOptions(appSettings);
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
function applyConversationSettings(conversation) {
  const settings = effectiveConversationSettings(conversation?.settings, currentMainSettings());
  if (!settings) {
    return;
  }
  loadSettingsSession(settings, convPlaceholderControls);
  syncConversationControlsFromMain({ refreshOptions: true });
  updateConvModelContextWindowNote();
}

// Persist the current global state (plus the conversation context-window input)
// onto the active conversation's settings, without bumping updatedAt or
// reordering the list under the user.
function persistActiveConversationSettings(snapshot = captureSettingsSnapshot()) {
  if (conversationSettingsPersistTimer !== null) {
    window.clearTimeout(conversationSettingsPersistTimer);
    conversationSettingsPersistTimer = null;
  }
  conversationSettingsPersistPending = false;
  if (!conversationSettingsActive || selectedConversationId === null) {
    return;
  }
  const entries = getConversationEntries();
  const selected = entries.find((entry) => entry.id === selectedConversationId);
  if (!selected) {
    return;
  }
  const next = entries.map((entry) =>
    entry.id === selectedConversationId ? { ...entry, settings: snapshot } : entry,
  );
  setConversationEntries(next);
  updateConversationChips(next.find((entry) => entry.id === selectedConversationId));
}

function scheduleActiveConversationSettingsPersist() {
  conversationSettingsPersistPending = true;
  if (conversationSettingsPersistTimer !== null) {
    window.clearTimeout(conversationSettingsPersistTimer);
  }
  conversationSettingsPersistTimer = window.setTimeout(() => {
    conversationSettingsPersistTimer = null;
    flushActiveConversationSettingsPersist();
  }, 180);
}

function flushActiveConversationSettingsPersist({ force = false } = {}) {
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

// Select a conversation and load its settings (used by list clicks and after
// create/delete). Keeps settings application out of the streaming render path.
function selectConversation(id) {
  if (conversationSettingsActive) {
    saveCurrentSettingsSession();
  }
  selectedConversationId = id;
  // Whatever is stored is already final; let the panel settle itself on render.
  conversationSourcesView = null;
  conversationSelectedAssistantIndex = null;
  if (conversationSettingsActive) {
    applyConversationSettings(ensureSelectedConversation());
  }
  renderConversationWorkspace();
}

// ---------------------------------------------------------------------------
// Application mode. Conversation mode is a view inside the shell, not a window
// on top of it: exactly one of the two views is mounted at a time. Every switch
// goes through setAppMode, so the single place that knows "which mode am I
// showing" is also the single place a router would later hook into.
// ---------------------------------------------------------------------------
const APP_MODE_SINGLE = "single";
const APP_MODE_CONVERSATION = "conversation";
let activeAppMode = APP_MODE_SINGLE;

function setAppMode(mode) {
  const nextMode = mode === APP_MODE_CONVERSATION ? APP_MODE_CONVERSATION : APP_MODE_SINGLE;
  if (nextMode === activeAppMode) {
    return;
  }
  activeAppMode = nextMode;
  const conversationActive = nextMode === APP_MODE_CONVERSATION;
  if (conversationActive) {
    enterConversationMode();
  } else {
    setConversationSettingsPopover(false);
    restoreMainSettings();
  }
  // The main workspace and the sources panel are hidden by CSS rather than by
  // `hidden`, so the sources panel's own collapsed/expanded state survives a
  // round trip through conversation mode untouched.
  document.body.classList.toggle("mode-conversation", conversationActive);
  if (conversationView) {
    conversationView.hidden = !conversationActive;
  }
  if (workspaceEl) {
    workspaceEl.setAttribute("aria-hidden", conversationActive ? "true" : "false");
  }
  for (const [button, isActive] of [
    [modeSingleButton, !conversationActive],
    [modeConversationButton, conversationActive],
  ]) {
    button?.classList.toggle("active", isActive);
    button?.setAttribute("aria-selected", isActive ? "true" : "false");
  }
  if (conversationActive) {
    // The thread was rendered while the view was still hidden, so it had no
    // height to scroll; land on the latest turn now that it does.
    if (conversationMessages) {
      conversationMessages.scrollTop = conversationMessages.scrollHeight;
    }
    autoGrowTextarea(conversationQuestion);
    // preventScroll: the composer is at the bottom of a full-height view, and
    // scrolling it into view would push the topbar off screen.
    conversationQuestion?.focus({ preventScroll: true });
  }
}

function enterConversationMode() {
  saveCurrentSettingsSession();
  conversationSettingsActive = true;
  renderConversationWorkspace();
  refreshConversationStorageStatus();
  applyConversationSettings(ensureSelectedConversation());
  setConversationSourcesCollapsed(conversationSourcesCollapsed);
  autoGrowTextarea(conversationQuestion);
}

function setConversationSettingsPopover(open) {
  if (!conversationSettingsPopover) {
    return;
  }
  conversationSettingsPopover.hidden = !open;
  conversationSettingsToggle?.setAttribute("aria-expanded", open ? "true" : "false");
}

function exportLegacyHistory() {
  const raw = localStorage.getItem(LEGACY_HISTORY_STORAGE_KEY) || "";
  if (!raw) {
    refreshConversationStorageStatus();
    return;
  }
  const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `czdemos4ai-history-legacy-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function deleteLegacyHistory() {
  const raw = localStorage.getItem(LEGACY_HISTORY_STORAGE_KEY) || "";
  if (!raw) {
    refreshConversationStorageStatus();
    return;
  }
  const confirmed = window.confirm(
    "Smazat starou místní historii? Tato data už aplikace nezobrazuje. "
    + "Pokud je chcete zachovat, nejdříve použijte Exportovat starou historii.",
  );
  if (!confirmed) {
    return;
  }
  localStorage.removeItem(LEGACY_HISTORY_STORAGE_KEY);
  conversationStorageFailure = "";
  refreshConversationStorageStatus();
}

// Restore the main page's own settings after the conversation modal closes.
function restoreMainSettings() {
  saveCurrentSettingsSession();
  conversationSettingsActive = false;
  if (!mainSettingsSnapshot) {
    return;
  }
  const restoreSnapshot = mainSettingsSnapshot;
  loadSettingsSession(restoreSnapshot, placeholderControls);
  mainSettingsSnapshot = null;
}

// A thread is named by the question that started it; the stored title is only
// used once it has been set to something other than the placeholder.
function conversationDisplayTitle(conversation) {
  const stored = String(conversation?.title || "").trim();
  if (stored && stored !== "Nová konverzace") {
    return stored;
  }
  const firstUser = (conversation?.messages || []).find((message) => message.role === "user");
  const fromFirstQuestion = firstUser?.content ? shortenText(firstUser.content, 64) : "";
  return fromFirstQuestion || "Nová konverzace";
}

const CONVERSATION_GROUPS = [
  { id: "today", label: "Dnes" },
  { id: "week", label: "Tento týden" },
  { id: "older", label: "Starší" },
];

function conversationGroupId(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "older";
  }
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (date >= startOfToday) {
    return "today";
  }
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfWeek.getDate() - 6);
  return date >= startOfWeek ? "week" : "older";
}

// The date group already carries the day, so a row only needs the part the
// group does not say.
function formatConversationTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  try {
    return conversationGroupId(timestamp) === "today"
      ? date.toLocaleTimeString("cs-CZ", { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString("cs-CZ", { day: "2-digit", month: "2-digit", year: "numeric" });
  } catch {
    return "";
  }
}

function renderConversationList(conversations) {
  if (!conversations.length) {
    conversationList.innerHTML = `<p class="conversation-list-empty">Zatím tu nejsou žádné konverzace.</p>`;
    return;
  }
  const grouped = new Map(CONVERSATION_GROUPS.map((group) => [group.id, []]));
  for (const entry of conversations) {
    grouped.get(conversationGroupId(entry.updatedAt || entry.createdAt))?.push(entry);
  }
  conversationList.innerHTML = CONVERSATION_GROUPS.filter((group) => grouped.get(group.id).length)
    .map((group) => {
      const items = grouped
        .get(group.id)
        .map((entry) => {
          const title = conversationDisplayTitle(entry);
          const lastAssistant = [...(entry.messages || [])].reverse().find((message) => message.role === "assistant");
          const summary = lastAssistant?.content ? shortenText(lastAssistant.content, 72) : "Bez odpovědi";
          return `
            <div class="conversation-item-row">
              <button class="conversation-item ${entry.id === selectedConversationId ? "active" : ""}" type="button" data-conversation-id="${entry.id}">
                <strong>${escapeHtml(title)}</strong>
                <span class="conversation-item-preview">${escapeHtml(summary)}</span>
                <span class="conversation-item-time">${escapeHtml(formatConversationTime(entry.updatedAt || entry.createdAt))}</span>
              </button>
              <button class="conversation-item-delete" type="button" data-delete-conversation-id="${entry.id}" title="Smazat konverzaci" aria-label="Smazat konverzaci „${escapeHtml(title)}“">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4.5 6.5h15"></path>
                  <path d="M9.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v1.5"></path>
                  <path d="M6.5 6.5 7.4 19a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12.5"></path>
                </svg>
              </button>
            </div>
          `;
        })
        .join("");
      return `
        <div class="conversation-list-group">
          <div class="conversation-list-group-label">${escapeHtml(group.label)}</div>
          ${items}
        </div>
      `;
    })
    .join("");
}

conversationList?.addEventListener("click", (event) => {
  const deleteButton = event.target.closest("[data-delete-conversation-id]");
  if (deleteButton) {
    deleteConversation(Number(deleteButton.dataset.deleteConversationId));
    return;
  }
  const item = event.target.closest("[data-conversation-id]");
  if (item) {
    selectConversation(Number(item.dataset.conversationId));
  }
});

function renderConversationDetail(conversation) {
  const messages = conversation?.messages || [];
  const settingsUsable = Boolean(
    effectiveConversationSettings(conversation?.settings, currentMainSettings()),
  );
  const settingsCurrent = hasCurrentConversationSettings(conversation?.settings);
  if (!settingsUsable) {
    setConversationSettingsPopover(false);
  }
  if (conversationCompatibilityStatus) {
    conversationCompatibilityStatus.hidden = settingsCurrent;
  }
  if (conversationQuestion) {
    conversationQuestion.disabled = !settingsUsable;
  }
  if (conversationSubmitButton) {
    conversationSubmitButton.disabled = !settingsUsable || activeConversationController !== null;
  }
  if (conversationSettingsToggle) {
    conversationSettingsToggle.disabled = !settingsUsable;
  }
  if (conversationRewriteQuery) {
    conversationRewriteQuery.disabled = !settingsUsable;
  }
  const assistantIndexes = assistantMessageIndexes(messages);
  const latestAssistantIndex = assistantIndexes.length ? assistantIndexes[assistantIndexes.length - 1] : null;
  if (conversationRewriteQuery) {
    conversationRewriteQuery.checked = conversationRewriteEnabled(conversation);
  }

  const questionCount = messages.filter((message) => message.role === "user").length;
  conversationMeta.innerHTML = `
    <div class="conversation-header-main">
      <h2>${escapeHtml(conversationDisplayTitle(conversation))}</h2>
      <p class="conversation-header-copy">
        ${messages.length ? `${questionCount} dotazů v této konverzaci` : "Začni první otázkou."}
      </p>
    </div>
  `;

  if (!messages.length) {
    conversationMessageList.innerHTML = `<p class="conversation-empty">Zatím tu nic není. Polož první otázku a pak na ni můžeš plynule navazovat.</p>`;
  } else {
    // Every streamed delta lands here, so a panel the reader folded or scrolled
    // back up must survive the rebuild — within the same conversation only.
    const sameConversation = conversationMessageList.dataset.conversationId === String(conversation?.id);
    const reasoningPanels = sameConversation ? captureReasoningPanels(conversationMessageList) : new Map();
    const scrollToEnd = !sameConversation || conversationScrollToEndOnRender;
    conversationScrollToEndOnRender = false;
    updateFollowingBottom(
      conversationMessages,
      () => {
        conversationMessageList.dataset.conversationId = String(conversation?.id);
        conversationMessageList.innerHTML = messages
          .map((message, index) =>
            renderConversationMessage(
              message,
              index,
              index === latestAssistantIndex ? conversation.conversation_summary || "" : "",
            ))
          .join("");
        restoreReasoningPanels(conversationMessageList, reasoningPanels);
      },
      { force: scrollToEnd },
    );
  }

  updateConversationChips(conversation);
  renderConversationTurnRail(conversation?.id, messages);
  renderConversationSelectedTurn(conversation);
}

function renderConversationTurnRail(conversationId, messages) {
  if (!conversationTurnRailMarks) {
    return;
  }
  const items = conversationTurnRailItems(messages);
  const signature = turnRailSignature(conversationId, messages);
  if (signature === conversationTurnRailSignature) {
    return;
  }
  conversationTurnRailSignature = signature;
  conversationTurnRailMarks.innerHTML = items.map((item) => {
    const question = item.question || `${item.answerNumber}. odpověď`;
    return `
      <button
        class="conversation-turn-mark"
        type="button"
        data-conversation-assistant-index="${item.assistantIndex}"
        data-conversation-user-index="${item.userIndex}"
        title="${escapeHtml(question)}"
        aria-label="${item.answerNumber}. odpověď: ${escapeHtml(question)}"
        aria-current="false"
      ><span>${item.answerNumber}</span></button>
    `;
  }).join("");
}

function setConversationSourcesCollapsed(collapsed, { focus = false } = {}) {
  conversationSourcesCollapsed = Boolean(collapsed);
  conversationView?.classList.toggle("conversation-sources-collapsed", conversationSourcesCollapsed);
  if (conversationSourcesPanel) {
    conversationSourcesPanel.setAttribute("aria-hidden", conversationSourcesCollapsed ? "true" : "false");
  }
  if (conversationSourcesCollapse) {
    conversationSourcesCollapse.setAttribute("aria-expanded", conversationSourcesCollapsed ? "false" : "true");
  }
  if (conversationSourcesReopen) {
    conversationSourcesReopen.hidden = !conversationSourcesCollapsed;
    conversationSourcesReopen.setAttribute("aria-expanded", conversationSourcesCollapsed ? "false" : "true");
  }
  if (focus) {
    if (conversationSourcesCollapsed) {
      conversationSourcesReopen?.focus();
    } else {
      conversationSourcesCollapse?.focus();
    }
  }
}

// The source panel belongs to one answer, not to the thread: it follows the
// selected turn so a citation in an older answer resolves against that answer's
// own cards. Splitting this out of renderConversationDetail also means a
// citation click can rebind the panel without re-rendering (and detaching) the
// message the click came from.
function renderConversationSelectedTurn(conversation) {
  const binding = conversationSourcesBinding(
    conversation?.messages || [],
    conversationSelectedAssistantIndex,
  );
  const selectedAssistant = binding.message || undefined;
  const selectedSources = selectedAssistant?.sources?.length
    ? selectedAssistant.sources
    : chunksToSources(selectedAssistant?.retrieved_chunks || []);
  const selectedChunks = selectedAssistant?.retrieved_chunks || [];

  if (conversationSourcesHeading) {
    conversationSourcesHeading.textContent = binding.heading;
  }
  if (conversationSourcesLatest) {
    conversationSourcesLatest.hidden = binding.isLatest;
  }
  markSelectedConversationTurn(binding.selectedIndex, binding.answerCount > 1);
  renderConversationSourceCards(selectedAssistant, selectedSources, selectedChunks);
  renderConversationRetrievalInfo(selectedAssistant);
}

// Marked in the thread only once there is more than one answer to tell apart.
function markSelectedConversationTurn(selectedIndex, showMarker) {
  if (!conversationMessageList) {
    return;
  }
  for (const marked of conversationMessageList.querySelectorAll(".conversation-message.sources-selected")) {
    marked.classList.remove("sources-selected");
  }
  for (const mark of conversationTurnRailMarks?.querySelectorAll(".conversation-turn-mark") || []) {
    const active = Number(mark.dataset.conversationAssistantIndex) === selectedIndex;
    mark.classList.toggle("active", active);
    mark.setAttribute("aria-current", active ? "true" : "false");
  }
  if (!showMarker || selectedIndex === null) {
    return;
  }
  conversationMessageList
    .querySelector(`.conversation-message[data-message-index="${selectedIndex}"]`)
    ?.classList.add("sources-selected");
}

// Pass null to go back to the latest answer.
function selectConversationAssistantTurn(messageIndex) {
  const conversation = ensureSelectedConversation();
  const messages = conversation?.messages || [];
  if (messageIndex !== null && messages[messageIndex]?.role !== "assistant") {
    return;
  }
  if (conversationSelectedAssistantIndex === messageIndex) {
    return;
  }
  conversationSelectedAssistantIndex = messageIndex;
  // Each answer settles its own panel view; don't carry the previous one over.
  conversationSourcesView = null;
  renderConversationSelectedTurn(conversation);
}

// A citation click rebinds the panel to the turn it was clicked in, before the
// shared citation handler looks for the card to highlight. This listener sits on
// the message stream, so it runs first on the way up to that document handler.
conversationMessages?.addEventListener("click", (event) => {
  const trigger = event.target.closest(".footnote-ref a");
  if (!trigger) {
    return;
  }
  const index = Number(trigger.closest(".conversation-message")?.dataset.messageIndex);
  if (Number.isInteger(index)) {
    selectConversationAssistantTurn(index);
  }
});

// The composer answers "which settings apply?" where the question arises, so the
// chips mirror the conversation's own settings rather than the main page's.
function updateConversationChips(conversation) {
  const settings = effectiveConversationSettings(conversation?.settings, currentMainSettings());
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
function modelDisplayName(rawModel) {
  const raw = String(rawModel || "").trim();
  return conversationModelLabelMap().get(raw) || shortenModelName(raw);
}

// Same panel machinery as the main page, driven by conversationSourcesView so
// the two cannot drift apart. Split out so the view toggles can re-render just
// the source column instead of the whole conversation detail.
function renderConversationSourceCards(selectedAssistant, sources, chunks) {
  const combined = withOmittedChunks(sources, chunks, selectedAssistant?.omitted_chunks || []);
  const orderedCitationIds = extractOrderedCitationIds(selectedAssistant?.content || "");
  if (!conversationSourcesView) {
    conversationSourcesView = completedSourcesView(
      createSourcesView({ canFlip: Boolean(selectedAssistant) }),
      orderedCitationIds,
    );
  }
  const layout = layoutSources(combined.sources, conversationSourcesView, {
    orderedCitationIds,
    omittedCitationIds: combined.omittedCitationIds,
  });
  if (conversationSourcesReopenCount) {
    conversationSourcesReopenCount.textContent = String(combined.sources.length);
  }
  renderSourceCards(
    conversationSources,
    combined.sources,
    combined.chunks,
    conversationRetrievalQuery(selectedAssistant, conversationQuestion.value),
    layout,
    "conversation-source",
    (patch) => {
      conversationSourcesView = { ...conversationSourcesView, ...patch };
      renderConversationSourceCards(selectedAssistant, sources, chunks);
    },
  );
}

function conversationOriginalQuestion(message, fallback = "") {
  return message?.original_question || message?.question || fallback || "";
}

function conversationRetrievalQuery(message, fallback = "") {
  return message?.retrieval_query || conversationOriginalQuestion(message, fallback);
}

function renderConversationRetrievalInfo(message) {
  if (!conversationRetrievalInfo) {
    return;
  }
  if (!message) {
    conversationRetrievalInfo.hidden = true;
    conversationRetrievalInfo.innerHTML = "";
    return;
  }
  const originalQuestion = conversationOriginalQuestion(message);
  const retrievalQuery = conversationRetrievalQuery(message);
  const rewriteView = conversationQueryRewriteView(message);
  if ((!originalQuestion && !retrievalQuery) || (!rewriteView.showQueries && !rewriteView.skippedMessage)) {
    conversationRetrievalInfo.hidden = true;
    conversationRetrievalInfo.innerHTML = "";
    return;
  }
  conversationRetrievalInfo.hidden = false;
  if (!rewriteView.showQueries) {
    conversationRetrievalInfo.innerHTML = `<p>${escapeHtml(rewriteView.skippedMessage)}</p>`;
    return;
  }
  conversationRetrievalInfo.innerHTML = `
    <div class="conversation-retrieval-info-row">
      <span>Původní dotaz</span>
      <strong>${escapeHtml(originalQuestion || retrievalQuery)}</strong>
    </div>
    <div class="conversation-retrieval-info-row">
      <span>Dotaz pro vyhledávání</span>
      <strong>${escapeHtml(retrievalQuery || originalQuestion)}</strong>
    </div>
    ${rewriteView.rewritten ? `<p>Dotaz byl upraven pro lepší vyhledání zdrojů.</p>` : ""}
    ${rewriteView.unchangedMessage ? `<p>${escapeHtml(rewriteView.unchangedMessage)}</p>` : ""}
  `;
}

function retrievalInfoFromEvent(data = {}, fallbackQuestion = "", previous = null) {
  const originalQuestion = data.original_question || data.question || previous?.original_question || fallbackQuestion || "";
  const retrievalQuery = data.retrieval_query || previous?.retrieval_query || originalQuestion;
  const rewritten =
    data.retrieval_query_was_rewritten === true
      ? true
      : data.retrieval_query_was_rewritten === false
        ? false
        : previous?.retrieval_query_was_rewritten === true;
  return {
    original_question: originalQuestion,
    retrieval_query: retrievalQuery,
    retrieval_query_was_rewritten: rewritten,
    retrieval_query_rewrite_attempted:
      data.retrieval_query_rewrite_attempted === true
        ? true
        : data.retrieval_query_rewrite_attempted === false
          ? false
          : previous?.retrieval_query_rewrite_attempted === true,
    retrieval_query_rewrite_skip_reason:
      data.retrieval_query_rewrite_skip_reason ?? previous?.retrieval_query_rewrite_skip_reason ?? null,
  };
}

function renderConversationMessage(message, index = 0, conversationSummary = "") {
  const roleLabel = message.role === "assistant" ? "Avatar" : "Ty";
  const messageClass = message.role === "assistant" ? "assistant" : "user";
  const body =
    message.role === "assistant"
      ? renderMarkdown(message.content || "", message.sources || [], "conversation-source")
      : `<p>${escapeHtml(message.content || "")}</p>`;
  const metaParts = [];
  if (message.role === "assistant" && message.model_used) {
    metaParts.push(
      `<span title="${escapeHtml(rawModelUsageLabel(message.model_used, message.upstream_model))}">${escapeHtml(formatModelUsageLabel(message.model_used, message.upstream_model))}</span>`,
    );
  }
  if (message.role === "assistant" && message.cache_hit) {
    metaParts.push(`<span title="Odpověď byla uložená z dřívějšího stejného dotazu, model se znovu neptal.">z mezipaměti</span>`);
  } else if (message.role === "assistant" && message.response_time_seconds) {
    metaParts.push(`${escapeHtml(message.response_time_seconds)}s`);
  }
  const budgetWarnings =
    message.role === "assistant" && message.chunk_budget_warnings?.length
      ? `<div class="budget-note conversation-budget-note">${message.chunk_budget_warnings
          .map((warning) => `<p>${escapeHtml(warning)}</p>`)
          .join("")}</div>`
      : "";
  const contextStatus =
    message.role === "assistant" ? renderConversationContextStatus(message, conversationSummary) : "";
  const reasoningBlock =
    message.role === "assistant" && (message.reasoning || "").trim()
      ? `<details class="reasoning-panel" data-reasoning-index="${index}" data-reasoning-streaming="${message.reasoning_streaming ? "1" : "0"}"${message.reasoning_streaming ? " open" : ""}>
          <summary>Uvažování modelu</summary>
          <pre class="reasoning-text">${escapeHtml(message.reasoning)}</pre>
        </details>`
      : "";
  const copyActions =
    message.role === "assistant" && (message.content || "").trim()
      ? `<div class="answer-actions">
          <button type="button" class="ghost-button" data-copy-scope="conversation">Kopírovat odpověď</button>
          ${(message.sources || []).length ? `<button type="button" class="ghost-button" data-copy-scope="conversation" data-copy-sources="1">Kopírovat se zdroji</button>` : ""}
          <span class="copy-status" role="status" aria-live="polite"></span>
        </div>`
      : "";
  return `
    <article class="conversation-message ${messageClass}" data-message-index="${index}">
      <div class="conversation-message-label">${roleLabel}</div>
      ${reasoningBlock}
      <div class="conversation-message-body">${body}</div>
      ${budgetWarnings}
      ${contextStatus}
      ${copyActions}
      ${metaParts.length ? `<div class="conversation-message-meta">${metaParts.join(" · ")}</div>` : ""}
    </article>
  `;
}

function renderConversationContextStatus(message, conversationSummary = "") {
  const budget = message.token_budget;
  const summary = conversationSummary || "";
  if (!budget && !summary) {
    return "";
  }

  const usedChunks = Number(budget?.used_chunk_count ?? 0);
  const omittedChunks = Number(budget?.omitted_chunk_count ?? 0);
  const trimmedChunks = Number(budget?.trimmed_chunk_count ?? 0);
  const totalChunks = usedChunks + omittedChunks;
  const sourceText =
    totalChunks > 0
      ? `${usedChunks}/${totalChunks} chunků posláno`
      : budget
        ? "bez zdrojových chunků"
        : "stav kontextu";
  const foldedMessages = Number(message?.conversation_compacted_through) || 0;
  const compressionText = foldedMessages
    ? `${foldedMessages} starších zpráv ve shrnutí`
    : budget?.conversation_summary_used || summary
      ? "použito shrnutí starší konverzace"
      : "bez komprese";
  const visibleParts = [sourceText, compressionText];
  if (trimmedChunks > 0) {
    visibleParts.push(`${trimmedChunks} zkráceno`);
  }
  const budgetView = tokenBudgetView(budget, { foldedMessages, conversationSummary: summary });
  const totalInputTokens = budgetView?.totalInput ?? null;
  const usagePercent = budgetView?.windowUsagePercent ?? null;
  if (totalInputTokens !== null) {
    visibleParts.unshift(`${totalInputTokens} tokenů vstup`);
  }

  const budgetDetails = renderTokenBudgetDetails(budget, {
    conversationSummary: summary,
    foldedMessages,
    className: "conversation-context-details",
    showCompactionThreshold: true,
  });

  return `
    <div class="conversation-context-status">
      <div class="conversation-context-line">
        ${
          usagePercent === null
            ? `<span>Kontext</span>`
            : `<span class="context-usage-ring" style="--context-used: ${escapeHtml(usagePercent)}%"><span>${escapeHtml(usagePercent)}%</span></span>`
        }
        <strong>${visibleParts.map((part) => escapeHtml(part)).join(" · ")}</strong>
      </div>
      ${budgetDetails}
    </div>
  `;
}

// In-flight conversation request, aborted by the conversation cancel button.
let activeConversationController = null;

function setConversationRequestStatus(message, { error = false } = {}) {
  if (!conversationRequestStatus) {
    return;
  }
  // An error is shown even to a reader who scrolled up; a progress message
  // follows the thread's bottom like the streamed text.
  updateFollowingBottom(
    message ? conversationMessages : null,
    () => {
      conversationRequestStatus.textContent = message || "";
      conversationRequestStatus.classList.toggle("error", error);
    },
    { force: error },
  );
}

async function submitConversationTurn() {
  if (activeConversationController) {
    return;
  }
  const prompt = conversationQuestion.value.trim();
  if (!prompt) {
    return;
  }
  flushActiveConversationSettingsPersist();
  const storedConversation = ensureSelectedConversation();
  const convSettings = effectiveConversationSettings(storedConversation?.settings, currentMainSettings());
  if (!convSettings) {
    renderConversationWorkspace();
    return;
  }
  const controller = new AbortController();
  const turnId = newAnalyticsId();
  activeConversationController = controller;
  let requestFailed = false;
  setConversationRequestStatus(requestStatusMessage("thinking"));
  conversationSubmitButton.disabled = true;
  if (conversationCancelButton) {
    conversationCancelButton.hidden = false;
    conversationCancelButton.disabled = false;
  }
  // A new turn is the one the panel should follow, whatever was selected before.
  conversationSelectedAssistantIndex = null;
  const cleanedMessages = removeLegacyTokenBudgetRejectedTurns(storedConversation.messages);
  const conversation =
    cleanedMessages.length === storedConversation.messages.length
      ? storedConversation
      : { ...storedConversation, messages: cleanedMessages, updatedAt: new Date().toISOString() };
  if (conversation !== storedConversation) {
    updateConversation(conversation);
  }
  const rewriteQueryForRetrieval = conversationRewriteEnabled(conversation);
  const userMessage = {
    role: "user",
    content: prompt,
    request_turn_id: turnId,
    createdAt: new Date().toISOString(),
  };
  const workingConversation = {
    ...conversation,
    // A settings-less legacy thread borrows the current settings until the
    // user continues it; that first new turn makes the borrowed snapshot its own.
    settings: convSettings,
    title: conversation.messages.length ? conversation.title : shortenText(prompt, 64),
    updatedAt: new Date().toISOString(),
    rewrite_query_for_retrieval: rewriteQueryForRetrieval,
    messages: [...conversation.messages, userMessage],
  };
  const turnSaved = updateConversation(workingConversation);
  if (!turnSaved) {
    renderConversationWorkspace();
    refreshConversationStorageStatus();
    setConversationRequestStatus("");
    conversationSubmitButton.disabled = false;
    if (conversationCancelButton) {
      conversationCancelButton.hidden = true;
    }
    activeConversationController = null;
    return;
  }
  conversationScrollToEndOnRender = true;
  renderConversationWorkspace();
  conversationQuestion.value = "";
  autoGrowTextarea(conversationQuestion);

  let assistantText = "";
  let assistantReasoning = "";
  // Reasoning deltas and answer tokens both grow the same in-progress assistant
  // message, so they share one writer rather than two copies that drift.
  const upsertStreamingAssistantMessage = ({ reasoningStreaming }) => {
    const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id);
    if (!liveConversation) {
      return;
    }
    const messages = [...liveConversation.messages];
    const lastMessage = messages[messages.length - 1];
    const streamed = {
      content: assistantText,
      reasoning: assistantReasoning,
      reasoning_streaming: reasoningStreaming,
      sources: latestSources,
      retrieved_chunks: latestChunks,
    };
    if (lastMessage?.role === "assistant") {
      Object.assign(lastMessage, streamed, latestRetrievalInfo);
    } else {
      messages.push({
        role: "assistant",
        question: prompt,
        ...latestRetrievalInfo,
        ...streamed,
        settings: sanitizedPayload,
        omitted_chunks: [],
        token_budget: null,
        chunk_budget_warnings: [],
        model_used: payload.model,
        upstream_model: null,
        response_time_seconds: null,
        createdAt: new Date().toISOString(),
      });
    }
    updateStreamingConversation({
      ...liveConversation,
      rewrite_query_for_retrieval: rewriteQueryForRetrieval,
      updatedAt: new Date().toISOString(),
      messages,
    });
    renderConversationWorkspace();
  };
  const clearStreamingReasoningFlag = () => {
    const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id);
    const lastMessage = liveConversation?.messages?.[liveConversation.messages.length - 1];
    if (!lastMessage?.reasoning_streaming) {
      return;
    }
    const messages = [...liveConversation.messages];
    messages[messages.length - 1] = { ...lastMessage, reasoning_streaming: false };
    updateStreamingConversation({ ...liveConversation, messages });
    renderConversationWorkspace();
  };
  let latestSources = [];
  let latestChunks = [];
  let latestRetrievalInfo = retrievalInfoFromEvent({}, prompt);
  // Build the payload from the conversation's own settings. Legacy threads
  // borrow only retrieval fields that predate their saved settings shape.
  const compactedThrough = Number(conversation.conversation_compacted_through) || 0;
  const payload = buildRequestPayload({
    question: prompt,
    conversation_summary: conversation.conversation_summary || null,
    rewrite_query_for_retrieval: rewriteQueryForRetrieval,
    conversation_history: conversation.messages.slice(compactedThrough).map((message) => ({
      role: message.role,
      content: message.content,
    })),
    wp_id: convSettings.wp_id,
    prompt_preset_id: convSettings.prompt_preset_id,
    prompt_preset_name: convSettings.prompt_preset_name,
    system_prompt: promptOverride(convSettings.system_prompt, appSettings.prompt_defaults?.system_prompt),
    user_prompt_template: promptOverride(convSettings.user_prompt_template, appSettings.prompt_defaults?.user_prompt_template),
    selections: { ...(convSettings.selections || {}) },
    placeholder_defs: convSettings.placeholder_defs || {},
    llm_provider: convSettings.llm_provider,
    model: convSettings.model,
    llm_base_url: nullableString(selectedProviderBaseUrl(convSettings.llm_provider)),
    llm_api_key: nullableString(selectedProviderApiKey(convSettings.llm_provider)),
    context_window_tokens: convSettings.context_window_tokens,
    reasoning_effort: nullableString(convSettings.reasoning_effort),
    use_sources: convSettings.use_sources !== false,
    retrieval: {
      ...(convSettings.retrieval || {}),
      options: declaredOptions(
        findRetriever(retrieverDescriptors(), savedRetrieverId(convSettings)),
        convSettings.retrieval?.options,
      ),
      rerank: { enabled: false },
    },
  });
  const sanitizedPayload = {
    ...sanitizeHistorySettings(payload),
    prompt_preset_note: promptPresetNoteFromSettings(convSettings),
  };

  try {
    // A new turn puts the panel back in retrieved order until the answer settles.
    conversationSourcesView = createSourcesView();
    const handleConversationSources = (data) => {
      latestRetrievalInfo = retrievalInfoFromEvent(data, prompt, latestRetrievalInfo);
      latestChunks = data.retrieved_chunks || [];
      latestSources = data.sources || chunksToSources(latestChunks);
      const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id) || workingConversation;
      const messages = [...liveConversation.messages];
      const placeholderAssistant = messages[messages.length - 1];
      if (placeholderAssistant?.role === "assistant") {
        placeholderAssistant.content = assistantText;
        placeholderAssistant.sources = latestSources;
        placeholderAssistant.retrieved_chunks = latestChunks;
        Object.assign(placeholderAssistant, latestRetrievalInfo);
      } else {
        messages.push({
          role: "assistant",
          question: prompt,
          ...latestRetrievalInfo,
          content: assistantText,
          settings: sanitizedPayload,
          sources: latestSources,
          retrieved_chunks: latestChunks,
          omitted_chunks: [],
          token_budget: null,
          chunk_budget_warnings: [],
          model_used: payload.model,
          upstream_model: null,
          response_time_seconds: null,
          createdAt: new Date().toISOString(),
        });
      }
      updateStreamingConversation({
        ...liveConversation,
        rewrite_query_for_retrieval: rewriteQueryForRetrieval,
        updatedAt: new Date().toISOString(),
        messages,
      });
      renderConversationWorkspace();
    };
    await chatRequest(payload, {
      onStatus(data) {
        setConversationRequestStatus(requestStatusMessage(data.phase));
      },
      onPreliminarySources(data) {
        setConversationRequestStatus(requestStatusMessage("thinking"));
        handleConversationSources(data);
      },
      onSources(data) {
        setConversationRequestStatus(requestStatusMessage("thinking"));
        handleConversationSources(data);
      },
      onReasoning(delta) {
        setConversationRequestStatus("");
        assistantReasoning += delta;
        // The trace arrives before the answer does, so this is what creates the
        // assistant bubble on a reasoning model — with `reasoning_streaming` set
        // so the panel renders open until the first answer token clears it.
        upsertStreamingAssistantMessage({ reasoningStreaming: true });
      },
      onToken(token) {
        setConversationRequestStatus("");
        assistantText += token;
        upsertStreamingAssistantMessage({ reasoningStreaming: false });
      },
      onDone(data) {
        latestRetrievalInfo = retrievalInfoFromEvent(data, prompt, latestRetrievalInfo);
        const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id) || workingConversation;
        const messages = [...liveConversation.messages];
        const assistantMessage = {
          role: "assistant",
          question: prompt,
          ...latestRetrievalInfo,
          content: data.answer || assistantText,
          settings: sanitizedPayload,
          sources: data.sources || latestSources,
          retrieved_chunks: data.retrieved_chunks || latestChunks,
          omitted_chunks: data.omitted_chunks || [],
          token_budget: data.token_budget || null,
          chunk_budget_warnings: data.chunk_budget_warnings || [],
          reasoning: data.reasoning || assistantReasoning,
          reasoning_streaming: false,
          conversation_compacted_through: compactedThrough + (Number(data.conversation_folded_message_count) || 0),
          model_used: data.model || payload.model,
          upstream_model: data.upstream_model || null,
          response_time_seconds: data.response_time_seconds,
          cache_hit: isCachedAnswer(data),
          createdAt: new Date().toISOString(),
        };
        if (messages[messages.length - 1]?.role === "assistant") {
          messages[messages.length - 1] = assistantMessage;
        } else {
          messages.push(assistantMessage);
        }
        conversationSourcesView = completedSourcesView(
          conversationSourcesView,
          extractOrderedCitationIds(assistantMessage.content || ""),
        );
        // The server folded this many of the messages we uploaded, so stop
        // uploading them. The marker only ever moves forward.
        const foldedNow = Number(data.conversation_folded_message_count) || 0;
        updateStreamingConversation({
          ...liveConversation,
          conversation_summary: data.conversation_summary || liveConversation.conversation_summary || "",
          conversation_compacted_through: compactedThrough + foldedNow,
          rewrite_query_for_retrieval: rewriteQueryForRetrieval,
          updatedAt: new Date().toISOString(),
          messages,
        });
        renderConversationWorkspace();
      },
    }, { signal: controller.signal, turnId });
  } catch (error) {
    if (error.name === "AbortError") {
      return;
    }
    requestFailed = true;
    const failedConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id) || workingConversation;
    const tokenBudgetRejected = isTokenBudgetErrorDetail(error.detail);
    if (tokenBudgetRejected) {
      updateStreamingConversation({
        ...failedConversation,
        title: conversation.messages.length ? failedConversation.title : conversation.title,
        updatedAt: new Date().toISOString(),
        rewrite_query_for_retrieval: rewriteQueryForRetrieval,
        messages: rollbackRejectedTurn(failedConversation.messages, turnId),
      });
      if (!conversationQuestion.value.trim()) {
        conversationQuestion.value = prompt;
      }
    } else {
      updateStreamingConversation({
        ...failedConversation,
        updatedAt: new Date().toISOString(),
        rewrite_query_for_retrieval: rewriteQueryForRetrieval,
        messages: [
          ...failedConversation.messages,
          {
            role: "assistant",
            question: prompt,
            ...latestRetrievalInfo,
            content: `Nepodařilo se dokončit odpověď: ${error.message}`,
            settings: sanitizedPayload,
            sources: [],
            retrieved_chunks: [],
            model_used: payload.model,
            response_time_seconds: null,
            createdAt: new Date().toISOString(),
          },
        ],
      });
    }
    renderConversationWorkspace();
    setConversationRequestStatus(error.message, { error: true });
  } finally {
    if (activeConversationController === controller) {
      activeConversationController = null;
    }
    // An aborted or failed stream never reaches `onDone`, and the flag is
    // stored with the message — leave it set and the panel stays wedged open
    // for the life of the conversation.
    clearStreamingReasoningFlag();
    if (!requestFailed) {
      setConversationRequestStatus("");
    }
    conversationSubmitButton.disabled = false;
    if (conversationCancelButton) {
      conversationCancelButton.hidden = true;
    }
  }
}

function shortenText(text, limit = 80) {
  const compact = String(text || "").replace(/\s+/g, " ").trim();
  if (compact.length <= limit) {
    return compact;
  }
  return `${compact.slice(0, limit - 1).trimEnd()}…`;
}

function getHistoryEntries() {
  if (!usesBrowserHistory()) {
    return pageHistory.get("history");
  }
  return readBrowserEntries(HISTORY_STORAGE_KEY);
}

function saveHistoryEntry(entry) {
  const history = getHistoryEntries();
  history.unshift({
    id: Date.now(),
    question: entry.question,
    original_question: entry.original_question || entry.question,
    retrieval_query: entry.retrieval_query || entry.settings?.retrieval_query || entry.question,
    use_retrieval_query_for_answer: Boolean(
      entry.use_retrieval_query_for_answer ?? entry.settings?.use_retrieval_query_for_answer,
    ),
    query_transform_action_id: entry.query_transform_action_id || null,
    mode: entry.mode,
    answer: entry.answer,
    reasoning: entry.reasoning || "",
    sourceCount: entry.sourceCount,
    // Optional per-entry note; editable in the detail pane and shared with the
    // entry when it is pushed to /shared-history.
    note: "",
    settings: sanitizeHistorySettings(entry.settings || {}),
    // Store source name + link + score, but not the (large) snippet text.
    retrieved_chunks: (entry.retrieved_chunks || []).map(stripStoredChunkText),
    omitted_chunks: (entry.omitted_chunks || []).map(stripStoredChunkText),
    token_budget: entry.token_budget || null,
    chunk_budget_warnings: entry.chunk_budget_warnings || [],
    conversation_summary: entry.conversation_summary || null,
    sources: entry.sources || [],
    model_used: entry.model_used || null,
    upstream_model: entry.upstream_model || null,
    response_time_seconds: entry.response_time_seconds ?? null,
    cache_hit: entry.cache_hit === true,
    createdAt: new Date().toISOString(),
  });
  const savedHistory = saveHistoryEntriesSafely(history);
  selectedHistoryId = savedHistory[0]?.id ?? null;
  renderHistory();
  return selectedHistoryId;
}

function sanitizeHistorySettings(settings) {
  const sanitized = { ...settings };
  delete sanitized.llm_api_key;
  delete sanitized.admin_password;
  return sanitized;
}

// The requested id carries a host prefix ("LLM3.") the upstream server never
// echoes back, so the same model would otherwise be listed twice.
function sameModelId(requestedModel, upstreamModel) {
  return shortenModelName(requestedModel) === shortenModelName(upstreamModel);
}

function formatModelUsageLabel(requestedModel, upstreamModel) {
  const requested = modelDisplayName(requestedModel);
  const upstream = modelDisplayName(upstreamModel);
  if (requested && upstream && requested !== upstream && !sameModelId(requestedModel, upstreamModel)) {
    return `${requested} · ${upstream}`;
  }
  return requested || upstream || "";
}

// The untouched ids behind formatModelUsageLabel, for a tooltip.
function rawModelUsageLabel(requestedModel, upstreamModel) {
  const requested = String(requestedModel || "").trim();
  const upstream = String(upstreamModel || "").trim();
  if (requested && upstream && requested !== upstream && !sameModelId(requested, upstream)) {
    return `${requested} · ${upstream}`;
  }
  return requested || upstream || "";
}

// Re-ranking countdown: each batch event re-anchors a deadline, and a ticking
// interval renders the remaining time between batches so the ETA visibly counts
// down instead of only jumping when a batch lands.
let rerankCountdownTimer = null;
let rerankEtaDeadline = null; // performance.now() ms when ETA hits zero, or null
let rerankCounted = ""; // last "done/total" text, kept while only the clock ticks

function renderRerankCountdown() {
  let etaText = "";
  if (rerankEtaDeadline !== null) {
    const remaining = Math.max(0, (rerankEtaDeadline - performance.now()) / 1000);
    etaText = remaining > 0.05 ? ` · ~${remaining.toFixed(1)}s` : " · dokončuji…";
  }
  rerankProgressLabel.textContent = `Re-ranking${rerankCounted}${etaText}`;
}

function onRerankProgressUpdate(progress) {
  rerankProgressEl.hidden = false;
  if (progress.total) {
    rerankCounted = ` ${progress.done}/${progress.total}`;
    rerankProgressFill.style.width = `${Math.round((progress.done / progress.total) * 100)}%`;
  }
  // Re-anchor the countdown from the freshly observed ETA (self-correcting).
  rerankEtaDeadline = typeof progress.eta_seconds === "number" ? performance.now() + progress.eta_seconds * 1000 : null;
  renderRerankCountdown();
  if (rerankCountdownTimer === null) {
    rerankCountdownTimer = window.setInterval(renderRerankCountdown, 100);
  }
}

function stopRerankCountdown() {
  if (rerankCountdownTimer !== null) {
    window.clearInterval(rerankCountdownTimer);
    rerankCountdownTimer = null;
  }
  rerankEtaDeadline = null;
  rerankCounted = "";
  rerankProgressEl.hidden = true;
  rerankProgressFill.style.width = "0";
}

function formatTimingLabel(doneData, modelLabel) {
  // Total time, with a per-stage breakdown (rerank only when it ran, generation
  // always) so the user can see where the wall time went.
  const parts = [];
  if (typeof doneData.rerank_time_seconds === "number") {
    parts.push(`re-ranking ${doneData.rerank_time_seconds.toFixed(1)}s`);
  }
  if (typeof doneData.generation_time_seconds === "number") {
    parts.push(`generování ${doneData.generation_time_seconds.toFixed(1)}s`);
  }
  let label = `Hotovo za ${doneData.response_time_seconds}s`;
  if (parts.length) {
    label += ` (${parts.join(" · ")})`;
  }
  if (modelLabel) {
    label += ` · ${modelLabel}`;
  }
  return label;
}

// --- History filter bar --------------------------------------------------------
// One filter state serves both tabs. The WP filter is reset to the active WP each
// time the dialog opens; "" in any field means "any".
const historyFilters = { wp: "", text: "", author: "", prompt: "", model: "", period: "all", groupBy: "none" };
const collapsedHistoryGroups = new Set();
const HISTORY_GROUP_LABELS = { none: "Neseskupovat", day: "Podle dne", question: "Podle otázky", author: "Podle autora", prompt: "Podle profilu", model: "Podle modelu" };
const HISTORY_PERIOD_LABELS = { all: "Kdykoli", today: "Dnes", "7d": "Posledních 7 dní", "30d": "Posledních 30 dní" };

// Shared items are dated (and sorted) by share time, local ones by generation.
function historyFacets(entry) {
  return {
    wp: historyEntryWp(entry),
    question: entry.question || "",
    author: activeHistoryTab === "shared" ? entry.author_name || "Anonym" : "",
    prompt: promptPresetLabelFromSettings(entry.settings) || "",
    model: modelDisplayName(entry.model_used || entry.settings?.model),
    time: activeHistoryTab === "shared" ? entry.shared_at || "" : entry.createdAt || "",
    text: [entry.question, entry.answer, entry.note, entry.author_name].join("\n"),
  };
}

function historyDayLabel(timestamp) {
  const date = new Date(timestamp || "");
  return Number.isNaN(date.getTime())
    ? "Bez data"
    : date.toLocaleDateString("cs-CZ", { weekday: "short", day: "numeric", month: "numeric", year: "numeric" });
}

function fillHistoryFilterSelect(select, values, allLabel, field) {
  if (!select) {
    return;
  }
  if (historyFilters[field] && !values.includes(historyFilters[field])) {
    historyFilters[field] = "";
  }
  select.innerHTML = [`<option value="">${escapeHtml(allLabel)}</option>`]
    .concat(values.map((value) => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`))
    .join("");
  select.value = historyFilters[field];
}

// Rebuilds the bar's options from the current tab's items (author/prompt/model
// offer only values present in the selected WP), then filters and groups.
function applyHistoryFilters(items) {
  const shared = activeHistoryTab === "shared";
  if (historyFilterWp) {
    historyFilterWp.innerHTML = getWpConfigs()
      .map((wp) => `<option value="${escapeHtml(wp.id)}">${escapeHtml(wp.label || wp.id)}</option>`)
      .concat(`<option value="">Všechny oblasti</option>`)
      .join("");
    historyFilterWp.value = historyFilters.wp;
  }
  const inWp = filterHistory(items, historyFacets, { wp: historyFilters.wp });
  fillHistoryFilterSelect(historyFilterAuthor, facetOptions(inWp, historyFacets, "author"), "Všichni autoři", "author");
  fillHistoryFilterSelect(historyFilterPrompt, facetOptions(inWp, historyFacets, "prompt"), "Všechny profily", "prompt");
  fillHistoryFilterSelect(historyFilterModel, facetOptions(inWp, historyFacets, "model"), "Všechny modely", "model");
  if (historyFilterAuthor) {
    historyFilterAuthor.hidden = !shared;
  }
  if (!shared && historyFilters.groupBy === "author") {
    historyFilters.groupBy = "none";
  }
  if (historyFilterGroup) {
    historyFilterGroup.innerHTML = HISTORY_GROUPINGS
      .filter((key) => shared || key !== "author")
      .map((key) => `<option value="${key}">${escapeHtml(HISTORY_GROUP_LABELS[key])}</option>`)
      .join("");
    historyFilterGroup.value = historyFilters.groupBy;
  }
  if (historyFilterPeriod && !historyFilterPeriod.options.length) {
    historyFilterPeriod.innerHTML = HISTORY_PERIODS
      .map((key) => `<option value="${key}">${escapeHtml(HISTORY_PERIOD_LABELS[key])}</option>`)
      .join("");
  }
  if (historyFilterPeriod) {
    historyFilterPeriod.value = historyFilters.period;
  }
  if (historyFilterText && historyFilterText.value !== historyFilters.text) {
    historyFilterText.value = historyFilters.text;
  }

  const filtered = filterHistory(items, historyFacets, historyFilters);
  if (historyFilterCount) {
    historyFilterCount.textContent = `${filtered.length} z ${items.length}`;
  }
  if (historyFiltersToggle) {
    historyFiltersToggle.textContent =
      filtered.length < items.length ? `Filtry · ${filtered.length} z ${items.length}` : "Filtry";
  }
  const groups = groupHistory(filtered, historyFacets, historyFilters.groupBy, {
    emptyLabel: "—",
    dayLabel: historyDayLabel,
    otherLabel: "Ostatní (položené jednou)",
  });
  return { filtered, groups };
}

function renderHistoryGroups(groups, rowHtml) {
  if (groups.length === 1 && !groups[0].label) {
    return groups[0].items.map(rowHtml).join("");
  }
  return groups
    .map((group) => {
      const key = `${historyFilters.groupBy}:${group.key}`;
      return `
        <details class="history-group" data-group-key="${escapeHtml(key)}" ${collapsedHistoryGroups.has(key) ? "" : "open"}>
          <summary>${escapeHtml(group.label)} <span class="history-group-count">${group.items.length}</span></summary>
          <div class="history-group-items">${group.items.map(rowHtml).join("")}</div>
        </details>
      `;
    })
    .join("");
}

// Collapsed groups stay collapsed across the re-render a row click causes.
function bindHistoryGroupToggles() {
  for (const details of historyList.querySelectorAll(".history-group")) {
    details.addEventListener("toggle", () => {
      if (details.open) {
        collapsedHistoryGroups.delete(details.dataset.groupKey);
      } else {
        collapsedHistoryGroups.add(details.dataset.groupKey);
      }
    });
  }
}

function rerenderHistoryTab() {
  if (activeHistoryTab === "shared") {
    renderSharedHistory();
  } else {
    renderHistory();
  }
}

function renderHistory() {
  const history = getHistoryEntries();
  // Drop selections whose entry no longer exists (deleted/cleared).
  for (const id of [...selectedShareIds]) {
    if (!history.some((entry) => entry.id === id)) {
      selectedShareIds.delete(id);
    }
  }
  const { filtered, groups } = applyHistoryFilters(history);
  updateHistoryBatchBar(filtered);
  if (!filtered.length) {
    historyList.innerHTML = history.length
      ? `<p class="history-empty">Filtru neodpovídá žádná položka.</p>`
      : `<p class="history-empty">Zatím tu nejsou žádné uložené dotazy.</p>`;
    historyDetail.innerHTML = `<p class="history-empty">Vyber položku z historie.</p>`;
    return;
  }

  if (!filtered.some((entry) => entry.id === selectedHistoryId)) {
    selectedHistoryId = filtered[0].id;
  }

  // Each row is a wrapper holding the batch checkbox as a SIBLING of the clickable
  // button (a checkbox must never be nested inside a <button>).
  historyList.innerHTML = renderHistoryGroups(
    groups,
    (entry) => `
        <div class="history-row">
          ${
            historyBatchMode
              ? `<input type="checkbox" class="history-select" data-history-id="${entry.id}" ${selectedShareIds.has(entry.id) ? "checked" : ""} aria-label="Vybrat" />`
              : ""
          }
          <button class="history-item ${entry.id === selectedHistoryId ? "active" : ""}" type="button" data-history-id="${entry.id}">
            <strong>${escapeHtml(entry.question)}</strong>
            <span>${entry.mode === "retrieve" ? "Pouze zdroje" : "Odpověď"} · ${entry.sourceCount} zdrojů${entry.shared_id ? ` · <span class="history-shared-badge">${entry.shared_visibility === "link" ? "Sdíleno odkazem" : "Sdíleno"}</span>` : ""}</span>
            ${renderHistoryRowNote(entry.note)}
            <span>${formatHistoryTime(entry.createdAt)}</span>
          </button>
        </div>
      `,
  );
  bindHistoryGroupToggles();

  for (const item of historyList.querySelectorAll(".history-item")) {
    item.addEventListener("click", () => {
      selectedHistoryId = Number(item.dataset.historyId);
      renderHistory();
      showHistoryPane("detail");
    });
  }

  for (const checkbox of historyList.querySelectorAll(".history-select")) {
    checkbox.addEventListener("change", () => {
      const id = Number(checkbox.dataset.historyId);
      if (checkbox.checked) {
        selectedShareIds.add(id);
      } else {
        selectedShareIds.delete(id);
      }
      updateHistoryBatchBar();
    });
  }

  const selectedEntry = filtered.find((entry) => entry.id === selectedHistoryId) || filtered[0];
  renderHistoryDetail(selectedEntry);
}

function renderHistoryRowNote(note) {
  const text = String(note || "").trim();
  return text ? `<span class="history-row-note">${escapeHtml(shortenText(text, 90))}</span>` : "";
}

function setHistoryBatchMode(enabled) {
  historyBatchMode = Boolean(enabled);
  if (!historyBatchMode) {
    selectedShareIds.clear();
  }
  historyBatchToggle?.setAttribute("aria-pressed", historyBatchMode ? "true" : "false");
  historyBatchToggle?.classList.toggle("active", historyBatchMode);
  renderHistory();
}

function updateHistoryBatchBar(filtered = null) {
  if (!historyBatchBar) {
    return;
  }
  historyBatchBar.hidden = !historyBatchMode || activeHistoryTab !== "mine";
  if (historyBatchBar.hidden) {
    return;
  }
  filtered ??= applyHistoryFilters(getHistoryEntries()).filtered;
  const count = selectedShareIds.size;
  historyBatchCount.textContent = `Vybráno ${count}`;
  shareSelectedListedButton.disabled = count === 0;
  shareSelectedLinkButton.disabled = count === 0;
  deleteSelectedButton.disabled = count === 0;
  clearHistoryButton.disabled = filtered.length === 0;
  const allSelected = filtered.length > 0 && filtered.every((entry) => selectedShareIds.has(entry.id));
  historySelectShownButton.textContent = allSelected ? "Zrušit výběr" : "Vybrat zobrazené";
  historySelectShownButton.disabled = filtered.length === 0;
}

// --- Feature 3: shared history -------------------------------------------------

function getLocalAuthorName() {
  try {
    return (localStorage.getItem(AUTHOR_NAME_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

// With an account the name is kept with the account; until it is set, the
// name typed in this browser before, or the part of the email before the @.
function getAuthorName() {
  if (historyModeChoiceAvailable()) {
    return currentAccount.user.author_name || getLocalAuthorName() || defaultAuthorName(currentAccount.user.email);
  }
  return getLocalAuthorName();
}

function saveAccountAuthorName(name) {
  currentAccount.user.author_name = name || null;
  accountRequest("me/prefs", { method: "PUT", body: { author_name: name } }).catch((error) => {
    setHistoryShareStatus(`Jméno pro sdílení se nepodařilo uložit k účtu: ${error.message}`, "error");
  });
}

function setAuthorName(name) {
  const clean = String(name || "").trim();
  if (historyModeChoiceAvailable()) {
    saveAccountAuthorName(clean);
  }
  try {
    if (clean) {
      localStorage.setItem(AUTHOR_NAME_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(AUTHOR_NAME_STORAGE_KEY);
    }
  } catch {
    // localStorage may be unavailable; the name simply won't persist.
  }
  return clean;
}

// Returns the stored author name, prompting once (and persisting) when empty.
function ensureAuthorName() {
  let name = getAuthorName();
  if (!name) {
    const input = window.prompt("Pod jakým jménem chceš sdílet? (zobrazí se ostatním)", "");
    name = setAuthorName(input || "");
  }
  return name;
}

function renderAuthorName() {
  if (!historyAuthorNameLabel) {
    return;
  }
  const name = getAuthorName();
  historyAuthorNameLabel.textContent = name || "nastavit jméno";
}

function setHistoryShareStatus(message, variant = "") {
  if (!historyShareStatus) {
    return;
  }
  historyShareStatus.textContent = message || "";
  historyShareStatus.classList.toggle("success", variant === "success");
  historyShareStatus.classList.toggle("error", variant === "error");
}

// Persist a mutated field back onto a local history entry (note / shared marker)
// without re-rendering — callers decide when to refresh the view.
function mutateLocalHistoryEntry(id, mutate) {
  const history = getHistoryEntries();
  const entry = history.find((item) => item.id === id);
  if (!entry) {
    return;
  }
  mutate(entry);
  saveHistoryEntriesSafely(history);
}

function findHistoryEntry(id) {
  return getHistoryEntries().find((entry) => entry.id === id) || null;
}

function updateLocalHistoryEntryNote(id, note) {
  mutateLocalHistoryEntry(id, (entry) => {
    entry.note = String(note || "");
  });
}

// The local entry records what the server holds, so its detail and the main
// page can show the share state without a round trip.
function markLocalEntryShared(id, item) {
  mutateLocalHistoryEntry(id, (entry) => {
    entry.shared_id = item.id;
    entry.shared_visibility = item.visibility;
    entry.note_edited_at = item.note_edited_at || null;
  });
}

// A shared entry has one note: the local entry mirrors the item it was shared
// as. Returns whether any local entry changed.
function syncLocalEntriesFromSharedItem(item) {
  const history = getHistoryEntries();
  let changed = false;
  for (const entry of history) {
    if (entry.shared_id !== item.id) {
      continue;
    }
    const next = {
      note: item.note || "",
      note_edited_at: item.note_edited_at || null,
      shared_visibility: item.visibility,
    };
    for (const [key, value] of Object.entries(next)) {
      if ((entry[key] ?? null) !== value) {
        entry[key] = value;
        changed = true;
      }
    }
  }
  if (changed) {
    saveHistoryEntriesSafely(history);
  }
  return changed;
}

// When a shared item is unshared, drop the share marker from any local entry
// that referenced it. The note stays: it is the entry's own note too.
function clearLocalSharedMarker(sharedId) {
  const history = getHistoryEntries();
  let changed = false;
  for (const entry of history) {
    if (entry.shared_id === sharedId) {
      delete entry.shared_id;
      delete entry.shared_visibility;
      delete entry.note_edited_at;
      changed = true;
    }
  }
  if (changed) {
    saveHistoryEntriesSafely(history);
  }
}

// `loadShared: false` switches to the Shared tab without fetching the list, for
// a caller that renders what it already has and loads the list itself.
function setHistoryTab(tab, { loadShared = true } = {}) {
  activeHistoryTab = tab === "shared" ? "shared" : "mine";
  const mine = activeHistoryTab === "mine";
  showHistoryPane("list");
  historyTabMine.classList.toggle("active", mine);
  historyTabShared.classList.toggle("active", !mine);
  historyTabMine.setAttribute("aria-selected", mine ? "true" : "false");
  historyTabShared.setAttribute("aria-selected", mine ? "false" : "true");
  // Batch sharing and deletion only apply to the local history.
  if (historyBatchToggle) {
    historyBatchToggle.hidden = !mine;
  }
  updateHistoryBatchBar();
  setHistoryShareStatus("");
  renderHistoryBrowserNotice();
  if (mine) {
    renderHistory();
  } else if (loadShared) {
    loadSharedHistory();
  }
}

async function fetchSharedHistory() {
  // The owner id brings back this browser's own link-only items too.
  const params = new URLSearchParams({ owner_id: getBrowserOwnerId() });
  const response = await fetch(`shared-history?${params.toString()}`);
  if (!response.ok) {
    throw new Error("Nepodařilo se načíst sdílenou historii.");
  }
  const data = await safeJson(response);
  return Array.isArray(data) ? data : [];
}

// Fetches the server list into sharedHistoryItems. Only touches the dialog DOM
// while the Shared tab is active, so it can be called as a background refresh
// after a share/unshare done from the Moje historie tab.
async function loadSharedHistory() {
  // Items already on screen (a linked item, or an earlier load) stay usable
  // while the fresh list arrives.
  if (activeHistoryTab === "shared" && !sharedHistoryItems.length) {
    historyList.innerHTML = `<p class="history-empty">Načítám sdílené položky…</p>`;
  }
  try {
    sharedHistoryItems = withLinkedSharedItem(await fetchSharedHistory());
  } catch (error) {
    sharedHistoryItems = withLinkedSharedItem([]);
    if (activeHistoryTab === "shared") {
      if (sharedHistoryItems.length) {
        renderSharedHistory();
        setHistoryShareStatus(error.message, "error");
      } else {
        historyList.innerHTML = `<p class="history-empty">${escapeHtml(error.message)}</p>`;
        historyDetail.innerHTML = `<p class="history-empty">Zkus to prosím načíst znovu.</p>`;
      }
    }
    return;
  }
  if (activeHistoryTab === "shared") {
    renderSharedHistory();
  }
}

function renderSharedHistory() {
  const { filtered, groups } = applyHistoryFilters(sharedHistoryItems);
  if (!filtered.length) {
    historyList.innerHTML = sharedHistoryItems.length
      ? `<p class="history-empty">Filtru neodpovídá žádná položka.</p>`
      : `<p class="history-empty">Zatím nikdo nic nesdílel.</p>`;
    historyDetail.innerHTML = `<p class="history-empty">Zatím tu nejsou žádné sdílené položky.</p>`;
    return;
  }
  if (!filtered.some((item) => item.id === selectedSharedId)) {
    selectedSharedId = filtered[0].id;
  }
  historyList.innerHTML = renderHistoryGroups(
    groups,
    (item) => `
        <div class="history-row">
          <button class="history-item ${item.id === selectedSharedId ? "active" : ""}" type="button" data-shared-id="${escapeHtml(item.id)}">
            <strong>${escapeHtml(item.question)}</strong>
            <span>${escapeHtml(item.author_name || "Anonym")} · ${item.mode === "retrieve" ? "Pouze zdroje" : "Odpověď"} · ${item.source_count} zdrojů${item.visibility === "link" ? ` · <span class="history-shared-badge">Jen odkazem</span>` : ""}</span>
            ${renderHistoryRowNote(item.note)}
            <span>${formatHistoryTime(item.shared_at)}</span>
          </button>
        </div>
      `,
  );
  bindHistoryGroupToggles();

  for (const button of historyList.querySelectorAll(".history-item")) {
    button.addEventListener("click", () => {
      selectedSharedId = button.dataset.sharedId;
      renderSharedHistory();
      showHistoryPane("detail");
    });
  }

  const selected = filtered.find((item) => item.id === selectedSharedId) || filtered[0];
  renderSharedHistoryDetail(selected);
}

// The owner (this browser) or an admin may unshare an item.
function sharedItemManageable(item) {
  // llmModelsUnlocked: a verified shared password or a logged-in admin account.
  return Boolean(item.mine) || llmModelsUnlocked;
}

// The Shared detail's card: who shared it, how, their note and a copy-link
// button. The owner (or admin) can expand it to edit the note, see the raw
// link and change or cancel the sharing; the choice is kept across items.
let sharedCardExpanded = false;

function renderSharedItemCard(item, { canManage, expanded }) {
  const note = String(item.note || "");
  const linkOnly = item.visibility === "link";
  const noteHtml = expanded
    ? `<div class="history-shared-note-edit">${renderNoteField(note, item.note_edited_at, "Poznámka ke sdílené položce…")}</div>`
    : note
      ? `<p class="history-shared-note">${escapeHtml(note)}</p>${item.note_edited_at ? `<p class="note-meta">${renderNoteEdited(item.note_edited_at)}</p>` : ""}`
      : "";
  return `
    <section class="history-block history-shared-meta">
      <div class="shared-card-head">
        <p class="history-shared-author"><span>Sdílel(a)</span> ${escapeHtml(item.author_name || "Anonym")}</p>
        <span class="history-shared-badge">${linkOnly ? "Sdíleno jen odkazem" : "Sdíleno všem"}</span>
        <div class="shared-card-actions">
          <span class="copy-status" role="status" aria-live="polite"></span>
          <button type="button" class="ghost-button" data-copy-shared-link>Kopírovat odkaz</button>
          ${
            canManage
              ? `<button type="button" class="ghost-button" data-shared-card-toggle aria-expanded="${expanded}">${expanded ? "Sbalit ▴" : "Upravit ▾"}</button>`
              : ""
          }
        </div>
      </div>
      ${noteHtml}
      ${
        expanded
          ? `<div class="shared-card-manage">
              <p class="share-state-line">${linkOnly ? "Neukazuje se v seznamu Sdílené, otevře ji jen ten, kdo má odkaz." : "Vidí ji všichni v záložce Sdílené."}</p>
              <input type="text" class="history-link-input" readonly value="${escapeHtml(sharedItemUrl(item.id))}" aria-label="Odkaz na sdílenou položku" />
              <div class="share-state-actions">
                <button type="button" class="ghost-button" data-share-action="visibility" data-visibility="${linkOnly ? "listed" : "link"}">${
                  linkOnly ? "Zobrazit všem ve Sdílených" : "Skrýt ze Sdílených (jen odkazem)"
                }</button>
                <button type="button" class="ghost-button history-unshare" data-share-action="unshare">Zrušit sdílení</button>
              </div>
            </div>`
          : ""
      }
    </section>
  `;
}

function bindCopySharedLinkButton(container, sharedId) {
  const button = container?.querySelector("[data-copy-shared-link]");
  if (!button) {
    return;
  }
  const status = container.querySelector(".copy-status");
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(sharedItemUrl(sharedId));
      showCopyStatus(status, "Odkaz zkopírován.");
    } catch {
      showCopyStatus(status, `Zkopíruj odkaz ručně: ${sharedItemUrl(sharedId)}`, true);
    }
  });
}

function renderSharedHistoryDetail(item) {
  const canManage = sharedItemManageable(item);
  const expanded = canManage && sharedCardExpanded;
  // The copy buttons read the entry on display from here.
  historyDetailEntry = item;
  historyDetail.innerHTML = `
    <div class="history-detail-header">
      <div>
        <h3>${escapeHtml(item.question)}</h3>
        <p>${item.mode === "retrieve" ? "Pouze vyhledání zdrojů" : "Vygenerovaná odpověď"} · ${item.created_at ? `vygenerováno ${formatHistoryTime(item.created_at)} · ` : ""}sdíleno ${formatHistoryTime(item.shared_at)}</p>
      </div>
      <div class="history-detail-actions">
        <button id="reuseSharedButton" type="button">Načíst do formuláře</button>
        ${continueStoredEntryButton(item)}
      </div>
    </div>
    ${renderHistoryQueryTransform(item)}
    ${renderSharedItemCard(item, { canManage, expanded })}
    ${renderHistorySettings(item)}
    ${renderHistoryAnswer(item)}
    ${renderHistoryDocuments(item)}
  `;

  historyDetail.querySelector("#reuseSharedButton")?.addEventListener("click", () => {
    // Shared items share the local entry shape, so the same restore path works.
    applyHistoryEntryToForm(item);
    historyDialog.close();
  });
  historyDetail
    .querySelector("#continueHistoryButton")
    ?.addEventListener("click", () => continueStoredEntryInConversation(item));
  historyDetail.querySelector("[data-shared-card-toggle]")?.addEventListener("click", () => {
    sharedCardExpanded = !sharedCardExpanded;
    renderSharedHistoryDetail(item);
  });
  bindCopySharedLinkButton(historyDetail.querySelector(".shared-card-head"), item.id);
  bindSharedLinkRow(historyDetail);
  bindShareActions(historyDetail, {
    sharedId: item.id,
    setStatus: (message) => setHistoryShareStatus(message),
    onChange: (message, isError) => {
      setHistoryShareStatus(message, isError ? "error" : "success");
      renderSharedHistory();
    },
  });
  bindNoteField(historyDetail, async (value) => {
    try {
      const updated = await updateSharedItem(item.id, { note: value });
      // Keep the item on display in step, so collapsing the card shows the new text.
      item.note = value;
      item.note_edited_at = updated.note_edited_at;
      return { message: "Uloženo.", noteEditedAt: updated.note_edited_at };
    } catch (error) {
      return { message: error.message, error: true, noteEditedAt: item.note_edited_at };
    }
  });

  mountHistoryDetailSources(item);
}

// --- Shared item links ---------------------------------------------------------
// `?shared=<id>` opens the history dialog on that item. Link-only items are not
// in the fetched list, so the one opened by link is kept and merged back in.
const SHARED_ITEM_URL_PARAM = "shared";
let linkedSharedItem = null;

function sharedItemUrl(sharedId) {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = "";
  url.searchParams.set(SHARED_ITEM_URL_PARAM, sharedId);
  return url.toString();
}

function withLinkedSharedItem(items) {
  if (!linkedSharedItem || items.some((item) => item.id === linkedSharedItem.id)) {
    return items;
  }
  return [...items, linkedSharedItem].sort((a, b) =>
    String(b.shared_at || "").localeCompare(String(a.shared_at || "")),
  );
}

// A read-only field holds the URL so it can still be selected by hand where the
// clipboard API is unavailable (plain-HTTP deployments).
function renderSharedLinkRow(sharedId) {
  return `
    <div class="history-link-row">
      <input type="text" class="history-link-input" readonly value="${escapeHtml(sharedItemUrl(sharedId))}" aria-label="Odkaz na sdílenou položku" />
      <button type="button" class="ghost-button" data-copy-shared-link>Kopírovat odkaz</button>
      <span class="copy-status" role="status" aria-live="polite"></span>
    </div>
  `;
}

function bindSharedLinkRow(container) {
  const row = container.querySelector(".history-link-row");
  if (!row) {
    return;
  }
  const input = row.querySelector(".history-link-input");
  const status = row.querySelector(".copy-status");
  input.addEventListener("focus", () => input.select());
  row.querySelector("[data-copy-shared-link]").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      showCopyStatus(status, "Odkaz zkopírován.");
    } catch {
      input.focus();
      input.select();
      showCopyStatus(status, "Zkopíruj odkaz ručně (Ctrl+C).", true);
    }
  });
}

function clearSharedItemLinkFromUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(SHARED_ITEM_URL_PARAM)) {
    return;
  }
  url.searchParams.delete(SHARED_ITEM_URL_PARAM);
  window.history.replaceState(null, "", url.toString());
}

// Started at page load, alongside loadSettings: a `?shared=<id>` link shows its
// item as soon as the item arrives, not after everything else the page loads.
// Null when the URL carries no shared id.
function fetchSharedItemFromUrl() {
  const sharedId = new URLSearchParams(window.location.search).get(SHARED_ITEM_URL_PARAM);
  if (!sharedId) {
    return null;
  }
  return fetch(`shared-history/${encodeURIComponent(sharedId)}?${ownerQuery()}`).then((response) => {
    if (!response.ok) {
      throw new Error(
        response.status === 404
          ? "Sdílená položka z odkazu neexistuje (možná bylo sdílení zrušeno)."
          : "Sdílenou položku z odkazu se nepodařilo načíst.",
      );
    }
    return response.json();
  });
}

// The dialog opens at once and shows the item alone. Before settings no WP is
// known (every entry resolves to none), so the filter starts on all of them.
// Everything that needs settings waits for them: the WP switch (applied after
// loadSettings, so it cannot overwrite it), the admin's manage rights, and the
// full shared list, which then loads in the background around the item.
async function openSharedItemFromUrl(itemRequest, settingsReady) {
  if (!itemRequest) {
    return;
  }
  renderAuthorName();
  historyDialog.showModal();
  setHistoryTab("shared", { loadShared: false });
  historyList.innerHTML = `<p class="history-empty">Načítám sdílenou položku…</p>`;
  historyDetail.innerHTML = "";
  let item = null;
  let itemError = null;
  try {
    item = await itemRequest;
  } catch (error) {
    itemError = error;
  }
  if (item) {
    linkedSharedItem = item;
    selectedSharedId = item.id;
    sharedHistoryItems = withLinkedSharedItem(sharedHistoryItems);
    historyFilters.wp = "";
    if (activeHistoryTab === "shared") {
      renderSharedHistory();
      // The link is for this one item, so a narrow screen opens on it.
      showHistoryPane("detail");
    }
  } else if (activeHistoryTab === "shared") {
    setHistoryShareStatus(itemError.message, "error");
  }
  try {
    await settingsReady;
  } catch {
    // loadSettings reports its own failure on the page.
    return;
  }
  let switchedWpId = null;
  if (item) {
    const itemWpId = item.settings?.wp_id;
    if (itemWpId && resolveWpId(itemWpId) === itemWpId && itemWpId !== activeWpId) {
      selectWp(itemWpId);
      switchedWpId = itemWpId;
    }
  }
  historyFilters.wp = activeWpId;
  if (activeHistoryTab !== "shared") {
    return;
  }
  if (item) {
    // Re-render with settings in: WP labels in the filter bar, admin rights.
    renderSharedHistory();
  }
  if (switchedWpId) {
    setHistoryShareStatus(
      `Položka je z oblasti ${getWpConfig(switchedWpId)?.label || switchedWpId}, oblast byla přepnuta.`,
    );
  }
  loadSharedHistory();
}

async function shareHistoryEntry(entry, authorName, visibility) {
  const payload = {
    owner_id: getBrowserOwnerId(),
    author_name: authorName,
    note: entry.note || "",
    question: entry.question || "",
    answer: entry.answer || "",
    reasoning: entry.reasoning || "",
    mode: entry.mode || "",
    settings: entry.settings || {},
    sources: entry.sources || [],
    retrieved_chunks: entry.retrieved_chunks || [],
    source_count: entry.sourceCount || 0,
    created_at: entry.createdAt || "",
    model_used: entry.model_used || null,
    upstream_model: entry.upstream_model || null,
    response_time_seconds: entry.response_time_seconds ?? null,
    token_budget: entry.token_budget || null,
    visibility: visibility === "link" ? "link" : "listed",
  };
  const response = await fetch("shared-history", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await safeJson(response);
  if (!response.ok) {
    throw new Error(data.detail || "Sdílení položky selhalo.");
  }
  return data;
}

function requireAuthorName() {
  const authorName = ensureAuthorName();
  renderAuthorName();
  if (!authorName) {
    throw new Error("Pro sdílení je potřeba zadat jméno.");
  }
  return authorName;
}

// Shares one local entry and records the result on it. The Shared-tab cache is
// refreshed in the background.
async function shareLocalEntry(entryId, visibility) {
  const entry = findHistoryEntry(entryId);
  if (!entry) {
    throw new Error("Položka už v historii není.");
  }
  if (entry.shared_id) {
    return null;
  }
  const stored = await shareHistoryEntry(entry, requireAuthorName(), visibility);
  markLocalEntryShared(entry.id, stored);
  loadSharedHistory();
  return stored;
}

// PATCH a shared item (visibility and/or note) and mirror the result into the
// local entries, the Shared-tab cache and the item opened by link.
async function updateSharedItem(sharedId, changes) {
  const response = await fetch(`shared-history/${encodeURIComponent(sharedId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...changes,
      owner_id: getBrowserOwnerId(),
      admin_password: llmUnlockPassword.value.trim(),
    }),
  });
  const data = await safeJson(response);
  if (response.status === 404) {
    clearLocalSharedMarker(sharedId);
    throw new Error("Sdílená položka už neexistuje (sdílení bylo zrušeno).");
  }
  if (!response.ok) {
    throw new Error(data.detail || "Uložení sdílené položky selhalo.");
  }
  syncLocalEntriesFromSharedItem(data);
  if (linkedSharedItem?.id === data.id) {
    linkedSharedItem = data;
  }
  sharedHistoryItems = sharedHistoryItems.map((item) => (item.id === data.id ? data : item));
  return data;
}

async function deleteSharedItem(sharedId) {
  const params = new URLSearchParams({ owner_id: getBrowserOwnerId() });
  const response = await fetch(`shared-history/${encodeURIComponent(sharedId)}?${params.toString()}`, {
    method: "DELETE",
    headers: adminPasswordHeaders(),
  });
  if (!response.ok && response.status !== 404) {
    const data = await safeJson(response);
    throw new Error(data.detail || "Zrušení sdílení selhalo.");
  }
  clearLocalSharedMarker(sharedId);
  if (linkedSharedItem?.id === sharedId) {
    linkedSharedItem = null;
  }
  sharedHistoryItems = sharedHistoryItems.filter((item) => item.id !== sharedId);
  loadSharedHistory();
}

async function shareSelectedEntries(visibility) {
  const history = getHistoryEntries();
  const selected = history.filter((entry) => selectedShareIds.has(entry.id));
  // Sharing an entry again would create a duplicate item.
  const toShare = selected.filter((entry) => !entry.shared_id);
  const alreadyShared = selected.length - toShare.length;
  if (!toShare.length) {
    setHistoryShareStatus(alreadyShared ? "Vybrané položky už jsou sdílené." : "");
    return;
  }
  let authorName;
  try {
    authorName = requireAuthorName();
  } catch (error) {
    setHistoryShareStatus(error.message, "error");
    return;
  }
  shareSelectedListedButton.disabled = true;
  shareSelectedLinkButton.disabled = true;
  setHistoryShareStatus(`Sdílím ${toShare.length}…`);
  let shared = 0;
  const failures = [];
  for (const entry of toShare) {
    try {
      const stored = await shareHistoryEntry(entry, authorName, visibility);
      markLocalEntryShared(entry.id, stored);
      shared += 1;
    } catch (error) {
      failures.push(error.message);
    }
  }
  selectedShareIds.clear();
  const how = visibility === "link" ? " jen odkazem" : " všem";
  const skipped = alreadyShared ? ` ${alreadyShared} už bylo sdíleno dřív.` : "";
  if (failures.length) {
    setHistoryShareStatus(`Sdíleno${how} ${shared}, selhalo ${failures.length}. ${failures[0]}${skipped}`, shared ? "" : "error");
  } else {
    setHistoryShareStatus(`Sdíleno${how}: ${shared}.${skipped}`, "success");
  }
  if (activeHistoryTab === "mine") {
    renderHistory();
  }
  // Refresh the server cache so the Shared tab is up to date next time it opens.
  await loadSharedHistory();
}

// --- Share controls --------------------------------------------------------------
// One set of controls for the local detail, the Shared-tab detail and the
// main-page share panel, so all three offer the same actions and wording.

const SHARE_VISIBILITY_HINT =
  "Všem: objeví se v záložce Sdílené. Jen odkazem: otevře ji jen ten, komu pošleš odkaz.";

function renderShareButtons() {
  return `
    <button type="button" data-share-action="share" data-visibility="listed" title="Objeví se v záložce Sdílené pro všechny">Sdílet všem</button>
    <button type="button" data-share-action="share" data-visibility="link" title="Neobjeví se v seznamu; otevře ji jen ten, komu pošleš odkaz">Sdílet jen odkazem</button>
  `;
}

function renderShareState(sharedId, visibility, { manage = true } = {}) {
  const linkOnly = visibility === "link";
  return `
    <div class="share-state">
      <p class="share-state-line">
        <span class="history-shared-badge">${linkOnly ? "Sdíleno jen odkazem" : "Sdíleno všem"}</span>
        <span>${linkOnly ? "Neukazuje se v seznamu Sdílené, otevře ji jen ten, kdo má odkaz." : "Vidí ji všichni v záložce Sdílené."}</span>
      </p>
      ${renderSharedLinkRow(sharedId)}
      ${
        manage
          ? `<div class="share-state-actions">
              <button type="button" class="ghost-button" data-share-action="visibility" data-visibility="${linkOnly ? "listed" : "link"}">${
                linkOnly ? "Zobrazit všem ve Sdílených" : "Skrýt ze Sdílených (jen odkazem)"
              }</button>
              <button type="button" class="ghost-button history-unshare" data-share-action="unshare">Zrušit sdílení</button>
            </div>`
          : ""
      }
    </div>
  `;
}

const SHARE_ACTION_MESSAGES = {
  listed: "Sdíleno všem.",
  link: "Sdíleno jen odkazem. Zkopíruj odkaz a pošli ho.",
  toListed: "Položka je teď vidět ve Sdílených.",
  toLink: "Položka je teď dostupná jen přes odkaz.",
  unshare: "Sdílení bylo zrušeno.",
};

// Binds every [data-share-action] button in `container`. `entryId` names the
// local entry (needed to share); `sharedId` is used when there is none.
function bindShareActions(container, { entryId = null, sharedId = null, setStatus, onChange }) {
  const buttons = [...container.querySelectorAll("button[data-share-action]")];
  for (const button of buttons) {
    button.addEventListener("click", async () => {
      const action = button.dataset.shareAction;
      const visibility = button.dataset.visibility;
      const targetSharedId = (entryId !== null ? findHistoryEntry(entryId)?.shared_id : null) || sharedId;
      if (action === "unshare" && !window.confirm("Zrušit sdílení? Odkaz přestane fungovat a položka zmizí ze Sdílených.")) {
        return;
      }
      buttons.forEach((item) => {
        item.disabled = true;
      });
      setStatus(action === "unshare" ? "Ruším sdílení…" : "Ukládám…");
      try {
        let message;
        if (action === "share") {
          await shareLocalEntry(entryId, visibility);
          message = SHARE_ACTION_MESSAGES[visibility === "link" ? "link" : "listed"];
        } else if (action === "visibility") {
          await updateSharedItem(targetSharedId, { visibility });
          message = SHARE_ACTION_MESSAGES[visibility === "link" ? "toLink" : "toListed"];
        } else {
          await deleteSharedItem(targetSharedId);
          message = SHARE_ACTION_MESSAGES.unshare;
        }
        onChange(message, false);
      } catch (error) {
        onChange(error.message, true);
      }
    });
  }
}

function renderNoteEdited(noteEditedAt) {
  return noteEditedAt
    ? `<span class="note-edited" title="Poznámka byla upravena po sdílení">upraveno ${escapeHtml(formatHistoryTime(noteEditedAt))}</span>`
    : "";
}

function renderNoteField(note, noteEditedAt, placeholder) {
  return `
    <textarea class="history-note-input" data-note-input rows="1" placeholder="${escapeHtml(placeholder)}">${escapeHtml(note || "")}</textarea>
    <p class="note-meta">
      <span data-note-edited>${renderNoteEdited(noteEditedAt)}</span>
      <span class="share-status" data-note-status role="status" aria-live="polite"></span>
    </p>
  `;
}

// Saves on change (blur), not per keystroke, and never re-renders: a re-render on
// blur would swallow the click that caused it. `save` resolves to
// { message, error, noteEditedAt }.
function bindNoteField(container, save) {
  const input = container.querySelector("[data-note-input]");
  if (!input) {
    return;
  }
  autosizeNoteInput(input);
  input.addEventListener("change", async () => {
    const status = container.querySelector("[data-note-status]");
    setInlineStatus(status, "Ukládám…");
    const result = await save(input.value);
    setInlineStatus(status, result.message, result.error);
    const edited = container.querySelector("[data-note-edited]");
    if (edited) {
      edited.innerHTML = renderNoteEdited(result.noteEditedAt);
    }
  });
}

// The note box is one line until it holds more. CSS `field-sizing: content`
// does this where supported; elsewhere it is resized here as the text changes.
const NOTE_FIELD_SIZING = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");

function autosizeNoteInput(input) {
  if (NOTE_FIELD_SIZING) {
    return;
  }
  const fit = () => {
    if (!input.offsetParent) {
      return;
    }
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
  };
  input.addEventListener("input", fit);
  input.addEventListener("focus", fit);
  requestAnimationFrame(fit);
}

function setInlineStatus(element, message, isError = false) {
  if (!element) {
    return;
  }
  element.textContent = message || "";
  element.classList.toggle("error", Boolean(isError));
}

// A local entry's note; for a shared entry the shared item gets the same text,
// since it is one note.
async function saveHistoryEntryNote(entryId, note) {
  updateLocalHistoryEntryNote(entryId, note);
  const entry = findHistoryEntry(entryId);
  if (!entry?.shared_id) {
    return { message: "Uloženo.", noteEditedAt: null };
  }
  try {
    const item = await updateSharedItem(entry.shared_id, { note });
    return { message: "Uloženo i ve sdílené položce.", noteEditedAt: item.note_edited_at };
  } catch (error) {
    return {
      message: `Uloženo jen u tebe: ${error.message}`,
      error: true,
      noteEditedAt: findHistoryEntry(entryId)?.note_edited_at || null,
    };
  }
}

// Shared items opened in this dialog session whose local copy was refreshed
// from the server (an admin may have edited the note or unshared the item).
const syncedSharedIds = new Set();

async function refreshLocalSharedEntry(entry) {
  if (!entry.shared_id || syncedSharedIds.has(entry.shared_id)) {
    return;
  }
  syncedSharedIds.add(entry.shared_id);
  let changed = false;
  try {
    const response = await fetch(`shared-history/${encodeURIComponent(entry.shared_id)}?${ownerQuery()}`);
    if (response.status === 404) {
      clearLocalSharedMarker(entry.shared_id);
      changed = true;
    } else if (response.ok) {
      changed = syncLocalEntriesFromSharedItem(await response.json());
    }
  } catch {
    return;
  }
  const typing = document.activeElement?.matches?.("[data-note-input]");
  if (changed && !typing && activeHistoryTab === "mine" && selectedHistoryId === entry.id && historyDialog.open) {
    renderHistory();
  }
}

// The entry currently mounted in the history detail, for the copy buttons.
let historyDetailEntry = null;

function renderHistoryDetail(entry) {
  if (historyDetailEntry?.id !== entry.id) {
    historySharePanelEntryId = null;
  }
  historyDetailEntry = entry;
  historyDetail.innerHTML = `
    <div class="history-detail-header">
      <div>
        <h3>${escapeHtml(entry.question)}</h3>
        <p>${entry.mode === "retrieve" ? "Pouze vyhledání zdrojů" : "Vygenerovaná odpověď"} · ${formatHistoryTime(entry.createdAt)}${
          entry.shared_id
            ? ` <span class="history-shared-badge">${entry.shared_visibility === "link" ? "Sdíleno jen odkazem" : "Sdíleno všem"}</span>`
            : ""
        }</p>
      </div>
      <div class="history-detail-actions">
        <button id="reuseHistoryButton" type="button">Načíst do formuláře</button>
        ${continueStoredEntryButton(entry)}
        <button id="deleteHistoryEntryButton" type="button" class="history-unshare">Smazat</button>
      </div>
    </div>
    ${renderHistoryQueryTransform(entry)}
    <section class="history-block history-note-block">
      <h4>Poznámka</h4>
      ${renderNoteField(entry.note, entry.note_edited_at, entry.shared_id ? "Poznámka ke sdílené položce…" : "Volitelná poznámka; při sdílení se sdílí s položkou…")}
    </section>
    ${renderHistorySettings(entry)}
    ${renderHistoryAnswer(entry, { share: true })}
    ${renderHistoryDocuments(entry, { share: true })}
  `;

  bindHistorySharePanel(entry);
  bindNoteField(historyDetail.querySelector(".history-note-block"), (note) => saveHistoryEntryNote(entry.id, note));

  historyDetail.querySelector("#reuseHistoryButton")?.addEventListener("click", () => {
    applyHistoryEntryToForm(entry);
    historyDialog.close();
  });
  historyDetail
    .querySelector("#continueHistoryButton")
    ?.addEventListener("click", () => continueStoredEntryInConversation(entry));

  historyDetail.querySelector("#deleteHistoryEntryButton")?.addEventListener("click", () => {
    const warning = entry.shared_id ? "\n\nSdílená položka zůstane sdílená, dokud nezrušíš sdílení." : "";
    if (!window.confirm(`Smazat tuto položku z historie?${warning}`)) {
      return;
    }
    const remainingHistory = getHistoryEntries().filter((item) => item.id !== entry.id);
    const { filtered } = applyHistoryFilters(getHistoryEntries());
    const index = filtered.findIndex((item) => item.id === entry.id);
    saveHistoryEntriesSafely(remainingHistory);
    const next = filtered[index + 1] || filtered[index - 1];
    selectedHistoryId = next ? next.id : null;
    renderHistory();
    showHistoryPane("list");
  });

  mountHistoryDetailSources(entry);
  refreshLocalSharedEntry(entry);
}

// Which local entry's share panel is open. Kept across re-renders of the
// detail (a share action redraws it) and dropped when another entry is shown.
let historySharePanelEntryId = null;

function renderHistoryShareToggle(entry) {
  const open = historySharePanelEntryId === entry.id;
  return `<button type="button" class="ghost-button share-toggle${entry.shared_id ? " is-shared" : ""}" data-history-share-toggle aria-expanded="${open}" aria-controls="historySharePanel">${shareToggleContent(entry)}</button>`;
}

function renderHistorySharePanel(entry) {
  if (historySharePanelEntryId !== entry.id) {
    return `<section id="historySharePanel" class="answer-share-panel" hidden></section>`;
  }
  return `<section id="historySharePanel" class="answer-share-panel">${renderSharePanelContent(entry, { withNote: false })}</section>`;
}

function bindHistorySharePanel(entry) {
  historyDetail.querySelector("[data-history-share-toggle]")?.addEventListener("click", () => {
    historySharePanelEntryId = historySharePanelEntryId === entry.id ? null : entry.id;
    renderHistoryDetail(findHistoryEntry(entry.id) || entry);
  });
  const panel = historyDetail.querySelector("#historySharePanel");
  if (!panel || panel.hidden) {
    return;
  }
  bindSharePanel(panel, entry, {
    withNote: false,
    rerender: () => {
      renderHistory();
      return historyDetail.querySelector("#historySharePanel");
    },
  });
}

function renderHistoryQueryTransform(entry) {
  const originalQuestion = String(entry.original_question || entry.question || "").trim();
  const retrievalQuery = String(entry.retrieval_query || entry.settings?.retrieval_query || "").trim();
  if (!retrievalQuery || retrievalQuery === originalQuestion) {
    return "";
  }
  const usedForAnswer = Boolean(
    entry.use_retrieval_query_for_answer ?? entry.settings?.use_retrieval_query_for_answer,
  );
  return `
    <section class="history-block">
      <h4>Upravený dotaz pro vyhledávání</h4>
      <p class="history-question">${escapeHtml(retrievalQuery)}</p>
      <p class="field-note">${
        usedForAnswer
          ? "Upravený dotaz byl použit také pro generování odpovědi."
          : "Pro generování odpovědi byl použit původní dotaz."
      }</p>
    </section>
  `;
}

// "Použitá nastavení" starts collapsed so the answer sits higher; once opened
// it stays open for the next entries (and across re-renders) until closed.
let historySettingsOpen = false;

historyDetail?.addEventListener(
  "toggle",
  (event) => {
    if (event.target.matches?.("[data-history-settings]")) {
      historySettingsOpen = event.target.open;
    }
  },
  true,
);

// Shared between local (renderHistoryDetail) and server (renderSharedHistoryDetail)
// detail panes, which order them differently: the answer, the "Použitá
// nastavení" section with the Feature-2 verbatim prompt toggle, and the sources
// placeholder (#historySources, filled by mountHistoryDetailSources after
// innerHTML is set). `share` adds the Sdílet toggle and its panel (local
// entries only): beside the copy buttons, or atop the documents when there is
// no answer to copy.
function historyEntrySources(entry) {
  const chunks = entry.retrieved_chunks || [];
  return (entry.sources && entry.sources.length ? entry.sources : chunksToSources(chunks)) || [];
}

function renderHistoryAnswer(entry, { share = false } = {}) {
  if (!entry.answer) {
    return "";
  }
  const sources = historyEntrySources(entry);
  return `
    <section class="history-block">
      <h4>Odpověď</h4>
      <div class="answer-actions">
        <button type="button" class="ghost-button" data-copy-scope="history">Kopírovat odpověď</button>
        ${sources.length ? `<button type="button" class="ghost-button" data-copy-scope="history" data-copy-sources="1">Kopírovat se zdroji</button>` : ""}
        ${share ? renderHistoryShareToggle(entry) : ""}
        <span class="copy-status" role="status" aria-live="polite"></span>
      </div>
      ${share ? renderHistorySharePanel(entry) : ""}
      ${renderStoredReasoning(entry.reasoning)}
      <div class="history-answer">${renderMarkdown(entry.answer, sources, "history-source")}</div>
    </section>
  `;
}

// A stored trace opens collapsed, like a finished live answer's.
function renderStoredReasoning(reasoning) {
  const text = String(reasoning || "").trim();
  if (!text) {
    return "";
  }
  return `<details class="reasoning-panel">
      <summary>Uvažování modelu</summary>
      <pre class="reasoning-text">${escapeHtml(text)}</pre>
    </details>`;
}

function historyCollectionLabel(settings) {
  if (settings?.use_sources === false) {
    return NO_SOURCES_LABEL;
  }
  const retrieval = settings?.retrieval;
  if (retrieval?.collection) {
    return collectionLabel(retrieval.collection);
  }
  // A retriever that is one corpus: the WP collection on it.
  const collection = (appSettings.wps || [])
    .flatMap((wp) => wp.collections || [])
    .find((item) => retrieval?.retriever && item.retriever === retrieval.retriever && !item.collection);
  return collection?.label || retrieval?.retriever || null;
}

// The retriever a saved request searched. One saved before retrievers were
// named has only its collection, which the WP collections know.
function savedRetrieverId(settings) {
  const retrieval = settings?.retrieval;
  if (retrieval?.retriever) {
    return retrieval.retriever;
  }
  const collection = (appSettings.wps || [])
    .flatMap((wp) => wp.collections || [])
    .find((item) => retrieval?.collection && item.collection === retrieval.collection);
  return collection?.retriever || null;
}

function retrieverLabel(id) {
  return findRetriever(retrieverDescriptors(), id)?.label || id;
}

// The saved retriever options, each under its label when the retriever still
// describes it.
function renderRetrievalOptionSettings(settings) {
  const retrieval = settings?.retrieval || {};
  const retriever = findRetriever(retrieverDescriptors(), savedRetrieverId(settings));
  return Object.entries(retrieval.options || {})
    .map(([name, value]) => {
      const label = retriever?.options?.find((option) => option.name === name)?.label || name;
      return renderSetting(label, typeof value === "boolean" ? (value ? "ano" : "ne") : value);
    })
    .join("");
}

function renderHistorySettings(entry) {
  const modelId = entry.model_used || entry.settings?.model;
  // Local entries say createdAt, shared ones created_at; both mark when the
  // answer was generated, as opposed to shared_at.
  const generatedAt = entry.createdAt || entry.created_at || "";
  const settingsSummary = [promptPresetLabelFromSettings(entry.settings), formatModelUsageLabel(modelId, entry.upstream_model)]
    .filter((part) => part && part !== "—")
    .join(" · ");
  return `
    <details class="history-settings" data-history-settings ${historySettingsOpen ? "open" : ""}>
      <summary>
        <h4>Použitá nastavení</h4>
        ${settingsSummary ? `<span class="history-settings-summary">${escapeHtml(settingsSummary)}</span>` : ""}
      </summary>
      <div class="history-settings-body">
      <div class="settings-grid">
        ${renderSetting("WP", wpLabelFromSettings(entry.settings))}
        ${renderSetting("Prompt", promptPresetLabelFromSettings(entry.settings))}
        ${renderSetting("Kolekce", historyCollectionLabel(entry.settings))}
        ${renderPromptNoteSetting(entry.settings)}
        ${renderPlaceholderSettings(entry.settings)}
        ${renderSetting("Poskytovatel", entry.settings?.llm_provider)}
        ${renderSetting("Model", formatModelUsageLabel(modelId, entry.upstream_model), rawModelUsageLabel(modelId, entry.upstream_model))}
        ${entry.cache_hit
          ? renderSetting("Doba odpovědi", "z mezipaměti")
          : renderSetting("Doba odpovědi", entry.response_time_seconds ? `${entry.response_time_seconds}s` : null)}
        ${renderSetting("Vygenerováno", generatedAt ? formatHistoryTime(generatedAt) : null)}
        ${entry.shared_at ? renderSetting("Sdíleno", formatHistoryTime(entry.shared_at)) : ""}
      </div>
      <details class="history-technical">
        <summary>Technická nastavení</summary>
        <div class="settings-grid">
          ${renderSetting("Model (přesný název)", rawModelUsageLabel(modelId, entry.upstream_model))}
          ${renderSetting("LLM endpoint", entry.settings?.llm_base_url)}
          ${renderSetting("Pouze zdroje", entry.mode === "retrieve" ? "ano" : "ne")}
          ${renderSetting("Vyhledávání", retrieverLabel(savedRetrieverId(entry.settings)))}
          ${renderSetting("Top-k", entry.settings?.retrieval?.top_k)}
          ${renderSetting("Context window", entry.token_budget?.context_window_tokens || entry.settings?.context_window_tokens)}
          ${renderSetting("Tokenů ve zdrojích", entry.token_budget?.estimated_source_tokens)}
          ${renderRetrievalOptionSettings(entry.settings)}
        </div>
      </details>
      ${renderVerbatimPromptDetails(entry.settings)}
      </div>
    </details>
  `;
}

function renderHistoryDocuments(entry, { share = false } = {}) {
  return `
    <section class="history-block">
      <h4>Nalezené dokumenty</h4>
      ${
        share && !entry.answer
          ? `<div class="answer-actions">${renderHistoryShareToggle(entry)}</div>${renderHistorySharePanel(entry)}`
          : ""
      }
      <div id="historySources" class="sources history-sources"></div>
    </section>
  `;
}

function renderPromptNoteSetting(settings) {
  const note = promptPresetNoteFromSettings(settings);
  if (!note) {
    return "";
  }
  return `
    <div class="setting-card history-prompt-note">
      <span>Poznámka k promptu</span>
      <strong>${escapeHtml(note)}</strong>
    </div>
  `;
}

function promptPresetNoteFromSettings(settings) {
  if (Object.prototype.hasOwnProperty.call(settings || {}, "prompt_preset_note")) {
    return String(settings.prompt_preset_note || "").trim();
  }
  return promptPresetNote(getPromptPresetById(promptPresetIdFromSettings(settings)));
}

// Feature 2: collapsed-by-default verbatim system + user prompt. Both come from
// the entry's stored settings payload (system_prompt / user_prompt_template),
// which may be null when the prompt matched the built-in default.
function renderVerbatimPromptDetails(settings) {
  const systemPromptText = String(settings?.system_prompt || "").trim();
  const userPromptText = String(settings?.user_prompt_template || "").trim();
  const blocks = [];
  if (systemPromptText) {
    blocks.push(`<div class="history-verbatim-block"><h5>Systémový prompt</h5><pre>${escapeHtml(systemPromptText)}</pre></div>`);
  }
  if (userPromptText) {
    blocks.push(`<div class="history-verbatim-block"><h5>Šablona uživatelského promptu</h5><pre>${escapeHtml(userPromptText)}</pre></div>`);
  }
  const body = blocks.length
    ? blocks.join("")
    : `<p class="history-verbatim-empty">Přesné znění promptu nebylo uloženo.</p>`;
  return `
    <details class="history-verbatim">
      <summary>Zobrazit přesné znění promptu</summary>
      ${body}
    </details>
  `;
}

// Fills the #historySources placeholder produced by renderHistoryDocuments.
// Budget fields are absent on shared items, so the notes simply render nothing.
function mountHistoryDetailSources(entry) {
  const chunks = entry.retrieved_chunks || [];
  const omittedChunks = entry.omitted_chunks || [];
  const sources = (entry.sources && entry.sources.length ? entry.sources : chunksToSources(chunks)) || [];
  const historySources = historyDetail.querySelector("#historySources");
  if (!historySources) {
    return;
  }
  const retrievalQuery = entry.retrieval_query || entry.settings?.retrieval_query || entry.question;
  // History replays a finished answer, so it opens directly in the settled
  // state: citation order, uncited collapsed, no streaming notice.
  const orderedCitationIds = extractOrderedCitationIds(entry.answer || "");
  let historyView = completedSourcesView(
    createSourcesView({ canFlip: entry.mode !== "retrieve" }),
    orderedCitationIds,
  );
  const combined = withOmittedChunks(sources, chunks, omittedChunks);
  const renderHistorySources = () => {
    renderSourceCards(
      historySources,
      combined.sources,
      combined.chunks,
      retrievalQuery,
      layoutSources(combined.sources, historyView, {
        orderedCitationIds,
        omittedCitationIds: combined.omittedCitationIds,
      }),
      "history-source",
      (patch) => {
        historyView = { ...historyView, ...patch };
        renderHistorySources();
      },
    );
  };
  renderHistorySources();
  renderBudgetNotes(
    historySources,
    entry.chunk_budget_warnings || [],
    omittedChunks,
    entry.token_budget || null,
    entry.conversation_summary || "",
  );
}

function renderSetting(label, value, title = "") {
  const displayValue = label === "Poskytovatel" ? providerLabelForId(value) : value;
  return `
    <div class="setting-card"${title ? ` title="${escapeHtml(title)}"` : ""}>
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(displayValue ?? "—")}</strong>
    </div>
  `;
}

// Render one setting card per saved placeholder selection, labeled by the def
// (and, for selects, the chosen option's label). Defs come from the entry's saved
// inline `placeholder_defs` overlaid on the current merged globals.
function renderPlaceholderSettings(settings) {
  const selections = settings?.selections && typeof settings.selections === "object" ? settings.selections : {};
  const inline = settings?.placeholder_defs && typeof settings.placeholder_defs === "object" ? settings.placeholder_defs : {};
  const globals = globalPlaceholderDefs();
  return Object.entries(selections)
    .map(([name, value]) => {
      const def = inline[name] || globals[name] || null;
      const label = def?.label || name;
      let display = value;
      if (def?.kind === "select") {
        const option = (Array.isArray(def.options) ? def.options : []).find((item) => item.name === value);
        display = option?.label || value;
      } else if (def?.kind === "text") {
        display = String(value || "").trim() || "žádné";
      }
      return renderSetting(label, display);
    })
    .join("");
}

// History records what an answer actually ran with, so the name stored at the
// time wins: renaming a profile today must not rewrite yesterday's entries.
function promptPresetLabelFromSettings(settings) {
  const presetId = promptPresetIdFromSettings(settings);
  return settings?.prompt_preset_name || getPromptPresetById(presetId)?.name || presetId;
}

// The conversation chip describes settings that are still editable, so it
// follows the profile's current name rather than the one stored with the thread.
function currentPromptPresetLabelFromSettings(settings) {
  const presetId = promptPresetIdFromSettings(settings);
  return getPromptPresetById(presetId)?.name || settings?.prompt_preset_name || presetId;
}

function wpLabelFromSettings(settings) {
  const wp = getWpConfig(resolveWpId(settings?.wp_id));
  return wp?.label || settings?.wp_id || "";
}

function promptPresetIdFromSettings(settings) {
  const savedId = settings?.prompt_preset_id;
  if (promptPresetExists(savedId)) {
    return normalizePromptPresetId(savedId);
  }
  return defaultPromptPresetId(resolveWpId(settings?.wp_id));
}

function applyHistoryEntryToForm(entry) {
  question.value = entry.question || "";
  // A history restore is another deliberate user choice; pending prepared-
  // question loads must not replace it even if the text happens to match an
  // earlier request snapshot.
  questionEditRevision += 1;
  managedQuestion = null;
  const providerValue = normalizeProviderId(entry.settings?.llm_provider || llmProvider.value || "");
  if (providerValue) {
    loadProviderValues(providerValue, { preferStored: true });
  }
  activeWpId = resolveWpId(entry.settings?.wp_id);
  wpSelect.value = activeWpId;
  syncProviderOptionsToWp(providerValue || undefined);
  applyRetrievalSettings(entry.settings?.retrieval, entry.settings?.use_sources);
  const savedPromptId = promptPresetIdFromSettings(entry.settings || {});
  if (promptPresetExists(savedPromptId)) {
    // Re-selects the prompt and re-renders controls reset to the prompt defaults.
    applyPromptPresetById(savedPromptId);
  } else {
    renderPromptPresets(defaultPromptPresetId());
  }
  // Re-apply any saved prompt-text overrides, which can change the active tokens,
  // then re-render controls before restoring the saved selection values.
  systemPrompt.value = entry.settings?.system_prompt || systemPrompt.value;
  userPromptTemplate.value = entry.settings?.user_prompt_template || userPromptTemplate.value;
  renderPlaceholderControls();
  applyPlaceholderSelections(entry.settings?.selections);
  updatePromptTemplateWarning();
  refreshModelOptions(appSettings);
  const modelValue = entry.settings?.model || "";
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
  persistLlmSettings();
  syncCollectionWithPrompt();
  const restoredRetrievalQuery = String(
    entry.retrieval_query || entry.settings?.retrieval_query || "",
  ).trim();
  const restoredActionId = String(
    entry.query_transform_action_id || entry.settings?.query_transform_action_id || "",
  ).trim();
  // Force the inline rows to rebuild fresh for the restored question; the row
  // matching restoredActionId (if the action still exists) is re-populated
  // below, once renderQueryTransformSection() has rebuilt fresh row state.
  queryTransformSelectedActionId = null;
  queryTransformRowsQuestion = null;
  if (restoredRetrievalQuery && restoredRetrievalQuery !== question.value.trim()) {
    appliedQueryTransform = {
      originalQuestion: question.value,
      retrievalQuery: restoredRetrievalQuery,
      useForAnswer: Boolean(
        entry.use_retrieval_query_for_answer ?? entry.settings?.use_retrieval_query_for_answer,
      ),
      actionId: restoredActionId || null,
    };
  } else {
    appliedQueryTransform = null;
  }
  renderQueryTransformSection();
  if (appliedQueryTransform) {
    // A history item with an explicit retrieval query should restore that
    // query even when the profile's current automatic default is disabled.
    queryTransformApplyEnabled = true;
    renderQueryTransformSection();
  }
  // Older entries have no recorded action id, and a preset may have since
  // dropped/renamed the action that produced this result — in both cases
  // queryTransformRowState won't have a matching row, and we fall back to
  // just showing the applied-transform note above the (unselected) rows.
  if (appliedQueryTransform?.actionId && queryTransformRowState[appliedQueryTransform.actionId]) {
    applyQueryTransformRowResult(
      appliedQueryTransform.actionId,
      appliedQueryTransform.retrievalQuery,
      appliedQueryTransform.useForAnswer,
    );
    queryTransformSelectedActionId = appliedQueryTransform.actionId;
    updateQueryTransformRowSelectionUi();
    collapseOtherRows(appliedQueryTransform.actionId);
  }
  restoreAnswerFromHistoryEntry(entry);
  question.focus();
}

// Feature 1: render a stored entry's answer + sources back into the MAIN answer
// and source panels (the same ones live chat drives), so a past answer can be
// reviewed full-screen. Graceful for older / retrieve-only entries with missing
// fields. Works for both local entries and shared items (same shape).
function restoreAnswerFromHistoryEntry(entry) {
  dismissWelcome();
  const restoredChunks = entry.retrieved_chunks || [];
  const restoredSources = (entry.sources && entry.sources.length ? entry.sources : chunksToSources(restoredChunks)) || [];
  streamedAnswerText = entry.answer || "";
  currentAnswerSources = restoredSources;
  currentRetrievedChunks = restoredChunks;
  currentRetrievalQuery = entry.retrieval_query || entry.settings?.retrieval_query || entry.question || "";
  currentOmittedChunks = entry.omitted_chunks || [];
  currentBudgetWarnings = entry.chunk_budget_warnings || [];
  currentTokenBudget = entry.token_budget || null;
  currentConversationSummary = entry.conversation_summary || "";
  currentReasoning = entry.reasoning || "";
  // A restored answer continues like a live one. Its sources lack snippet text,
  // which the thread does not miss: earlier turns reach the model as question
  // and answer only.
  currentAnswerContinuation = continuationFromStoredEntry(entry);
  // A local entry, or a shared item this browser shared, can be shared from the
  // main page as well; anyone else's shared item cannot.
  currentAnswerHistoryId =
    getHistoryEntries().find((item) => item.id === entry.id || (item.shared_id && item.shared_id === entry.id))?.id ?? null;
  answerSharePanelOpen = false;
  renderAnswerShare();
  renderReasoning(currentReasoning);
  // Stored entries have no baseline / rescore comparison to show.
  currentBaselineChunks = [];
  currentMsearchRescoreUsed = false;
  renderAnswer(streamedAnswerText);
  // A stored answer is final, so the panel opens in the settled state rather
  // than replaying the streaming notice.
  mainSourcesView = createSourcesView({ canFlip: entry.mode !== "retrieve" });
  // renderSources internally re-applies renderBudgetNotes from the current* state
  // vars set above, mirroring the live flow.
  completeMainSources(currentAnswerSources, currentRetrievedChunks, streamedAnswerText);
}

function formatHistoryTime(timestamp) {
  try {
    return new Date(timestamp).toLocaleString("cs-CZ", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

// User accounts ---------------------------------------------------------------
// Only when the server runs with AUTH_ENABLED. A logged-out browser never gets
// here (the server sends it to the login page), so this covers the logged-in
// user: the daily request count, password change, logout and, for admins,
// user management. A logged-in admin also counts as unlocked admin access.

const accountButton = document.querySelector("#accountButton");
const accountDialog = document.querySelector("#accountDialog");
const closeAccountButton = document.querySelector("#closeAccountButton");
const accountEmail = document.querySelector("#accountEmail");
const accountAdminBadge = document.querySelector("#accountAdminBadge");
const accountQuota = document.querySelector("#accountQuota");
const logoutButton = document.querySelector("#logoutButton");
const passwordChangeForm = document.querySelector("#passwordChangeForm");
const currentPasswordInput = document.querySelector("#currentPassword");
const newPasswordInput = document.querySelector("#newPassword");
const newPasswordConfirmInput = document.querySelector("#newPasswordConfirm");
const passwordChangeStatus = document.querySelector("#passwordChangeStatus");
const accountAdminSection = document.querySelector("#accountAdminSection");
const registrationModeSelect = document.querySelector("#registrationModeSelect");
const adminUsersStatus = document.querySelector("#adminUsersStatus");
const adminUsersBody = document.querySelector("#adminUsersBody");

function accountIsAdmin() {
  return Boolean(currentAccount.enabled && currentAccount.user?.is_admin);
}

function applyAccount(account) {
  const wasAdmin = accountIsAdmin();
  currentAccount = account && typeof account === "object" ? account : { enabled: false };
  if (wasAdmin && !accountIsAdmin()) {
    // Demoted meanwhile: only a typed shared password can keep admin access.
    llmModelsUnlocked = false;
    setUnlockStatus("");
    verifyUnlockPassword({ silent: true });
  }
  if (currentAccount.enabled && !currentAccount.user) {
    // /auth/me after the session ended: nothing here is valid any more.
    goToLogin();
    return;
  }
  accountButton.hidden = !currentAccount.enabled;
  if (!currentAccount.enabled) {
    return;
  }
  accountButton.title = `Účet ${currentAccount.user.email}: denní limit dotazů, změna hesla a odhlášení.`;
  accountEmail.textContent = currentAccount.user.email;
  accountAdminBadge.hidden = !accountIsAdmin();
  accountAdminSection.hidden = !accountIsAdmin();
  for (const block of document.querySelectorAll("[data-account-help]")) {
    block.hidden = (block.dataset.accountHelp === "admin") !== accountIsAdmin();
  }
  if (accountIsAdmin()) {
    llmModelsUnlocked = true;
    setUnlockStatus("Admin přístup je aktivní díky přihlášenému admin účtu.", "success");
  }
  renderCacheButton();
  renderAccountQuota();
  renderAccountHistoryMode();
}

function renderAccountQuota() {
  accountQuota.textContent = quotaText(currentAccount);
}

function goToLogin() {
  window.location.href = `login${window.location.search}`;
}

function handleAccountResponse(response) {
  // The app page only ever calls the API logged in (a wrong current password is
  // a 400), so any 401 means the session expired or an admin ended it.
  if (response.status === 401) {
    goToLogin();
    return;
  }
  const remaining = response.headers.get("X-Daily-Requests-Remaining");
  if (remaining !== null && currentAccount.enabled) {
    currentAccount = accountWithRemaining(currentAccount, remaining);
    renderAccountQuota();
  }
}

async function accountRequest(url, { method = "POST", body } = {}) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? {} : await safeJson(response);
  if (!response.ok) {
    throw requestError(data.detail, "Požadavek se nepovedl.");
  }
  return data;
}

function setAccountStatus(element, message, variant = "") {
  element.textContent = message;
  element.className = variant ? `status ${variant}` : "status";
}

async function refreshAccount() {
  try {
    applyAccount(await accountRequest("auth/me", { method: "GET" }));
  } catch {
    /* Keep the last known state; the count is refreshed by the next answer anyway. */
  }
}

async function openAccountDialog() {
  setAccountStatus(passwordChangeStatus, "");
  accountDialog.showModal();
  await refreshAccount();
  if (accountIsAdmin()) {
    await loadAdminUsers();
  }
}

async function changeOwnPassword(event) {
  event.preventDefault();
  const problem = passwordProblem(newPasswordInput.value, newPasswordConfirmInput.value);
  if (problem) {
    setAccountStatus(passwordChangeStatus, problem, "error");
    return;
  }
  try {
    await accountRequest("auth/password", {
      body: { current_password: currentPasswordInput.value, new_password: newPasswordInput.value },
    });
    passwordChangeForm.reset();
    setAccountStatus(passwordChangeStatus, "Heslo je změněné. Ostatní přihlášení byla ukončena.");
  } catch (error) {
    setAccountStatus(passwordChangeStatus, error.message, "error");
  }
}

async function logoutAccount() {
  try {
    await accountRequest("auth/logout");
  } finally {
    window.location.href = "login";
  }
}

function populateRegistrationModes(selected) {
  registrationModeSelect.replaceChildren(
    ...Object.entries(REGISTRATION_MODE_LABELS).map(([value, label]) => new Option(label, value, false, value === selected)),
  );
}

async function loadAdminUsers() {
  setAccountStatus(adminUsersStatus, "Načítám uživatele…");
  try {
    const data = await accountRequest("admin/users", { method: "GET" });
    populateRegistrationModes(data.registration_mode);
    renderAdminUsers(data.users || []);
    const pending = (data.users || []).filter((user) => user.status === "pending").length;
    setAccountStatus(adminUsersStatus, pending ? `Na schválení čeká ${pending}.` : "");
  } catch (error) {
    setAccountStatus(adminUsersStatus, error.message, "error");
  }
}

// Every value goes in through textContent or a form control: an email is
// user input and may contain markup.
function renderAdminUsers(users) {
  adminUsersBody.replaceChildren(...users.map((user) => adminUserRow(user)));
}

function adminUserRow(user) {
  const row = document.createElement("tr");
  row.classList.toggle("is-pending", user.status === "pending");
  const isSelf = user.email === currentAccount.user?.email;

  const email = document.createElement("td");
  email.textContent = user.email;
  email.title = user.last_login_at ? `Naposledy přihlášen(a): ${formatAccountDate(user.last_login_at)}` : "Ještě se nepřihlásil(a).";

  const statusCell = document.createElement("td");
  const status = document.createElement("select");
  status.setAttribute("aria-label", `Stav účtu ${user.email}`);
  status.append(...Object.entries(USER_STATUS_LABELS).map(([value, label]) => new Option(label, value, false, value === user.status)));
  status.disabled = isSelf;
  status.addEventListener("change", () => updateAdminUser(user, { status: status.value }));
  statusCell.append(status);

  const adminCell = document.createElement("td");
  const admin = document.createElement("input");
  admin.type = "checkbox";
  admin.checked = Boolean(user.is_admin);
  admin.disabled = isSelf;
  admin.setAttribute("aria-label", `${user.email} je admin`);
  admin.addEventListener("change", () => updateAdminUser(user, { is_admin: admin.checked }));
  adminCell.append(admin);

  const usage = document.createElement("td");
  usage.textContent = `${user.requests_today} / ${user.requests_total}`;

  const created = document.createElement("td");
  created.textContent = formatAccountDate(user.created_at);

  const actions = document.createElement("td");
  const actionWrap = document.createElement("div");
  actionWrap.className = "account-user-actions";
  // Not on the admin's own row: a reset ends every session, this one too.
  // "Změnit heslo" in the same dialog changes their own and keeps them logged in.
  if (!isSelf) {
    const resetButton = document.createElement("button");
    resetButton.type = "button";
    resetButton.className = "secondary";
    resetButton.textContent = "Nové heslo";
    resetButton.addEventListener("click", () => resetAdminUserPassword(user));
    actionWrap.append(resetButton);
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "secondary";
    deleteButton.textContent = "Smazat";
    deleteButton.addEventListener("click", () => deleteAdminUser(user));
    actionWrap.append(deleteButton);
  }
  actions.append(actionWrap);

  row.append(email, statusCell, adminCell, usage, created, actions);
  return row;
}

async function runAdminAction(action, successMessage) {
  try {
    await action();
    await loadAdminUsers();
    if (successMessage) {
      setAccountStatus(adminUsersStatus, successMessage);
    }
  } catch (error) {
    // Reload first: it rewrites the status line, which would hide the error.
    await loadAdminUsers();
    setAccountStatus(adminUsersStatus, error.message, "error");
  }
}

function updateAdminUser(user, changes) {
  return runAdminAction(
    () => accountRequest(`admin/users/${user.id}`, { method: "PATCH", body: changes }),
    `Účet ${user.email} upraven.`,
  );
}

function resetAdminUserPassword(user) {
  const password = window.prompt(`Nové heslo pro ${user.email} (alespoň ${PASSWORD_MIN_LENGTH} znaků). Předej ho uživateli sám/sama.`);
  if (password === null) {
    return;
  }
  const problem = passwordProblem(password);
  if (problem) {
    setAccountStatus(adminUsersStatus, problem, "error");
    return;
  }
  return runAdminAction(
    () => accountRequest(`admin/users/${user.id}/password`, { body: { password } }),
    `Heslo pro ${user.email} je změněné; jeho přihlášení byla ukončena.`,
  );
}

function deleteAdminUser(user) {
  if (!window.confirm(`Smazat účet ${user.email}? Nejde to vrátit.`)) {
    return;
  }
  return runAdminAction(
    () => accountRequest(`admin/users/${user.id}`, { method: "DELETE" }),
    `Účet ${user.email} smazán.`,
  );
}

accountButton.addEventListener("click", () => openAccountDialog());
closeAccountButton.addEventListener("click", () => accountDialog.close());
accountDialog.addEventListener("click", (event) => {
  if (event.target === accountDialog) {
    accountDialog.close();
  }
});
logoutButton.addEventListener("click", () => logoutAccount());
passwordChangeForm.addEventListener("submit", changeOwnPassword);
registrationModeSelect.addEventListener("change", () => runAdminAction(
  () => accountRequest("admin/registration-mode", { method: "PUT", body: { mode: registrationModeSelect.value } }),
  "Režim registrace uložen.",
));

// Admin Cache dialog ----------------------------------------------------------
// The server's answer cache (docs/architecture.md#answer-cache): list, preview,
// pin and delete entries. For a logged-in admin account or the unlocked shared
// admin password, which goes in a header.

const cacheDialog = document.querySelector("#cacheDialog");
const cacheStats = document.querySelector("#cacheStats");
const cacheFilterForm = document.querySelector("#cacheFilterForm");
const cacheWpFilter = document.querySelector("#cacheWpFilter");
const cacheProviderFilter = document.querySelector("#cacheProviderFilter");
const cacheModelFilter = document.querySelector("#cacheModelFilter");
const cacheProfileFilter = document.querySelector("#cacheProfileFilter");
const cacheCollectionFilter = document.querySelector("#cacheCollectionFilter");
const cachePinnedFilter = document.querySelector("#cachePinnedFilter");
const cacheStaleFilter = document.querySelector("#cacheStaleFilter");
const cacheQueryFilter = document.querySelector("#cacheQueryFilter");
const cacheStatus = document.querySelector("#cacheStatus");
const cacheEntriesBody = document.querySelector("#cacheEntriesBody");
const cacheEntriesWrap = document.querySelector("#cacheEntriesWrap");
const cacheListModeButton = document.querySelector("#cacheListModeButton");
const CACHE_LIST_MODE_STORAGE_KEY = "cacheListMode";
const cachePreview = document.querySelector("#cachePreview");
const cachePreviewQuestion = document.querySelector("#cachePreviewQuestion");
const cachePreviewSettings = document.querySelector("#cachePreviewSettings");
const cachePreviewAnswer = document.querySelector("#cachePreviewAnswer");
const cachePreviewSources = document.querySelector("#cachePreviewSources");
let cacheLoadSequence = 0;
// The provider/model, profile and collection counts of the last listing, for
// the filter options.
let cacheModels = [];
let cacheProfiles = [];
let cacheCollections = [];
let cacheQueryTimer = null;

// Looks the button up itself: refreshModelOptions can run before this section.
function renderCacheButton() {
  document.querySelector("#cacheButton").hidden = !(appSettings.answer_cache_enabled && llmModelsUnlocked);
}

function cacheFilter() {
  return {
    wp_id: cacheWpFilter.value,
    llm_provider: cacheProviderFilter.value,
    model: cacheModelFilter.value,
    prompt_preset_id: cacheProfileFilter.value,
    collection: cacheCollectionFilter.value,
    pinned: cachePinnedFilter.value,
    stale: cacheStaleFilter.value,
    q: cacheQueryFilter.value,
  };
}

async function cacheRequest(url, { method = "GET", body } = {}) {
  const headers = {};
  const password = llmUnlockPassword.value.trim();
  if (password && !accountIsAdmin()) {
    headers["X-Admin-Password"] = password;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  handleAccountResponse(response);
  const data = response.status === 204 ? {} : await safeJson(response);
  if (!response.ok) {
    throw requestError(data.detail, "Požadavek na cache se nepovedl.");
  }
  return data;
}

function populateCacheWpFilter() {
  const selected = cacheWpFilter.value;
  cacheWpFilter.replaceChildren(
    new Option("Vše", ""),
    ...(appSettings.wps || []).map((wp) => new Option(wp.label || wp.id, wp.id, false, wp.id === selected)),
  );
}

function populateCacheModelFilters() {
  const options = cacheFilterOptions(cacheModels, {
    provider: cacheProviderFilter.value,
    model: cacheModelFilter.value,
  });
  const fill = (select, pairs, labelOf, titleOf = () => "") => {
    const selected = select.value;
    select.replaceChildren(new Option("Vše", ""), ...pairs.map(([value, count]) => {
      const option = new Option(`${labelOf(value)} (${count})`, value, false, value === selected);
      option.title = titleOf(value);
      return option;
    }));
  };
  fill(cacheProviderFilter, options.providers, providerLabelForId);
  fill(cacheModelFilter, options.models, (model) => shortenModelName(model) || model, (model) => model);
}

function populateCacheCountFilter(select, items, valueKey, labelOf) {
  const selected = select.value;
  select.replaceChildren(
    new Option("Vše", ""),
    ...cacheCountOptions(items, valueKey, { selected, labelOf }).map(([value, label, count]) => {
      const option = new Option(`${label} (${count})`, value, false, value === selected);
      option.title = value;
      return option;
    }),
  );
}

function populateCacheProfileCollectionFilters() {
  populateCacheCountFilter(
    cacheProfileFilter,
    cacheProfiles,
    "prompt_preset_id",
    (id, item) => item.prompt_preset_name || id,
  );
  populateCacheCountFilter(cacheCollectionFilter, cacheCollections, "collection", (id) => collectionLabel(id));
}

function readCacheListMode() {
  try {
    return normalizeCacheListMode(localStorage.getItem(CACHE_LIST_MODE_STORAGE_KEY));
  } catch {
    return normalizeCacheListMode(null);
  }
}

function applyCacheListMode(mode) {
  const normalized = normalizeCacheListMode(mode);
  cacheEntriesWrap.dataset.mode = normalized;
  cacheListModeButton.textContent = cacheListModeButtonLabel(normalized);
  cacheListModeButton.setAttribute("aria-expanded", String(normalized !== "collapsed"));
  try {
    localStorage.setItem(CACHE_LIST_MODE_STORAGE_KEY, normalized);
  } catch {
    // Only a convenience: the list still works with the default mode.
  }
}

async function openCacheDialog() {
  applyCacheListMode(readCacheListMode());
  populateCacheWpFilter();
  populateCacheWarmForm();
  cacheDialog.showModal();
  await Promise.all([loadCacheEntries(), loadCacheWarmStatus()]);
}

let cacheMatchingCount = null;

async function loadCacheEntries() {
  const sequence = ++cacheLoadSequence;
  setAccountStatus(cacheStatus, "Načítám…");
  try {
    const query = cacheFilterQuery(cacheFilter());
    const data = await cacheRequest(query ? `answer-cache?${query}` : "answer-cache");
    if (sequence !== cacheLoadSequence) {
      return;
    }
    const entries = data.entries || [];
    cacheModels = data.models || [];
    cacheProfiles = data.profiles || [];
    cacheCollections = data.collections || [];
    populateCacheModelFilters();
    populateCacheProfileCollectionFilters();
    cacheMatchingCount = Number.isFinite(data.matching) ? data.matching : entries.length;
    cacheStats.textContent = cacheStatsText(data.stats, data.matching, entries.length);
    cacheEntriesBody.replaceChildren(...entries.map((entry) => cacheEntryRow(entry)));
    setAccountStatus(cacheStatus, entries.length ? "" : "Žádné uložené odpovědi.");
  } catch (error) {
    if (sequence === cacheLoadSequence) {
      setAccountStatus(cacheStatus, error.message, "error");
    }
  }
}

function wpLabel(wpId) {
  return (appSettings.wps || []).find((wp) => wp.id === wpId)?.label || wpId || "—";
}

function cacheCell(text, title = "") {
  const cell = document.createElement("td");
  cell.textContent = text;
  if (title) {
    cell.title = title;
  }
  return cell;
}

function cacheActionButton(label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.textContent = label;
  button.addEventListener("click", onClick);
  return button;
}

// Every value goes in through textContent: questions are user input.
function cacheEntryRow(entry) {
  const row = document.createElement("tr");
  row.classList.toggle("is-stale", Boolean(entry.stale));

  const question = cacheCell(entry.question, entry.question);
  if (entry.stale) {
    const badge = document.createElement("span");
    badge.className = "account-badge";
    badge.textContent = "stará";
    badge.title = "Vznikla při jiném nastavení serveru; žádný dotaz ji už nenajde.";
    // First, so a long question cut by the ellipsis does not hide it.
    question.prepend(badge);
  }

  const lastHit = entry.last_hit_at ? `Naposledy použito ${formatCachedAt(entry.last_hit_at)}` : "Zatím nepoužito";
  const pinnedCell = document.createElement("td");
  const pinned = document.createElement("input");
  pinned.type = "checkbox";
  pinned.checked = Boolean(entry.pinned);
  pinned.setAttribute("aria-label", `Připnout odpověď na ${entry.question}`);
  pinned.addEventListener("change", () => runCacheAction(
    () => cacheRequest(`answer-cache/${entry.key}/pin`, { method: "PUT", body: { pinned: pinned.checked } }),
    pinned.checked ? "Odpověď připnuta." : "Odpověď odepnuta.",
  ));
  pinnedCell.append(pinned);

  const actions = document.createElement("td");
  const actionWrap = document.createElement("div");
  actionWrap.className = "account-user-actions";
  actionWrap.append(
    cacheActionButton("Náhled", () => showCachePreview(entry)),
    cacheActionButton("Smazat", () => deleteCacheEntry(entry)),
  );
  actions.append(actionWrap);

  row.append(
    question,
    cacheCell(wpLabel(entry.wp_id)),
    cacheCell(cacheProfileLabel(entry), entry.prompt_preset_id || ""),
    cacheCell(entry.collection ? collectionLabel(entry.collection) : "—", entry.collection || ""),
    cacheCell(shortenModelName(entry.model) || "—", [entry.llm_provider, entry.model].filter(Boolean).join(" / ")),
    cacheCell(formatCachedAt(entry.created_at)),
    cacheCell(String(entry.hit_count), lastHit),
    cacheCell(formatBytes(entry.size)),
    pinnedCell,
    actions,
  );
  return row;
}

async function runCacheAction(action, successMessage) {
  try {
    await action();
    await loadCacheEntries();
    setAccountStatus(cacheStatus, typeof successMessage === "function" ? successMessage() : successMessage);
  } catch (error) {
    // Reload first: it rewrites the status line, which would hide the error.
    await loadCacheEntries();
    setAccountStatus(cacheStatus, error.message, "error");
  }
}

function deleteCacheEntry(entry) {
  if (!window.confirm(`Smazat uloženou odpověď na „${entry.question}“?`)) {
    return;
  }
  if (cachePreview.dataset.key === entry.key) {
    closeCachePreview();
  }
  return runCacheAction(
    () => cacheRequest(`answer-cache/${entry.key}`, { method: "DELETE" }),
    "Odpověď smazána.",
  );
}

function deleteMatchingCacheEntries() {
  const filter = cacheFilter();
  // An empty filter deletes everything: name the count and ask twice.
  for (const message of cacheDeleteConfirmations(filter, cacheMatchingCount)) {
    if (!window.confirm(message)) {
      return;
    }
  }
  closeCachePreview();
  let deleted = 0;
  return runCacheAction(
    async () => {
      deleted = (await cacheRequest("answer-cache/delete", { method: "POST", body: cacheFilterBody(filter) })).deleted;
    },
    () => `Smazáno ${deleted}.`,
  );
}

function collectionLabel(collectionId) {
  if (collectionId === NO_SOURCES_COLLECTION) {
    return NO_SOURCES_LABEL;
  }
  const collection = (appSettings.wps || [])
    .flatMap((wp) => wp.collections || [])
    .find((item) => item.collection === collectionId);
  return collection?.label || collectionId;
}

async function showCachePreview(entry) {
  cachePreview.dataset.key = entry.key;
  cachePreview.hidden = false;
  cachePreviewQuestion.textContent = entry.question;
  cachePreviewSettings.textContent = "Načítám…";
  cachePreviewAnswer.replaceChildren();
  cachePreviewSources.replaceChildren();
  try {
    const data = await cacheRequest(`answer-cache/${entry.key}`);
    if (cachePreview.dataset.key !== entry.key) {
      return;
    }
    const profile = `Profil: ${cacheProfileLabel(entry)}`;
    cachePreviewSettings.textContent = [profile, cacheSettingsSummary(data.settings, collectionLabel)].join(" · ");
    cachePreviewAnswer.innerHTML = renderMarkdown(data.answer, data.sources || []);
    cachePreviewSources.replaceChildren(...(data.sources || []).map((source) => cachePreviewSource(source)));
    cachePreview.scrollIntoView({ block: "nearest" });
  } catch (error) {
    cachePreviewSettings.textContent = error.message;
  }
}

function cachePreviewSource(source) {
  const item = document.createElement("li");
  const label = [source.citation_id, source.title, source.page_number ? `s. ${source.page_number}` : ""].filter(Boolean).join(" · ");
  const url = source.document_url || source.url || source.source_url;
  if (url && /^https?:\/\//i.test(url)) {
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = label;
    item.append(link);
  } else {
    item.textContent = label;
  }
  return item;
}

function closeCachePreview() {
  cachePreview.hidden = true;
  delete cachePreview.dataset.key;
}

// Warming: a background run on the server (one at a time), polled while the
// dialog is open. The form has the options of scripts/warm_cache.py.

const cacheWarm = document.querySelector("#cacheWarm");
const cacheWarmWp = document.querySelector("#cacheWarmWp");
const cacheWarmCollection = document.querySelector("#cacheWarmCollection");
const cacheWarmQuestions = document.querySelector("#cacheWarmQuestions");
const cacheWarmCustom = document.querySelector("#cacheWarmCustom");
const cacheWarmProfile = document.querySelector("#cacheWarmProfile");
const cacheWarmProvider = document.querySelector("#cacheWarmProvider");
const cacheWarmModels = document.querySelector("#cacheWarmModels");
const cacheWarmConcurrency = document.querySelector("#cacheWarmConcurrency");
const cacheWarmForce = document.querySelector("#cacheWarmForce");
const cacheWarmStart = document.querySelector("#cacheWarmStart");
const cacheWarmCancel = document.querySelector("#cacheWarmCancel");
const cacheWarmProgress = document.querySelector("#cacheWarmProgress");
const cacheWarmStatus = document.querySelector("#cacheWarmStatus");
const cacheWarmErrors = document.querySelector("#cacheWarmErrors");
const CACHE_WARM_POLL_MS = 2000;
let cacheWarmTimer = null;
let cacheWarmRunning = false;

function populateCacheWarmForm() {
  const wp = cacheWarmWp.value;
  cacheWarmWp.replaceChildren(
    new Option("Všechna WP", "all"),
    ...(appSettings.wps || []).map((item) => new Option(item.label || item.id, item.id, false, item.id === wp)),
  );
  const provider = cacheWarmProvider.value || appSettings.llm_provider;
  cacheWarmProvider.replaceChildren(
    ...(appSettings.llm_providers || []).map((item) => new Option(item.label || item.id, item.id, false, item.id === provider)),
  );
  populateCacheWarmCollections();
  populateCacheWarmModels();
}

// A specific collection only for a single WP; "Bez zdrojů" for any.
function populateCacheWarmCollections() {
  const selected = cacheWarmCollection.value;
  const allWps = appSettings.wps || [];
  const wps = cacheWarmWp.value === "all" ? allWps : allWps.filter((wp) => wp.id === cacheWarmWp.value);
  const collections = wps.length === 1 ? wps[0].collections || [] : [];
  const options = [
    new Option(wps.length === 1 ? "Výchozí kolekce WP" : "Výchozí kolekce každého WP", ""),
    // The server finds a collection by the retriever's own id, or by its
    // configured id on a retriever that is one corpus.
    ...collections.map((collection) => new Option(collection.label || collection.id, collection.collection || collection.id)),
    new Option(NO_SOURCES_LABEL, NO_SOURCES_COLLECTION),
  ];
  cacheWarmCollection.replaceChildren(...options);
  cacheWarmCollection.value = options.some((option) => option.value === selected) ? selected : "";
}

function populateCacheWarmModels() {
  const provider = (appSettings.llm_providers || []).find((item) => item.id === cacheWarmProvider.value);
  const selected = new Set([...cacheWarmModels.selectedOptions].map((option) => option.value));
  if (!selected.size && provider?.default_model) {
    selected.add(provider.default_model);
  }
  const models = modelSelectorView(provider, { unlocked: true, currentModel: provider?.default_model || "" }).models;
  const labels = modelDisplayLabels(models);
  cacheWarmModels.replaceChildren(...models.map((name, index) => {
    const option = new Option(labels[index] || name, name, false, selected.has(name));
    option.title = name;
    return option;
  }));
}

function cacheWarmForm() {
  return {
    wp: cacheWarmWp.value,
    collection: cacheWarmCollection.value,
    questions: cacheWarmQuestions.value,
    custom: cacheWarmCustom.value,
    profile: cacheWarmProfile.value,
    provider: cacheWarmProvider.value,
    models: [...cacheWarmModels.selectedOptions].map((option) => option.value),
    force: cacheWarmForce.checked,
    concurrency: cacheWarmConcurrency.value,
  };
}

async function startCacheWarm() {
  const form = cacheWarmForm();
  if (form.questions === "custom" && !cacheWarmBody(form).questions.length) {
    setAccountStatus(cacheWarmStatus, "Zadej aspoň jednu otázku.", "error");
    return;
  }
  cacheWarmStart.disabled = true;
  try {
    const count = await cacheRequest("answer-cache/warm", { method: "POST", body: cacheWarmBody(form, { dryRun: true }) });
    const body = cacheWarmBody(form);
    if (!count.jobs) {
      setAccountStatus(cacheWarmStatus, "Výběru neodpovídá žádný požadavek.", "error");
      return;
    }
    if (!window.confirm(cacheWarmConfirmText(count, body))) {
      return;
    }
    renderCacheWarmStatus(await cacheRequest("answer-cache/warm", { method: "POST", body }));
  } catch (error) {
    setAccountStatus(cacheWarmStatus, error.message, "error");
  } finally {
    // renderCacheWarmStatus shows the button again when the run ends, so it must not stay disabled.
    cacheWarmStart.disabled = false;
  }
}

async function cancelCacheWarm() {
  try {
    renderCacheWarmStatus(await cacheRequest("answer-cache/warm/cancel", { method: "POST" }));
  } catch (error) {
    setAccountStatus(cacheWarmStatus, error.message, "error");
  }
}

async function loadCacheWarmStatus() {
  try {
    renderCacheWarmStatus(await cacheRequest("answer-cache/warm"));
  } catch (error) {
    setAccountStatus(cacheWarmStatus, error.message, "error");
  }
}

function renderCacheWarmStatus(status) {
  clearTimeout(cacheWarmTimer);
  const wasRunning = cacheWarmRunning;
  cacheWarmRunning = status.state === "running";
  if (cacheWarmRunning) {
    cacheWarm.open = true;
  }
  cacheWarmStart.hidden = cacheWarmRunning;
  cacheWarmCancel.hidden = !cacheWarmRunning;
  cacheWarmCancel.disabled = Boolean(status.cancelled);
  cacheWarmProgress.hidden = status.state === "idle";
  cacheWarmProgress.max = Math.max(status.total || 0, 1);
  cacheWarmProgress.value = status.done || 0;
  setAccountStatus(cacheWarmStatus, cacheWarmStatusText(status), status.failed ? "error" : "");
  cacheWarmErrors.replaceChildren(...(status.errors || []).map((item) => {
    const line = document.createElement("li");
    line.textContent = `${item.job}: ${item.error}`;
    return line;
  }));
  if (cacheWarmRunning && cacheDialog.open) {
    cacheWarmTimer = setTimeout(() => loadCacheWarmStatus(), CACHE_WARM_POLL_MS);
  }
  if (wasRunning && !cacheWarmRunning) {
    loadCacheEntries();
  }
}

cacheWarmWp.addEventListener("change", () => populateCacheWarmCollections());
cacheWarmQuestions.addEventListener("change", () => {
  document.querySelector(".cache-warm-custom").hidden = cacheWarmQuestions.value !== "custom";
});
cacheWarmProvider.addEventListener("change", () => {
  cacheWarmModels.replaceChildren();
  populateCacheWarmModels();
});
cacheWarmStart.addEventListener("click", () => startCacheWarm());
cacheWarmCancel.addEventListener("click", () => cancelCacheWarm());
document.querySelector("#cacheWarmForm").addEventListener("submit", (event) => event.preventDefault());
cacheDialog.addEventListener("close", () => clearTimeout(cacheWarmTimer));

document.querySelector("#cacheButton").addEventListener("click", () => openCacheDialog());

// Each dialog's "?" button toggles its help panel; the panel starts closed.
for (const [buttonId, panelId] of [["accountHelpButton", "accountHelpPanel"], ["cacheHelpButton", "cacheHelpPanel"]]) {
  const helpToggle = document.querySelector(`#${buttonId}`);
  const helpPanel = document.querySelector(`#${panelId}`);
  helpToggle.addEventListener("click", () => {
    helpPanel.hidden = !helpPanel.hidden;
    helpToggle.setAttribute("aria-expanded", String(!helpPanel.hidden));
  });
}
document.querySelector("#closeCacheButton").addEventListener("click", () => cacheDialog.close());
cacheDialog.addEventListener("click", (event) => {
  if (event.target === cacheDialog) {
    cacheDialog.close();
  }
});
document.querySelector("#cacheReloadButton").addEventListener("click", () => loadCacheEntries());
document.querySelector("#cacheDeleteMatchingButton").addEventListener("click", () => deleteMatchingCacheEntries());
document.querySelector("#cachePreviewClose").addEventListener("click", () => closeCachePreview());
cacheFilterForm.addEventListener("submit", (event) => event.preventDefault());
cacheProviderFilter.addEventListener("change", () => {
  // A model of another provider would match nothing.
  const { models } = cacheFilterOptions(cacheModels, { provider: cacheProviderFilter.value });
  if (!models.some(([model]) => model === cacheModelFilter.value)) {
    cacheModelFilter.value = "";
  }
  loadCacheEntries();
});
cacheListModeButton.addEventListener("click", () => applyCacheListMode(nextCacheListMode(cacheEntriesWrap.dataset.mode)));
for (const select of [cacheWpFilter, cacheModelFilter, cacheProfileFilter, cacheCollectionFilter, cachePinnedFilter, cacheStaleFilter]) {
  select.addEventListener("change", () => loadCacheEntries());
}
cacheQueryFilter.addEventListener("input", () => {
  clearTimeout(cacheQueryTimer);
  cacheQueryTimer = setTimeout(() => loadCacheEntries(), 300);
});

const sharedItemRequest = fetchSharedItemFromUrl();
refreshStoragePressure();
const settingsLoaded = loadSettings();
settingsLoaded.catch((error) => {
  statusEl.hidden = false;
  statusEl.className = "status error";
  statusEl.textContent = error.message;
});
openSharedItemFromUrl(sharedItemRequest, settingsLoaded);
