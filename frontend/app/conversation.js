// Conversations and what can be done with them: create, select, update, delete, continue a stored
// answer in one, and switching between the single-question and the conversation mode.
import {
  continuationFromHistoryEntry,
  conversationFromSingleTurn,
} from "../conversation-bridge.js";
import { shortenText } from "../util.js";
import { showCopyStatus } from "./answer-view.js";
import {
  CONVERSATION_STORAGE_KEY,
  refreshConversationStorageStatus,
  storageSaveSucceeded,
} from "./browser-storage.js";
import {
  applyConversationSettings,
  currentMainSettings,
  restoreMainSettings,
  saveCurrentSettingsSession,
  setConversationSettingsPopover,
} from "./conversation-settings-sync.js";
import { autoGrowTextarea } from "./conversation-turn.js";
import {
  conversationDisplayTitle,
  conversationSourcesCollapsed,
  renderConversationWorkspace,
  setConversationSourcesCollapsed,
} from "./conversation-view.js";
import {
  continueInConversationButton,
  conversationMessages,
  conversationQuestion,
  conversationRewriteQuery,
  conversationView,
  copyAnswerStatus,
  historyDialog,
} from "./dom.js";
import { getConversationEntries, setConversationEntries } from "./history-data.js";
import { setHistoryShareStatus } from "./sharing.js";
import { APP_MODE_CONVERSATION, APP_MODE_SINGLE, appState } from "./state.js";

const modeSingleButton = document.querySelector("#modeSingleButton");
const modeConversationButton = document.querySelector("#modeConversationButton");
const workspaceEl = document.querySelector(".workspace");
const newConversationButton = document.querySelector("#newConversationButton");

// Puts a freshly built conversation at the top of the list and selects it.
// Returns whether storage actually kept it: the selection falls back to what
// survived, so a quota-trimmed save cannot leave the workspace pointing at a
// thread that is no longer there.
function storeNewConversation(conversation) {
  const conversations = getConversationEntries();
  conversations.unshift(conversation);
  const savedConversations = setConversationEntries(conversations);
  const stored = savedConversations.some((entry) => entry.id === conversation.id);
  appState.selectedConversationId = stored ? conversation.id : savedConversations[0]?.id ?? conversation.id;
  return stored;
}

export function createConversation() {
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
  turn = appState.currentAnswerContinuation,
  reportError = (message) => showCopyStatus(copyAnswerStatus, message, true),
) {
  const conversation = conversationFromSingleTurn(turn, { id: Date.now() });
  if (!conversation) {
    reportError("Není co převést do konverzace.");
    return false;
  }
  // From History the thread may open inside conversation mode; pending edits
  // belong to the conversation selected until now, not to the new one.
  if (appState.conversationSettingsActive) {
    saveCurrentSettingsSession();
  }
  if (!storeNewConversation(conversation)) {
    refreshConversationStorageStatus();
    reportError("Konverzaci se nepodařilo uložit.");
    return false;
  }
  // A seeded thread is opened on its own turn, with the panel settling itself.
  appState.conversationSelectedAssistantIndex = null;
  appState.conversationSourcesView = null;
  if (appState.activeAppMode === APP_MODE_CONVERSATION) {
    applyConversationSettings(ensureSelectedConversation());
    renderConversationWorkspace();
  } else {
    setAppMode(APP_MODE_CONVERSATION);
  }
  return true;
}

// A stored answer (local entry or shared item) as a turn to continue. Fields
// an older entry never recorded come from the current main-page settings.
export function continuationFromStoredEntry(entry) {
  return continuationFromHistoryEntry(entry, {
    baseSettings: currentMainSettings(),
    title: shortenText(entry?.question || "", 64),
  });
}

export function continueStoredEntryInConversation(entry) {
  const continued = continueInConversation(continuationFromStoredEntry(entry), (message) =>
    setHistoryShareStatus(message, "error"),
  );
  if (continued) {
    historyDialog.close();
  }
}

export function continueStoredEntryButton(entry) {
  return continuationFromStoredEntry(entry)
    ? `<button id="continueHistoryButton" type="button" title="Založí konverzaci z této otázky a odpovědi, s nastavením, se kterým vznikla.">Pokračovat v konverzaci</button>`
    : "";
}

export function ensureSelectedConversation() {
  const conversations = getConversationEntries();
  if (!conversations.length) {
    return createConversation();
  }
  if (!conversations.some((entry) => entry.id === appState.selectedConversationId)) {
    appState.selectedConversationId = conversations[0].id;
  }
  return conversations.find((entry) => entry.id === appState.selectedConversationId) || conversations[0];
}

export function conversationRewriteEnabled(conversation) {
  return conversation?.rewrite_query_for_retrieval !== false;
}

export function updateConversation(updatedConversation, { select = true } = {}) {
  const conversations = getConversationEntries();
  const nextConversations = conversations.map((entry) =>
    entry.id === updatedConversation.id ? updatedConversation : entry,
  );
  nextConversations.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const savedConversations = setConversationEntries(nextConversations);
  if (select) {
    appState.selectedConversationId = updatedConversation.id;
  }
  if (!savedConversations.some((entry) => entry.id === appState.selectedConversationId)) {
    appState.selectedConversationId = savedConversations[0]?.id ?? null;
  }
  return storageSaveSucceeded.get(CONVERSATION_STORAGE_KEY) === true;
}

// Updates from a streaming turn must not pull the view back to its thread when
// the reader has opened another one meanwhile.
export function updateStreamingConversation(updatedConversation) {
  return updateConversation(updatedConversation, { select: false });
}

// Deleting is a per-item action in the list, so it names the thread it is about
// to destroy and asks first.
export function deleteConversation(id) {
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
  if (id === appState.selectedConversationId) {
    appState.selectedConversationId = savedConversations[0]?.id ?? null;
    appState.conversationSourcesView = null;
    appState.conversationSelectedAssistantIndex = null;
  }
  renderConversationWorkspace();
  if (appState.conversationSettingsActive) {
    applyConversationSettings(ensureSelectedConversation());
  }
}

// Select a conversation and load its settings (used by list clicks and after
// create/delete). Keeps settings application out of the streaming render path.
export function selectConversation(id) {
  if (appState.conversationSettingsActive) {
    saveCurrentSettingsSession();
  }
  appState.selectedConversationId = id;
  // Whatever is stored is already final; let the panel settle itself on render.
  appState.conversationSourcesView = null;
  appState.conversationSelectedAssistantIndex = null;
  if (appState.conversationSettingsActive) {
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
function setAppMode(mode) {
  const nextMode = mode === APP_MODE_CONVERSATION ? APP_MODE_CONVERSATION : APP_MODE_SINGLE;
  if (nextMode === appState.activeAppMode) {
    return;
  }
  appState.activeAppMode = nextMode;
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
  appState.conversationSettingsActive = true;
  renderConversationWorkspace();
  refreshConversationStorageStatus();
  applyConversationSettings(ensureSelectedConversation());
  setConversationSourcesCollapsed(conversationSourcesCollapsed);
  autoGrowTextarea(conversationQuestion);
}

export function initConversations() {
  modeSingleButton?.addEventListener("click", () => {
    setAppMode(APP_MODE_SINGLE);
  });
  modeConversationButton?.addEventListener("click", () => {
    setAppMode(APP_MODE_CONVERSATION);
  });
  newConversationButton.addEventListener("click", () => {
    createConversation();
    if (appState.conversationSettingsActive) {
      applyConversationSettings(ensureSelectedConversation());
    }
    renderConversationWorkspace();
    conversationQuestion.focus();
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

  continueInConversationButton?.addEventListener("click", () => {
    continueInConversation();
  });
}
