// Source cards and the panels holding them: the main sources panel with its order and uncited
// controls, the baseline comparison and the query-term highlights in the excerpts.
import { safeHttpUrl } from "../safe-url.js";
import {
  CITATION_ORDER,
  RETRIEVED_ORDER,
  completedSourcesView,
  createSourcesView,
  extractOrderedCitationIds,
  layoutSources,
  sourceCardLabel,
  sourceScoreParts,
} from "../sources-panel.js";
import { sourcePanelPresentation } from "../ui-state.js";
import { escapeHtml } from "../util.js";
import { renderBudgetNotes, renderQueryUsedInfo } from "./answer-view.js";
import { applyCitationHighlights } from "./citations-view.js";
import { baselineSourcesEl, question, sourcesEl } from "./dom.js";
import { appState } from "./state.js";

const shellEl = document.querySelector(".shell");
const msearchRescoreNote = document.querySelector("#msearchRescoreNote");
const sourcesPanel = document.querySelector("#sourcesPanel");
const sourcesBody = document.querySelector("#sourcesBody");
const sourcesCount = document.querySelector("#sourcesCount");
const sourcesCollapseButton = document.querySelector("#sourcesCollapse");
const sourcesReopenButton = document.querySelector("#sourcesReopen");
const sourcesReopenCount = document.querySelector("#sourcesReopenCount");
const baselineColumnEl = document.querySelector("#baselineColumn");
const rerankedColumnTitleEl = document.querySelector("#rerankedColumnTitle");
const toggleBaselineBtn = document.querySelector("#toggleBaseline");

let lastMainSourcesLayout = null;

// The baseline column is a rank-vs-rank comparison, so it never flips.
const STATIC_SOURCES_VIEW = createSourcesView({ canFlip: false, complete: true });

export function chunksToSources(chunks) {
  return chunks.map((chunk) => ({
    citation_id: chunk.citation_id,
    chunk_id: chunk.chunk_id,
    source_kind: chunk.metadata?.source_kind,
    title: chunk.metadata?.title,
    source_path: chunk.metadata?.source_path,
    source_path_display: chunk.metadata?.source_path_display,
    page_number: chunk.metadata?.page_number,
    url: chunk.metadata?.url,
    document_url: chunk.metadata?.document_url,
    source_url: chunk.metadata?.source_url,
    source_name: chunk.metadata?.source_name,
    source_citation: chunk.metadata?.source_citation,
    score: chunk.score,
  }));
}

// Chunks the token budget dropped are shown as ordinary cards inside the
// uncited group, badged, rather than buried in a separate details block: "the
// model did not cite it" and "the model never saw it" are different facts.
export function withOmittedChunks(sources, chunks, omittedChunks) {
  const omitted = omittedChunks || [];
  return {
    sources: (sources || []).concat(chunksToSources(omitted)),
    chunks: (chunks || []).concat(omitted),
    omittedCitationIds: omitted.map((chunk) => chunk.citation_id).filter(Boolean),
  };
}

export function updateMainSourcesPanel(layout = lastMainSourcesLayout) {
  lastMainSourcesLayout = layout;
  const count = layout?.entries?.length || 0;
  const presentation = sourcePanelPresentation(count, appState.mainSourcesCollapsed);
  if (!presentation.hasSources) {
    appState.mainSourcesCollapsed = false;
  }
  if (sourcesPanel) {
    sourcesPanel.hidden = presentation.panelHidden;
  }
  if (sourcesBody) {
    sourcesBody.hidden = presentation.bodyHidden;
  }
  if (sourcesReopenButton) {
    sourcesReopenButton.hidden = presentation.reopenHidden;
    sourcesReopenButton.setAttribute("aria-expanded", presentation.isCollapsed ? "false" : "true");
    sourcesReopenButton.setAttribute("aria-label", `Zobrazit ${presentation.label.toLowerCase()}`);
  }
  if (sourcesCollapseButton) {
    sourcesCollapseButton.setAttribute("aria-expanded", presentation.isCollapsed ? "false" : "true");
  }
  if (sourcesCount) {
    sourcesCount.textContent = presentation.hasSources ? `(${presentation.count})` : "";
  }
  if (sourcesReopenCount) {
    sourcesReopenCount.textContent = String(presentation.count);
  }
  shellEl?.classList.toggle("has-sources", presentation.hasSources);
  shellEl?.classList.toggle("sources-collapsed", presentation.isCollapsed);
}

function setMainSourcesCollapsed(collapsed) {
  appState.mainSourcesCollapsed = Boolean(collapsed);
  updateMainSourcesPanel();
  if (appState.mainSourcesCollapsed) {
    sourcesReopenButton?.focus();
  } else {
    sourcesCollapseButton?.focus();
  }
}

export function renderSources(sources, chunks, answerText = appState.streamedAnswerText) {
  renderQueryUsedInfo();
  const combined = withOmittedChunks(sources, chunks, appState.currentOmittedChunks);
  const layout = layoutSources(combined.sources, appState.mainSourcesView, {
    orderedCitationIds: extractOrderedCitationIds(answerText),
    omittedCitationIds: combined.omittedCitationIds,
  });
  updateMainSourcesPanel(layout);
  renderSourceCards(
    sourcesEl,
    combined.sources,
    combined.chunks,
    appState.currentRetrievalQuery || question.value,
    layout,
    "main-source",
    (patch) => {
      appState.mainSourcesView = { ...appState.mainSourcesView, ...patch };
      renderSources(sources, chunks, answerText);
    },
  );
  renderBudgetNotes(sourcesEl, appState.currentBudgetWarnings, appState.currentOmittedChunks, appState.currentTokenBudget, appState.currentConversationSummary);
  renderBaselineComparison();
}

// Settle the main panel once a stream finishes cleanly: flip to citation order
// and collapse the uncited group. Never called for an aborted or errored stream,
// where the citation set is incomplete.
export function completeMainSources(sources, chunks, answerText) {
  appState.mainSourcesView = completedSourcesView(appState.mainSourcesView, extractOrderedCitationIds(answerText));
  renderSources(sources, chunks, answerText);
}

export function renderBaselineComparison() {
  // Server-side mSearch rescoring returns only the reordered list, so there is no
  // baseline to compare — just confirm it ran with a small note.
  msearchRescoreNote.hidden = !(appState.currentMsearchRescoreUsed && appState.currentAnswerSources.length > 0);
  const hasBaseline = Array.isArray(appState.currentBaselineChunks) && appState.currentBaselineChunks.length > 0;
  toggleBaselineBtn.hidden = !hasBaseline;
  if (!hasBaseline) {
    appState.baselineVisible = false;
  }
  const show = hasBaseline && appState.baselineVisible;
  baselineColumnEl.hidden = !show;
  rerankedColumnTitleEl.hidden = !show;
  toggleBaselineBtn.setAttribute("aria-expanded", show ? "true" : "false");
  toggleBaselineBtn.textContent = show
    ? "Skrýt pořadí bez re-rankingu"
    : "Porovnat s pořadím bez re-rankingu";
  if (show) {
    const baselineSources = chunksToSources(appState.currentBaselineChunks);
    renderSourceCards(
      baselineSourcesEl,
      baselineSources,
      appState.currentBaselineChunks,
      appState.currentRetrievalQuery || question.value,
      layoutSources(baselineSources, STATIC_SOURCES_VIEW),
      "baseline-source",
    );
  } else {
    baselineSourcesEl.innerHTML = "";
  }
}

const CITE_TOGGLE_TITLE = "Zvýraznit místa v odpovědi, kde je zdroj citován";
const SOURCES_PROVISIONAL_ORDER_NOTE =
  "Zdroje jsou zatím řazené podle relevance vyhledávání; po dokončení odpovědi se seřadí podle citací.";

// Top slot of the panel: the provisional-order notice while the answer streams,
// then either the order toggle or — when nothing was cited — the reason why the
// panel did not reorder.
function sourcesOrderControlHtml(layout) {
  if (layout.showNotice) {
    return `<p class="sources-order-note">${escapeHtml(SOURCES_PROVISIONAL_ORDER_NOTE)}</p>`;
  }
  if (layout.showNoCitationsNotice) {
    return `<p class="sources-order-note sources-order-note-warning">Odpověď necituje žádný zdroj.</p>`;
  }
  if (!layout.showOrderToggle) {
    return "";
  }
  const label =
    layout.order === CITATION_ORDER ? "Seřadit podle relevance" : "Seřadit podle citací";
  return `<button type="button" class="ghost-button sources-order-toggle">${escapeHtml(label)}</button>`;
}

// Bottom slot: the uncited group's disclosure. Only meaningful in citation order.
function sourcesUncitedControlHtml(layout) {
  if (!layout.showUncitedToggle) {
    return "";
  }
  const label = layout.hiddenCount
    ? `Zobrazit necitované zdroje (${layout.uncitedCount})`
    : "Skrýt necitované";
  return `<button type="button" class="ghost-button sources-uncited-toggle">${escapeHtml(label)}</button>`;
}

/**
 * Render one sources panel.
 *
 * `layout` comes from `layoutSources` and carries the whole view
 * decision (order, which cards are visible, which are cited).
 * `onViewChange` receives a patch for the caller's own view state; panels that
 * have no controls (the baseline column, history) simply omit it.
 */
export function renderSourceCards(container, sources, chunks, highlightQuery, layout, idPrefix = "source", onViewChange = null) {
  if (!sources.length) {
    container.textContent = "Žádné zdroje nebyly vráceny.";
    applyCitationHighlights();
    return;
  }
  const highlightTerms = extractHighlightTerms(highlightQuery);
  const chunkById = new Map((chunks || []).map((chunk) => [chunk.chunk_id, chunk]));
  const cards = layout.visible
    .map((entry) => {
      const source = entry.source;
      const chunk = chunkById.get(source.chunk_id);
      const title = escapeHtml(source.title || "Neznámý dokument");
      // mSearch ids are storage paths (version folder, `_page_N` suffix) that
      // mean nothing next to the title; the card keeps only the page and links.
      const path =
        source.source_kind === "msearch"
          ? ""
          : escapeHtml(source.source_path_display || trimSourcePath(source.source_path || ""));
      const page = source.page_number ? `str. ${escapeHtml(source.page_number)}` : "";
      const citationText = source.source_citation || chunk?.metadata?.source_citation || "";
      const citationLine = citationText ? `<p class="source-citation">${escapeHtml(citationText)}</p>` : "";
      const documentUrl = safeHttpUrl(source.document_url) || safeHttpUrl(source.url);
      const sourceUrl = source.source_url && source.source_url !== documentUrl ? safeHttpUrl(source.source_url) : "";
      const url = documentUrl ? `<a href="${escapeHtml(documentUrl)}" target="_blank" rel="noreferrer">Dokument</a>` : "";
      const metaUrl = sourceUrl ? `<a href="${escapeHtml(sourceUrl)}" target="_blank" rel="noreferrer">Zdroj</a>` : "";
      const locationLine = [path, page, url, metaUrl].filter(Boolean).join(" · ");
      const fullText = chunk?.text || "";
      const excerptText = fullText.slice(0, 420);
      const excerpt = highlightText(excerptText, highlightTerms);
      const fullChunk = highlightText(fullText, highlightTerms);
      const canExpand = fullText.length > 420;
      const citationId = entry.citationId;
      const scoreLine = sourceScoreParts(source, chunk).join(" · ");
      const isUsed = entry.cited;
      // `cited-source` is the fact (click target, cite toggle); `used-source` is
      // the green, painted only where it tells the cited from the uncited.
      const citedClass = isUsed ? " cited-source" : "";
      const usedClass = isUsed && layout.highlightCited ? " used-source" : "";
      const budgetStatus = chunk?.metadata?.budget_status || "";
      const trimmedBadge = budgetStatus === "trimmed" ? `<span class="source-badge">zkráceno pro prompt</span>` : "";
      // The model never saw this chunk, which is a stronger statement than "did
      // not cite it" — worth its own badge rather than blending into the group.
      const omittedBadge = entry.omitted ? `<span class="source-badge">vynecháno z promptu</span>` : "";
      const originalText = chunk?.metadata?.original_text || "";
      // The label is the id the answer cites (`[Z3]`). Its button toggles the
      // highlight while the answer cites this source; otherwise it is disabled
      // and reads as plain text.
      const label = escapeHtml(sourceCardLabel(entry));
      const citeButton = label
        ? `<button type="button" class="source-cite-btn" aria-pressed="false" title="${CITE_TOGGLE_TITLE}"${isUsed ? "" : " disabled"}>${label}</button> `
        : "";
      return `
        <article class="source${citedClass}${usedClass}" id="${escapeHtml(idPrefix)}-${escapeHtml(citationId)}" data-citation-id="${escapeHtml(citationId)}">
          <strong>${citeButton}${title} ${trimmedBadge}${omittedBadge}</strong>
          ${citationLine}
          ${locationLine ? `<p>${locationLine}</p>` : ""}
          <p class="score">${escapeHtml(scoreLine)}</p>
          <p class="excerpt">${excerpt}${excerptText.length >= 420 ? "..." : ""}</p>
          ${
            canExpand
              ? `<details class="chunk-details">
                  <summary>Zobrazit celý úryvek</summary>
	                  <p class="full-chunk">${fullChunk}</p>
	                </details>`
	              : ""
	          }
          ${
            originalText
              ? `<details class="chunk-details">
                  <summary>Původní nalezený úryvek</summary>
                  <p class="full-chunk">${highlightText(originalText, highlightTerms)}</p>
                </details>`
              : ""
          }
        </article>
      `;
    })
    .join("");
  container.innerHTML = sourcesOrderControlHtml(layout) + cards + sourcesUncitedControlHtml(layout);
  if (onViewChange) {
    container.querySelector(".sources-order-toggle")?.addEventListener("click", () => {
      onViewChange({
        order: layout.order === CITATION_ORDER ? RETRIEVED_ORDER : CITATION_ORDER,
      });
    });
    container.querySelector(".sources-uncited-toggle")?.addEventListener("click", () => {
      onViewChange({ showUncited: layout.hiddenCount > 0 });
    });
  }
  applyCitationHighlights();
}

function trimSourcePath(path) {
  return String(path).replace(/^data\/raw\//, "");
}

function extractHighlightTerms(text) {
  const stopwords = new Set([
    "a",
    "aby",
    "ale",
    "ano",
    "asi",
    "bez",
    "by",
    "byl",
    "byla",
    "byli",
    "bylo",
    "co",
    "do",
    "ho",
    "i",
    "jak",
    "jaký",
    "jaká",
    "jaké",
    "jakou",
    "jako",
    "je",
    "jeho",
    "její",
    "jejich",
    "jen",
    "jsme",
    "jsou",
    "jste",
    "k",
    "kde",
    "kdo",
    "když",
    "má",
    "mají",
    "mezi",
    "mi",
    "mně",
    "na",
    "nad",
    "ne",
    "nebo",
    "než",
    "o",
    "od",
    "on",
    "ona",
    "oni",
    "po",
    "pod",
    "pro",
    "proč",
    "proto",
    "před",
    "při",
    "se",
    "si",
    "s",
    "tak",
    "také",
    "tato",
    "ten",
    "tento",
    "této",
    "to",
    "toho",
    "tom",
    "u",
    "už",
    "v",
    "ve",
    "vy",
    "z",
    "za",
    "ze",
  ]);
  const tokens = String(text)
    .toLocaleLowerCase("cs-CZ")
    .match(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu);
  if (!tokens) {
    return [];
  }
  return Array.from(new Set(tokens.filter((token) => token.length >= 4 && !stopwords.has(token)))).sort(
    (a, b) => b.length - a.length,
  );
}

function highlightText(text, terms) {
  if (!terms.length || !text) {
    return escapeHtml(text);
  }
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "giu");
  let lastIndex = 0;
  let result = "";

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const matchedText = match[0];
    result += escapeHtml(text.slice(lastIndex, start));
    result += `<mark class="source-highlight">${escapeHtml(matchedText)}</mark>`;
    lastIndex = start + matchedText.length;
  }

  result += escapeHtml(text.slice(lastIndex));
  return result;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function initSourceCards() {
  sourcesCollapseButton?.addEventListener("click", () => setMainSourcesCollapsed(true));
  sourcesReopenButton?.addEventListener("click", () => setMainSourcesCollapsed(false));

  toggleBaselineBtn.addEventListener("click", () => {
    appState.baselineVisible = !appState.baselineVisible;
    renderBaselineComparison();
  });
}
