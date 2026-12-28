// User accounts, only when the server runs with AUTH_ENABLED. A logged-out browser never gets here
// (the server sends it to the login page), so this covers the logged-in user: the daily request
// count, password change, logout and, for admins, the link to the admin page. A logged-in admin also
// counts as unlocked admin access.
import {
  accountWithRemaining,
  passwordProblem,
  quotaText,
} from "../account.js";
import { accountRequest, setAccountStatus } from "./account-request.js";
import {
  currentAdminSource,
  isAdminAccount,
  setAdminAccount,
  setSharedPasswordVerified,
  viewingAsUser,
} from "./admin-access.js";
import { renderCacheButton } from "./cache-admin.js";
import { accountDialog } from "./dom.js";
import { renderAccountHistoryMode } from "./history-mode.js";
import { setUnlockStatus, verifyUnlockPassword } from "./provider-settings.js";

// What /settings says about user accounts and the logged-in user.
export let currentAccount = { enabled: false };

const adminLink = document.querySelector("#adminLink");
const accountButton = document.querySelector("#accountButton");
const closeAccountButton = document.querySelector("#closeAccountButton");
const accountEmail = document.querySelector("#accountEmail");
const accountAdminBadge = document.querySelector("#accountAdminBadge");
const accountQuota = document.querySelector("#accountQuota");
const logoutButton = document.querySelector("#logoutButton");
const passwordChangeForm = document.querySelector("#passwordChangeForm");
const currentPasswordInput = document.querySelector("#currentPassword");
const newPasswordInput = document.querySelector("#newPassword");
const newPasswordConfirmInput = document.querySelector("#newPasswordConfirm");
const passwordChangeStatus = document.querySelector("#passwordChangeStatus");

export function applyAccount(account) {
  const wasAdmin = currentAdminSource() === "account";
  currentAccount = account && typeof account === "object" ? account : { enabled: false };
  setAdminAccount(currentAccount.enabled && currentAccount.user?.is_admin);
  if (wasAdmin && currentAdminSource() !== "account") {
    // Demoted meanwhile: only a typed shared password can keep admin access.
    setSharedPasswordVerified(false);
    if (!viewingAsUser()) {
      setUnlockStatus("");
      verifyUnlockPassword({ silent: true });
    }
  }
  if (currentAccount.enabled && !currentAccount.user) {
    // /auth/me after the session ended: nothing here is valid any more.
    goToLogin();
    return;
  }
  accountButton.hidden = !currentAccount.enabled;
  if (!currentAccount.enabled) {
    return;
  }
  accountButton.title = `Účet ${currentAccount.user.email}: denní limit dotazů, změna hesla a odhlášení.`;
  accountEmail.textContent = currentAccount.user.email;
  renderAccountRights();
  if (isAdminAccount()) {
    setUnlockStatus("Admin přístup je aktivní díky přihlášenému admin účtu.", "success");
  }
  renderCacheButton();
  renderAccountHistoryMode();
}

// The link to the admin page and the parts of the dialog that depend on admin rights.
export function renderAccountRights() {
  adminLink.hidden = !isAdminAccount();
  accountAdminBadge.hidden = !isAdminAccount();
  for (const block of document.querySelectorAll("[data-account-help]")) {
    block.hidden = (block.dataset.accountHelp === "admin") !== isAdminAccount();
  }
  renderAccountQuota();
}

function renderAccountQuota() {
  accountQuota.textContent = quotaText(currentAccount, { viewAsUser: viewingAsUser() });
}

export function goToLogin() {
  window.location.href = `login${window.location.search}`;
}

export function handleAccountResponse(response) {
  // The app page only ever calls the API logged in (a wrong current password is
  // a 400), so any 401 means the session expired or an admin ended it.
  if (response.status === 401) {
    goToLogin();
    return;
  }
  const remaining = response.headers.get("X-Daily-Requests-Remaining");
  if (remaining !== null && currentAccount.enabled) {
    currentAccount = accountWithRemaining(currentAccount, remaining);
    renderAccountQuota();
  }
}

async function refreshAccount() {
  try {
    applyAccount(await accountRequest("auth/me", { method: "GET" }));
  } catch {
    /* Keep the last known state; the count is refreshed by the next answer anyway. */
  }
}

async function openAccountDialog() {
  setAccountStatus(passwordChangeStatus, "");
  accountDialog.showModal();
  await refreshAccount();
}

async function changeOwnPassword(event) {
  event.preventDefault();
  const problem = passwordProblem(newPasswordInput.value, newPasswordConfirmInput.value);
  if (problem) {
    setAccountStatus(passwordChangeStatus, problem, "error");
    return;
  }
  try {
    await accountRequest("auth/password", {
      body: { current_password: currentPasswordInput.value, new_password: newPasswordInput.value },
    });
    passwordChangeForm.reset();
    setAccountStatus(passwordChangeStatus, "Heslo je změněné. Ostatní přihlášení byla ukončena.");
  } catch (error) {
    setAccountStatus(passwordChangeStatus, error.message, "error");
  }
}

async function logoutAccount() {
  try {
    await accountRequest("auth/logout");
  } finally {
    window.location.href = "login";
  }
}

export function initAccount() {
  accountButton.addEventListener("click", () => openAccountDialog());
  closeAccountButton.addEventListener("click", () => accountDialog.close());
  accountDialog.addEventListener("click", (event) => {
    if (event.target === accountDialog) {
      accountDialog.close();
    }
  });
  logoutButton.addEventListener("click", () => logoutAccount());
  passwordChangeForm.addEventListener("submit", changeOwnPassword);
}
