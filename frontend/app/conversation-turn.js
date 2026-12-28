// Sending a question in a conversation: the composer, the streamed answer, its request status and
// cancelling.
import { isCachedAnswer } from "../answer-cache.js";
import { declaredOptions, findRetriever } from "../retrieval-options.js";
import { updateFollowingBottom } from "../scroll-follow.js";
import {
  completedSourcesView,
  createSourcesView,
  extractOrderedCitationIds,
} from "../sources-panel.js";
import {
  isTokenBudgetErrorDetail,
  removeLegacyTokenBudgetRejectedTurns,
  requestStatusMessage,
  rollbackRejectedTurn,
} from "../token-budget.js";
import { nullableString, shortenText } from "../util.js";
import { viewingAsUser } from "./admin-access.js";
import { newAnalyticsId } from "./analytics.js";
import { refreshConversationStorageStatus } from "./browser-storage.js";
import {
  conversationTurnSettings,
  flushActiveConversationSettingsPersist,
} from "./conversation-settings-sync.js";
import { renderConversationWorkspace, retrievalInfoFromEvent } from "./conversation-view.js";
import {
  conversationRewriteEnabled,
  ensureSelectedConversation,
  updateConversation,
  updateStreamingConversation,
} from "./conversation.js";
import { conversationMessages, conversationQuestion, conversationSubmitButton } from "./dom.js";
import { getConversationEntries, sanitizeHistorySettings } from "./history-data.js";
import { promptPresetNoteFromSettings, savedRetrieverId } from "./history-detail.js";
import { chatRequest } from "./llm-client.js";
import { selectedProviderApiKey, selectedProviderBaseUrl } from "./providers.js";
import { buildRequestPayload, maybeSubmitOnCommandEnter, promptOverride } from "./query-run.js";
import { retrieverDescriptors } from "./retrieval-controls.js";
import { chunksToSources } from "./source-cards.js";
import { appState } from "./state.js";

const conversationForm = document.querySelector("#conversationForm");
const conversationCancelButton = document.querySelector("#conversationCancelButton");
const conversationRequestStatus = document.querySelector("#conversationRequestStatus");
const conversationSubmitShortcut = document.querySelector("#conversationSubmitShortcut");

function isMacPlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || "";
  return /mac/i.test(platform);
}

// Grow the composer with its content instead of a fixed rows="3", capped so a
// long draft never eats the thread.
export function autoGrowTextarea(textarea, maxHeight = 220) {
  if (!textarea) {
    return;
  }
  textarea.style.height = "auto";
  textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
  textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
}

// In-flight conversation request, aborted by the conversation cancel button.
export let activeConversationController = null;

function setConversationRequestStatus(message, { error = false } = {}) {
  if (!conversationRequestStatus) {
    return;
  }
  // An error is shown even to a reader who scrolled up; a progress message
  // follows the thread's bottom like the streamed text.
  updateFollowingBottom(
    message ? conversationMessages : null,
    () => {
      conversationRequestStatus.textContent = message || "";
      conversationRequestStatus.classList.toggle("error", error);
    },
    { force: error },
  );
}

async function submitConversationTurn() {
  if (activeConversationController) {
    return;
  }
  const prompt = conversationQuestion.value.trim();
  if (!prompt) {
    return;
  }
  flushActiveConversationSettingsPersist();
  const storedConversation = ensureSelectedConversation();
  const convSettings = conversationTurnSettings(storedConversation);
  if (!convSettings) {
    renderConversationWorkspace();
    return;
  }
  const controller = new AbortController();
  const turnId = newAnalyticsId();
  activeConversationController = controller;
  let requestFailed = false;
  setConversationRequestStatus(requestStatusMessage("thinking"));
  conversationSubmitButton.disabled = true;
  if (conversationCancelButton) {
    conversationCancelButton.hidden = false;
    conversationCancelButton.disabled = false;
  }
  // A new turn is the one the panel should follow, whatever was selected before.
  appState.conversationSelectedAssistantIndex = null;
  const cleanedMessages = removeLegacyTokenBudgetRejectedTurns(storedConversation.messages);
  const conversation =
    cleanedMessages.length === storedConversation.messages.length
      ? storedConversation
      : { ...storedConversation, messages: cleanedMessages, updatedAt: new Date().toISOString() };
  if (conversation !== storedConversation) {
    updateConversation(conversation);
  }
  const rewriteQueryForRetrieval = conversationRewriteEnabled(conversation);
  const userMessage = {
    role: "user",
    content: prompt,
    request_turn_id: turnId,
    createdAt: new Date().toISOString(),
  };
  const workingConversation = {
    ...conversation,
    // A settings-less legacy thread borrows the current settings until the
    // user continues it; that first new turn makes the borrowed snapshot its own.
    // The view as a regular user leaves the stored settings alone.
    settings: viewingAsUser() ? conversation.settings : convSettings,
    title: conversation.messages.length ? conversation.title : shortenText(prompt, 64),
    updatedAt: new Date().toISOString(),
    rewrite_query_for_retrieval: rewriteQueryForRetrieval,
    messages: [...conversation.messages, userMessage],
  };
  const turnSaved = updateConversation(workingConversation);
  if (!turnSaved) {
    renderConversationWorkspace();
    refreshConversationStorageStatus();
    setConversationRequestStatus("");
    conversationSubmitButton.disabled = false;
    if (conversationCancelButton) {
      conversationCancelButton.hidden = true;
    }
    activeConversationController = null;
    return;
  }
  appState.conversationScrollToEndOnRender = true;
  renderConversationWorkspace();
  conversationQuestion.value = "";
  autoGrowTextarea(conversationQuestion);

  let assistantText = "";
  let assistantReasoning = "";
  // Reasoning deltas and answer tokens both grow the same in-progress assistant
  // message, so they share one writer rather than two copies that drift.
  const upsertStreamingAssistantMessage = ({ reasoningStreaming }) => {
    const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id);
    if (!liveConversation) {
      return;
    }
    const messages = [...liveConversation.messages];
    const lastMessage = messages[messages.length - 1];
    const streamed = {
      content: assistantText,
      reasoning: assistantReasoning,
      reasoning_streaming: reasoningStreaming,
      sources: latestSources,
      retrieved_chunks: latestChunks,
    };
    if (lastMessage?.role === "assistant") {
      Object.assign(lastMessage, streamed, latestRetrievalInfo);
    } else {
      messages.push({
        role: "assistant",
        question: prompt,
        ...latestRetrievalInfo,
        ...streamed,
        settings: sanitizedPayload,
        omitted_chunks: [],
        token_budget: null,
        chunk_budget_warnings: [],
        model_used: payload.model,
        upstream_model: null,
        response_time_seconds: null,
        createdAt: new Date().toISOString(),
      });
    }
    updateStreamingConversation({
      ...liveConversation,
      rewrite_query_for_retrieval: rewriteQueryForRetrieval,
      updatedAt: new Date().toISOString(),
      messages,
    });
    renderConversationWorkspace();
  };
  const clearStreamingReasoningFlag = () => {
    const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id);
    const lastMessage = liveConversation?.messages?.[liveConversation.messages.length - 1];
    if (!lastMessage?.reasoning_streaming) {
      return;
    }
    const messages = [...liveConversation.messages];
    messages[messages.length - 1] = { ...lastMessage, reasoning_streaming: false };
    updateStreamingConversation({ ...liveConversation, messages });
    renderConversationWorkspace();
  };
  let latestSources = [];
  let latestChunks = [];
  let latestRetrievalInfo = retrievalInfoFromEvent({}, prompt);
  // Build the payload from the conversation's own settings. Legacy threads
  // borrow only retrieval fields that predate their saved settings shape.
  const compactedThrough = Number(conversation.conversation_compacted_through) || 0;
  const payload = buildRequestPayload({
    question: prompt,
    conversation_summary: conversation.conversation_summary || null,
    rewrite_query_for_retrieval: rewriteQueryForRetrieval,
    conversation_history: conversation.messages.slice(compactedThrough).map((message) => ({
      role: message.role,
      content: message.content,
    })),
    wp_id: convSettings.wp_id,
    prompt_preset_id: convSettings.prompt_preset_id,
    prompt_preset_name: convSettings.prompt_preset_name,
    system_prompt: promptOverride(convSettings.system_prompt, appState.appSettings.prompt_defaults?.system_prompt),
    user_prompt_template: promptOverride(convSettings.user_prompt_template, appState.appSettings.prompt_defaults?.user_prompt_template),
    selections: { ...(convSettings.selections || {}) },
    placeholder_defs: convSettings.placeholder_defs || {},
    llm_provider: convSettings.llm_provider,
    model: convSettings.model,
    llm_base_url: nullableString(selectedProviderBaseUrl(convSettings.llm_provider)),
    llm_api_key: nullableString(selectedProviderApiKey(convSettings.llm_provider)),
    context_window_tokens: convSettings.context_window_tokens,
    reasoning_effort: nullableString(convSettings.reasoning_effort),
    use_sources: convSettings.use_sources !== false,
    retrieval: {
      ...(convSettings.retrieval || {}),
      options: declaredOptions(
        findRetriever(retrieverDescriptors(), savedRetrieverId(convSettings)),
        convSettings.retrieval?.options,
      ),
      rerank: { enabled: false },
    },
  });
  const sanitizedPayload = {
    ...sanitizeHistorySettings(payload),
    prompt_preset_note: promptPresetNoteFromSettings(convSettings),
  };

  try {
    // A new turn puts the panel back in retrieved order until the answer settles.
    appState.conversationSourcesView = createSourcesView();
    const handleConversationSources = (data) => {
      latestRetrievalInfo = retrievalInfoFromEvent(data, prompt, latestRetrievalInfo);
      latestChunks = data.retrieved_chunks || [];
      latestSources = data.sources || chunksToSources(latestChunks);
      const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id) || workingConversation;
      const messages = [...liveConversation.messages];
      const placeholderAssistant = messages[messages.length - 1];
      if (placeholderAssistant?.role === "assistant") {
        placeholderAssistant.content = assistantText;
        placeholderAssistant.sources = latestSources;
        placeholderAssistant.retrieved_chunks = latestChunks;
        Object.assign(placeholderAssistant, latestRetrievalInfo);
      } else {
        messages.push({
          role: "assistant",
          question: prompt,
          ...latestRetrievalInfo,
          content: assistantText,
          settings: sanitizedPayload,
          sources: latestSources,
          retrieved_chunks: latestChunks,
          omitted_chunks: [],
          token_budget: null,
          chunk_budget_warnings: [],
          model_used: payload.model,
          upstream_model: null,
          response_time_seconds: null,
          createdAt: new Date().toISOString(),
        });
      }
      updateStreamingConversation({
        ...liveConversation,
        rewrite_query_for_retrieval: rewriteQueryForRetrieval,
        updatedAt: new Date().toISOString(),
        messages,
      });
      renderConversationWorkspace();
    };
    await chatRequest(payload, {
      onStatus(data) {
        setConversationRequestStatus(requestStatusMessage(data.phase));
      },
      onPreliminarySources(data) {
        setConversationRequestStatus(requestStatusMessage("thinking"));
        handleConversationSources(data);
      },
      onSources(data) {
        setConversationRequestStatus(requestStatusMessage("thinking"));
        handleConversationSources(data);
      },
      onReasoning(delta) {
        setConversationRequestStatus("");
        assistantReasoning += delta;
        // The trace arrives before the answer does, so this is what creates the
        // assistant bubble on a reasoning model — with `reasoning_streaming` set
        // so the panel renders open until the first answer token clears it.
        upsertStreamingAssistantMessage({ reasoningStreaming: true });
      },
      onToken(token) {
        setConversationRequestStatus("");
        assistantText += token;
        upsertStreamingAssistantMessage({ reasoningStreaming: false });
      },
      onDone(data) {
        latestRetrievalInfo = retrievalInfoFromEvent(data, prompt, latestRetrievalInfo);
        const liveConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id) || workingConversation;
        const messages = [...liveConversation.messages];
        const assistantMessage = {
          role: "assistant",
          question: prompt,
          ...latestRetrievalInfo,
          content: data.answer || assistantText,
          settings: sanitizedPayload,
          sources: data.sources || latestSources,
          retrieved_chunks: data.retrieved_chunks || latestChunks,
          omitted_chunks: data.omitted_chunks || [],
          token_budget: data.token_budget || null,
          chunk_budget_warnings: data.chunk_budget_warnings || [],
          reasoning: data.reasoning || assistantReasoning,
          reasoning_streaming: false,
          conversation_compacted_through: compactedThrough + (Number(data.conversation_folded_message_count) || 0),
          model_used: data.model || payload.model,
          upstream_model: data.upstream_model || null,
          response_time_seconds: data.response_time_seconds,
          cache_hit: isCachedAnswer(data),
          createdAt: new Date().toISOString(),
        };
        if (messages[messages.length - 1]?.role === "assistant") {
          messages[messages.length - 1] = assistantMessage;
        } else {
          messages.push(assistantMessage);
        }
        appState.conversationSourcesView = completedSourcesView(
          appState.conversationSourcesView,
          extractOrderedCitationIds(assistantMessage.content || ""),
        );
        // The server folded this many of the messages we uploaded, so stop
        // uploading them. The marker only ever moves forward.
        const foldedNow = Number(data.conversation_folded_message_count) || 0;
        updateStreamingConversation({
          ...liveConversation,
          conversation_summary: data.conversation_summary || liveConversation.conversation_summary || "",
          conversation_compacted_through: compactedThrough + foldedNow,
          rewrite_query_for_retrieval: rewriteQueryForRetrieval,
          updatedAt: new Date().toISOString(),
          messages,
        });
        renderConversationWorkspace();
      },
    }, { signal: controller.signal, turnId });
  } catch (error) {
    if (error.name === "AbortError") {
      return;
    }
    requestFailed = true;
    const failedConversation = getConversationEntries().find((entry) => entry.id === workingConversation.id) || workingConversation;
    const tokenBudgetRejected = isTokenBudgetErrorDetail(error.detail);
    if (tokenBudgetRejected) {
      updateStreamingConversation({
        ...failedConversation,
        title: conversation.messages.length ? failedConversation.title : conversation.title,
        updatedAt: new Date().toISOString(),
        rewrite_query_for_retrieval: rewriteQueryForRetrieval,
        messages: rollbackRejectedTurn(failedConversation.messages, turnId),
      });
      if (!conversationQuestion.value.trim()) {
        conversationQuestion.value = prompt;
      }
    } else {
      updateStreamingConversation({
        ...failedConversation,
        updatedAt: new Date().toISOString(),
        rewrite_query_for_retrieval: rewriteQueryForRetrieval,
        messages: [
          ...failedConversation.messages,
          {
            role: "assistant",
            question: prompt,
            ...latestRetrievalInfo,
            content: `Nepodařilo se dokončit odpověď: ${error.message}`,
            settings: sanitizedPayload,
            sources: [],
            retrieved_chunks: [],
            model_used: payload.model,
            response_time_seconds: null,
            createdAt: new Date().toISOString(),
          },
        ],
      });
    }
    renderConversationWorkspace();
    setConversationRequestStatus(error.message, { error: true });
  } finally {
    if (activeConversationController === controller) {
      activeConversationController = null;
    }
    // An aborted or failed stream never reaches `onDone`, and the flag is
    // stored with the message — leave it set and the panel stays wedged open
    // for the life of the conversation.
    clearStreamingReasoningFlag();
    if (!requestFailed) {
      setConversationRequestStatus("");
    }
    conversationSubmitButton.disabled = false;
    if (conversationCancelButton) {
      conversationCancelButton.hidden = true;
    }
  }
}

export function initConversationTurn() {
  conversationForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    await submitConversationTurn();
  });
  conversationCancelButton?.addEventListener("click", () => {
    conversationCancelButton.disabled = true;
    activeConversationController?.abort();
  });

  conversationQuestion.addEventListener("keydown", (event) => maybeSubmitOnCommandEnter(event, conversationForm));
  conversationQuestion.addEventListener("input", () => autoGrowTextarea(conversationQuestion));
  if (conversationSubmitShortcut) {
    conversationSubmitShortcut.textContent = isMacPlatform() ? "\u2318" : "Ctrl";
  }
}
