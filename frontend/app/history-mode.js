// Where history is kept. Without accounts it is always the browser. With an account the user picks
// server (default), browser or none; switching never moves or deletes anything, it only changes
// where new entries go and which list is shown. See docs/accounts.md#history.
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
import { requestError, safeJson } from "../util.js";
import { accountRequest, setAccountStatus } from "./account-request.js";
import { currentAccount, goToLogin } from "./account.js";
import {
  CONVERSATION_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  clearStorageSaveFailure,
  compactStoredConversation,
  compactStoredHistoryEntry,
  refreshConversationStorageStatus,
  saveEntryListSafely,
  storagePendingSaves,
} from "./browser-storage.js";
import { applyConversationSettings } from "./conversation-settings-sync.js";
import { activeConversationController } from "./conversation-turn.js";
import { renderConversationWorkspace } from "./conversation-view.js";
import { ensureSelectedConversation } from "./conversation.js";
import { statusEl, storageDialog } from "./dom.js";
import { readBrowserEntries } from "./history-data.js";
import { activeHistoryTab, renderHistory, selectedShareIds } from "./history.js";
import { requestCloseSettings } from "./settings-dialog.js";
import { setHistoryShareStatus } from "./sharing.js";
import { appState } from "./state.js";
import {
  openStorageDialog,
  refreshStoragePressure,
  renderStorageDialog,
} from "./storage-dialog.js";

const storageTitle = document.querySelector("#storageTitle");
const historyModeSection = document.querySelector("#historyModeSection");
const historyModeOptions = document.querySelector("#historyModeOptions");
const historyModeStatus = document.querySelector("#historyModeStatus");
const serverHistoryUsage = document.querySelector("#serverHistoryUsage");
const historyImportBox = document.querySelector("#historyImportBox");
const historyImportText = document.querySelector("#historyImportText");
const historyImportButton = document.querySelector("#historyImportButton");

// Where history and conversations live: "browser" (localStorage, as without
// accounts), "server" (the account's rows) or "none" (this page only). Until
// /settings tells which, it is "pending" and entries wait in memory.
export let historyMode = "pending";
export let pageHistory = new PageHistoryStore();
let serverHistoryUsageData = null;

export function usesBrowserHistory() {
  return historyMode === "browser";
}

export function historyKindForKey(key) {
  return key === HISTORY_STORAGE_KEY ? "history" : "conversation";
}

export function historyModeChoiceAvailable() {
  return Boolean(currentAccount.enabled && currentAccount.user);
}

// The mode to use for this page. Until the user chooses, a browser that already
// holds history keeps showing it, and the notice above "Moje historie" offers
// the server; a browser with nothing in it starts on the server.
export function accountHistoryMode(account = currentAccount) {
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
    appState.conversationStorageFailure = message;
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
export async function activateHistoryMode(mode, { initial = false } = {}) {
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

export function renderAccountHistoryMode() {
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

export function renderHistoryModeSection() {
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

export function answerInProgress() {
  return Boolean(appState.activeQueryController || activeConversationController);
}

// Whether a reload would lose answers: with "Neukládat" all of them, otherwise those the browser or
// the server did not take. Entries still on their way to the server get a moment to arrive.
export async function answersLostOnReload() {
  if (historyMode === "none") {
    return browserHoldsHistory(pageHistory.get("history"), pageHistory.get("conversation"));
  }
  if (historyMode === "server") {
    await Promise.race([pageHistory.flush(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    return pageHistory.hasUnsavedChanges();
  }
  return storagePendingSaves.size > 0;
}

// Saves the user's choice and shows the chosen store. `importBrowser` first
// copies this browser's history to the server (the notice's "Ukládat na server").
// Returns the status message, or throws.
async function saveHistoryModeChoice(mode, { importBrowser = false } = {}) {
  if (answerInProgress() && mode !== historyMode) {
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
    appState.selectedHistoryId = null;
    selectedShareIds.clear();
    appState.selectedConversationId = null;
    appState.conversationSourcesView = null;
    appState.conversationSelectedAssistantIndex = null;
    renderConversationWorkspace();
    if (appState.conversationSettingsActive) {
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
export function renderHistoryBrowserNotice() {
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

export function initHistoryMode() {
  historyBrowserNoticePrimary?.addEventListener("click", () => runHistoryBrowserNoticeAction(true));
  historyBrowserNoticeSecondary?.addEventListener("click", () => runHistoryBrowserNoticeAction(false));

  historyModeOptions?.addEventListener("change", (event) => {
    const input = event.target.closest("input[name=historyMode]");
    if (input?.checked) {
      changeHistoryMode(input.value);
    }
  });
  historyImportButton?.addEventListener("click", () => importBrowserHistoryFromDialog());
  document.querySelector("#accountHistoryModeButton")?.addEventListener("click", async () => {
    if (!(await requestCloseSettings())) {
      return;
    }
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
}
