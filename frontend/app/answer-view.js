// The displayed answer: its rendering and copy buttons, the query that was used, the token budget
// details and the model's reasoning.
import { answerForCopy } from "../answer-export.js";
import { extractCitationIds, renderMarkdown } from "../markdown-renderer.js";
import { updateStreamingReasoning } from "../reasoning-panel.js";
import { tokenBudgetView } from "../token-budget.js";
import { escapeHtml } from "../util.js";
import { updateUsedSourceHighlights } from "./citations-view.js";
import { ensureSelectedConversation } from "./conversation.js";
import {
  continueInConversationButton,
  conversationMessages,
  copyAnswerStatus,
  historyDetail,
  question,
  shareAnswerButton,
  sourcesEl,
} from "./dom.js";
import { chunksToSources } from "./source-cards.js";
import { appState } from "./state.js";

const reasoningPanel = document.querySelector("#reasoningPanel");
const reasoningText = document.querySelector("#reasoningText");
const copyAnswerWithSourcesButton = document.querySelector("#copyAnswerWithSourcesButton");
const answerEl = document.querySelector("#answer");
const answerQuestionInfo = document.querySelector("#answerQuestionInfo");
const answerQuestionText = document.querySelector("#answerQuestionText");
const answerActions = document.querySelector("#answerActions");
const retrievalQueryInfo = document.querySelector("#retrievalQueryInfo");
const retrievalQueryText = document.querySelector("#retrievalQueryText");

export function formatTokenCount(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toLocaleString("cs-CZ") : "";
}

// Some models reason whether or not they are asked to. Showing the trace beats
// discarding it silently, but it is not part of the answer, so it stays folded.
//
// While it streams it is the exception: a reasoning model writes its whole
// trace before its first answer token, so for those seconds the trace is the
// only thing happening and the panel is worth having open. `collapseReasoning`
// folds it again as soon as the answer starts. While it streams the reader may
// fold it or scroll back up, and later deltas leave both alone.
export function renderReasoning(text, { streaming = false } = {}) {
  if (!reasoningPanel || !reasoningText) {
    return;
  }
  const trimmed = String(text || "").trim();
  reasoningPanel.hidden = !trimmed;
  if (streaming) {
    updateStreamingReasoning(reasoningPanel, reasoningText, trimmed);
  } else {
    reasoningText.textContent = trimmed;
  }
}

export function collapseReasoning() {
  if (reasoningPanel) {
    reasoningPanel.open = false;
  }
}

export function renderQueryUsedInfo() {
  const typedQuestion = question.value.trim();
  if (retrievalQueryInfo && retrievalQueryText) {
    const retrievalQuery = appState.currentRetrievalQuery.trim();
    const changed = retrievalQuery && retrievalQuery !== typedQuestion;
    retrievalQueryInfo.hidden = !changed;
    retrievalQueryText.textContent = changed ? retrievalQuery : "";
  }
  if (answerQuestionInfo && answerQuestionText) {
    const answerQuestion = appState.currentAnswerQuestion.trim();
    const changed = answerQuestion && answerQuestion !== typedQuestion;
    answerQuestionInfo.hidden = !changed;
    answerQuestionText.textContent = changed ? answerQuestion : "";
  }
}

// Copy support. The clipboard gets the answer as displayed — citation markers
// as the `[Z3]` the reader saw, model-invented source lists gone — optionally
// followed by a key of the cited sources.
let copyStatusTimer = null;

export function showCopyStatus(statusEl, message, isError = false) {
  if (!statusEl) {
    return;
  }
  statusEl.textContent = message;
  statusEl.classList.toggle("copy-status-error", isError);
  window.clearTimeout(copyStatusTimer);
  copyStatusTimer = window.setTimeout(() => {
    statusEl.textContent = "";
    statusEl.classList.remove("copy-status-error");
  }, 2500);
}

async function copyAnswerText(answerText, sources, { includeSources, statusEl }) {
  const text = answerForCopy(answerText, sources, { includeSources });
  if (!text) {
    showCopyStatus(statusEl, "Není co kopírovat.", true);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showCopyStatus(statusEl, includeSources ? "Zkopírováno se zdroji." : "Zkopírováno.");
  } catch (error) {
    showCopyStatus(statusEl, `Kopírování selhalo: ${error.message}`, true);
  }
}

// The main panel's buttons appear only once there is an answer to copy. The
// copy buttons work on a half-streamed answer; continuing into a conversation
// does not, so that one waits for the finished turn to be captured.
export function updateAnswerActions() {
  if (answerActions) {
    answerActions.hidden = !appState.streamedAnswerText.trim();
  }
  if (continueInConversationButton) {
    continueInConversationButton.hidden = appState.currentAnswerContinuation === null;
  }
  // Nothing to append for an answer without sources ("Bez zdrojů", or nothing found).
  if (copyAnswerWithSourcesButton) {
    copyAnswerWithSourcesButton.hidden = !appState.currentAnswerSources.length;
  }
  if (shareAnswerButton) {
    shareAnswerButton.hidden = appState.currentAnswerHistoryId === null;
  }
}

export function renderAnswer(text) {
  renderQueryUsedInfo();
  updateAnswerActions();
  answerEl.innerHTML = renderMarkdown(text, appState.currentAnswerSources, "main-source");
  updateUsedSourceHighlights(sourcesEl, extractCitationIds(text));
}

// The token budget as a subtraction the reader can follow: the context window
// is what the model has, the output reserve comes off the top, and the rest is
// what the prompt is allowed to fill. The old one-line version listed the same
// four numbers in an order that implied no relationship between them.
function tokenBudgetRow(label, value, { kind = "" } = {}) {
  if (value === null || value === undefined) {
    return "";
  }
  const className = kind ? ` class="budget-row-${kind}"` : "";
  return `<tr${className}><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(formatTokenCount(value))}</td></tr>`;
}

export function renderTokenBudgetDetails(
  tokenBudget,
  { conversationSummary = "", foldedMessages = 0, className = "", showCompactionThreshold = false } = {},
) {
  const view = tokenBudgetView(tokenBudget, { conversationSummary, foldedMessages });
  if (!view) {
    return "";
  }
  const safetyMarginLabel =
    view.safetyMarginPercent !== null
      ? `− bezpečnostní rezerva ${view.safetyMarginPercent} %`
      : "− bezpečnostní rezerva";
  const headline =
    view.totalInput !== null && view.usableInput !== null
      ? `Tokenový rozpočet · ${formatTokenCount(view.totalInput)} z ${formatTokenCount(view.usableInput)} tokenů vstupu${view.inputUsagePercent !== null ? ` (${view.inputUsagePercent} %)` : ""}`
      : "Tokenový rozpočet";

  const chunkCounts = [
    view.usedChunks ? `${view.usedChunks} v promptu` : "",
    view.trimmedChunks ? `${view.trimmedChunks} zkráceno` : "",
    view.omittedChunks ? `${view.omittedChunks} vynecháno` : "",
  ].filter(Boolean);
  const detailsClass = ["budget-details", className].filter(Boolean).join(" ");
  const historyRow = view.historyTokens
    ? tokenBudgetRow("↳ z toho historie konverzace", view.historyTokens, { kind: "subset" })
    : "";
  const foldedNote = view.foldedMessages
    ? `<p class="budget-note-line">Ve shrnutí je ${escapeHtml(view.foldedMessages)} starších zpráv.</p>`
    : "";
  const historyCounts = view.historyMessages
    ? `<p class="budget-note-line">Historie: ${escapeHtml(view.usedHistoryMessages)} z ${escapeHtml(view.historyMessages)} zpráv v promptu${view.omittedHistoryMessages ? ` · ${escapeHtml(view.omittedHistoryMessages)} vynecháno` : ""}.</p>`
    : "";
  const compactionThreshold = showCompactionThreshold && view.effectiveCompactionTrigger !== null
    ? `<p class="budget-note-line">Efektivní kompresní práh: ${escapeHtml(formatTokenCount(view.effectiveCompactionTrigger))} tokenů nebo více než ${escapeHtml(view.compactionMessageTrigger)} zpráv.</p>`
    : "";
  const summaryBlock = view.conversationSummary
    ? `<div class="context-summary-block"><h4>Komprimovaný kontext konverzace</h4><p>${escapeHtml(view.conversationSummary)}</p></div>`
    : "";

  return `
    <details class="${escapeHtml(detailsClass)}">
      <summary>${escapeHtml(headline)}</summary>
      <table class="budget-table">
        <tbody>
          ${tokenBudgetRow("Kontextové okno", view.contextWindow)}
          ${tokenBudgetRow("− rezerva na odpověď", view.reservedOutput)}
          ${view.safetyMargin ? tokenBudgetRow(safetyMarginLabel, view.safetyMargin) : ""}
          ${tokenBudgetRow("= k dispozici pro vstup", view.usableInput, { kind: "subtotal" })}
        </tbody>
        <tbody>
          ${tokenBudgetRow("Prompt bez zdrojů celkem", view.nonSourceTokens)}
          ${historyRow}
          ${tokenBudgetRow("Zdroje odeslané modelu", view.sourceTokens)}
          ${tokenBudgetRow("= vstup celkem", view.totalInput, { kind: "subtotal" })}
        </tbody>
        <tbody>
          ${tokenBudgetRow("Nalezené zdroje před úpravou", view.retrievedSourceTokens)}
        </tbody>
      </table>
      ${chunkCounts.length ? `<p class="budget-note-line">Zdroje: ${escapeHtml(chunkCounts.join(" · "))}.</p>` : ""}
      ${view.summaryUsed ? `<p class="budget-note-line">Historie konverzace je poslána jako shrnutí.</p>` : ""}
      ${historyCounts}
      ${compactionThreshold}
      ${foldedNote}
      ${summaryBlock}
    </details>
  `;
}

export function renderBudgetNotes(container, warnings = [], omittedChunks = [], tokenBudget = null, conversationSummary = "") {
  const parts = [];
  if (warnings.length) {
    parts.push(`
      <div class="budget-note">
        ${warnings.map((warning) => `<p>${escapeHtml(warning)}</p>`).join("")}
      </div>
    `);
  }
  const tokenBudgetHtml = renderTokenBudgetDetails(tokenBudget);
  if (tokenBudgetHtml) {
    parts.push(tokenBudgetHtml);
  }
  if (conversationSummary) {
    parts.push(`
      <details class="budget-details">
        <summary>Komprimovaný kontext konverzace</summary>
        <p>${escapeHtml(conversationSummary)}</p>
      </details>
    `);
  }
  if (omittedChunks.length) {
    // The chunks themselves render as badged cards in the uncited group; this
    // only says how many the budget dropped.
    parts.push(`
      <p class="budget-note-line">Token budget vynechal ${omittedChunks.length} nalezených chunků z promptu.</p>
    `);
  }
  if (parts.length) {
    container.insertAdjacentHTML("afterbegin", parts.join(""));
  }
}

export function initAnswerView() {
  conversationMessages?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-copy-scope='conversation']");
    if (!button) {
      return;
    }
    const index = Number(button.closest(".conversation-message")?.dataset.messageIndex);
    const message = ensureSelectedConversation()?.messages?.[index];
    if (!message) {
      return;
    }
    copyAnswerText(message.content || "", message.sources || [], {
      includeSources: button.dataset.copySources === "1",
      statusEl: button.parentElement?.querySelector(".copy-status"),
    });
  });

  historyDetail?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-copy-scope='history']");
    if (!button || !appState.historyDetailEntry) {
      return;
    }
    const entry = appState.historyDetailEntry;
    const sources =
      entry.sources && entry.sources.length ? entry.sources : chunksToSources(entry.retrieved_chunks || []);
    copyAnswerText(entry.answer || "", sources, {
      includeSources: button.dataset.copySources === "1",
      statusEl: button.parentElement?.querySelector(".copy-status"),
    });
  });

  answerActions?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-copy-scope='main']");
    if (!button) {
      return;
    }
    copyAnswerText(appState.streamedAnswerText, appState.currentAnswerSources, {
      includeSources: button.dataset.copySources === "1",
      statusEl: copyAnswerStatus,
    });
  });
}
