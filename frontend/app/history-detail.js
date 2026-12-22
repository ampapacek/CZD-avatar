// One history entry: its detail pane with the settings and documents, and restoring the entry into
// the form.
import { renderMarkdown } from "../markdown-renderer.js";
import { findRetriever } from "../retrieval-options.js";
import { NO_SOURCES_LABEL } from "../source-mode.js";
import {
  completedSourcesView,
  createSourcesView,
  extractOrderedCitationIds,
  layoutSources,
} from "../sources-panel.js";
import { escapeHtml } from "../util.js";
import { renderAnswer, renderBudgetNotes, renderReasoning } from "./answer-view.js";
import { saveHistoryEntriesSafely } from "./browser-storage.js";
import {
  continuationFromStoredEntry,
  continueStoredEntryButton,
  continueStoredEntryInConversation,
} from "./conversation.js";
import {
  customModel,
  historyDetail,
  historyDialog,
  llmProvider,
  model,
  question,
  systemPrompt,
  userPromptTemplate,
  wpSelect,
} from "./dom.js";
import { getHistoryEntries } from "./history-data.js";
import {
  applyHistoryFilters,
  formatHistoryTime,
  renderHistory,
  showHistoryPane,
} from "./history.js";
import { collectionLabel } from "./labels.js";
import {
  applyPlaceholderSelections,
  globalPlaceholderDefs,
  renderPlaceholderControls,
  updatePromptTemplateWarning,
} from "./placeholders.js";
import {
  applyPromptPresetById,
  defaultPromptPresetId,
  getPromptPresetById,
  normalizePromptPresetId,
  promptPresetExists,
  promptPresetNote,
  renderPromptPresets,
} from "./prompt-presets.js";
import {
  CUSTOM_MODEL_VALUE,
  customModelAllowed,
  formatModelUsageLabel,
  loadProviderValues,
  normalizeProviderId,
  persistLlmSettings,
  providerLabelForId,
  rawModelUsageLabel,
  refreshModelOptions,
  syncProviderOptionsToWp,
  updateCustomModelVisibility,
} from "./providers.js";
import {
  applyQueryTransformRowResult,
  collapseOtherRows,
  queryTransformRowState,
  renderQueryTransformSection,
  updateQueryTransformRowSelectionUi,
} from "./query-transform.js";
import { dismissWelcome } from "./questions.js";
import {
  applyRetrievalSettings,
  retrieverDescriptors,
  syncCollectionWithPrompt,
} from "./retrieval-controls.js";
import {
  bindHistorySharePanel,
  bindNoteField,
  refreshLocalSharedEntry,
  renderAnswerShare,
  renderHistorySharePanel,
  renderHistoryShareToggle,
  renderNoteField,
  saveHistoryEntryNote,
} from "./sharing.js";
import {
  chunksToSources,
  completeMainSources,
  renderSourceCards,
  withOmittedChunks,
} from "./source-cards.js";
import { appState } from "./state.js";
import { getWpConfig, resolveWpId } from "./wp-select.js";

export function renderHistoryDetail(entry) {
  if (appState.historyDetailEntry?.id !== entry.id) {
    appState.historySharePanelEntryId = null;
  }
  appState.historyDetailEntry = entry;
  historyDetail.innerHTML = `
    <div class="history-detail-header">
      <div>
        <h3>${escapeHtml(entry.question)}</h3>
        <p>${entry.mode === "retrieve" ? "Pouze vyhledání zdrojů" : "Vygenerovaná odpověď"} · ${formatHistoryTime(entry.createdAt)}${
          entry.shared_id
            ? ` <span class="history-shared-badge">${entry.shared_visibility === "link" ? "Sdíleno jen odkazem" : "Sdíleno všem"}</span>`
            : ""
        }</p>
      </div>
      <div class="history-detail-actions">
        <button id="reuseHistoryButton" type="button">Načíst do formuláře</button>
        ${continueStoredEntryButton(entry)}
        <button id="deleteHistoryEntryButton" type="button" class="history-unshare">Smazat</button>
      </div>
    </div>
    ${renderHistoryQueryTransform(entry)}
    <section class="history-block history-note-block">
      <h4>Poznámka</h4>
      ${renderNoteField(entry.note, entry.note_edited_at, entry.shared_id ? "Poznámka ke sdílené položce…" : "Volitelná poznámka; při sdílení se sdílí s položkou…")}
    </section>
    ${renderHistorySettings(entry)}
    ${renderHistoryAnswer(entry, { share: true })}
    ${renderHistoryDocuments(entry, { share: true })}
  `;

  bindHistorySharePanel(entry);
  bindNoteField(historyDetail.querySelector(".history-note-block"), (note) => saveHistoryEntryNote(entry.id, note));

  historyDetail.querySelector("#reuseHistoryButton")?.addEventListener("click", () => {
    applyHistoryEntryToForm(entry);
    historyDialog.close();
  });
  historyDetail
    .querySelector("#continueHistoryButton")
    ?.addEventListener("click", () => continueStoredEntryInConversation(entry));

  historyDetail.querySelector("#deleteHistoryEntryButton")?.addEventListener("click", () => {
    const warning = entry.shared_id ? "\n\nSdílená položka zůstane sdílená, dokud nezrušíš sdílení." : "";
    if (!window.confirm(`Smazat tuto položku z historie?${warning}`)) {
      return;
    }
    const remainingHistory = getHistoryEntries().filter((item) => item.id !== entry.id);
    const { filtered } = applyHistoryFilters(getHistoryEntries());
    const index = filtered.findIndex((item) => item.id === entry.id);
    saveHistoryEntriesSafely(remainingHistory);
    const next = filtered[index + 1] || filtered[index - 1];
    appState.selectedHistoryId = next ? next.id : null;
    renderHistory();
    showHistoryPane("list");
  });

  mountHistoryDetailSources(entry);
  refreshLocalSharedEntry(entry);
}

export function renderHistoryQueryTransform(entry) {
  const originalQuestion = String(entry.original_question || entry.question || "").trim();
  const retrievalQuery = String(entry.retrieval_query || entry.settings?.retrieval_query || "").trim();
  if (!retrievalQuery || retrievalQuery === originalQuestion) {
    return "";
  }
  const usedForAnswer = Boolean(
    entry.use_retrieval_query_for_answer ?? entry.settings?.use_retrieval_query_for_answer,
  );
  return `
    <section class="history-block">
      <h4>Upravený dotaz pro vyhledávání</h4>
      <p class="history-question">${escapeHtml(retrievalQuery)}</p>
      <p class="field-note">${
        usedForAnswer
          ? "Upravený dotaz byl použit také pro generování odpovědi."
          : "Pro generování odpovědi byl použit původní dotaz."
      }</p>
    </section>
  `;
}

// "Použitá nastavení" starts collapsed so the answer sits higher; once opened
// it stays open for the next entries (and across re-renders) until closed.
let historySettingsOpen = false;

// Shared between local (renderHistoryDetail) and server (renderSharedHistoryDetail)
// detail panes, which order them differently: the answer, the "Použitá
// nastavení" section with the Feature-2 verbatim prompt toggle, and the sources
// placeholder (#historySources, filled by mountHistoryDetailSources after
// innerHTML is set). `share` adds the Sdílet toggle and its panel (local
// entries only): beside the copy buttons, or atop the documents when there is
// no answer to copy.
function historyEntrySources(entry) {
  const chunks = entry.retrieved_chunks || [];
  return (entry.sources && entry.sources.length ? entry.sources : chunksToSources(chunks)) || [];
}

export function renderHistoryAnswer(entry, { share = false } = {}) {
  if (!entry.answer) {
    return "";
  }
  const sources = historyEntrySources(entry);
  return `
    <section class="history-block">
      <h4>Odpověď</h4>
      <div class="answer-actions">
        <button type="button" class="ghost-button" data-copy-scope="history">Kopírovat odpověď</button>
        ${sources.length ? `<button type="button" class="ghost-button" data-copy-scope="history" data-copy-sources="1">Kopírovat se zdroji</button>` : ""}
        ${share ? renderHistoryShareToggle(entry) : ""}
        <span class="copy-status" role="status" aria-live="polite"></span>
      </div>
      ${share ? renderHistorySharePanel(entry) : ""}
      ${renderStoredReasoning(entry.reasoning)}
      <div class="history-answer">${renderMarkdown(entry.answer, sources, "history-source")}</div>
    </section>
  `;
}

// A stored trace opens collapsed, like a finished live answer's.
function renderStoredReasoning(reasoning) {
  const text = String(reasoning || "").trim();
  if (!text) {
    return "";
  }
  return `<details class="reasoning-panel">
      <summary>Uvažování modelu</summary>
      <pre class="reasoning-text">${escapeHtml(text)}</pre>
    </details>`;
}

function historyCollectionLabel(settings) {
  if (settings?.use_sources === false) {
    return NO_SOURCES_LABEL;
  }
  const retrieval = settings?.retrieval;
  if (retrieval?.collection) {
    return collectionLabel(retrieval.collection);
  }
  // A retriever that is one corpus: the WP collection on it.
  const collection = (appState.appSettings.wps || [])
    .flatMap((wp) => wp.collections || [])
    .find((item) => retrieval?.retriever && item.retriever === retrieval.retriever && !item.collection);
  return collection?.label || retrieval?.retriever || null;
}

// The retriever a saved request searched. One saved before retrievers were
// named has only its collection, which the WP collections know.
export function savedRetrieverId(settings) {
  const retrieval = settings?.retrieval;
  if (retrieval?.retriever) {
    return retrieval.retriever;
  }
  const collection = (appState.appSettings.wps || [])
    .flatMap((wp) => wp.collections || [])
    .find((item) => retrieval?.collection && item.collection === retrieval.collection);
  return collection?.retriever || null;
}

function retrieverLabel(id) {
  return findRetriever(retrieverDescriptors(), id)?.label || id;
}

// The saved retriever options, each under its label when the retriever still
// describes it.
function renderRetrievalOptionSettings(settings) {
  const retrieval = settings?.retrieval || {};
  const retriever = findRetriever(retrieverDescriptors(), savedRetrieverId(settings));
  return Object.entries(retrieval.options || {})
    .map(([name, value]) => {
      const label = retriever?.options?.find((option) => option.name === name)?.label || name;
      return renderSetting(label, typeof value === "boolean" ? (value ? "ano" : "ne") : value);
    })
    .join("");
}

export function renderHistorySettings(entry) {
  const modelId = entry.model_used || entry.settings?.model;
  // Local entries say createdAt, shared ones created_at; both mark when the
  // answer was generated, as opposed to shared_at.
  const generatedAt = entry.createdAt || entry.created_at || "";
  const settingsSummary = [promptPresetLabelFromSettings(entry.settings), formatModelUsageLabel(modelId, entry.upstream_model)]
    .filter((part) => part && part !== "—")
    .join(" · ");
  return `
    <details class="history-settings" data-history-settings ${historySettingsOpen ? "open" : ""}>
      <summary>
        <h4>Použitá nastavení</h4>
        ${settingsSummary ? `<span class="history-settings-summary">${escapeHtml(settingsSummary)}</span>` : ""}
      </summary>
      <div class="history-settings-body">
      <div class="settings-grid">
        ${renderSetting("WP", wpLabelFromSettings(entry.settings))}
        ${renderSetting("Prompt", promptPresetLabelFromSettings(entry.settings))}
        ${renderSetting("Kolekce", historyCollectionLabel(entry.settings))}
        ${renderPromptNoteSetting(entry.settings)}
        ${renderPlaceholderSettings(entry.settings)}
        ${renderSetting("Poskytovatel", entry.settings?.llm_provider)}
        ${renderSetting("Model", formatModelUsageLabel(modelId, entry.upstream_model), rawModelUsageLabel(modelId, entry.upstream_model))}
        ${entry.cache_hit
          ? renderSetting("Doba odpovědi", "z mezipaměti")
          : renderSetting("Doba odpovědi", entry.response_time_seconds ? `${entry.response_time_seconds}s` : null)}
        ${renderSetting("Vygenerováno", generatedAt ? formatHistoryTime(generatedAt) : null)}
        ${entry.shared_at ? renderSetting("Sdíleno", formatHistoryTime(entry.shared_at)) : ""}
      </div>
      <details class="history-technical">
        <summary>Technická nastavení</summary>
        <div class="settings-grid">
          ${renderSetting("Model (přesný název)", rawModelUsageLabel(modelId, entry.upstream_model))}
          ${renderSetting("LLM endpoint", entry.settings?.llm_base_url)}
          ${renderSetting("Pouze zdroje", entry.mode === "retrieve" ? "ano" : "ne")}
          ${renderSetting("Vyhledávání", retrieverLabel(savedRetrieverId(entry.settings)))}
          ${renderSetting("Top-k", entry.settings?.retrieval?.top_k)}
          ${renderSetting("Context window", entry.token_budget?.context_window_tokens || entry.settings?.context_window_tokens)}
          ${renderSetting("Tokenů ve zdrojích", entry.token_budget?.estimated_source_tokens)}
          ${renderRetrievalOptionSettings(entry.settings)}
        </div>
      </details>
      ${renderVerbatimPromptDetails(entry.settings)}
      </div>
    </details>
  `;
}

export function renderHistoryDocuments(entry, { share = false } = {}) {
  return `
    <section class="history-block">
      <h4>Nalezené dokumenty</h4>
      ${
        share && !entry.answer
          ? `<div class="answer-actions">${renderHistoryShareToggle(entry)}</div>${renderHistorySharePanel(entry)}`
          : ""
      }
      <div id="historySources" class="sources history-sources"></div>
    </section>
  `;
}

function renderPromptNoteSetting(settings) {
  const note = promptPresetNoteFromSettings(settings);
  if (!note) {
    return "";
  }
  return `
    <div class="setting-card history-prompt-note">
      <span>Poznámka k promptu</span>
      <strong>${escapeHtml(note)}</strong>
    </div>
  `;
}

export function promptPresetNoteFromSettings(settings) {
  if (Object.prototype.hasOwnProperty.call(settings || {}, "prompt_preset_note")) {
    return String(settings.prompt_preset_note || "").trim();
  }
  return promptPresetNote(getPromptPresetById(promptPresetIdFromSettings(settings)));
}

// Feature 2: collapsed-by-default verbatim system + user prompt. Both come from
// the entry's stored settings payload (system_prompt / user_prompt_template),
// which may be null when the prompt matched the built-in default.
function renderVerbatimPromptDetails(settings) {
  const systemPromptText = String(settings?.system_prompt || "").trim();
  const userPromptText = String(settings?.user_prompt_template || "").trim();
  const blocks = [];
  if (systemPromptText) {
    blocks.push(`<div class="history-verbatim-block"><h5>Systémový prompt</h5><pre>${escapeHtml(systemPromptText)}</pre></div>`);
  }
  if (userPromptText) {
    blocks.push(`<div class="history-verbatim-block"><h5>Šablona uživatelského promptu</h5><pre>${escapeHtml(userPromptText)}</pre></div>`);
  }
  const body = blocks.length
    ? blocks.join("")
    : `<p class="history-verbatim-empty">Přesné znění promptu nebylo uloženo.</p>`;
  return `
    <details class="history-verbatim">
      <summary>Zobrazit přesné znění promptu</summary>
      ${body}
    </details>
  `;
}

// Fills the #historySources placeholder produced by renderHistoryDocuments.
// Budget fields are absent on shared items, so the notes simply render nothing.
export function mountHistoryDetailSources(entry) {
  const chunks = entry.retrieved_chunks || [];
  const omittedChunks = entry.omitted_chunks || [];
  const sources = (entry.sources && entry.sources.length ? entry.sources : chunksToSources(chunks)) || [];
  const historySources = historyDetail.querySelector("#historySources");
  if (!historySources) {
    return;
  }
  const retrievalQuery = entry.retrieval_query || entry.settings?.retrieval_query || entry.question;
  // History replays a finished answer, so it opens directly in the settled
  // state: citation order, uncited collapsed, no streaming notice.
  const orderedCitationIds = extractOrderedCitationIds(entry.answer || "");
  let historyView = completedSourcesView(
    createSourcesView({ canFlip: entry.mode !== "retrieve" }),
    orderedCitationIds,
  );
  const combined = withOmittedChunks(sources, chunks, omittedChunks);
  const renderHistorySources = () => {
    renderSourceCards(
      historySources,
      combined.sources,
      combined.chunks,
      retrievalQuery,
      layoutSources(combined.sources, historyView, {
        orderedCitationIds,
        omittedCitationIds: combined.omittedCitationIds,
      }),
      "history-source",
      (patch) => {
        historyView = { ...historyView, ...patch };
        renderHistorySources();
      },
    );
  };
  renderHistorySources();
  renderBudgetNotes(
    historySources,
    entry.chunk_budget_warnings || [],
    omittedChunks,
    entry.token_budget || null,
    entry.conversation_summary || "",
  );
}

function renderSetting(label, value, title = "") {
  const displayValue = label === "Poskytovatel" ? providerLabelForId(value) : value;
  return `
    <div class="setting-card"${title ? ` title="${escapeHtml(title)}"` : ""}>
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(displayValue ?? "—")}</strong>
    </div>
  `;
}

// Render one setting card per saved placeholder selection, labeled by the def
// (and, for selects, the chosen option's label). Defs come from the entry's saved
// inline `placeholder_defs` overlaid on the current merged globals.
function renderPlaceholderSettings(settings) {
  const selections = settings?.selections && typeof settings.selections === "object" ? settings.selections : {};
  const inline = settings?.placeholder_defs && typeof settings.placeholder_defs === "object" ? settings.placeholder_defs : {};
  const globals = globalPlaceholderDefs();
  return Object.entries(selections)
    .map(([name, value]) => {
      const def = inline[name] || globals[name] || null;
      const label = def?.label || name;
      let display = value;
      if (def?.kind === "select") {
        const option = (Array.isArray(def.options) ? def.options : []).find((item) => item.name === value);
        display = option?.label || value;
      } else if (def?.kind === "text") {
        display = String(value || "").trim() || "žádné";
      }
      return renderSetting(label, display);
    })
    .join("");
}

// History records what an answer actually ran with, so the name stored at the
// time wins: renaming a profile today must not rewrite yesterday's entries.
export function promptPresetLabelFromSettings(settings) {
  const presetId = promptPresetIdFromSettings(settings);
  return settings?.prompt_preset_name || getPromptPresetById(presetId)?.name || presetId;
}

// The conversation chip describes settings that are still editable, so it
// follows the profile's current name rather than the one stored with the thread.
export function currentPromptPresetLabelFromSettings(settings) {
  const presetId = promptPresetIdFromSettings(settings);
  return getPromptPresetById(presetId)?.name || settings?.prompt_preset_name || presetId;
}

function wpLabelFromSettings(settings) {
  const wp = getWpConfig(resolveWpId(settings?.wp_id));
  return wp?.label || settings?.wp_id || "";
}

export function promptPresetIdFromSettings(settings) {
  const savedId = settings?.prompt_preset_id;
  if (promptPresetExists(savedId)) {
    return normalizePromptPresetId(savedId);
  }
  return defaultPromptPresetId(resolveWpId(settings?.wp_id));
}

export function applyHistoryEntryToForm(entry) {
  question.value = entry.question || "";
  // A history restore is another deliberate user choice; pending prepared-
  // question loads must not replace it even if the text happens to match an
  // earlier request snapshot.
  appState.questionEditRevision += 1;
  appState.managedQuestion = null;
  const providerValue = normalizeProviderId(entry.settings?.llm_provider || llmProvider.value || "");
  if (providerValue) {
    loadProviderValues(providerValue, { preferStored: true });
  }
  appState.activeWpId = resolveWpId(entry.settings?.wp_id);
  wpSelect.value = appState.activeWpId;
  syncProviderOptionsToWp(providerValue || undefined);
  applyRetrievalSettings(entry.settings?.retrieval, entry.settings?.use_sources);
  const savedPromptId = promptPresetIdFromSettings(entry.settings || {});
  if (promptPresetExists(savedPromptId)) {
    // Re-selects the prompt and re-renders controls reset to the prompt defaults.
    applyPromptPresetById(savedPromptId);
  } else {
    renderPromptPresets(defaultPromptPresetId());
  }
  // Re-apply any saved prompt-text overrides, which can change the active tokens,
  // then re-render controls before restoring the saved selection values.
  systemPrompt.value = entry.settings?.system_prompt || systemPrompt.value;
  userPromptTemplate.value = entry.settings?.user_prompt_template || userPromptTemplate.value;
  renderPlaceholderControls();
  applyPlaceholderSelections(entry.settings?.selections);
  updatePromptTemplateWarning();
  refreshModelOptions(appState.appSettings);
  const modelValue = entry.settings?.model || "";
  const unlocked = customModelAllowed();
  if (modelValue && Array.from(model.options).some((option) => option.value === modelValue)) {
    model.value = modelValue;
  } else if (unlocked && modelValue) {
    customModel.value = modelValue;
    model.value = CUSTOM_MODEL_VALUE;
  } else if (model.options.length > 0) {
    model.value = model.options[0].value;
  }
  updateCustomModelVisibility(unlocked);
  persistLlmSettings();
  syncCollectionWithPrompt();
  const restoredRetrievalQuery = String(
    entry.retrieval_query || entry.settings?.retrieval_query || "",
  ).trim();
  const restoredActionId = String(
    entry.query_transform_action_id || entry.settings?.query_transform_action_id || "",
  ).trim();
  // Force the inline rows to rebuild fresh for the restored question; the row
  // matching restoredActionId (if the action still exists) is re-populated
  // below, once renderQueryTransformSection() has rebuilt fresh row state.
  appState.queryTransformSelectedActionId = null;
  appState.queryTransformRowsQuestion = null;
  if (restoredRetrievalQuery && restoredRetrievalQuery !== question.value.trim()) {
    appState.appliedQueryTransform = {
      originalQuestion: question.value,
      retrievalQuery: restoredRetrievalQuery,
      useForAnswer: Boolean(
        entry.use_retrieval_query_for_answer ?? entry.settings?.use_retrieval_query_for_answer,
      ),
      actionId: restoredActionId || null,
    };
  } else {
    appState.appliedQueryTransform = null;
  }
  renderQueryTransformSection();
  if (appState.appliedQueryTransform) {
    // A history item with an explicit retrieval query should restore that
    // query even when the profile's current automatic default is disabled.
    appState.queryTransformApplyEnabled = true;
    renderQueryTransformSection();
  }
  // Older entries have no recorded action id, and a preset may have since
  // dropped/renamed the action that produced this result — in both cases
  // queryTransformRowState won't have a matching row, and we fall back to
  // just showing the applied-transform note above the (unselected) rows.
  if (appState.appliedQueryTransform?.actionId && queryTransformRowState[appState.appliedQueryTransform.actionId]) {
    applyQueryTransformRowResult(
      appState.appliedQueryTransform.actionId,
      appState.appliedQueryTransform.retrievalQuery,
      appState.appliedQueryTransform.useForAnswer,
    );
    appState.queryTransformSelectedActionId = appState.appliedQueryTransform.actionId;
    updateQueryTransformRowSelectionUi();
    collapseOtherRows(appState.appliedQueryTransform.actionId);
  }
  restoreAnswerFromHistoryEntry(entry);
  question.focus();
}

// Feature 1: render a stored entry's answer + sources back into the MAIN answer
// and source panels (the same ones live chat drives), so a past answer can be
// reviewed full-screen. Graceful for older / retrieve-only entries with missing
// fields. Works for both local entries and shared items (same shape).
function restoreAnswerFromHistoryEntry(entry) {
  dismissWelcome();
  const restoredChunks = entry.retrieved_chunks || [];
  const restoredSources = (entry.sources && entry.sources.length ? entry.sources : chunksToSources(restoredChunks)) || [];
  appState.streamedAnswerText = entry.answer || "";
  appState.currentAnswerSources = restoredSources;
  appState.currentRetrievedChunks = restoredChunks;
  appState.currentRetrievalQuery = entry.retrieval_query || entry.settings?.retrieval_query || entry.question || "";
  appState.currentOmittedChunks = entry.omitted_chunks || [];
  appState.currentBudgetWarnings = entry.chunk_budget_warnings || [];
  appState.currentTokenBudget = entry.token_budget || null;
  appState.currentConversationSummary = entry.conversation_summary || "";
  appState.currentReasoning = entry.reasoning || "";
  // A restored answer continues like a live one. Its sources lack snippet text,
  // which the thread does not miss: earlier turns reach the model as question
  // and answer only.
  appState.currentAnswerContinuation = continuationFromStoredEntry(entry);
  // A local entry, or a shared item this browser shared, can be shared from the
  // main page as well; anyone else's shared item cannot.
  appState.currentAnswerHistoryId =
    getHistoryEntries().find((item) => item.id === entry.id || (item.shared_id && item.shared_id === entry.id))?.id ?? null;
  appState.answerSharePanelOpen = false;
  renderAnswerShare();
  renderReasoning(appState.currentReasoning);
  // Stored entries have no baseline / rescore comparison to show.
  appState.currentBaselineChunks = [];
  appState.currentMsearchRescoreUsed = false;
  renderAnswer(appState.streamedAnswerText);
  // A stored answer is final, so the panel opens in the settled state rather
  // than replaying the streaming notice.
  appState.mainSourcesView = createSourcesView({ canFlip: entry.mode !== "retrieve" });
  // renderSources internally re-applies renderBudgetNotes from the current* state
  // vars set above, mirroring the live flow.
  completeMainSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
}

export function initHistoryDetail() {
  historyDetail?.addEventListener(
    "toggle",
    (event) => {
      if (event.target.matches?.("[data-history-settings]")) {
        historySettingsOpen = event.target.open;
      }
    },
    true,
  );
}
