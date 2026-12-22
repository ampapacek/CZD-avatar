// Editing prompt profiles: edit mode, saving, sharing, the new-profile dialog, deleting and the
// status line.
import { safeJson } from "../util.js";
import { getBrowserOwnerId } from "./browser-id.js";
import { syncSettingsDialogEditToOwners } from "./conversation-settings-sync.js";
import {
  activePromptPreset,
  deletePromptButton,
  editPromptButton,
  llmUnlockPassword,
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
import {
  activePromptInlinePlaceholderDefs,
  renderPlaceholderControls,
  updatePromptTemplateWarning,
} from "./placeholders.js";
import {
  activePromptPresetId,
  activePromptWpId,
  applyPromptPresetById,
  canUpdatePromptPreset,
  defaultPromptPresetId,
  getPromptPresetById,
  isBuiltInPromptPreset,
  isLocalPromptPreset,
  isOwnedServerPromptPreset,
  isServerPromptPreset,
  loadPromptPresets,
  persistLocalPromptPresets,
  renderPromptPresets,
  resetPromptEditors,
  settingsWpScope,
  updateDeletePromptButtonState,
  updatePromptActionButtonStates,
} from "./prompt-presets.js";
import { adminPasswordHeaders } from "./provider-settings.js";
import { renderQueryTransformSettings } from "./query-transform-editor.js";
import { syncCollectionWithPrompt } from "./retrieval-controls.js";
import { appState } from "./state.js";

const newPromptButton = document.querySelector("#newPromptButton");
const newPromptForm = document.querySelector("#newPromptForm");
const newPromptName = document.querySelector("#newPromptName");
const newPromptCopyLabel = document.querySelector("#newPromptCopyLabel");
const newPromptError = document.querySelector("#newPromptError");
const cancelNewPromptButton = document.querySelector("#cancelNewPromptButton");
const promptPresetStatus = document.querySelector("#promptPresetStatus");

const LOCAL_PROMPT_PREFIX = "local-";

// Minimal user template for a new blank prompt: keeps the {question} and
// {retrieved_snippets} system tokens so the draft works without manual setup.
const BLANK_USER_PROMPT_TEMPLATE = "Otázka:\n{question}\n\nNalezený kontext:\n{retrieved_snippets}";

function currentPromptDraft({ id = null, name }) {
  const draft = {
    id,
    name: name.trim(),
    wp_id: activePromptWpId(),
    note: promptNote.value,
    system_prompt: systemPrompt.value,
    user_prompt_template: userPromptTemplate.value,
    // Inline placeholder defs come from the live preset object, which the inline
    // def editor (14d) mutates in place; saving the prompt persists them.
    placeholders: structuredClone(activePromptInlinePlaceholderDefs()),
  };
  const sourcePreset = getPromptPresetById(promptPreset.value);
  if (sourcePreset && Object.prototype.hasOwnProperty.call(sourcePreset, "query_transform")) {
    draft.query_transform = structuredClone(sourcePreset.query_transform);
  }
  return draft;
}

// Saves the editor to the shared server store. "update" rewrites the selected
// prompt in place; "create" stores it under a new id and, when `replacesLocalId`
// is given, drops that browser-local copy so the prompt exists in one place only.
async function saveCurrentPromptPreset({ mode, name = null, replacesLocalId = null }) {
  const isUpdate = mode === "update";
  const currentPreset = isUpdate ? getPromptPresetById(promptPreset.value) : null;
  if (isUpdate && !currentPreset) {
    throw new Error("Vyber uložený profil, který chceš aktualizovat.");
  }
  const resolvedName = String(name ?? promptName.value).trim();
  if (!resolvedName) {
    throw new Error("Zadej název profilu.");
  }
  // Only an admin may save under a built-in id (the server refuses others), so a
  // non-admin's update of a server copy of a built-in is saved as a new copy.
  const savesAsCopy = isUpdate && isBuiltInPromptPreset(currentPreset.id) && !appState.llmModelsUnlocked;
  const payload = {
    ...currentPromptDraft({ id: isUpdate && !savesAsCopy ? currentPreset.id : null, name: resolvedName }),
    owner_id: getBrowserOwnerId(),
    admin_password: llmUnlockPassword.value.trim() || null,
  };
  const response = await fetch("prompt-presets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await safeJson(response);
  if (!response.ok) {
    throw new Error(data.detail || `Sdílený profil se nepodařilo uložit (HTTP ${response.status}).`);
  }
  removeLocalPromptPreset(data.id);
  removeLocalPromptPreset(replacesLocalId);
  await loadPromptPresets(data.id);
  setPromptPresetStatus(
    savesAsCopy
      ? "Vestavěný profil může přepsat jen správce. Změny jsou uložené sdíleně jako nová kopie."
      : "Uloženo sdíleně na serveru.",
    "success",
  );
  syncSettingsDialogEditToOwners();
  return data;
}

// Local counterpart of saveCurrentPromptPreset: "update" rewrites the selected
// local prompt, "create" stores the editor under a fresh local id.
function saveCurrentPromptPresetLocally({ mode, name = null, draft = null }) {
  const isUpdate = mode === "update";
  const currentPreset = isUpdate ? getPromptPresetById(promptPreset.value) : null;
  if (isUpdate && !currentPreset) {
    throw new Error("Vyber profil, který chceš aktualizovat.");
  }
  const resolvedName = String(name ?? promptName.value).trim();
  if (!resolvedName) {
    throw new Error("Zadej název profilu.");
  }
  const id = isUpdate ? currentPreset.id : createLocalPromptPresetId();
  const nextPreset = draft ? { ...draft, id, name: resolvedName } : currentPromptDraft({ id, name: resolvedName });
  const hasExistingLocal = appState.localPromptPresets.some((preset) => preset.id === id);
  appState.localPromptPresets = hasExistingLocal
    ? appState.localPromptPresets.map((preset) => (preset.id === id ? nextPreset : preset))
    : [...appState.localPromptPresets, nextPreset];
  persistLocalPromptPresets();
  applyPromptPresetById(id);
  setPromptPresetStatus("Uloženo lokálně v tomto prohlížeči.", "success");
  syncSettingsDialogEditToOwners();
  return id;
}

async function runPromptAction(button, action) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
  } finally {
    updatePromptActionButtonStates(promptPreset.value);
  }
}

async function saveSelectedPrompt() {
  const id = promptPreset.value;
  if (isLocalPromptPreset(id)) {
    saveCurrentPromptPresetLocally({ mode: "update" });
  } else if (isServerPromptPreset(id) && canUpdatePromptPreset(id)) {
    await saveCurrentPromptPreset({ mode: "update" });
  } else {
    throw new Error("Tento profil nejde upravit. Vytvoř si kopii tlačítkem „Nový profil“.");
  }
}

// Variable and query-transform changes save the whole profile straight away
// and leave the editor in edit mode.
export async function savePromptMidEdit() {
  await saveSelectedPrompt();
  setPromptEditMode(true);
}

async function toggleSelectedPromptSharing() {
  const id = promptPreset.value;
  const name = promptName.value.trim();
  if (!name) {
    throw new Error("Zadej název profilu.");
  }
  if (isLocalPromptPreset(id)) {
    if (!window.confirm(`Sdílet profil „${name}“ s ostatními?\n\nUloží se na server a uvidí ho všichni uživatelé.`)) {
      return;
    }
    await saveCurrentPromptPreset({ mode: "create", name, replacesLocalId: id });
    setPromptPresetStatus("Profil je sdílený s ostatními.", "success");
    return;
  }
  if (isServerPromptPreset(id) && canUpdatePromptPreset(id)) {
    const message = isOwnedServerPromptPreset(id)
      ? `Přestat sdílet profil „${name}“?\n\nOstatním uživatelům zmizí ze seznamu. Tobě zůstane lokální kopie v tomto prohlížeči.`
      : `Profil „${name}“ patří jinému uživateli. Přestat ho sdílet?\n\nZmizí ze serveru všem, i jeho autorovi. Lokální kopie zůstane jen tobě v tomto prohlížeči.`;
    if (!window.confirm(message)) {
      return;
    }
    // Keep a local copy first so a failed server delete can never lose the prompt.
    const localId = createLocalPromptPresetId();
    const previousLocal = appState.localPromptPresets;
    appState.localPromptPresets = [...appState.localPromptPresets, currentPromptDraft({ id: localId, name })];
    try {
      persistLocalPromptPresets();
      await deleteServerPromptPreset(id);
    } catch (error) {
      appState.localPromptPresets = previousLocal;
      try {
        persistLocalPromptPresets();
      } catch {
        // Storage already refused the write; the in-memory list is restored.
      }
      throw error;
    }
    await loadPromptPresets(localId);
    setPromptPresetStatus("Sdílení ukončeno. Profil je teď jen lokální.", "success");
    syncSettingsDialogEditToOwners();
  }
}

export function promptEditorDirty() {
  if (!appState.promptEditMode) {
    return false;
  }
  const preset = getPromptPresetById(activePromptPresetId);
  if (!preset) {
    return false;
  }
  return promptName.value.trim() !== String(preset.name || "").trim()
    || promptNote.value !== String(preset.note || "")
    || systemPrompt.value !== String(preset.system_prompt || "")
    || userPromptTemplate.value !== String(preset.user_prompt_template || "");
}

// Leaving a profile with unsaved edits (switching profile or WP, closing
// Settings) asks once: OK saves them, Cancel drops them. Returns false only
// when the save failed, so the caller stays on the profile.
export async function resolvePendingPromptEdits() {
  if (!promptEditorDirty()) {
    return true;
  }
  const name = promptName.value.trim() || getPromptPresetById(activePromptPresetId)?.name || "";
  if (!window.confirm(`Profil „${name}“ má neuložené změny. Uložit je?\n\nOK změny uloží, Zrušit je zahodí.`)) {
    return true;
  }
  try {
    // A profile switch has already moved the selects to the new choice, and the
    // save reads them, so point them back at the profile being edited first.
    renderPromptPresets(activePromptPresetId);
    await saveSelectedPrompt();
    return true;
  } catch (error) {
    setPromptPresetStatus(error.message, "error");
    return false;
  }
}

async function switchPromptPreset(presetId) {
  if (!(await resolvePendingPromptEdits())) {
    renderPromptPresets(activePromptPresetId);
    return;
  }
  setPromptPresetStatus("");
  applyPromptPresetById(presetId);
}

function startPromptEdit() {
  if (!canUpdatePromptPreset(promptPreset.value)) {
    return;
  }
  setPromptPresetStatus("");
  setPromptEditMode(true);
  systemPrompt.focus();
}

export function setPromptEditMode(on) {
  appState.promptEditMode = on;
  updatePromptActionButtonStates(promptPreset.value);
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
}

// "Nový profil" asks for a name and whether to start from a copy of the editor
// (new profiles are mostly small variations of an existing one, so unsaved
// edits and the profile's own variables come along) or from a blank profile.
function openNewPromptDialog() {
  const baseName = promptName.value.trim() || getPromptPresetById(promptPreset.value)?.name || "";
  newPromptName.value = baseName ? `${baseName} (kopie)` : "";
  newPromptCopyLabel.textContent = baseName
    ? `Kopie vybraného profilu („${baseName}“)`
    : "Kopie vybraného profilu";
  newPromptForm.elements.newPromptSource.value = "copy";
  newPromptError.hidden = true;
  newPromptDialog.hidden = false;
  newPromptName.focus();
  newPromptName.select();
}

function submitNewPromptDialog(event) {
  event.preventDefault();
  const name = newPromptName.value.trim();
  if (!name) {
    newPromptError.textContent = "Zadej název profilu.";
    newPromptError.hidden = false;
    return;
  }
  const blank = newPromptForm.elements.newPromptSource.value === "blank";
  try {
    saveCurrentPromptPresetLocally({
      mode: "create",
      name,
      draft: blank
        ? {
            wp_id: activePromptWpId(),
            note: "",
            system_prompt: "",
            user_prompt_template: BLANK_USER_PROMPT_TEMPLATE,
            placeholders: {},
          }
        : null,
    });
  } catch (error) {
    newPromptError.textContent = error.message;
    newPromptError.hidden = false;
    return;
  }
  newPromptDialog.hidden = true;
  setPromptEditMode(true);
  setPromptPresetStatus("Nový lokální profil je vytvořený. Uprav ho a potvrď tlačítkem Uložit.", "success");
  systemPrompt.focus();
}

export function setPromptPresetStatus(message, variant = "") {
  if (!promptPresetStatus) {
    return;
  }
  promptPresetStatus.textContent = message || "";
  promptPresetStatus.classList.toggle("success", variant === "success");
  promptPresetStatus.classList.toggle("error", variant === "error");
}

function removeLocalPromptPreset(presetId) {
  if (!presetId || !appState.localPromptPresets.some((preset) => preset.id === presetId)) {
    return;
  }
  appState.localPromptPresets = appState.localPromptPresets.filter((preset) => preset.id !== presetId);
  persistLocalPromptPresets();
}

function createLocalPromptPresetId() {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `${LOCAL_PROMPT_PREFIX}${Date.now().toString(36)}-${randomPart}`;
}

async function deleteServerPromptPreset(presetId) {
  const params = new URLSearchParams({ owner_id: getBrowserOwnerId() });
  const response = await fetch(
    `prompt-presets/${encodeURIComponent(presetId)}?${params.toString()}`,
    { method: "DELETE", headers: adminPasswordHeaders() },
  );
  if (!response.ok && response.status !== 404) {
    const data = await safeJson(response);
    throw new Error(data.detail || "Prompt preset delete failed");
  }
}

function confirmPromptDelete(presetId) {
  const name = getPromptPresetById(presetId)?.name || "";
  let detail = "Tuto akci nelze vrátit zpět.";
  if (isServerPromptPreset(presetId)) {
    detail = isOwnedServerPromptPreset(presetId)
      ? "Profil je sdílený, zmizí i ostatním uživatelům. Tuto akci nelze vrátit zpět."
      : "Profil patří jinému uživateli a zmizí všem, i jeho autorovi. Tuto akci nelze vrátit zpět.";
  }
  return window.confirm(`Smazat profil „${name}“?\n\n${detail}`);
}

async function deleteSelectedPromptPreset() {
  if (!confirmPromptDelete(promptPreset.value)) {
    return;
  }
  if (isLocalPromptPreset(promptPreset.value)) {
    appState.localPromptPresets = appState.localPromptPresets.filter((preset) => preset.id !== promptPreset.value);
    persistLocalPromptPresets();
    resetPromptEditors();
    setPromptPresetStatus("Lokální profil byl smazán.", "success");
    return;
  }
  if (!isServerPromptPreset(promptPreset.value)) {
    return;
  }
  await deleteServerPromptPreset(promptPreset.value);
  resetPromptEditors();
  setPromptPresetStatus("Sdílený profil byl smazán.", "success");
  await loadPromptPresets(defaultPromptPresetId(settingsWpScope()));
}

export function initPromptEditor() {
  // Editing the prompt text can change which {tokens} are used, so re-render the
  // main-page controls (resetting values to the resolved defaults) and refresh the
  // unknown-variable warning.
  systemPrompt.addEventListener("input", () => {
    renderPlaceholderControls();
    updatePromptTemplateWarning();
    syncCollectionWithPrompt();
  });
  userPromptTemplate.addEventListener("input", () => {
    renderPlaceholderControls();
    updatePromptTemplateWarning();
    syncCollectionWithPrompt();
  });

  activePromptPreset.addEventListener("change", () => switchPromptPreset(activePromptPreset.value));
  promptPreset.addEventListener("change", () => switchPromptPreset(promptPreset.value));
  newPromptButton.addEventListener("click", openNewPromptDialog);
  newPromptForm.addEventListener("submit", submitNewPromptDialog);
  cancelNewPromptButton.addEventListener("click", () => {
    newPromptDialog.hidden = true;
  });
  editPromptButton.addEventListener("click", startPromptEdit);
  savePromptButton.addEventListener("click", () => runPromptAction(savePromptButton, saveSelectedPrompt));
  sharePromptButton.addEventListener("click", () => runPromptAction(sharePromptButton, toggleSelectedPromptSharing));
  deletePromptButton.addEventListener("click", async () => {
    deletePromptButton.disabled = true;
    try {
      await deleteSelectedPromptPreset();
    } catch (error) {
      setPromptPresetStatus(error.message, "error");
    } finally {
      updateDeletePromptButtonState(promptPreset.value);
    }
  });
}
