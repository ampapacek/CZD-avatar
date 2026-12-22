// The admin Cache dialog for the server's answer cache (docs/architecture.md#answer-cache): list,
// preview, pin and delete entries, and warm the cache. For a logged-in admin account or the unlocked
// shared admin password, which goes in a header.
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
  formatBytes,
  formatCachedAt,
  nextCacheListMode,
  normalizeCacheListMode,
} from "../answer-cache.js";
import { renderMarkdown } from "../markdown-renderer.js";
import { modelDisplayLabels, shortenModelName } from "../model-display.js";
import { modelSelectorView } from "../model-filter.js";
import { NO_SOURCES_COLLECTION, NO_SOURCES_LABEL } from "../source-mode.js";
import { requestError, safeJson } from "../util.js";
import { accountIsAdmin, handleAccountResponse, setAccountStatus } from "./account.js";
import { llmUnlockPassword } from "./dom.js";
import { collectionLabel, wpLabel } from "./labels.js";
import { providerLabelForId } from "./providers.js";
import { appState } from "./state.js";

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

export function renderCacheButton() {
  document.querySelector("#cacheButton").hidden = !(appState.appSettings.answer_cache_enabled && appState.llmModelsUnlocked);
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
    ...(appState.appSettings.wps || []).map((wp) => new Option(wp.label || wp.id, wp.id, false, wp.id === selected)),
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
    ...(appState.appSettings.wps || []).map((item) => new Option(item.label || item.id, item.id, false, item.id === wp)),
  );
  const provider = cacheWarmProvider.value || appState.appSettings.llm_provider;
  cacheWarmProvider.replaceChildren(
    ...(appState.appSettings.llm_providers || []).map((item) => new Option(item.label || item.id, item.id, false, item.id === provider)),
  );
  populateCacheWarmCollections();
  populateCacheWarmModels();
}

// A specific collection only for a single WP; "Bez zdrojů" for any.
function populateCacheWarmCollections() {
  const selected = cacheWarmCollection.value;
  const allWps = appState.appSettings.wps || [];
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
  const provider = (appState.appSettings.llm_providers || []).find((item) => item.id === cacheWarmProvider.value);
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

export function initCacheAdmin() {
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
}
