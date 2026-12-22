// Citations on screen: used-source highlights, jumping between a citation and its source card, the
// highlighted markers of a selected source and the button that returns to the sentence.
import { createCitationReturn } from "../citation-return.js";
import { appState } from "./state.js";

export function updateUsedSourceHighlights(container, usedCitationIds) {
  const cards = Array.from(container.querySelectorAll(".source"));
  const citedCount = cards.filter((card) => usedCitationIds.has(card.dataset.citationId || "")).length;
  // Same rule as the rendered layout: the green only means something while some
  // card on screen is still uncited.
  const highlightCited = citedCount > 0 && citedCount < cards.length;
  for (const card of cards) {
    const citationId = card.dataset.citationId || "";
    const isUsed = usedCitationIds.has(citationId);
    card.classList.toggle("cited-source", isUsed);
    card.classList.toggle("used-source", isUsed && highlightCited);
    // A card can become cited mid-stream, so its toggle is enabled here rather
    // than only at render time.
    const toggle = card.querySelector(".source-cite-btn");
    if (toggle) {
      toggle.disabled = !isUsed;
    }
  }
  applyCitationHighlights();
}

function pulseSourceCardFromCitation(event) {
  const trigger = event.target.closest(".footnote-ref a");
  if (!trigger) {
    return;
  }
  const citationId = trigger.dataset.citationId || "";
  if (!citationId) {
    return;
  }
  // Pair the answer the citation was clicked in with the panel that answer's
  // cards live in, via the same scope table the reverse direction uses. The
  // conversation panel is a sibling of the thread, not a descendant, so it has
  // to be looked up by scope rather than searched under the click.
  const scope = CITATION_SCOPES.find((entry) => trigger.closest(entry.answerSelector));
  const sourceSelector = sourceCardSelector(citationId);
  const sourceCard = scope
    ? document.querySelector(`${scope.sourcesSelector} ${sourceSelector}`)
    : document.querySelector(sourceSelector);
  if (!sourceCard) {
    return;
  }
  event.preventDefault();
  sourceCard.classList.remove("source-pulse");
  void sourceCard.offsetWidth;
  sourceCard.classList.add("source-pulse");
  sourceCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
  window.setTimeout(() => {
    sourceCard.classList.remove("source-pulse");
  }, 1400);
  // Stacked, the sources are a long way below the sentence that cited them.
  if (stackedLayoutQuery.matches) {
    citationReturn.arm(trigger);
  }
}

// The width at which styles.css stacks the sources under the answer.
const stackedLayoutQuery = window.matchMedia("(max-width: 860px)");
const citationReturnButton = document.querySelector("#citationReturnButton");
const citationReturn = createCitationReturn({
  button: citationReturnButton,
  viewportHeight: () => window.innerHeight || document.documentElement.clientHeight,
});

// The reverse of pulseSourceCardFromCitation: clicking a source card lights up
// every superscript in the answer that cites it. Each scope pairs a panel of
// source cards with the answer those cards belong to; the conversation and
// history entries come first because their panels sit inside their own dialogs.
const CITATION_SCOPES = [
  {
    name: "conversation",
    sourcesSelector: ".conversation-sources-panel",
    answerSelector: "#conversationMessages",
  },
  { name: "history", sourcesSelector: "#historySources", answerSelector: ".history-answer" },
  { name: "main", sourcesSelector: ".sources-panel", answerSelector: "#answer" },
];

function escapeSelectorValue(value) {
  return typeof CSS !== "undefined" && CSS.escape ? CSS.escape(value) : value;
}

function sourceCardSelector(citationId) {
  return `.source[data-citation-id="${escapeSelectorValue(citationId)}"]`;
}

function citationScopeForCard(card) {
  return CITATION_SCOPES.find((scope) => card.closest(scope.sourcesSelector)) || null;
}

function citationMarkers(scope, citationId) {
  const answerRoot = document.querySelector(scope.answerSelector);
  if (!answerRoot) {
    return [];
  }
  return Array.from(
    answerRoot.querySelectorAll(`.footnote-ref a[data-citation-id="${escapeSelectorValue(citationId)}"]`),
  );
}

// Repaints the sticky highlight from activeCitation. Safe to call after any
// render — it clears first, and drops the selection if the card it pointed at is
// gone (new answer, closed dialog, source no longer cited).
export function applyCitationHighlights() {
  for (const marker of document.querySelectorAll(".footnote-ref a.citation-active")) {
    marker.classList.remove("citation-active");
  }
  for (const card of document.querySelectorAll(".source.active-source")) {
    card.classList.remove("active-source");
    card.querySelector(".source-cite-btn")?.setAttribute("aria-pressed", "false");
  }
  if (!appState.activeCitation) {
    return;
  }
  const scope = CITATION_SCOPES.find((entry) => entry.name === appState.activeCitation.scope);
  const card = scope
    ? document.querySelector(`${scope.sourcesSelector} ${sourceCardSelector(appState.activeCitation.citationId)}`)
    : null;
  if (!card || !card.classList.contains("cited-source")) {
    appState.activeCitation = null;
    return;
  }
  card.classList.add("active-source");
  card.querySelector(".source-cite-btn")?.setAttribute("aria-pressed", "true");
  for (const marker of citationMarkers(scope, appState.activeCitation.citationId)) {
    marker.classList.add("citation-active");
  }
}

export function setActiveCitation(next) {
  appState.activeCitation = next;
  applyCitationHighlights();
}

function isCitationMarkerVisible(marker, answerRoot) {
  const rect = marker.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  if (rect.bottom <= 0 || rect.top >= viewportHeight) {
    return false;
  }
  // The conversation transcript and history detail scroll inside their own box,
  // so a marker can sit in the viewport yet be clipped out of its container.
  const bounds = answerRoot.getBoundingClientRect();
  return rect.bottom > bounds.top && rect.top < bounds.bottom;
}

function scrollToFirstCitationMarker(scope, citationId) {
  const answerRoot = document.querySelector(scope.answerSelector);
  const markers = citationMarkers(scope, citationId);
  if (!answerRoot || !markers.length) {
    return;
  }
  if (markers.some((marker) => isCitationMarkerVisible(marker, answerRoot))) {
    return;
  }
  markers[0].scrollIntoView({ behavior: "smooth", block: "center" });
}

function toggleCitationHighlightFromSource(event) {
  const card = event.target.closest(".source");
  if (!card) {
    // Empty space inside a sources panel clears the highlight. Clicks elsewhere
    // leave it alone, so it survives scrolling and selecting text in the answer.
    if (appState.activeCitation && CITATION_SCOPES.some((scope) => event.target.closest(scope.sourcesSelector))) {
      setActiveCitation(null);
    }
    return;
  }
  // Let the card's own controls work, and ignore the click that ends a text
  // selection in the excerpt.
  if (event.target.closest("a, summary") || window.getSelection()?.isCollapsed === false) {
    return;
  }
  const citationId = card.dataset.citationId || "";
  const scope = citationScopeForCard(card);
  if (!citationId || !scope || !card.classList.contains("cited-source")) {
    return;
  }
  const isActive = appState.activeCitation?.scope === scope.name && appState.activeCitation.citationId === citationId;
  setActiveCitation(isActive ? null : { scope: scope.name, citationId });
  if (!isActive) {
    scrollToFirstCitationMarker(scope, citationId);
  }
}

export function initCitationsView() {
  document.addEventListener("click", pulseSourceCardFromCitation);
  document.addEventListener("click", toggleCitationHighlightFromSource);

  citationReturnButton.addEventListener("click", () => citationReturn.returnToMarker());
  // Capture catches the scrolling of the page and of dialogs' own scroll boxes.
  document.addEventListener("scroll", () => citationReturn.update(), { capture: true, passive: true });
}
