// Editing placeholder definitions: the lists in Settings, the shared definition editor dialog,
// saving and deleting.
import { escapeHtml, safeJson } from "../util.js";
import { getBrowserOwnerId, ownerQuery } from "./browser-id.js";
import { syncSettingsDialogEditToOwners } from "./conversation-settings-sync.js";
import { llmUnlockPassword, newInlinePlaceholderButton, statusEl } from "./dom.js";
import {
  SYSTEM_PLACEHOLDER_INFO,
  activePromptInlinePlaceholderDefs,
  globalPlaceholderDefs,
  localGlobalPlaceholderDefs,
  normalizePlaceholderDef,
  persistLocalPlaceholderDefs,
  renderPlaceholderControls,
  slugifyPlaceholderName,
} from "./placeholders.js";
import { savePromptMidEdit, setPromptPresetStatus } from "./prompt-editor.js";
import {
  activePromptPresetId,
  canEditPromptSpecificPlaceholders,
  getPromptPresetById,
  isLocalPromptPreset,
} from "./prompt-presets.js";
import { adminPasswordHeaders } from "./provider-settings.js";
import { renderQueryTransformSettings } from "./query-transform-editor.js";
import { appState } from "./state.js";

const globalPlaceholderDefsList = document.querySelector("#globalPlaceholderDefsList");
const globalPlaceholderDefsStatus = document.querySelector("#globalPlaceholderDefsStatus");
const newGlobalPlaceholderButton = document.querySelector("#newGlobalPlaceholderButton");
const inlinePlaceholderDefsList = document.querySelector("#inlinePlaceholderDefsList");
const placeholderDefDialog = document.querySelector("#placeholderDefDialog");
const placeholderDefForm = document.querySelector("#placeholderDefForm");
const placeholderDefTitle = document.querySelector("#placeholderDefTitle");
const placeholderDefScopeNote = document.querySelector("#placeholderDefScopeNote");
const closePlaceholderDefButton = document.querySelector("#closePlaceholderDefButton");
const placeholderDefName = document.querySelector("#placeholderDefName");
const placeholderDefLabel = document.querySelector("#placeholderDefLabel");
const placeholderDefHelp = document.querySelector("#placeholderDefHelp");
const placeholderDefShareField = document.querySelector("#placeholderDefShareField");
const placeholderDefShareOnServer = document.querySelector("#placeholderDefShareOnServer");
const placeholderDefShareNote = document.querySelector("#placeholderDefShareNote");
const placeholderDefKind = document.querySelector("#placeholderDefKind");
const placeholderDefDefaultTextField = document.querySelector("#placeholderDefDefaultTextField");
const placeholderDefDefaultText = document.querySelector("#placeholderDefDefaultText");
const placeholderDefDefaultSelectField = document.querySelector("#placeholderDefDefaultSelectField");
const placeholderDefDefaultSelect = document.querySelector("#placeholderDefDefaultSelect");
const placeholderDefOptionsBlock = document.querySelector("#placeholderDefOptionsBlock");
const placeholderDefOptionsList = document.querySelector("#placeholderDefOptionsList");
const addPlaceholderOptionButton = document.querySelector("#addPlaceholderOptionButton");
const placeholderDefError = document.querySelector("#placeholderDefError");
const placeholderDefActions = document.querySelector("#placeholderDefActions");

const CODE_FLOOR_PLACEHOLDERS = new Set(["length", "custom_instructions"]);
const SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE = "Proměnné jde upravit jen u vlastního profilu v režimu úprav (tlačítko „Upravit“). Vestavěný nebo cizí profil si nejdřív zkopíruj tlačítkem „Nový profil“.";

// ---------------------------------------------------------------------------
// Placeholder definition editor
//
// Manages placeholder DEFINITIONS (not the per-question selections) at two
// scopes: global (shared server overlay via /placeholders + browser-local in
// localStorage) and inline (on the selected prompt preset). Reuses one dialog
// editor for every scope.
// ---------------------------------------------------------------------------

// After any def change (global or inline) re-fetch the merged globals from the
// server, then re-render the lists and the active main-page controls so changes
// show immediately.
async function refreshAfterPlaceholderDefChange() {
  try {
    const response = await fetch(`settings?${ownerQuery()}`);
    if (response.ok) {
      const settings = await response.json();
      appState.appSettings = { ...appState.appSettings, placeholders: settings.placeholders };
    }
  } catch (error) {
    console.warn("Could not refresh settings after placeholder def change", error);
  }
  renderPlaceholderControls();
  renderGlobalPlaceholderDefs();
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
  syncSettingsDialogEditToOwners();
}

// Describe where an effective global def currently comes from, for the list.
function globalPlaceholderDefSource(name) {
  if (Object.prototype.hasOwnProperty.call(localGlobalPlaceholderDefs(), name)) {
    return "local";
  }
  const record = globalSharedPlaceholderRecord(name);
  if (record && (record.mine || record.updated_at)) {
    return "shared";
  }
  return "builtin";
}

function globalSharedPlaceholderRecord(name) {
  return (Array.isArray(appState.appSettings.placeholders) ? appState.appSettings.placeholders : [])
    .find((item) => item && item.name === name && (item.mine || item.updated_at)) || null;
}

function canShareGlobalPlaceholder(name) {
  const slug = slugifyPlaceholderName(name);
  if (!slug) {
    return true;
  }
  const record = globalSharedPlaceholderRecord(slug);
  if (CODE_FLOOR_PLACEHOLDERS.has(slug)) {
    return appState.llmModelsUnlocked;
  }
  if (!record) {
    return true;
  }
  return record.mine || appState.llmModelsUnlocked;
}

function canDeleteGlobalPlaceholder(name, source) {
  if (source === "local") {
    return true;
  }
  if (source !== "shared") {
    return false;
  }
  const record = globalSharedPlaceholderRecord(name);
  return Boolean(record) && (record.mine || appState.llmModelsUnlocked);
}

const PLACEHOLDER_SOURCE_LABELS = {
  local: "lokální (jen tento prohlížeč)",
  shared: "sdílená (server)",
  builtin: "vestavěná",
};

function placeholderDefDetailsHtml(def) {
  const help = def.help ? `<p><strong>Nápověda:</strong> ${escapeHtml(def.help)}</p>` : "";
  const defaultValue = def.default ? escapeHtml(def.default) : "nenastaveno";
  const options = Array.isArray(def.options) && def.options.length
    ? `<ul>${def.options.map((option) => `
        <li><code>${escapeHtml(option.name)}</code> ${escapeHtml(option.label || option.name)}<br><span>${escapeHtml(option.text || "")}</span></li>
      `).join("")}</ul>`
    : "";
  return `
    <div class="placeholder-def-details" hidden>
      ${help}
      <p><strong>Výchozí hodnota:</strong> ${defaultValue}</p>
      ${options}
    </div>`;
}

export function renderGlobalPlaceholderDefs() {
  if (!globalPlaceholderDefsList) {
    return;
  }
  // Union of merged server globals + browser-local globals, deduped by name.
  const names = new Set([
    ...Object.keys(globalPlaceholderDefs()),
    ...Object.keys(localGlobalPlaceholderDefs()),
  ]);
  const sorted = Array.from(names).sort();
  const systemRows = SYSTEM_PLACEHOLDER_INFO
    .map((info) => `
        <div class="placeholder-def-row placeholder-def-row--system" data-system-placeholder="${escapeHtml(info.name)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(info.label)}</strong>
            <code>{${escapeHtml(info.name)}}</code>
            <span class="field-note">systémová · ${escapeHtml(info.note)}</span>
          </div>
        </div>`)
    .join("");
  globalPlaceholderDefsList.innerHTML = systemRows + sorted
    .map((name) => {
      const source = globalPlaceholderDefSource(name);
      const def = localGlobalPlaceholderDefs()[name] || globalPlaceholderDefs()[name] || {};
      const sourceLabel = PLACEHOLDER_SOURCE_LABELS[source] || source;
      const kindLabel = def.kind === "select" ? "výběr" : "text";
      const canDelete = canDeleteGlobalPlaceholder(name, source);
      return `
        <div class="placeholder-def-row" data-global-placeholder="${escapeHtml(name)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(def.label || name)}</strong>
            <code>{${escapeHtml(name)}}</code>
            <span class="field-note">${escapeHtml(kindLabel)} · ${escapeHtml(sourceLabel)}</span>
          </div>
          <div class="inline-actions">
            <button class="secondary" type="button" data-view-global="${escapeHtml(name)}">Zobrazit</button>
            <button class="secondary" type="button" data-edit-global="${escapeHtml(name)}">Upravit</button>
            ${!canDelete
              ? ""
              : `<button class="secondary danger-lite" type="button" data-delete-global="${escapeHtml(name)}" data-delete-scope="${source}">Smazat</button>`}
          </div>
          ${placeholderDefDetailsHtml(def)}
        </div>`;
    })
    .join("");
}

export function renderInlinePlaceholderDefs() {
  if (!inlinePlaceholderDefsList) {
    return;
  }
  const preset = getPromptPresetById(activePromptPresetId);
  const editable = canEditPromptSpecificPlaceholders(activePromptPresetId);
  if (newInlinePlaceholderButton) {
    newInlinePlaceholderButton.disabled = !editable;
  }
  if (!preset) {
    inlinePlaceholderDefsList.innerHTML = `<p class="field-note">Nejdřív vyber prompt.</p>`;
    return;
  }
  const inline = activePromptInlinePlaceholderDefs();
  const names = Object.keys(inline).sort();
  const disabledNote = !editable
    ? `<p class="field-note unsaved-note">${SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE}</p>`
    : "";
  if (!names.length) {
    inlinePlaceholderDefsList.innerHTML = `<p class="field-note">Tento prompt nemá žádné vlastní proměnné.</p>${disabledNote}`;
    return;
  }
  inlinePlaceholderDefsList.innerHTML = `${names
    .map((name) => {
      const def = inline[name] || {};
      const kindLabel = def.kind === "select" ? "výběr" : "text";
      return `
        <div class="placeholder-def-row" data-inline-placeholder="${escapeHtml(name)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(def.label || name)}</strong>
            <code>{${escapeHtml(name)}}</code>
            <span class="field-note">${escapeHtml(kindLabel)}</span>
          </div>
          <div class="inline-actions">
            ${editable
              ? `<button class="secondary" type="button" data-edit-inline="${escapeHtml(name)}">Upravit</button>
                 <button class="secondary danger-lite" type="button" data-delete-inline="${escapeHtml(name)}">Smazat</button>`
              : ""}
          </div>
        </div>`;
    })
    .join("")}${disabledNote}`;
}

// --- shared dialog editor ---------------------------------------------------
// editorContext describes where the result is saved:
//   { scope: "global" | "inline", originalName }
let placeholderEditorContext = null;

function openPlaceholderDefEditor(context, def) {
  placeholderEditorContext = context;
  const isNew = !context.originalName;
  placeholderDefName.value = context.originalName || "";
  placeholderDefLabel.value = def?.label || "";
  placeholderDefHelp.value = def?.help || "";
  placeholderDefKind.value = def?.kind === "select" ? "select" : "text";
  placeholderDefDefaultText.value = def?.kind === "select" ? "" : (def?.default || "");
  placeholderDefDefaultSelect.value = def?.kind === "select" ? (def?.default || "") : "";
  renderPlaceholderOptionRows(def?.kind === "select" && Array.isArray(def.options) ? def.options : []);
  updatePlaceholderKindVisibility();
  setPlaceholderDefError("");
  placeholderDefTitle.textContent = isNew ? "Nová proměnná" : "Upravit proměnnou";
  placeholderDefScopeNote.textContent = placeholderScopeNote(context.scope);
  if (placeholderDefShareOnServer) {
    placeholderDefShareOnServer.checked = context.scope === "global"
      && context.originalName
      && globalPlaceholderDefSource(context.originalName) === "shared"
      && canShareGlobalPlaceholder(context.originalName);
  }
  updatePlaceholderShareVisibility();
  renderPlaceholderDefActions(context.scope);
  placeholderDefDialog.showModal();
  placeholderDefName.focus();
}

function placeholderScopeNote(scope) {
  if (scope === "global") {
    return "Globální proměnná. Může být lokální jen pro tento prohlížeč, nebo sdílená na serveru.";
  }
  return "Promptová proměnná patří jen k vybranému promptu. Pokud má stejný název jako globální proměnná, použije se tato promptová verze.";
}

function updatePlaceholderShareVisibility() {
  if (!placeholderDefShareField || !placeholderDefShareOnServer || !placeholderDefShareNote) {
    return;
  }
  const context = placeholderEditorContext || {};
  const isGlobal = context.scope === "global";
  placeholderDefShareField.hidden = !isGlobal;
  placeholderDefShareNote.hidden = !isGlobal;
  if (!isGlobal) {
    placeholderDefShareOnServer.checked = false;
    return;
  }
  const slug = slugifyPlaceholderName(placeholderDefName.value || context.originalName);
  const shareAllowed = canShareGlobalPlaceholder(slug);
  placeholderDefShareField.hidden = !shareAllowed;
  placeholderDefShareNote.hidden = false;
  if (!shareAllowed) {
    placeholderDefShareOnServer.checked = false;
    placeholderDefShareNote.textContent = CODE_FLOOR_PLACEHOLDERS.has(slug)
      ? "Serverovou výchozí hodnotu vestavěné proměnné může změnit jen uživatel se sdíleným heslem. Bez něj se změna uloží lokálně."
      : "Tuto sdílenou proměnnou může na serveru změnit jen její vlastník nebo uživatel se sdíleným heslem. Bez oprávnění se změna uloží lokálně.";
    return;
  }
  placeholderDefShareNote.textContent = placeholderDefShareOnServer.checked
    ? "Uloží se na serveru pro všechny uživatele."
    : "Uloží se jen v tomto prohlížeči.";
}

function renderPlaceholderDefActions(scope) {
  const saveLabel = scope === "inline" ? "Uložit proměnnou promptu" : "Uložit";
  placeholderDefActions.innerHTML =
    `<button class="primary" type="button" data-def-action="save">${escapeHtml(saveLabel)}</button>`;
}

function updatePlaceholderKindVisibility() {
  const isSelect = placeholderDefKind.value === "select";
  placeholderDefDefaultTextField.hidden = isSelect;
  placeholderDefDefaultSelectField.hidden = !isSelect;
  placeholderDefOptionsBlock.hidden = !isSelect;
}

function renderPlaceholderOptionRows(options) {
  placeholderDefOptionsList.innerHTML = (options.length ? options : [{ name: "", label: "", text: "" }])
    .map((option) => placeholderOptionRowHtml(option))
    .join("");
}

function placeholderOptionRowHtml(option) {
  return `
    <div class="placeholder-def-option-row">
      <input type="text" data-option-field="name" placeholder="název" value="${escapeHtml(option?.name || "")}" autocomplete="off" />
      <input type="text" data-option-field="label" placeholder="popisek" value="${escapeHtml(option?.label || "")}" autocomplete="off" />
      <textarea data-option-field="text" rows="2" placeholder="vložený text">${escapeHtml(option?.text || "")}</textarea>
      <button class="secondary danger-lite" type="button" data-remove-option>×</button>
    </div>`;
}

function collectPlaceholderOptionRows() {
  return Array.from(placeholderDefOptionsList.querySelectorAll(".placeholder-def-option-row"))
    .map((row) => ({
      name: row.querySelector('[data-option-field="name"]')?.value || "",
      label: row.querySelector('[data-option-field="label"]')?.value || "",
      text: row.querySelector('[data-option-field="text"]')?.value || "",
    }))
    .filter((option) => option.name.trim());
}

function setPlaceholderDefError(message) {
  if (!placeholderDefError) {
    return;
  }
  placeholderDefError.hidden = !message;
  placeholderDefError.textContent = message || "";
}

function setGlobalPlaceholderDefsStatus(message, variant = "") {
  if (!globalPlaceholderDefsStatus) {
    return;
  }
  globalPlaceholderDefsStatus.textContent = message || "";
  globalPlaceholderDefsStatus.classList.toggle("success", variant === "success");
  globalPlaceholderDefsStatus.classList.toggle("error", variant === "error");
}

// Build a {name, def} from the dialog inputs, or null with an error shown.
function readPlaceholderDefFromEditor() {
  const slug = slugifyPlaceholderName(placeholderDefName.value);
  if (!slug) {
    setPlaceholderDefError("Zadej platný název (písmena, číslice, podtržítka).");
    return null;
  }
  const kind = placeholderDefKind.value === "select" ? "select" : "text";
  const options = kind === "select" ? collectPlaceholderOptionRows() : [];
  if (kind === "select" && !options.length) {
    setPlaceholderDefError("Výběr potřebuje aspoň jednu možnost.");
    return null;
  }
  const help = placeholderDefHelp.value.trim() ? placeholderDefHelp.value.trim() : null;
  const def = {
    label: placeholderDefLabel.value.trim() || slug,
    kind,
    help,
    default: kind === "select" ? placeholderDefDefaultSelect.value.trim() : placeholderDefDefaultText.value,
    options,
  };
  return { name: slug, def };
}

async function submitPlaceholderDefEditor() {
  const result = readPlaceholderDefFromEditor();
  if (!result) {
    return;
  }
  const context = placeholderEditorContext || {};
  const targetName = result.name;
  try {
    setPlaceholderDefError("");
    if (context.scope === "global") {
      if (placeholderDefShareOnServer.checked && canShareGlobalPlaceholder(targetName)) {
        await saveSharedGlobalPlaceholderDef(targetName, result.def);
        setGlobalPlaceholderDefsStatus(`Proměnná "{${targetName}}" byla uložena na serveru.`, "success");
      } else {
        saveLocalGlobalPlaceholderDef(targetName, result.def);
        setGlobalPlaceholderDefsStatus(`Proměnná "{${targetName}}" byla uložena lokálně.`, "success");
      }
    } else {
      await saveInlinePlaceholderDef(targetName, result.def);
    }
  } catch (error) {
    setPlaceholderDefError(error.message);
    return;
  }
  placeholderDefDialog.close();
  await refreshAfterPlaceholderDefChange();
}

function saveLocalGlobalPlaceholderDef(name, def) {
  const normalized = normalizePlaceholderDef(name, def);
  if (!normalized) {
    throw new Error("Proměnnou se nepodařilo uložit.");
  }
  appState.localPlaceholderDefs = { ...appState.localPlaceholderDefs, [normalized.name]: normalized.def };
  persistLocalPlaceholderDefs();
}

async function saveSharedGlobalPlaceholderDef(name, def) {
  const payload = {
    name,
    label: def.label,
    kind: def.kind,
    help: def.help,
    default: def.default,
    options: def.options,
    owner_id: getBrowserOwnerId(),
    admin_password: llmUnlockPassword.value.trim() || null,
  };
  const response = await fetch("placeholders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await safeJson(response);
  if (!response.ok) {
    throw new Error(data.detail || "Uložení sdílené proměnné selhalo.");
  }
}

// Prompt-scoped defs live on the selected prompt preset and can only change in
// edit mode. A change saves the whole profile at once, pending text included, so
// local and shared profiles behave the same.
async function saveInlinePlaceholderDef(name, def) {
  let preset = getPromptPresetById(activePromptPresetId);
  if (!preset) {
    throw new Error("Nejdřív vyber prompt.");
  }
  if (!canEditPromptSpecificPlaceholders(activePromptPresetId)) {
    throw new Error(SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE);
  }
  if (!preset.placeholders || typeof preset.placeholders !== "object" || Array.isArray(preset.placeholders)) {
    preset.placeholders = {};
  }
  const previousPlaceholders = { ...preset.placeholders };
  const normalized = normalizePlaceholderDef(name, def);
  if (!normalized) {
    throw new Error("Proměnnou se nepodařilo uložit.");
  }
  preset.placeholders[normalized.name] = normalized.def;
  try {
    await savePromptMidEdit();
  } catch (error) {
    preset.placeholders = previousPlaceholders;
    throw error;
  }
  setPromptPresetStatus(isLocalPromptPreset(activePromptPresetId)
    ? "Proměnná promptu byla uložena lokálně."
    : "Proměnná promptu byla uložena do sdíleného profilu.", "success");
}

function deleteLocalGlobalPlaceholderDef(name) {
  if (!Object.prototype.hasOwnProperty.call(appState.localPlaceholderDefs, name)) {
    return;
  }
  const next = { ...appState.localPlaceholderDefs };
  delete next[name];
  appState.localPlaceholderDefs = next;
  persistLocalPlaceholderDefs();
}

async function deleteSharedGlobalPlaceholderDef(name) {
  const params = new URLSearchParams({ owner_id: getBrowserOwnerId() });
  const response = await fetch(`placeholders/${encodeURIComponent(name)}?${params.toString()}`, {
    method: "DELETE",
    headers: adminPasswordHeaders(),
  });
  if (!response.ok && response.status !== 404) {
    const data = await safeJson(response);
    throw new Error(data.detail || "Smazání sdílené proměnné selhalo.");
  }
}

async function deleteInlinePlaceholderDef(name) {
  const preset = getPromptPresetById(activePromptPresetId);
  if (!preset || !preset.placeholders) {
    return;
  }
  if (!canEditPromptSpecificPlaceholders(activePromptPresetId)) {
    throw new Error(SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE);
  }
  const previousPlaceholders = { ...preset.placeholders };
  delete preset.placeholders[name];
  try {
    await savePromptMidEdit();
  } catch (error) {
    preset.placeholders = previousPlaceholders;
    throw error;
  }
  setPromptPresetStatus(isLocalPromptPreset(activePromptPresetId)
    ? "Proměnná promptu byla smazána lokálně."
    : "Proměnná promptu byla smazána ze sdíleného profilu.", "success");
}

export function initPlaceholderEditor() {
  // --- editor event wiring ----------------------------------------------------
  newGlobalPlaceholderButton?.addEventListener("click", () => {
    openPlaceholderDefEditor({ scope: "global", originalName: "" }, null);
  });
  newInlinePlaceholderButton?.addEventListener("click", () => {
    if (!canEditPromptSpecificPlaceholders(activePromptPresetId)) {
      setPromptPresetStatus(SAVE_PROMPT_BEFORE_VARIABLES_MESSAGE, "error");
      return;
    }
    openPlaceholderDefEditor({ scope: "inline", originalName: "" }, null);
  });

  globalPlaceholderDefsList?.addEventListener("click", async (event) => {
    const viewButton = event.target.closest("[data-view-global]");
    if (viewButton) {
      const row = viewButton.closest(".placeholder-def-row");
      const details = row?.querySelector(".placeholder-def-details");
      if (details) {
        const isHidden = details.hidden;
        details.hidden = !isHidden;
        viewButton.textContent = isHidden ? "Skrýt" : "Zobrazit";
      }
      return;
    }
    const editButton = event.target.closest("[data-edit-global]");
    if (editButton) {
      const name = editButton.dataset.editGlobal;
      const def = localGlobalPlaceholderDefs()[name] || globalPlaceholderDefs()[name] || null;
      openPlaceholderDefEditor({ scope: "global", originalName: name }, def);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-global]");
    if (deleteButton) {
      const name = deleteButton.dataset.deleteGlobal;
      const scope = deleteButton.dataset.deleteScope;
      if (!window.confirm(`Smazat proměnnou "${name}"?`)) {
        return;
      }
      try {
        if (scope === "local") {
          deleteLocalGlobalPlaceholderDef(name);
          setGlobalPlaceholderDefsStatus(`Proměnná "{${name}}" byla smazána z tohoto prohlížeče.`, "success");
        } else {
          await deleteSharedGlobalPlaceholderDef(name);
          setGlobalPlaceholderDefsStatus(`Proměnná "{${name}}" byla smazána ze serveru.`, "success");
        }
        await refreshAfterPlaceholderDefChange();
      } catch (error) {
        setGlobalPlaceholderDefsStatus(error.message, "error");
        statusEl.className = "status error";
        statusEl.textContent = error.message;
      }
    }
  });

  inlinePlaceholderDefsList?.addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-edit-inline]");
    if (editButton) {
      const name = editButton.dataset.editInline;
      const def = activePromptInlinePlaceholderDefs()[name] || null;
      openPlaceholderDefEditor({ scope: "inline", originalName: name }, def);
      return;
    }
    const deleteButton = event.target.closest("[data-delete-inline]");
    if (deleteButton) {
      const name = deleteButton.dataset.deleteInline;
      if (!window.confirm(`Smazat proměnnou promptu "${name}"?`)) {
        return;
      }
      try {
        await deleteInlinePlaceholderDef(name);
        await refreshAfterPlaceholderDefChange();
      } catch (error) {
        setPromptPresetStatus(error.message, "error");
      }
    }
  });

  placeholderDefKind?.addEventListener("change", updatePlaceholderKindVisibility);
  placeholderDefName?.addEventListener("input", updatePlaceholderShareVisibility);
  placeholderDefShareOnServer?.addEventListener("change", updatePlaceholderShareVisibility);
  addPlaceholderOptionButton?.addEventListener("click", () => {
    placeholderDefOptionsList.insertAdjacentHTML("beforeend", placeholderOptionRowHtml({}));
  });
  placeholderDefOptionsList?.addEventListener("click", (event) => {
    const removeButton = event.target.closest("[data-remove-option]");
    if (removeButton) {
      removeButton.closest(".placeholder-def-option-row")?.remove();
    }
  });
  placeholderDefActions?.addEventListener("click", (event) => {
    const actionButton = event.target.closest("[data-def-action]");
    if (actionButton) {
      submitPlaceholderDefEditor();
    }
  });
  closePlaceholderDefButton?.addEventListener("click", () => placeholderDefDialog.close());
  placeholderDefForm?.addEventListener("submit", (event) => event.preventDefault());
}
