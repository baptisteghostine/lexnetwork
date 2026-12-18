// Which detected job changes stay a "reason to reach out" (SPEC §5,
// owner request 2026-12-18). Pure.
//
// The pile on Today had grown past five hundred cards, most of them not
// news: the same firm said with other words, a headline compared against
// a job title before the headline rule existed, or a move so old that
// "congratulations" would read oddly. A card is cleared when one of the
// reasons below holds; the row stays on the person's timeline either way.

import { sameHouse } from "@/lib/imports/linkedin-plan";

/** How long a move stays a reason to write. After this a card leaves Today by itself. */
export const CHANGE_SHELF_LIFE_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Runs that carry a headline, not a position (SPEC §5 headline rule). */
export const HEADLINE_RUN_KINDS: readonly string[] = ["linkedin_extension_sync", "linkedin_voyager_sync", "linkedin_profile_capture"];

export type SettleReason = "reworded" | "headline_title" | "expired";

export type OpenChangeFacts = {
  field: string;
  oldValue: string | null;
  newValue: string | null;
  detectedAt: number;
  /** The kind of the run that detected it, when the run is still on record. */
  runKind: string | null;
};

/** Why this open change is no longer a card, or null when it still is one. */
export function settleReason(change: OpenChangeFacts, now: number): SettleReason | null {
  if (change.field === "company" && change.oldValue && change.newValue && sameHouse(change.oldValue, change.newValue)) {
    return "reworded";
  }
  // A headline against a stored title: what the headline rule has refused
  // to call a change since 2026-09-19, applied to the rows from before it.
  if (change.field === "title" && change.runKind !== null && HEADLINE_RUN_KINDS.includes(change.runKind)) {
    return "headline_title";
  }
  if (now - change.detectedAt > CHANGE_SHELF_LIFE_DAYS * DAY_MS) return "expired";
  return null;
}

export type ChangeAudience = {
  /** The owner has a recorded exchange with them. */
  everInteracted: boolean;
  starred: boolean;
  onCadence: boolean;
  /** In a group — a campaign above all. */
  inGroup: boolean;
  /** They work, after the change, at a firm the owner follows. */
  atTrackedFirm: boolean;
};

/**
 * Whether a change is shown on Today outright. Most of an imported
 * network is people the owner has never spoken to; their moves are kept,
 * one click away, but do not stand in the list with the people the owner
 * knows and the firms they follow.
 */
export function isRelevantChange(a: ChangeAudience): boolean {
  return a.everInteracted || a.starred || a.onCadence || a.inGroup || a.atTrackedFirm;
}
