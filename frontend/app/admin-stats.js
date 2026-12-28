// The statistics on the admin page: filters, numbers, the chart of questions per day and the lists.
// Texts and rows come from ../usage-stats.js.
import {
  assignWpColors,
  axisStep,
  formatCost,
  formatCount,
  formatDay,
  formatLongDay,
  formatPeriod,
  formatShare,
  formatTokens,
  modelRows,
  promptRows,
  providerRows,
  questionKindRows,
  summaryTiles,
  withOthers,
} from "../usage-stats.js";
import { requestError, safeJson } from "../util.js";

const CHART_HEIGHT = 300;
const PLOT = { left: 40, right: 4, top: 10, bottom: 26 };

const byId = (id) => document.getElementById(id);
const content = byId("statsContent");
const statusLine = byId("statsStatus");
const providerSelect = byId("statsProvider");
const chart = byId("dayChart");
const tip = byId("statsTip");

const filters = { days: 30, source: "app", provider: "" };
const wpColors = new Map();
// The responses for both sources, so that a number can show the other one too.
let responses = null;
let lastRequest = 0;
let hoveredDay = -1;

function element(tag, className = "", text = null) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== null) {
    node.textContent = text;
  }
  return node;
}

function svgElement(tag, attributes, text = null) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, value);
  }
  if (text !== null) {
    node.textContent = text;
  }
  return node;
}

const shownStats = () => responses[filters.source];

// Tooltips -------------------------------------------------------------------

function showTip(x, y, { title = "", text = "", rows = [] }) {
  tip.replaceChildren();
  if (title) {
    tip.append(element("p", "tip-title", title));
  }
  if (text) {
    tip.append(element("p", "tip-text", text));
  }
  for (const [value, label, color] of rows) {
    const row = element("div", "tip-row");
    if (color) {
      const mark = element("i");
      mark.style.background = color;
      row.append(mark);
    }
    row.append(element("b", "", value), element("span", "", label));
    tip.append(row);
  }
  tip.hidden = false;
  const left = x + 16 + tip.offsetWidth > window.innerWidth - 8 ? x - tip.offsetWidth - 16 : x + 16;
  const top = Math.min(y - tip.offsetHeight / 2, window.innerHeight - tip.offsetHeight - 8);
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${Math.max(8, top)}px`;
}

function hideTip() {
  tip.hidden = true;
  hoveredDay = -1;
  byId("dayHighlight")?.setAttribute("opacity", 0);
}

function describe(node, details) {
  node.tabIndex = 0;
  // The tooltip itself is not reachable by a screen reader.
  const rows = (details.rows || []).map(([value, label]) => `${value} ${label}`);
  node.append(element("span", "visually-hidden", [details.text, ...rows].filter(Boolean).join(", ")));
  node.addEventListener("pointermove", (event) => showTip(event.clientX, event.clientY, details));
  node.addEventListener("pointerleave", hideTip);
  node.addEventListener("focus", () => {
    const box = node.getBoundingClientRect();
    showTip(box.left + box.width / 2, box.top + box.height / 2, details);
  });
  node.addEventListener("blur", hideTip);
}

// Numbers and lists ----------------------------------------------------------

function renderTiles() {
  byId("statsTiles").replaceChildren(
    ...summaryTiles(responses, filters.source).map(({ label, value, note, change, tone, tip: details }) => {
      const tile = element("div", "tile");
      const comparison = element("p", "tile-change");
      if (change) {
        comparison.append(element("b", tone || "", change), ` proti předchozím ${filters.days} dnům`);
      } else {
        comparison.textContent = "bez srovnání";
      }
      tile.append(element("p", "tile-label", label), element("p", "tile-value", value), element("p", "tile-note", note), comparison);
      describe(tile, { title: label, ...details });
      return tile;
    }),
  );
  const retrievalOnly = shownStats().current.retrieval_only;
  const line = byId("retrievalOnly");
  line.hidden = retrievalOnly === null;
  line.textContent = `Pouze vyhledání zdrojů, bez odpovědi: ${formatCount(retrievalOnly ?? 0)} (nepočítá se do dotazů)`;
}

function renderTable(id, headings, rows) {
  const table = element("table");
  const head = element("tr");
  for (const heading of headings) {
    const cell = element("th", "", heading);
    cell.scope = "col";
    head.append(cell);
  }
  table.append(head);
  for (const row of rows) {
    const line = element("tr");
    line.append(...row.map((value) => element("td", "", value)));
    table.append(line);
  }
  byId(id).replaceChildren(table);
}

function renderBars(id, rows, total, moreDetails = () => []) {
  const max = Math.max(1, ...rows.map((row) => row.questions));
  byId(id).replaceChildren(
    ...rows.map((row) => {
      const item = element("li");
      const track = element("div", "bar-track");
      const bar = element("div", row.isOther ? "bar is-other" : "bar");
      bar.style.width = `calc((100% - 56px) * ${row.questions / max})`;
      track.append(bar, element("span", "bar-count", formatCount(row.questions)));
      item.append(element("span", "bar-name", row.name), track);
      describe(item, {
        title: row.name,
        rows: [[formatShare(row.questions, total), "z dotazů"], ...moreDetails(row)],
      });
      return item;
    }),
  );
}

function renderLists() {
  const stats = shownStats();
  const total = stats.current.questions;
  const models = modelRows(stats);
  const prompts = promptRows(stats);
  const kinds = questionKindRows(stats.current.question_kinds);

  renderBars("modelBars", models, total, (row) => [
    [formatTokens(row.tokens), "tokenů"],
    [formatCost(row.cost), "cena"],
    [formatShare(row.failed, row.questions), "neúspěšných"],
  ]);
  renderTable(
    "modelTable",
    ["Model", "Dotazy", "Tokeny", "Cena", "Neúspěšné"],
    models.map((row) => [
      row.name, formatCount(row.questions), formatTokens(row.tokens), formatCost(row.cost), formatShare(row.failed, row.questions),
    ]),
  );
  renderBars("promptBars", withOthers(prompts), total);
  renderTable(
    "promptTable",
    ["Prompt", "Dotazy", "Podíl"],
    prompts.map((row) => [row.name, formatCount(row.questions), formatShare(row.questions, total)]),
  );
  renderBars("kindBars", kinds, kinds.reduce((sum, row) => sum + row.questions, 0));

  byId("providerCard").hidden = Boolean(stats.provider);
  renderTable(
    "providerTable",
    ["Poskytovatel", "Dotazy", "Podíl", "Tokeny", "Cena", "Neúspěšné"],
    providerRows(stats).map((row) => [
      row.name, formatCount(row.questions), formatShare(row.questions, total),
      formatTokens(row.tokens), formatCost(row.cost), formatShare(row.failed, row.questions),
    ]),
  );
}

// Questions per day ----------------------------------------------------------

// In the order of the colours, so the parts of a column are always stacked the same way.
function shownWps() {
  const order = [...wpColors.keys()];
  return [...shownStats().wps].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

function dayColumn(day, x, width, y) {
  const parts = shownWps().filter((wp) => day.wps[wp.id]);
  let below = 0;
  return parts.map((wp, index) => {
    const bottom = y(below);
    below += day.wps[wp.id];
    const isTop = index === parts.length - 1;
    // A gap between the parts, where they are high enough for it.
    const top = y(below) + (!isTop && bottom - y(below) > 3.5 ? 2 : 0);
    const radius = isTop ? Math.min(4, width / 2, bottom - top) : 0;
    return svgElement("path", {
      fill: wpColors.get(wp.id),
      d: `M${x} ${bottom}V${top + radius}Q${x} ${top} ${x + radius} ${top}H${x + width - radius}`
        + `Q${x + width} ${top} ${x + width} ${top + radius}V${bottom}Z`,
    });
  });
}

function chartGeometry() {
  const width = Math.max(200, Math.round(chart.getBoundingClientRect().width));
  const plotWidth = width - PLOT.left - PLOT.right;
  return { width, plotWidth, band: plotWidth / shownStats().by_day.length };
}

function renderChart() {
  const days = shownStats().by_day;
  const { width, plotWidth, band } = chartGeometry();
  const plotHeight = CHART_HEIGHT - PLOT.top - PLOT.bottom;
  const max = Math.max(4, ...days.map((day) => day.questions));
  const step = axisStep(max);
  const top = Math.ceil(max / step) * step;
  const y = (value) => PLOT.top + plotHeight * (1 - value / top);
  const columnWidth = Math.min(24, Math.max(1.5, band - (band > 8 ? Math.max(2, band / 4) : 1)));

  chart.replaceChildren();
  chart.setAttribute("viewBox", `0 0 ${width} ${CHART_HEIGHT}`);
  chart.setAttribute(
    "aria-label",
    `Sloupcový graf dotazů za den podle WP, posledních ${days.length} dní. Hodnoty jsou v tabulce pod grafem.`,
  );
  for (let value = 0; value <= top; value += step) {
    chart.append(
      svgElement("line", {
        x1: PLOT.left, x2: width - PLOT.right, y1: y(value), y2: y(value), stroke: value ? "var(--grid)" : "var(--axis)",
      }),
      svgElement("text", { x: PLOT.left - 8, y: y(value) + 4, "text-anchor": "end" }, formatCount(value)),
    );
  }
  chart.append(
    svgElement("rect", { id: "dayHighlight", y: PLOT.top, height: plotHeight, width: band, fill: "var(--muted)", opacity: 0 }),
  );
  const labelEvery = Math.ceil(days.length / Math.max(2, Math.floor(plotWidth / 62)));
  days.forEach((day, index) => {
    chart.append(...dayColumn(day, PLOT.left + index * band + (band - columnWidth) / 2, columnWidth, y));
    if ((days.length - 1 - index) % labelEvery === 0) {
      const x = Math.min(PLOT.left + (index + 0.5) * band, width - 18);
      chart.append(svgElement("text", { x, y: CHART_HEIGHT - 6, "text-anchor": "middle" }, formatDay(day.day)));
    }
  });
}

function renderDays() {
  const wps = shownWps();
  byId("dayLegend").replaceChildren(
    ...wps.map((wp) => {
      const item = element("span");
      const mark = element("i");
      mark.style.background = wpColors.get(wp.id);
      item.append(mark, wp.label);
      return item;
    }),
  );
  renderTable(
    "dayTable",
    ["Den", ...wps.map((wp) => wp.label), "Celkem"],
    [...shownStats().by_day].reverse().map((day) => [
      formatDay(day.day), ...wps.map((wp) => formatCount(day.wps[wp.id] || 0)), formatCount(day.questions),
    ]),
  );
  renderChart();
}

function showDay(index, pointerY = null) {
  const days = shownStats().by_day;
  hoveredDay = Math.max(0, Math.min(days.length - 1, index));
  const day = days[hoveredDay];
  const { band } = chartGeometry();
  const box = chart.getBoundingClientRect();
  const highlight = byId("dayHighlight");
  highlight.setAttribute("x", PLOT.left + hoveredDay * band);
  highlight.setAttribute("opacity", 0.12);
  showTip(box.left + PLOT.left + (hoveredDay + 0.5) * band, pointerY ?? box.top + 110, {
    title: formatLongDay(day.day),
    rows: [
      // Top to bottom as in the column.
      ...shownWps().map((wp) => [formatCount(day.wps[wp.id] || 0), wp.label, wpColors.get(wp.id)]).reverse(),
      [formatCount(day.questions), "celkem"],
    ],
  });
}

function initChart() {
  chart.addEventListener("pointermove", (event) => {
    const { band } = chartGeometry();
    const index = Math.floor((event.clientX - chart.getBoundingClientRect().left - PLOT.left) / band);
    if (index < 0 || index >= shownStats().by_day.length) {
      hideTip();
    } else {
      showDay(index, event.clientY);
    }
  });
  chart.addEventListener("pointerleave", hideTip);
  chart.addEventListener("blur", hideTip);
  chart.addEventListener("keydown", (event) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (move) {
      event.preventDefault();
      showDay(hoveredDay < 0 ? shownStats().by_day.length - 1 : hoveredDay + move);
    }
  });
  let drawnWidth = 0;
  new ResizeObserver(() => {
    const { width } = chart.getBoundingClientRect();
    // A hidden chart (the other tab) has no width; it is drawn again when it is shown.
    if (width !== drawnWidth) {
      drawnWidth = width;
      if (width) {
        renderChart();
      }
    }
  }).observe(chart);
}

// Loading --------------------------------------------------------------------

function renderFilters() {
  for (const button of document.querySelectorAll("[data-days]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.days) === filters.days));
  }
  for (const button of document.querySelectorAll("[data-source]")) {
    button.setAttribute("aria-pressed", String(button.dataset.source === filters.source));
  }
}

function renderProviders() {
  const options = shownStats().used_providers.map(({ id, name }) => new Option(name, id));
  if (filters.provider && !options.some((option) => option.value === filters.provider)) {
    // Not used in this period or source, but still the chosen one.
    options.push(new Option(providerSelect.selectedOptions[0]?.textContent || filters.provider, filters.provider));
  }
  providerSelect.replaceChildren(new Option("Všichni", ""), ...options);
  providerSelect.value = filters.provider;
}

function render() {
  hideTip();
  renderProviders();
  assignWpColors(wpColors, responses.all.wps);
  const { current } = shownStats();
  byId("statsPeriod").textContent = formatPeriod(current);
  statusLine.textContent = current.questions ? "" : "V tomto období nejsou žádné dotazy.";
  renderTiles();
  renderLists();
  renderDays();
}

async function fetchStats(source) {
  const query = new URLSearchParams({ days: filters.days, source });
  if (filters.provider) {
    query.set("provider", filters.provider);
  }
  const response = await fetch(`admin/stats?${query}`);
  if (response.status === 401) {
    window.location.href = "login";
  }
  const data = await safeJson(response);
  if (!response.ok) {
    throw requestError(data.detail, "Statistiky se nepodařilo načíst.");
  }
  return data;
}

async function load() {
  const request = ++lastRequest;
  renderFilters();
  statusLine.className = "status";
  statusLine.textContent = "Načítám statistiky…";
  content.setAttribute("aria-busy", "true");
  try {
    const [app, all] = await Promise.all([fetchStats("app"), fetchStats("all")]);
    if (request !== lastRequest) {
      return;
    }
    responses = { app, all };
    content.hidden = false;
    render();
  } catch (error) {
    if (request !== lastRequest) {
      return;
    }
    // Numbers of the former filters would look like the chosen ones.
    content.hidden = true;
    byId("statsPeriod").textContent = "";
    statusLine.className = "status error";
    statusLine.textContent = error instanceof TypeError ? "Server neodpovídá. Zkus to znovu." : error.message;
  }
  content.removeAttribute("aria-busy");
}

export function initAdminStats() {
  for (const button of document.querySelectorAll("[data-days]")) {
    button.addEventListener("click", () => {
      filters.days = Number(button.dataset.days);
      load();
    });
  }
  for (const button of document.querySelectorAll("[data-source]")) {
    button.addEventListener("click", () => {
      filters.source = button.dataset.source;
      load();
    });
  }
  providerSelect.addEventListener("change", () => {
    filters.provider = providerSelect.value;
    load();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      hideTip();
    }
  });
  initChart();
  load();
}
