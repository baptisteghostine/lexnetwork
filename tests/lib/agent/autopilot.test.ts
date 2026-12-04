import { describe, expect, it } from "vitest";

import {
  FIRST_RUN_LOOKBACK_MS,
  MAIL_OVERLAP_MS,
  mailQuery,
  resolveCursor,
  runCountsLine,
  runIsOverdue,
  skipReceivedBefore,
  weekdayMsBetween,
} from "@/lib/agent/autopilot";

// SPEC §14, Phase 17 — the pure half of unattended runs: where the next
// run starts reading, and when a silent task is worth a banner.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LONDON = "Europe/London";
// December 2026, London (UTC+0): the 4th is a Friday.
const at = (day: number, hour = 0, minute = 0) => Date.UTC(2026, 11, day, hour, minute);

describe("resolveCursor", () => {
  const now = at(4, 9);

  const enabledAt = at(2, 12);

  it("with nothing to go on, a first run reads the week before runs were switched on — the same week however often it is tried", () => {
    expect(resolveCursor({ ownerReadFrom: null, lastFinished: null, enabledAt, now })).toEqual({ cursor: enabledAt - FIRST_RUN_LOOKBACK_MS, from: "default" });
    expect(resolveCursor({ ownerReadFrom: null, lastFinished: null, enabledAt, now: now + 3 * DAY }).cursor).toBe(enabledAt - FIRST_RUN_LOOKBACK_MS);
    expect(resolveCursor({ ownerReadFrom: null, lastFinished: null, enabledAt: null, now }).cursor).toBe(now - FIRST_RUN_LOOKBACK_MS);
  });

  it("carries on from where the last finished run read to", () => {
    expect(resolveCursor({ enabledAt, ownerReadFrom: null, lastFinished: { cursorAfter: at(3, 17), startedAt: at(3, 17, 2) }, now })).toEqual({
      cursor: at(3, 17),
      from: "run",
    });
  });

  it("the owner's date wins until a run that began after it was set has finished, then the run's mark takes over", () => {
    const ownerReadFrom = { at: at(1), setAt: at(4, 8) };
    const earlier = { cursorAfter: at(3, 17), startedAt: at(3, 17, 2) };
    expect(resolveCursor({ enabledAt, ownerReadFrom, lastFinished: earlier, now })).toEqual({ cursor: at(1), from: "owner" });
    // A run already under way when the owner clicked, finishing a minute
    // later, does not overrule them.
    const underWay = { cursorAfter: at(4, 7, 55), startedAt: at(4, 7, 58) };
    expect(resolveCursor({ enabledAt, ownerReadFrom, lastFinished: underWay, now })).toEqual({ cursor: at(1), from: "owner" });
    const later = { cursorAfter: at(4, 8, 30), startedAt: at(4, 8, 20) };
    expect(resolveCursor({ enabledAt, ownerReadFrom, lastFinished: later, now })).toEqual({ cursor: at(4, 8, 30), from: "run" });
    // Before any run at all, the owner's date is all there is.
    expect(resolveCursor({ enabledAt, ownerReadFrom, lastFinished: null, now })).toEqual({ cursor: at(1), from: "owner" });
  });

  it("is never in the future, and ignores a finished run that recorded no mark", () => {
    expect(resolveCursor({ enabledAt, ownerReadFrom: null, lastFinished: { cursorAfter: now + DAY, startedAt: now - HOUR }, now }).cursor).toBe(now);
    expect(resolveCursor({ enabledAt, ownerReadFrom: null, lastFinished: { cursorAfter: null, startedAt: now - HOUR }, now }).from).toBe("default");
  });
});

describe("mailQuery", () => {
  it("searches by date — the only form Claude's Gmail connector answers — without the bulk tabs", () => {
    expect(mailQuery(at(3, 17))).toBe("after:2026/12/02 -category:promotions -category:social -category:forums");
    // Never the seconds form: the first live run got an empty mailbox for it.
    expect(mailQuery(at(3, 17))).not.toMatch(/after:\d{6,}/);
  });

  it("starts a full day before the hour of overlap, whatever zone Gmail reads the date in", () => {
    // Just after midnight: the overlap alone is already yesterday.
    expect(mailQuery(at(3, 0, 30))).toMatch(/^after:2026\/12\/01 /);
    // Across a month and a year.
    expect(mailQuery(Date.UTC(2027, 0, 1, 12))).toMatch(/^after:2026\/12\/31 /);
    expect(mailQuery(Date.UTC(2027, 2, 1, 0, 10))).toMatch(/^after:2027\/02\/27 /);
    // Midnight of the search date, read in the zone furthest behind UTC, is still before the point that matters.
    for (const cursor of [at(3, 0, 30), at(3, 11, 59), at(3, 23, 59), Date.UTC(2027, 2, 28, 1, 30)]) {
      const [, y, m, d] = /^after:(\d+)\/(\d+)\/(\d+)/.exec(mailQuery(cursor))!;
      const latestMidnight = Date.UTC(Number(y), Number(m) - 1, Number(d)) + 12 * HOUR;
      expect(latestMidnight).toBeLessThanOrEqual(skipReceivedBefore(cursor));
    }
  });

  it("what was received before the hour of overlap is not opened again", () => {
    expect(skipReceivedBefore(at(3, 17))).toBe(at(3, 17) - MAIL_OVERLAP_MS);
    expect(skipReceivedBefore(0)).toBe(0);
  });
});

describe("weekdayMsBetween", () => {
  it("counts weekday time only, in the owner's zone", () => {
    // Friday 17:00 → Monday 08:00: seven hours of Friday, eight of Monday.
    expect(weekdayMsBetween(LONDON, at(4, 17), at(7, 8))).toBe(15 * HOUR);
    // Wholly inside a weekend.
    expect(weekdayMsBetween(LONDON, at(5, 9), at(6, 21))).toBe(0);
    // Inside one weekday.
    expect(weekdayMsBetween(LONDON, at(2, 8), at(2, 17))).toBe(9 * HOUR);
    // A full working week.
    expect(weekdayMsBetween(LONDON, at(7), at(14))).toBe(5 * DAY);
    expect(weekdayMsBetween(LONDON, at(4, 9), at(4, 9))).toBe(0);
    expect(weekdayMsBetween(LONDON, at(4, 9), at(3, 9))).toBe(0);
  });

  it("puts the weekend where the owner is, not where the server is", () => {
    // Saturday 02:00 UTC is still Friday evening in Los Angeles.
    const from = Date.UTC(2026, 11, 5, 2);
    expect(weekdayMsBetween("America/Los_Angeles", from, from + HOUR)).toBe(HOUR);
    expect(weekdayMsBetween(LONDON, from, from + HOUR)).toBe(0);
  });

  it("stays right across a clock change", () => {
    // Europe/London springs forward on Sunday 28 March 2027: Friday 26th
    // 12:00 → Monday 29th 12:00 local is 12h of Friday + 12h of Monday.
    const friday = Date.UTC(2027, 2, 26, 12);
    const monday = Date.UTC(2027, 2, 29, 11); // 12:00 BST
    expect(weekdayMsBetween(LONDON, friday, monday)).toBe(24 * HOUR);
  });
});

describe("runIsOverdue", () => {
  const base = { enabled: true, enabledAt: at(1, 9), timezone: LONDON };

  it("is silent while runs are off, however long it has been", () => {
    expect(runIsOverdue({ ...base, enabled: false, lastFinishedAt: at(1, 9), now: at(30) })).toBe(false);
  });

  it("a weekend is not silence: Friday evening to Monday morning raises nothing", () => {
    expect(runIsOverdue({ ...base, lastFinishedAt: at(4, 17), now: at(7, 8) })).toBe(false);
    expect(runIsOverdue({ ...base, lastFinishedAt: at(4, 17), now: at(6, 23) })).toBe(false);
  });

  it("two working days without a run is", () => {
    // Last run Friday 17:00; nothing Monday or Tuesday.
    expect(runIsOverdue({ ...base, lastFinishedAt: at(4, 17), now: at(8, 16, 59) })).toBe(false);
    expect(runIsOverdue({ ...base, lastFinishedAt: at(4, 17), now: at(8, 17, 1) })).toBe(true);
  });

  it("before the first run, counts from when the owner switched runs on", () => {
    expect(runIsOverdue({ ...base, lastFinishedAt: null, now: at(2, 9) })).toBe(false);
    expect(runIsOverdue({ ...base, lastFinishedAt: null, now: at(3, 9, 1) })).toBe(true);
    // Switched off and on again after a long gap: the clock restarts.
    expect(runIsOverdue({ ...base, enabledAt: at(22, 9), lastFinishedAt: at(1, 9), now: at(22, 12) })).toBe(false);
  });
});

describe("runCountsLine", () => {
  it("says what a run came to in one line", () => {
    expect(runCountsLine({ mailRead: 12, changes: 3, queued: 1, problems: 0 })).toBe("12 messages read · 3 changes · 1 waiting for you");
    expect(runCountsLine({ mailRead: 1, changes: 1, queued: 0, problems: 2 })).toBe("1 message read · 1 change · 2 refused or failed");
    expect(runCountsLine({ mailRead: null, changes: 0, queued: 0, problems: 0 })).toBe("nothing changed");
  });
});
