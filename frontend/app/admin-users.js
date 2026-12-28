// The users tab of the admin page (`/admin`): the registration mode and the accounts.
import {
  PASSWORD_MIN_LENGTH,
  REGISTRATION_MODE_LABELS,
  USER_STATUS_LABELS,
  formatAccountDate,
  passwordProblem,
} from "../account.js";
import { accountRequest, setAccountStatus } from "./account-request.js";

const registrationModeSelect = document.querySelector("#registrationModeSelect");
const adminUsersStatus = document.querySelector("#adminUsersStatus");
const adminUsersBody = document.querySelector("#adminUsersBody");

// The admin's own row offers nothing that would lock them out.
let ownEmail;

function populateRegistrationModes(selected) {
  registrationModeSelect.replaceChildren(
    ...Object.entries(REGISTRATION_MODE_LABELS).map(([value, label]) => new Option(label, value, false, value === selected)),
  );
}

export async function loadAdminUsers() {
  setAccountStatus(adminUsersStatus, "Načítám uživatele…");
  try {
    const [account, data] = await Promise.all([
      accountRequest("auth/me", { method: "GET" }),
      accountRequest("admin/users", { method: "GET" }),
    ]);
    ownEmail = account.user?.email;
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
  const isSelf = user.email === ownEmail;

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
  // "Změnit heslo" in the app's account dialog changes their own and keeps them logged in.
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

export function initAdminUsers() {
  registrationModeSelect.addEventListener("change", () => runAdminAction(
    () => accountRequest("admin/registration-mode", { method: "PUT", body: { mode: registrationModeSelect.value } }),
    "Režim registrace uložen.",
  ));
}
