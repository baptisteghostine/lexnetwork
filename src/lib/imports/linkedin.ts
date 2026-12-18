import { unzipSync } from "fflate";

import { parseCsv } from "@/lib/imports/csv";

// LinkedIn official data-export ZIP (SPEC §8 "LinkedIn import"). Pure
// parsing only — matching/writes live in the server engine.
// Dependency justification: fflate reads the ZIP container; stdlib zlib
// decompresses deflate streams but has no ZIP directory support.

export type LinkedInConnection = {
  firstName: string;
  lastName: string;
  /** Normalized identity key, e.g. "linkedin.com/in/ana-silva". */
  profileUrl: string | null;
  profileUrlRaw: string | null;
  email: string | null;
  company: string | null;
  position: string | null;
  /**
   * True when `position` was cut from a LinkedIn *headline* ("VP Sales at
   * Foo | ex-Bar") rather than read from a Position column or a job entry.
   * A headline is a tagline, not a job title: it may fill an empty title
   * but never counts as a title change against one (SPEC §5, 2026-09-19).
   */
  titleFromHeadline?: boolean;
  /**
   * The headline itself, when that is what `company` and `position` were
   * read from. Never stored; it lets the planner tell a headline that is
   * being read differently from a person who moved (SPEC §5, re-read rule).
   */
  headline?: string | null;
  connectedOn: string | null;
  /**
   * Freeform, as LinkedIn writes it ("Zurich, Zurich, Switzerland") and in
   * the profile's own locale. Always null from Connections.csv and from the
   * connections API — neither carries a location (verified against a live
   * payload, 2026-08-23). Only the profile enricher (SPEC §9d) fills it.
   */
  location: string | null;
};

export type LinkedInMessage = {
  conversationId: string;
  direction: "inbound" | "outbound";
  /** The other person. */
  counterpartName: string;
  counterpartProfileUrl: string | null;
  occurredAt: number;
  /**
   * First ~line of the message body, bounded — enough to recognise a
   * conversation on the timeline ("Hi Kate, it's Baptiste from LBS…"),
   * never the archive of it. The full text stays in the owner's ZIP.
   * Note: the Gmail body prohibition (CLAUDE.md) is about a *sync scope*
   * the owner never granted; this is content the owner deliberately
   * exported and uploaded themselves.
   */
  snippet: string | null;
  /**
   * The full message text, capped (owner request 2026-09-26: "better to
   * have full context"). Stored in interactions.meta as {body}; the
   * snippet stays the timeline face, the body is one click away and what
   * the AI features read. Null when the export carried no content.
   */
  body: string | null;
};

export const MESSAGE_BODY_MAX = 4000;

/** Whole message, whitespace-normalised per line, capped. */
export function messageBody(text: string): string | null {
  const clean = text.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
  if (!clean) return null;
  return clean.length <= MESSAGE_BODY_MAX ? clean : `${clean.slice(0, MESSAGE_BODY_MAX)}…`;
}

/** The body an interaction row carries in meta, or null. */
export function bodyFromMeta(meta: string | null | undefined): string | null {
  if (!meta) return null;
  try {
    const parsed = JSON.parse(meta) as { body?: unknown };
    return typeof parsed.body === "string" && parsed.body.trim() ? parsed.body : null;
  } catch {
    return null;
  }
}

/**
 * The text of a message row for a prompt sent to an in-app AI provider —
 * which is never WhatsApp's. WhatsApp day rows keep their transcript in
 * the same `body` slot LinkedIn messages use, and the terms that feature
 * was built under (SPEC §15, CLAUDE.md) keep that text away from the
 * in-app providers: it is summarised only by the owner's own Claude,
 * through the connector. Anything that builds a prompt reads the body
 * through here, not through `bodyFromMeta`.
 */
export function bodyForPrompt(meta: string | null | undefined): string | null {
  if (!meta) return null;
  try {
    const parsed = JSON.parse(meta) as { body?: unknown; channel?: unknown };
    if (parsed.channel === "whatsapp") return null;
    return typeof parsed.body === "string" && parsed.body.trim() ? parsed.body : null;
  } catch {
    return null;
  }
}

export const MESSAGE_SNIPPET_MAX = 160;

/** Collapse whitespace and cut on a word boundary with an ellipsis. */
export function messageSnippet(content: string): string | null {
  const flat = content.replace(/\s+/g, " ").trim();
  if (!flat) return null;
  if (flat.length <= MESSAGE_SNIPPET_MAX) return flat;
  const cut = flat.slice(0, MESSAGE_SNIPPET_MAX);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > MESSAGE_SNIPPET_MAX / 2 ? lastSpace : MESSAGE_SNIPPET_MAX)}…`;
}

export type LinkedInArchiveFiles = {
  connections: string | null;
  messages: string | null;
  profile: string | null;
};

const ARCHIVE_FILES = new Set(["connections.csv", "messages.csv", "profile.csv"]);
/** No real export comes near this; a file that claims more is not one. */
export const ARCHIVE_FILE_MAX_BYTES = 300 * 1024 * 1024;

/**
 * Case-insensitive basename lookup across the ZIP (files may be nested).
 * Only the three files Rolo reads are ever inflated, and none past a
 * size no real export reaches: a few megabytes of zip can otherwise
 * unpack to gigabytes and take the whole server down with it.
 */
export function extractArchiveFiles(zip: Uint8Array): LinkedInArchiveFiles {
  const entries = unzipSync(zip, {
    filter: (file) => {
      const base = file.name.split("/").pop()?.toLowerCase() ?? "";
      if (!ARCHIVE_FILES.has(base)) return false;
      if (file.originalSize > ARCHIVE_FILE_MAX_BYTES) {
        throw new Error(`${base} in this ZIP is larger than any LinkedIn export — it was not opened.`);
      }
      return true;
    },
  });
  const out: LinkedInArchiveFiles = {
    connections: null,
    messages: null,
    profile: null,
  };
  const decoder = new TextDecoder("utf-8");
  for (const [name, data] of Object.entries(entries)) {
    const base = name.split("/").pop()?.toLowerCase();
    if (base === "connections.csv") out.connections = decoder.decode(data);
    else if (base === "messages.csv") out.messages = decoder.decode(data);
    else if (base === "profile.csv") out.profile = decoder.decode(data);
  }
  return out;
}

/**
 * Canonical form of a LinkedIn profile URL — the identity key. Strips
 * protocol/www/query/fragment/trailing slash, lowercases, folds country
 * subdomains (uk.linkedin.com) into linkedin.com, and percent-decodes the
 * path. Every source of profile URLs (ZIP, §9a snapshot, Voyager) must
 * produce byte-identical keys here or the same person imports twice.
 */
export function normalizeLinkedInUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  let s = trimmed.toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/^www\./, "");
  const cut = s.search(/[?#]/);
  if (cut >= 0) s = s.slice(0, cut);
  s = s.replace(/\/+$/, "");
  // Country/language subdomains address the same profile.
  s = s.replace(/^[a-z]{2,3}(?:-[a-z]{2})?\.linkedin\.com\//, "linkedin.com/");
  if (!s.includes("linkedin.com/")) return null;
  // One canonical byte form for non-ASCII identifiers: percent-decoded.
  try {
    s = decodeURIComponent(s);
  } catch {
    // Malformed escapes: keep the raw form rather than dropping identity.
  }
  return s;
}

/**
 * Connections.csv ships with a "Notes:" preamble above the real header —
 * find the header line and parse from there (SPEC §8: preamble-tolerant).
 */
export function stripConnectionsPreamble(text: string): string {
  const noBom = text.replace(/^﻿/, "");
  const lines = noBom.split(/\r?\n/);
  const headerIdx = lines.findIndex((l) =>
    /^"?first name"?\s*,/i.test(l.trim())
  );
  return headerIdx <= 0 ? noBom : lines.slice(headerIdx).join("\n");
}

function col(headers: string[], name: string): number {
  return headers.findIndex((h) => h.trim().toLowerCase() === name);
}

export function parseConnections(text: string): LinkedInConnection[] {
  const table = parseCsv(stripConnectionsPreamble(text));
  const iFirst = col(table.headers, "first name");
  const iLast = col(table.headers, "last name");
  const iUrl = col(table.headers, "url");
  const iEmail = col(table.headers, "email address");
  const iCompany = col(table.headers, "company");
  const iPosition = col(table.headers, "position");
  const iConnected = col(table.headers, "connected on");
  if (iFirst < 0 && iLast < 0) return [];

  const out: LinkedInConnection[] = [];
  for (const row of table.rows) {
    const get = (i: number) => (i >= 0 ? (row[i] ?? "").trim() : "");
    const firstName = get(iFirst);
    const lastName = get(iLast);
    const rawUrl = get(iUrl);
    if (!firstName && !lastName && !rawUrl) continue;
    out.push({
      firstName,
      lastName,
      profileUrl: rawUrl ? normalizeLinkedInUrl(rawUrl) : null,
      profileUrlRaw: rawUrl || null,
      email: get(iEmail) || null,
      company: get(iCompany) || null,
      position: get(iPosition) || null,
      connectedOn: get(iConnected) || null,
      location: null, // Connections.csv has no location column
    });
  }
  return out;
}

/** Owner's name from Profile.csv — drives message direction. */
export function parseProfileOwnerName(text: string): string | null {
  const table = parseCsv(text.replace(/^﻿/, ""));
  const iFirst = col(table.headers, "first name");
  const iLast = col(table.headers, "last name");
  const row = table.rows[0];
  if (!row) return null;
  const name = [
    iFirst >= 0 ? row[iFirst]?.trim() : "",
    iLast >= 0 ? row[iLast]?.trim() : "",
  ]
    .filter(Boolean)
    .join(" ");
  return name || null;
}

/** "2024-03-02 10:21:04 UTC" → epoch ms (LinkedIn's messages.csv format). */
export function parseLinkedInDate(s: string): number | null {
  const m = s
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\s*UTC)?$/i);
  if (!m) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t;
  }
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
}

/**
 * Whose export this is, read from the messages themselves: the one name
 * that takes part in (nearly) every conversation. Needed because the
 * owner's name otherwise comes from Profile.csv, and an export that asks
 * only for connections and messages — what Rolo's own instructions say
 * to tick — does not contain that file. Without a name every message
 * was taken as received, and threads the owner wrote last were dropped.
 * Null when it cannot be told (one conversation has two candidates).
 */
export function inferOwnerFromMessages(table: { headers: string[]; rows: string[][] }): string | null {
  const iConvo = col(table.headers, "conversation id");
  const iFrom = col(table.headers, "from");
  const iTo = col(table.headers, "to");
  if (iConvo < 0 || iFrom < 0) return null;
  const conversations = new Map<string, Set<string>>();
  const spelling = new Map<string, string>();
  for (const row of table.rows) {
    const id = (row[iConvo] ?? "").trim();
    if (!id) continue;
    const people = conversations.get(id) ?? new Set<string>();
    conversations.set(id, people);
    const names = [(row[iFrom] ?? "").trim(), ...(iTo >= 0 ? (row[iTo] ?? "").split(",").map((n) => n.trim()) : [])];
    for (const name of names) {
      if (!name) continue;
      people.add(name.toLowerCase());
      if (!spelling.has(name.toLowerCase())) spelling.set(name.toLowerCase(), name);
    }
  }
  if (conversations.size < 2) return null;
  const counts = new Map<string, number>();
  for (const people of conversations.values()) for (const p of people) counts.set(p, (counts.get(p) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [top, second] = ranked;
  // In almost all of them, and clearly more than anyone else.
  if (!top || top[1] < conversations.size * 0.8 || (second && second[1] === top[1])) return null;
  return spelling.get(top[0]) ?? null;
}

export function parseMessages(
  text: string,
  ownerName: string | null
): LinkedInMessage[] {
  const table = parseCsv(text.replace(/^\ufeff/, ""));
  const iConvo = col(table.headers, "conversation id");
  const iFrom = col(table.headers, "from");
  const iSenderUrl = col(table.headers, "sender profile url");
  const iTo = col(table.headers, "to");
  const iRecipientUrls = col(table.headers, "recipient profile urls");
  const iDate = col(table.headers, "date");
  const iContent = col(table.headers, "content");
  if (iConvo < 0 || iFrom < 0 || iDate < 0) return [];

  const owner = (ownerName ?? inferOwnerFromMessages(table))?.trim().toLowerCase() ?? null;
  const out: LinkedInMessage[] = [];
  for (const row of table.rows) {
    const get = (i: number) => (i >= 0 ? (row[i] ?? "").trim() : "");
    const conversationId = get(iConvo);
    const from = get(iFrom);
    const occurredAt = parseLinkedInDate(get(iDate));
    if (!conversationId || !from || occurredAt === null) continue;
    const outbound = owner !== null && from.toLowerCase() === owner;
    // Recipient list is comma- or semicolon-separated when a thread has
    // several people; the counterpart is the first non-owner one.
    const recipientUrl =
      get(iRecipientUrls).split(/[;,]/)[0]?.trim() || "";
    out.push({
      conversationId,
      direction: outbound ? "outbound" : "inbound",
      counterpartName: outbound ? get(iTo) : from,
      counterpartProfileUrl: normalizeLinkedInUrl(
        outbound ? recipientUrl : get(iSenderUrl)
      ),
      occurredAt,
      snippet: iContent >= 0 ? messageSnippet(get(iContent)) : null,
      body: iContent >= 0 ? messageBody(get(iContent)) : null,
    });
  }
  return out;
}
