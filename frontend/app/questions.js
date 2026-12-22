// The question box: the prepared and random questions, keeping a managed question in step with the
// WP, and the welcome state with its examples.
import { wpTopicLabel } from "../ui-state.js";
import { escapeHtml } from "../util.js";
import { setActiveCitation } from "./citations-view.js";
import { form, question, questionStatus, submitButton, wpSelect } from "./dom.js";
import { clearAppliedQueryTransform } from "./query-transform.js";
import { appState } from "./state.js";
import { getWpConfig } from "./wp-select.js";

const predefinedQuestionWrap = document.querySelector("#predefinedQuestionWrap");
const predefinedQuestionButton = document.querySelector("#predefinedQuestionButton");
const predefinedQuestionList = document.querySelector("#predefinedQuestionList");
const randomQuestionButton = document.querySelector("#randomQuestionButton");
const answerPanel = document.querySelector("#answerPanel");
const answerWelcome = document.querySelector("#answerWelcome");
const answerWelcomeWp = document.querySelector("#answerWelcomeWp");
const answerWelcomeExamples = document.querySelector("#answerWelcomeExamples");
const answerWelcomeList = document.querySelector("#answerWelcomeList");
const answerWelcomeGuide = document.querySelector("#answerWelcomeGuide");

let welcomeDismissed = false;
// Prepared questions are static for a page load. Cache successful loads so a WP
// switch can identify whether the current text is managed without another
// request. These revisions guard asynchronous loads against stale UI updates.
export const predefinedQuestionsByWp = new Map();
const predefinedQuestionLoadsByWp = new Map();
let predefinedQuestionsRenderRevision = 0;

function closePredefinedQuestions() {
  if (!predefinedQuestionList) {
    return;
  }
  predefinedQuestionList.hidden = true;
  predefinedQuestionButton?.setAttribute("aria-expanded", "false");
}

function openPredefinedQuestions() {
  if (!predefinedQuestionList || !predefinedQuestionList.children.length) {
    return;
  }
  predefinedQuestionList.hidden = false;
  predefinedQuestionButton?.setAttribute("aria-expanded", "true");
}

async function questionsForWp(wpId) {
  if (predefinedQuestionsByWp.has(wpId)) {
    return { questions: predefinedQuestionsByWp.get(wpId), error: false };
  }
  if (predefinedQuestionLoadsByWp.has(wpId)) {
    return predefinedQuestionLoadsByWp.get(wpId);
  }

  const load = (async () => {
    try {
      const params = new URLSearchParams({ wp_id: wpId || "" });
      const response = await fetch(`questions?${params.toString()}`);
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || "Nepodařilo se načíst otázky.");
      }
      const questions = (data.questions || [])
        .map((item) => String(item).trim())
        .filter(Boolean);
      predefinedQuestionsByWp.set(wpId, questions);
      return { questions, error: false };
    } catch {
      return { questions: [], error: true };
    } finally {
      predefinedQuestionLoadsByWp.delete(wpId);
    }
  })();
  predefinedQuestionLoadsByWp.set(wpId, load);
  return load;
}

export function questionMatchesPreparedList(value, questions) {
  const normalized = String(value || "").trim();
  return Boolean(normalized) && questions.some((item) => item === normalized);
}

// Fills the "Připravené otázky" dropdown with the same question list used for
// random questions. It also inserts the first question initially and replaces
// a previous WP's prepared question on WP changes, while preserving custom text.
export async function loadPredefinedQuestions(
  wpId = wpSelect.value || "",
  {
    previousWpId = "",
    initializeQuestion = false,
    questionSnapshot = question.value,
    questionRevisionSnapshot = appState.questionEditRevision,
    managedQuestionSnapshot = appState.managedQuestion?.value === question.value,
  } = {},
) {
  if (!predefinedQuestionList) {
    return;
  }
  const renderRevision = ++predefinedQuestionsRenderRevision;
  closePredefinedQuestions();
  const destinationPromise = questionsForWp(wpId);
  const previousPromise = previousWpId && previousWpId !== wpId
    ? questionsForWp(previousWpId)
    : Promise.resolve({ questions: [], error: false });
  const [destination, previous] = await Promise.all([destinationPromise, previousPromise]);

  if (renderRevision !== predefinedQuestionsRenderRevision || appState.activeWpId !== wpId) {
    return;
  }

  if (destination.error || !destination.questions.length) {
    predefinedQuestionList.innerHTML =
      `<li class="predefined-question-empty">Žádné připravené otázky.</li>`;
  } else {
    predefinedQuestionList.innerHTML = destination.questions
      .map((q) => `<li role="option" title="${escapeHtml(q)}">${escapeHtml(q)}</li>`)
      .join("");
  }

  const questionUnchanged = appState.questionEditRevision === questionRevisionSnapshot
    && question.value === questionSnapshot;
  const initialEmptyQuestion = initializeQuestion && !String(questionSnapshot).trim();
  const initialQuestionStillPending = previousWpId
    && previousWpId !== wpId
    && questionRevisionSnapshot === 0
    && !String(questionSnapshot).trim();
  const previousPreparedQuestion = previousWpId
    && previousWpId !== wpId
    && questionMatchesPreparedList(questionSnapshot, previous.questions);
  if (
    questionUnchanged
    && (managedQuestionSnapshot || initialEmptyQuestion || initialQuestionStillPending || previousPreparedQuestion)
  ) {
    question.value = destination.questions[0] || "";
    appState.managedQuestion = { wpId, value: question.value };
    clearAppliedQueryTransform();
  }
  renderWelcomeState(wpId, destination.error ? [] : destination.questions);
}

const WELCOME_EXAMPLE_COUNT = 3;

export function dismissWelcome() {
  welcomeDismissed = true;
  if (answerWelcome) {
    answerWelcome.hidden = true;
  }
  if (answerWelcomeExamples) {
    answerWelcomeExamples.hidden = true;
  }
  if (answerWelcomeGuide) {
    answerWelcomeGuide.hidden = true;
  }
  if (answerPanel) {
    answerPanel.hidden = false;
  }
}

function renderWelcomeState(wpId, preparedQuestions = []) {
  if (!answerWelcome || welcomeDismissed) {
    return;
  }
  answerWelcome.hidden = false;
  if (answerWelcomeGuide) {
    answerWelcomeGuide.hidden = false;
  }
  if (answerWelcomeWp) {
    answerWelcomeWp.textContent = wpTopicLabel(getWpConfig(wpId)?.label);
  }
  const currentQuestion = question.value.trim();
  const examples = preparedQuestions
    .filter((item) => item.trim() && item.trim() !== currentQuestion)
    .slice(0, WELCOME_EXAMPLE_COUNT);
  if (answerWelcomeExamples) {
    answerWelcomeExamples.hidden = examples.length === 0;
  }
  if (answerWelcomeList) {
    answerWelcomeList.innerHTML = examples
      .map((item) => `<li><button type="button" class="answer-welcome-example">${escapeHtml(item)}</button></li>`)
      .join("");
  }
}

export function initQuestions() {
  question.addEventListener("input", () => {
    appState.questionEditRevision += 1;
    appState.managedQuestion = null;
    clearAppliedQueryTransform();
    questionStatus.hidden = true;
  });

  randomQuestionButton.addEventListener("click", async () => {
    randomQuestionButton.disabled = true;
    questionStatus.hidden = false;
    questionStatus.className = "status";
    questionStatus.textContent = "Vybírám náhodnou otázku...";
    const requestedWpId = appState.activeWpId;
    const questionRevisionSnapshot = appState.questionEditRevision;
    try {
      const params = new URLSearchParams({ wp_id: requestedWpId });
      const response = await fetch(`questions/random?${params.toString()}`);
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || "Nepodařilo se vybrat náhodnou otázku.");
      }
      if (appState.activeWpId !== requestedWpId || appState.questionEditRevision !== questionRevisionSnapshot) {
        questionStatus.hidden = true;
        questionStatus.textContent = "";
        return;
      }
      question.value = data.question || "";
      appState.questionEditRevision += 1;
      appState.managedQuestion = { wpId: requestedWpId, value: question.value };
      clearAppliedQueryTransform();
      question.focus();
      questionStatus.textContent = "Náhodná otázka je vložená. Spusť odpověď tlačítkem Odpovědět.";
    } catch (error) {
      questionStatus.className = "status error";
      questionStatus.textContent = error.message;
    } finally {
      randomQuestionButton.disabled = false;
    }
  });

  answerWelcomeList?.addEventListener("click", (event) => {
    const button = event.target.closest(".answer-welcome-example");
    if (!button) {
      return;
    }
    question.value = button.textContent || "";
    appState.questionEditRevision += 1;
    appState.managedQuestion = { wpId: appState.activeWpId, value: question.value };
    clearAppliedQueryTransform();
    form.requestSubmit(submitButton);
  });

  predefinedQuestionButton?.addEventListener("click", () => {
    if (predefinedQuestionList?.hidden) {
      openPredefinedQuestions();
    } else {
      closePredefinedQuestions();
    }
  });

  predefinedQuestionList?.addEventListener("click", (event) => {
    const item = event.target.closest("li");
    if (!item || item.classList.contains("predefined-question-empty")) {
      return;
    }
    question.value = item.textContent;
    appState.questionEditRevision += 1;
    appState.managedQuestion = { wpId: appState.activeWpId, value: question.value };
    clearAppliedQueryTransform();
    questionStatus.hidden = true;
    closePredefinedQuestions();
    question.focus();
  });

  document.addEventListener("click", (event) => {
    if (predefinedQuestionWrap && !predefinedQuestionWrap.contains(event.target)) {
      closePredefinedQuestions();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closePredefinedQuestions();
      setActiveCitation(null);
    }
  });
}
