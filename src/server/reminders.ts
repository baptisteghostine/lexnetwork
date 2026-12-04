"use server";

import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db } from "@/db/client";
import { contacts, reminders } from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { describeRrule, sanitizeRrule } from "@/lib/reminders/engine";
import { materializeNext } from "@/lib/reminders/fire";
import {
  completeReminder,
  createReminder,
  REMINDER_BODY_MAX,
  REMINDER_TITLE_MAX,
  RRULE_ERROR,
} from "@/server/reminder-core";

function revalidateReminderViews(contactId?: number | null) {
  revalidatePath("/reminders");
  revalidatePath("/today");
  if (contactId) revalidatePath(`/contacts/${contactId}`);
}

/**
 * A moment a reminder can be due at or snoozed to. Actions are callable
 * with any number: one far outside the calendar is stored, and then the
 * Reminders page cannot format it and stops rendering for good.
 */
const MAX_AHEAD_MS = 20 * 365 * 24 * 60 * 60 * 1000;
const sane = (ms: number, now = Date.now()) =>
  Number.isInteger(ms) && ms > Date.UTC(2000, 0, 1) && ms < now + MAX_AHEAD_MS;

const createInput = z.object({
  title: z.string().trim().min(1).max(REMINDER_TITLE_MAX),
  body: z.string().trim().max(REMINDER_BODY_MAX).optional().default(""),
  dueAt: z.number().int().refine((ms) => sane(ms), "That date is too far away to be a reminder."),
  rrule: z.string().trim().max(200).optional().default(""),
  contactId: z.number().int().positive().nullable().optional().default(null),
});

export type ReminderFormState = { error?: string; created?: boolean };

/** The reminder form carries times at minute precision. */
function sameMinute(a: number, b: number): boolean {
  return Math.floor(a / 60_000) === Math.floor(b / 60_000);
}

export async function createReminderAction(
  _prev: ReminderFormState,
  formData: FormData
): Promise<ReminderFormState> {
  await requireAuth();
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("payload") ?? "{}"));
  } catch {
    return { error: "Malformed form payload." };
  }
  const parsed = createInput.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { error: `${first.path.join(".")}: ${first.message}` };
  }
  const res = createReminder(parsed.data);
  if (!res.ok) return { error: res.error };
  revalidateReminderViews(res.contactId);
  return { created: true };
}

export async function completeReminderAction(id: number): Promise<void> {
  await requireAuth();
  const res = completeReminder(id);
  if (!res.ok || !res.changed) return;
  revalidateReminderViews(res.contactId);
}

export async function snoozeReminderAction(
  id: number,
  untilMs: number
): Promise<void> {
  await requireAuth();
  const r = db.select().from(reminders).where(eq(reminders.id, id)).get();
  if (!r || r.completedAt !== null) return;
  if (!sane(untilMs) || untilMs <= Date.now()) return;
  db.update(reminders)
    .set({
      snoozedUntil: untilMs,
      // A snoozed reminder fires again at the new time.
      firedAt: null,
      updatedAt: Date.now(),
    })
    .where(eq(reminders.id, id))
    .run();
  revalidateReminderViews(r.contactId);
}

/**
 * Edit a reminder in place (owner request 2026-09-26). Same payload as
 * create. Editing a recurring rule's schedule (rule or start) drops its
 * unfired occurrences and materializes the next one from the later of the
 * new start and now — never from a months-old series start, which would
 * fire every missed occurrence in turn; an edit that only changes the
 * words carries them onto the live occurrence and leaves the schedule
 * alone. A one-off or a single occurrence keeps its series and just
 * moves. A changed due time clears a snooze and a fired flag, so it fires
 * again at the new time. The form round-trips times at minute precision,
 * so "changed" is judged at the minute (a follow-up reminder is created
 * with seconds in its due time).
 */
export async function updateReminderAction(
  id: number,
  formData: FormData
): Promise<ReminderFormState> {
  await requireAuth();
  const r = db.select().from(reminders).where(eq(reminders.id, id)).get();
  if (!r || r.completedAt !== null) return { error: "Reminder not found." };
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("payload") ?? "{}"));
  } catch {
    return { error: "Malformed form payload." };
  }
  const parsed = createInput.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { error: `${first.path.join(".")}: ${first.message}` };
  }
  const p = parsed.data;

  // Only the defining row of a series carries a rule; an occurrence keeps
  // pointing at its series and is never turned into a rule of its own.
  let rrule: string | null = null;
  if (r.seriesId === null && p.rrule) {
    rrule = sanitizeRrule(p.rrule);
    if (rrule === null) return { error: RRULE_ERROR };
  }

  // Attached to someone deleted in another tab since the form opened:
  // say so, rather than failing on the foreign key.
  if (
    p.contactId !== null &&
    !db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, p.contactId)).get()
  ) {
    return { error: "That contact no longer exists. Detach it, or pick someone else." };
  }
  const now = Date.now();
  const moved = !sameMinute(p.dueAt, r.dueAt);
  const dueAt = moved ? p.dueAt : r.dueAt;
  const ruleChanged = rrule !== r.rrule;
  db.transaction(() => {
    db.update(reminders)
      .set({
        title: p.title,
        body: p.body || r.body,
        dueAt,
        rrule,
        contactId: p.contactId,
        ...(moved ? { snoozedUntil: null, firedAt: null } : {}),
        updatedAt: now,
      })
      .where(eq(reminders.id, id))
      .run();
    if (r.rrule === null && rrule === null) return;
    const liveOccurrences = and(
      eq(reminders.seriesId, id),
      isNull(reminders.firedAt),
      isNull(reminders.completedAt)
    );
    if (!ruleChanged && !moved) {
      // Same schedule: the live occurrence stays where it is and just
      // picks up the new words and contact.
      db.update(reminders)
        .set({ title: p.title, body: p.body || r.body, contactId: p.contactId, updatedAt: now })
        .where(liveOccurrences)
        .run();
      return;
    }
    // The schedule changed (or the rule was removed): unfired occurrences
    // were computed from the old one, so start the series over — from
    // today, not from a series start that may be months back.
    db.delete(reminders).where(liveOccurrences).run();
    if (rrule !== null) materializeNext(id, Math.max(dueAt, now) - 1);
  });
  revalidateReminderViews(p.contactId);
  if (r.contactId && r.contactId !== p.contactId) revalidatePath(`/contacts/${r.contactId}`);
  return { created: true };
}

export async function deleteReminderAction(id: number): Promise<void> {
  await requireAuth();
  const r = db.select().from(reminders).where(eq(reminders.id, id)).get();
  if (!r) return;
  db.transaction(() => {
    // Deleting a recurring rule takes its unfired occurrences with it.
    if (r.rrule !== null) {
      db.delete(reminders)
        .where(
          and(
            eq(reminders.seriesId, r.id),
            isNull(reminders.firedAt),
            isNull(reminders.completedAt)
          )
        )
        .run();
    }
    db.delete(reminders).where(eq(reminders.id, id)).run();
    // One occurrence of a repeating reminder, deleted before it fired:
    // "not this one". The rule carries on with the one after it —
    // without this nothing else was ever created and the rule sat there
    // silent with a stale date.
    if (r.rrule === null && r.seriesId !== null && r.firedAt === null && r.completedAt === null) {
      materializeNext(r.seriesId, Math.max(r.dueAt, Date.now()));
    }
  });
  revalidateReminderViews(r.contactId);
}

// ---------- queries (page data) ----------

export type ReminderListRow = {
  id: number;
  title: string;
  body: string | null;
  dueAt: number;
  effectiveDueAt: number;
  fired: boolean;
  isOccurrence: boolean;
  rrule: string | null;
  rruleText: string | null;
  contactId: number | null;
  contactName: string | null;
};

export async function listReminders(now: number): Promise<{
  due: ReminderListRow[];
  upcoming: ReminderListRow[];
  recurring: ReminderListRow[];
}> {
  await requireAuth();
  const rows = db
    .select({
      r: reminders,
      contactName: contacts.displayName,
    })
    .from(reminders)
    .leftJoin(contacts, eq(contacts.id, reminders.contactId))
    .where(isNull(reminders.completedAt))
    .orderBy(asc(reminders.dueAt))
    .all();

  const toRow = (x: (typeof rows)[number]): ReminderListRow => ({
    id: x.r.id,
    title: x.r.title,
    body: x.r.body,
    dueAt: x.r.dueAt,
    effectiveDueAt: x.r.snoozedUntil ?? x.r.dueAt,
    fired: x.r.firedAt !== null,
    isOccurrence: x.r.seriesId !== null,
    rrule: x.r.rrule,
    rruleText: x.r.rrule ? describeRrule(x.r.rrule) : null,
    contactId: x.r.contactId,
    contactName: x.contactName ?? null,
  });

  const due: ReminderListRow[] = [];
  const upcoming: ReminderListRow[] = [];
  const recurring: ReminderListRow[] = [];
  for (const x of rows) {
    const row = toRow(x);
    if (x.r.rrule !== null) recurring.push(row);
    else if (row.effectiveDueAt <= now) due.push(row);
    else upcoming.push(row);
  }
  // For each recurring rule, surface its next live occurrence date.
  for (const rec of recurring) {
    const nextOcc = db
      .select({ dueAt: reminders.dueAt, snoozedUntil: reminders.snoozedUntil })
      .from(reminders)
      .where(
        and(
          eq(reminders.seriesId, rec.id),
          isNull(reminders.completedAt),
          isNull(reminders.firedAt),
          gt(sql`COALESCE(${reminders.snoozedUntil}, ${reminders.dueAt})`, 0)
        )
      )
      .orderBy(asc(reminders.dueAt))
      .get();
    if (nextOcc) {
      rec.effectiveDueAt = nextOcc.snoozedUntil ?? nextOcc.dueAt;
    }
  }
  return { due, upcoming, recurring };
}
