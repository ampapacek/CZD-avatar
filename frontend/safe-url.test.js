import { describe, expect, it } from "vitest";

import { safeHttpUrl } from "./safe-url.js";
import { renderCitationOverview } from "./citations.js";

const escapeHtml = (value) =>
  String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

describe("safeHttpUrl", () => {
  it("keeps http, https and relative URLs", () => {
    expect(safeHttpUrl("https://example.org/a?b=1")).toBe("https://example.org/a?b=1");
    expect(safeHttpUrl("http://example.org")).toBe("http://example.org");
    expect(safeHttpUrl("/files/doc.pdf")).toBe("/files/doc.pdf");
  });

  it("drops script-capable and empty values", () => {
    for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "", null, undefined]) {
      expect(safeHttpUrl(bad)).toBe("");
    }
  });

  it("is used by the citation overview", () => {
    const map = new Map([["Z1", { title: "T", document_url: "javascript:alert(1)", page_number: "<img onerror=x>" }]]);
    const html = renderCitationOverview(["Z1"], map, escapeHtml);
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
  });
});
