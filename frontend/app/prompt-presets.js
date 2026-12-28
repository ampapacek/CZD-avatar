// Prompt profiles: loading and listing built-in, shared and local ones, telling them apart and
// applying the selected one.
import { escapeHtml } from "../util.js";
import { isAdmin } from "./admin-access.js";
import { ownerQuery } from "./browser-id.js";
import { LOCAL_PROMPT_PRESETS_STORAGE_KEY } from "./browser-storage.js";
import {
  activePromptPreset,
  deletePromptButton,
  editPromptButton,
  newInlinePlaceholderButton,
  newPromptDialog,
  promptName,
  promptNote,
  promptPreset,
  savePromptButton,
  sharePromptButton,
  systemPrompt,
  userPromptTemplate,
} from "./dom.js";
import { renderInlinePlaceholderDefs } from "./placeholder-editor.js";
import { renderPlaceholderControls, updatePromptTemplateWarning } from "./placeholders.js";
import { renderQueryTransformSettings } from "./query-transform-editor.js";
import { clearAppliedQueryTransform, renderQueryTransformSection } from "./query-transform.js";
import { syncCollectionWithPrompt } from "./retrieval-controls.js";
import { appState } from "./state.js";
import { getWpConfig, getWpConfigs, resolveWpId } from "./wp-select.js";

const promptNameField = document.querySelector("#promptNameField");
const promptNoteField = document.querySelector("#promptNoteField");
const promptScopeBadge = document.querySelector("#promptScopeBadge");
const promptShareNote = document.querySelector("#promptShareNote");

const LEGACY_DEFAULT_PROMPT_PRESET_ID = "default";

let promptPresets = [];
export let activePromptPresetId = "";

export async function loadPromptPresets(selectedId = activePromptPresetId || defaultPromptPresetId()) {
  appState.localPromptPresets = loadLocalPromptPresets();
  try {
    const response = await fetch(`prompt-presets?${ownerQuery()}`);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || "Prompt presets request failed");
    }
    promptPresets = Array.isArray(data) ? data : [];
  } catch (error) {
    promptPresets = [];
    console.warn("Could not load prompt presets", error);
  }
  applyPromptPresetById(selectedId);
}

export function renderPromptPresets(selectedId = activePromptPresetId || defaultPromptPresetId()) {
  const resolvedId = normalizePromptPresetId(selectedId);
  // The main-page select lists the active WP's prompts; the Settings select lists
  // the Settings-scoped WP's prompts (defaults to activeWpId until the user
  // switches the Settings WP). Both reflect the same loaded prompt (resolvedId).
  renderPromptPresetSelect(activePromptPreset, resolvedId, appState.activeWpId);
  renderPromptPresetSelect(promptPreset, resolvedId, settingsWpScope());
  activePromptPresetId = resolvedId;
  updatePromptActionButtonStates(resolvedId);
  if (newInlinePlaceholderButton) {
    newInlinePlaceholderButton.disabled = !canEditPromptSpecificPlaceholders(resolvedId);
  }
}

function renderPromptPresetSelect(selectEl, selectedId, wpId = appState.activeWpId) {
  const builtinIds = new Set(builtInPromptPresets(wpId).map((preset) => preset.id));
  const serverIds = new Set(promptPresets.map((preset) => preset.id));
  const wpLocal = appState.localPromptPresets.filter((preset) => (
    presetWpId(preset) === wpId
    && !builtinIds.has(preset.id)
    && !serverIds.has(preset.id)
  ));
  const wpServer = promptPresets.filter((preset) => presetWpId(preset) === wpId && !builtinIds.has(preset.id));
  const builtinOptions = builtInPromptPresets(wpId)
    .map((preset) => {
      const effective = getPromptPresetById(preset.id) || preset;
      return `<option value="${escapeHtml(preset.id)}"${promptNoteTitleAttribute(effective)}>${escapeHtml(effective.name || preset.name)}</option>`;
    })
    .join("");
  const localOptions = wpLocal.length
    ? `<optgroup label="Lokální profily">${wpLocal
        .map((preset) => `<option value="${escapeHtml(preset.id)}"${promptNoteTitleAttribute(preset)}>${escapeHtml(preset.name)}</option>`)
        .join("")}</optgroup>`
    : "";
  const serverOptions = wpServer.length
    ? `<optgroup label="Sdílené profily">${wpServer
        .map((preset) => {
          const ownedSuffix = isOwnedServerPromptPreset(preset.id) ? " (tvůj)" : "";
          return `<option value="${escapeHtml(preset.id)}"${promptNoteTitleAttribute(preset)}>${escapeHtml(preset.name)}${ownedSuffix}</option>`;
        })
        .join("")}</optgroup>`
    : "";
  selectEl.innerHTML = `<optgroup label="Vestavěné profily">${builtinOptions}</optgroup>${localOptions}${serverOptions}`;
  selectEl.value = normalizePromptPresetId(selectedId);
  selectEl.title = promptPresetNote(getPromptPresetById(selectEl.value));
}

export function promptPresetNote(preset) {
  return String(preset?.note || "").trim();
}

function promptNoteTitleAttribute(preset) {
  const note = promptPresetNote(preset);
  return note ? ` title="${escapeHtml(note)}"` : "";
}

export function presetWpId(preset) {
  // A WP this server does not offer is kept, so such a preset is listed under
  // no WP here instead of landing under the default one.
  const wpId = String(preset?.wp_id || "").trim();
  return wpId || resolveWpId("");
}

export function promptPresetExists(presetId) {
  return Boolean(getPromptPresetById(presetId));
}

export function normalizePromptPresetId(presetId) {
  if (presetId === LEGACY_DEFAULT_PROMPT_PRESET_ID) {
    return defaultPromptPresetId();
  }
  return promptPresetExists(presetId) ? presetId : defaultPromptPresetId();
}

export function isBuiltInPromptPreset(presetId) {
  return allBuiltInPromptPresets().some((preset) => preset.id === presetId);
}

export function isUnshadowedBuiltInPromptPreset(presetId) {
  return isBuiltInPromptPreset(presetId)
    && !isLocalPromptPreset(presetId)
    && !isServerPromptPreset(presetId);
}

export function isLocalPromptPreset(presetId) {
  return appState.localPromptPresets.some((preset) => preset.id === presetId);
}

export function isServerPromptPreset(presetId) {
  return promptPresets.some((preset) => preset.id === presetId);
}

function canDeletePromptPreset(presetId) {
  return isLocalPromptPreset(presetId)
    || (isServerPromptPreset(presetId) && (isOwnedServerPromptPreset(presetId) || isAdmin()));
}

export function updateDeletePromptButtonState(presetId) {
  deletePromptButton.hidden = !canDeletePromptPreset(presetId);
  // The click handler disables it while the delete runs; this re-enables it.
  deletePromptButton.disabled = false;
}

export function canUpdatePromptPreset(presetId) {
  return isLocalPromptPreset(presetId)
    || (isServerPromptPreset(presetId) && (isOwnedServerPromptPreset(presetId) || isAdmin()));
}

function promptScopeInfo(presetId) {
  if (isLocalPromptPreset(presetId)) {
    return {
      scope: "local",
      badge: "Lokální",
      note: "Uložený jen v tomto prohlížeči. Tlačítkem „Sdílet s ostatními“ ho uložíš na server.",
    };
  }
  if (isServerPromptPreset(presetId)) {
    if (canUpdatePromptPreset(presetId)) {
      return {
        scope: "server-own",
        badge: isOwnedServerPromptPreset(presetId) ? "Sdílený (tvůj)" : "Sdílený (admin)",
        note: "Uložený na serveru, vidí ho všichni uživatelé. Upravovat ho může jen vlastník nebo administrátor.",
      };
    }
    return {
      scope: "server-foreign",
      badge: "Sdílený (cizí)",
      note: "Cizí sdílený profil nelze upravit. Tlačítkem „Nový profil“ si vytvoř vlastní kopii.",
    };
  }
  return {
    scope: "builtin",
    badge: "Vestavěný",
    note: "Vestavěný profil nelze upravit. Tlačítkem „Nový profil“ si vytvoř vlastní kopii.",
  };
}

// Shows what the selected profile allows: read-only text for everything, plus
// Upravit / Sdílet for editable ones, and Uložit while editing.
function updatePromptSaveShareState(presetId) {
  const info = promptScopeInfo(presetId);
  const editable = info.scope === "local" || info.scope === "server-own";
  const editing = appState.promptEditMode && editable;
  promptScopeBadge.textContent = info.badge;
  promptShareNote.textContent = info.note;
  editPromptButton.hidden = !editable || editing;
  savePromptButton.hidden = !editing;
  // The instance config can turn shared presets off for the whole server.
  sharePromptButton.hidden = !editable || editing || appState.appSettings.shared_presets === false;
  // runPromptAction disables a button while its request runs; this re-enables it.
  savePromptButton.disabled = false;
  sharePromptButton.disabled = false;
  sharePromptButton.textContent = info.scope === "server-own" ? "Přestat sdílet" : "Sdílet s ostatními";
  for (const field of [promptNote, systemPrompt, userPromptTemplate]) {
    field.readOnly = !editing;
  }
  promptNameField.hidden = !editing;
  promptNoteField.hidden = !editing && !promptNote.value.trim();
}

export function updatePromptActionButtonStates(presetId) {
  updateDeletePromptButtonState(presetId);
  updatePromptSaveShareState(presetId);
}

export function canEditPromptSpecificPlaceholders(presetId) {
  return appState.promptEditMode && presetId === activePromptPresetId && canUpdatePromptPreset(presetId);
}

// Built-in prompts are shipped per WP by the backend (appSettings.wps). Each may
// carry an inline `placeholders` map that overrides the global defs wholesale.
function wpBuiltInPromptPresets(wp) {
  if (!wp) {
    return [];
  }
  return (wp.builtin_prompts || []).map((preset) => {
    const normalized = {
      id: preset.id,
      name: preset.name,
      wp_id: wp.id,
      note: String(preset.note || ""),
      system_prompt: preset.system_prompt || "",
      user_prompt_template: preset.user_prompt_template || "",
      placeholders: preset.placeholders && typeof preset.placeholders === "object" ? preset.placeholders : {},
    };
    if (Object.prototype.hasOwnProperty.call(preset, "query_transform")) {
      normalized.query_transform = preset.query_transform;
    }
    return normalized;
  });
}

function builtInPromptPresets(wpId = appState.activeWpId) {
  return wpBuiltInPromptPresets(getWpConfig(wpId));
}

function allBuiltInPromptPresets() {
  return getWpConfigs().flatMap((wp) => wpBuiltInPromptPresets(wp));
}

export function defaultPromptPresetId(wpId = appState.activeWpId) {
  const wp = getWpConfig(wpId);
  return wp?.default_prompt_id || wpBuiltInPromptPresets(wp)[0]?.id || "";
}

export function getPromptPresetById(presetId) {
  if (presetId === LEGACY_DEFAULT_PROMPT_PRESET_ID) {
    return getPromptPresetById(defaultPromptPresetId());
  }
  return appState.localPromptPresets.find((preset) => preset.id === presetId)
    || promptPresets.find((preset) => preset.id === presetId)
    || allBuiltInPromptPresets().find((preset) => preset.id === presetId)
    || null;
}

export function applyPromptPresetById(presetId) {
  newPromptDialog.hidden = true;
  appState.promptEditMode = false;
  const resolvedId = normalizePromptPresetId(presetId);
  activePromptPresetId = resolvedId;
  const preset = getPromptPresetById(resolvedId);
  if (!preset) {
    resetPromptEditorValues();
    renderPromptPresets(defaultPromptPresetId());
    return;
  }
  promptName.value = preset.name || "";
  promptNote.value = preset.note || "";
  systemPrompt.value = preset.system_prompt || "";
  userPromptTemplate.value = preset.user_prompt_template || "";
  syncCollectionWithPrompt();
  clearAppliedQueryTransform({ refreshButton: false });
  // Switching prompts resets controls to the new prompt's resolved defaults; no
  // prior values (including text placeholders) are preserved across the switch.
  renderPlaceholderControls();
  updatePromptTemplateWarning();
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
  renderPromptPresets(resolvedId);
  renderQueryTransformSection();
}

export function activePromptPresetMetadata() {
  const preset = getPromptPresetById(activePromptPresetId);
  return {
    id: preset?.id || activePromptPresetId || defaultPromptPresetId(),
    name: preset?.name || activePromptPresetId || "Výchozí",
    note: promptPresetNote(preset),
  };
}

export function settingsWpScope() {
  // The Settings dialog edits the Settings-scoped WP; before it has been opened
  // (settingsWpId empty) it mirrors the active WP.
  return resolveWpId(appState.settingsWpId || appState.activeWpId);
}

export function activePromptWpId() {
  // Drafts are saved under the WP currently selected in the Settings dialog.
  return settingsWpScope();
}

export function isOwnedServerPromptPreset(presetId) {
  if (!isServerPromptPreset(presetId)) {
    return false;
  }
  const preset = promptPresets.find((item) => item.id === presetId);
  return Boolean(preset?.mine);
}

function loadLocalPromptPresets() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_PROMPT_PRESETS_STORAGE_KEY) || "[]");
    return Array.isArray(raw) ? raw.map(normalizeLocalPromptPreset).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function normalizeLocalPromptPreset(item) {
  if (!item || typeof item !== "object") {
    return null;
  }
  const id = String(item.id || "");
  const name = String(item.name || "").trim();
  if (!id || id.startsWith("draft-") || !name) {
    return null;
  }
  const normalized = {
    id,
    name,
    wp_id: String(item.wp_id || appState.appSettings.default_wp || ""),
    note: String(item.note || ""),
    system_prompt: String(item.system_prompt || ""),
    user_prompt_template: String(item.user_prompt_template || ""),
    // Inline placeholder defs are passed through as-is; the inline def editor
    // (14d) mutates them and persists via persistLocalPromptPresets().
    placeholders: item.placeholders && typeof item.placeholders === "object" && !Array.isArray(item.placeholders)
      ? item.placeholders
      : {},
  };
  if (Object.prototype.hasOwnProperty.call(item, "query_transform")) {
    normalized.query_transform = item.query_transform;
  }
  return normalized;
}

export function persistLocalPromptPresets() {
  localStorage.setItem(LOCAL_PROMPT_PRESETS_STORAGE_KEY, JSON.stringify(appState.localPromptPresets));
}

export function resetPromptEditors() {
  resetPromptEditorValues();
  renderPromptPresets(defaultPromptPresetId(settingsWpScope()));
}

function resetPromptEditorValues() {
  appState.promptEditMode = false;
  activePromptPresetId = defaultPromptPresetId(settingsWpScope());
  const defaultPrompt = getPromptPresetById(defaultPromptPresetId(settingsWpScope()));
  if (defaultPrompt) {
    promptName.value = defaultPrompt.name || "";
    promptNote.value = defaultPrompt.note || "";
    systemPrompt.value = defaultPrompt.system_prompt || "";
    userPromptTemplate.value = defaultPrompt.user_prompt_template || "";
    renderPlaceholderControls();
    updatePromptTemplateWarning();
  } else {
    promptName.value = "";
    promptNote.value = "";
  }
}
