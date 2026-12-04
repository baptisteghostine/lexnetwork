import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The pre-launch audit (PLAN.md, 2026-12-04): each test here is a finding
// a reviewer reproduced, named by its id in that list, and now held shut.

vi.mock("@/lib/auth", () => ({ requireAuth: async () => ({ ok: true }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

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

// ---------- people and notes ----------

function form(payload: Record<string, unknown>): FormData {
  const fd = new FormData();
  fd.set("payload", JSON.stringify(payload));
  return fd;
}
const BLANK = { firstName: "", lastName: "", title: "", company: "", location: "", bio: "", descriptionMd: "", birthdayMonth: null, birthdayDay: null, birthdayYear: null, emails: [], phones: [], socials: [], tagIds: [], groupIds: [] };

describe("P6 / P8 / P19 — saving the contact form changes only what the form changed", () => {
  async function save(contactId: number, payload: Record<string, unknown>): Promise<{ error?: string } | "saved"> {
    const actions = await import("@/server/contacts");
    try {
      return (await actions.updateContactAction(contactId, {}, form({ ...BLANK, ...payload }))) as { error?: string };
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("REDIRECT:")) return "saved";
      throw err;
    }
  }

  it("an untouched save leaves every imported and agent-written row as it was", async () => {
    const old = Date.now() - 100 * DAY;
    const ana = contact("Ana Silva");
    ins("contact_emails", { contact_id: ana, email: "ana@example.com", email_normalized: "ana@example.com", priority: 0, source: "linkedin", created_at: old });
    ins("contact_emails", { contact_id: ana, email: "ana.silva@work.test", email_normalized: "ana.silva@work.test", priority: 1, source: "agent", created_at: old + 5 });
    ins("contact_phones", { contact_id: ana, phone_raw: "+44 20 7946 0000", phone_e164: "+442079460000", priority: 0, source: "vcard", created_at: old });
    ins("contact_socials", { contact_id: ana, platform: "linkedin", url: "https://www.linkedin.com/in/ana-silva", handle: "ana-silva", source: "linkedin", created_at: old });
    const tag = ins("tags", { name: "investor", color: "#3b82f6", created_at: old });
    ins("contact_tags", { contact_id: ana, tag_id: tag, created_at: old });
    const before = JSON.stringify([rows("SELECT * FROM contact_emails ORDER BY id"), rows("SELECT * FROM contact_phones"), rows("SELECT * FROM contact_socials"), rows("SELECT * FROM contact_tags")]);

    expect(
      await save(ana, {
        firstName: "Ana", lastName: "Silva",
        emails: [{ email: "ana@example.com", label: "" }, { email: "ana.silva@work.test", label: "" }],
        phones: [{ phone: "+44 20 7946 0000", label: "" }],
        socials: [{ platform: "linkedin", url: "https://www.linkedin.com/in/ana-silva" }],
        tagIds: [tag],
      })
    ).toBe("saved");
    expect(JSON.stringify([rows("SELECT * FROM contact_emails ORDER BY id"), rows("SELECT * FROM contact_phones"), rows("SELECT * FROM contact_socials"), rows("SELECT * FROM contact_tags")])).toBe(before);
  });

  it("what is removed goes, what is added is the owner's, and the rest is untouched", async () => {
    const old = Date.now() - 100 * DAY;
    const ana = contact("Ana Silva");
    ins("contact_emails", { contact_id: ana, email: "ana@example.com", email_normalized: "ana@example.com", priority: 0, source: "linkedin", created_at: old });
    ins("contact_emails", { contact_id: ana, email: "old@example.com", email_normalized: "old@example.com", priority: 1, source: "csv", created_at: old });
    expect(await save(ana, { firstName: "Ana", lastName: "Silva", emails: [{ email: "new@example.com", label: "work" }, { email: "ana@example.com", label: "" }] })).toBe("saved");
    expect(rows("SELECT email, source, priority, label, created_at = ? AS kept FROM contact_emails ORDER BY priority", old)).toEqual([
      { email: "new@example.com", source: "user", priority: 0, label: "work", kept: 0 },
      { email: "ana@example.com", source: "linkedin", priority: 1, label: null, kept: 1 },
    ]);
  });

  it("P8: the same number typed two ways, a repeated address and a tag deleted in another tab do not crash the save", async () => {
    const ana = contact("Ana Silva");
    const live = ins("tags", { name: "live", color: "#3b82f6", created_at: 1 });
    const res = await save(ana, {
      firstName: "Ana", lastName: "Silva",
      phones: [{ phone: "+41 79 123 45 67", label: "" }, { phone: "+41791234567", label: "mobile" }],
      emails: [{ email: "Ana@Example.com", label: "" }, { email: "ana@example.com", label: "" }],
      socials: [{ platform: "website", url: "https://ana.example.com" }, { platform: "website", url: "https://ana.example.com" }],
      tagIds: [live, 99999, live],
      groupIds: [424242],
    });
    expect(res).toBe("saved");
    expect(rows("SELECT phone_e164 FROM contact_phones WHERE contact_id = ?", ana)).toEqual([{ phone_e164: "+41791234567" }]);
    expect(rows("SELECT count(*) AS n FROM contact_emails WHERE contact_id = ?", ana)).toEqual([{ n: 1 }]);
    expect(rows("SELECT count(*) AS n FROM contact_socials WHERE contact_id = ?", ana)).toEqual([{ n: 1 }]);
    expect(rows("SELECT tag_id FROM contact_tags WHERE contact_id = ?", ana)).toEqual([{ tag_id: live }]);
    expect(rows("SELECT * FROM group_members WHERE contact_id = ?", ana)).toEqual([]);
  });

  it("P19: an empty row is nothing; a real mistake is named in the form's words", async () => {
    const ana = contact("Ana Silva");
    expect(await save(ana, { firstName: "Ana", emails: [{ email: "  ", label: "" }], phones: [{ phone: "", label: "" }], socials: [{ platform: "website", url: "" }] })).toBe("saved");
    expect(await save(ana, { firstName: "Ana", emails: [{ email: "a@b.co", label: "" }, { email: "not-an-address", label: "" }] })).toEqual({ error: "Email 2 is not an email address." });
    expect(await save(ana, { firstName: "Ana", socials: [{ platform: "website", url: "javascript:alert(1)" }] })).toEqual({ error: "Link 1 is not a web address." });
    expect(await save(ana, { firstName: "Ana", title: "x".repeat(201) })).toEqual({ error: "Title is too long — 200 characters at most." });
    // A scheme-less link is completed rather than refused.
    expect(await save(ana, { firstName: "Ana", socials: [{ platform: "website", url: "www.acme.com" }] })).toBe("saved");
    expect(rows("SELECT url FROM contact_socials WHERE contact_id = ?", ana)).toEqual([{ url: "https://www.acme.com" }]);
  });
});

describe("P1 — a mention of someone who is gone", () => {
  it("does not make the note unsavable, and is not inherited by whoever gets the id next", async () => {
    const sync = await import("@/server/note-sync");
    const actions = await import("@/server/contacts");
    const now = Date.now();
    const ana = contact("Ana Silva");
    const ben = contact("Benjamin Hart");
    const note = ins("notes", { contact_id: ana, body_md: `Lunch with [@Benjamin Hart](mention://contact/${ben}) and [#Gone](mention://group/777).`, counts_for_touch: 1, created_at: now, updated_at: now });
    // A group that does not exist is ignored rather than failing the foreign key.
    expect(() => sync.syncNoteMentions(note, one<{ body_md: string }>("SELECT body_md FROM notes WHERE id = ?", note).body_md)).not.toThrow();
    expect(rows("SELECT contact_id, group_id FROM note_mentions WHERE note_id = ?", note)).toEqual([{ contact_id: ben, group_id: null }]);

    await expect(actions.deleteContactAction(ben, "Benjamin Hart")).rejects.toThrow(/REDIRECT/);
    expect(one<{ body_md: string }>("SELECT body_md FROM notes WHERE id = ?", note).body_md).toBe("Lunch with @Benjamin Hart and [#Gone](mention://group/777).");
    expect(rows("SELECT * FROM note_mentions WHERE note_id = ?", note)).toEqual([]);
    // The freed id goes to a stranger, who inherits nothing.
    const stranger = ins("contacts", { id: ben, first_name: "Zed", display_name: "Zed Other", created_at: now, updated_at: now });
    expect(stranger).toBe(ben);
    sync.syncNoteMentions(note, one<{ body_md: string }>("SELECT body_md FROM notes WHERE id = ?", note).body_md);
    expect(rows("SELECT * FROM note_mentions WHERE note_id = ?", note)).toEqual([]);
  });

  it("a merge points the mention at the contact that survives", async () => {
    const { mergeContacts } = await import("@/lib/dedupe/merge");
    const sync = await import("@/server/note-sync");
    const now = Date.now();
    const ana = contact("Ana Silva");
    const ben = contact("Ben Hart");
    const benjamin = contact("Benjamin Hart");
    const note = ins("notes", { contact_id: ana, body_md: `Intro from [@Benjamin Hart](mention://contact/${benjamin}).`, counts_for_touch: 0, created_at: now, updated_at: now });
    sync.syncNoteMentions(note, `Intro from [@Benjamin Hart](mention://contact/${benjamin}).`);
    mergeContacts(rawDb, { winnerId: ben, loserId: benjamin });
    const body = one<{ body_md: string }>("SELECT body_md FROM notes WHERE id = ?", note).body_md;
    expect(body).toBe(`Intro from [@Benjamin Hart](mention://contact/${ben}).`);
    expect(() => sync.syncNoteMentions(note, body)).not.toThrow();
    expect(rows("SELECT contact_id FROM note_mentions WHERE note_id = ?", note)).toEqual([{ contact_id: ben }]);
  });
});

describe("P2 — a meeting's attendee who is gone", () => {
  it("is cleared on delete and carried over on merge, and a stale id never fails the sync", async () => {
    const calendar = await import("@/server/sync/calendar");
    const actions = await import("@/server/contacts");
    const { mergeContacts } = await import("@/lib/dedupe/merge");
    const now = Date.now();
    const account = ins("integration_accounts", { provider: "google", account_email: "me@example.com", scopes: "calendar", status: "active", created_at: 0, updated_at: 0 });
    const xavier = contact("Xavier Out");
    const ben = contact("Ben Hart");
    const benjamin = contact("Benjamin Hart");
    const attendees = (list: unknown[]) => JSON.stringify(list);
    const coffee = ins("calendar_events", { account_id: account, event_key: "coffee", summary: "Coffee", starts_at: now - 3 * DAY, ends_at: now - 3 * DAY + HOUR, all_day: 0, status: "confirmed", my_response: "accepted", attendees: attendees([{ email: "x@example.com", name: "Xavier", contactId: xavier }, { email: "other@example.com", name: "Other", contactId: null }]), updated_at: 0 });
    const lunch = ins("calendar_events", { account_id: account, event_key: "lunch", summary: "Lunch", starts_at: now - 2 * DAY, ends_at: now - 2 * DAY + HOUR, all_day: 0, status: "confirmed", my_response: "accepted", attendees: attendees([{ email: "b@example.com", name: "Benjamin", contactId: benjamin }]), updated_at: 0 });
    const stored = (id: number) => (JSON.parse(one<{ attendees: string }>("SELECT attendees FROM calendar_events WHERE id = ?", id).attendees) as { contactId: number | null }[]).map((a) => a.contactId);

    await expect(actions.deleteContactAction(xavier, "Xavier Out")).rejects.toThrow(/REDIRECT/);
    expect(stored(coffee)).toEqual([null, null]);
    mergeContacts(rawDb, { winnerId: ben, loserId: benjamin });
    expect(stored(lunch)).toEqual([ben]);

    // An event still naming an id that no longer exists (from before this fix):
    rawDb.prepare("UPDATE calendar_events SET attendees = ? WHERE id = ?").run(attendees([{ email: "ghost@example.com", name: "Ghost", contactId: 987654 }]), coffee);
    // Saving any contact reconciles meetings; it must not fail on the ghost.
    expect(() => calendar.relinkAttendeeEmails(new Set(["other-person@example.com"]), ben, now)).not.toThrow();
    expect(() => calendar.repointAttendeeContact(987654, null, now)).not.toThrow();
    expect(stored(coffee)).toEqual([null]);
  });
});

describe("P11 — deleting a group whose sub-group shares a top-level name", () => {
  it("succeeds, renaming the sub-group instead of failing", async () => {
    const actions = await import("@/server/groups");
    const friends = ins("groups", { name: "Friends", created_at: 1 });
    const work = ins("groups", { name: "Work", created_at: 2 });
    const nested = ins("groups", { name: "Friends", parent_id: work, created_at: 3 });
    const plain = ins("groups", { name: "Team", parent_id: work, created_at: 4 });
    await actions.deleteGroupAction(work);
    expect(rows("SELECT id, name, parent_id FROM groups ORDER BY id")).toEqual([
      { id: friends, name: "Friends", parent_id: null },
      { id: nested, name: "Friends (from Work)", parent_id: null },
      { id: plain, name: "Team", parent_id: null },
    ]);
  });
});

describe("P13 / T20 — dates that cannot be right", () => {
  it("P13: nothing is logged in the future", async () => {
    const core = await import("@/server/interaction-core");
    const ana = contact("Ana Silva", { cadence_days: 30 });
    const res = core.recordInteraction({ contactId: ana, kind: "manual", occurredAt: Date.now() + 365 * DAY, title: "Coffee", source: "user" } as never);
    expect(res).toMatchObject({ ok: false, error: expect.stringMatching(/in the future/) });
    expect(rows("SELECT id FROM interactions")).toEqual([]);
    // A clock a few minutes ahead is not a mistake.
    expect(core.recordInteraction({ contactId: ana, kind: "manual", occurredAt: Date.now() + 60_000, title: "Coffee", source: "user" } as never)).toMatchObject({ ok: true });
  });

  it("T20: a reminder or a snooze cannot be set to a moment outside the calendar", async () => {
    const actions = await import("@/server/reminders");
    const cadence = await import("@/server/cadence");
    const fd = (p: Record<string, unknown>) => form(p);
    expect(await actions.createReminderAction({}, fd({ title: "x", dueAt: 8.9e15, rrule: "", contactId: null }))).toMatchObject({ error: expect.any(String) });
    expect(rows("SELECT id FROM reminders")).toEqual([]);
    const ok = await actions.createReminderAction({}, fd({ title: "Real", dueAt: Date.now() + DAY, rrule: "", contactId: null }));
    expect(ok.error).toBeUndefined();
    const [reminder] = rows<{ id: number }>("SELECT id FROM reminders");
    await actions.snoozeReminderAction(reminder.id, 1e300);
    await actions.snoozeReminderAction(reminder.id, Date.now() + 100 * 365 * DAY);
    expect(one<{ snoozed_until: number | null }>("SELECT snoozed_until FROM reminders WHERE id = ?", reminder.id).snoozed_until).toBeNull();
    const ana = contact("Ana Silva", { cadence_days: 30 });
    expect(await cadence.snoozeContactAction(ana, { untilMs: 1e300 })).toMatchObject({ error: expect.any(String) });
    expect(await cadence.snoozeContactAction(ana, { untilMs: Date.now() + 100 * 365 * DAY })).toMatchObject({ error: expect.any(String) });
    // Edited while its contact was deleted elsewhere: an error, not a crash.
    expect(await actions.updateReminderAction(reminder.id, fd({ title: "Real", dueAt: Date.now() + DAY, rrule: "", contactId: 999_999 }))).toMatchObject({ error: expect.stringMatching(/no longer exists/) });
  });
});

describe("P18 / I12 — things that went stale", () => {
  it("I12: accepting a name from an import renames the contact everywhere", async () => {
    const engine = await import("@/server/import-engine");
    const ana = contact("Ana Silva");
    rawDb.prepare("UPDATE contacts SET last_name = 'Silva-Costa' WHERE id = ?").run(ana);
    engine.syncDisplayName(ana);
    expect(one<{ display_name: string }>("SELECT display_name FROM contacts WHERE id = ?", ana).display_name).toBe("Ana Silva-Costa");
    const search = await import("@/server/search");
    expect(search.searchContacts("Costa").map((h) => h.id)).toContain(ana);
  });
});

// ---------- export and restore ----------

describe("I6 — an export that is downloading", () => {
  it("does not stop the app from saving, and is one moment in time", async () => {
    const client = await import("@/db/client");
    const build = await import("@/lib/export/build");
    for (let i = 0; i < 5; i++) contact(`Person ${i}`);
    const snapshot = client.openReadSnapshot();
    try {
      const chunks = build.tableJsonChunks(snapshot.db, "contacts");
      chunks.next(); // "["
      chunks.next(); // the first row: a cursor is now open
      // On the app's own connection this threw "This database connection is busy executing a query".
      expect(() => contact("Added during the download")).not.toThrow();
      const rest = [...chunks].join("");
      expect(rest).not.toContain("Added during the download");
      expect(rest).toContain("Person 4");
    } finally {
      snapshot.close();
    }
    expect(one<{ n: number }>("SELECT count(*) AS n FROM contacts").n).toBe(6);
  });
});

describe("I17 — an export can be put back", () => {
  it("into an empty Rolo only, keeping that Rolo's own password, and says why not otherwise", async () => {
    const build = await import("@/lib/export/build");
    const ana = contact("Ana Silva");
    ins("contact_emails", { contact_id: ana, email: "ana@example.com", email_normalized: "ana@example.com", priority: 0, source: "user", created_at: 1 });
    setting("timezone", "Europe/London");
    setting("auth.password_hash", "the-old-instance");
    const files = build.listExportTables(rawDb).map((table) => ({ table, json: [...build.tableJsonChunks(rawDb, table)].join("") }));
    // The export never carries the password.
    expect(files.find((f) => f.table === "settings")!.json).not.toContain("the-old-instance");

    // Into a Rolo that already has people: refused, in words.
    expect(build.planRestore(rawDb, files)).toEqual({
      ok: false,
      reason: expect.stringMatching(/already has data \(contact_emails, contacts.*fresh data folder/),
    });
    // From a newer version: refused.
    expect(build.planRestore(rawDb, [{ table: "contacts", json: '[{"id":1,"hologram":"x"}]' }])).toEqual({
      ok: false,
      reason: expect.stringMatching(/newer version of Rolo/),
    });
    expect(build.planRestore(rawDb, [{ table: "contacts", json: "{oops" }]).ok).toBe(false);

    // Into an empty one that has chosen its own password already.
    rawDb.pragma("foreign_keys = OFF");
    for (const t of build.listExportTables(rawDb)) rawDb.prepare(`DELETE FROM "${t}"`).run();
    rawDb.pragma("foreign_keys = ON");
    setting("auth.password_hash", "the-new-instance");
    expect(build.planRestore(rawDb, files).ok).toBe(true);
    for (const f of files) build.restoreTableJson(rawDb, f.table, f.json, { keepExisting: build.INSTANCE_TABLES.has(f.table) });
    expect(rows("SELECT display_name FROM contacts")).toEqual([{ display_name: "Ana Silva" }]);
    expect(rows("SELECT email FROM contact_emails")).toEqual([{ email: "ana@example.com" }]);
    expect(one<{ value: string }>("SELECT value FROM settings WHERE key = 'timezone'").value).toBe(JSON.stringify("Europe/London"));
    expect(one<{ value: string }>("SELECT value FROM settings WHERE key = 'auth.password_hash'").value).toContain("the-new-instance");
  });
});
