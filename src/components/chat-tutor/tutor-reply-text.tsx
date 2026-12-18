import Markdown, { MarkdownToJSX, RuleType } from "markdown-to-jsx";
import React from "react";
import { ErrorBoundary } from "react-error-boundary";

// Model output shown to a student: every parsed element passes through a createElement that keeps
// only text tags. The parser's attributes are dropped but an <ol>'s start and a table cell's alignment,
// which becomes a class. What it adds itself is the table's scroll area and plain p, strong and span
// elements standing in for headings, images, footnotes and task boxes.
const kTextTags = new Set([
  "p", "strong", "em", "del", "mark", "sup", "code", "pre", "blockquote",
  "ul", "ol", "li", "br", "hr", "thead", "tbody", "tr",
]);
const kCellAlignments = new Set(["left", "center", "right"]);
// Added after a "[label]" by textForParser, and removed again from code, which shows what the reply wrote.
const kLabelJoiner = "\u2060";
const kJoinedLabelEnd = new RegExp(`\\]${kLabelJoiner}`, "g");

const isEmpty = (children: React.ReactNode[]): boolean =>
  children.every(child => Array.isArray(child) ? isEmpty(child) :
    child == null || child === "" || typeof child === "boolean");

// The live region gets no table scroll area: it is visually hidden, so a focusable one there would be
// an invisible tab stop.
const replyElementFactory = (announce: boolean): MarkdownToJSX.Options["createElement"] =>
  function createReplyElement(tag, props, ...children) {
    const { key, alt, type, checked, start, style } = (props ?? {}) as { key?: React.Key; alt?: string;
      type?: string; checked?: boolean; start?: unknown; style?: { textAlign?: unknown } };
    if (tag === "p" && isEmpty(children)) return null;
    if (tag === "ol" && typeof start === "number" && start !== 1) {
      return React.createElement(tag, { key, start }, ...children);
    }
    if (tag === "code") {
      return React.createElement(tag, { key },
        ...children.map(child => typeof child === "string" ? child.replace(kJoinedLabelEnd, "]") : child));
    }
    if (typeof tag === "string" && kTextTags.has(tag)) return React.createElement(tag, { key }, ...children);
    if (tag === "th" || tag === "td") {
      const align = style?.textAlign;
      const className = typeof align === "string" && kCellAlignments.has(align) ? `align-${align}` : undefined;
      return React.createElement(tag, { key, className }, ...children);
    }
    if (tag === "table") {
      const table = React.createElement("table", announce ? { key } : null, ...children);
      if (announce) return table;
      // A wide table scrolls in its own area, which the keyboard can reach.
      return <div key={key} className="reply-table" role="group" aria-label="Table" tabIndex={0}>{table}</div>;
    }
    if (typeof tag === "string" && /^h[1-6]$/.test(tag)) return <p key={key}><strong>{children}</strong></p>;
    if (tag === "img") return alt ? <span key={key}>{alt}</span> : null;
    // Each footnote definition is a div with an id taken from the text; it keeps its own line, not the id.
    if (tag === "div" && (props as { id?: unknown } | null)?.id !== undefined) return <p key={key}>{children}</p>;
    // Screen readers skip the brackets, so the box's state is also given in words.
    if (tag === "input") {
      return type === "checkbox"
        ? <span key={key}><span aria-hidden="true">{checked ? "[x]" : "[ ]"}</span>
            <span className="visually-hidden">{checked ? "Done:" : "Not done:"}</span>
          </span>
        : null;
    }
    // Links, footnote sections, the outer wrapper and anything else keep their text and lose the element.
    return React.createElement(React.Fragment, { key }, ...children);
  };

const replyOptions = (announce: boolean): MarkdownToJSX.Options => ({
  disableParsingRawHTML: true,
  forceWrapper: true,
  wrapper: React.Fragment,
  createElement: replyElementFactory(announce),
  // The parser builds a GitHub alert's ("> [!TIP]") title as raw HTML, which it cannot render with raw
  // HTML parsing off, so the alert is rendered here as a quote headed by its name.
  renderRule(next, node, renderChildren, state) {
    if (node.type !== RuleType.blockQuote || !node.alert) return next();
    const name = node.alert.charAt(0).toUpperCase() + node.alert.slice(1).toLowerCase();
    return (
      <blockquote key={state.key}><p><strong>{name}</strong></p>{renderChildren(node.children, state)}</blockquote>
    );
  },
});
const kReplyOptions = replyOptions(false);
const kAnnounceOptions = replyOptions(true);

// Inputs the parser's regexes can take seconds on, and an HTML comment it would delete, are shown plain.
// A code fence's info string can hold markup that one of those regexes backtracks on, including a fence
// that opens a list item or sits in a quote.
const kMaxParsedLength = 4000;
const kMaxBrackets = 100;
const kLongRun = /([`*_~[\]()>|\-\s])\1{199,}/;
const kFenceInfoMarkup = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*(?:`{3,}|~{3,})[^\n]*</m;
const isParseable = (text: string) =>
  text.length <= kMaxParsedLength && !kLongRun.test(text) && !text.includes("<!--") &&
  !kFenceInfoMarkup.test(text) && (text.match(/[[<]/g)?.length ?? 0) <= kMaxBrackets;

// The parser reads an underscore inside a word ("sensor_1_value") and an asterisk between spaces
// ("3 * 4") as emphasis. Both are escaped, except in URLs and fenced code, which show the backslash.
const kFenceLine = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*(`{3,}|~{3,})/;
const kFenceEnd = /(`{3,}|~{3,})[ \t]*$/;
const kLiteralMarker = /(\S*:\/\/\S*)|([\p{L}\p{N}])_(?=[\p{L}\p{N}])|([^\s*][ \t]+)\*(?=[ \t])/gu;
function escapeLiteralMarkers(text: string) {
  let fence: string | undefined;
  return text.split("\n").map(line => {
    const marker = kFenceLine.exec(line)?.[1];
    if (fence) {
      // The parser also closes a block at a fence that ends a code line.
      const closing = kFenceEnd.exec(line)?.[1] ?? marker;
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined;
      return line;
    }
    if (marker) {
      fence = marker;
      return line;
    }
    return line.replace(kLiteralMarker, (_match, url, letter, space) =>
      url ?? (letter ? `${letter}\\_` : `${space}\\*`));
  }).join("\n");
}

// The parser also drops two things a reply can contain by accident. A leading "---" block reads as
// front matter, which a leading newline prevents. A "[label]: text" line reads as a link definition,
// which an invisible word joiner after the label prevents, unless its target is a real URL.
const kLabelBeforeColon = /(\[(?!\^)[^\]\n]*\])(?=:(?!\s*<?(?:https?|mailto):))/g;
const textForParser = (text: string) =>
  escapeLiteralMarkers(/^---[ \t]*\n/.test(text) ? `\n${text}` : text).replace(kLabelBeforeColon, `$1${kLabelJoiner}`);

interface IProps {
  text: string;
  // For the visually hidden live region, which needs the reply's text and no controls.
  announce?: boolean;
}

// Memoized: the chat re-renders on every keystroke in its input, and each render would parse again.
export const TutorReplyText = React.memo(({ text, announce = false }: IProps) => {
  const fallback = <span className="reply-fallback">{text}</span>;
  // The parser deletes form feeds before reading, so the guard checks the text without them too.
  const parsed = text.replace(/\f/g, "");
  if (!isParseable(parsed)) return fallback;
  return (
    <ErrorBoundary fallback={fallback} resetKeys={[text]}>
      <Markdown options={announce ? kAnnounceOptions : kReplyOptions}>{textForParser(parsed)}</Markdown>
    </ErrorBoundary>
  );
});
TutorReplyText.displayName = "TutorReplyText";
