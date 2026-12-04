/**
 * Request-time clock for dynamic server components. Kept out of component
 * bodies so render code stays pure under the react-hooks/purity rule; every
 * caller is a force-dynamic page evaluated per request.
 */
export function now(): number {
  return Date.now();
}

// ---------- timezone math (SPEC §3: digest hour and "due today" are the
// owner's local time; DST handled via real IANA zone offsets) ----------

/** UTC offset of `tz` at `epochMs`, in ms (positive east of Greenwich). */
export function tzOffsetMs(tz: string, epochMs: number): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(epochMs)) p[part.type] = part.value;
  const asUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour) % 24,
    Number(p.minute),
    Number(p.second)
  );
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** Local {year, month(1-12), day, hour} of `epochMs` in `tz`. */
export function localParts(
  tz: string,
  epochMs: number
): { year: number; month: number; day: number; hour: number } {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  });
  const p: Record<string, string> = {};
  for (const part of dtf.formatToParts(epochMs)) p[part.type] = part.value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
  };
}

/**
 * The epoch of the next moment local time in `tz` reads `hour`:00, strictly
 * after `afterMs`. Fixed-point iteration over the zone offset converges in
 * a step or two; on DST gaps where hour:00 doesn't exist the result lands
 * on the shifted wall-clock instant, which is fine for a daily digest.
 */
export function nextLocalHour(
  tz: string,
  hour: number,
  afterMs: number
): number {
  const local = localParts(tz, afterMs);
  for (let dayOffset = 0; dayOffset <= 2; dayOffset++) {
    let guess =
      Date.UTC(local.year, local.month - 1, local.day + dayOffset, hour) -
      tzOffsetMs(tz, afterMs);
    // Re-evaluate the offset at the guess itself (handles DST transitions).
    guess =
      Date.UTC(local.year, local.month - 1, local.day + dayOffset, hour) -
      tzOffsetMs(tz, guess);
    if (guess > afterMs) return guess;
  }
  // Unreachable for hour 0-23, but keep a sane fallback.
  return afterMs + 24 * 60 * 60_000;
}

/**
 * "Fake UTC" projection: a UTC timestamp whose Y/M/D/H/M fields equal the
 * local wall-clock reading of `epochMs` in `tz`. Libraries that do
 * calendar math in UTC (rrule) get fed these, then results map back via
 * fromFakeUtc — the standard rrule timezone recipe.
 */
export function toFakeUtc(tz: string, epochMs: number): number {
  return epochMs + tzOffsetMs(tz, epochMs);
}

/** Inverse of toFakeUtc: the real instant whose local reading is `fakeMs`. */
export function fromFakeUtc(tz: string, fakeMs: number): number {
  // Fixed-point on the offset; a second pass handles DST boundaries where
  // the offset at the guess differs from the offset at fakeMs.
  let real = fakeMs - tzOffsetMs(tz, fakeMs);
  real = fakeMs - tzOffsetMs(tz, real);
  return real;
}

/** Local YYYY-MM-DD of `epochMs` in `tz` (dedupe keys, digest dates). */
export function localDateKey(tz: string, epochMs: number): string {
  const p = localParts(tz, epochMs);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/**
 * The one locale Rolo renders dates in. Fixing it (the owner is UK-based)
 * and always naming the zone keeps server-rendered and browser-rendered
 * text identical — React refuses to hydrate a client component whose
 * dates came out differently on the two sides, which is exactly what
 * `toLocaleString()` with no arguments does the moment the VPS's zone or
 * ICU locale differs from the browser's.
 */
export const DISPLAY_LOCALE = "en-GB";

export function formatInZone(
  tz: string,
  epochMs: number,
  opts: Intl.DateTimeFormatOptions
): string {
  return new Intl.DateTimeFormat(DISPLAY_LOCALE, { ...opts, timeZone: tz }).format(epochMs);
}

/** The owner's timezone: setting first, then the server's zone. */
export function fallbackTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** The date ("2026-12-05") and time ("09:30") a clock in `tz` shows at this instant. */
export function wallClock(tz: string, epochMs: number): { date: string; time: string } {
  const d = new Date(toFakeUtc(tz, epochMs));
  return {
    date: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    time: `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`,
  };
}

/**
 * The instant at which a clock in `tz` shows this date and time — what a
 * date and a time typed into a form mean. NaN when either is not one.
 * (A browser's `new Date("…T09:00")` answers for the zone the device is
 * in, which is not the owner's when they travel or when the form was
 * rendered by the server.)
 */
export function fromWallClock(tz: string, date: string, time: string): number {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (!d || !t) return NaN;
  const fake = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (Number(t[1]) > 23 || Number(t[2]) > 59 || new Date(fake).getUTCDate() !== Number(d[3])) return NaN;
  return fromFakeUtc(tz, fake);
}

/** Midnight in `tz` on the day of `epochMs`, moved by whole calendar days or months (the day clamped to the month's length). */
export function startOfDayIn(tz: string, epochMs: number, plus: { days?: number; months?: number } = {}): number {
  const local = localParts(tz, epochMs);
  let year = local.year;
  let month = local.month - 1 + (plus.months ?? 0);
  year += Math.floor(month / 12);
  month = ((month % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fromFakeUtc(tz, Date.UTC(year, month, Math.min(local.day, lastDay) + (plus.days ?? 0)));
}
