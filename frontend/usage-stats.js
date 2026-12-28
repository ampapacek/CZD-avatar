// The numbers of the statistics page (frontend/app/admin-stats.js) as text and rows. The response
// of `GET /admin/stats` is described in docs/analytics.md.
import { modelDisplayLabels } from "./model-display.js";

const LISTED_ROWS = 8;
// Colours --wp-0 to --wp-3 in admin.css; further WPs share one more.
const WP_COLORS = 4;

const wholeNumber = new Intl.NumberFormat("cs-CZ");
const oneDecimal = new Intl.NumberFormat("cs-CZ", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const compactNumber = new Intl.NumberFormat("cs-CZ", { notation: "compact", maximumFractionDigits: 1 });
// The events do not record a currency; the providers that report a price do it in dollars.
const dollars = new Intl.NumberFormat("cs-CZ", { style: "currency", currency: "USD" });

export const formatCount = (value) => wholeNumber.format(value);
export const formatTokens = (value) => compactNumber.format(value);

export function formatCost(value) {
  if (value === null || value === undefined) {
    return "–";
  }
  return value > 0 && value < 0.01 ? `< ${dollars.format(0.01)}` : dollars.format(value);
}

export function formatShare(part, total) {
  return total ? `${oneDecimal.format((100 * part) / total)} %` : "–";
}

// The days are calendar days without a time, so they are formatted in the zone they are read in.
export function formatDay(day, options = { day: "numeric", month: "numeric" }) {
  return new Intl.DateTimeFormat("cs-CZ", { ...options, timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}

export const formatLongDay = (day) => formatDay(day, { weekday: "long", day: "numeric", month: "long" });

export function formatPeriod({ from, to }) {
  const withYear = { day: "numeric", month: "numeric", year: "numeric" };
  return `${formatDay(from, from.slice(0, 4) === to.slice(0, 4) ? undefined : withYear)} – ${formatDay(to, withYear)}`;
}

function signed(value, text) {
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${text}`;
}

// The relative change, or "" without anything to compare with.
export function relativeChange(current, previous) {
  if (current === null || !previous) {
    return "";
  }
  const percent = Math.round((100 * (current - previous)) / previous);
  return signed(percent, `${formatCount(Math.abs(percent))} %`);
}

function failedPercent(totals) {
  return totals.questions ? (100 * totals.failed) / totals.questions : null;
}

function failedChange(current, previous) {
  const [now, before] = [failedPercent(current), failedPercent(previous)];
  if (now === null || before === null) {
    return { change: "" };
  }
  const points = Math.round(10 * (now - before)) / 10;
  return {
    change: signed(points, `${oneDecimal.format(Math.abs(points))} p. b.`),
    tone: points < 0 ? "good" : points > 0 ? "bad" : "",
  };
}

function costNote({ cost, cost_since: since }) {
  if (cost === null) {
    return "poskytovatel cenu neuvedl";
  }
  return since ? `od ${formatDay(since)}` : "";
}

// The five numbers at the top. `app` and `all` are the responses for both sources, `source` the
// shown one; `tip` explains a number and gives it for both.
export function summaryTiles({ app, all }, source) {
  const { current, previous, provider } = source === "all" ? all : app;
  const both = (text) => [
    [text(app.current), "z aplikace"],
    [text(all.current), "vše"],
  ];
  const activeChange = current.active_users - previous.active_users;
  const ownKeys = current.cost_own_keys;
  return [
    {
      label: "Dotazy",
      value: formatCount(current.questions),
      note: `${formatCount(current.cached)} z cache, ${formatCount(current.follow_ups)} navazujících`,
      change: relativeChange(current.questions, previous.questions),
      tip: {
        text: "Všechny položené dotazy, i zodpovězené z cache. Navazující je dotaz poslaný s předchozí konverzací.",
        rows: [
          ...both((totals) => formatCount(totals.questions)),
          [formatCount(current.cache_warming), "předvyplnění cache (jen ve „vše“)"],
        ],
      },
    },
    {
      label: "Aktivní uživatelé",
      value: formatCount(current.active_users),
      note: provider ? "za všechny poskytovatele" : "",
      change: signed(activeChange, formatCount(Math.abs(activeChange))),
      tip: {
        text: "Přihlášení uživatelé s aspoň jedním dotazem mimo cache. Číslo je stejné pro každý filtr.",
        rows: [],
      },
    },
    {
      label: "Tokeny",
      value: formatTokens(current.tokens),
      note: `${formatTokens(current.tokens_without_cache)} bez cache`,
      change: relativeChange(current.tokens, previous.tokens),
      tip: {
        text: "Vstup i výstup modelů. Kde poskytovatel počet neuvedl, je to odhad z délky textu. Bez cache znamená jen to, co modely opravdu zpracovaly.",
        rows: both((totals) => formatTokens(totals.tokens)),
      },
    },
    {
      label: "Cena celkem",
      value: formatCost(current.cost),
      note: costNote(current),
      change: current.cost_since ? "" : relativeChange(current.cost, previous.cost),
      tip: {
        text: "Součet cen, které uvedli poskytovatelé. Kdo cenu neuvádí, v součtu chybí.",
        rows: [
          ...both((totals) => formatCost(totals.cost)),
          ...(ownKeys > 0 ? [[formatCost(ownKeys), "z toho s vlastními klíči uživatelů"]] : []),
        ],
      },
    },
    {
      label: "Neúspěšné dotazy",
      value: formatShare(current.failed, current.questions),
      note: `${formatCount(current.failed)} z ${formatCount(current.questions)}`,
      ...failedChange(current, previous),
      tip: {
        text: "Dotazy, které skončily chybou. Zrušené se nepočítají.",
        rows: both((totals) => formatShare(totals.failed, totals.questions)),
      },
    },
  ];
}

const KINDS = [
  ["first", "První připravená"],
  ["prepared", "Jiná připravená"],
  ["own", "Vlastní"],
];

export function questionKindRows(kinds) {
  return KINDS.map(([kind, name]) => ({ name, questions: kinds[kind] }));
}

export function modelRows({ models, other_models: other }) {
  const labels = modelDisplayLabels(models.map((row) => row.model));
  const rows = models.map((row, index) => ({
    ...row,
    name: row.model
      ? `${row.display_name || labels[index]} (${row.provider_name || "neznámý poskytovatel"})`
      : "Model nebyl vybrán",
  }));
  return other ? [...rows, { ...other, name: `Ostatní (${other.models})`, isOther: true }] : rows;
}

export function providerRows({ providers }) {
  return providers.map((row) => ({ ...row, name: row.name || "Poskytovatel nebyl vybrán" }));
}

export function promptRows({ prompts, wps }) {
  const labels = new Map(wps.map((wp) => [wp.id, wp.label]));
  return prompts.map((row) => {
    if (row.id === null) {
      return { ...row, name: "Vlastní" };
    }
    return { ...row, name: row.wp_id ? `${labels.get(row.wp_id) || row.wp_id}: ${row.name}` : row.name };
  });
}

// The first rows and one for the rest, when there are too many.
export function withOthers(rows, limit = LISTED_ROWS) {
  if (rows.length <= limit) {
    return rows;
  }
  const rest = rows.slice(limit - 1);
  const questions = rest.reduce((sum, row) => sum + row.questions, 0);
  return [...rows.slice(0, limit - 1), { name: `Ostatní (${rest.length})`, questions, isOther: true }];
}

// Adds colours for new WPs to the map, so a WP keeps its colour when a filter hides others.
export function assignWpColors(colors, wps) {
  for (const { id } of [...wps].sort((a, b) => a.id.localeCompare(b.id, "cs", { numeric: true }))) {
    if (!colors.has(id)) {
      colors.set(id, colors.size < WP_COLORS ? `var(--wp-${colors.size})` : "var(--other)");
    }
  }
  return colors;
}

// The distance of the grid lines, for at most five of them above zero.
export function axisStep(max) {
  for (let power = 1; ; power *= 10) {
    for (const base of [1, 2, 5]) {
      if (max <= 5 * base * power) {
        return base * power;
      }
    }
  }
}
