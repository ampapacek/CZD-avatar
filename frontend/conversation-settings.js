export const CONVERSATION_SETTINGS_VERSION = 3;

// The retrieval fields of `retrieval` in a snapshot.
export const CONVERSATION_RETRIEVAL_SETTING_KEYS = ["retriever", "collection", "top_k", "options"];

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);

export function hasCurrentConversationSettings(settings) {
  return Number(settings?.settings_version) === CONVERSATION_SETTINGS_VERSION;
}

export function hasUsableConversationSettings(settings) {
  return Boolean(settings && typeof settings === "object" && !Array.isArray(settings));
}

// Older conversations keep every setting they already own and borrow only the
// missing retrieval values (and whether sources are used) from the current
// main-page snapshot. This is an effective request/view object; callers must
// not persist it merely because the conversation was opened.
export function effectiveConversationSettings(settings, fallbackSettings) {
  if (!hasUsableConversationSettings(settings)) {
    return hasUsableConversationSettings(fallbackSettings) ? { ...fallbackSettings } : null;
  }
  const effective = { ...settings };
  const retrieval = { ...(settings.retrieval || {}) };
  const fallbackRetrieval = fallbackSettings?.retrieval || {};
  // The retriever comes only with the collection: an upgraded old snapshot
  // names its collection but not its retriever.
  const borrowed = retrieval.collection === undefined
    ? CONVERSATION_RETRIEVAL_SETTING_KEYS
    : CONVERSATION_RETRIEVAL_SETTING_KEYS.filter((key) => key !== "retriever");
  for (const key of borrowed) {
    if (retrieval[key] === undefined && fallbackRetrieval[key] !== undefined) {
      retrieval[key] = fallbackRetrieval[key];
    }
  }
  if (Object.keys(retrieval).length) {
    effective.retrieval = retrieval;
  }
  if (effective.use_sources === undefined && fallbackSettings?.use_sources !== undefined) {
    effective.use_sources = fallbackSettings.use_sources;
  }
  return effective;
}

function sameSettingValue(left, right) {
  if (left === right) {
    return true;
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return false;
}

// A Settings-dialog edit is made while the live controls belong to a
// conversation. Patch only the values that changed during that dialog session
// into the saved main-page snapshot; unrelated conversation-owned values must
// not leak back to the main page.
export function mergeChangedSettings(target, before, after) {
  const merged = { ...(target || {}) };
  const previous = before || {};
  const current = after || {};
  for (const key of new Set([...Object.keys(previous), ...Object.keys(current)])) {
    if (!sameSettingValue(previous[key], current[key])) {
      if (hasOwn(current, key)) {
        merged[key] = current[key];
      } else {
        delete merged[key];
      }
    }
  }
  return merged;
}
