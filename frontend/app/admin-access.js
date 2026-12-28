// Admin access in this page: whether the UI treats the user as an admin, and the shared password
// sent with requests. Rights come from a logged-in admin account (account.js) or from the shared
// password verified in Settings (provider-settings.js). The view as a regular user
// (view-as-user.js) hides both until the page is reloaded.
import {
  adminAccountAllowed,
  adminAllowed,
  adminSource,
  passwordHeaders,
  typedPassword,
  unlockedPassword,
} from "../admin-access.js";
import { llmUnlockPassword } from "./dom.js";

const access = { adminAccount: false, passwordVerified: false, viewAsUser: false };
const changeListeners = [];

function currentAccess() {
  return { ...access, typed: llmUnlockPassword.value };
}

function changeAccess(changes) {
  Object.assign(access, changes);
  changeListeners.forEach((listener) => listener());
}

export function setAdminAccount(value) {
  changeAccess({ adminAccount: Boolean(value) });
}

export function setSharedPasswordVerified(value) {
  changeAccess({ passwordVerified: Boolean(value) });
}

// Only a reload ends the view, so nothing here turns it off.
export function setViewingAsUser() {
  changeAccess({ viewAsUser: true });
}

export function viewingAsUser() {
  return access.viewAsUser;
}

// Where the user's admin rights come from ("account", "password" or ""), also during the view as a
// regular user.
export function currentAdminSource() {
  return adminSource(access);
}

export function onAdminAccessChange(listener) {
  changeListeners.push(listener);
}

export function isAdmin() {
  return adminAllowed(access);
}

export function isAdminAccount() {
  return adminAccountAllowed(access);
}

// For a request body, or null: the typed password even when it was not verified here.
export function typedAdminPassword() {
  return typedPassword(currentAccess()) || null;
}

// For a request body, or null: the typed password only with active admin access.
export function unlockedAdminPassword() {
  return unlockedPassword(currentAccess()) || null;
}

export function adminPasswordHeaders() {
  return passwordHeaders(currentAccess());
}
