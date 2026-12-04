// The keep-in-touch engine (SPEC §3). Pure functions — every DB write path
// funnels through recompute.ts, which calls into here.

import { fromFakeUtc, startOfDayIn, toFakeUtc } from "@/lib/time";

export const DAY_MS = 24 * 60 * 60 * 1000;

// The frequency ladder. One list drives the contact-page picker, the
// contacts-list bulk bar, and the Keep-in-touch board's columns — they
// must agree or a contact set from one surface lands nowhere on another.
// Day counts stay as originally shipped (91/182, not 90/180) so cadences
// assigned before the board existed keep their column.
export const CADENCE_PRESETS = [
  { label: "Every week", days: 7 },
  { label: "Every 2 weeks", days: 14 },
  { label: "Every month", days: 30 },
  { label: "Every 6 weeks", days: 42 },
  { label: "Every 3 months", days: 91 },
  { label: "Every 6 months", days: 182 },
  { label: "Every year", days: 365 },
] as const;

/**
 * Which board column a contact belongs in. Three states share
 * `cadence_days IS NULL` and are told apart by `cadence_reviewed_at`:
 * never triaged ('unset'), deliberately excluded ('never'). A cadence
 * that matches no preset gets its own column rather than being rounded
 * into a neighbour — the board must account for every contact, or it
 * quietly lies about how much triage is left.
 */
export type CadenceBucket =
  | { kind: "days"; days: number }
  | { kind: "custom" }
  | { kind: "unset" }
  | { kind: "never" };

export function bucketFor(contact: {
  cadenceDays: number | null;
  cadenceReviewedAt: number | null;
}): CadenceBucket {
  if (contact.cadenceDays !== null) {
    return CADENCE_PRESETS.some((p) => p.days === contact.cadenceDays)
      ? { kind: "days", days: contact.cadenceDays }
      : { kind: "custom" };
  }
  return contact.cadenceReviewedAt !== null ? { kind: "never" } : { kind: "unset" };
}

/** Stable column id used by the board UI and the assign action. */
export function bucketId(bucket: CadenceBucket): string {
  switch (bucket.kind) {
    case "days":
      return String(bucket.days);
    case "custom":
      return "custom";
    case "unset":
      return "unset";
    case "never":
      return "never";
  }
}

export type CadenceState = {
  cadenceDays: number | null;
  cadenceAssignedAt: number | null;
  lastInteractionAt: number | null;
  snoozedUntil: number | null;
};

/**
 * next_touch_at = max(base + cadence, snoozed_until); base is the last
 * counting interaction, or when none exists yet, the moment the cadence was
 * assigned (so a fresh cadence is due one full interval out, not instantly).
 */
export function computeNextTouchAt(s: CadenceState): number | null {
  if (s.cadenceDays === null) return null;
  const base = s.lastInteractionAt ?? s.cadenceAssignedAt;
  if (base === null) return null;
  const computed = base + s.cadenceDays * DAY_MS;
  return s.snoozedUntil !== null && s.snoozedUntil > computed
    ? s.snoozedUntil
    : computed;
}

/**
 * Which interactions reset the clock (SPEC §3, owner-confirmed): outbound
 * email counts, inbound-only does not — someone emailing you is not you
 * keeping in touch. Notes carry their own counts_for_touch flag instead.
 */
export function interactionCountsForTouch(
  kind: string,
  direction: string | null
): boolean {
  switch (kind) {
    case "manual":
    case "meeting":
    case "message":
      return true;
    case "email":
      return direction === "outbound";
    default:
      return false; // reminder_fired and anything unknown
  }
}

export type SnoozePreset = "1d" | "3d" | "1w" | "1m";

/**
 * When a snoozed contact comes back: the start of the day, that many
 * calendar days (or one calendar month) on, where the owner is. "Tomorrow"
 * used to be 24 hours from the click — snoozed at 5pm, the person was
 * missing from tomorrow's page and tomorrow morning's email until 5pm —
 * and the month was counted on the server's clock.
 */
export function snoozeUntil(preset: SnoozePreset, now: number, tz = "UTC"): number {
  switch (preset) {
    case "1d":
      return startOfDayIn(tz, now, { days: 1 });
    case "3d":
      return startOfDayIn(tz, now, { days: 3 });
    case "1w":
      return startOfDayIn(tz, now, { days: 7 });
    case "1m":
      // Calendar month with day clamping: Jan 31 + 1m = end of February,
      // not March 3.
      return startOfDayIn(tz, now, { months: 1 });
  }
}

// ---------- snooze-all redistribution (SPEC §3, owner-confirmed defaults) ----------

export type SnoozeAllOptions = {
  now: number;
  /** Calendar days to spread over. Default 21. */
  horizonDays?: number;
  /** Minimum per-day capacity before the cap formula grows it. Default 3. */
  perDayFloor?: number;
  /** Local hour assignments land on (the digest hour). Default 8. */
  digestHour?: number;
  /**
   * IANA timezone the weekday/hour math runs in (SPEC §3: owner-local, like
   * every day-boundary rule). Defaults to UTC — callers must pass the
   * owner's zone or a UTC-offset owner gets weekend/off-hour assignments.
   */
  timezone?: string;
};

export type DueContact = {
  id: number;
  starred: boolean;
  nextTouchAt: number;
};

/**
 * Deterministically spreads all currently-due contacts across upcoming
 * weekdays: starred first, then most-overdue first; per-day cap
 * max(floor, ceil(count / weekdaysInHorizon)) so everything fits in the
 * horizon; weekends get nothing.
 */
export function planSnoozeAll(
  due: DueContact[],
  opts: SnoozeAllOptions
): { contactId: number; snoozedUntil: number }[] {
  const horizonDays = opts.horizonDays ?? 21;
  const perDayFloor = opts.perDayFloor ?? 3;
  const digestHour = opts.digestHour ?? 8;

  if (due.length === 0) return [];

  const sorted = [...due].sort((a, b) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    if (a.nextTouchAt !== b.nextTouchAt) return a.nextTouchAt - b.nextTouchAt;
    return a.id - b.id; // total order → deterministic
  });

  // Weekdays (Mon–Fri) starting tomorrow, in the owner's timezone, at the
  // digest hour. Work in "fake UTC" (UTC fields = owner wall clock) so the
  // weekday test and hour are the owner's, then map each slot back to a
  // real instant — offsets are re-resolved per slot, so DST inside the
  // horizon lands each assignment at the right local hour.
  const tz = opts.timezone ?? "UTC";
  const slots: number[] = [];
  const cursor = new Date(toFakeUtc(tz, opts.now));
  cursor.setUTCHours(digestHour, 0, 0, 0);
  for (let i = 1; i <= horizonDays; i++) {
    const day = new Date(cursor);
    day.setUTCDate(day.getUTCDate() + i);
    const dow = day.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    slots.push(fromFakeUtc(tz, day.getTime()));
  }
  if (slots.length === 0) return []; // degenerate horizon

  const cap = Math.max(perDayFloor, Math.ceil(sorted.length / slots.length));

  const out: { contactId: number; snoozedUntil: number }[] = [];
  let slot = 0;
  let inSlot = 0;
  for (const c of sorted) {
    if (inSlot >= cap && slot < slots.length - 1) {
      slot++;
      inSlot = 0;
    }
    out.push({ contactId: c.id, snoozedUntil: slots[slot] });
    inSlot++;
  }
  return out;
}
