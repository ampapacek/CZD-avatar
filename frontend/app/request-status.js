// What a running request shows besides its answer: the rerank countdown and the timing label.

const rerankProgressEl = document.querySelector("#rerankProgress");
const rerankProgressFill = document.querySelector("#rerankProgressFill");
const rerankProgressLabel = document.querySelector("#rerankProgressLabel");

// Re-ranking countdown: each batch event re-anchors a deadline, and a ticking
// interval renders the remaining time between batches so the ETA visibly counts
// down instead of only jumping when a batch lands.
let rerankCountdownTimer = null;
let rerankEtaDeadline = null; // performance.now() ms when ETA hits zero, or null
let rerankCounted = ""; // last "done/total" text, kept while only the clock ticks

function renderRerankCountdown() {
  let etaText = "";
  if (rerankEtaDeadline !== null) {
    const remaining = Math.max(0, (rerankEtaDeadline - performance.now()) / 1000);
    etaText = remaining > 0.05 ? ` · ~${remaining.toFixed(1)}s` : " · dokončuji…";
  }
  rerankProgressLabel.textContent = `Re-ranking${rerankCounted}${etaText}`;
}

export function onRerankProgressUpdate(progress) {
  rerankProgressEl.hidden = false;
  if (progress.total) {
    rerankCounted = ` ${progress.done}/${progress.total}`;
    rerankProgressFill.style.width = `${Math.round((progress.done / progress.total) * 100)}%`;
  }
  // Re-anchor the countdown from the freshly observed ETA (self-correcting).
  rerankEtaDeadline = typeof progress.eta_seconds === "number" ? performance.now() + progress.eta_seconds * 1000 : null;
  renderRerankCountdown();
  if (rerankCountdownTimer === null) {
    rerankCountdownTimer = window.setInterval(renderRerankCountdown, 100);
  }
}

export function stopRerankCountdown() {
  if (rerankCountdownTimer !== null) {
    window.clearInterval(rerankCountdownTimer);
    rerankCountdownTimer = null;
  }
  rerankEtaDeadline = null;
  rerankCounted = "";
  rerankProgressEl.hidden = true;
  rerankProgressFill.style.width = "0";
}

export function formatTimingLabel(doneData, modelLabel) {
  // Total time, with a per-stage breakdown (rerank only when it ran, generation
  // always) so the user can see where the wall time went.
  const parts = [];
  if (typeof doneData.rerank_time_seconds === "number") {
    parts.push(`re-ranking ${doneData.rerank_time_seconds.toFixed(1)}s`);
  }
  if (typeof doneData.generation_time_seconds === "number") {
    parts.push(`generování ${doneData.generation_time_seconds.toFixed(1)}s`);
  }
  let label = `Hotovo za ${doneData.response_time_seconds}s`;
  if (parts.length) {
    label += ` (${parts.join(" · ")})`;
  }
  if (modelLabel) {
    label += ` · ${modelLabel}`;
  }
  return label;
}
