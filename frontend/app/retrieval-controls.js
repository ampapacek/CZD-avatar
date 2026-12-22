// The retrieval controls: collections, retriever options, the "Bez zdrojů" source mode and the
// retrieval settings that requests and snapshots carry.
import {
  collectionKey,
  findRetriever,
  matchingCollectionKey,
  optionValues,
  parseCollectionKey,
  readOptionControls,
  renderOptionControls,
} from "../retrieval-options.js";
import {
  NO_SOURCES_COLLECTION,
  NO_SOURCES_LABEL,
  collectionUsesSources,
  promptUsesSources,
  retrievalEnabled,
} from "../source-mode.js";
import { escapeHtml } from "../util.js";
import {
  flushActiveConversationSettingsPersist,
  scheduleActiveConversationSettingsPersist,
} from "./conversation-settings-sync.js";
import {
  convRetrievalCollection,
  convRetrievalOptionsBox,
  convTopK,
  retrievalCollection,
  retrievalOptionsBox,
  retrieveButton,
  systemPrompt,
  topK,
  topKValue,
  userPromptTemplate,
} from "./dom.js";
import { activePromptPresetId, getPromptPresetById, presetWpId } from "./prompt-presets.js";
import { wpAllowsSelectedProvider } from "./providers.js";
import { appState } from "./state.js";
import { getWpConfig, wpDefaultCollectionKey } from "./wp-select.js";

const promptSourcesLockNote = document.querySelector("#promptSourcesLockNote");
const convPromptSourcesLockNote = document.querySelector("#convPromptSourcesLockNote");

// The collection a prompt without {retrieved_snippets} replaced with "Bez
// zdrojů" ({ wpId, collection }), restored when a prompt with sources returns.
let collectionBeforePromptLock = null;

// The retriever options of the main page and the conversation settings show
// the same values. An edit in one box is read back and drawn into the other.
function handleRetrievalOptionEdit(event) {
  const box = event.currentTarget;
  if (!event.target.dataset?.option) {
    return;
  }
  const retriever = currentRetrieverDescriptor();
  retrievalOptionState = { ...retrievalOptionState, values: readOptionControls(box, retriever) };
  const other = box === retrievalOptionsBox ? convRetrievalOptionsBox : retrievalOptionsBox;
  if (other) {
    renderOptionControls(other, retriever, retrievalOptionState.values, { compact: other === convRetrievalOptionsBox });
    updateSourceModeUi();
  }
  if (box === convRetrievalOptionsBox) {
    if (event.type === "input") {
      scheduleActiveConversationSettingsPersist();
    } else {
      flushActiveConversationSettingsPersist({ force: true });
    }
  }
}

// Collection options are scoped to the active WP. Each WP currently has a
// single collection, but the data model already supports several per WP.
export function populateCollections(currentCollection) {
  const wp = getWpConfig(appState.activeWpId);
  const collections = wp?.collections || [];
  const wpGated = !wpAllowsSelectedProvider(wp);
  const collectionOptions = collections
    .map((collection) => {
      const value = collectionKey(collection.retriever, collection.collection);
      const label = collection.label || collection.collection || collection.id;
      const disabled = wpGated ? " disabled" : "";
      return `<option value="${escapeHtml(value)}"${disabled}>${escapeHtml(label)}</option>`;
    })
    .join("");
  // "Bez zdrojů" sends nothing from a collection, so the provider restriction
  // never disables it.
  retrievalCollection.innerHTML = `${collectionOptions}<option value="${NO_SOURCES_COLLECTION}">${escapeHtml(NO_SOURCES_LABEL)}</option>`;
  const options = Array.from(retrievalCollection.options);
  const realOptions = options.filter((option) => collectionUsesSources(option.value));
  if (currentCollection === NO_SOURCES_COLLECTION) {
    retrievalCollection.value = NO_SOURCES_COLLECTION;
  } else {
    // A gated WP keeps showing its (disabled) collection rather than silently
    // falling back to "Bez zdrojů".
    const enabledCurrent = realOptions.find((option) => option.value === currentCollection && !option.disabled);
    const firstEnabled = realOptions.find((option) => !option.disabled);
    retrievalCollection.value = enabledCurrent?.value || firstEnabled?.value || realOptions[0]?.value || NO_SOURCES_COLLECTION;
  }
  syncRetrievalOptionsToCollection();
  updateSourceModeUi();
}

export function currentUsesSources() {
  return collectionUsesSources(retrievalCollection.value);
}

// The retriever whose options are drawn and their values. "Bez zdrojů" keeps
// the last retriever, so its values come back with a collection.
let retrievalOptionState = { retriever: null, values: {} };

export function retrieverDescriptors() {
  return appState.appSettings.retrieval?.retrievers || [];
}

function currentRetrieverDescriptor() {
  return findRetriever(retrieverDescriptors(), retrievalOptionState.retriever);
}

export function currentRetrievalOptionValues() {
  return { ...retrievalOptionState.values };
}

function renderRetrievalOptions() {
  const retriever = currentRetrieverDescriptor();
  renderOptionControls(retrievalOptionsBox, retriever, retrievalOptionState.values);
  if (convRetrievalOptionsBox) {
    renderOptionControls(convRetrievalOptionsBox, retriever, retrievalOptionState.values, { compact: true });
  }
}

// After the selected collection changed: a collection on another retriever
// draws that retriever's options, keeping the values of the options both
// have. `values` (a restored entry's) replace the current ones.
export function syncRetrievalOptionsToCollection(values = null) {
  const selected = parseCollectionKey(retrievalCollection.value);
  const retrieverId = selected?.retriever ?? retrievalOptionState.retriever
    ?? parseCollectionKey(wpDefaultCollectionKey(getWpConfig(appState.activeWpId)))?.retriever ?? null;
  if (retrieverId === retrievalOptionState.retriever && values === null) {
    return;
  }
  const retriever = findRetriever(retrieverDescriptors(), retrieverId);
  retrievalOptionState = {
    retriever: retrieverId,
    values: optionValues(retriever, values ?? retrievalOptionState.values),
  };
  renderRetrievalOptions();
}

// A snapshot keeps where and how to retrieve, not the reranker.
export function snapshotRetrieval({ retriever, collection, top_k: count, options }) {
  return { retriever, collection, top_k: count, options };
}

// What the request sends as `retrieval`: the selected collection's retriever,
// the shown options and no reranker (the browser never offers one).
export function currentRetrievalPayload() {
  const selected = parseCollectionKey(retrievalCollection.value);
  return {
    retriever: selected?.retriever ?? retrievalOptionState.retriever ?? null,
    collection: selected?.collection ?? null,
    top_k: Number(topK.value),
    options: currentRetrievalOptionValues(),
    rerank: { enabled: false },
  };
}

// A saved `retrieval` (and whether sources were used) back into the controls.
// A collection that is no longer offered falls back to the WP's default.
export function applyRetrievalSettings(retrieval, useSources) {
  const saved = retrieval || {};
  const wp = getWpConfig(appState.activeWpId);
  const key = useSources === false
    ? NO_SOURCES_COLLECTION
    : matchingCollectionKey(wp?.collections, saved) || wpDefaultCollectionKey(wp);
  populateCollections(key);
  if (saved.retriever && !parseCollectionKey(retrievalCollection.value)) {
    retrievalOptionState = { ...retrievalOptionState, retriever: saved.retriever };
  }
  syncRetrievalOptionsToCollection(saved.options || {});
  if (saved.top_k !== undefined && saved.top_k !== null) {
    topK.value = Number(saved.top_k);
    topKValue.value = topK.value;
  }
}

// "Bez zdrojů" and zero documents both mean no retrieval at all.
export function currentRetrievalEnabled() {
  return retrievalEnabled({ collection: retrievalCollection.value, topK: topK.value });
}

// The prompt in the editor is the active one.
export function activePromptUsesSources() {
  return promptUsesSources(
    { systemPrompt: systemPrompt.value, userPromptTemplate: userPromptTemplate.value },
    appState.appSettings.prompt_defaults,
  );
}

// Retrieval-only controls are pointless without sources, and a prompt without
// {retrieved_snippets} holds Kolekce on "Bez zdrojů". The conversation twins
// follow the main controls.
export function updateSourceModeUi() {
  const useSources = currentUsesSources();
  const locked = collectionBeforePromptLock !== null;
  retrieveButton.hidden = !currentRetrievalEnabled();
  const optionControls = [retrievalOptionsBox, convRetrievalOptionsBox]
    .flatMap((box) => Array.from(box?.querySelectorAll("[data-option]") || []));
  for (const control of [topK, convTopK, ...optionControls]) {
    if (control) {
      control.disabled = !useSources;
    }
  }
  for (const control of [retrievalCollection, convRetrievalCollection]) {
    if (control) {
      control.disabled = locked;
    }
  }
  for (const note of [promptSourcesLockNote, convPromptSourcesLockNote]) {
    if (note) {
      note.hidden = !locked;
    }
  }
}

// Called whenever the active prompt changes (picked, loaded or edited): a
// prompt without {retrieved_snippets} holds Kolekce on "Bez zdrojů" and locks
// it; the next prompt with sources restores the collection it replaced (the
// WP's default after a WP switch).
export function syncCollectionWithPrompt() {
  const preset = getPromptPresetById(activePromptPresetId);
  const usesSources = !preset || presetWpId(preset) !== appState.activeWpId || activePromptUsesSources();
  if (!usesSources) {
    if (currentUsesSources()) {
      collectionBeforePromptLock = { wpId: appState.activeWpId, collection: retrievalCollection.value };
      populateCollections(NO_SOURCES_COLLECTION);
      return;
    }
    collectionBeforePromptLock ??= { wpId: appState.activeWpId, collection: NO_SOURCES_COLLECTION };
  } else if (collectionBeforePromptLock !== null) {
    const previous = collectionBeforePromptLock;
    collectionBeforePromptLock = null;
    populateCollections(
      previous.wpId === appState.activeWpId ? previous.collection : wpDefaultCollectionKey(getWpConfig(appState.activeWpId)),
    );
    return;
  }
  updateSourceModeUi();
}

export function initRetrievalControls() {
  topK.addEventListener("input", () => {
    topKValue.value = topK.value;
    updateSourceModeUi();
  });

  for (const box of [retrievalOptionsBox, convRetrievalOptionsBox]) {
    box?.addEventListener("input", handleRetrievalOptionEdit);
    box?.addEventListener("change", handleRetrievalOptionEdit);
  }

  retrievalCollection.addEventListener("change", () => {
    syncRetrievalOptionsToCollection();
    updateSourceModeUi();
  });
}
