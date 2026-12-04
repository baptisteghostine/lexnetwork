import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Pre-launch audit (PLAN.md, Y10 Y11 Y18): background jobs where one bad
// item, or a provider saying "too fast", stopped everything behind it —
// or was reported as a success.

type Answer = { ok: true; text: string; callId: number } | { ok: false; error: string; callId: number }; // callId left out: no ai_calls row to point at
const model = { answers: [] as Answer[], fallback: null as Answer | null, calls: [] as string[] };
vi.mock("@/server/ai-client", () => ({
  aiEnabled: () => true,
  aiConfig: () => ({ provider: "groq", model: "test-model", apiKey: "k" }),
  callAi: async (opts: { feature: string; prompt: string }) => {
    model.calls.push(opts.feature);
    return model.answers.shift() ?? model.fallback ?? { ok: true, text: '{"suggestions":[]}', callId: undefined as never };
  },
}));

const places = { replies: new Map<string, Response>(), asked: [] as string[] };
vi.mock("@/lib/net/fetch", () => ({
  outboundFetch: async (url: string) => {
    const q = new URL(url).searchParams.get("q") ?? "";
    places.asked.push(q);
    return places.replies.get(q)?.clone() ?? new Response("[]", { status: 200 });
  },
}));
vi.mock("@/lib/geo/geocode", async (original) => ({ ...(await original<typeof import("@/lib/geo/geocode")>()), GEOCODE_DELAY_MS: 0 }));

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const RATE_LIMITED: Answer = { ok: false, error: "Groq rate limit hit (free tier): Rate limit reached for requests per minute", callId: undefined as never };
let dataDir: string;
let rawDb: import("better-sqlite3").Database;

function person(name: string, extra: Record<string, unknown> = {}): number {
  const row = { first_name: name, display_name: name, title: "Engineer", company: "Acme", created_at: 1, updated_at: 1, ...extra };
  const keys = Object.keys(row);
  return Number(rawDb.prepare(`INSERT INTO contacts (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row)).lastInsertRowid);
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-audit-ai-"));
  process.env.ROLO_DATA_DIR = dataDir;
  const client = await import("@/db/client");
  rawDb = client.rawDb;
  migrate(client.db, { migrationsFolder: path.join(__dirname, "../../src/db/migrations") });
});

beforeEach(() => {
  for (const t of ["contacts", "settings", "ai_suggestions", "ai_annotations", "notes"]) rawDb.prepare(`DELETE FROM ${t}`).run();
  Object.assign(model, { answers: [], fallback: null, calls: [] });
  places.replies.clear();
  places.asked = [];
});

afterAll(() => {
  rawDb?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("Y10 — tagging everyone on a rate-limited plan", () => {
  it("waits out a refusal and carries on", async () => {
    const { runAiBatchTag } = await import("@/server/ai-batch");
    const ids = Array.from({ length: 45 }, (_, i) => person(`P${i}`));
    model.answers = [RATE_LIMITED, RATE_LIMITED];
    const waits: number[] = [];
    const stats = await runAiBatchTag(JSON.stringify({ contactIds: ids }), { sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([20_000, 60_000]);
    expect(stats).toMatchObject({ contactsProcessed: 45, batchErrors: 0 });
  });

  it("stops when the provider keeps refusing, and says how far it got instead of reporting success", async () => {
    const { runAiBatchTag } = await import("@/server/ai-batch");
    const ids = Array.from({ length: 45 }, (_, i) => person(`P${i}`));
    // The first batch goes through; then the door stays shut.
    model.answers = [{ ok: true, text: JSON.stringify({ suggestions: [{ contactId: ids[0], tagName: "engineer", isNewTag: true, confidence: 0.9, rationale: "title" }] }), callId: undefined as never }];
    model.fallback = RATE_LIMITED;
    const waits: number[] = [];
    await expect(runAiBatchTag(JSON.stringify({ contactIds: ids }), { sleep: async (ms) => void waits.push(ms) })).rejects.toThrow(
      /got through 8 of 45 people \(1 suggestions are waiting for review\); 37 were not done because the AI provider kept refusing.*Run it again later/
    );
    // One batch, then one refused batch tried four times — and not a call more.
    expect(model.calls).toHaveLength(5);
    expect(waits).toEqual([20_000, 60_000, 120_000]);
    expect((rawDb.prepare("SELECT count(*) AS n FROM ai_suggestions").get() as { n: number }).n).toBe(1);
  });
});

describe("Y11 — a profile card that cannot be written", () => {
  it("is left alone for a while, so the people behind it get theirs", async () => {
    const enrich = await import("@/server/ai-enrich");
    const now = Date.now();
    const stuck = person("Stuck", { starred: 1, updated_at: now - DAY });
    const fine = person("Fine", { updated_at: now - DAY });
    const card = JSON.stringify({
      summary: "An engineer at Acme, known through work and seen a few times a year.",
      facts: [],
      relationship: { strength: 3, why: "Colleague" },
      openQuestions: [],
    });
    // Starred goes first; the model declines it; the next one works.
    model.answers = [{ ok: false, error: "The model declined this request.", callId: undefined as never }];
    model.fallback = { ok: true, text: card, callId: undefined as never };
    expect(enrich.staleContactIds(now)).toEqual([stuck, fine]);
    const first = await enrich.runEnrichJob(now);
    expect(first.errors).toBe(1);
    // Before: "Stuck" was first in every later run, for ever.
    expect(enrich.staleContactIds(now + HOUR)).not.toContain(stuck);
    expect(enrich.staleContactIds(now + 7 * HOUR)).toContain(stuck); // tried again after six hours
    // New information about them is a reason to try at once.
    rawDb.prepare("INSERT INTO notes (contact_id, body_md, counts_for_touch, created_at, updated_at) VALUES (?, 'New note', 0, ?, ?)").run(stuck, now + HOUR, now + HOUR);
    expect(enrich.staleContactIds(now + 2 * HOUR)).toContain(stuck);
  });

  it("backs off for longer each time, up to a week", async () => {
    const { inBackoff } = await import("@/server/ai-enrich");
    const at = 1_000_000_000_000;
    const failed = (count: number) => ({ count, at, newest: at });
    expect(inBackoff(undefined, at, at)).toBe(false);
    expect(inBackoff(failed(1), at, at + 5 * HOUR)).toBe(true);
    expect(inBackoff(failed(1), at, at + 7 * HOUR)).toBe(false);
    expect(inBackoff(failed(2), at, at + 20 * HOUR)).toBe(true);
    expect(inBackoff(failed(9), at, at + 6 * DAY)).toBe(true);
    expect(inBackoff(failed(9), at, at + 8 * DAY)).toBe(false);
    expect(inBackoff(failed(9), at + 1, at + HOUR)).toBe(false); // their data changed
  });

  it("a provider saying 'too fast' ends the run and is held against nobody", async () => {
    const enrich = await import("@/server/ai-enrich");
    const now = Date.now();
    const a = person("A", { updated_at: now - DAY });
    const b = person("B", { updated_at: now - 2 * DAY });
    model.fallback = RATE_LIMITED;
    const stats = await enrich.runEnrichJob(now);
    expect(stats.errors).toBe(1);
    expect(model.calls).toHaveLength(1); // did not go on to ask about B
    expect(enrich.staleContactIds(now + 60_000).sort()).toEqual([a, b].sort());
  });
});

describe("Y18 — a location the map service will not read", () => {
  it("is marked as tried and the rest of the queue is placed", async () => {
    const { runGeocode } = await import("@/server/sync/geocode");
    rawDb.prepare("INSERT INTO settings (key, value) VALUES ('geocode.enabled', 'true')").run();
    const odd = person("Odd", { location: "🌍🌍🌍 somewhere ???" });
    const paris = person("Paris", { location: "Paris, France" });
    places.replies.set("🌍🌍🌍 somewhere ???", new Response("Bad Request", { status: 400 }));
    places.replies.set("Paris, France", new Response(JSON.stringify([{ lat: "48.8566", lon: "2.3522" }]), { status: 200 }));
    const result = await runGeocode(Date.now());
    // Before: the 400 threw; the same string was first again on every run and Paris was never reached.
    expect(result).toMatchObject({ looked: 2, placed: 1, contactsPlaced: 1 });
    const row = (id: number) => rawDb.prepare("SELECT location_lat AS lat, geocode_attempted_at IS NOT NULL AS tried FROM contacts WHERE id = ?").get(id);
    expect(row(odd)).toEqual({ lat: null, tried: 1 });
    expect(row(paris)).toEqual({ lat: 48.8566, tried: 1 });
    // Trouble at their end is still an error, and marks nobody.
    const berlin = person("Berlin", { location: "Berlin" });
    places.replies.set("Berlin", new Response("oops", { status: 503 }));
    await expect(runGeocode(Date.now())).rejects.toThrow(/HTTP 503/);
    expect(row(berlin)).toEqual({ lat: null, tried: 0 });
  });
});
