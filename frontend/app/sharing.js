// Sharing history entries: the author name, sharing local entries, the share controls and panels,
// the local share markers and the note an entry shares with its shared item.
import { defaultAuthorName } from "../account.js";
import { escapeHtml, safeJson } from "../util.js";
import { currentAccount } from "./account.js";
import { accountRequest } from "./account-request.js";
import { getBrowserOwnerId, ownerQuery } from "./browser-id.js";
import { saveHistoryEntriesSafely } from "./browser-storage.js";
import {
  historyDetail,
  historyDialog,
  shareAnswerButton,
  shareSelectedLinkButton,
  shareSelectedListedButton,
} from "./dom.js";
import { findHistoryEntry, getHistoryEntries, mutateLocalHistoryEntry } from "./history-data.js";
import { renderHistoryDetail } from "./history-detail.js";
import { historyModeChoiceAvailable } from "./history-mode.js";
import { activeHistoryTab, formatHistoryTime, renderHistory, selectedShareIds } from "./history.js";
import {
  bindSharedLinkRow,
  deleteSharedItem,
  loadSharedHistory,
  renderSharedLinkRow,
  updateSharedItem,
} from "./shared-history.js";
import { appState } from "./state.js";

const answerSharePanel = document.querySelector("#answerSharePanel");
const historyAuthorName = document.querySelector("#historyAuthorName");
const historyAuthorNameLabel = document.querySelector("#historyAuthorNameLabel");
const historyShareStatus = document.querySelector("#historyShareStatus");

// Display name attached to items this browser shares to /shared-history.
const AUTHOR_NAME_STORAGE_KEY = "czdemos4ai-author-name";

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
export function renderAnswerShare() {
  const entry = appState.currentAnswerHistoryId === null ? null : findHistoryEntry(appState.currentAnswerHistoryId);
  if (shareAnswerButton) {
    shareAnswerButton.hidden = !entry;
    shareAnswerButton.innerHTML = shareToggleContent(entry);
    shareAnswerButton.classList.toggle("is-shared", Boolean(entry?.shared_id));
    shareAnswerButton.setAttribute("aria-expanded", entry && appState.answerSharePanelOpen ? "true" : "false");
  }
  if (!answerSharePanel) {
    return;
  }
  answerSharePanel.hidden = !entry || !appState.answerSharePanelOpen;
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

export function getLocalAuthorName() {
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

export function saveAccountAuthorName(name) {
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

export function renderAuthorName() {
  if (!historyAuthorNameLabel) {
    return;
  }
  const name = getAuthorName();
  historyAuthorNameLabel.textContent = name || "nastavit jméno";
}

export function setHistoryShareStatus(message, variant = "") {
  if (!historyShareStatus) {
    return;
  }
  historyShareStatus.textContent = message || "";
  historyShareStatus.classList.toggle("success", variant === "success");
  historyShareStatus.classList.toggle("error", variant === "error");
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
export function syncLocalEntriesFromSharedItem(item) {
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
export function clearLocalSharedMarker(sharedId) {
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
export function bindShareActions(container, { entryId = null, sharedId = null, setStatus, onChange }) {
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

export function renderNoteEdited(noteEditedAt) {
  return noteEditedAt
    ? `<span class="note-edited" title="Poznámka byla upravena po sdílení">upraveno ${escapeHtml(formatHistoryTime(noteEditedAt))}</span>`
    : "";
}

export function renderNoteField(note, noteEditedAt, placeholder) {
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
export function bindNoteField(container, save) {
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
export async function saveHistoryEntryNote(entryId, note) {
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
export const syncedSharedIds = new Set();

export async function refreshLocalSharedEntry(entry) {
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
  if (changed && !typing && activeHistoryTab === "mine" && appState.selectedHistoryId === entry.id && historyDialog.open) {
    renderHistory();
  }
}

export function renderHistoryShareToggle(entry) {
  const open = appState.historySharePanelEntryId === entry.id;
  return `<button type="button" class="ghost-button share-toggle${entry.shared_id ? " is-shared" : ""}" data-history-share-toggle aria-expanded="${open}" aria-controls="historySharePanel">${shareToggleContent(entry)}</button>`;
}

export function renderHistorySharePanel(entry) {
  if (appState.historySharePanelEntryId !== entry.id) {
    return `<section id="historySharePanel" class="answer-share-panel" hidden></section>`;
  }
  return `<section id="historySharePanel" class="answer-share-panel">${renderSharePanelContent(entry, { withNote: false })}</section>`;
}

export function bindHistorySharePanel(entry) {
  historyDetail.querySelector("[data-history-share-toggle]")?.addEventListener("click", () => {
    appState.historySharePanelEntryId = appState.historySharePanelEntryId === entry.id ? null : entry.id;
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

export function initSharing() {
  // Notes and share state may have changed in the dialog.
  historyDialog.addEventListener("close", () => renderAnswerShare());

  historyAuthorName.addEventListener("click", () => {
    const input = window.prompt("Jméno pro sdílení:", getAuthorName());
    if (input !== null) {
      setAuthorName(input);
      renderAuthorName();
    }
  });

  shareSelectedListedButton?.addEventListener("click", () => shareSelectedEntries("listed"));
  shareSelectedLinkButton?.addEventListener("click", () => shareSelectedEntries("link"));

  shareAnswerButton?.addEventListener("click", () => {
    appState.answerSharePanelOpen = !appState.answerSharePanelOpen;
    renderAnswerShare();
    if (appState.answerSharePanelOpen) {
      answerSharePanel?.querySelector("[data-note-input]")?.focus();
    }
  });
}
