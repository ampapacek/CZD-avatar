import { describe, expect, it } from "vitest";
import {
  adminAccountAllowed,
  adminAllowed,
  adminSource,
  passwordHeaders,
  typedPassword,
  unlockedPassword,
} from "./admin-access.js";

const account = { adminAccount: true, passwordVerified: false, typed: "" };
const password = { adminAccount: false, passwordVerified: true, typed: " secret " };
const neither = { adminAccount: false, passwordVerified: false, typed: "" };

describe("admin rule", () => {
  it.each([
    ["account", account, "account", true, true],
    ["password", password, "password", true, false],
    ["both", { ...account, ...password, adminAccount: true }, "account", true, true],
    ["neither", neither, "", false, false],
  ])("%s", (_name, state, source, admin, adminAccount) => {
    expect(adminSource(state)).toBe(source);
    expect(adminAllowed(state)).toBe(admin);
    expect(adminAccountAllowed(state)).toBe(adminAccount);

    const viewed = { ...state, viewAsUser: true };
    expect(adminSource(viewed)).toBe(source);
    expect(adminAllowed(viewed)).toBe(false);
    expect(adminAccountAllowed(viewed)).toBe(false);
  });
});

describe("shared password in requests", () => {
  it("sends a typed password as it is, trimmed, even unverified", () => {
    const typed = { ...neither, typed: " guess " };
    expect(typedPassword(typed)).toBe("guess");
    expect(passwordHeaders(typed)).toEqual({ "X-Admin-Password": "guess" });
    expect(unlockedPassword(typed)).toBe("");
    expect(unlockedPassword(password)).toBe("secret");
  });

  it("sends no header without a password", () => {
    expect(passwordHeaders(neither)).toEqual({});
  });

  it.each([["account", { ...account, typed: "secret" }], ["password", password], ["neither", { ...neither, typed: "guess" }]])(
    "sends nothing in the view as a regular user: %s",
    (_name, state) => {
      const viewed = { ...state, viewAsUser: true };
      expect(typedPassword(viewed)).toBe("");
      expect(unlockedPassword(viewed)).toBe("");
      expect(passwordHeaders(viewed)).toEqual({});
    },
  );
});
