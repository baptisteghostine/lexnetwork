import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The pre-launch audit (PLAN.md, 2026-12-04): each test here is a finding
// a reviewer reproduced, named by its id in that list, and now held shut.

vi.mock("@/lib/auth", () => ({ requireAuth: async () => ({ ok: true }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let dataDir: string;
let rawDb: import("better-sqlite3").Database;

function ins(table: string, row: Record<string, unknown>): number {
  const keys = Object.keys(row);
  return Number(rawDb.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row)).lastInsertRowid);
}
const rows = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => rawDb.prepare(sql).all(...p) as T[];
const one = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => rawDb.prepare(sql).get(...p) as T;
const setting = (key: string, value: unknown) =>
  rawDb.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));

function contact(name: string, extra: Record<string, unknown> = {}): number {
  const [first, ...rest] = name.split(" ");
  const now = Date.now();
  return ins("contacts", { first_name: first, last_name: rest.join(" ") || null, display_name: name, created_at: now - 300 * DAY, updated_at: now - 300 * DAY, ...extra });
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-audit-"));
  process.env.ROLO_DATA_DIR = dataDir;
  const client = await import("@/db/client");
  rawDb = client.rawDb;
  migrate(client.db, { migrationsFolder: path.join(__dirname, "../../src/db/migrations") });
});

beforeEach(() => {
  for (const t of ["contacts", "reminders", "jobs", "settings", "integration_accounts", "tags", "groups", "notes"]) rawDb.prepare(`DELETE FROM ${t}`).run();
  setting("timezone", "Europe/London");
});

afterAll(() => {
  rawDb?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("Y2 — WhatsApp text never reaches an in-app AI provider", () => {
  it("a prompt's timeline line carries a LinkedIn message's text and never a WhatsApp transcript", async () => {
    const prep = await import("@/lib/prep/build");
    const base = { kind: "message", direction: "outbound", occurredAt: Date.now() - DAY, title: "WhatsApp · 4 messages sent" };
    const whatsapp = prep.interactionLabelFull({ ...base, meta: JSON.stringify({ channel: "whatsapp", body: "SECRET-WA: see you at the clinic at 9" }) } as never);
    expect(whatsapp).not.toContain("SECRET-WA");
    expect(whatsapp).not.toContain("clinic");
    const linkedin = prep.interactionLabelFull({ ...base, title: "Congrats on…", meta: JSON.stringify({ body: "Congrats on the new role, Ana!" }) } as never);
    expect(linkedin).toContain("Congrats on the new role, Ana!");
  });

  it("the voice guide is built from LinkedIn messages only", async () => {
    const voice = await import("@/server/ai-voice");
    const ana = contact("Ana Silva");
    const now = Date.now();
    ins("interactions", { contact_id: ana, kind: "message", direction: "outbound", occurred_at: now - DAY, title: "WhatsApp · 2 messages sent", meta: JSON.stringify({ channel: "whatsapp", body: "SECRET-WA transcript" }), source: "whatsapp", source_key: "wa-day:1", counts_for_touch: 1, created_at: now });
    ins("interactions", { contact_id: ana, kind: "message", direction: "outbound", occurred_at: now - 2 * DAY, title: "Great to see…", meta: JSON.stringify({ body: "Great to see you at the summit." }), source: "linkedin", source_key: "li-1", counts_for_touch: 1, created_at: now });
    const samples = voice.outboundSnippets(12);
    expect(samples).toEqual(["Great to see you at the summit."]);
    expect(JSON.stringify(samples)).not.toContain("SECRET-WA");
    expect(JSON.stringify(samples)).not.toContain("WhatsApp");
  });
});

describe("Y3 — a draft is not an email that was sent", () => {
  it("drafts, spam and trash are told apart from mail", async () => {
    const gmail = await import("@/lib/sync/gmail");
    const raw = (labelIds?: unknown) => ({ id: "m1", threadId: "t1", internalDate: "1700000000000", labelIds, payload: { headers: [{ name: "From", value: "me@example.com" }] } });
    expect(gmail.parseMessageMeta(raw(["DRAFT"]))?.unsent).toBe(true);
    expect(gmail.parseMessageMeta(raw(["SPAM", "CATEGORY_UPDATES"]))?.unsent).toBe(true);
    expect(gmail.parseMessageMeta(raw(["TRASH"]))?.unsent).toBe(true);
    expect(gmail.parseMessageMeta(raw(["SENT", "INBOX"]))?.unsent).toBe(false);
    expect(gmail.parseMessageMeta(raw())?.unsent).toBe(false);
    expect(gmail.parseMessageMeta(raw("DRAFT"))?.unsent).toBe(false);
  });

  it("an abandoned draft writes nothing, and a row stored for it earlier is taken back", async () => {
    const sync = await import("@/server/sync/gmail");
    const ana = contact("Ana Silva");
    const now = Date.now();
    ins("contact_emails", { contact_id: ana, email: "ana@example.com", email_normalized: "ana@example.com", source: "user", created_at: now });
    const stats = { messagesSeen: 0, bulkSkipped: 0, interactionsAdded: 0, contactsTouched: 0, backfillDone: false } as never as Parameters<typeof sync.processMessages>[2];
    const message = (over: Record<string, unknown>) => ({ id: "draft-1", threadId: "t", internalDate: now - HOUR, from: "Me <me@example.com>", to: ["ana@example.com"], cc: [], subject: "Half an idea", bulk: false, unsent: false, ...over });
    const touched = new Set<number>();
    sync.processMessages([message({ unsent: true })], ["me@example.com"], stats, new Map(), touched, []);
    expect(rows("SELECT id FROM interactions")).toEqual([]);
    // The same message seen as real mail by an earlier sync…
    sync.processMessages([message({})], ["me@example.com"], stats, new Map(), touched, []);
    expect(rows("SELECT counts_for_touch AS touch FROM interactions")).toEqual([{ touch: 1 }]);
    // …is withdrawn once Gmail says it is a draft, and the contact is recomputed.
    touched.clear();
    sync.processMessages([message({ unsent: true })], ["me@example.com"], stats, new Map(), touched, []);
    expect(rows("SELECT id FROM interactions")).toEqual([]);
    expect([...touched]).toEqual([ana]);
    expect((stats as { unsentSkipped?: number }).unsentSkipped).toBe(2);
  });
});

describe("T1 — search finds the person, not the first eighty rows", () => {
  it("a surname is found among many people whose company shares its first letters", async () => {
    const search = await import("@/server/search");
    for (let i = 0; i < 120; i++) contact(`Person${i} Number${i}`, { company: "Santander Bank", location: "San Francisco" });
    const santana = contact("Carlos Santana", { company: "Fender" });
    const hits = search.searchContacts("santana");
    expect(hits.map((h) => h.id)).toContain(santana);
    expect(hits[0].id).toBe(santana);
  });
});

describe("T3 / Y6 — today's agenda is today's", () => {
  it("an all-day event shows on its own date in every timezone, and nowhere else", async () => {
    const today = await import("@/server/today-data");
    const account = ins("integration_accounts", { provider: "google", account_email: "me@example.com", scopes: "calendar", status: "active", created_at: 0, updated_at: 0 });
    const event = (key: string, startsAt: number, endsAt: number | null, allDay: boolean) =>
      ins("calendar_events", { account_id: account, event_key: key, summary: key, starts_at: startsAt, ends_at: endsAt, all_day: allDay ? 1 : 0, status: "confirmed", attendees: "[]", updated_at: 0 });
    // All-day events on 9, 10 and 11 December 2026, stored as UTC midnights, end exclusive.
    for (const d of [9, 10, 11]) event(`allday-${d}`, Date.UTC(2026, 11, d), Date.UTC(2026, 11, d + 1), true);
    for (const zone of ["Europe/London", "Asia/Tokyo", "Asia/Kolkata", "Pacific/Auckland", "America/New_York", "America/Los_Angeles", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      setting("timezone", zone);
      const { fromFakeUtc } = await import("@/lib/time");
      // Local noon on 10 December in that zone.
      const noon = fromFakeUtc(zone, Date.UTC(2026, 11, 10, 12));
      expect(today.getTodayData(noon).agenda.map((a) => a.summary), zone).toEqual(["allday-10"]);
    }
  });

  it("a meeting that ended at midnight was yesterday's; one that runs past midnight is today's too", async () => {
    const today = await import("@/server/today-data");
    const { fromFakeUtc } = await import("@/lib/time");
    setting("timezone", "Europe/London");
    const account = ins("integration_accounts", { provider: "google", account_email: "me@example.com", scopes: "calendar", status: "active", created_at: 0, updated_at: 0 });
    const event = (key: string, startsAt: number, endsAt: number | null) =>
      ins("calendar_events", { account_id: account, event_key: key, summary: key, starts_at: startsAt, ends_at: endsAt, all_day: 0, status: "confirmed", attendees: "[]", updated_at: 0 });
    const midnight = fromFakeUtc("Europe/London", Date.UTC(2026, 11, 10));
    event("ended-at-midnight", midnight - 2 * HOUR, midnight);
    event("over-midnight", midnight - HOUR, midnight + HOUR);
    event("this-morning", midnight + 9 * HOUR, midnight + 10 * HOUR);
    event("no-end-yesterday", midnight - 3 * HOUR, null);
    event("no-end-today", midnight + 15 * HOUR, null);
    event("tomorrow", midnight + 26 * HOUR, midnight + 27 * HOUR);
    expect(today.getTodayData(midnight + 12 * HOUR).agenda.map((a) => a.summary)).toEqual(["over-midnight", "this-morning", "no-end-today"]);
  });
});

describe("T5 / T6 — repeating reminders", () => {
  it("T5: a yearly reminder that began five years ago starts with the next one, not with five at once", async () => {
    const core = await import("@/server/reminder-core");
    const fire = await import("@/lib/reminders/fire");
    const now = Date.now();
    const res = core.createReminder({ title: "Anniversary", body: null, dueAt: now - 5 * 365 * DAY - 40 * DAY, rrule: "FREQ=YEARLY", contactId: null });
    expect(res.ok).toBe(true);
    const occurrences = rows<{ due_at: number }>("SELECT due_at FROM reminders WHERE series_id IS NOT NULL ORDER BY due_at");
    expect(occurrences).toHaveLength(1);
    expect(occurrences[0].due_at).toBeGreaterThan(now - DAY);
    // Nothing is due, however many ticks pass.
    expect(fire.fireDueReminders(now)).toBe(0);
    expect(fire.fireDueReminders(now + 60_000)).toBe(0);
  });

  it("T5: an occurrence earlier today is still created — it is due today", async () => {
    const core = await import("@/server/reminder-core");
    const fire = await import("@/lib/reminders/fire");
    // 15:00 London on a fixed day; the weekly reminder was set for 09:00 that day.
    const { fromFakeUtc } = await import("@/lib/time");
    const nine = fromFakeUtc("Europe/London", Date.UTC(2026, 11, 10, 9));
    vi.useFakeTimers({ now: nine + 6 * HOUR, toFake: ["Date"] });
    try {
      core.createReminder({ title: "Weekly review", body: null, dueAt: nine, rrule: "FREQ=WEEKLY", contactId: null });
      expect(rows<{ due_at: number }>("SELECT due_at FROM reminders WHERE series_id IS NOT NULL")).toEqual([{ due_at: nine }]);
      // After a fortnight of downtime the one overdue occurrence fires once and stands for the backlog.
      const later = nine + 15 * DAY;
      expect(fire.fireDueReminders(later)).toBe(1);
      expect(fire.fireDueReminders(later + 15_000)).toBe(0);
      const next = rows<{ due_at: number; fired_at: number | null }>("SELECT due_at, fired_at FROM reminders WHERE series_id IS NOT NULL ORDER BY due_at");
      expect(next).toHaveLength(2);
      expect(next[1].fired_at).toBeNull();
      expect(next[1].due_at).toBeGreaterThan(later - DAY);
    } finally {
      vi.useRealTimers();
    }
  });

  it("T6: deleting the upcoming occurrence skips that one and the rule carries on", async () => {
    const core = await import("@/server/reminder-core");
    const actions = await import("@/server/reminders");
    const now = Date.now();
    const res = core.createReminder({ title: "Stand-up notes", body: null, dueAt: now + DAY, rrule: "FREQ=WEEKLY", contactId: null });
    if (!res.ok) throw new Error(res.error);
    const [first] = rows<{ id: number; due_at: number }>("SELECT id, due_at FROM reminders WHERE series_id = ?", res.reminderId);
    await actions.deleteReminderAction(first.id);
    const after = rows<{ id: number; due_at: number }>("SELECT id, due_at FROM reminders WHERE series_id = ?", res.reminderId);
    expect(after).toHaveLength(1);
    expect(after[0].due_at).toBe(first.due_at + 7 * DAY);
    // The rule itself is still there; deleting it takes the occurrence with it.
    await actions.deleteReminderAction(res.reminderId);
    expect(rows("SELECT id FROM reminders")).toEqual([]);
  });
});

describe("T10 — no mail account, no morning failure", () => {
  it("the digest job exists only while there is a mail account to send through", async () => {
    const scheduler = await import("@/jobs/scheduler");
    const now = Date.now();
    scheduler.ensureDigestJob(now);
    expect(rows("SELECT id FROM jobs WHERE kind = 'digest'")).toEqual([]);
    setting("smtp", { host: "smtp.example.com", port: 587, secure: false, user: "me", pass: "x", from: "me@example.com", to: "me@example.com" });
    scheduler.ensureDigestJob(now);
    expect(rows("SELECT status FROM jobs WHERE kind = 'digest'")).toEqual([{ status: "pending" }]);
    rawDb.prepare("DELETE FROM settings WHERE key = 'smtp'").run();
    scheduler.ensureDigestJob(now);
    expect(rows("SELECT id FROM jobs WHERE kind = 'digest'")).toEqual([]);
  });

  it("a failing mail job points at the mail settings, a failing sync at integrations", async () => {
    const { buildHealthIssues } = await import("@/lib/health");
    const issues = buildHealthIssues({
      backupFailing: false,
      accounts: [],
      jobs: [
        { kind: "digest", status: "dead", finishedAt: 2, lastError: "SMTP refused" },
        { kind: "gmail_sync", status: "dead", finishedAt: 2, lastError: "401" },
      ],
    });
    expect(Object.fromEntries(issues.map((i) => [i.id, i.href]))).toEqual({
      "job:digest": "/settings?tab=notifications",
      "job:gmail_sync": "/settings?tab=integrations",
    });
  });
});

describe("T9 — 'not now' is for this round", () => {
  it("someone waved away long ago and picked again is shown again", async () => {
    const resurface = await import("@/server/resurface");
    const now = Date.now();
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const id = contact(`Old Friend${i}`, { resurfaced_at: now - 200 * DAY, resurface_dismissed_at: now - 199 * DAY, last_interaction_at: now - 400 * DAY });
      ids.push(id);
      for (let k = 0; k < 4; k++) {
        ins("interactions", { contact_id: id, kind: "manual", occurred_at: now - (400 + k * 30) * DAY, source: "user", counts_for_touch: 1, created_at: now - 400 * DAY });
      }
    }
    const picked = resurface.todaysResurfacePicks(now, "Europe/London");
    const stamped = rows<{ id: number; dismissed: number | null }>("SELECT id, resurface_dismissed_at AS dismissed FROM contacts WHERE resurfaced_at >= ?", now - HOUR);
    // Whoever was picked today is shown today.
    expect(stamped.length).toBeGreaterThan(0);
    expect(stamped.every((r) => r.dismissed === null)).toBe(true);
    expect(picked.map((p) => p.contactId).sort()).toEqual(stamped.map((r) => r.id).sort());
  });
});
