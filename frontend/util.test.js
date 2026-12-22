import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  nullableInteger,
  nullableNumber,
  nullableString,
  requestError,
  safeJson,
  shortenText,
} from "./util.js";

describe("util", () => {
  it("escapes HTML in any value", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#039;&amp;&#039;&lt;/a&gt;");
    expect(escapeHtml(5)).toBe("5");
  });

  it("reads empty form values as null and keeps zero", () => {
    expect([nullableNumber(""), nullableNumber("0"), nullableNumber("0.5")]).toEqual([null, 0, 0.5]);
    expect([nullableInteger(""), nullableInteger("0"), nullableInteger("12")]).toEqual([null, 0, 12]);
    expect([nullableString("  "), nullableString(null), nullableString(" a ")]).toEqual([null, null, "a"]);
  });

  it("shortens text to the limit, the ellipsis included", () => {
    expect(shortenText("a  b\n c")).toBe("a b c");
    expect(shortenText("abcdef", 4)).toBe("abc…");
  });

  it("reads a body that is not JSON as an empty object", async () => {
    expect(await safeJson(new Response("oops"))).toEqual({});
    expect(await safeJson(new Response('{"a":1}'))).toEqual({ a: 1 });
  });

  it("builds an error with the server's detail, or the fallback without one", () => {
    expect(requestError("Nejde to", "Chyba")).toMatchObject({ message: "Nejde to", detail: "Nejde to" });
    expect(requestError(undefined, "Chyba").message).toBe("Chyba");
  });
});
