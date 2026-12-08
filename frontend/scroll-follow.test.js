import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import { updateFollowingBottom } from "./scroll-follow.js";

// jsdom has no layout: the pane gets a fixed viewport and a content height of
// 10 px per line of text. scrollTop is clamped as a browser clamps it.
function pane({ clientHeight = 100, lineHeight = 10 } = {}) {
  const { document } = new JSDOM("<div id='pane'></div>").window;
  const element = document.querySelector("#pane");
  let scrollTop = 0;
  const scrollHeight = () => Math.max(clientHeight, element.textContent.split("\n").length * lineHeight);
  Object.defineProperty(element, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(element, "scrollHeight", { configurable: true, get: scrollHeight });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value) => {
      scrollTop = Math.max(0, Math.min(value, scrollHeight() - clientHeight));
    },
  });
  return element;
}

function lines(count) {
  return Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n");
}

describe("updateFollowingBottom", () => {
  it("follows new content when the reader is at the bottom", () => {
    const element = pane();
    element.textContent = lines(30);
    element.scrollTop = element.scrollHeight;
    const followed = updateFollowingBottom(element, () => {
      element.textContent = lines(40);
    });
    expect(followed).toBe(true);
    expect(element.scrollTop).toBe(300);
  });

  it("follows when the reader is a few pixels short of the bottom", () => {
    const element = pane();
    element.textContent = lines(30);
    element.scrollTop = 190;
    updateFollowingBottom(element, () => {
      element.textContent = lines(40);
    });
    expect(element.scrollTop).toBe(300);
  });

  it("keeps the position of a reader who scrolled up", () => {
    const element = pane();
    element.textContent = lines(30);
    element.scrollTop = 50;
    const followed = updateFollowingBottom(element, () => {
      element.textContent = lines(40);
    });
    expect(followed).toBe(false);
    expect(element.scrollTop).toBe(50);
  });

  it("scrolls to the bottom when forced, wherever the reader was", () => {
    const element = pane();
    element.textContent = lines(30);
    element.scrollTop = 0;
    updateFollowingBottom(
      element,
      () => {
        element.textContent = lines(40);
      },
      { force: true },
    );
    expect(element.scrollTop).toBe(300);
  });

  it("still runs the update without a pane", () => {
    let ran = false;
    updateFollowingBottom(null, () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});
