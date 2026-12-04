import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Pre-launch audit, T17: the brief for the earliest meeting failing to
// send (a mail server refusing one message) stopped the loop, and the
// same meeting was first in line again on every tick — nothing behind it
// was ever sent.

const sent: string[] = [];
vi.mock("@/lib/digest/send", () => ({
  getSmtpSettings: () => ({ host: "h", port: 1, secure: false, user: "", pass: "", from: "a", to: "b" }),
  sendEmail: async (mail: { subject: string }) => {
    if (mail.subject.includes("Refused")) throw new Error("550 message refused");
    sent.push(mail.subject);
  },
}));

const HOUR = 60 * 60 * 1000;
let dataDir: string;
let rawDb: import("better-sqlite3").Database;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-prep-"));
  process.env.ROLO_DATA_DIR = dataDir;
  const client = await import("@/db/client");
  rawDb = client.rawDb;
  migrate(client.db, { migrationsFolder: path.join(__dirname, "../../src/db/migrations") });
});

afterAll(() => {
  rawDb?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("T17 — one meeting brief that cannot be sent", () => {
  it("does not hold back the briefs for the meetings after it, and the job still reports the failure", async () => {
    const now = Date.now();
    const account = Number(
      rawDb
        .prepare("INSERT INTO integration_accounts (provider, account_email, scopes, status, created_at, updated_at) VALUES ('google', 'me@example.com', 'calendar', 'active', 0, 0)")
        .run().lastInsertRowid
    );
    const person = (name: string) =>
      Number(rawDb.prepare("INSERT INTO contacts (first_name, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)").run(name, name, now, now).lastInsertRowid);
    const meeting = (key: string, summary: string, inHours: number, contactId: number) =>
      rawDb
        .prepare(
          `INSERT INTO calendar_events (event_key, account_id, summary, starts_at, ends_at, all_day, status, my_response, attendees, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, 'confirmed', 'accepted', ?, ?)`
        )
        .run(key, account, summary, now + inHours * HOUR / 4, now + inHours * HOUR / 4 + HOUR, JSON.stringify([{ email: `${key}@example.com`, name: key, contactId }]), now);
    meeting("first", "Refused by the mail server", 1, person("Ana"));
    meeting("second", "Coffee with Ben", 2, person("Ben"));
    meeting("third", "Call with Carla", 3, person("Carla"));

    const { runMeetingPrep } = await import("@/jobs/meeting-prep");
    await expect(runMeetingPrep(now)).rejects.toThrow(/1 meeting brief could not be prepared or sent \(2 went through\): 550 message refused/);
    // Before: nothing was sent, on this tick or any later one.
    expect(sent).toHaveLength(2);
    expect(sent.join(" | ")).toMatch(/Ben/);
    expect(sent.join(" | ")).toMatch(/Carla/);
    const prepped = rawDb.prepare("SELECT event_key FROM calendar_events WHERE prepped_at IS NOT NULL ORDER BY starts_at").all();
    expect(prepped).toEqual([{ event_key: "second" }, { event_key: "third" }]);

    // The next tick tries only the one that failed.
    await expect(runMeetingPrep(now + 60_000)).rejects.toThrow(/1 meeting brief could not/);
    expect(sent).toHaveLength(2);
  });
});
