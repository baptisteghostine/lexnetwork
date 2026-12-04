import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Pre-launch audit (PLAN.md, Y1 Y5 Y9 Y12): what happens to a Google
// connection when its sign-in runs out — the most ordinary event in the
// life of an account, and the one that used to cost a full re-read.

vi.mock("@/lib/auth", () => ({ requireAuth: async () => ({ ok: true }), isAuthenticated: async () => true }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/sync/oauth-state", () => ({ verifyOauthState: () => true, issueOauthState: () => "state" }));
vi.mock("@/jobs/scheduler", () => ({ ensureSyncJobs: () => {} }));

// Google, as far as these tests need it.
const google = {
  mailbox: "owner@example.com",
  grantsRefreshToken: true as boolean,
  scopes: "https://www.googleapis.com/auth/gmail.metadata https://www.googleapis.com/auth/calendar.readonly",
  refreshWorks: true as boolean,
  accepted: new Set<string>(),
  calls: [] as { url: string; auth: string | null }[],
  minted: 0,
};
vi.mock("@/lib/net/fetch", () => ({
  outboundFetch: async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization");
    google.calls.push({ url, auth });
    if (url.includes("oauth2.googleapis.com/token")) {
      const body = String(init?.body ?? "");
      if (body.includes("grant_type=refresh_token")) {
        if (!google.refreshWorks) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
        const token = `fresh-${++google.minted}`;
        google.accepted.add(token);
        return new Response(JSON.stringify({ access_token: token, expires_in: 3600 }), { status: 200 });
      }
      const token = `connect-${++google.minted}`;
      google.accepted.add(token);
      return new Response(
        JSON.stringify({ access_token: token, expires_in: 3600, scope: google.scopes, ...(google.grantsRefreshToken ? { refresh_token: `refresh-${google.minted}` } : {}) }),
        { status: 200 }
      );
    }
    if (!auth || !google.accepted.has(auth.replace("Bearer ", ""))) return new Response("expired", { status: 401 });
    if (url.endsWith("/profile")) return new Response(JSON.stringify({ emailAddress: google.mailbox }), { status: 200 });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  },
}));

let dataDir: string;
let rawDb: import("better-sqlite3").Database;
const account = () =>
  rawDb.prepare("SELECT * FROM integration_accounts WHERE provider = 'google'").get() as
    | { id: number; account_email: string; refresh_token: string | null; calendar_sync_token: string | null; gmail_history_id: string | null; my_addresses: string | null; status: string; last_error: string | null }
    | undefined;
const connect = async () => {
  const { GET } = await import("@/app/api/google/callback/route");
  const res = await GET(new NextRequest("https://rolo.test/api/google/callback?code=abc&state=s"));
  return new URL(res.headers.get("location")!).search;
};

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-audit-sync-"));
  process.env.ROLO_DATA_DIR = dataDir;
  const client = await import("@/db/client");
  rawDb = client.rawDb;
  migrate(client.db, { migrationsFolder: path.join(__dirname, "../../src/db/migrations") });
});

beforeEach(() => {
  for (const t of ["integration_accounts", "settings", "calendar_events"]) rawDb.prepare(`DELETE FROM ${t}`).run();
  const set = rawDb.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
  set.run("google.client_id", JSON.stringify("client"));
  set.run("google.client_secret", JSON.stringify("secret"));
  Object.assign(google, { mailbox: "owner@example.com", grantsRefreshToken: true, refreshWorks: true, calls: [], scopes: "https://www.googleapis.com/auth/gmail.metadata https://www.googleapis.com/auth/calendar.readonly" });
  google.accepted.clear();
});

afterAll(() => {
  rawDb?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("Y1 / Y5 — reconnecting Google", () => {
  it("to the same mailbox keeps the place the sync had reached, the owner's other addresses and the calendar", async () => {
    expect(await connect()).toContain("connected=google");
    const first = account()!;
    // Some life happens: the sync advances, the owner lists a second address, an event is stored.
    rawDb
      .prepare("UPDATE integration_accounts SET gmail_history_id = '777', calendar_sync_token = 'cal-token', gmail_backfill_done = 1, my_addresses = ?, status = 'revoked', last_error = 'expired' WHERE id = ?")
      .run(JSON.stringify(["owner@example.com", "me@school.example"]), first.id);
    rawDb
      .prepare("INSERT INTO calendar_events (account_id, event_key, summary, starts_at, all_day, status, updated_at) VALUES (?, 'e1', 'Coffee', 1, 0, 'confirmed', 1)")
      .run(first.id);

    // Google does not always send a new long-lived token on a second consent.
    google.grantsRefreshToken = false;
    expect(await connect()).toContain("connected=google");
    const again = account()!;
    expect(again).toMatchObject({
      id: first.id,
      gmail_history_id: "777",
      calendar_sync_token: "cal-token",
      status: "active",
      last_error: null,
    });
    // Before: the list was reset to the mailbox alone, and the refresh token was wiped.
    expect(JSON.parse(again.my_addresses!)).toEqual(["owner@example.com", "me@school.example"]);
    expect(again.refresh_token).toBe(first.refresh_token);
    expect((rawDb.prepare("SELECT count(*) AS n FROM calendar_events").get() as { n: number }).n).toBe(1);
  });

  it("to a different mailbox starts clean: the old one's place marks mean nothing in it", async () => {
    await connect();
    const first = account()!;
    rawDb
      .prepare("UPDATE integration_accounts SET gmail_history_id = '777', calendar_sync_token = 'cal-token', my_addresses = ? WHERE id = ?")
      .run(JSON.stringify(["owner@example.com", "me@school.example"]), first.id);
    rawDb
      .prepare("INSERT INTO calendar_events (account_id, event_key, summary, starts_at, all_day, status, updated_at) VALUES (?, 'e1', 'Coffee', 1, 0, 'confirmed', 1)")
      .run(first.id);

    google.mailbox = "Other.Person@example.com";
    await connect();
    const other = account()!;
    // Before: the new mailbox was read from the old mailbox's history id.
    expect(other).toMatchObject({ account_email: "Other.Person@example.com", gmail_history_id: null, calendar_sync_token: null });
    expect(JSON.parse(other.my_addresses!)).toEqual(["Other.Person@example.com"]);
    expect((rawDb.prepare("SELECT count(*) AS n FROM calendar_events").get() as { n: number }).n).toBe(0);
  });

  it("Y14: a consent with a permission left unticked is refused there and then, with nothing stored", async () => {
    google.scopes = "https://www.googleapis.com/auth/gmail.metadata";
    expect(await connect()).toContain("connect_error=missing-permission-calendar");
    expect(account()).toBeUndefined();
  });
});

describe("Y9 — a sign-in that runs out in the middle of a sync", () => {
  it("is renewed once and the run carries on, instead of the account being marked for reconnecting", async () => {
    await connect();
    const { googleFetch } = await import("@/server/sync/accounts");
    const stale = "the-token-the-run-started-with"; // Google no longer accepts it
    google.calls = [];
    const res = await googleFetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/1", stale);
    expect(res.status).toBe(200);
    expect(google.calls.map((c) => c.url.includes("/token"))).toEqual([false, true, false]);
    // The rest of the run uses the new token without asking again — even several requests at once.
    google.calls = [];
    const many = await Promise.all([1, 2, 3].map((n) => googleFetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${n}`, stale)));
    expect(many.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(google.calls.some((c) => c.url.includes("/token"))).toBe(false);
    expect(account()).toMatchObject({ status: "active", last_error: null });
  });

  it("says so when the sign-in is really gone", async () => {
    await connect();
    const { googleFetch } = await import("@/server/sync/accounts");
    google.refreshWorks = false;
    const res = await googleFetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/1", "another-dead-token");
    expect(res.status).toBe(401);
    expect(account()).toMatchObject({ status: "revoked" });
    expect(account()!.last_error).toMatch(/reconnect/i);
  });
});

describe("Y12 — words a model wrote", () => {
  it("are stored as words: no image, no mention of anyone", async () => {
    const { plainMentions } = await import("@/lib/notes/mentions");
    const { sanitizeAgentMarkdown } = await import("@/lib/agent/writes");
    const fromModel = "Agreed next steps.\n\n![x](https://evil.example/pixel.png)\n\nCc [@The Boss](mention://contact/7) and [#Investors]( mention://group/2 ).";
    const stored = plainMentions(sanitizeAgentMarkdown(fromModel));
    expect(stored).toBe("Agreed next steps.\n\n[x](https://evil.example/pixel.png)\n\nCc @The Boss and #Investors.");
    expect(stored).not.toMatch(/!\[|mention:\/\//);
  });
});
