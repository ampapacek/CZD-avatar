// Browser storage pressure and the "Úložiště" dialog. localStorage is ~5 MiB; when history and
// conversations approach it, the user is told how the space is used and asked what to free. Nothing
// is ever dropped silently: a list that does not fit is kept in `storagePendingSaves` (in memory
// only) until the user frees space.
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
import { escapeHtml, shortenText } from "../util.js";
import {
  CONVERSATION_STORAGE_KEY,
  HISTORY_STORAGE_KEY,
  STORAGE_KEYS_TRACKED,
  saveHistoryEntriesSafely,
  storagePendingSaves,
} from "./browser-storage.js";
import { conversationDisplayTitle, renderConversationWorkspace } from "./conversation-view.js";
import { storageDialog } from "./dom.js";
import {
  getConversationEntries,
  getHistoryEntries,
  setConversationEntries,
} from "./history-data.js";
import { historyMode, renderHistoryModeSection, usesBrowserHistory } from "./history-mode.js";
import { renderHistory, selectedShareIds } from "./history.js";
import { APP_MODE_CONVERSATION, appState } from "./state.js";

const storagePressureNotice = document.querySelector("#storagePressureNotice");
const storagePressureText = document.querySelector("#storagePressureText");
const storagePressureOpen = document.querySelector("#storagePressureOpen");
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
const storageBrowserSection = document.querySelector("#storageBrowserSection");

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

export function scheduleStoragePressureRefresh(key) {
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

export function refreshStoragePressure({ autoOpen = false } = {}) {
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

export function renderStorageDialog(measured = null) {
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
      if (!list.some((entry) => entry.id === appState.selectedHistoryId)) {
        appState.selectedHistoryId = saved[0]?.id ?? null;
      }
      for (const id of [...selectedShareIds]) {
        if (!saved.some((entry) => entry.id === id)) {
          selectedShareIds.delete(id);
        }
      }
    } else {
      const saved = setConversationEntries(list);
      if (!saved.some((entry) => entry.id === appState.selectedConversationId)) {
        appState.selectedConversationId = saved[0]?.id ?? null;
        appState.conversationSourcesView = null;
        appState.conversationSelectedAssistantIndex = null;
      }
    }
  }
  renderHistory();
  if (appState.activeAppMode === APP_MODE_CONVERSATION && changes.some(([key]) => key === CONVERSATION_STORAGE_KEY)) {
    renderConversationWorkspace();
  }
  refreshStoragePressure();
}

export function openStorageDialog() {
  renderStorageDialog();
  if (!storageDialog.open) {
    storageDialog.showModal();
  }
}

export function initStorageDialog() {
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

  storagePressureOpen?.addEventListener("click", openStorageDialog);
  historyStorageButton?.addEventListener("click", openStorageDialog);
  closeStorageButton?.addEventListener("click", () => storageDialog.close());
  storageDialog?.addEventListener("click", (event) => {
    if (event.target === storageDialog) {
      storageDialog.close();
    }
  });
}
