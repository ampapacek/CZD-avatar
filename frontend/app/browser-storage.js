// Writing the lists and settings this page keeps in localStorage: the storage keys, quota errors
// (a full storage never drops entries), compaction before saving, and the unshown legacy history.
import {
  approximateLocalStorageMiB,
  compactConversationForStorage,
  saveJsonEntryList,
} from "../storage.js";
import { shortenText } from "../util.js";
import { statusEl } from "./dom.js";
import { historyKindForKey, pageHistory, usesBrowserHistory } from "./history-mode.js";
import { appState } from "./state.js";
import { scheduleStoragePressureRefresh } from "./storage-dialog.js";

const conversationStorageStatus = document.querySelector("#conversationStorageStatus");
const conversationStorageStatusText = document.querySelector("#conversationStorageStatusText");
const legacyHistoryStorageActions = document.querySelector("#legacyHistoryStorageActions");
const exportLegacyHistoryButton = document.querySelector("#exportLegacyHistoryButton");
const deleteLegacyHistoryButton = document.querySelector("#deleteLegacyHistoryButton");

// History entries store placeholder choices in a `selections` map. Entries under
// LEGACY_HISTORY_STORAGE_KEY are not loaded; conversation mode offers to export
// and delete them while they still take up space.
export const HISTORY_STORAGE_KEY = "czdemos4ai-history-v2";
const LEGACY_HISTORY_STORAGE_KEY = "czdemos4ai-history";
export const CONVERSATION_STORAGE_KEY = "czdemos4ai-conversations";
export const LLM_SETTINGS_STORAGE_KEY = "czdemos4ai-llm-settings";
export const TOKEN_BUDGET_STORAGE_KEY = "czdemos4ai-token-budget";
export const LOCAL_PROMPT_PRESETS_STORAGE_KEY = "czdemos4ai-local-prompt-presets";
// Browser-local global placeholder defs (name -> def). Private to this browser,
// no password. In resolution they sit between inline (on the selected prompt) and
// the shared server overlay: inline -> browser-local -> shared overlay -> code floor.
export const LOCAL_PLACEHOLDER_DEFS_STORAGE_KEY = "czdemos4ai-local-placeholder-defs";

const COMPACT_STORED_CHUNK_TEXT_LIMIT = 1200;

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

export function trySetLocalStorageJson(key, value) {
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

export const storageSaveSucceeded = new Map();

export function refreshConversationStorageStatus() {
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
  if (appState.conversationStorageFailure) {
    messages.push(appState.conversationStorageFailure);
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
    appState.conversationStorageFailure = message;
    refreshConversationStorageStatus();
  } else if (statusEl) {
    statusEl.className = "status error";
    statusEl.textContent = message;
  }
}

export function clearStorageSaveFailure(key) {
  if (key !== CONVERSATION_STORAGE_KEY || !appState.conversationStorageFailure) {
    return;
  }
  appState.conversationStorageFailure = "";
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
export function stripStoredChunkText(chunk) {
  if (!chunk || typeof chunk !== "object") {
    return chunk;
  }
  const metadata = { ...(chunk.metadata || {}) };
  delete metadata.original_text;
  return { ...chunk, text: "", metadata };
}

export function compactStoredHistoryEntry(entry) {
  return {
    ...entry,
    retrieved_chunks: (entry.retrieved_chunks || []).map(compactStoredChunk),
    omitted_chunks: [],
  };
}

// There is no entry-count cap. When localStorage fills up nothing is
// evicted: the entry waits in `storagePendingSaves` and the storage dialog asks
// the user what to free (see storage-dialog.js).
export function saveHistoryEntriesSafely(entries) {
  return saveEntryListSafely(HISTORY_STORAGE_KEY, entries, compactStoredHistoryEntry, "history entries");
}

export function compactStoredConversation(entry) {
  return compactConversationForStorage(entry, {
    chunkTextLimit: COMPACT_STORED_CHUNK_TEXT_LIMIT,
  });
}

export function saveEntryListSafely(key, entries, compactEntry, label) {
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

export const storagePendingSaves = new Map(); // storage key -> list that did not fit
export const STORAGE_KEYS_TRACKED = new Set([HISTORY_STORAGE_KEY, CONVERSATION_STORAGE_KEY]);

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
  appState.conversationStorageFailure = "";
  refreshConversationStorageStatus();
}

export function initBrowserStorage() {
  exportLegacyHistoryButton?.addEventListener("click", exportLegacyHistory);
  deleteLegacyHistoryButton?.addEventListener("click", deleteLegacyHistory);
}
