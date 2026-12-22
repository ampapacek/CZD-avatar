// The history dialog's list: tabs, filters, groups, batch selection, deletion and opening and
// closing the dialog.
import {
  HISTORY_GROUPINGS,
  HISTORY_PERIODS,
  facetOptions,
  filterHistory,
  groupHistory,
} from "../history-filters.js";
import { escapeHtml, shortenText } from "../util.js";
import { saveHistoryEntriesSafely } from "./browser-storage.js";
import { modelDisplayName } from "./conversation-settings-sync.js";
import {
  historyBatchToggle,
  historyDetail,
  historyDialog,
  historyFilterWp,
  historyFiltersToggle,
  historyList,
  shareSelectedLinkButton,
  shareSelectedListedButton,
} from "./dom.js";
import { getHistoryEntries } from "./history-data.js";
import { promptPresetLabelFromSettings, renderHistoryDetail } from "./history-detail.js";
import { renderHistoryBrowserNotice } from "./history-mode.js";
import { loadSharedHistory, renderSharedHistory } from "./shared-history.js";
import { renderAuthorName, setHistoryShareStatus, syncedSharedIds } from "./sharing.js";
import { appState } from "./state.js";
import { getWpConfigs, resolveWpId } from "./wp-select.js";

const historyButton = document.querySelector("#historyButton");
const clearHistoryButton = document.querySelector("#clearHistoryButton");
const closeHistoryButton = document.querySelector("#closeHistoryButton");
const historyTabMine = document.querySelector("#historyTabMine");
const historyTabShared = document.querySelector("#historyTabShared");
const historyBatchBar = document.querySelector("#historyBatchBar");
const historyBatchCount = document.querySelector("#historyBatchCount");
const historySelectShownButton = document.querySelector("#historySelectShownButton");
const deleteSelectedButton = document.querySelector("#deleteSelectedButton");
const historyFilterText = document.querySelector("#historyFilterText");
const historyFilterAuthor = document.querySelector("#historyFilterAuthor");
const historyFilterPrompt = document.querySelector("#historyFilterPrompt");
const historyFilterModel = document.querySelector("#historyFilterModel");
const historyFilterPeriod = document.querySelector("#historyFilterPeriod");
const historyFilterGroup = document.querySelector("#historyFilterGroup");
const historyFilterCount = document.querySelector("#historyFilterCount");
const historyBackButton = document.querySelector("#historyBackButton");

// History dialog tab ("mine" = local localStorage, "shared" = server) plus the
// state backing the Shared tab and the local multi-select-to-share flow.
export let activeHistoryTab = "mine";
// Batch mode shows the row checkboxes and the batch bar; off by default, since
// most sharing is one item at a time from its detail.
let historyBatchMode = false;
export const selectedShareIds = new Set();

// On a narrow screen the list and the detail are two screens and the filters
// fold away behind one button; on a wide one the CSS ignores both states.
export function showHistoryPane(pane) {
  historyDialog.dataset.pane = pane === "detail" ? "detail" : "list";
  if (pane === "detail") {
    historyDetail.scrollTop = 0;
  }
}

function setHistoryFiltersOpen(open) {
  historyDialog.dataset.filters = open ? "open" : "";
  historyFiltersToggle?.setAttribute("aria-expanded", open ? "true" : "false");
}

function historyEntryWp(entry) {
  return resolveWpId(entry?.settings?.wp_id);
}

// --- History filter bar --------------------------------------------------------
// One filter state serves both tabs. The WP filter is reset to the active WP each
// time the dialog opens; "" in any field means "any".
export const historyFilters = { wp: "", text: "", author: "", prompt: "", model: "", period: "all", groupBy: "none" };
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
export function applyHistoryFilters(items) {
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

export function renderHistoryGroups(groups, rowHtml) {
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
export function bindHistoryGroupToggles() {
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

export function renderHistory() {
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

  if (!filtered.some((entry) => entry.id === appState.selectedHistoryId)) {
    appState.selectedHistoryId = filtered[0].id;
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
          <button class="history-item ${entry.id === appState.selectedHistoryId ? "active" : ""}" type="button" data-history-id="${entry.id}">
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
      appState.selectedHistoryId = Number(item.dataset.historyId);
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

  const selectedEntry = filtered.find((entry) => entry.id === appState.selectedHistoryId) || filtered[0];
  renderHistoryDetail(selectedEntry);
}

export function renderHistoryRowNote(note) {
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

// `loadShared: false` switches to the Shared tab without fetching the list, for
// a caller that renders what it already has and loads the list itself.
export function setHistoryTab(tab, { loadShared = true } = {}) {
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

export function formatHistoryTime(timestamp) {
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

export function initHistory() {
  historyButton.addEventListener("click", () => {
    syncedSharedIds.clear();
    renderAuthorName();
    historyFilters.wp = appState.activeWpId;
    setHistoryFiltersOpen(false);
    setHistoryTab("mine");
    historyDialog.showModal();
  });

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
  historyBatchToggle?.addEventListener("click", () => {
    setHistoryBatchMode(!historyBatchMode);
  });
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

  // Deletes only what the filter shows, so other WPs' history survives.
  clearHistoryButton.addEventListener("click", () => {
    const history = getHistoryEntries();
    const shownIds = new Set(applyHistoryFilters(history).filtered.map((entry) => entry.id));
    if (!shownIds.size || !window.confirm(`Smazat ${shownIds.size} zobrazených položek historie?`)) {
      return;
    }
    saveHistoryEntriesSafely(history.filter((entry) => !shownIds.has(entry.id)));
    appState.selectedHistoryId = null;
    renderHistory();
  });
}
