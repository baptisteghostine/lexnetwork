// Mention handling for note markdown. Pure — no DB, no React.
//
// Mentions are stored inside the markdown body as ordinary links with a
// mention:// URI, e.g.  [@Ana Silva](mention://contact/12)  or
// [#NYC Founders](mention://group/3). The note_mentions rows are always
// derived from the body by parseMentions() on save, so body and rows can
// never drift.

export type Mention = {
  kind: "contact" | "group";
  id: number;
  label: string;
};

const MENTION_RE = /\[([^\]]+)\]\(mention:\/\/(contact|group)\/(\d+)\)/g;

export function parseMentions(bodyMd: string): Mention[] {
  const seen = new Set<string>();
  const out: Mention[] = [];
  for (const m of bodyMd.matchAll(MENTION_RE)) {
    const kind = m[2] as Mention["kind"];
    const id = Number(m[3]);
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, id, label: m[1] });
  }
  return out;
}

/** Builds the markdown snippet inserted by the autocomplete. */
export function mentionMarkdown(mention: Mention): string {
  const sigil = mention.kind === "contact" ? "@" : "#";
  // The label sits inside a markdown link, so a name carrying brackets
  // could close it and open a link or an image of its own — names come
  // from imports and from the agent connector, not only from the owner.
  const safe = mention.label.replace(/\[/g, "(").replace(/\]/g, ")").replace(/\s+/g, " ").trim();
  const label = safe.startsWith(sigil) ? safe : `${sigil}${safe}`;
  return `[${label}](mention://${mention.kind}/${mention.id})`;
}

/**
 * Finds an in-progress mention trigger just before the caret: an "@" or "#"
 * preceded by start-of-text/whitespace, with the query being everything from
 * the sigil to the caret (no closing bracket typed yet). Returns null when
 * the caret isn't inside a trigger.
 */
export function activeTrigger(
  text: string,
  caret: number
): { sigil: "@" | "#"; query: string; start: number } | null {
  const upto = text.slice(0, caret);
  const m = /(^|[\s(])([@#])([^\s@#[\]()]{0,50})$/.exec(upto);
  if (!m) return null;
  const sigil = m[2] as "@" | "#";
  const start = caret - m[3].length - 1;
  return { sigil, query: m[3], start };
}

function mentionOf(kind: Mention["kind"], id: number): RegExp {
  return new RegExp(`\\[([^\\]]+)\\]\\(mention://${kind}/${id}\\)`, "g");
}

/**
 * A mention of someone who is gone, turned back into the words it showed:
 * "[@Ana Silva](mention://contact/12)" becomes "@Ana Silva". Ids are
 * reused, so a mention left pointing at a deleted contact would quietly
 * become a mention of whoever is given that id next.
 */
export function unlinkMention(bodyMd: string, kind: Mention["kind"], id: number): string {
  return bodyMd.replace(mentionOf(kind, id), "$1");
}

/** A mention of a contact merged away, pointed at the contact it became. */
export function repointMention(bodyMd: string, kind: Mention["kind"], fromId: number, toId: number): string {
  return bodyMd.replace(mentionOf(kind, fromId), `[$1](mention://${kind}/${toId})`);
}

/**
 * Every mention as plain words: "[@Ana Silva](mention://contact/12)"
 * becomes "@Ana Silva". For text Rolo did not write itself and the owner
 * did not type — a model's answer. A mention is a link between a note
 * and a person's timeline, and counts towards keeping in touch; only the
 * owner (or Rolo's own code, for the people who were in the meeting) may
 * make one. Text that reached the model from outside — a meeting title —
 * must not be able to.
 */
export function plainMentions(bodyMd: string): string {
  return bodyMd.replace(/\[([^\]]*)\]\(\s*mention:\/\/[^)]*\)/gi, "$1");
}
