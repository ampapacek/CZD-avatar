import { describe, expect, it } from "vitest";
import {
  assignWpColors,
  axisStep,
  formatCost,
  formatPeriod,
  modelRows,
  promptRows,
  questionKindRows,
  relativeChange,
  summaryTiles,
  withOthers,
} from "./usage-stats.js";

// Intl separates numbers and units with no-break spaces.
const plain = (text) => text.replace(/\s/g, " ");

function totals(changes = {}) {
  return {
    questions: 10, cached: 2, follow_ups: 3, failed: 1, cache_warming: 0, tokens: 2000, tokens_without_cache: 1000,
    cost: 4, cost_own_keys: null, cost_since: null, active_users: 5, ...changes,
  };
}

function tile(label, { current, previous, all = current, provider = null } = {}, source = "app") {
  const response = (now) => ({ provider, current: totals(now), previous: totals(previous) });
  return summaryTiles({ app: response(current), all: response(all) }, source).find((item) => item.label === label);
}

describe("summary tiles", () => {
  it("show the chosen source and explain both", () => {
    const numbers = { current: { questions: 20 }, all: { questions: 30 } };
    expect(tile("Dotazy", numbers)).toMatchObject({ value: "20", note: "2 z cache, 3 navazujících" });
    expect(plain(tile("Dotazy", numbers).change)).toBe("+100 %");
    expect(tile("Dotazy", numbers, "all").value).toBe("30");
    expect(tile("Dotazy", numbers).tip.rows.slice(0, 2)).toEqual([["20", "z aplikace"], ["30", "vše"]]);
  });

  it("do not compare a cost that covers only a part of the period", () => {
    const partial = tile("Cena celkem", { current: { cost: 8, cost_since: "2026-12-20" } });
    expect(plain(partial.note)).toBe("od 20. 12.");
    expect(partial.change).toBe("");
    expect(tile("Cena celkem", { previous: { cost: null } }).change).toBe("");
    expect(tile("Cena celkem", { current: { cost: null } })).toMatchObject({ value: "–", change: "" });
  });

  it("mention the users' own keys only when they paid something", () => {
    const rows = (own) => tile("Cena celkem", { current: { cost_own_keys: own } }).tip.rows.length;
    expect([rows(null), rows(0), rows(1)]).toEqual([2, 2, 3]);
  });

  it("compare the failed share in percentage points, fewer being better", () => {
    const failed = tile("Neúspěšné dotazy", { previous: { failed: 2 } });
    expect(plain(failed.value)).toBe("10,0 %");
    expect(plain(failed.change)).toBe("−10,0 p. b.");
    expect(failed.tone).toBe("good");
    expect(tile("Neúspěšné dotazy", { current: { questions: 0, failed: 0 } })).toMatchObject({ value: "–", change: "" });
  });

  it("say that a provider filter does not apply to users", () => {
    expect(tile("Aktivní uživatelé", { provider: "p1" }).note).toBe("za všechny poskytovatele");
  });
});

describe("numbers", () => {
  it("have no relative change without a previous value", () => {
    expect(relativeChange(5, 0)).toBe("");
    expect(plain(relativeChange(5, 5))).toBe("0 %");
  });

  it("keep a small cost apart from a free one", () => {
    expect(plain(formatCost(0.004))).toMatch(/^< 0,01/);
    expect(plain(formatCost(0))).toMatch(/^0,00/);
  });

  it("show the year on both days only when it differs", () => {
    expect(plain(formatPeriod({ from: "2026-11-29", to: "2026-12-28" }))).toBe("29. 11. – 28. 12. 2026");
    expect(plain(formatPeriod({ from: "2026-12-29", to: "2027-01-04" }))).toBe("29. 12. 2026 – 4. 1. 2027");
  });

  it("give at most five grid lines", () => {
    expect([4, 5, 6, 26, 501].map(axisStep)).toEqual([1, 1, 2, 10, 200]);
  });
});

describe("rows", () => {
  it("name the models with their provider and add the others", () => {
    const rows = modelRows({
      models: [
        { model: "openai/gpt-5.4", provider_name: "OpenRouter", display_name: "", questions: 3 },
        { model: "raw-id", provider_name: "AI", display_name: "Hezký název", questions: 2 },
        { model: null, provider_name: null, display_name: "", questions: 1 },
      ],
      other_models: { models: 4, questions: 5 },
    });
    expect(rows.map((row) => row.name)).toEqual([
      "gpt-5.4 (OpenRouter)", "Hezký název (AI)", "Model nebyl vybrán", "Ostatní (4)",
    ]);
  });

  it("name the prompts with their WP and the users' own ones as one row", () => {
    const rows = promptRows({
      wps: [{ id: "WP1", label: "Historie" }],
      prompts: [{ id: "a", name: "Učitel", wp_id: "WP1" }, { id: null, name: null, wp_id: null }, { id: "old", name: "old", wp_id: null }],
    });
    expect(rows.map((row) => row.name)).toEqual(["Historie: Učitel", "Vlastní", "old"]);
  });

  it("sum the rows over the limit", () => {
    const rows = [5, 4, 3, 2].map((questions, index) => ({ name: `p${index}`, questions }));
    expect(withOthers(rows, 4)).toEqual(rows);
    expect(withOthers(rows, 3).at(-1)).toEqual({ name: "Ostatní (2)", questions: 5, isOther: true });
  });

  it("list the kinds of questions in a fixed order", () => {
    expect(questionKindRows({ own: 3, first: 1, prepared: 2 }).map((row) => row.questions)).toEqual([1, 2, 3]);
  });
});

it("keeps a WP's colour when a filter hides the others", () => {
  const colors = assignWpColors(new Map(), [{ id: "WP2" }, { id: "WP1" }]);
  const before = colors.get("WP2");
  assignWpColors(colors, [{ id: "WP2" }]);
  assignWpColors(colors, [{ id: "WP3" }, { id: "WP4" }, { id: "WP5" }]);
  expect(colors.get("WP2")).toBe(before);
  expect(colors.get("WP5")).toBe("var(--other)");
});
