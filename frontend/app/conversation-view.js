// The conversation view: the thread list, the message stream, the turn rail, the sources column,
// retrieval details and the context status.
import {
  effectiveConversationSettings,
  hasCurrentConversationSettings,
} from "../conversation-settings.js";
import {
  assistantMessageIndexes,
  conversationSourcesBinding,
  conversationTurnRailItems,
  conversationTurnRailSignature as turnRailSignature,
  conversationTurnTarget,
} from "../conversation-turns.js";
import { renderMarkdown } from "../markdown-renderer.js";
import { captureReasoningPanels, restoreReasoningPanels } from "../reasoning-panel.js";
import { updateFollowingBottom } from "../scroll-follow.js";
import {
  completedSourcesView,
  createSourcesView,
  extractOrderedCitationIds,
  layoutSources,
} from "../sources-panel.js";
import { conversationQueryRewriteView, tokenBudgetView } from "../token-budget.js";
import { escapeHtml, shortenText } from "../util.js";
import { renderTokenBudgetDetails } from "./answer-view.js";
import {
  currentMainSettings,
  setConversationSettingsPopover,
  updateConversationChips,
} from "./conversation-settings-sync.js";
import { activeConversationController } from "./conversation-turn.js";
import {
  conversationRewriteEnabled,
  createConversation,
  deleteConversation,
  ensureSelectedConversation,
  selectConversation,
} from "./conversation.js";
import {
  conversationMessages,
  conversationQuestion,
  conversationRewriteQuery,
  conversationSettingsToggle,
  conversationSubmitButton,
  conversationView,
} from "./dom.js";
import { getConversationEntries } from "./history-data.js";
import { formatModelUsageLabel, rawModelUsageLabel } from "./providers.js";
import { chunksToSources, renderSourceCards, withOmittedChunks } from "./source-cards.js";
import { appState } from "./state.js";

const conversationList = document.querySelector("#conversationList");
const conversationMeta = document.querySelector("#conversationMeta");
const conversationMessageList = document.querySelector("#conversationMessageList");
const conversationSources = document.querySelector("#conversationSources");
const conversationRetrievalInfo = document.querySelector("#conversationRetrievalInfo");
const conversationCompatibilityStatus = document.querySelector("#conversationCompatibilityStatus");
const conversationSourcesHeading = document.querySelector("#conversationSourcesHeading");
const conversationSourcesLatest = document.querySelector("#conversationSourcesLatest");
const conversationSourcesPanel = document.querySelector("#conversationSourcesPanel");
const conversationSourcesCollapse = document.querySelector("#conversationSourcesCollapse");
const conversationSourcesReopen = document.querySelector("#conversationSourcesReopen");
const conversationSourcesReopenCount = document.querySelector("#conversationSourcesReopenCount");
const conversationTurnRail = document.querySelector("#conversationTurnRail");
const conversationTurnRailMarks = document.querySelector("#conversationTurnRailMarks");

// Collapsing conversation sources is one view preference for conversation mode,
// independent of the single-question shell's sources-collapsed class.
export let conversationSourcesCollapsed = false;
let conversationTurnRailSignature = "";

export function renderConversationWorkspace() {
  const conversations = getConversationEntries();
  if (!conversations.length) {
    createConversation();
  }
  const conversation = ensureSelectedConversation();
  const refreshed = getConversationEntries();
  renderConversationList(refreshed);
  renderConversationDetail(conversation);
}

// A thread is named by the question that started it; the stored title is only
// used once it has been set to something other than the placeholder.
export function conversationDisplayTitle(conversation) {
  const stored = String(conversation?.title || "").trim();
  if (stored && stored !== "Nová konverzace") {
    return stored;
  }
  const firstUser = (conversation?.messages || []).find((message) => message.role === "user");
  const fromFirstQuestion = firstUser?.content ? shortenText(firstUser.content, 64) : "";
  return fromFirstQuestion || "Nová konverzace";
}

const CONVERSATION_GROUPS = [
  { id: "today", label: "Dnes" },
  { id: "week", label: "Tento týden" },
  { id: "older", label: "Starší" },
];

function conversationGroupId(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "older";
  }
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (date >= startOfToday) {
    return "today";
  }
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfWeek.getDate() - 6);
  return date >= startOfWeek ? "week" : "older";
}

// The date group already carries the day, so a row only needs the part the
// group does not say.
function formatConversationTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  try {
    return conversationGroupId(timestamp) === "today"
      ? date.toLocaleTimeString("cs-CZ", { hour: "2-digit", minute: "2-digit" })
      : date.toLocaleDateString("cs-CZ", { day: "2-digit", month: "2-digit", year: "numeric" });
  } catch {
    return "";
  }
}

function renderConversationList(conversations) {
  if (!conversations.length) {
    conversationList.innerHTML = `<p class="conversation-list-empty">Zatím tu nejsou žádné konverzace.</p>`;
    return;
  }
  const grouped = new Map(CONVERSATION_GROUPS.map((group) => [group.id, []]));
  for (const entry of conversations) {
    grouped.get(conversationGroupId(entry.updatedAt || entry.createdAt))?.push(entry);
  }
  conversationList.innerHTML = CONVERSATION_GROUPS.filter((group) => grouped.get(group.id).length)
    .map((group) => {
      const items = grouped
        .get(group.id)
        .map((entry) => {
          const title = conversationDisplayTitle(entry);
          const lastAssistant = [...(entry.messages || [])].reverse().find((message) => message.role === "assistant");
          const summary = lastAssistant?.content ? shortenText(lastAssistant.content, 72) : "Bez odpovědi";
          return `
            <div class="conversation-item-row">
              <button class="conversation-item ${entry.id === appState.selectedConversationId ? "active" : ""}" type="button" data-conversation-id="${entry.id}">
                <strong>${escapeHtml(title)}</strong>
                <span class="conversation-item-preview">${escapeHtml(summary)}</span>
                <span class="conversation-item-time">${escapeHtml(formatConversationTime(entry.updatedAt || entry.createdAt))}</span>
              </button>
              <button class="conversation-item-delete" type="button" data-delete-conversation-id="${entry.id}" title="Smazat konverzaci" aria-label="Smazat konverzaci „${escapeHtml(title)}“">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4.5 6.5h15"></path>
                  <path d="M9.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v1.5"></path>
                  <path d="M6.5 6.5 7.4 19a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12.5"></path>
                </svg>
              </button>
            </div>
          `;
        })
        .join("");
      return `
        <div class="conversation-list-group">
          <div class="conversation-list-group-label">${escapeHtml(group.label)}</div>
          ${items}
        </div>
      `;
    })
    .join("");
}

function renderConversationDetail(conversation) {
  const messages = conversation?.messages || [];
  const settingsUsable = Boolean(
    effectiveConversationSettings(conversation?.settings, currentMainSettings()),
  );
  const settingsCurrent = hasCurrentConversationSettings(conversation?.settings);
  if (!settingsUsable) {
    setConversationSettingsPopover(false);
  }
  if (conversationCompatibilityStatus) {
    conversationCompatibilityStatus.hidden = settingsCurrent;
  }
  if (conversationQuestion) {
    conversationQuestion.disabled = !settingsUsable;
  }
  if (conversationSubmitButton) {
    conversationSubmitButton.disabled = !settingsUsable || activeConversationController !== null;
  }
  if (conversationSettingsToggle) {
    conversationSettingsToggle.disabled = !settingsUsable;
  }
  if (conversationRewriteQuery) {
    conversationRewriteQuery.disabled = !settingsUsable;
  }
  const assistantIndexes = assistantMessageIndexes(messages);
  const latestAssistantIndex = assistantIndexes.length ? assistantIndexes[assistantIndexes.length - 1] : null;
  if (conversationRewriteQuery) {
    conversationRewriteQuery.checked = conversationRewriteEnabled(conversation);
  }

  const questionCount = messages.filter((message) => message.role === "user").length;
  conversationMeta.innerHTML = `
    <div class="conversation-header-main">
      <h2>${escapeHtml(conversationDisplayTitle(conversation))}</h2>
      <p class="conversation-header-copy">
        ${messages.length ? `${questionCount} dotazů v této konverzaci` : "Začni první otázkou."}
      </p>
    </div>
  `;

  if (!messages.length) {
    conversationMessageList.innerHTML = `<p class="conversation-empty">Zatím tu nic není. Polož první otázku a pak na ni můžeš plynule navazovat.</p>`;
  } else {
    // Every streamed delta lands here, so a panel the reader folded or scrolled
    // back up must survive the rebuild — within the same conversation only.
    const sameConversation = conversationMessageList.dataset.conversationId === String(conversation?.id);
    const reasoningPanels = sameConversation ? captureReasoningPanels(conversationMessageList) : new Map();
    const scrollToEnd = !sameConversation || appState.conversationScrollToEndOnRender;
    appState.conversationScrollToEndOnRender = false;
    updateFollowingBottom(
      conversationMessages,
      () => {
        conversationMessageList.dataset.conversationId = String(conversation?.id);
        conversationMessageList.innerHTML = messages
          .map((message, index) =>
            renderConversationMessage(
              message,
              index,
              index === latestAssistantIndex ? conversation.conversation_summary || "" : "",
            ))
          .join("");
        restoreReasoningPanels(conversationMessageList, reasoningPanels);
      },
      { force: scrollToEnd },
    );
  }

  updateConversationChips(conversation);
  renderConversationTurnRail(conversation?.id, messages);
  renderConversationSelectedTurn(conversation);
}

function renderConversationTurnRail(conversationId, messages) {
  if (!conversationTurnRailMarks) {
    return;
  }
  const items = conversationTurnRailItems(messages);
  const signature = turnRailSignature(conversationId, messages);
  if (signature === conversationTurnRailSignature) {
    return;
  }
  conversationTurnRailSignature = signature;
  conversationTurnRailMarks.innerHTML = items.map((item) => {
    const question = item.question || `${item.answerNumber}. odpověď`;
    return `
      <button
        class="conversation-turn-mark"
        type="button"
        data-conversation-assistant-index="${item.assistantIndex}"
        data-conversation-user-index="${item.userIndex}"
        title="${escapeHtml(question)}"
        aria-label="${item.answerNumber}. odpověď: ${escapeHtml(question)}"
        aria-current="false"
      ><span>${item.answerNumber}</span></button>
    `;
  }).join("");
}

export function setConversationSourcesCollapsed(collapsed, { focus = false } = {}) {
  conversationSourcesCollapsed = Boolean(collapsed);
  conversationView?.classList.toggle("conversation-sources-collapsed", conversationSourcesCollapsed);
  if (conversationSourcesPanel) {
    conversationSourcesPanel.setAttribute("aria-hidden", conversationSourcesCollapsed ? "true" : "false");
  }
  if (conversationSourcesCollapse) {
    conversationSourcesCollapse.setAttribute("aria-expanded", conversationSourcesCollapsed ? "false" : "true");
  }
  if (conversationSourcesReopen) {
    conversationSourcesReopen.hidden = !conversationSourcesCollapsed;
    conversationSourcesReopen.setAttribute("aria-expanded", conversationSourcesCollapsed ? "false" : "true");
  }
  if (focus) {
    if (conversationSourcesCollapsed) {
      conversationSourcesReopen?.focus();
    } else {
      conversationSourcesCollapse?.focus();
    }
  }
}

// The source panel belongs to one answer, not to the thread: it follows the
// selected turn so a citation in an older answer resolves against that answer's
// own cards. Splitting this out of renderConversationDetail also means a
// citation click can rebind the panel without re-rendering (and detaching) the
// message the click came from.
function renderConversationSelectedTurn(conversation) {
  const binding = conversationSourcesBinding(
    conversation?.messages || [],
    appState.conversationSelectedAssistantIndex,
  );
  const selectedAssistant = binding.message || undefined;
  const selectedSources = selectedAssistant?.sources?.length
    ? selectedAssistant.sources
    : chunksToSources(selectedAssistant?.retrieved_chunks || []);
  const selectedChunks = selectedAssistant?.retrieved_chunks || [];

  if (conversationSourcesHeading) {
    conversationSourcesHeading.textContent = binding.heading;
  }
  if (conversationSourcesLatest) {
    conversationSourcesLatest.hidden = binding.isLatest;
  }
  markSelectedConversationTurn(binding.selectedIndex, binding.answerCount > 1);
  renderConversationSourceCards(selectedAssistant, selectedSources, selectedChunks);
  renderConversationRetrievalInfo(selectedAssistant);
}

// Marked in the thread only once there is more than one answer to tell apart.
function markSelectedConversationTurn(selectedIndex, showMarker) {
  if (!conversationMessageList) {
    return;
  }
  for (const marked of conversationMessageList.querySelectorAll(".conversation-message.sources-selected")) {
    marked.classList.remove("sources-selected");
  }
  for (const mark of conversationTurnRailMarks?.querySelectorAll(".conversation-turn-mark") || []) {
    const active = Number(mark.dataset.conversationAssistantIndex) === selectedIndex;
    mark.classList.toggle("active", active);
    mark.setAttribute("aria-current", active ? "true" : "false");
  }
  if (!showMarker || selectedIndex === null) {
    return;
  }
  conversationMessageList
    .querySelector(`.conversation-message[data-message-index="${selectedIndex}"]`)
    ?.classList.add("sources-selected");
}

// Pass null to go back to the latest answer.
function selectConversationAssistantTurn(messageIndex) {
  const conversation = ensureSelectedConversation();
  const messages = conversation?.messages || [];
  if (messageIndex !== null && messages[messageIndex]?.role !== "assistant") {
    return;
  }
  if (appState.conversationSelectedAssistantIndex === messageIndex) {
    return;
  }
  appState.conversationSelectedAssistantIndex = messageIndex;
  // Each answer settles its own panel view; don't carry the previous one over.
  appState.conversationSourcesView = null;
  renderConversationSelectedTurn(conversation);
}

// Same panel machinery as the main page, driven by conversationSourcesView so
// the two cannot drift apart. Split out so the view toggles can re-render just
// the source column instead of the whole conversation detail.
function renderConversationSourceCards(selectedAssistant, sources, chunks) {
  const combined = withOmittedChunks(sources, chunks, selectedAssistant?.omitted_chunks || []);
  const orderedCitationIds = extractOrderedCitationIds(selectedAssistant?.content || "");
  if (!appState.conversationSourcesView) {
    appState.conversationSourcesView = completedSourcesView(
      createSourcesView({ canFlip: Boolean(selectedAssistant) }),
      orderedCitationIds,
    );
  }
  const layout = layoutSources(combined.sources, appState.conversationSourcesView, {
    orderedCitationIds,
    omittedCitationIds: combined.omittedCitationIds,
  });
  if (conversationSourcesReopenCount) {
    conversationSourcesReopenCount.textContent = String(combined.sources.length);
  }
  renderSourceCards(
    conversationSources,
    combined.sources,
    combined.chunks,
    conversationRetrievalQuery(selectedAssistant, conversationQuestion.value),
    layout,
    "conversation-source",
    (patch) => {
      appState.conversationSourcesView = { ...appState.conversationSourcesView, ...patch };
      renderConversationSourceCards(selectedAssistant, sources, chunks);
    },
  );
}

function conversationOriginalQuestion(message, fallback = "") {
  return message?.original_question || message?.question || fallback || "";
}

function conversationRetrievalQuery(message, fallback = "") {
  return message?.retrieval_query || conversationOriginalQuestion(message, fallback);
}

function renderConversationRetrievalInfo(message) {
  if (!conversationRetrievalInfo) {
    return;
  }
  if (!message) {
    conversationRetrievalInfo.hidden = true;
    conversationRetrievalInfo.innerHTML = "";
    return;
  }
  const originalQuestion = conversationOriginalQuestion(message);
  const retrievalQuery = conversationRetrievalQuery(message);
  const rewriteView = conversationQueryRewriteView(message);
  if ((!originalQuestion && !retrievalQuery) || (!rewriteView.showQueries && !rewriteView.skippedMessage)) {
    conversationRetrievalInfo.hidden = true;
    conversationRetrievalInfo.innerHTML = "";
    return;
  }
  conversationRetrievalInfo.hidden = false;
  if (!rewriteView.showQueries) {
    conversationRetrievalInfo.innerHTML = `<p>${escapeHtml(rewriteView.skippedMessage)}</p>`;
    return;
  }
  conversationRetrievalInfo.innerHTML = `
    <div class="conversation-retrieval-info-row">
      <span>Původní dotaz</span>
      <strong>${escapeHtml(originalQuestion || retrievalQuery)}</strong>
    </div>
    <div class="conversation-retrieval-info-row">
      <span>Dotaz pro vyhledávání</span>
      <strong>${escapeHtml(retrievalQuery || originalQuestion)}</strong>
    </div>
    ${rewriteView.rewritten ? `<p>Dotaz byl upraven pro lepší vyhledání zdrojů.</p>` : ""}
    ${rewriteView.unchangedMessage ? `<p>${escapeHtml(rewriteView.unchangedMessage)}</p>` : ""}
  `;
}

export function retrievalInfoFromEvent(data = {}, fallbackQuestion = "", previous = null) {
  const originalQuestion = data.original_question || data.question || previous?.original_question || fallbackQuestion || "";
  const retrievalQuery = data.retrieval_query || previous?.retrieval_query || originalQuestion;
  const rewritten =
    data.retrieval_query_was_rewritten === true
      ? true
      : data.retrieval_query_was_rewritten === false
        ? false
        : previous?.retrieval_query_was_rewritten === true;
  return {
    original_question: originalQuestion,
    retrieval_query: retrievalQuery,
    retrieval_query_was_rewritten: rewritten,
    retrieval_query_rewrite_attempted:
      data.retrieval_query_rewrite_attempted === true
        ? true
        : data.retrieval_query_rewrite_attempted === false
          ? false
          : previous?.retrieval_query_rewrite_attempted === true,
    retrieval_query_rewrite_skip_reason:
      data.retrieval_query_rewrite_skip_reason ?? previous?.retrieval_query_rewrite_skip_reason ?? null,
  };
}

function renderConversationMessage(message, index = 0, conversationSummary = "") {
  const roleLabel = message.role === "assistant" ? "Avatar" : "Ty";
  const messageClass = message.role === "assistant" ? "assistant" : "user";
  const body =
    message.role === "assistant"
      ? renderMarkdown(message.content || "", message.sources || [], "conversation-source")
      : `<p>${escapeHtml(message.content || "")}</p>`;
  const metaParts = [];
  if (message.role === "assistant" && message.model_used) {
    metaParts.push(
      `<span title="${escapeHtml(rawModelUsageLabel(message.model_used, message.upstream_model))}">${escapeHtml(formatModelUsageLabel(message.model_used, message.upstream_model))}</span>`,
    );
  }
  if (message.role === "assistant" && message.cache_hit) {
    metaParts.push(`<span title="Odpověď byla uložená z dřívějšího stejného dotazu, model se znovu neptal.">z mezipaměti</span>`);
  } else if (message.role === "assistant" && message.response_time_seconds) {
    metaParts.push(`${escapeHtml(message.response_time_seconds)}s`);
  }
  const budgetWarnings =
    message.role === "assistant" && message.chunk_budget_warnings?.length
      ? `<div class="budget-note conversation-budget-note">${message.chunk_budget_warnings
          .map((warning) => `<p>${escapeHtml(warning)}</p>`)
          .join("")}</div>`
      : "";
  const contextStatus =
    message.role === "assistant" ? renderConversationContextStatus(message, conversationSummary) : "";
  const reasoningBlock =
    message.role === "assistant" && (message.reasoning || "").trim()
      ? `<details class="reasoning-panel" data-reasoning-index="${index}" data-reasoning-streaming="${message.reasoning_streaming ? "1" : "0"}"${message.reasoning_streaming ? " open" : ""}>
          <summary>Uvažování modelu</summary>
          <pre class="reasoning-text">${escapeHtml(message.reasoning)}</pre>
        </details>`
      : "";
  const copyActions =
    message.role === "assistant" && (message.content || "").trim()
      ? `<div class="answer-actions">
          <button type="button" class="ghost-button" data-copy-scope="conversation">Kopírovat odpověď</button>
          ${(message.sources || []).length ? `<button type="button" class="ghost-button" data-copy-scope="conversation" data-copy-sources="1">Kopírovat se zdroji</button>` : ""}
          <span class="copy-status" role="status" aria-live="polite"></span>
        </div>`
      : "";
  return `
    <article class="conversation-message ${messageClass}" data-message-index="${index}">
      <div class="conversation-message-label">${roleLabel}</div>
      ${reasoningBlock}
      <div class="conversation-message-body">${body}</div>
      ${budgetWarnings}
      ${contextStatus}
      ${copyActions}
      ${metaParts.length ? `<div class="conversation-message-meta">${metaParts.join(" · ")}</div>` : ""}
    </article>
  `;
}

function renderConversationContextStatus(message, conversationSummary = "") {
  const budget = message.token_budget;
  const summary = conversationSummary || "";
  if (!budget && !summary) {
    return "";
  }

  const usedChunks = Number(budget?.used_chunk_count ?? 0);
  const omittedChunks = Number(budget?.omitted_chunk_count ?? 0);
  const trimmedChunks = Number(budget?.trimmed_chunk_count ?? 0);
  const totalChunks = usedChunks + omittedChunks;
  const sourceText =
    totalChunks > 0
      ? `${usedChunks}/${totalChunks} chunků posláno`
      : budget
        ? "bez zdrojových chunků"
        : "stav kontextu";
  const foldedMessages = Number(message?.conversation_compacted_through) || 0;
  const compressionText = foldedMessages
    ? `${foldedMessages} starších zpráv ve shrnutí`
    : budget?.conversation_summary_used || summary
      ? "použito shrnutí starší konverzace"
      : "bez komprese";
  const visibleParts = [sourceText, compressionText];
  if (trimmedChunks > 0) {
    visibleParts.push(`${trimmedChunks} zkráceno`);
  }
  const budgetView = tokenBudgetView(budget, { foldedMessages, conversationSummary: summary });
  const totalInputTokens = budgetView?.totalInput ?? null;
  const usagePercent = budgetView?.windowUsagePercent ?? null;
  if (totalInputTokens !== null) {
    visibleParts.unshift(`${totalInputTokens} tokenů vstup`);
  }

  const budgetDetails = renderTokenBudgetDetails(budget, {
    conversationSummary: summary,
    foldedMessages,
    className: "conversation-context-details",
    showCompactionThreshold: true,
  });

  return `
    <div class="conversation-context-status">
      <div class="conversation-context-line">
        ${
          usagePercent === null
            ? `<span>Kontext</span>`
            : `<span class="context-usage-ring" style="--context-used: ${escapeHtml(usagePercent)}%"><span>${escapeHtml(usagePercent)}%</span></span>`
        }
        <strong>${visibleParts.map((part) => escapeHtml(part)).join(" · ")}</strong>
      </div>
      ${budgetDetails}
    </div>
  `;
}

export function initConversationView() {
  conversationSourcesLatest?.addEventListener("click", () => {
    selectConversationAssistantTurn(null);
  });
  conversationSourcesCollapse?.addEventListener("click", () => setConversationSourcesCollapsed(true, { focus: true }));
  conversationSourcesReopen?.addEventListener("click", () => setConversationSourcesCollapsed(false, { focus: true }));
  conversationTurnRail?.addEventListener("click", (event) => {
    const mark = event.target.closest("[data-conversation-assistant-index]");
    if (!mark) {
      return;
    }
    const target = conversationTurnTarget(mark.dataset);
    if (!target) {
      return;
    }
    selectConversationAssistantTurn(target.assistantIndex);
    conversationMessageList
      ?.querySelector(`.conversation-message[data-message-index="${target.scrollIndex}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  conversationList?.addEventListener("click", (event) => {
    const deleteButton = event.target.closest("[data-delete-conversation-id]");
    if (deleteButton) {
      deleteConversation(Number(deleteButton.dataset.deleteConversationId));
      return;
    }
    const item = event.target.closest("[data-conversation-id]");
    if (item) {
      selectConversation(Number(item.dataset.conversationId));
    }
  });

  // A citation click rebinds the panel to the turn it was clicked in, before the
  // shared citation handler looks for the card to highlight. This listener sits on
  // the message stream, so it runs first on the way up to that document handler.
  conversationMessages?.addEventListener("click", (event) => {
    const trigger = event.target.closest(".footnote-ref a");
    if (!trigger) {
      return;
    }
    const index = Number(trigger.closest(".conversation-message")?.dataset.messageIndex);
    if (Number.isInteger(index)) {
      selectConversationAssistantTurn(index);
    }
  });
}
