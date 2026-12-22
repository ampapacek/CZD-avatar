// WP and collection names for display.
import { NO_SOURCES_COLLECTION, NO_SOURCES_LABEL } from "../source-mode.js";
import { appState } from "./state.js";

export function wpLabel(wpId) {
  return (appState.appSettings.wps || []).find((wp) => wp.id === wpId)?.label || wpId || "—";
}

export function collectionLabel(collectionId) {
  if (collectionId === NO_SOURCES_COLLECTION) {
    return NO_SOURCES_LABEL;
  }
  const collection = (appState.appSettings.wps || [])
    .flatMap((wp) => wp.collections || [])
    .find((item) => item.collection === collectionId);
  return collection?.label || collectionId;
}
