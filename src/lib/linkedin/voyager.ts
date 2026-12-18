// Parsing for LinkedIn's Voyager connections responses. Pure — no network.
//
// This reads an undocumented internal API, so the response shape is expected to
// drift. The parser is therefore structural rather than positional: it looks for
// objects that *look like* profiles anywhere in the payload instead of walking a
// fixed path that a rename would break. Callers treat an empty result as an
// error (see server/sync/voyager.ts) — a shape change must fail loudly, never
// look like "you have no connections".

import type { LinkedInConnection } from "@/lib/imports/linkedin";
import { normalizeLinkedInUrl } from "@/lib/imports/linkedin";

export type VoyagerConnection = {
  publicIdentifier: string;
  firstName: string | null;
  lastName: string | null;
  headline: string | null;
  /** Unix ms; null when the payload didn't pair a date with this profile. */
  connectedAt: number | null;
};

export type ConnectionsPage = {
  connections: VoyagerConnection[];
  /** Total connections reported by paging, when present. */
  total: number | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Profiles are identified by duck-typing: a `publicIdentifier` plus at least one
 * name part. Company and school entities in the same `included` array have
 * neither, so they fall out naturally.
 */
function asProfile(value: unknown): VoyagerConnection | null {
  if (!isRecord(value)) return null;
  const publicIdentifier = str(value.publicIdentifier);
  if (publicIdentifier === null) return null;

  const firstName = str(value.firstName);
  const lastName = str(value.lastName);
  if (firstName === null && lastName === null) return null;

  return {
    publicIdentifier: publicIdentifier.toLowerCase(),
    firstName,
    lastName,
    headline: str(value.headline) ?? str(value.occupation),
    connectedAt: null,
  };
}

/** Every `entityUrn` this object is reachable by, so connection dates can be paired up. */
function urnsOf(value: unknown): string[] {
  if (!isRecord(value)) return [];
  const urns: string[] = [];
  for (const key of ["entityUrn", "*entityUrn", "objectUrn", "dashEntityUrn"]) {
    const urn = str(value[key]);
    if (urn !== null) urns.push(urn);
  }
  return urns;
}

/** Recursively collect every record in the payload — shape drift resistant. */
function walk(value: unknown, out: unknown[], depth = 0): void {
  if (depth > 8) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, out, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  out.push(value);
  for (const item of Object.values(value)) walk(item, out, depth + 1);
}

/**
 * Connection elements carry `createdAt` and point at a profile by URN. Pairing
 * them is best-effort: a missed date costs a `connected_on` value, not a contact.
 */
function collectConnectionDates(records: unknown[]): Map<string, number> {
  const dates = new Map<string, number>();
  for (const record of records) {
    if (!isRecord(record)) continue;
    const createdAt = num(record.createdAt) ?? num(record.connectedAt);
    if (createdAt === null) continue;
    for (const key of [
      "*connectedMemberResolutionResult",
      "connectedMemberResolutionResult",
      "*miniProfile",
      "miniProfile",
      "*profile",
      "profile",
    ]) {
      const ref = record[key];
      const urn = typeof ref === "string" ? ref : null;
      if (urn !== null) dates.set(urn, createdAt);
    }
  }
  return dates;
}

export function parseConnectionsResponse(payload: unknown): ConnectionsPage {
  const records: unknown[] = [];
  walk(payload, records);

  const dates = collectConnectionDates(records);

  // Dedupe by public identifier: normalized payloads repeat the same profile
  // under both `included` and inline element references.
  const byIdentifier = new Map<string, VoyagerConnection>();
  for (const record of records) {
    const profile = asProfile(record);
    if (profile === null) continue;

    const connectedAt =
      urnsOf(record)
        .map((urn) => dates.get(urn))
        .find((d): d is number => d !== undefined) ?? null;

    const existing = byIdentifier.get(profile.publicIdentifier);
    if (existing) {
      // Merge: later copies of the same profile often carry fields the first lacked.
      existing.firstName ??= profile.firstName;
      existing.lastName ??= profile.lastName;
      existing.headline ??= profile.headline;
      existing.connectedAt ??= connectedAt;
      continue;
    }
    byIdentifier.set(profile.publicIdentifier, { ...profile, connectedAt });
  }

  let total: number | null = null;
  for (const record of records) {
    if (!isRecord(record)) continue;
    const paging = record.paging;
    if (isRecord(paging)) {
      total = num(paging.total) ?? total;
    }
  }

  return { connections: [...byIdentifier.values()], total };
}

/**
 * How people divide a headline into parts: "Analyst at Lazard | MSc at
 * Imperial", "Founder · Investor", "A // B". Not " - " or ",": both sit
 * inside titles and firm names ("Director - TMT", "PPF, Citi").
 */
export const HEADLINE_SEGMENT = /\s+(?:\|+|•|·|\/\/)\s+/;

/** A dash set off by spaces: "Lazard - Global Head of …". Never a hyphen inside a name ("Simon-Kucher"). */
const SPACED_DASH = /\s+[-–—]\s+/;

/**
 * The firm in a company text that may carry more than the firm (owner
 * request 2026-12-18, after "Lazard - Global Head Natural Resources
 * Investment Banking; Co-Head of …" stood as a company).
 *
 * What follows the first " | " is never the firm. What follows a spaced
 * dash is cut only when it reads as a description — three words or more
 * — and the name before it is not a bare acronym: in "AFD - Agence
 * Française de Développement" or "EPFL - Swiss Federal Institute of
 * Technology" the long half is the real name, and "Crédit Agricole -
 * CIB", "HPS - BlackRock" and "RAISE - Private Equity" are short enough
 * to be part of how the firm is called. Those are all left as they are.
 */
export function firmOf(company: string): string {
  const head = (company.split(HEADLINE_SEGMENT)[0] ?? company).trim();
  const dash = SPACED_DASH.exec(head);
  if (!dash) return head;
  const firm = head.slice(0, dash.index).trim();
  const tail = head.slice(dash.index + dash[0].length).trim();
  if (!firm || tail.split(/\s+/).length < 3) return head;
  // One token with no lower-case letters, or three capitals or more ("AIChE"): an acronym.
  const acronym = !/\s/.test(firm) && (!/\p{Ll}/u.test(firm) || (firm.match(/\p{Lu}/gu) ?? []).length >= 3);
  return acronym ? head : firm;
}

/** Whether a name is plainly a place of study. */
export function looksLikeSchool(name: string): boolean {
  return SCHOOL.test(name);
}

/** Whether a headline part says the firm it names is one they left: "Ex-Oracle", "Former Analyst at …". */
export function saysLeft(part: string): boolean {
  return LEFT_ROLE.test(part.trim()) || PAST_ROLE.test(part.trim());
}

/** The parts of a headline or title, by bar and by spaced dash. */
export function headlineParts(text: string): string[] {
  return text
    .split(HEADLINE_SEGMENT)
    .flatMap((p) => p.split(SPACED_DASH))
    .map((p) => p.trim())
    .filter(Boolean);
}

/** "Former Associate at PPF": said outright, the firm named is one they left. */
const LEFT_ROLE = /^(former|formerly|previously|prev\.?|past)\b/i;
/** Weaker signs of the same, which only decide between several parts: "Ex-Analyst at X", "Alumnus at Y". */
const PAST_ROLE = /^(ex\b|alumn(us|a|i)\b|alum\b)/i;
/** A part about studying, by what the person calls themselves… */
const STUDY_ROLE =
  /\b(student|studying|msc|mba|bsc|mphil|phd|llm|llb|candidate|graduate|undergraduate|postgraduate|master'?s?|bachelor'?s?|scholar|class of)\b/i;
/** …or by where it is. */
const SCHOOL = /\b(university|universit[ée]|universit[aä]t|college|school|institute|academy|polytechnique|insead|lbs|lse|hec|essec|escp|epfl|ethz?|bocconi|wharton|ucl|sciences po)\b/i;

/**
 * Roles held alongside a job (owner, 2026-12-18): an investor who sits on
 * a company's board as an observer does not work there. A firm named
 * only this way is never read as the employer.
 */
const SIDE_ROLE =
  /\b(board\s+(observer|member|director|advis[eo]r|seat)|member of the board|board of directors|non[-\s]?exec(utive)?(\s+director)?|ned|advisory board|trustee|mentor|volunteer|angel(\s+investor)?|ambassador|limited partner|shareholder|(council|committee|jury|charter)\s+member|speaker|contributor|columnist)\b/i;
/** Roles that are sometimes the job and sometimes beside it: they stand back when another firm is named, and count when alone. */
const SECONDARY_ROLE = /\b(advis[eo]r|advising|venture partner|scout|fellow|lecturer)\b/i;

/** Whether a role's title says it is held beside a job rather than being one: a board seat, an observer, a trustee, a mentor. */
export function isSideRole(title: string | null | undefined): boolean {
  return title !== null && title !== undefined && SIDE_ROLE.test(title);
}

export type HeadlineReading = {
  title: string | null;
  company: string | null;
  /**
   * False when the headline names more than one firm the person could be
   * working at now and this is only the first of them. A reader that has
   * to choose still chooses; a correction of what is already stored waits
   * for the owner instead (SPEC §9g).
   */
  certain: boolean;
};

type Candidate = { role: string; company: string; cut: number; kind: "current" | "secondary" | "study" | "side" | "past" | "unlikely" };

/**
 * Reads "Senior Engineer at Acme" as title + company. Deliberately
 * conservative — a headline is freeform text, and a wrong reading writes
 * a wrong company onto a contact. Only the unambiguous separators are
 * honoured; anything else stays whole as the title.
 *
 * A headline in several parts is read part by part. Each part that says
 * "… at Firm" is a candidate (within a part the last "at" wins: "VP at
 * Foo at Bar" is at Bar). With one candidate, that is the employer —
 * unless it says the role is over. With several, the parts about a past
 * role ("Ex-Analyst at Goldman Sachs"), a seat held beside a job ("Board
 * Observer at Acme"), studying ("MSc student at LBS", "… at Imperial
 * College London") or that are not a firm at all ("Good at numbers")
 * stand back, and the first that is left wins: in
 * "TMT M&A @ Lazard | Economics @ Imperial College London" the job is at
 * Lazard; in "MSc student at LBS | Incoming Analyst at Goldman Sachs" it
 * is at Goldman Sachs. Until 2026-12-18 the last "at" of the whole
 * headline won, which filed the first of those under Imperial and left
 * "Goldman Sachs | INSEAD MBA | CFA" as a company name. The company
 * never carries the parts that follow it.
 */
export function readHeadline(headline: string | null): HeadlineReading {
  if (headline === null) return { title: null, company: null, certain: true };
  const trimmed = headline.trim();
  if (!trimmed) return { title: null, company: null, certain: true };

  const candidates: Candidate[] = [];
  let offset = 0;
  for (const part of trimmed.split(HEADLINE_SEGMENT)) {
    const at = trimmed.indexOf(part, offset);
    offset = at + part.length;
    const match = [...part.matchAll(/\s+(?:at|@)\s+/gi)].pop();
    if (!match || match.index === undefined) continue;
    const role = part.slice(0, match.index).trim();
    // "… at Lazard - Global Head of Natural Resources": the firm, not its description.
    const company = firmOf(part.slice(match.index + match[0].length).trim());
    if (!role || !company || LEFT_ROLE.test(role)) continue;
    const kind: Candidate["kind"] = PAST_ROLE.test(role)
      ? "past"
      : SIDE_ROLE.test(role)
        ? "side"
        : STUDY_ROLE.test(role) || SCHOOL.test(company)
          ? "study"
          : SECONDARY_ROLE.test(role)
            ? "secondary"
            : /^\p{Ll}/u.test(company)
              ? "unlikely"
              : "current";
    candidates.push({ role, company, cut: at + match.index, kind });
  }
  const whole: HeadlineReading = { title: trimmed, company: null, certain: true };
  if (candidates.length === 0) return whole;
  const chosen = (c: Candidate, certain: boolean): HeadlineReading => ({ title: trimmed.slice(0, c.cut).trim() || null, company: c.company, certain });
  // One firm named: it is the employer, however the role is worded —
  // unless the role is a seat on its board, which is not a job there.
  if (candidates.length === 1) return candidates[0].kind === "side" ? whole : chosen(candidates[0], true);
  const key = (c: Candidate) => c.company.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  // A job held now; failing that a role that may be one (an adviser);
  // failing that where they study. A board seat or a past role, never.
  for (const kind of ["current", "secondary", "study"] as const) {
    const of = candidates.filter((c) => c.kind === kind);
    if (of.length > 0) return chosen(of[0], kind !== "study" && new Set(of.map(key)).size === 1);
  }
  return whole;
}

/** `readHeadline` without the doubt: the title and company a row is given. */
export function splitHeadline(headline: string | null): {
  title: string | null;
  company: string | null;
} {
  const { title, company } = readHeadline(headline);
  return { title, company };
}

/**
 * How a headline was read until 2026-12-18: split at its last " at ".
 * Kept for one purpose — recognising, when the same headline arrives
 * again, that what Rolo holds is that old reading and not a job the
 * person has since left (SPEC §5, re-read rule).
 */
export function legacySplitHeadline(headline: string | null): { title: string | null; company: string | null } {
  const trimmed = headline?.trim() ?? "";
  if (!trimmed) return { title: null, company: null };
  const match = [...trimmed.matchAll(/\s+(?:at|@)\s+/gi)].pop();
  if (!match || match.index === undefined) return { title: trimmed, company: null };
  const title = trimmed.slice(0, match.index).trim();
  const company = trimmed.slice(match.index + match[0].length).trim();
  if (!title || !company) return { title: trimmed, company: null };
  return { title, company };
}

/** Canonical URL form for a public identifier: what the profile-URL identity rung matches on. */
export function linkedInUrlFromIdentifier(publicIdentifier: string): string {
  return `https://www.linkedin.com/in/${encodeURIComponent(
    publicIdentifier.toLowerCase()
  )}`;
}

/**
 * Bridge into the Phase 7 import core: a Voyager connection becomes the same
 * `LinkedInConnection` row the ZIP's Connections.csv and the §9a snapshot
 * produce, so identity, provenance, and job-change detection are shared.
 * Voyager rows carry no email or phone — profile-URL matching is what keeps
 * every weekly sync from re-creating the same people.
 */
export function voyagerToConnection(
  connection: VoyagerConnection
): LinkedInConnection {
  const { title, company } = splitHeadline(connection.headline);
  const profileUrlRaw = linkedInUrlFromIdentifier(connection.publicIdentifier);
  return {
    firstName: connection.firstName ?? "",
    lastName: connection.lastName ?? "",
    profileUrl: normalizeLinkedInUrl(profileUrlRaw),
    profileUrlRaw,
    email: null,
    company,
    position: title,
    titleFromHeadline: true,
    headline: connection.headline,
    // Verified against a live payload (2026-08-23): the connections
    // endpoint returns no geographic field of any name. Locations come
    // from the per-profile enricher (SPEC §9d), never from here.
    location: null,
    connectedOn:
      connection.connectedAt === null
        ? null
        : new Date(connection.connectedAt).toISOString().slice(0, 10),
  };
}
