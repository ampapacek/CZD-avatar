// A scrolling pane that grows while an answer streams follows the newest
// content only while the reader is already at (or near) its bottom. A reader
// who scrolled up to read earlier text keeps that position.

import { isScrolledToBottom } from "./reasoning-panel.js";

// Runs `update` (which changes the pane's content) and then scrolls the pane to
// its bottom if it was at the bottom before the update, or if `force` is set
// (the reader's own action, such as sending a question, asks to see the end).
// Returns whether the pane followed.
export function updateFollowingBottom(element, update, { force = false } = {}) {
  const follow = force || isScrolledToBottom(element);
  update();
  if (element && follow) {
    element.scrollTop = element.scrollHeight;
  }
  return follow;
}
