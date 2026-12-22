// Reading and writing the history and conversation lists, wherever the current history mode keeps them.
import { upgradeLegacyEntry } from "../retrieval-options.js";
import {
  CONVERSATION_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  compactStoredConversation,
  saveEntryListSafely,
  saveHistoryEntriesSafely,
  stripStoredChunkText,
} from "./browser-storage.js";
import { pageHistory, usesBrowserHistory } from "./history-mode.js";
import { renderHistory } from "./history.js";
import { appState } from "./state.js";

export function getConversationEntries() {
  if (!usesBrowserHistory()) {
    return pageHistory.get("conversation");
  }
  return readBrowserEntries(CONVERSATION_STORAGE_KEY);
}

// Entries saved before retrievers were named come back in the current
// settings shape (see upgradeLegacyRetrievalSettings).
export function readBrowserEntries(key) {
  try {
    const entries = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(entries) ? entries.map(upgradeLegacyEntry) : [];
  } catch {
    return [];
  }
}

export function setConversationEntries(entries) {
  return saveEntryListSafely(
    CONVERSATION_STORAGE_KEY,
    entries,
    compactStoredConversation,
    "conversation entries",
  );
}

export function getHistoryEntries() {
  if (!usesBrowserHistory()) {
    return pageHistory.get("history");
  }
  return readBrowserEntries(HISTORY_STORAGE_KEY);
}

export function saveHistoryEntry(entry) {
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
  appState.selectedHistoryId = savedHistory[0]?.id ?? null;
  renderHistory();
  return appState.selectedHistoryId;
}

export function sanitizeHistorySettings(settings) {
  const sanitized = { ...settings };
  delete sanitized.llm_api_key;
  delete sanitized.admin_password;
  return sanitized;
}

// Persist a mutated field back onto a local history entry (note / shared marker)
// without re-rendering — callers decide when to refresh the view.
export function mutateLocalHistoryEntry(id, mutate) {
  const history = getHistoryEntries();
  const entry = history.find((item) => item.id === id);
  if (!entry) {
    return;
  }
  mutate(entry);
  saveHistoryEntriesSafely(history);
}

export function findHistoryEntry(id) {
  return getHistoryEntries().find((entry) => entry.id === id) || null;
}
