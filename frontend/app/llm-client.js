// Chat and retrieve requests to the server and reading their event streams.
import { formatErrorDetail, requestError, safeJson } from "../util.js";
import { renderAnswer } from "./answer-view.js";
import { llmProvider, statusEl } from "./dom.js";
import { getLlmProviders, normalizeProviderId } from "./providers.js";
import { chunksToSources, renderSources } from "./source-cards.js";
import { appState } from "./state.js";

async function streamChat(payload) {
  return streamChatWithHandlers(payload, {
    onSources(data) {
      appState.currentRetrievedChunks = data.retrieved_chunks || [];
      appState.currentOmittedChunks = data.omitted_chunks || [];
      appState.currentBudgetWarnings = data.chunk_budget_warnings || [];
      appState.currentTokenBudget = data.token_budget || null;
      appState.currentConversationSummary = data.conversation_summary || "";
      appState.currentAnswerSources = data.sources || chunksToSources(appState.currentRetrievedChunks);
      renderSources(appState.currentAnswerSources, appState.currentRetrievedChunks, appState.streamedAnswerText);
      statusEl.textContent = `Nalezeno ${appState.currentRetrievedChunks.length} chunků, odpovídám...`;
    },
    onToken(token) {
      appState.streamedAnswerText += token;
      renderAnswer(appState.streamedAnswerText);
    },
  });
}

export async function chatRequest(payload, handlers = {}, { signal, turnId = null } = {}) {
  if (providerSupportsStreaming(payload.llm_provider)) {
    return streamChatWithHandlers(payload, handlers, { signal, turnId });
  }
  const data = await fetchChat(payload, { signal, turnId });
  handlers.onSources?.(data);
  if (data.answer) {
    handlers.onToken?.(data.answer, data);
  }
  handlers.onDone?.(data);
  return data;
}

async function fetchChat(payload, { signal, turnId = null } = {}) {
  const response = await fetch("chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
    analyticsTurnId: turnId,
  });
  const data = await safeJson(response);
  if (!response.ok) {
    throw new Error(formatErrorDetail(data.detail || "Request failed"));
  }
  return data;
}

export async function streamRetrieveWithHandlers(payload, handlers = {}, { signal, turnId = null } = {}) {
  const response = await fetch("retrieve/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
    analyticsTurnId: turnId,
  });
  if (!response.ok) {
    const data = await safeJson(response);
    throw new Error(formatErrorDetail(data.detail || "Request failed"));
  }
  if (!response.body) {
    throw new Error("Streaming is not supported by this browser.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let donePayload = null;

  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
    }
    let separatorIndex = buffer.indexOf("\n\n");
    while (separatorIndex !== -1) {
      const rawEvent = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      const event = parseSseEvent(rawEvent);
      if (event.event === "status") {
        handlers.onStatus?.(event.data);
      } else if (event.event === "preliminary_sources") {
        handlers.onPreliminarySources?.(event.data);
      } else if (event.event === "rerank_progress") {
        handlers.onRerankProgress?.(event.data);
      } else if (event.event === "sources") {
        handlers.onSources?.(event.data);
      } else if (event.event === "done") {
        donePayload = event.data;
        handlers.onDone?.(donePayload);
      } else if (event.event === "error") {
        throw requestError(event.data.detail, "Streaming retrieve failed");
      }
      separatorIndex = buffer.indexOf("\n\n");
    }
    if (done) {
      break;
    }
  }

  if (!donePayload) {
    throw new Error("Streaming finished without retrieval results.");
  }
  return donePayload;
}

function providerSupportsStreaming(providerId = null) {
  const provider = getLlmProviders(appState.appSettings).find(
    (item) => item.id === normalizeProviderId(providerId || llmProvider.value || appState.appSettings.llm_provider || ""),
  );
  return provider?.supports_streaming !== false;
}

async function streamChatWithHandlers(payload, handlers = {}, { signal, turnId = null } = {}) {
  const response = await fetch("chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
    analyticsTurnId: turnId,
  });
  if (!response.ok) {
    const data = await safeJson(response);
    throw new Error(formatErrorDetail(data.detail || "Request failed"));
  }
  if (!response.body) {
    throw new Error("Streaming is not supported by this browser.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let donePayload = null;
  let firstOutputPainted = false;

  const yieldAfterFirstOutput = async () => {
    if (firstOutputPainted) {
      return;
    }
    firstOutputPainted = true;
    // If the gateway flushes several SSE events together, let the browser paint
    // the first reasoning/answer update before the final event is processed.
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      buffer += decoder.decode(value, { stream: !done });
    }
    let separatorIndex = buffer.indexOf("\n\n");
    while (separatorIndex !== -1) {
      const rawEvent = buffer.slice(0, separatorIndex);
      buffer = buffer.slice(separatorIndex + 2);
      const event = parseSseEvent(rawEvent);
      if (event.event === "status") {
        handlers.onStatus?.(event.data);
      } else if (event.event === "preliminary_sources") {
        handlers.onPreliminarySources?.(event.data);
      } else if (event.event === "rerank_progress") {
        handlers.onRerankProgress?.(event.data);
      } else if (event.event === "sources") {
        handlers.onSources?.(event.data);
      } else if (event.event === "reasoning") {
        handlers.onReasoning?.(event.data.text || "", event.data);
        await yieldAfterFirstOutput();
      } else if (event.event === "token") {
        handlers.onToken?.(event.data.text || "", event.data);
        await yieldAfterFirstOutput();
      } else if (event.event === "done") {
        donePayload = event.data;
        handlers.onDone?.(donePayload);
      } else if (event.event === "error") {
        throw requestError(event.data.detail, "Streaming failed");
      }
      separatorIndex = buffer.indexOf("\n\n");
    }
    if (done) {
      break;
    }
  }

  if (!donePayload) {
    throw new Error("Streaming finished without a final response.");
  }
  return donePayload;
}

function parseSseEvent(rawEvent) {
  const lines = rawEvent.split(/\r?\n/);
  let eventName = "message";
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  const dataText = dataLines.join("\n");
  let data = {};
  if (dataText) {
    try {
      data = JSON.parse(dataText);
    } catch {
      data = { text: dataText };
    }
  }
  return { event: eventName, data };
}
