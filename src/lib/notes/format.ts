// Markdown formatting helpers behind the note toolbar (SPEC §2, owner
// request 2026-09-22). Pure — no React, no DOM: each helper takes the
// text plus the selection and returns the new text with where the
// selection should land, so a textarea can apply it and tests can pin
// the exact behaviour.

export type Selection = { start: number; end: number };
export type FormatResult = { text: string; start: number; end: number };

export type InlineFormat = "bold" | "italic" | "underline";
export type BlockFormat = "h1" | "h2" | "bullets" | "numbered";
export type Format = InlineFormat | BlockFormat;

// Underline has no markdown syntax; `<u>` is the one HTML tag the
// renderer understands (see lib/notes/underline.ts).
const INLINE: Record<InlineFormat, { open: string; close: string }> = {
  bold: { open: "**", close: "**" },
  italic: { open: "_", close: "_" },
  underline: { open: "<u>", close: "</u>" },
};

const PLACEHOLDER: Record<InlineFormat, string> = {
  bold: "bold text",
  italic: "italic text",
  underline: "underlined text",
};

/**
 * Wrap the selection in the inline marker, or unwrap it when it is
 * already wrapped (so the button toggles). An empty selection inserts a
 * placeholder and selects it, so typing replaces it.
 */
export function toggleInline(
  text: string,
  sel: Selection,
  format: InlineFormat
): FormatResult {
  const { open, close } = INLINE[format];
  const start = Math.min(sel.start, sel.end);
  const end = Math.max(sel.start, sel.end);
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);

  // Already wrapped, markers just outside the selection → unwrap.
  if (before.endsWith(open) && after.startsWith(close)) {
    return {
      text: before.slice(0, -open.length) + selected + after.slice(close.length),
      start: start - open.length,
      end: end - open.length,
    };
  }
  // Already wrapped, markers inside the selection → unwrap.
  if (
    selected.startsWith(open) &&
    selected.endsWith(close) &&
    selected.length >= open.length + close.length
  ) {
    const inner = selected.slice(open.length, selected.length - close.length);
    return { text: before + inner + after, start, end: start + inner.length };
  }
  const body = selected || PLACEHOLDER[format];
  return {
    text: before + open + body + close + after,
    start: start + open.length,
    end: start + open.length + body.length,
  };
}

function lineBounds(text: string, sel: Selection): { from: number; to: number } {
  const start = Math.min(sel.start, sel.end);
  const end = Math.max(sel.start, sel.end);
  const from = text.lastIndexOf("\n", start - 1) + 1;
  const nextBreak = text.indexOf("\n", end);
  const to = nextBreak === -1 ? text.length : nextBreak;
  return { from, to };
}

const HEADING_RE = /^#{1,6}\s+/;
const BULLET_RE = /^[-*]\s+/;
const NUMBER_RE = /^\d+\.\s+/;

/**
 * Apply a block format to every line the selection touches. Headings
 * toggle (a second press removes them); list formats renumber and toggle
 * the same way. The whole block ends up selected.
 */
export function toggleBlock(
  text: string,
  sel: Selection,
  format: BlockFormat
): FormatResult {
  const { from, to } = lineBounds(text, sel);
  const lines = text.slice(from, to).split("\n");
  const strip = (l: string) =>
    l.replace(HEADING_RE, "").replace(BULLET_RE, "").replace(NUMBER_RE, "");

  let out: string[];
  if (format === "h1" || format === "h2") {
    const marker = format === "h1" ? "# " : "## ";
    const allSet = lines.every((l) => l.startsWith(marker));
    out = lines.map((l) => (allSet ? l.slice(marker.length) : marker + strip(l)));
  } else if (format === "bullets") {
    const allSet = lines.every((l) => BULLET_RE.test(l));
    out = lines.map((l) => (allSet ? l.replace(BULLET_RE, "") : "- " + strip(l)));
  } else {
    const allSet = lines.every((l) => NUMBER_RE.test(l));
    out = lines.map((l, i) =>
      allSet ? l.replace(NUMBER_RE, "") : `${i + 1}. ` + strip(l)
    );
  }
  const block = out.join("\n");
  return { text: text.slice(0, from) + block + text.slice(to), start: from, end: from + block.length };
}

export function applyFormat(text: string, sel: Selection, format: Format): FormatResult {
  return format === "bold" || format === "italic" || format === "underline"
    ? toggleInline(text, sel, format)
    : toggleBlock(text, sel, format);
}

/** Keyboard shortcut → format, for the editor's keydown handler. */
export function shortcutFormat(e: {
  key: string;
  /** The physical key: with Shift held, `key` is "*" or "&" on most layouts. */
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): Format | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (e.shiftKey) {
    if (e.code === "Digit8" || k === "8" || k === "*") return "bullets";
    if (e.code === "Digit7" || k === "7" || k === "&") return "numbered";
    return null;
  }
  if (k === "b") return "bold";
  if (k === "i") return "italic";
  if (k === "u") return "underline";
  return null;
}

/**
 * One line of plain text from note markdown, for places that show a note
 * as a touch rather than a document (the Recent interactions strip):
 * markers and mention/link syntax stripped, whitespace collapsed, cut on
 * a word at `max` characters.
 */
export function noteSnippet(bodyMd: string, max = 160): string {
  const text = bodyMd
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links + mentions → label
    .replace(/<\/?u>/gi, "")
    .replace(/^\s{0,3}(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s?)/gm, "") // block markers
    .replace(/(\*\*|__|[*_~`])/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return (space > max / 2 ? cut.slice(0, space) : cut.slice(0, max)).trimEnd() + "…";
}

/**
 * A short fingerprint of a note's text, for "is the stored note still the
 * one I started from?". An editor sends the fingerprint of the text it
 * last knew to be saved; the server compares it with the stored text's.
 * (Not the note's updated_at: ticking "counts as interaction" or adding
 * an attachment changes that without changing a word.)
 */
export function bodyVersion(body: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    h ^= body.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${body.length}:${h.toString(16)}`;
}
