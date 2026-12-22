// Placeholders of the active prompt: resolving built-in, shared, local and inline definitions, the
// controls on the main page, applying their values and the unknown-variable warning.
import { escapeHtml } from "../util.js";
import { LOCAL_PLACEHOLDER_DEFS_STORAGE_KEY } from "./browser-storage.js";
import { systemPrompt, userPromptTemplate } from "./dom.js";
import { activePromptPresetId, getPromptPresetById } from "./prompt-presets.js";
import { activePromptUsesSources } from "./retrieval-controls.js";
import { appState } from "./state.js";

const promptSourcesNote = document.querySelector("#promptSourcesNote");
const promptTemplateWarning = document.querySelector("#promptTemplateWarning");

// System placeholders are filled by the server and never warned about; the two
// parameter placeholders shipped in the code floor (length, custom_instructions)
// are also "known" so they do not trigger the unknown-variable warning.
const KNOWN_PROMPT_VARIABLES = new Set([
  "question",
  "retrieved_snippets",
  "current_date",
  "length",
  "custom_instructions",
]);

// Resolved parameter placeholder defs for the active prompt (name -> def) and the
// current control values (name -> value). Both are rebuilt on every prompt switch.
let activePlaceholderDefs = {};
export let placeholderSelections = {};

// System placeholders are filled by the server and never surfaced as a control.
const SYSTEM_PLACEHOLDERS = new Set(["question", "retrieved_snippets", "current_date"]);

// System placeholders are filled by the server and cannot be edited or deleted.
// Surfaced read-only in the "Proměnné promptu" list for discoverability.
export const SYSTEM_PLACEHOLDER_INFO = [
  { name: "question", label: "Otázka uživatele", note: "doplní server z dotazu" },
  { name: "retrieved_snippets", label: "Nalezený kontext", note: "doplní server z nalezených pasáží" },
  { name: "current_date", label: "Aktuální datum", note: "doplní server (datum na serveru)" },
];

// Merged effective global placeholder defs from /settings (DEFAULT_PLACEHOLDERS
// overlaid by placeholders.json), keyed by name.
export function globalPlaceholderDefs() {
  const records = Array.isArray(appState.appSettings.placeholders) ? appState.appSettings.placeholders : [];
  const defs = {};
  for (const record of records) {
    if (record && record.name) {
      defs[String(record.name)] = record;
    }
  }
  return defs;
}

// Browser-local global placeholder defs (name -> def). These sit between the
// selected prompt's inline defs and the shared server overlay in resolution.
export function localGlobalPlaceholderDefs() {
  return appState.localPlaceholderDefs && typeof appState.localPlaceholderDefs === "object" ? appState.localPlaceholderDefs : {};
}

// Inline placeholder defs declared on the currently selected prompt; these
// override the global defs wholesale.
export function activePromptInlinePlaceholderDefs() {
  const preset = getPromptPresetById(activePromptPresetId);
  const inline = preset && preset.placeholders;
  return inline && typeof inline === "object" && !Array.isArray(inline) ? inline : {};
}

// Resolve the parameter placeholders used by the current prompt text: parse the
// {tokens} from the system + user templates, drop system placeholders, and for
// each remaining token take its def wholesale from the most specific scope:
// inline (selected prompt) -> browser-local global -> shared server overlay
// (DEFAULT_PLACEHOLDERS already merged into appSettings.placeholders). Tokens with
// no def anywhere get no control (they render literally).
function resolveActivePlaceholderDefs() {
  const tokens = new Set([
    ...extractPromptVariables(systemPrompt.value),
    ...extractPromptVariables(userPromptTemplate.value),
  ]);
  const inline = activePromptInlinePlaceholderDefs();
  const local = localGlobalPlaceholderDefs();
  const globals = globalPlaceholderDefs();
  const resolved = {};
  for (const token of tokens) {
    if (SYSTEM_PLACEHOLDERS.has(token)) {
      continue;
    }
    const def = inline[token] || local[token] || globals[token];
    if (def) {
      resolved[token] = def;
    }
  }
  return resolved;
}

// Effective resolved def for a single placeholder name (inline -> local -> shared
// overlay). Used to build the chat request's effective placeholder_defs.
function effectivePlaceholderDef(name) {
  return activePromptInlinePlaceholderDefs()[name]
    || localGlobalPlaceholderDefs()[name]
    || globalPlaceholderDefs()[name]
    || null;
}

// Build the placeholder_defs map sent on a chat request. Carries the FULLY
// RESOLVED effective def (inline -> browser-local global -> shared overlay) for
// each parameter placeholder the prompt uses, not just inline defs. The server is
// stateless about localStorage, so it treats placeholder_defs as the highest
// precedence source; sending effective defs makes it substitute exactly what the
// user configured here (its own overlay + code floor remain a harmless fallback).
export function effectivePlaceholderDefsForRequest() {
  const defs = {};
  for (const name of Object.keys(activePlaceholderDefs)) {
    const def = effectivePlaceholderDef(name);
    if (def) {
      defs[name] = def;
    }
  }
  return defs;
}

function placeholderDefaultValue(def) {
  return typeof def?.default === "string" ? def.default : "";
}

export function loadLocalPlaceholderDefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_PLACEHOLDER_DEFS_STORAGE_KEY) || "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {};
    }
    const defs = {};
    for (const [name, def] of Object.entries(raw)) {
      const normalized = normalizePlaceholderDef(name, def);
      if (normalized) {
        defs[normalized.name] = normalized.def;
      }
    }
    return defs;
  } catch {
    return {};
  }
}

export function persistLocalPlaceholderDefs() {
  localStorage.setItem(LOCAL_PLACEHOLDER_DEFS_STORAGE_KEY, JSON.stringify(appState.localPlaceholderDefs));
}

// Coerce an arbitrary stored object into a clean {name, def} pair, or null.
export function normalizePlaceholderDef(name, def) {
  const slug = slugifyPlaceholderName(name);
  if (!slug || !def || typeof def !== "object") {
    return null;
  }
  const kind = def.kind === "select" ? "select" : "text";
  const options = kind === "select" && Array.isArray(def.options)
    ? def.options
        .map((option) => {
          const optionName = String(option?.name || "").trim();
          if (!optionName) {
            return null;
          }
          return {
            name: optionName,
            label: String(option?.label || optionName).trim(),
            text: String(option?.text || ""),
          };
        })
        .filter(Boolean)
    : [];
  const help = def.help != null && String(def.help).trim() ? String(def.help).trim() : null;
  return {
    name: slug,
    def: {
      label: String(def.label || slug).trim(),
      kind,
      help,
      default: String(def.default || ""),
      options,
    },
  };
}

export function slugifyPlaceholderName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

// Re-render the main-page controls for the active prompt and reset every value to
// its resolved def default. Called on every prompt switch and on prompt-text edits.
export function renderPlaceholderControls() {
  activePlaceholderDefs = resolveActivePlaceholderDefs();
  placeholderSelections = {};
  if (!appState.activePlaceholderContainer) {
    return;
  }
  const entries = Object.entries(activePlaceholderDefs);
  appState.activePlaceholderContainer.innerHTML = entries
    .map(([name, def]) => renderPlaceholderControl(name, def))
    .join("");
  for (const [name, def] of entries) {
    placeholderSelections[name] = placeholderDefaultValue(def);
    const control = appState.activePlaceholderContainer.querySelector(`[data-placeholder="${cssAttrEscape(name)}"]`);
    if (!control) {
      continue;
    }
    control.value = placeholderSelections[name];
    if (def.kind === "select") {
      // If the def default option name is unknown, the browser keeps the first
      // option selected; sync the stored value to whatever is actually selected.
      placeholderSelections[name] = control.value;
    }
    control.addEventListener(def.kind === "select" ? "change" : "input", () => {
      placeholderSelections[name] = control.value;
    });
  }
}

function renderPlaceholderControl(name, def) {
  const label = escapeHtml(def.label || name);
  const help = def.help ? `<small class="field-note">${escapeHtml(def.help)}</small>` : "";
  if (def.kind === "select") {
    const options = (Array.isArray(def.options) ? def.options : [])
      .map((option) => `<option value="${escapeHtml(option.name)}">${escapeHtml(option.label || option.name)}</option>`)
      .join("");
    return `
      <label class="field placeholder-control-field">
        <span>${label}</span>
        <select data-placeholder="${escapeHtml(name)}">${options}</select>
        ${help}
      </label>`;
  }
  return `
    <label class="field placeholder-control-field">
      <span>${label}</span>
      <textarea data-placeholder="${escapeHtml(name)}" rows="2"></textarea>
      ${help}
    </label>`;
}

function cssAttrEscape(value) {
  return String(value).replace(/["\\]/g, "\\$&");
}

// Apply saved history selections on top of freshly rendered controls: keep values
// for placeholders that still exist, ignore those whose placeholder is gone, and
// leave the def default where a saved value is missing.
export function applyPlaceholderSelections(savedSelections) {
  const saved = savedSelections && typeof savedSelections === "object" ? savedSelections : {};
  for (const [name, def] of Object.entries(activePlaceholderDefs)) {
    if (!Object.prototype.hasOwnProperty.call(saved, name)) {
      continue;
    }
    const value = String(saved[name] ?? "");
    const control = appState.activePlaceholderContainer?.querySelector(`[data-placeholder="${cssAttrEscape(name)}"]`);
    if (def.kind === "select") {
      const allowed = (Array.isArray(def.options) ? def.options : []).some((option) => option.name === value);
      if (!allowed) {
        continue;
      }
    }
    placeholderSelections[name] = value;
    if (control) {
      control.value = value;
    }
  }
}

export function updatePromptTemplateWarning() {
  const unknownVariables = unknownPromptVariables([
    systemPrompt.value,
    userPromptTemplate.value,
  ]);
  if (promptSourcesNote) {
    promptSourcesNote.hidden = activePromptUsesSources();
  }
  if (!unknownVariables.length) {
    promptTemplateWarning.hidden = true;
    promptTemplateWarning.textContent = "";
    return;
  }
  promptTemplateWarning.hidden = false;
  promptTemplateWarning.textContent =
    `Neznámé proměnné v promptu: ${unknownVariables.map((name) => `{${name}}`).join(", ")}. ` +
    "Prompt lze uložit; neznámé proměnné zůstanou v odeslaném promptu beze změny.";
}

function unknownPromptVariables(templates) {
  const unknown = new Set();
  const inline = activePromptInlinePlaceholderDefs();
  const local = localGlobalPlaceholderDefs();
  const globals = globalPlaceholderDefs();
  templates.forEach((template) => {
    extractPromptVariables(template).forEach((name) => {
      // Known if it is a system/code-floor placeholder, or resolves to any def.
      const known = KNOWN_PROMPT_VARIABLES.has(name)
        || Object.prototype.hasOwnProperty.call(inline, name)
        || Object.prototype.hasOwnProperty.call(local, name)
        || Object.prototype.hasOwnProperty.call(globals, name);
      if (!known) {
        unknown.add(name);
      }
    });
  });
  return Array.from(unknown).sort();
}

function extractPromptVariables(template) {
  const variables = [];
  const pattern = /\{([A-Za-z_][A-Za-z0-9_]*)(?:![rsa])?(?::[^{}]*)?\}/g;
  let match;
  while ((match = pattern.exec(template || "")) !== null) {
    variables.push(match[1]);
  }
  return variables;
}
