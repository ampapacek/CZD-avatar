// The retrieval settings of a request: which configured retriever and
// collection it searches, how many documents, and that retriever's options.
//
// /settings describes each retriever (`retrieval.retrievers`): its id, type,
// label and option descriptors with this server's defaults. The browser draws
// the shown options of the selected collection's retriever; it knows no
// option by name.

import { NO_SOURCES_COLLECTION } from "./source-mode.js";

// The collection selector's value for a collection: its retriever and the
// retriever's own collection id (null for a retriever that is one corpus).
export function collectionKey(retriever, collection) {
  return JSON.stringify([retriever ?? null, collection ?? null]);
}

/** `{retriever, collection}` of a selector value; null for "Bez zdrojů" or garbage. */
export function parseCollectionKey(key) {
  if (!key || key === NO_SOURCES_COLLECTION) {
    return null;
  }
  try {
    const value = JSON.parse(key);
    if (Array.isArray(value) && value.length === 2) {
      return { retriever: value[0] ?? null, collection: value[1] ?? null };
    }
  } catch {
    // Not a key.
  }
  return null;
}

/**
 * The selector value of the collection among `collections` (a WP's
 * collections from /settings) that `wanted` names. A wanted value without a
 * retriever (an entry saved before retrievers were named) matches by
 * collection id alone. Null when none matches.
 */
export function matchingCollectionKey(collections, wanted) {
  if (!wanted) {
    return null;
  }
  const match = (collections || []).find(
    (item) =>
      (wanted.retriever == null || item.retriever === wanted.retriever)
      && (item.collection ?? null) === (wanted.collection ?? null),
  );
  return match ? collectionKey(match.retriever, match.collection) : null;
}

export function findRetriever(retrievers, id) {
  return (retrievers || []).find((item) => item.id === id) || null;
}

export function shownOptions(retriever) {
  return (retriever?.options || []).filter((option) => option.shown);
}

export function isValidOptionValue(option, value) {
  if (value === null) {
    return option.kind === "number" && Boolean(option.nullable);
  }
  if (option.kind === "boolean") {
    return typeof value === "boolean";
  }
  if (option.kind === "choice") {
    return (option.choices || []).includes(value);
  }
  return (
    typeof value === "number"
    && Number.isFinite(value)
    && (option.minimum == null || value >= option.minimum)
    && (option.maximum == null || value <= option.maximum)
  );
}

/**
 * The values of `retriever`'s shown options: a value from `previous` (by
 * option name) when it is valid for this retriever, otherwise the default.
 * Switching to another retriever so keeps what the two share.
 */
export function optionValues(retriever, previous = {}) {
  const values = {};
  for (const option of shownOptions(retriever)) {
    const value = previous?.[option.name];
    values[option.name] = value !== undefined && isValidOptionValue(option, value) ? value : option.default;
  }
  return values;
}

/** Only the options `retriever` declares (shown or not), so a saved set never
 * sends another retriever's option. Without a descriptor, all of them. */
export function declaredOptions(retriever, options = {}) {
  if (!retriever) {
    return { ...(options || {}) };
  }
  const names = new Set((retriever.options || []).map((option) => option.name));
  return Object.fromEntries(Object.entries(options || {}).filter(([name]) => names.has(name)));
}

function formatNumber(option, value) {
  if (value === null || value === undefined) {
    return "—";
  }
  const decimals = String(option.step ?? "").split(".")[1]?.length ?? 0;
  return Number(value).toFixed(Math.max(decimals, 2));
}

/**
 * Draw `retriever`'s shown options into `container` with `values`. Number
 * options are sliders (grouped like the other retrieval sliders), boolean ones
 * checkboxes with their warning shown while checked. `compact` leaves out the
 * notes (the conversation settings). Each input carries `data-option`.
 */
export function renderOptionControls(container, retriever, values = {}, { compact = false } = {}) {
  const doc = container.ownerDocument;
  const sliders = doc.createElement("div");
  sliders.className = compact ? "conversation-retrieval-sliders" : "retrieval-sliders";
  const rest = [];
  for (const option of shownOptions(retriever)) {
    const value = values[option.name] ?? option.default;
    if (option.kind === "number") {
      const label = doc.createElement("label");
      label.className = "field";
      const heading = doc.createElement("span");
      heading.append(`${option.label}: `);
      const output = doc.createElement("output");
      output.textContent = formatNumber(option, value);
      heading.append(output);
      const input = doc.createElement("input");
      input.type = "range";
      input.dataset.option = option.name;
      for (const [attribute, setting] of [["min", option.minimum], ["max", option.maximum], ["step", option.step]]) {
        if (setting != null) {
          input.setAttribute(attribute, String(setting));
        }
      }
      // A nullable option left at null sends null until the slider is moved.
      input.value = String(value ?? option.minimum ?? 0);
      input.dataset.unset = value === null ? "1" : "";
      input.addEventListener("input", () => {
        input.dataset.unset = "";
        output.textContent = formatNumber(option, Number(input.value));
      });
      label.append(heading, input);
      if (option.note && !compact) {
        const note = doc.createElement("span");
        note.className = "field-note";
        note.textContent = option.note;
        label.append(note);
      }
      sliders.append(label);
    } else if (option.kind === "boolean") {
      const label = doc.createElement("label");
      label.className = "field inline-field rerank-toggle";
      const input = doc.createElement("input");
      input.type = "checkbox";
      input.dataset.option = option.name;
      input.checked = Boolean(value);
      const text = doc.createElement("span");
      text.textContent = option.label;
      label.append(input, text);
      if (option.warning) {
        const warning = doc.createElement("p");
        warning.className = "field-note rescore-threshold-note";
        warning.textContent = option.warning;
        warning.hidden = !input.checked;
        input.addEventListener("change", () => {
          warning.hidden = !input.checked;
        });
        rest.push(warning);
      }
      rest.push(label);
    } else if (option.kind === "choice") {
      const label = doc.createElement("label");
      label.className = "field";
      const heading = doc.createElement("span");
      heading.textContent = option.label;
      const select = doc.createElement("select");
      select.dataset.option = option.name;
      for (const choice of option.choices || []) {
        select.append(new doc.defaultView.Option(choice, choice));
      }
      select.value = value;
      label.append(heading, select);
      sliders.append(label);
    }
  }
  container.replaceChildren(...(sliders.childElementCount ? [sliders] : []), ...rest);
}

/** The values the controls in `container` hold, by option name. */
export function readOptionControls(container, retriever) {
  const values = {};
  for (const option of shownOptions(retriever)) {
    const input = container.querySelector(`[data-option="${option.name}"]`);
    if (!input) {
      continue;
    }
    if (option.kind === "boolean") {
      values[option.name] = input.checked;
    } else if (option.kind === "number") {
      values[option.name] = input.dataset.unset === "1" ? null : Number(input.value);
    } else {
      values[option.name] = input.value;
    }
  }
  return values;
}

// The flat retrieval fields of requests saved before retrievers were named,
// with the option each became.
const LEGACY_OPTION_FIELDS = {
  msearch_mode: "mode",
  msearch_min_confidence: "min_confidence",
  msearch_rescore: "rescore",
  min_score: "min_score",
  min_relative_score: "min_relative_score",
  dense_weight: "dense_weight",
  bm25_weight: "bm25_weight",
};
const LEGACY_FIELDS = [
  ...Object.keys(LEGACY_OPTION_FIELDS),
  "retrieval_backend",
  "msearch_collection",
  "top_k",
  "rerank_enabled",
  "rerank_weight",
  "rerank_candidates",
];

/**
 * Settings saved in the old flat shape (a history entry's request, a
 * conversation's snapshot) in the current one: `retrieval` and `use_sources`.
 * The retriever is left out: the browser only ever sent mSearch, which the
 * collection id finds again. Settings already in the current shape come back
 * as they are.
 */
export function upgradeLegacyRetrievalSettings(settings) {
  if (!settings || typeof settings !== "object" || !LEGACY_FIELDS.some((name) => name in settings)) {
    return settings;
  }
  const upgraded = { ...settings };
  const retrieval = { ...(settings.retrieval || {}) };
  const options = { ...(retrieval.options || {}) };
  for (const [field, option] of Object.entries(LEGACY_OPTION_FIELDS)) {
    if (settings[field] !== undefined && settings[field] !== null) {
      options[option] = settings[field];
    }
  }
  if (settings.msearch_collection === NO_SOURCES_COLLECTION) {
    upgraded.use_sources = false;
  } else if (settings.msearch_collection) {
    retrieval.collection = settings.msearch_collection;
    upgraded.use_sources ??= true;
  }
  if (settings.top_k !== undefined && settings.top_k !== null) {
    retrieval.top_k = Number(settings.top_k);
  }
  if (Object.keys(options).length) {
    retrieval.options = options;
  }
  const rerank = {};
  for (const [field, name] of [["rerank_enabled", "enabled"], ["rerank_weight", "weight"], ["rerank_candidates", "candidates"]]) {
    if (settings[field] !== undefined && settings[field] !== null) {
      rerank[name] = settings[field];
    }
  }
  if (Object.keys(rerank).length) {
    retrieval.rerank = rerank;
  }
  if (Object.keys(retrieval).length) {
    upgraded.retrieval = retrieval;
  }
  for (const field of LEGACY_FIELDS) {
    delete upgraded[field];
  }
  // A version-2 conversation snapshot had every retrieval setting; it now has
  // them in the version-3 shape.
  if (Number(settings.settings_version) === 2) {
    upgraded.settings_version = 3;
  }
  return upgraded;
}

/**
 * A stored entry (history entry or conversation) with its settings upgraded,
 * and those of a conversation's messages (each turn's request).
 */
export function upgradeLegacyEntry(entry) {
  if (!entry || typeof entry !== "object") {
    return entry;
  }
  const settings = upgradeLegacyRetrievalSettings(entry.settings);
  let changed = settings !== entry.settings;
  const messages = Array.isArray(entry.messages)
    ? entry.messages.map((message) => {
      const upgraded = message?.settings ? upgradeLegacyRetrievalSettings(message.settings) : message?.settings;
      if (upgraded === message?.settings) {
        return message;
      }
      changed = true;
      return { ...message, settings: upgraded };
    })
    : entry.messages;
  return changed ? { ...entry, settings, messages } : entry;
}
