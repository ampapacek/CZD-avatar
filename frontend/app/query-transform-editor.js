// Query-transform settings of a prompt preset: the section in Settings and the action editor
// dialog, with saving and deleting.
import { escapeHtml, safeJson } from "../util.js";
import { llmUnlockPassword } from "./dom.js";
import { savePromptMidEdit, setPromptPresetStatus } from "./prompt-editor.js";
import {
  activePromptPresetId,
  canEditPromptSpecificPlaceholders,
  getPromptPresetById,
  isLocalPromptPreset,
  isServerPromptPreset,
  isUnshadowedBuiltInPromptPreset,
} from "./prompt-presets.js";
import { adminPasswordHeaders } from "./provider-settings.js";
import { clearAppliedQueryTransform, renderQueryTransformSection } from "./query-transform.js";
import { appState } from "./state.js";
import { getWpConfigs } from "./wp-select.js";

const queryTransformEnabledToggle = document.querySelector("#queryTransformEnabledToggle");
const queryTransformAutoApplyToggle = document.querySelector("#queryTransformAutoApplyToggle");
const queryTransformDisabledNote = document.querySelector("#queryTransformDisabledNote");
const queryTransformSettingsBody = document.querySelector("#queryTransformSettingsBody");
const queryTransformActionDefsList = document.querySelector("#queryTransformActionDefsList");
const newQueryTransformActionButton = document.querySelector("#newQueryTransformActionButton");
const resetBuiltinQueryTransformButton = document.querySelector("#resetBuiltinQueryTransformButton");
const queryTransformActionDialog = document.querySelector("#queryTransformActionDialog");
const queryTransformActionTitle = document.querySelector("#queryTransformActionTitle");
const closeQueryTransformActionButton = document.querySelector("#closeQueryTransformActionButton");
const queryTransformActionType = document.querySelector("#queryTransformActionType");
const queryTransformActionId = document.querySelector("#queryTransformActionId");
const queryTransformActionLabelInput = document.querySelector("#queryTransformActionLabel");
const queryTransformActionDescription = document.querySelector("#queryTransformActionDescription");
const queryTransformActionLindatFields = document.querySelector("#queryTransformActionLindatFields");
const queryTransformActionSourceLang = document.querySelector("#queryTransformActionSourceLang");
const queryTransformActionTargetLang = document.querySelector("#queryTransformActionTargetLang");
const queryTransformActionModel = document.querySelector("#queryTransformActionModel");
const queryTransformActionLlmFields = document.querySelector("#queryTransformActionLlmFields");
const queryTransformActionPrompt = document.querySelector("#queryTransformActionPrompt");
const queryTransformActionUseForAnswer = document.querySelector("#queryTransformActionUseForAnswer");
const queryTransformActionError = document.querySelector("#queryTransformActionError");
const deleteQueryTransformActionButton = document.querySelector("#deleteQueryTransformActionButton");
const saveQueryTransformActionButton = document.querySelector("#saveQueryTransformActionButton");

const SAVE_PROMPT_BEFORE_QUERY_TRANSFORM_MESSAGE = "Úpravu dotazu jde měnit jen u vlastního profilu v režimu úprav (tlačítko „Upravit“). Vestavěný nebo cizí profil si nejdřív zkopíruj tlačítkem „Nový profil“.";
const UNLOCK_BUILTIN_QUERY_TRANSFORM_MESSAGE = "Transformaci vestavěného profilu může upravit administrátor. Nejdřív aktivuj admin přístup.";

// --- query-transform settings (per prompt preset) --------------------------
// The config lives on preset.query_transform itself (same shape the backend
// resolves via resolvedQueryTransformConfig()); editing it mutates the preset
// object in place and persists it the same way inline placeholder defs do:
// immediately, via a local save or a shared "update selected" round-trip.

function activePromptQueryTransform() {
  const preset = getPromptPresetById(activePromptPresetId);
  const qt = preset && preset.query_transform;
  return qt && typeof qt === "object" ? qt : null;
}

export function renderQueryTransformSettings() {
  if (!queryTransformEnabledToggle) {
    return;
  }
  const preset = getPromptPresetById(activePromptPresetId);
  const editable = canEditPromptQueryTransform(activePromptPresetId);
  queryTransformEnabledToggle.disabled = !preset || !editable;
  if (queryTransformDisabledNote) {
    queryTransformDisabledNote.hidden = !preset || editable;
    queryTransformDisabledNote.textContent = editable ? "" : queryTransformEditMessage(activePromptPresetId);
  }
  if (newQueryTransformActionButton) {
    newQueryTransformActionButton.disabled = !editable;
  }
  const qt = activePromptQueryTransform();
  if (resetBuiltinQueryTransformButton) {
    resetBuiltinQueryTransformButton.hidden = !(
      isUnshadowedBuiltInPromptPreset(activePromptPresetId)
      && appState.llmModelsUnlocked
      && qt
    );
  }
  const enabled = Boolean(qt?.enabled);
  queryTransformEnabledToggle.checked = enabled;
  if (queryTransformAutoApplyToggle) {
    queryTransformAutoApplyToggle.checked = qt?.auto_apply !== false;
    queryTransformAutoApplyToggle.disabled = !preset || !editable || !enabled;
  }
  if (queryTransformSettingsBody) {
    queryTransformSettingsBody.hidden = !enabled;
  }
  if (!queryTransformActionDefsList) {
    return;
  }
  const actions = Array.isArray(qt?.actions) ? qt.actions : [];
  const disabledNote = !editable
    ? `<p class="field-note unsaved-note">${escapeHtml(queryTransformEditMessage(activePromptPresetId))}</p>`
    : "";
  if (!actions.length) {
    queryTransformActionDefsList.innerHTML = `<p class="field-note">Zatím žádné akce úpravy dotazu.</p>${disabledNote}`;
    return;
  }
  const defaultActionId = qt?.default_action;
  queryTransformActionDefsList.innerHTML = `${actions
    .map((action) => {
      const isDefault = action.id === defaultActionId;
      const typeLabel = action.type === "llm" ? "LLM" : "překlad";
      const answerBadge = action.use_transformed_for_answer ? " · i pro odpověď" : "";
      return `
        <div class="placeholder-def-row" data-query-transform-action="${escapeHtml(action.id)}">
          <div class="placeholder-def-meta">
            <strong>${escapeHtml(action.label || action.id)}</strong>
            <span class="field-note">${escapeHtml(typeLabel)}${isDefault ? " · výchozí" : ""}${answerBadge}</span>
            <label class="field inline-field query-transform-default-action">
              <input
                type="radio"
                name="queryTransformDefaultAction"
                value="${escapeHtml(action.id)}"
                data-default-query-transform-action
                ${isDefault ? "checked" : ""}
                ${editable ? "" : "disabled"}
              />
              <span>Výchozí automatická transformace</span>
            </label>
          </div>
          <div class="inline-actions">
            ${editable
              ? `<button class="secondary" type="button" data-edit-query-transform-action="${escapeHtml(action.id)}">Upravit</button>`
              : ""}
          </div>
        </div>`;
    })
    .join("")}${disabledNote}`;
}

async function updateActiveQueryTransform(mutator) {
  const preset = getPromptPresetById(activePromptPresetId);
  if (!preset) {
    throw new Error("Nejdřív vyber prompt.");
  }
  if (!canEditPromptQueryTransform(activePromptPresetId)) {
    throw new Error(queryTransformEditMessage(activePromptPresetId));
  }
  const builtinOverride = isUnshadowedBuiltInPromptPreset(activePromptPresetId);
  const previous = preset.query_transform ? JSON.parse(JSON.stringify(preset.query_transform)) : null;
  if (!preset.query_transform || typeof preset.query_transform !== "object") {
    preset.query_transform = { enabled: false, auto_apply: true, actions: [] };
  }
  mutator(preset.query_transform);
  if (!Array.isArray(preset.query_transform.actions)) {
    preset.query_transform.actions = [];
  }
  if (!preset.query_transform.actions.some((action) => action.id === preset.query_transform.default_action)) {
    preset.query_transform.default_action = preset.query_transform.actions[0]?.id || null;
  }
  try {
    if (builtinOverride) {
      const response = await fetch(
        `prompt-presets/builtin-overrides/${encodeURIComponent(activePromptPresetId)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query_transform: preset.query_transform,
            admin_password: llmUnlockPassword.value.trim() || null,
          }),
        },
      );
      const data = await safeJson(response);
      if (!response.ok) {
        throw new Error(data.detail || "Transformaci vestavěného profilu se nepodařilo uložit.");
      }
      setBuiltInPromptQueryTransform(activePromptPresetId, data.query_transform);
      setPromptPresetStatus("Transformace vestavěného profilu byla uložena na serveru.", "success");
    } else if (isLocalPromptPreset(activePromptPresetId)) {
      await savePromptMidEdit();
      setPromptPresetStatus("Transformace dotazu byla uložena lokálně.", "success");
    } else if (isServerPromptPreset(activePromptPresetId)) {
      await savePromptMidEdit();
      setPromptPresetStatus("Transformace dotazu byla uložena do sdíleného profilu.", "success");
    }
  } catch (error) {
    preset.query_transform = previous;
    throw error;
  } finally {
    renderQueryTransformSettings();
    // The edited config may have changed action ids/defaults, so force the
    // inline rows to rebuild instead of keeping stale per-action state.
    clearAppliedQueryTransform({ refreshButton: false });
    renderQueryTransformSection();
  }
}

let queryTransformActionEditorId = null;

function updateQueryTransformActionTypeVisibility() {
  const isLlm = queryTransformActionType.value === "llm";
  queryTransformActionLindatFields.hidden = isLlm;
  queryTransformActionLlmFields.hidden = !isLlm;
}

function setQueryTransformActionError(message) {
  if (!queryTransformActionError) {
    return;
  }
  queryTransformActionError.hidden = !message;
  queryTransformActionError.textContent = message || "";
}

function slugifyQueryTransformActionId(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function openQueryTransformActionEditor(actionId) {
  const qt = activePromptQueryTransform();
  const action = actionId ? (qt?.actions || []).find((item) => item.id === actionId) : null;
  queryTransformActionEditorId = actionId || null;
  queryTransformActionType.value = action?.type === "llm" ? "llm" : "lindat";
  queryTransformActionId.value = action?.id || "";
  queryTransformActionLabelInput.value = action?.label || "";
  queryTransformActionDescription.value = action?.description || "";
  queryTransformActionSourceLang.value = action?.source_language || "";
  queryTransformActionTargetLang.value = action?.target_language || "";
  queryTransformActionModel.value = action?.model || "";
  queryTransformActionPrompt.value = action?.prompt_template || "";
  queryTransformActionUseForAnswer.checked = Boolean(action?.use_transformed_for_answer);
  updateQueryTransformActionTypeVisibility();
  setQueryTransformActionError("");
  deleteQueryTransformActionButton.hidden = !actionId;
  queryTransformActionTitle.textContent = actionId ? "Upravit akci úpravy dotazu" : "Nová akce úpravy dotazu";
  queryTransformActionDialog.showModal();
  queryTransformActionId.focus();
}

function isValidLindatModel(modelValue) {
  return /^[a-z]{2,3}-[a-z]{2,3}$/i.test(modelValue || "");
}

function canEditPromptQueryTransform(presetId) {
  return canEditPromptSpecificPlaceholders(presetId)
    || (isUnshadowedBuiltInPromptPreset(presetId) && appState.llmModelsUnlocked);
}

function queryTransformEditMessage(presetId) {
  return isUnshadowedBuiltInPromptPreset(presetId)
    ? UNLOCK_BUILTIN_QUERY_TRANSFORM_MESSAGE
    : SAVE_PROMPT_BEFORE_QUERY_TRANSFORM_MESSAGE;
}

function setBuiltInPromptQueryTransform(presetId, queryTransform) {
  for (const wp of getWpConfigs()) {
    const preset = (wp.builtin_prompts || []).find((item) => item.id === presetId);
    if (preset) {
      preset.query_transform = queryTransform;
      return;
    }
  }
}

function deleteBuiltInPromptQueryTransform(presetId) {
  for (const wp of getWpConfigs()) {
    const preset = (wp.builtin_prompts || []).find((item) => item.id === presetId);
    if (preset) {
      delete preset.query_transform;
      return;
    }
  }
}

export function initQueryTransformEditor() {
  newQueryTransformActionButton?.addEventListener("click", () => {
    if (!canEditPromptQueryTransform(activePromptPresetId)) {
      setPromptPresetStatus(queryTransformEditMessage(activePromptPresetId), "error");
      return;
    }
    openQueryTransformActionEditor(null);
  });

  queryTransformActionDefsList?.addEventListener("click", (event) => {
    const editId = event.target?.dataset?.editQueryTransformAction;
    if (editId) {
      openQueryTransformActionEditor(editId);
    }
  });

  queryTransformActionDefsList?.addEventListener("change", async (event) => {
    if (!event.target.matches("[data-default-query-transform-action]")) {
      return;
    }
    try {
      await updateActiveQueryTransform((qt) => {
        qt.default_action = event.target.value;
      });
    } catch (error) {
      setPromptPresetStatus(error.message, "error");
    }
  });

  queryTransformActionType?.addEventListener("change", updateQueryTransformActionTypeVisibility);

  closeQueryTransformActionButton?.addEventListener("click", () => queryTransformActionDialog.close());
  queryTransformActionDialog?.addEventListener("click", (event) => {
    if (event.target === queryTransformActionDialog) {
      queryTransformActionDialog.close();
    }
  });

  saveQueryTransformActionButton?.addEventListener("click", async () => {
    const type = queryTransformActionType.value === "llm" ? "llm" : "lindat";
    const id = slugifyQueryTransformActionId(queryTransformActionId.value);
    if (!id) {
      setQueryTransformActionError("Zadej platné id (písmena, číslice, pomlčky).");
      return;
    }
    const qtForDuplicateCheck = activePromptQueryTransform();
    const duplicatesOtherAction = (qtForDuplicateCheck?.actions || []).some(
      (item) => item.id === id && item.id !== queryTransformActionEditorId,
    );
    if (duplicatesOtherAction) {
      setQueryTransformActionError("Toto id už jiná akce používá. Zvol jiné.");
      return;
    }
    const description = queryTransformActionDescription.value.trim();
    if (!description) {
      setQueryTransformActionError("Napiš popis transformace pro uživatele.");
      return;
    }
    const action = {
      id,
      label: queryTransformActionLabelInput.value.trim() || id,
      description,
      type,
      use_transformed_for_answer: queryTransformActionUseForAnswer.checked,
    };
    if (type === "lindat") {
      const lindatModel = queryTransformActionModel.value.trim();
      if (!isValidLindatModel(lindatModel)) {
        setQueryTransformActionError("Zadej platný LINDAT model, např. cs-en.");
        return;
      }
      action.model = lindatModel;
      action.source_language = queryTransformActionSourceLang.value.trim();
      action.target_language = queryTransformActionTargetLang.value.trim();
    } else {
      const promptTemplate = queryTransformActionPrompt.value.trim();
      if (!promptTemplate.includes("{question}")) {
        setQueryTransformActionError("Šablona promptu musí obsahovat {question}.");
        return;
      }
      action.prompt_template = promptTemplate;
    }
    try {
      await updateActiveQueryTransform((qt) => {
        const actions = Array.isArray(qt.actions) ? [...qt.actions] : [];
        const previousId = queryTransformActionEditorId;
        const existingIndex = actions.findIndex((item) => item.id === (previousId || id));
        if (existingIndex >= 0) {
          actions[existingIndex] = action;
        } else {
          actions.push(action);
        }
        qt.actions = actions;
        qt.enabled = true;
        if (previousId && qt.default_action === previousId) {
          qt.default_action = id;
        }
      });
      queryTransformActionDialog.close();
    } catch (error) {
      setQueryTransformActionError(error.message);
    }
  });

  deleteQueryTransformActionButton?.addEventListener("click", async () => {
    if (!queryTransformActionEditorId) {
      queryTransformActionDialog.close();
      return;
    }
    try {
      await updateActiveQueryTransform((qt) => {
        qt.actions = (qt.actions || []).filter((item) => item.id !== queryTransformActionEditorId);
      });
      queryTransformActionDialog.close();
    } catch (error) {
      setQueryTransformActionError(error.message);
    }
  });

  queryTransformEnabledToggle?.addEventListener("change", async () => {
    const enabled = queryTransformEnabledToggle.checked;
    try {
      await updateActiveQueryTransform((qt) => {
        qt.enabled = enabled;
      });
    } catch (error) {
      setPromptPresetStatus(error.message, "error");
      renderQueryTransformSettings();
    }
  });

  queryTransformAutoApplyToggle?.addEventListener("change", async () => {
    const autoApply = queryTransformAutoApplyToggle.checked;
    try {
      await updateActiveQueryTransform((qt) => {
        qt.auto_apply = autoApply;
      });
    } catch (error) {
      setPromptPresetStatus(error.message, "error");
      renderQueryTransformSettings();
    }
  });

  resetBuiltinQueryTransformButton?.addEventListener("click", async () => {
    if (!isUnshadowedBuiltInPromptPreset(activePromptPresetId) || !appState.llmModelsUnlocked) {
      return;
    }
    if (!window.confirm("Odstranit uloženou transformaci a obnovit výchozí nastavení tohoto profilu?")) {
      return;
    }
    resetBuiltinQueryTransformButton.disabled = true;
    try {
      const response = await fetch(
        `prompt-presets/builtin-overrides/${encodeURIComponent(activePromptPresetId)}`,
        { method: "DELETE", headers: adminPasswordHeaders() },
      );
      if (!response.ok) {
        const data = await safeJson(response);
        throw new Error(data.detail || "Výchozí nastavení transformace se nepodařilo obnovit.");
      }
      deleteBuiltInPromptQueryTransform(activePromptPresetId);
      setPromptPresetStatus("Výchozí nastavení transformace bylo obnoveno.", "success");
      clearAppliedQueryTransform({ refreshButton: false });
      renderQueryTransformSettings();
      renderQueryTransformSection();
    } catch (error) {
      setPromptPresetStatus(error.message, "error");
    } finally {
      resetBuiltinQueryTransformButton.disabled = false;
    }
  });
}
