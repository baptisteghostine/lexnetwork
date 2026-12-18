// Pure per-connection merge planning for LinkedIn imports: provenance
// rules from SPEC §8, job-change detection from SPEC §5. The server
// engine applies plans; this file never touches the DB.

import type { LinkedInConnection } from "@/lib/imports/linkedin";
import { firmOf, legacySplitHeadline, readHeadline } from "@/lib/linkedin/voyager";

export type LinkedInScalarField =
  | "first_name"
  | "last_name"
  | "company"
  | "title"
  | "location";

export type LinkedInSnapshot = {
  contactId: number;
  values: Record<LinkedInScalarField, string | null>;
  /** field → source that last set it (absent = never set). */
  provenance: Partial<Record<LinkedInScalarField, string>>;
};

export type LinkedInRowPlan = {
  status: "new" | "updated" | "unchanged";
  writes: { field: LinkedInScalarField; value: string }[];
  conflicts: {
    field: LinkedInScalarField;
    stored: string;
    incoming: string;
  }[];
  /**
   * The company written is the same headline read again, not a new job
   * (SPEC §5, re-read rule): the work-history row is corrected in place
   * rather than ended.
   */
  reread?: boolean;
  /** SPEC §5 job changes — only real, baselined differences. */
  changes: { field: "company" | "title"; old: string; new: string }[];
};

/** SPEC §5: trim, collapse whitespace, case- and punctuation-insensitive;
 * companies also lose legal suffixes (Inc/LLC/Ltd/GmbH & friends) and
 * trailing commas — "Sr. Engineer" → "Sr Engineer" is not a change. */
export function normalizeForChange(
  field: LinkedInScalarField,
  value: string
): string {
  let s = value.trim().replace(/\s+/g, " ").toLowerCase();
  if (field === "company") {
    s = s
      .replace(/[.,]+$/g, "")
      .replace(/[,.]?\s+(inc|llc|ltd|gmbh|ag|sa|corp|co)\.?$/i, "")
      .trim();
  }
  return s.replace(/[.,'’]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * The firm a company text names, for telling a move from a rewording
 * (SPEC §5, 2026-12-18). A company cut from a headline often carries more
 * than the firm — "Luminance | Legal-Grade™ AI", "Dawn Capital & Founder
 * of AI Engine" — and the extra words change far more often than the job
 * does. The key is the firm (`firmOf`: the part before the first " | ",
 * and before a dash that introduces a description), with "&" and "and"
 * alike and punctuation gone.
 */
export function houseKey(value: string): string {
  return normalizeForChange("company", firmOf(value))
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Words that follow a firm's name without making it another firm: the
 * legal form, the place, the arm of the house.
 */
const HOUSE_SUFFIX = new Set(
  "international group holdings holding limited ltd llp lp plc inc corp corporation co company and uk us usa europe emea apac asia global london partners".split(" ")
);

/**
 * Whether two company texts name the same house: the same firm key, or
 * one the other with more on the end — "Goldman Sachs" / "Goldman Sachs
 * International", "Dawn Capital" / "Dawn Capital & Founder of AI Engine".
 * Whole words only, so "Citi" is not "Citizens Bank". A one-word name is
 * too little to go on — "Bain" is not "Bain Capital", "Apollo" is not
 * "Apollo Hospitals" — unless all that follows is a legal form or a place
 * ("Lazard" / "Lazard Ltd").
 */
export function sameHouse(a: string, b: string): boolean {
  const ka = houseKey(a);
  const kb = houseKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const [short, long] = ka.length < kb.length ? [ka, kb] : [kb, ka];
  if (!long.startsWith(`${short} `)) return false;
  if (short.includes(" ")) return true;
  return long
    .slice(short.length + 1)
    .split(" ")
    .every((w) => HOUSE_SUFFIX.has(w));
}

/**
 * Baseline rule (SPEC §5, 2026-09-19). When one run "moves" more than a
 * fifth of the people it matched — and at least this many, so a small
 * import can't trip it — the source is describing people differently from
 * the last one (a headline where the ZIP had a Position column, say), not
 * reporting that they all changed jobs. Such a run keeps its writes, but
 * its change rows are recorded as a baseline: dismissed and notified on
 * insert, listed in the import report, never a Today card or an email.
 * Prompted by an extension sync that mailed 475 "moves" in one go.
 */
export const BASELINE_MIN_CONTACTS = 25;
export const BASELINE_SHARE = 0.2;

export function isBaselineRun(movedContacts: number, matchedContacts: number): boolean {
  return (
    movedContacts >= BASELINE_MIN_CONTACTS &&
    movedContacts > matchedContacts * BASELINE_SHARE
  );
}

function incomingScalars(
  row: LinkedInConnection
): Record<LinkedInScalarField, string | null> {
  return {
    first_name: row.firstName || null,
    last_name: row.lastName || null,
    company: row.company,
    title: row.position,
    location: row.location,
  };
}

export function planConnection(
  row: LinkedInConnection,
  snapshot: LinkedInSnapshot | null
): LinkedInRowPlan {
  const incoming = incomingScalars(row);

  if (snapshot === null) {
    // First sighting: everything is "new", never a "change" (SPEC §5).
    return {
      status: "new",
      writes: (
        Object.entries(incoming) as [LinkedInScalarField, string | null][]
      )
        .filter((e): e is [LinkedInScalarField, string] => e[1] !== null)
        .map(([field, value]) => ({ field, value })),
      conflicts: [],
      changes: [],
    };
  }

  const plan: LinkedInRowPlan = {
    status: "unchanged",
    writes: [],
    conflicts: [],
    changes: [],
  };

  for (const [field, inc] of Object.entries(incoming) as [
    LinkedInScalarField,
    string | null,
  ][]) {
    if (inc === null) continue; // imports never delete
    const stored = snapshot.values[field];
    if (stored === null || stored === "") {
      // Filling an empty field is new info, not a job change.
      plan.writes.push({ field, value: inc });
      continue;
    }
    if (field === "title" && row.titleFromHeadline) {
      // Headline rule (SPEC §5): "Visa Inc. | AUB" against a stored
      // "Analyst" is a different kind of text, not a move. Only a Position
      // column or a real job entry may change a stored title; a headline
      // isn't even allowed to overwrite one silently.
      continue;
    }
    if (normalizeForChange(field, stored) === normalizeForChange(field, inc)) {
      continue; // case/suffix-only difference — keep stored casing (SPEC §5)
    }
    const source = snapshot.provenance[field];
    if (field === "company" && row.headline) {
      // Re-read rule (SPEC §5, 2026-12-18). What Rolo holds is exactly
      // what the old reader made of this very headline, so the person has
      // not moved: the headline is being read better. Corrected without a
      // change row — and only when the headline names one firm; where it
      // names two, what is stored stays and the owner is asked (§9g).
      const before = legacySplitHeadline(row.headline).company;
      if (before !== null && normalizeForChange(field, before) === normalizeForChange(field, stored)) {
        if (readHeadline(row.headline).certain && (source === undefined || source === "linkedin")) {
          plan.writes.push({ field, value: inc });
          plan.reread = true;
        }
        continue;
      }
    }
    if (field === "company" && sameHouse(stored, inc)) {
      // The same firm said with other words (SPEC §5): never a move, and
      // not a conflict with what the owner typed either. An import's own
      // text is tidied only when it still carries the rest of a headline
      // ("Goldman Sachs | INSEAD MBA", "Lazard - Global Head of …"); a fuller name is never traded for
      // a shorter one.
      const carriesTail = firmOf(stored) !== stored.trim();
      if (carriesTail && (source === undefined || source === "linkedin")) {
        plan.writes.push({ field, value: inc });
      }
      continue;
    }
    if (source === undefined || source === "linkedin") {
      plan.writes.push({ field, value: inc });
      if (field === "company" || field === "title") {
        plan.changes.push({ field, old: stored, new: inc });
      }
    } else {
      // user-edited or another source: never overwrite silently (SPEC §8).
      plan.conflicts.push({ field, stored, incoming: inc });
    }
  }

  if (plan.writes.length > 0) plan.status = "updated";
  return plan;
}
