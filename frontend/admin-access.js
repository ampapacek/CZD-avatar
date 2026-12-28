// Who counts as an admin in the UI, and which shared password goes with a request. The live state
// is in app/admin-access.js; the server makes its own checks. While an admin views the page as a
// regular user (`viewAsUser`), nothing is allowed and no password is sent.

// Where admin rights come from: "account" (a logged-in admin account), "password" (the verified
// shared password) or "" (none). The account wins, since it needs no password. The view as a
// regular user does not change it.
export function adminSource({ adminAccount = false, passwordVerified = false } = {}) {
  if (adminAccount) {
    return "account";
  }
  return passwordVerified ? "password" : "";
}

export function adminAllowed(state) {
  return !state?.viewAsUser && adminSource(state) !== "";
}

// Rights only an admin account has: user management, the badge and the admin help.
export function adminAccountAllowed(state) {
  return !state?.viewAsUser && adminSource(state) === "account";
}

// The typed password, verified or not: the server decides what it is worth.
export function typedPassword(state) {
  return state?.viewAsUser ? "" : String(state?.typed || "").trim();
}

// The typed password once admin access is active, else "".
export function unlockedPassword(state) {
  return adminAllowed(state) ? typedPassword(state) : "";
}

// For a request without a body. The password goes in a header, never the URL, which ends up in
// access logs.
export function passwordHeaders(state) {
  const password = typedPassword(state);
  return password ? { "X-Admin-Password": password } : {};
}
