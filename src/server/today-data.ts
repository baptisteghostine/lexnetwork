import { awaitingReply, countOpenDrafts, type AwaitingReply } from "@/server/outreach-core";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";

import { db } from "@/db/client";
import {
  calendarEvents,
  contactChanges,
  contactEmails,
  contacts,
  interactions,
  notes,
  reminders,
} from "@/db/schema";
import { upcomingBirthdays, type Feb29Rule, type UpcomingBirthday } from "@/lib/birthdays";
import { parsePrep, type MeetingPrep } from "@/lib/prep/build";
import { todaysResurfacePicks, type ResurfacePick } from "@/server/resurface";
import { DAY_MS } from "@/lib/cadence/engine";
import { getSetting, ownerTimezone } from "@/lib/settings";
import type { ChangeTriage } from "@/lib/ai/triage";
import { triageFor } from "@/server/ai-triage";
import { relevantChangeContacts } from "@/server/changes-core";
import { FOLLOWUP_WINDOW_MS, meetingEnd, selectFollowups } from "@/lib/ai/followup";
import { readAnnotations } from "@/server/ai-annotations";
import { fromFakeUtc, localParts, startOfDayIn } from "@/lib/time";

// The one source of truth for "what is due right now" — the Today page
// and the digest email both render exactly this (SPEC §3 digest AC).
// NOTE: no "server-only" import here; the scheduler consumes this module
// outside a request context.

export type DueReminder = {
  id: number;
  title: string;
  body: string | null;
  dueAt: number;
  fired: boolean;
  isRecurring: boolean;
  contactId: number | null;
  contactName: string | null;
  contactHasPhoto: boolean;
};

export type DueContact = {
  contactId: number;
  displayName: string;
  company: string | null;
  title: string | null;
  starred: boolean;
  hasPhoto: boolean;
  daysOverdue: number;
  primaryEmail: string | null;
};

export type OpenChange = {
  id: number;
  contactId: number;
  contactName: string;
  contactHasPhoto: boolean;
  field: "company" | "title";
  oldValue: string | null;
  newValue: string | null;
  detectedAt: number;
  /** AI verdict (SPEC §5/§11), once the triage job has seen it. */
  triage: ChangeTriage | null;
  /** Folded away on Today — a rename or a headline tweak, not a move. */
  lowSignal: boolean;
};

export type AgendaAttendee = {
  email: string;
  name: string | null;
  contactId: number | null;
};

export type AgendaItem = {
  eventKey: string;
  summary: string | null;
  startsAt: number;
  endsAt: number | null;
  allDay: boolean;
  htmlLink: string | null;
  attendees: AgendaAttendee[];
  /** The pre-meeting brief (SPEC §9e), once the job has built one. */
  prep: MeetingPrep | null;
};

/** A meeting that just ended with people Rolo knows, awaiting "how did it go?" (SPEC §9e/§11). */
export type FollowupItem = {
  id: number;
  eventKey: string;
  summary: string | null;
  startsAt: number;
  endsAt: number | null;
  contacts: { contactId: number; name: string }[];
};

export type TodayData = {
  timezone: string;
  followups: FollowupItem[];
  reminders: DueReminder[];
  dueContacts: DueContact[];
  changes: OpenChange[];
  birthdays: UpcomingBirthday[];
  agenda: AgendaItem[];
  /** "Worth reconnecting" (SPEC §3): today's picks from the un-cadenced tail. */
  resurface: ResurfacePick[];
  /** Outreach (SPEC §16): campaign people a follow-up is now due for. */
  awaitingReply: AwaitingReply[];
  /** Outreach: drafts written and not yet sent. */
  draftsToSend: number;
};

export { ownerTimezone };

/**
 * Which reminders belong on Today (and in its count in the sidebar, and
 * in the morning email, which is built from the same data). Everything
 * due today is there from the start of the day — not from the minute it
 * is due. A reminder with a date and no time is kept at 09:00: it used
 * to be missing from the page until then, and from that morning's email
 * altogether, arriving in the next day's. One that was put off comes
 * back when its snooze ends.
 */
export function reminderIsForToday(now: number, timezone: string) {
  const endOfToday = startOfDayIn(timezone, now, { days: 1 });
  return sql`CASE WHEN ${reminders.snoozedUntil} IS NOT NULL THEN ${reminders.snoozedUntil} <= ${now} ELSE ${reminders.dueAt} < ${endOfToday} END`;
}

export function getTodayData(now: number): TodayData {
  const timezone = ownerTimezone();

  // (1) Reminders due: occurrences + one-offs past their effective due.
  const reminderRows = db
    .select({
      id: reminders.id,
      title: reminders.title,
      body: reminders.body,
      dueAt: reminders.dueAt,
      firedAt: reminders.firedAt,
      seriesId: reminders.seriesId,
      contactId: reminders.contactId,
      contactName: contacts.displayName,
      contactPhoto: contacts.photoPath,
    })
    .from(reminders)
    .leftJoin(contacts, eq(contacts.id, reminders.contactId))
    .where(
      and(
        isNull(reminders.rrule),
        isNull(reminders.completedAt),
        reminderIsForToday(now, timezone)
      )
    )
    .orderBy(asc(reminders.dueAt))
    .all();

  // (2) Keep-in-touch due: starred first, then most overdue.
  const due = db
    .select()
    .from(contacts)
    .where(
      and(
        isNull(contacts.archivedAt),
        isNotNull(contacts.cadenceDays),
        isNotNull(contacts.nextTouchAt),
        lte(contacts.nextTouchAt, now)
      )
    )
    .orderBy(desc(contacts.starred), asc(contacts.nextTouchAt))
    .all();

  const primaryEmails = new Map<number, string>();
  if (due.length > 0) {
    const emailRows = db
      .select({
        contactId: contactEmails.contactId,
        email: contactEmails.email,
      })
      .from(contactEmails)
      .where(
        inArray(
          contactEmails.contactId,
          due.map((c) => c.id)
        )
      )
      .orderBy(asc(contactEmails.priority))
      .all();
    for (const e of emailRows) {
      if (!primaryEmails.has(e.contactId)) {
        primaryEmails.set(e.contactId, e.email);
      }
    }
  }

  // (3) Job changes — open "reason to reach out" cards (SPEC §5). UI
  // collapses to the latest change per contact+field; company changes
  // rank above title-only ones.
  const changeRows = db
    .select({
      id: contactChanges.id,
      contactId: contactChanges.contactId,
      field: contactChanges.field,
      oldValue: contactChanges.oldValue,
      newValue: contactChanges.newValue,
      detectedAt: contactChanges.detectedAt,
      contactName: contacts.displayName,
      photoPath: contacts.photoPath,
      archivedAt: contacts.archivedAt,
    })
    .from(contactChanges)
    .innerJoin(contacts, eq(contacts.id, contactChanges.contactId))
    .where(
      and(
        isNull(contactChanges.dismissedAt),
        isNull(contactChanges.actedAt),
        isNull(contacts.archivedAt)
      )
    )
    .orderBy(desc(contactChanges.detectedAt))
    .all();
  const latestPerField = new Map<string, (typeof changeRows)[number]>();
  for (const r of changeRows) {
    const key = `${r.contactId}:${r.field}`;
    if (!latestPerField.has(key)) latestPerField.set(key, r);
  }
  const latestRows = [...latestPerField.values()];
  const verdicts = triageFor(latestRows.map((r) => r.id));
  // People the owner knows, and firms the owner follows, stand in the
  // list; the rest of an imported network is folded, one click away
  // (SPEC §5, 2026-12-18).
  const relevant = relevantChangeContacts(latestRows.map((r) => r.contactId));
  const changes: OpenChange[] = latestRows
    .map((r) => {
      const v = verdicts.get(r.id) ?? null;
      return {
        id: r.id,
        contactId: r.contactId,
        contactName: r.contactName,
        contactHasPhoto: r.photoPath !== null,
        field: r.field as "company" | "title",
        oldValue: r.oldValue,
        newValue: r.newValue,
        detectedAt: r.detectedAt,
        triage: v?.triage ?? null,
        lowSignal: (v?.lowSignal ?? false) || !relevant.has(r.contactId),
      };
    })
    // Triaged significance first, then the old order: company moves
    // above title-only ones, newest first.
    .sort(
      (a, b) =>
        (b.triage?.significance ?? 0.5) - (a.triage?.significance ?? 0.5) ||
        Number(b.field === "company") - Number(a.field === "company") ||
        b.detectedAt - a.detectedAt
    );

  // (4) Birthdays this week.
  const birthdayRows = db
    .select({
      id: contacts.id,
      displayName: contacts.displayName,
      birthdayMonth: contacts.birthdayMonth,
      birthdayDay: contacts.birthdayDay,
      birthdayYear: contacts.birthdayYear,
      starred: contacts.starred,
      lastInteractionAt: contacts.lastInteractionAt,
      photoPath: contacts.photoPath,
    })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), isNotNull(contacts.birthdayMonth)))
    .all();

  const local = localParts(timezone, now);
  // SPEC §6 "important only": ≥1 recorded interaction ever, of ANY kind —
  // last_interaction_at alone misses inbound-only correspondents.
  const everInteracted = new Set(
    db
      .selectDistinct({ contactId: interactions.contactId })
      .from(interactions)
      .all()
      .map((r) => r.contactId)
  );
  const birthdays = upcomingBirthdays(
    birthdayRows.map((c) => ({
      ...c,
      hasInteraction: everInteracted.has(c.id),
      hasPhoto: c.photoPath !== null,
    })),
    { year: local.year, month: local.month, day: local.day },
    {
      windowDays: 7,
      feb29: getSetting<Feb29Rule>("birthdays.feb29") ?? "feb28",
      importantOnly: getSetting<boolean>("birthdays.important_only") ?? true,
    }
  );

  // (5) Today's calendar agenda (SPEC §9): synced events overlapping the
  // owner's local day, declined ones excluded. Day bounds come from the
  // local calendar date mapped back per-instant (fromFakeUtc), so DST
  // transition days keep their real 23/25-hour shape instead of shifting
  // the window by an hour.
  const dayStart = fromFakeUtc(
    timezone,
    Date.UTC(local.year, local.month - 1, local.day)
  );
  const dayEnd = fromFakeUtc(
    timezone,
    Date.UTC(local.year, local.month - 1, local.day + 1)
  );
  const todayAsUtcDate = Date.UTC(local.year, local.month - 1, local.day);
  const agenda: AgendaItem[] = db
    .select()
    .from(calendarEvents)
    .where(
      // An all-day event is stored as UTC midnights of its calendar
      // dates, end exclusive: it belongs to today when today's *date*
      // falls inside, whatever the owner's zone — compared as instants it
      // showed on two days, and which two depended on where they live. A
      // timed event belongs to today when it overlaps the local day; one
      // that ended exactly at midnight was yesterday's.
      or(
        and(
          eq(calendarEvents.allDay, true),
          sql`${calendarEvents.startsAt} <= ${todayAsUtcDate}`,
          sql`COALESCE(${calendarEvents.endsAt}, ${calendarEvents.startsAt} + 86400000) > ${todayAsUtcDate}`
        ),
        and(
          eq(calendarEvents.allDay, false),
          sql`${calendarEvents.startsAt} < ${dayEnd}`,
          sql`CASE WHEN ${calendarEvents.endsAt} IS NULL THEN ${calendarEvents.startsAt} >= ${dayStart} ELSE ${calendarEvents.endsAt} > ${dayStart} END`
        )
      )
    )
    .orderBy(asc(calendarEvents.startsAt))
    .all()
    .filter((e) => e.myResponse !== "declined")
    .map((e) => {
      let attendees: AgendaAttendee[] = [];
      try {
        const parsed = JSON.parse(e.attendees ?? "[]") as AgendaAttendee[];
        if (Array.isArray(parsed)) attendees = parsed;
      } catch {
        // tolerate junk — agenda still renders
      }
      return {
        eventKey: e.eventKey,
        summary: e.summary,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        allDay: e.allDay,
        htmlLink: e.htmlLink,
        attendees,
        prep: parsePrep(e.prepJson),
      };
    });

  // (6) Worth reconnecting — picked once per local day by whichever
  // reader (page or digest) gets here first.
  const resurface = todaysResurfacePicks(now, timezone);

  // (7) Post-meeting follow-up: meetings that ended in the last 48 h with
  // matched contacts, not yet answered, skipped, or noted by hand.
  const followups = followupsFor(now);

  return {
    timezone,
    followups,
    agenda,
    resurface,
    awaitingReply: awaitingReply(now),
    draftsToSend: countOpenDrafts(),
    reminders: reminderRows.map((r) => ({
      id: r.id,
      title: r.title,
      body: r.body,
      dueAt: r.dueAt,
      fired: r.firedAt !== null,
      isRecurring: r.seriesId !== null,
      contactId: r.contactId,
      contactName: r.contactName ?? null,
      contactHasPhoto: r.contactPhoto !== null && r.contactPhoto !== undefined,
    })),
    changes,
    dueContacts: due.map((c) => ({
      contactId: c.id,
      displayName: c.displayName,
      company: c.company,
      title: c.title,
      starred: c.starred,
      hasPhoto: c.photoPath !== null,
      daysOverdue: Math.max(
        0,
        Math.floor((now - (c.nextTouchAt as number)) / DAY_MS)
      ),
      primaryEmail: primaryEmails.get(c.id) ?? null,
    })),
    birthdays,
  };
}

function followupsFor(now: number): FollowupItem[] {
  const rows = db
    .select()
    .from(calendarEvents)
    .where(
      and(
        gte(calendarEvents.startsAt, now - FOLLOWUP_WINDOW_MS - 24 * 60 * 60 * 1000),
        lte(calendarEvents.startsAt, now)
      )
    )
    .all();
  if (rows.length === 0) return [];
  const handled = readAnnotations<{ status: string }>("meeting_followup", rows.map((r) => r.id));
  const parsedAttendees = rows.map((r) => {
    try {
      const raw = JSON.parse(r.attendees ?? "[]") as { contactId: number | null }[];
      return [...new Set(raw.map((a) => a.contactId).filter((id): id is number => typeof id === "number"))];
    } catch {
      return [];
    }
  });
  const allIds = [...new Set(parsedAttendees.flat())];
  const nameById = new Map(
    allIds.length > 0
      ? db
          .select({ id: contacts.id, name: contacts.displayName, archivedAt: contacts.archivedAt })
          .from(contacts)
          .where(inArray(contacts.id, allIds))
          .all()
          .filter((c) => c.archivedAt === null)
          .map((c) => [c.id, c.name])
      : []
  );
  // A note written for an attendee after the meeting ended is a capture
  // by hand — the card has nothing left to ask.
  const noteRows =
    allIds.length > 0
      ? db
          .select({ contactId: notes.contactId, createdAt: notes.createdAt })
          .from(notes)
          .where(inArray(notes.contactId, allIds))
          .all()
      : [];
  const candidates = rows.map((r, i) => {
    const ids = parsedAttendees[i].filter((id) => nameById.has(id));
    const end = meetingEnd(r);
    return {
      id: r.id,
      eventKey: r.eventKey,
      summary: r.summary,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      status: r.status,
      myResponse: r.myResponse,
      matchedContactIds: ids,
      handled: handled.has(r.id),
      notedSince: noteRows.some((n) => n.contactId !== null && ids.includes(n.contactId) && n.createdAt > end),
    };
  });
  return selectFollowups(candidates, now).map((e) => ({
    id: e.id,
    eventKey: e.eventKey,
    summary: e.summary,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    contacts: e.matchedContactIds.map((id) => ({ contactId: id, name: nameById.get(id)! })),
  }));
}
