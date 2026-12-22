// Shared history: the Shared tab's list and detail, changing or removing a shared item, and the
// `?shared=<id>` links that open one.
import { escapeHtml, safeJson } from "../util.js";
import { showCopyStatus } from "./answer-view.js";
import { getBrowserOwnerId, ownerQuery } from "./browser-id.js";
import { continueStoredEntryButton, continueStoredEntryInConversation } from "./conversation.js";
import { historyDetail, historyDialog, historyList, llmUnlockPassword } from "./dom.js";
import {
  applyHistoryEntryToForm,
  mountHistoryDetailSources,
  renderHistoryAnswer,
  renderHistoryDocuments,
  renderHistoryQueryTransform,
  renderHistorySettings,
} from "./history-detail.js";
import {
  activeHistoryTab,
  applyHistoryFilters,
  bindHistoryGroupToggles,
  formatHistoryTime,
  historyFilters,
  renderHistoryGroups,
  renderHistoryRowNote,
  setHistoryTab,
  showHistoryPane,
} from "./history.js";
import { adminPasswordHeaders } from "./provider-settings.js";
import {
  bindNoteField,
  bindShareActions,
  clearLocalSharedMarker,
  renderAuthorName,
  renderNoteEdited,
  renderNoteField,
  setHistoryShareStatus,
  syncLocalEntriesFromSharedItem,
} from "./sharing.js";
import { appState } from "./state.js";
import { getWpConfig, resolveWpId, selectWp } from "./wp-select.js";

let selectedSharedId = null;
let sharedHistoryItems = [];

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
export async function loadSharedHistory() {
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

export function renderSharedHistory() {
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
  return Boolean(item.mine) || appState.llmModelsUnlocked;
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
  appState.historyDetailEntry = item;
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
export function renderSharedLinkRow(sharedId) {
  return `
    <div class="history-link-row">
      <input type="text" class="history-link-input" readonly value="${escapeHtml(sharedItemUrl(sharedId))}" aria-label="Odkaz na sdílenou položku" />
      <button type="button" class="ghost-button" data-copy-shared-link>Kopírovat odkaz</button>
      <span class="copy-status" role="status" aria-live="polite"></span>
    </div>
  `;
}

export function bindSharedLinkRow(container) {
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
export function fetchSharedItemFromUrl() {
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
export async function openSharedItemFromUrl(itemRequest, settingsReady) {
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
    if (itemWpId && resolveWpId(itemWpId) === itemWpId && itemWpId !== appState.activeWpId) {
      selectWp(itemWpId);
      switchedWpId = itemWpId;
    }
  }
  historyFilters.wp = appState.activeWpId;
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

// PATCH a shared item (visibility and/or note) and mirror the result into the
// local entries, the Shared-tab cache and the item opened by link.
export async function updateSharedItem(sharedId, changes) {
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

export async function deleteSharedItem(sharedId) {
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

export function initSharedHistory() {
  historyDialog.addEventListener("close", clearSharedItemLinkFromUrl);
}
