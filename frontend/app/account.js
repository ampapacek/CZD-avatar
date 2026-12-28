// User accounts, only when the server runs with AUTH_ENABLED. A logged-out browser never gets here
// (the server sends it to the login page), so this covers the logged-in user: the daily request
// count, password change, logout and, for admins, user management. A logged-in admin also counts as
// unlocked admin access.
import {
  PASSWORD_MIN_LENGTH,
  REGISTRATION_MODE_LABELS,
  USER_STATUS_LABELS,
  accountWithRemaining,
  formatAccountDate,
  passwordProblem,
  quotaText,
} from "../account.js";
import { requestError, safeJson } from "../util.js";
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
const accountAdminSection = document.querySelector("#accountAdminSection");
const registrationModeSelect = document.querySelector("#registrationModeSelect");
const adminUsersStatus = document.querySelector("#adminUsersStatus");
const adminUsersBody = document.querySelector("#adminUsersBody");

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
  accountAdminSection.hidden = !isAdminAccount();
  for (const block of document.querySelectorAll("[data-account-help]")) {
    block.hidden = (block.dataset.accountHelp === "admin") !== isAdminAccount();
  }
  if (!isAdminAccount()) {
    adminUsersBody.replaceChildren();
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

export async function accountRequest(url, { method = "POST", body } = {}) {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? {} : await safeJson(response);
  if (!response.ok) {
    throw requestError(data.detail, "Požadavek se nepovedl.");
  }
  return data;
}

export function setAccountStatus(element, message, variant = "") {
  element.textContent = message;
  element.className = variant ? `status ${variant}` : "status";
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
  if (isAdminAccount()) {
    await loadAdminUsers();
  }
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

function populateRegistrationModes(selected) {
  registrationModeSelect.replaceChildren(
    ...Object.entries(REGISTRATION_MODE_LABELS).map(([value, label]) => new Option(label, value, false, value === selected)),
  );
}

async function loadAdminUsers() {
  setAccountStatus(adminUsersStatus, "Načítám uživatele…");
  try {
    const data = await accountRequest("admin/users", { method: "GET" });
    populateRegistrationModes(data.registration_mode);
    renderAdminUsers(data.users || []);
    const pending = (data.users || []).filter((user) => user.status === "pending").length;
    setAccountStatus(adminUsersStatus, pending ? `Na schválení čeká ${pending}.` : "");
  } catch (error) {
    setAccountStatus(adminUsersStatus, error.message, "error");
  }
}

// Every value goes in through textContent or a form control: an email is
// user input and may contain markup.
function renderAdminUsers(users) {
  adminUsersBody.replaceChildren(...users.map((user) => adminUserRow(user)));
}

function adminUserRow(user) {
  const row = document.createElement("tr");
  row.classList.toggle("is-pending", user.status === "pending");
  const isSelf = user.email === currentAccount.user?.email;

  const email = document.createElement("td");
  email.textContent = user.email;
  email.title = user.last_login_at ? `Naposledy přihlášen(a): ${formatAccountDate(user.last_login_at)}` : "Ještě se nepřihlásil(a).";

  const statusCell = document.createElement("td");
  const status = document.createElement("select");
  status.setAttribute("aria-label", `Stav účtu ${user.email}`);
  status.append(...Object.entries(USER_STATUS_LABELS).map(([value, label]) => new Option(label, value, false, value === user.status)));
  status.disabled = isSelf;
  status.addEventListener("change", () => updateAdminUser(user, { status: status.value }));
  statusCell.append(status);

  const adminCell = document.createElement("td");
  const admin = document.createElement("input");
  admin.type = "checkbox";
  admin.checked = Boolean(user.is_admin);
  admin.disabled = isSelf;
  admin.setAttribute("aria-label", `${user.email} je admin`);
  admin.addEventListener("change", () => updateAdminUser(user, { is_admin: admin.checked }));
  adminCell.append(admin);

  const usage = document.createElement("td");
  usage.textContent = `${user.requests_today} / ${user.requests_total}`;

  const created = document.createElement("td");
  created.textContent = formatAccountDate(user.created_at);

  const actions = document.createElement("td");
  const actionWrap = document.createElement("div");
  actionWrap.className = "account-user-actions";
  // Not on the admin's own row: a reset ends every session, this one too.
  // "Změnit heslo" in the same dialog changes their own and keeps them logged in.
  if (!isSelf) {
    const resetButton = document.createElement("button");
    resetButton.type = "button";
    resetButton.className = "secondary";
    resetButton.textContent = "Nové heslo";
    resetButton.addEventListener("click", () => resetAdminUserPassword(user));
    actionWrap.append(resetButton);
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "secondary";
    deleteButton.textContent = "Smazat";
    deleteButton.addEventListener("click", () => deleteAdminUser(user));
    actionWrap.append(deleteButton);
  }
  actions.append(actionWrap);

  row.append(email, statusCell, adminCell, usage, created, actions);
  return row;
}

async function runAdminAction(action, successMessage) {
  try {
    await action();
    await loadAdminUsers();
    if (successMessage) {
      setAccountStatus(adminUsersStatus, successMessage);
    }
  } catch (error) {
    // Reload first: it rewrites the status line, which would hide the error.
    await loadAdminUsers();
    setAccountStatus(adminUsersStatus, error.message, "error");
  }
}

function updateAdminUser(user, changes) {
  return runAdminAction(
    () => accountRequest(`admin/users/${user.id}`, { method: "PATCH", body: changes }),
    `Účet ${user.email} upraven.`,
  );
}

function resetAdminUserPassword(user) {
  const password = window.prompt(`Nové heslo pro ${user.email} (alespoň ${PASSWORD_MIN_LENGTH} znaků). Předej ho uživateli sám/sama.`);
  if (password === null) {
    return;
  }
  const problem = passwordProblem(password);
  if (problem) {
    setAccountStatus(adminUsersStatus, problem, "error");
    return;
  }
  return runAdminAction(
    () => accountRequest(`admin/users/${user.id}/password`, { body: { password } }),
    `Heslo pro ${user.email} je změněné; jeho přihlášení byla ukončena.`,
  );
}

function deleteAdminUser(user) {
  if (!window.confirm(`Smazat účet ${user.email}? Nejde to vrátit.`)) {
    return;
  }
  return runAdminAction(
    () => accountRequest(`admin/users/${user.id}`, { method: "DELETE" }),
    `Účet ${user.email} smazán.`,
  );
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
  registrationModeSelect.addEventListener("change", () => runAdminAction(
    () => accountRequest("admin/registration-mode", { method: "PUT", body: { mode: registrationModeSelect.value } }),
    "Režim registrace uložen.",
  ));
}
