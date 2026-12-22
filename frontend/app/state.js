// State that several features change. A value only one feature changes stays in
// that feature's module.
import { createSourcesView } from "../sources-panel.js";
import { placeholderControls } from "./dom.js";

export const APP_MODE_SINGLE = "single";
export const APP_MODE_CONVERSATION = "conversation";

export const appState = {
  activeAppMode: APP_MODE_SINGLE,
  appSettings: {},
  activeWpId: "",
  // WP whose prompts/inline-defs the Settings dialog edits. Initialized to
  // activeWpId when the dialog opens; the user can switch it inside Settings
  // without touching the main page (which keeps using activeWpId).
  settingsWpId: "",
  llmModelsUnlocked: false,
  questionEditRevision: 0,
  managedQuestion: null,
  appliedQueryTransform: null,
  queryTransformRowsQuestion: null,
  queryTransformSelectedActionId: null,
  queryTransformApplyEnabled: null,
  // Tracks the in-flight main-panel request so the cancel button can abort it.
  // Aborting the fetch also disconnects the SSE stream, which makes the backend
  // generator stop retrieval / reranking / generation at its next yield.
  activeQueryController: null,
  streamedAnswerText: "",
  currentAnswerSources: [],
  currentRetrievedChunks: [],
  currentRetrievalQuery: "",
  currentAnswerQuestion: "",
  currentOmittedChunks: [],
  currentReasoning: "",
  // Sources-panel view state (order + uncited visibility). One object per panel,
  // passed into renderSourceCards rather than read from it, so the main panel,
  // conversation mode and history cannot desync.
  mainSourcesView: createSourcesView(),
  // The main Sources column is a session view only. A new request starts open;
  // hiding the column never mutates the ordering/citation view above.
  mainSourcesCollapsed: false,
  currentBaselineChunks: [],
  baselineVisible: false,
  // Whether the last query asked mSearch to rescore server-side; drives the small
  // "reordered by mSearch" note (which has no baseline comparison to show).
  currentMsearchRescoreUsed: false,
  currentBudgetWarnings: [],
  currentTokenBudget: null,
  currentConversationSummary: "",
  // Everything a finished single-turn answer needs to become the first turn of a
  // conversation, captured when the answer lands. Null while none is offered:
  // before the first answer, during a stream, and after a retrieve-only run.
  currentAnswerContinuation: null,
  // The local history entry behind the answer on the main page, for its share
  // panel; null while streaming or when the answer was not saved.
  currentAnswerHistoryId: null,
  answerSharePanelOpen: false,
  // Source card the user clicked to light up its citation markers in the answer,
  // as { scope, citationId }. Kept outside the DOM because both the answer and the
  // source cards are re-rendered from scratch (on every streamed token, even), so
  // the highlight has to be reapplied after each render rather than live in it.
  activeCitation: null,
  selectedHistoryId: null,
  // The entry currently mounted in the history detail, for the copy buttons.
  historyDetailEntry: null,
  selectedConversationId: null,
  // null means "not decided yet" — the panel derives the settled view from the
  // stored answer on first render, and keeps whatever the user toggles after that.
  conversationSourcesView: null,
  // Which assistant turn the conversation source panel is bound to. null means
  // "follow the latest answer"; a citation click in an older turn pins it there so
  // [A1] in turn 1 and [A1] in turn 3 stop resolving to the same cards.
  conversationSelectedAssistantIndex: null,
  conversationStorageFailure: "",
  // The mutually exclusive modes share one live settings state. The main-page
  // snapshot is retained while a conversation owns those controls.
  conversationSettingsActive: false,
  mainSettingsSnapshot: null,
  settingsDialogPreviousSnapshot: null,
  settingsDialogOwnerPromptSnapshot: null,
  // Which local entry's share panel is open. Kept across re-renders of the
  // detail (a share action redraws it) and dropped when another entry is shown.
  historySharePanelEntryId: null,
  // Placeholder controls render into whichever container is active: the main page
  // by default, or the conversation settings bar while the conversation modal is
  // open. Swapping this lets the existing prompt/placeholder machinery target the
  // conversation container without duplicating it.
  activePlaceholderContainer: placeholderControls,
  // Set when the reader sends a question: the next render of the thread scrolls
  // to its end even if they had scrolled up. Otherwise the thread follows new
  // text only while the reader is at its bottom.
  conversationScrollToEndOnRender: false,
  // Browser-local global placeholder defs (name -> def), loaded from localStorage.
  localPlaceholderDefs: {},
  // Profiles are read-only in Settings until "Upravit" turns edit mode on; any
  // (re)load of a profile turns it off again.
  promptEditMode: false,
  localPromptPresets: [],
  // The LLM settings stored in this browser: the chosen provider, what was set per provider and
  // the typed admin password.
  llmSettingsState: {
    selected_provider: "",
    provider_settings: {},
    admin_password: "",
  },
};
