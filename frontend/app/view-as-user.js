// "View as regular user": an admin sees the page as a user without admin rights. The view lives in
// memory only and ends with a page reload, which brings back the stored settings. It is a browser
// view: with an admin account the server still sees an admin.
import { renderAccountRights } from "./account.js";
import {
  currentAdminSource,
  isAdmin,
  onAdminAccessChange,
  setViewingAsUser,
  viewingAsUser,
} from "./admin-access.js";
import {
  flushActiveConversationSettingsPersist,
  refreshConversationModelAccess,
  setConversationSettingsPopover,
} from "./conversation-settings-sync.js";
import { statusEl } from "./dom.js";
import { answerInProgress, answersLostOnReload } from "./history-mode.js";
import { activeHistoryTab } from "./history.js";
import { renderGlobalPlaceholderDefs, renderInlinePlaceholderDefs } from "./placeholder-editor.js";
import { promptEditorDirty } from "./prompt-editor.js";
import { activePromptPresetId, renderPromptPresets } from "./prompt-presets.js";
import { showUserViewInSettings } from "./provider-settings.js";
import { refreshModelOptions } from "./providers.js";
import { renderQueryTransformSettings } from "./query-transform-editor.js";
import { renderSharedHistory } from "./shared-history.js";

const banner = document.querySelector("#viewAsUserBanner");
const backButton = document.querySelector("#viewAsUserBackButton");
// The same action in Settings, whose dialog covers the banner.
const settingsBackButton = document.querySelector("#viewAsUserSettingsBackButton");
const backButtons = [backButton, settingsBackButton];
// One switch per source of admin rights: in the account dialog and next to the shared password.
const switches = Array.from(document.querySelectorAll("[data-view-as-user]"));
const adminHelp = document.querySelectorAll("[data-admin-help]");

function renderAdminParts() {
  for (const element of adminHelp) {
    element.hidden = !isAdmin();
  }
  for (const element of switches) {
    element.hidden = viewingAsUser() || element.dataset.viewAsUser !== currentAdminSource();
  }
}

// Why the view cannot start now; empty when it can.
function switchRefusal() {
  if (answerInProgress()) {
    return "Počkej, až se dokončí rozpracovaná odpověď.";
  }
  if (promptEditorDirty()) {
    return "Profil má neuložené změny. Nejdřív ho ulož nebo zavři nastavení.";
  }
  return "";
}

let refusalTimer = null;

// Shows the refusal under the switches and keeps it up to date until the view can start.
function showSwitchRefusal() {
  const message = switchRefusal();
  for (const element of switches) {
    const note = element.querySelector("[role='status']");
    if (note.textContent !== message) {
      note.textContent = message;
    }
  }
  clearTimeout(refusalTimer);
  refusalTimer = message ? setTimeout(showSwitchRefusal, 500) : null;
  return Boolean(message);
}

function closeDialog(dialog) {
  return new Promise((resolve) => {
    dialog.addEventListener("close", resolve, { once: true });
    dialog.close();
  });
}

async function startViewAsUser() {
  if (showSwitchRefusal()) {
    return;
  }
  // Changes made as an admin are saved before the view starts, those from closing Settings too.
  await Promise.all(Array.from(document.querySelectorAll("dialog[open]"), closeDialog));
  flushActiveConversationSettingsPersist();
  setConversationSettingsPopover(false);

  setViewingAsUser();
  showUserViewInSettings();
  statusEl.className = "status";
  statusEl.textContent = "";
  refreshModelOptions();
  refreshConversationModelAccess();
  renderPromptPresets(activePromptPresetId);
  renderGlobalPlaceholderDefs();
  renderInlinePlaceholderDefs();
  renderQueryTransformSettings();
  if (activeHistoryTab === "shared") {
    renderSharedHistory();
  }
  renderAccountRights();
  banner.hidden = false;
  settingsBackButton.hidden = false;
  backButton.focus();
}

function setBackButtonsDisabled(disabled) {
  for (const button of backButtons) {
    button.disabled = disabled;
  }
}

async function endViewAsUser() {
  setBackButtonsDisabled(true);
  try {
    const warnings = [];
    if (answerInProgress()) {
      warnings.push("Odpověď se ještě generuje a nedokončí se.");
    }
    if (await answersLostOnReload()) {
      warnings.push("Některé odpovědi nejsou uložené a zmizí.");
    }
    if (warnings.length && !window.confirm(`Návrat obnoví stránku. ${warnings.join(" ")}\n\nOpravdu se vrátit?`)) {
      return;
    }
    window.location.reload();
  } finally {
    setBackButtonsDisabled(false);
  }
}

export function initViewAsUser() {
  onAdminAccessChange(renderAdminParts);
  for (const element of switches) {
    element.querySelector("button").addEventListener("click", startViewAsUser);
  }
  for (const button of backButtons) {
    button.addEventListener("click", endViewAsUser);
  }
}
