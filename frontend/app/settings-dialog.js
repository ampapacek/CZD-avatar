// The Settings dialog: its categories, opening it for the active WP and closing it without
// leaving unsaved profile edits behind.
import { nextTabIndex } from "../ui-state.js";
import { showAccount } from "./account.js";
import {
  cancelScheduledSettingsDialogSync,
  captureSettingsSnapshot,
  flushActiveConversationSettingsPersist,
  syncSettingsDialogEditToOwners,
} from "./conversation-settings-sync.js";
import { settingsDialog } from "./dom.js";
import { renderGlobalPlaceholderDefs, renderInlinePlaceholderDefs } from "./placeholder-editor.js";
import {
  promptEditorDirty,
  resolvePendingPromptEdits,
  setPromptEditMode,
} from "./prompt-editor.js";
import {
  activePromptPresetId,
  applyPromptPresetById,
  defaultPromptPresetId,
  getPromptPresetById,
  presetWpId,
  renderPromptPresets,
} from "./prompt-presets.js";
import { populateCustomProviderFields, renderProviderApiKeyFields } from "./provider-settings.js";
import { renderQueryTransformSettings } from "./query-transform-editor.js";
import { appState } from "./state.js";
import { restorePromptSettings, syncSettingsWp } from "./wp-select.js";

const settingsButton = document.querySelector("#settingsButton");
const closeSettingsButton = document.querySelector("#closeSettingsButton");
const settingsCategoryTabs = document.querySelector("#settingsCategoryTabs");
const settingsCategoryButtons = Array.from(document.querySelectorAll("[role='tab'][data-settings-category]"));
const settingsCategoryPanels = Array.from(document.querySelectorAll("[role='tabpanel'][data-settings-panel]"));

function selectSettingsCategory(category, { focus = false } = {}) {
  const selectedButton = settingsCategoryButtons.find(
    (button) => button.dataset.settingsCategory === category,
  ) || settingsCategoryButtons[0];
  if (!selectedButton) {
    return;
  }
  for (const button of settingsCategoryButtons) {
    const selected = button === selectedButton;
    button.setAttribute("aria-selected", selected ? "true" : "false");
    button.tabIndex = selected ? 0 : -1;
  }
  for (const panel of settingsCategoryPanels) {
    panel.hidden = panel.dataset.settingsPanel !== selectedButton.dataset.settingsCategory;
  }
  if (focus) {
    selectedButton.focus();
  }
  if (selectedButton.dataset.settingsCategory === "account") {
    showAccount();
  }
}

// Every user-initiated close goes through here so unsaved profile edits are
// either saved or dropped before the dialog goes away. False when the dialog stays open.
export async function requestCloseSettings() {
  if (!(await resolvePendingPromptEdits())) {
    return false;
  }
  settingsDialog.close();
  return true;
}

export function initSettingsDialog() {
  settingsCategoryTabs?.addEventListener("click", (event) => {
    const button = event.target.closest("[role='tab'][data-settings-category]");
    if (button) {
      selectSettingsCategory(button.dataset.settingsCategory);
    }
  });

  settingsCategoryTabs?.addEventListener("keydown", (event) => {
    const current = event.target.closest("[role='tab'][data-settings-category]");
    // The account tab is hidden without accounts.
    const tabs = settingsCategoryButtons.filter((button) => !button.hidden);
    const currentIndex = tabs.indexOf(current);
    if (currentIndex < 0) {
      return;
    }
    const nextIndex = nextTabIndex(currentIndex, event.key, tabs.length);
    if (nextIndex === currentIndex && !["Home", "End"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    selectSettingsCategory(tabs[nextIndex].dataset.settingsCategory, { focus: true });
  });

  settingsButton.addEventListener("click", () => {
    if (appState.conversationSettingsActive) {
      flushActiveConversationSettingsPersist();
    }
    renderProviderApiKeyFields();
    populateCustomProviderFields();
    // Scope the Settings editors to the active WP on open; the user can switch.
    syncSettingsWp(appState.activeWpId);
    appState.settingsDialogPreviousSnapshot = appState.conversationSettingsActive ? captureSettingsSnapshot() : null;
    appState.settingsDialogOwnerPromptSnapshot = appState.settingsDialogPreviousSnapshot;
    renderGlobalPlaceholderDefs();
    renderInlinePlaceholderDefs();
    renderQueryTransformSettings();
    selectSettingsCategory("profiles");
    settingsDialog.showModal();
  });

  closeSettingsButton.addEventListener("click", requestCloseSettings);
  settingsDialog.addEventListener("click", (event) => {
    if (event.target === settingsDialog) {
      requestCloseSettings();
    }
  });
  settingsDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    requestCloseSettings();
  });
  settingsDialog.addEventListener("close", () => {
    cancelScheduledSettingsDialogSync();
    // Edits the user chose not to save must not keep steering the main page's
    // queries, so the stored text comes back and the editor is locked again.
    if (promptEditorDirty()) {
      applyPromptPresetById(activePromptPresetId);
    } else if (appState.promptEditMode) {
      setPromptEditMode(false);
    }
    // If the user edited a different WP in Settings, restore the shared editor to the
    // main page's active WP so the main page (which shares the prompt editor state)
    // is left consistent with its own #wpSelect.
    if (appState.settingsWpId && appState.settingsWpId !== appState.activeWpId) {
      appState.settingsWpId = appState.activeWpId;
      if (appState.conversationSettingsActive && appState.settingsDialogPreviousSnapshot) {
        restorePromptSettings(appState.settingsDialogOwnerPromptSnapshot || appState.settingsDialogPreviousSnapshot);
      } else if (presetWpId(getPromptPresetById(activePromptPresetId)) !== appState.activeWpId) {
        applyPromptPresetById(defaultPromptPresetId(appState.activeWpId));
      } else {
        renderPromptPresets(activePromptPresetId);
      }
    }
    syncSettingsDialogEditToOwners();
    appState.settingsDialogPreviousSnapshot = null;
    appState.settingsDialogOwnerPromptSnapshot = null;
  });
}
