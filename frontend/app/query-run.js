// A question asked on the main page: building the request payloads, running the query with its
// stream, regenerating and cancelling, and the composer's submit shortcut.
import { cachedAnswerStatus, isCachedAnswer } from "../answer-cache.js";
import { abandonedSourcesView, createSourcesView } from "../sources-panel.js";
import { nullableString, shortenText } from "../util.js";
import { newAnalyticsId } from "./analytics.js";
import {
  collapseReasoning,
  renderAnswer,
  renderReasoning,
  updateAnswerActions,
} from "./answer-view.js";
import { captureSettingsSnapshot } from "./conversation-settings-sync.js";
import {
  baselineSourcesEl,
  form,
  llmProvider,
  llmUnlockPassword,
  model,
  question,
  questionStatus,
  reasoningEffort,
  retrieveButton,
  sourcesEl,
  statusEl,
  submitButton,
  systemPrompt,
  userPromptTemplate,
} from "./dom.js";
import { sanitizeHistorySettings, saveHistoryEntry } from "./history-data.js";
import { chatRequest, streamRetrieveWithHandlers } from "./llm-client.js";
import { effectivePlaceholderDefsForRequest, placeholderSelections } from "./placeholders.js";
import { activePromptPresetMetadata } from "./prompt-presets.js";
import {
  formatModelUsageLabel,
  rawModelUsageLabel,
  selectedModelValue,
  selectedProviderApiKey,
  selectedProviderBaseUrl,
} from "./providers.js";
import {
  activeQueryTransformActionId,
  activeQueryTransformPayload,
  activeQueryTransformTurnId,
  prepareAutomaticQueryTransform,
  setQueryTransformSectionBusy,
} from "./query-transform.js";
import { dismissWelcome } from "./questions.js";
import {
  formatTimingLabel,
  onRerankProgressUpdate,
  stopRerankCountdown,
} from "./request-status.js";
import {
  currentRetrievalEnabled,
  currentRetrievalOptionValues,
  currentRetrievalPayload,
  currentUsesSources,
} from "./retrieval-controls.js";
import { renderAnswerShare } from "./sharing.js";
import {
  chunksToSources,
  completeMainSources,
  renderBaselineComparison,
  renderSources,
  updateMainSourcesPanel,
} from "./source-cards.js";
import { appState } from "./state.js";
import { currentTokenBudgetSettings } from "./token-budget-fields.js";

const cancelButton = document.querySelector("#cancelButton");
const loadingIndicator = document.querySelector("#loadingIndicator");

function runQueryStatusText(retrieveOnlyMode) {
  if (retrieveOnlyMode) {
    return "Vyhledávám zdroje...";
  }
  return currentRetrievalEnabled() ? "Vyhledávám zdroje a generuji odpověď..." : "Generuji odpověď...";
}

// Shared by the "Odpovědět" form submit (full answer) and the "Pouze vyhledat
// zdroje" button (retrieval only). `retrieveOnlyMode` picks the branch.
// `bypassCache`: "Vygenerovat znovu" after an answer from the answer cache.
async function runQuery(retrieveOnlyMode, { bypassCache = false } = {}) {
  // A second submit (Ctrl+Enter bypasses the disabled button) must not start a
  // second stream while one is running.
  if (appState.activeQueryController) {
    return;
  }
  // Whitespace only is no question; the textarea's `required` accepts it.
  if (!question.value.trim()) {
    question.focus();
    return;
  }
  const controller = new AbortController();
  // The question as asked now: the box can be edited while the answer streams.
  const askedQuestion = question.value.trim();
  const turnId = activeQueryTransformTurnId() || newAnalyticsId();
  appState.activeQueryController = controller;
  submitButton.disabled = true;
  retrieveButton.disabled = true;
  setQueryTransformSectionBusy(true);
  cancelButton.hidden = false;
  cancelButton.disabled = false;
  dismissWelcome();
  questionStatus.hidden = true;
  statusEl.hidden = false;
  statusEl.className = "status";
  statusEl.textContent = runQueryStatusText(retrieveOnlyMode);
  appState.streamedAnswerText = "";
  appState.currentAnswerSources = [];
  appState.currentRetrievedChunks = [];
  appState.currentRetrievalQuery = askedQuestion;
  appState.currentAnswerQuestion = "";
  appState.currentOmittedChunks = [];
  appState.currentBaselineChunks = [];
  appState.baselineVisible = false;
  // mSearch's own rescoring reorders the sources; the panel says so.
  appState.currentMsearchRescoreUsed = currentRetrievalOptionValues().rescore === true;
  appState.currentBudgetWarnings = [];
  appState.currentTokenBudget = null;
  appState.currentConversationSummary = "";
  appState.currentReasoning = "";
  appState.currentAnswerContinuation = null;
  appState.currentAnswerHistoryId = null;
  appState.answerSharePanelOpen = false;
  renderAnswerShare();
  // The settings as they are right now are the ones this answer is produced
  // with; the controls may have moved on by the time it is continued.
  const settingsSnapshot = captureSettingsSnapshot();
  renderReasoning("");
  // `Pouze vyhledat zdroje` produces no answer, so there is nothing to reorder by.
  appState.mainSourcesView = createSourcesView({ canFlip: !retrieveOnlyMode });
  appState.activeCitation = null;
  renderAnswer("");
  sourcesEl.innerHTML = "";
  baselineSourcesEl.innerHTML = "";
  appState.mainSourcesCollapsed = false;
  updateMainSourcesPanel(null);
  renderBaselineComparison();
  stopRerankCountdown();
  loadingIndicator.hidden = false;
  const promptNoteSnapshot = activePromptPresetMetadata().note;

  try {
    await prepareAutomaticQueryTransform(controller.signal, turnId);
    statusEl.textContent = runQueryStatusText(retrieveOnlyMode);
    if (retrieveOnlyMode) {
      const payload = buildRetrievePayload({ question: askedQuestion });
      appState.currentRetrievalQuery = payload.retrieval_query || payload.question;
      const data = await streamRetrieveWithHandlers(payload, {
        onPreliminarySources(prelimData) {
          appState.currentRetrievalQuery = prelimData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentRetrievedChunks = prelimData.retrieved_chunks || [];
          appState.currentBaselineChunks = [];
          appState.currentAnswerSources = prelimData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${appState.currentRetrievedChunks.length} dokumentů, přeřazuji (re-ranking)...`;
        },
        onRerankProgress(progress) {
          statusEl.textContent = "Přeřazuji (re-ranking)...";
          onRerankProgressUpdate(progress);
        },
        onSources(sourceData) {
          appState.currentRetrievalQuery = sourceData.retrieval_query || appState.currentRetrievalQuery;
          stopRerankCountdown();
          appState.currentRetrievedChunks = sourceData.retrieved_chunks || [];
          appState.currentBaselineChunks = sourceData.baseline_chunks || [];
          appState.currentAnswerSources = sourceData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${appState.currentRetrievedChunks.length} chunků.`;
        },
      }, { signal: controller.signal, turnId });
      renderAnswer("Zobrazuji pouze nalezené dokumenty. Generování odpovědi bylo vypnuté.");
      statusEl.textContent = `Nalezeno ${data.retrieved_chunks.length} chunků.`;
      appState.currentRetrievedChunks = data.retrieved_chunks || appState.currentRetrievedChunks;
      appState.currentRetrievalQuery = data.retrieval_query || appState.currentRetrievalQuery;
      appState.currentBaselineChunks = data.baseline_chunks || [];
      appState.currentAnswerSources = data.sources || chunksToSources(appState.currentRetrievedChunks);
      completeMainSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
      appState.currentAnswerHistoryId = saveHistoryEntry({
        question: askedQuestion,
        mode: "retrieve",
        answer: "Zobrazuji pouze nalezené dokumenty. Generování odpovědi bylo vypnuté.",
        sourceCount: appState.currentRetrievedChunks.length,
        settings: { ...payload, prompt_preset_note: promptNoteSnapshot },
        query_transform_action_id: activeQueryTransformActionId(),
        retrieved_chunks: appState.currentRetrievedChunks,
        sources: appState.currentAnswerSources,
      });
      renderAnswerShare();
    } else {
      const payload = buildRequestPayload({ question: askedQuestion });
      appState.currentRetrievalQuery = payload.retrieval_query || payload.question;
      // Record the verbatim prompt actually used so history/sharing can always
      // show it. The payload sends null when the prompt equals the built-in
      // default (the server fills it in), so read the resolved text directly.
      const promptsUsed = {
        prompt_preset_note: promptNoteSnapshot,
        system_prompt: systemPrompt.value,
        user_prompt_template: userPromptTemplate.value,
      };
      const data = await chatRequest(bypassCache ? { ...payload, bypass_cache: true } : payload, {
        onPreliminarySources(prelimData) {
          appState.currentRetrievalQuery = prelimData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentAnswerQuestion = prelimData.answer_question || appState.currentAnswerQuestion;
          // First-stage hits shown while the cross-encoder runs; replaced by the
          // reranked order once the "sources" event arrives.
          appState.currentRetrievedChunks = prelimData.retrieved_chunks || [];
          appState.currentBaselineChunks = [];
          appState.currentAnswerSources = prelimData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, "");
          statusEl.textContent = `Nalezeno ${appState.currentRetrievedChunks.length} dokumentů, přeřazuji (re-ranking)...`;
        },
        onRerankProgress(progress) {
          statusEl.textContent = "Přeřazuji (re-ranking)...";
          onRerankProgressUpdate(progress);
        },
        onSources(sourceData) {
          appState.currentRetrievalQuery = sourceData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentAnswerQuestion = sourceData.answer_question || appState.currentAnswerQuestion;
          stopRerankCountdown();
          appState.currentRetrievedChunks = sourceData.retrieved_chunks || [];
          appState.currentBaselineChunks = sourceData.baseline_chunks || [];
          appState.currentOmittedChunks = sourceData.omitted_chunks || [];
          appState.currentBudgetWarnings = sourceData.chunk_budget_warnings || [];
          appState.currentTokenBudget = sourceData.token_budget || null;
          appState.currentConversationSummary = sourceData.conversation_summary || "";
          appState.currentAnswerSources = sourceData.sources || chunksToSources(appState.currentRetrievedChunks);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
          statusEl.textContent = payload.use_sources && payload.retrieval.top_k > 0
            ? `Nalezeno ${appState.currentRetrievedChunks.length} chunků, odpovídám...`
            : "Odpovídám...";
        },
        onReasoning(delta) {
          appState.currentReasoning += delta;
          renderReasoning(appState.currentReasoning, { streaming: true });
        },
        onToken(token) {
          if (!appState.streamedAnswerText) {
            collapseReasoning();
          }
          appState.streamedAnswerText += token;
          renderAnswer(appState.streamedAnswerText);
        },
        onDone(doneData) {
          appState.currentRetrievalQuery = doneData.retrieval_query || appState.currentRetrievalQuery;
          appState.currentAnswerQuestion = doneData.answer_question || appState.currentAnswerQuestion;
          const modelLabel = formatModelUsageLabel(doneData.model, doneData.upstream_model);
          if (isCachedAnswer(doneData)) {
            statusEl.textContent = cachedAnswerStatus(doneData, modelLabel);
            statusEl.append(" ", regenerateAnswerButton());
          } else {
            statusEl.textContent = formatTimingLabel(doneData, modelLabel);
          }
          if (doneData.finish_reason && doneData.finish_reason !== "stop") {
            statusEl.prepend("Odpověď nebyla dokončena (neuložena do cache) · ");
          }
          statusEl.title = rawModelUsageLabel(doneData.model, doneData.upstream_model);
          appState.currentAnswerSources = doneData.sources || appState.currentAnswerSources;
          appState.currentRetrievedChunks = doneData.retrieved_chunks || appState.currentRetrievedChunks;
          appState.currentBaselineChunks = doneData.baseline_chunks || appState.currentBaselineChunks;
          appState.currentOmittedChunks = doneData.omitted_chunks || appState.currentOmittedChunks;
          appState.currentBudgetWarnings = doneData.chunk_budget_warnings || appState.currentBudgetWarnings;
          appState.currentTokenBudget = doneData.token_budget || appState.currentTokenBudget;
          appState.currentConversationSummary = doneData.conversation_summary || appState.currentConversationSummary;
          appState.currentReasoning = doneData.reasoning || appState.currentReasoning;
          renderReasoning(appState.currentReasoning);
          renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
        },
      }, { signal: controller.signal, turnId });
      appState.streamedAnswerText = data.answer || appState.streamedAnswerText;
      renderAnswer(appState.streamedAnswerText);
      appState.currentAnswerSources = data.sources || appState.currentAnswerSources;
      appState.currentRetrievedChunks = data.retrieved_chunks || appState.currentRetrievedChunks;
      appState.currentRetrievalQuery = data.retrieval_query || appState.currentRetrievalQuery;
      appState.currentAnswerQuestion = data.answer_question || appState.currentAnswerQuestion;
      appState.currentBaselineChunks = data.baseline_chunks || appState.currentBaselineChunks;
      appState.currentOmittedChunks = data.omitted_chunks || appState.currentOmittedChunks;
      appState.currentBudgetWarnings = data.chunk_budget_warnings || appState.currentBudgetWarnings;
      appState.currentTokenBudget = data.token_budget || appState.currentTokenBudget;
      appState.currentConversationSummary = data.conversation_summary || appState.currentConversationSummary;
      appState.currentReasoning = data.reasoning || appState.currentReasoning;
      renderReasoning(appState.currentReasoning);
      completeMainSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
      appState.currentAnswerContinuation = {
        title: shortenText(askedQuestion, 64),
        question: askedQuestion,
        answer: data.answer || appState.streamedAnswerText,
        settings: settingsSnapshot,
        requestSettings: sanitizeHistorySettings({ ...payload, ...promptsUsed }),
        retrievalInfo: {
          original_question: data.original_question || askedQuestion,
          retrieval_query: appState.currentRetrievalQuery,
          retrieval_query_was_rewritten: data.retrieval_query_was_rewritten === true,
          retrieval_query_rewrite_attempted: data.retrieval_query_rewrite_attempted === true,
          retrieval_query_rewrite_skip_reason: data.retrieval_query_rewrite_skip_reason ?? null,
        },
        sources: data.sources || appState.currentAnswerSources,
        retrievedChunks: data.retrieved_chunks || appState.currentRetrievedChunks,
        omittedChunks: data.omitted_chunks || [],
        tokenBudget: data.token_budget || null,
        chunkBudgetWarnings: data.chunk_budget_warnings || [],
        reasoning: data.reasoning || appState.currentReasoning,
        modelUsed: data.model || model.value,
        upstreamModel: data.upstream_model || null,
        responseTimeSeconds: data.response_time_seconds ?? null,
      };
      updateAnswerActions();
      appState.currentAnswerHistoryId = saveHistoryEntry({
        question: askedQuestion,
        mode: "chat",
        answer: data.answer || appState.streamedAnswerText,
        sourceCount: data.retrieved_chunks?.length || 0,
        settings: { ...payload, ...promptsUsed },
        query_transform_action_id: activeQueryTransformActionId(),
        retrieved_chunks: data.retrieved_chunks || [],
        omitted_chunks: data.omitted_chunks || [],
        token_budget: data.token_budget || null,
        chunk_budget_warnings: data.chunk_budget_warnings || [],
        conversation_summary: data.conversation_summary || null,
        reasoning: data.reasoning || appState.currentReasoning,
        sources: data.sources || [],
        model_used: data.model || model.value,
        upstream_model: data.upstream_model || null,
        response_time_seconds: data.response_time_seconds,
        rerank_time_seconds: data.rerank_time_seconds ?? null,
        generation_time_seconds: data.generation_time_seconds ?? null,
        cache_hit: isCachedAnswer(data),
      });
      renderAnswerShare();
    }
  } catch (error) {
    // The answer will not finish, so the sources keep their retrieved order
    // and lose the "will be reordered" notice.
    appState.mainSourcesView = abandonedSourcesView(appState.mainSourcesView);
    renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
    if (error.name === "AbortError") {
      statusEl.className = "status";
      statusEl.textContent = "Zrušeno.";
    } else {
      statusEl.className = "status error";
      statusEl.textContent = error.message;
      // The error may be above or below the visible part of a long page.
      statusEl.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  } finally {
    if (appState.activeQueryController === controller) {
      appState.activeQueryController = null;
    }
    stopRerankCountdown();
    loadingIndicator.hidden = true;
    cancelButton.hidden = true;
    submitButton.disabled = false;
    retrieveButton.disabled = false;
    setQueryTransformSectionBusy(false);
  }
}

function regenerateAnswerButton() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "status-action";
  button.textContent = "Vygenerovat znovu";
  button.title = "Nechat model odpovědět znovu místo uložené odpovědi. Nová odpověď uloženou nahradí.";
  button.addEventListener("click", () => runQuery(false, { bypassCache: true }));
  return button;
}

export function buildRequestPayload(overrides = {}) {
  const activePrompt = activePromptPresetMetadata();
  const payload = {
    question: question.value,
    // wp_id / prompt_preset_id / prompt_preset_name are carried for the saved
    // history entry's labels (rendered client-side); the server ignores them and
    // resolves prompts/collections from system_prompt + retrieval.
    wp_id: appState.activeWpId,
    prompt_preset_id: activePrompt.id,
    prompt_preset_name: activePrompt.name,
    // Generic placeholder values + the FULLY RESOLVED effective defs (inline ->
    // browser-local global -> shared overlay) so the server substitutes exactly
    // what the user configured, including browser-local globals it cannot see.
    selections: { ...placeholderSelections },
    placeholder_defs: effectivePlaceholderDefsForRequest(),
    system_prompt: promptOverride(systemPrompt.value, appState.appSettings.prompt_defaults?.system_prompt),
    user_prompt_template: promptOverride(userPromptTemplate.value, appState.appSettings.prompt_defaults?.user_prompt_template),
    conversation_history: [],
    ...currentTokenBudgetSettings(),
    model: selectedModelValue(),
    llm_provider: llmProvider.value,
    llm_base_url: nullableString(selectedProviderBaseUrl()),
    llm_api_key: nullableString(selectedProviderApiKey()),
    reasoning_effort: nullableString(reasoningEffort?.value),
    admin_password: appState.llmModelsUnlocked ? nullableString(llmUnlockPassword.value) : null,
    // The collection selector carries the mode ("Bez zdrojů"); a conversation
    // passes its own in `overrides`.
    use_sources: currentUsesSources(),
    retrieval: currentRetrievalPayload(),
    ...activeQueryTransformPayload(),
    ...overrides,
  };
  return payload;
}

function buildRetrievePayload(overrides = {}) {
  const activePrompt = activePromptPresetMetadata();
  return {
    question: question.value,
    wp_id: appState.activeWpId,
    prompt_preset_id: activePrompt.id,
    prompt_preset_name: activePrompt.name,
    retrieval: currentRetrievalPayload(),
    ...activeQueryTransformPayload({ includeAnswerFlag: false }),
    ...overrides,
  };
}

export function promptOverride(value, defaultValue) {
  const current = String(value || "").trim();
  const baseline = String(defaultValue || "").trim();
  if (!current || current === baseline) {
    return null;
  }
  return current;
}

export function maybeSubmitOnCommandEnter(event, targetForm) {
  // The composer advertises this shortcut, so accept the modifier each platform
  // actually offers rather than Command only.
  const modifier = event.metaKey || event.ctrlKey;
  if (event.key !== "Enter" || !modifier || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  // requestSubmit skips the disabled state of the button, so mirror it here.
  if (targetForm.querySelector('[type="submit"]')?.disabled) {
    return;
  }
  targetForm.requestSubmit();
}

export function initQueryRun() {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    runQuery(false);
  });

  retrieveButton.addEventListener("click", () => runQuery(true));

  cancelButton.addEventListener("click", () => {
    cancelButton.disabled = true;
    statusEl.className = "status";
    statusEl.textContent = "Ruším...";
    appState.activeQueryController?.abort();
  });

  question.addEventListener("keydown", (event) => maybeSubmitOnCommandEnter(event, form));
}
