// The query-transform rows on the main page: running an action, applying the transformed query and
// running it automatically before a question is sent.
import { queryTransformNeeded } from "../source-mode.js";
import { escapeHtml, nullableString, safeJson } from "../util.js";
import { newAnalyticsId } from "./analytics.js";
import { llmProvider, llmUnlockPassword, question, statusEl } from "./dom.js";
import {
  activePromptPresetId,
  activePromptPresetMetadata,
  getPromptPresetById,
} from "./prompt-presets.js";
import {
  selectedModelValue,
  selectedProviderApiKey,
  selectedProviderBaseUrl,
} from "./providers.js";
import { currentRetrievalEnabled } from "./retrieval-controls.js";
import { appState } from "./state.js";

const queryTransformSection = document.querySelector("#queryTransformSection");
const queryTransformApplyToggle = document.querySelector("#queryTransformApplyToggle");
const queryTransformRowsEl = document.querySelector("#queryTransformRows");
const appliedQueryTransformNote = document.querySelector("#appliedQueryTransformNote");

// Per-action UI state for the inline "Upravit dotaz" rows, keyed by action id.
// Rebuilt whenever the question text or the resolved set of actions changes.
export let queryTransformRowState = {};

// Query transforms belong to prompt presets. Built-in WP configuration does
// not provide a fallback.
function resolvedQueryTransformConfig() {
  const preset = getPromptPresetById(activePromptPresetId);
  const raw = preset?.query_transform;
  if (!raw || typeof raw !== "object" || raw.enabled !== true) {
    return null;
  }
  const actions = Array.isArray(raw.actions)
    ? raw.actions.filter((action) => (
      action
      && typeof action === "object"
      && String(action.id || "").trim()
      && String(action.description || "").trim()
      && ["lindat", "llm"].includes(String(action.type || "").toLowerCase())
    ))
    : [];
  return actions.length ? {
    ...raw,
    auto_apply: raw.auto_apply !== false,
    actions,
  } : null;
}

export function clearAppliedQueryTransform({ refreshButton = true } = {}) {
  appState.appliedQueryTransform = null;
  appState.queryTransformSelectedActionId = null;
  appState.queryTransformApplyEnabled = null;
  // Forces renderQueryTransformSection() to rebuild the rows from scratch.
  appState.queryTransformRowsQuestion = null;
  if (refreshButton) {
    renderQueryTransformSection();
  }
}

function queryTransformRunLabel(action) {
  return String(action.type).toLowerCase() === "lindat" ? "Přeložit" : "Upravit pomocí LLM";
}

function buildQueryTransformRowsDom(config) {
  if (!queryTransformRowsEl) {
    return;
  }
  queryTransformRowsEl.innerHTML = config.actions
    .map((action) => {
      const actionId = String(action.id);
      const state = queryTransformRowState[actionId] || {};
      const isLlm = String(action.type).toLowerCase() === "llm";
      const hasInstructionField = isLlm && String(action.prompt_template || "").includes("{instruction}");
      const collapsed = Boolean(state.collapsed);
      const hasResult = Boolean(String(state.result || "").trim());
      return `
        <div class="query-transform-row${collapsed ? " is-collapsed" : ""}" data-action-row="${escapeHtml(actionId)}">
          <div class="query-transform-row-header">
            <button
              class="query-transform-row-select"
              type="button"
              data-role="select"
              title="Vybrat tuto transformaci"
              aria-label="Vybrat tuto úpravu"
            ><span class="query-transform-row-select-dot" aria-hidden="true"></span></button>
            <button class="query-transform-row-toggle" type="button" data-role="toggle" aria-expanded="${collapsed ? "false" : "true"}" title="Sbalit / rozbalit">
              <strong>${escapeHtml(queryTransformActionLabel(action))}</strong>
              <span class="query-transform-row-chevron" aria-hidden="true">▾</span>
            </button>
          </div>
          <div class="query-transform-row-body" data-role="body" ${collapsed ? "hidden" : ""}>
            <p class="field-note query-transform-row-description">${escapeHtml(action.description)}</p>
            ${hasInstructionField ? `
              <label class="field">
                <span>Instrukce pro LLM</span>
                <textarea data-role="instruction" rows="2" placeholder="Např. Přelož dotaz do angličtiny.">${escapeHtml(state.instruction || "")}</textarea>
              </label>
            ` : ""}
            <div class="query-transform-row-controls">
              <button class="secondary" type="button" data-role="run">${escapeHtml(queryTransformRunLabel(action))}</button>
              <p class="field-note query-transform-row-status" data-role="status" role="status" aria-live="polite"></p>
            </div>
            <label class="field" data-role="result-field" ${hasResult ? "" : "hidden"}>
              <span>Upravený dotaz</span>
              <textarea data-role="result" rows="2">${escapeHtml(state.result || "")}</textarea>
            </label>
            <label class="field inline-field" title="Ve výchozím nastavení se upravený dotaz používá pouze k vyhledání podkladů v databázi. Model generující odpověď dostane původní dotaz.">
              <input type="checkbox" data-role="use-for-answer" ${state.useForAnswer ? "checked" : ""} />
              <span>Použít i pro generování odpovědi (nejen pro vyhledání v databázi)</span>
            </label>
          </div>
        </div>`;
    })
    .join("");
  updateQueryTransformRowSelectionUi();
}

export function updateQueryTransformRowSelectionUi() {
  queryTransformRowsEl?.querySelectorAll("[data-action-row]").forEach((row) => {
    const actionId = row.dataset.actionRow;
    const isSelected = actionId === appState.queryTransformSelectedActionId;
    row.classList.toggle("is-selected", isSelected);
    const selectButton = row.querySelector('[data-role="select"]');
    if (selectButton) {
      const title = isSelected ? "Vybraná transformace" : "Vybrat tuto transformaci";
      selectButton.title = title;
      selectButton.setAttribute("aria-label", title);
    }
  });
}

function findQueryTransformRow(actionId) {
  return [...(queryTransformRowsEl?.querySelectorAll("[data-action-row]") || [])].find(
    (row) => row.dataset.actionRow === actionId,
  ) || null;
}

function setRowCollapsed(actionId, collapsed) {
  const state = queryTransformRowState[actionId];
  if (state) {
    state.collapsed = collapsed;
  }
  const row = findQueryTransformRow(actionId);
  if (!row) {
    return;
  }
  row.classList.toggle("is-collapsed", collapsed);
  const body = row.querySelector('[data-role="body"]');
  if (body) {
    body.hidden = collapsed;
  }
  const toggle = row.querySelector('[data-role="toggle"]');
  if (toggle) {
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }
}

// Selecting a transform collapses the others down to just their header, so
// the user isn't juggling several open result boxes at once; each stays
// reachable by expanding it again (and re-running it re-selects it).
export function collapseOtherRows(selectedActionId) {
  Object.keys(queryTransformRowState).forEach((id) => {
    setRowCollapsed(id, id !== selectedActionId);
  });
}

function syncAppliedQueryTransformFromRow(actionId) {
  const state = queryTransformRowState[actionId];
  if (!state) {
    return;
  }
  const retrievalQuery = String(state.result || "").trim();
  if (!retrievalQuery) {
    if (appState.queryTransformSelectedActionId === actionId) {
      appState.queryTransformSelectedActionId = null;
      appState.appliedQueryTransform = null;
      updateQueryTransformRowSelectionUi();
      renderQueryTransformSection();
    }
    return;
  }
  appState.appliedQueryTransform = {
    originalQuestion: question.value,
    retrievalQuery,
    useForAnswer: Boolean(state.useForAnswer),
    actionId,
  };
  renderQueryTransformSection();
}

// Shared by a live run (executeQueryTransformRow) and restoring a history entry
// (applyHistoryEntryToForm): pushes a resolved result into both the row's state
// and its DOM so the two paths render identically.
export function applyQueryTransformRowResult(actionId, resultText, useForAnswer) {
  const state = queryTransformRowState[actionId];
  if (!state) {
    return;
  }
  state.result = resultText;
  if (useForAnswer !== undefined) {
    state.useForAnswer = Boolean(useForAnswer);
  }
  const row = findQueryTransformRow(actionId);
  const resultField = row?.querySelector('[data-role="result"]');
  const resultFieldWrap = row?.querySelector('[data-role="result-field"]');
  const selectButton = row?.querySelector('[data-role="select"]');
  const useForAnswerCheckbox = row?.querySelector('[data-role="use-for-answer"]');
  if (resultField) {
    resultField.value = resultText;
  }
  if (resultFieldWrap) {
    resultFieldWrap.hidden = false;
  }
  if (selectButton) {
    selectButton.disabled = false;
  }
  if (useForAnswer !== undefined && useForAnswerCheckbox) {
    useForAnswerCheckbox.checked = state.useForAnswer;
  }
}

export function setQueryTransformSectionBusy(busy) {
  queryTransformRowsEl?.querySelectorAll('[data-role="run"]').forEach((button) => {
    button.disabled = busy;
  });
}

async function executeQueryTransformRow(
  action,
  { signal = null, propagateError = false, manageBusy = true, turnId = null } = {},
) {
  const actionId = String(action.id);
  const state = queryTransformRowState[actionId];
  if (!state) {
    throw new Error("Vybraná transformace není dostupná.");
  }
  const row = findQueryTransformRow(actionId);
  const statusEl = row?.querySelector('[data-role="status"]');
  const actionType = String(action.type || "").toLowerCase();
  const instruction = actionType === "llm" ? String(state.instruction || "").trim() : null;
  if (manageBusy) {
    setQueryTransformSectionBusy(true);
  }
  if (statusEl) {
    statusEl.textContent = actionType === "lindat" ? "Překládám dotaz..." : "Upravuji dotaz pomocí LLM...";
    statusEl.classList.remove("error");
  }
  const effectiveTurnId = turnId || newAnalyticsId();
  try {
    const transformStarted = performance.now();
    const activePrompt = activePromptPresetMetadata();
    const response = await fetch("query-transform", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      analyticsTurnId: effectiveTurnId,
      body: JSON.stringify({
        question: question.value,
        wp_id: appState.activeWpId,
        prompt_preset_id: activePrompt.id,
        action_id: action.id,
        // Local browser personas do not exist on the server, so include their
        // resolved action definition as well as its stable id.
        action,
        instruction,
        model: selectedModelValue(),
        llm_provider: llmProvider.value,
        llm_base_url: nullableString(selectedProviderBaseUrl()),
        llm_api_key: nullableString(selectedProviderApiKey()),
        admin_password: appState.llmModelsUnlocked ? nullableString(llmUnlockPassword.value) : null,
      }),
    });
    const data = await safeJson(response);
    if (!response.ok) {
      throw new Error(data.detail || `Dotaz se nepodařilo upravit (HTTP ${response.status}).`);
    }
    applyQueryTransformRowResult(actionId, String(data.transformed_query || ""));
    state.durationMs = Math.max(0, Math.round(performance.now() - transformStarted));
    state.turnId = effectiveTurnId;
    appState.queryTransformSelectedActionId = actionId;
    appState.queryTransformApplyEnabled = true;
    if (queryTransformApplyToggle) {
      queryTransformApplyToggle.checked = true;
    }
    syncAppliedQueryTransformFromRow(actionId);
    updateQueryTransformRowSelectionUi();
    collapseOtherRows(actionId);
    if (statusEl) {
      statusEl.textContent = "Upravený dotaz je připravený. Můžeš ho ještě ručně změnit.";
    }
  } catch (error) {
    if (statusEl) {
      statusEl.textContent = error.name === "AbortError"
        ? "Úprava dotazu byla zrušena."
        : (error.message || "Dotaz se nepodařilo upravit.");
      statusEl.classList.toggle("error", error.name !== "AbortError");
    }
    if (propagateError) {
      throw error;
    }
  } finally {
    if (manageBusy) {
      setQueryTransformSectionBusy(false);
    }
  }
}

export function renderQueryTransformSection() {
  if (!queryTransformSection) {
    return;
  }
  const config = resolvedQueryTransformConfig();
  queryTransformSection.hidden = !config;
  if (!config) {
    refreshAppliedQueryTransformNote(false);
    return;
  }
  const questionChanged = appState.queryTransformRowsQuestion !== question.value;
  const actionIds = config.actions.map((action) => String(action.id));
  const idsChanged = actionIds.length !== Object.keys(queryTransformRowState).length
    || actionIds.some((id) => !queryTransformRowState[id]);
  if (questionChanged || idsChanged) {
    const initialActionId = actionIds.includes(String(config.default_action || ""))
      ? String(config.default_action)
      : actionIds[0];
    queryTransformRowState = {};
    config.actions.forEach((action) => {
      queryTransformRowState[action.id] = {
        result: "",
        useForAnswer: Boolean(action.use_transformed_for_answer),
        instruction: "",
        collapsed: String(action.id) !== initialActionId,
      };
    });
    appState.queryTransformRowsQuestion = question.value;
    appState.queryTransformSelectedActionId = initialActionId;
    appState.queryTransformApplyEnabled = config.auto_apply;
    buildQueryTransformRowsDom(config);
  }
  if (queryTransformApplyToggle) {
    queryTransformApplyToggle.checked = appState.queryTransformApplyEnabled !== false;
  }
  queryTransformSection.classList.toggle("is-disabled", appState.queryTransformApplyEnabled === false);
  const hasAppliedQuery = Boolean(
    appState.appliedQueryTransform
    && appState.appliedQueryTransform.originalQuestion === question.value
    && appState.appliedQueryTransform.retrievalQuery,
  );
  queryTransformSection.classList.toggle("is-applied", hasAppliedQuery);
  refreshAppliedQueryTransformNote(hasAppliedQuery);
}

function refreshAppliedQueryTransformNote(hasAppliedQuery) {
  if (!appliedQueryTransformNote) {
    return;
  }
  if (!hasAppliedQuery) {
    appliedQueryTransformNote.hidden = true;
    appliedQueryTransformNote.textContent = "";
    return;
  }
  const usage = appState.appliedQueryTransform.useForAnswer
    ? "použije se i pro generování odpovědi"
    : "použije se jen pro vyhledávání zdrojů";
  appliedQueryTransformNote.textContent = `Upravený dotaz: „${appState.appliedQueryTransform.retrievalQuery}“ — ${usage}.`;
  appliedQueryTransformNote.hidden = false;
}

export function activeQueryTransformPayload({ includeAnswerFlag = true } = {}) {
  if (
    appState.queryTransformApplyEnabled === false
    || !appState.appliedQueryTransform
    || appState.appliedQueryTransform.originalQuestion !== question.value
    || !String(appState.appliedQueryTransform.retrievalQuery || "").trim()
  ) {
    return {};
  }
  const payload = {
    retrieval_query: appState.appliedQueryTransform.retrievalQuery.trim(),
    query_transform_ms: queryTransformRowState[appState.appliedQueryTransform.actionId]?.durationMs ?? null,
    query_transform_kind: resolvedQueryTransformConfig()?.actions
      ?.find((action) => String(action.id) === String(appState.appliedQueryTransform.actionId))?.type === "llm"
      ? "llm"
      : "other",
  };
  if (includeAnswerFlag) {
    payload.use_retrieval_query_for_answer = Boolean(appState.appliedQueryTransform.useForAnswer);
  }
  return payload;
}

// Not sent to the server (it has no use for it) — only recorded in history so
// that reloading the entry can re-select the exact row that produced it.
export function activeQueryTransformActionId() {
  if (
    appState.queryTransformApplyEnabled === false
    || !appState.appliedQueryTransform
    || appState.appliedQueryTransform.originalQuestion !== question.value
    || !String(appState.appliedQueryTransform.retrievalQuery || "").trim()
  ) {
    return null;
  }
  return appState.appliedQueryTransform.actionId || null;
}

export function activeQueryTransformTurnId() {
  const actionId = activeQueryTransformActionId();
  return actionId ? queryTransformRowState[actionId]?.turnId || null : null;
}

function pendingAutomaticQueryTransform() {
  const config = resolvedQueryTransformConfig();
  if (!config || appState.queryTransformApplyEnabled === false) {
    return null;
  }
  const action = config.actions.find(
    (item) => String(item.id) === appState.queryTransformSelectedActionId,
  );
  if (!action) {
    return null;
  }
  const state = queryTransformRowState[String(action.id)];
  const hasCurrentResult = Boolean(
    state
    && String(state.result || "").trim()
    && appState.appliedQueryTransform
    && appState.appliedQueryTransform.originalQuestion === question.value
    && appState.appliedQueryTransform.actionId === String(action.id),
  );
  if (hasCurrentResult) {
    return null;
  }
  // Without sources ("Bez zdrojů" or 0 documents) a search-only transform
  // changes nothing, and the answer-cache key leaves its query out anyway.
  const useForAnswer = state ? state.useForAnswer : action.use_transformed_for_answer;
  return queryTransformNeeded({ retrievalEnabled: currentRetrievalEnabled(), useForAnswer }) ? action : null;
}

export async function prepareAutomaticQueryTransform(signal, turnId) {
  const action = pendingAutomaticQueryTransform();
  if (!action) {
    return;
  }
  statusEl.className = "status";
  statusEl.textContent = "Upravuji dotaz před vyhledáváním...";
  await executeQueryTransformRow(action, {
    signal,
    propagateError: true,
    manageBusy: false,
    turnId,
  });
}

function queryTransformActionLabel(action) {
  if (action.label) {
    return String(action.label);
  }
  if (String(action.type).toLowerCase() === "lindat") {
    const source = String(action.source_language || "").toUpperCase();
    const target = String(action.target_language || "").toUpperCase();
    return source && target ? `Přeložit ${source} → ${target}` : "Přeložit";
  }
  return "Upravit pomocí LLM";
}

export function initQueryTransform() {
  queryTransformRowsEl?.addEventListener("click", (event) => {
    const selectButton = event.target.closest('[data-role="select"]');
    if (selectButton) {
      const row = selectButton.closest("[data-action-row]");
      const actionId = row?.dataset.actionRow;
      const state = actionId ? queryTransformRowState[actionId] : null;
      if (state) {
        appState.queryTransformSelectedActionId = actionId;
        appState.appliedQueryTransform = null;
        if (String(state.result || "").trim()) {
          syncAppliedQueryTransformFromRow(actionId);
        }
        updateQueryTransformRowSelectionUi();
        collapseOtherRows(actionId);
      }
      return;
    }
    const toggleButton = event.target.closest('[data-role="toggle"]');
    if (toggleButton) {
      const row = toggleButton.closest("[data-action-row]");
      const actionId = row?.dataset.actionRow;
      const state = actionId ? queryTransformRowState[actionId] : null;
      if (state) {
        setRowCollapsed(actionId, !state.collapsed);
      }
      return;
    }
    const runButton = event.target.closest('[data-role="run"]');
    if (!runButton) {
      return;
    }
    const row = runButton.closest("[data-action-row]");
    const actionId = row?.dataset.actionRow;
    const config = resolvedQueryTransformConfig();
    const action = config?.actions.find((item) => String(item.id) === actionId);
    if (action) {
      executeQueryTransformRow(action);
    }
  });

  queryTransformApplyToggle?.addEventListener("change", () => {
    appState.queryTransformApplyEnabled = queryTransformApplyToggle.checked;
    if (!appState.queryTransformApplyEnabled) {
      appState.appliedQueryTransform = null;
    } else if (appState.queryTransformSelectedActionId) {
      syncAppliedQueryTransformFromRow(appState.queryTransformSelectedActionId);
    }
    renderQueryTransformSection();
  });

  queryTransformRowsEl?.addEventListener("input", (event) => {
    const row = event.target.closest("[data-action-row]");
    const actionId = row?.dataset.actionRow;
    const state = actionId ? queryTransformRowState[actionId] : null;
    if (!state) {
      return;
    }
    if (event.target.dataset.role === "result") {
      state.result = event.target.value;
      if (appState.queryTransformSelectedActionId === actionId) {
        syncAppliedQueryTransformFromRow(actionId);
      }
    } else if (event.target.dataset.role === "instruction") {
      state.instruction = event.target.value;
    }
  });

  queryTransformRowsEl?.addEventListener("change", (event) => {
    if (event.target.dataset.role !== "use-for-answer") {
      return;
    }
    const row = event.target.closest("[data-action-row]");
    const actionId = row?.dataset.actionRow;
    const state = actionId ? queryTransformRowState[actionId] : null;
    if (!state) {
      return;
    }
    state.useForAnswer = event.target.checked;
    if (appState.queryTransformSelectedActionId === actionId) {
      syncAppliedQueryTransformFromRow(actionId);
    }
  });
}
