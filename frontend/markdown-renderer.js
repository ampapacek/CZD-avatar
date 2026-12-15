import createDOMPurify from "dompurify";
import MarkdownIt from "markdown-it";

import { extractOrderedCitationIds } from "./sources-panel.js";
import {
  buildCitationMap,
  createCitationPlugin,
  prepareCitationMarkdown,
  renderCitationOverview,
} from "./citations.js";

const markdownIt = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: false,
});

markdownIt.use(createCitationPlugin());

const defaultLinkOpen = markdownIt.renderer.rules.link_open
  || ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));
markdownIt.renderer.rules.link_open = (tokens, index, options, env, self) => {
  tokens[index].attrSet("target", "_blank");
  tokens[index].attrSet("rel", "noreferrer");
  return defaultLinkOpen(tokens, index, options, env, self);
};
// A table cell cannot hold a line break in Markdown, so models write `<br>`
// there. Raw HTML stays off; inside table cells only, `<br>` in plain text
// becomes a line break. Code spans keep it literally.
const CELL_BREAK = /<br\s*\/?>/i;
markdownIt.core.ruler.push("table_cell_breaks", (state) => {
  let cellDepth = 0;
  for (const token of state.tokens) {
    if (token.type === "td_open" || token.type === "th_open") cellDepth += 1;
    else if (token.type === "td_close" || token.type === "th_close") cellDepth -= 1;
    else if (cellDepth > 0 && token.type === "inline" && token.children) {
      token.children = token.children.flatMap((child) => splitCellBreaks(child, state));
    }
  }
});

function splitCellBreaks(token, state) {
  if (token.type !== "text" || !CELL_BREAK.test(token.content)) return [token];
  const parts = token.content.split(new RegExp(CELL_BREAK.source, "gi"));
  return parts.flatMap((part, index) => {
    const tokens = [];
    if (index > 0) tokens.push(new state.Token("hardbreak", "br", 0));
    if (part) {
      const text = new state.Token("text", "", 0);
      text.content = part;
      tokens.push(text);
    }
    return tokens;
  });
}

markdownIt.renderer.rules.table_open = () => '<div class="markdown-table-wrap"><table>\n';
markdownIt.renderer.rules.table_close = () => "</table></div>\n";

const purifier = createDOMPurify(globalThis.window);
const SANITIZE_OPTIONS = {
  ALLOWED_TAGS: [
    "a", "blockquote", "br", "code", "details", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6",
    "hr", "li", "ol", "p", "pre", "s", "section", "span", "strong", "sup", "table", "tbody",
    "summary", "td", "th", "thead", "tr", "ul",
  ],
  ALLOWED_ATTR: ["class", "data-citation-id", "href", "id", "rel", "start", "target", "title"],
  ALLOW_DATA_ATTR: false,
};

export function renderMarkdown(markdown, sources = []) {
  const input = String(markdown || "");
  try {
    const citationMap = buildCitationMap(sources);
    const env = { citationMap, orderedCitationIds: [] };
    const answerHtml = markdownIt.render(prepareCitationMarkdown(input), env);
    const overviewHtml = renderCitationOverview(env.orderedCitationIds, citationMap, markdownIt.utils.escapeHtml);
    return purifier.sanitize(`<div class="markdown-content">${answerHtml}${overviewHtml}</div>`, SANITIZE_OPTIONS);
  } catch {
    return `<div class="markdown-content"><p>${markdownIt.utils.escapeHtml(input).replace(/\n/g, "<br>")}</p></div>`;
  }
}

export function extractCitationIds(text) {
  return new Set(extractOrderedCitationIds(text));
}
