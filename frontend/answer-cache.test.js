import { describe, expect, it } from "vitest";

import {
  cacheCountOptions,
  cacheDeleteConfirmations,
  cacheFilterBody,
  cacheFilterOptions,
  cacheFilterQuery,
  cacheListModeButtonLabel,
  cacheProfileLabel,
  cacheSettingsSummary,
  cacheStatsText,
  cacheWarmBody,
  cacheWarmConfirmText,
  cacheWarmStatusText,
  cachedAnswerStatus,
  formatBytes,
  formatCachedAt,
  isCachedAnswer,
  nextCacheListMode,
} from "./answer-cache.js";

// 2026-11-03 16:23:19 UTC
const cachedAt = 1793722999.77;

describe("answer cache labels", () => {
  it("recognises only an explicit hit", () => {
    expect(isCachedAnswer({ cache_hit: true })).toBe(true);
    expect(isCachedAnswer({ cache_hit: false })).toBe(false);
    expect(isCachedAnswer({})).toBe(false);
    expect(isCachedAnswer(null)).toBe(false);
  });

  it("formats the time it was generated", () => {
    expect(formatCachedAt(cachedAt, "Europe/Prague")).toBe("3. 11. 2026 17:23");
    expect(formatCachedAt(null)).toBe("");
    expect(formatCachedAt("nonsense")).toBe("");
  });

  it("builds the status line", () => {
    expect(cachedAnswerStatus({ cached_at: cachedAt }, "gpt-oss-120b", "Europe/Prague")).toBe(
      "Odpověď z mezipaměti (vygenerováno 3. 11. 2026 17:23) · gpt-oss-120b",
    );
    expect(cachedAnswerStatus({})).toBe("Odpověď z mezipaměti");
  });
});

describe("admin Cache dialog", () => {
  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1,5 kB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
    expect(formatBytes(undefined)).toBe("");
  });

  it("turns the filter into a query and a delete body", () => {
    const filter = { wp_id: "WP1", model: "m1", collection: "__no_sources__", pinned: "false", stale: "", q: "  Hus " };
    expect(cacheFilterQuery(filter)).toBe("wp_id=WP1&model=m1&collection=__no_sources__&pinned=false&q=Hus");
    expect(cacheFilterQuery({})).toBe("");
    expect(cacheFilterBody(filter)).toEqual({
      wp_id: "WP1", llm_provider: null, model: "m1", prompt_preset_id: null, collection: "__no_sources__",
      pinned: false, stale: null, q: "Hus",
    });
    expect(cacheFilterBody({ stale: "true", prompt_preset_id: "p1" })).toEqual({
      wp_id: null, llm_provider: null, model: null, prompt_preset_id: "p1", collection: null,
      pinned: null, stale: true, q: null,
    });
  });

  it("offers the profiles and collections present in the cache", () => {
    const profiles = [
      { prompt_preset_id: "laik", prompt_preset_name: "Laik", entries: 2 },
      { prompt_preset_id: "local-1", prompt_preset_name: null, entries: 1 },
    ];
    const labelOf = (id, item) => item.prompt_preset_name || id;
    expect(cacheCountOptions(profiles, "prompt_preset_id", { labelOf })).toEqual([
      ["laik", "Laik", 2], ["local-1", "local-1", 1],
    ]);
    expect(cacheCountOptions([{ collection: "c1", entries: 3 }], "collection", { selected: "gone" })).toEqual([
      ["c1", "c1", 3], ["gone", "gone", 0],
    ]);
  });

  it("steps the list through ten rows, all rows and collapsed", () => {
    expect(nextCacheListMode("limited")).toBe("all");
    expect(nextCacheListMode("all")).toBe("collapsed");
    expect(nextCacheListMode("collapsed")).toBe("limited");
    expect(nextCacheListMode("junk")).toBe("all");
    expect(cacheListModeButtonLabel("limited")).toBe("Zobrazit vše");
    expect(cacheListModeButtonLabel("all")).toBe("Sbalit");
    expect(cacheListModeButtonLabel("collapsed")).toBe("Rozbalit");
  });

  it("offers the providers and models present in the cache", () => {
    const models = [
      { llm_provider: "aiufal", model: "gpt-oss", entries: 3 },
      { llm_provider: "aiufal", model: "llama", entries: 1 },
      { llm_provider: "openrouter", model: "gpt-oss", entries: 2 },
    ];
    expect(cacheFilterOptions(models)).toEqual({
      providers: [["aiufal", 4], ["openrouter", 2]],
      models: [["gpt-oss", 5], ["llama", 1]],
    });
    expect(cacheFilterOptions(models, { provider: "openrouter" }).models).toEqual([["gpt-oss", 2]]);
    // A chosen value whose entries are all gone stays selectable.
    expect(cacheFilterOptions([], { provider: "aiufal", model: "llama" })).toEqual({
      providers: [["aiufal", 0]], models: [["llama", 0]],
    });
  });

  it("summarises the stats and how much the filter shows", () => {
    const stats = { entries: 3, pinned: 1, stale: 0, hits: 7, size_bytes: 2048, ttl_days: 14, max_entries: 10000 };
    expect(cacheStatsText(stats, 3, 3)).toBe(
      "3 odpovědi · 1 připnutá (zůstávají v cache i po uplynutí doby) · 0 starých · 7 použití · 2 kB · nepřipnuté vyprší po 14 dnech, nejvýš 10000 nepřipnutých",
    );
    expect(cacheStatsText(stats, 2, 2)).toMatch(/Filtru odpovídá 2\.$/);
    expect(cacheStatsText(stats, 3, 1)).toMatch(/Filtru odpovídá 3, zobrazeno prvních 1\.$/);
    expect(cacheStatsText(null, 0, 0)).toBe("");
  });

  it("labels the profile and the settings", () => {
    expect(cacheProfileLabel({ prompt_preset_id: "x", prompt_preset_name: "Učitel" })).toBe("Učitel");
    expect(cacheProfileLabel({ prompt_preset_id: "local-1" })).toBe("local-1");
    expect(cacheProfileLabel({})).toBe("—");
    expect(cacheSettingsSummary({
      wp_id: "WP1", llm_provider: "aiufal", model: "m", reasoning_effort: null, output_length: "medium",
      retrieval: { retriever: "msearch", collection: "c1", top_k: 10, options: {} }, context_window_tokens: 32000,
    })).toBe("WP: WP1 · Model: aiufal / m · Délka: medium · Kolekce: c1 · Vyhledávání: msearch · Počet zdrojů: 10 · Context window: 32000");
    expect(cacheSettingsSummary({ retrieval: { collection: "c1" } }, (id) => `Sbírka ${id}`))
      .toBe("Kolekce: Sbírka c1");
    expect(cacheSettingsSummary({ use_sources: false, output_length: "short" })).toBe("Délka: short · Zdroje: bez zdrojů");
  });

  it("builds the warm request from the form", () => {
    expect(cacheWarmBody({
      wp: "WP1", questions: "custom", custom: " A?\n\n B? \n", profile: "all", provider: "aiufal",
      models: ["m1", "m2"], force: true, concurrency: "8",
    }, { dryRun: true })).toEqual({
      wp: ["WP1"], questions: ["A?", "B?"], profile: ["all"], provider: "aiufal",
      model: ["m1", "m2"], collection: "", force: true, concurrency: 8, dry_run: true,
    });
    expect(cacheWarmBody({ collection: "__no_sources__" }).collection).toBe("__no_sources__");
    expect(cacheWarmBody({ questions: "prepared", custom: "ignored", concurrency: "" })).toEqual({
      wp: ["all"], questions: "prepared", profile: ["default"], provider: null,
      model: [], collection: "", force: false, concurrency: 4, dry_run: false,
    });
    expect(cacheWarmBody({ concurrency: "50" }).concurrency).toBe(20);
    expect(cacheWarmBody({ concurrency: "0" }).concurrency).toBe(1);
    expect(cacheWarmBody({ concurrency: "x" }).concurrency).toBe(4);
  });

  it("describes the warming run", () => {
    const counts = { total: 10, done: 4, generated: 2, cached: 1, failed: 1 };
    expect(cacheWarmConfirmText({ jobs: 20, cached: 5 }, { concurrency: 4 }))
      .toBe("Vygenerovat 15 odpovědí a připnout? Dalších 5 už je v cache, ty se jen připnou. Concurrency 4.");
    expect(cacheWarmConfirmText({ jobs: 5, cached: 3 }, { concurrency: 4 }))
      .toBe("Vygenerovat 2 odpovědi a připnout? Další 3 už jsou v cache, ty se jen připnou. Concurrency 4.");
    expect(cacheWarmConfirmText({ jobs: 2, cached: 1 }, { concurrency: 4 }))
      .toBe("Vygenerovat 1 odpověď a připnout? Další 1 už je v cache, ta se jen připne. Concurrency 4.");
    expect(cacheWarmConfirmText({ jobs: 20, cached: 5 }, { force: true, concurrency: 2 }))
      .toBe("Vygenerovat 20 odpovědí a připnout? 5 z nich už je v cache, vygeneruje se znovu. Concurrency 2.");
    expect(cacheWarmConfirmText({ jobs: 4, cached: 2 }, { force: true, concurrency: 2 }))
      .toBe("Vygenerovat 4 odpovědi a připnout? 2 z nich už jsou v cache, vygenerují se znovu. Concurrency 2.");
    expect(cacheWarmConfirmText({ jobs: 4 }, { concurrency: 4 })).toBe("Vygenerovat 4 odpovědi a připnout? Concurrency 4.");
    expect(cacheWarmStatusText({ state: "idle" })).toBe("");
    expect(cacheWarmStatusText({ ...counts, state: "running", running: 2, pending: 4 }))
      .toBe("Běží 2, čeká 4 · 4 / 10 · vygenerováno 2 · už v cache 1 · chyby 1");
    expect(cacheWarmStatusText({ ...counts, state: "running", cancelled: true, running: 2, pending: 0 }))
      .toMatch(/^Ruším, dobíhá 2 · /);
    expect(cacheWarmStatusText({ ...counts, state: "cancelled" })).toMatch(/^Zrušeno · 4 \/ 10/);
    expect(cacheWarmStatusText({ ...counts, done: 10, state: "finished" })).toMatch(/^Hotovo · 10 \/ 10/);
  });
});

describe("cacheDeleteConfirmations", () => {
  it("asks once for a filtered delete and names the count", () => {
    const asks = cacheDeleteConfirmations({ model: "m", pinned: "" }, 7);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toContain("7");
  });

  it("asks twice and names the count when no filter is set", () => {
    const asks = cacheDeleteConfirmations({ model: "", q: "  ", pinned: "" }, 42);
    expect(asks).toHaveLength(2);
    expect(asks[0]).toContain("42");
    expect(asks[0]).toContain("úplně všechny");
  });
});
