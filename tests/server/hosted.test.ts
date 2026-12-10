import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// SPEC §19: a copy of Rolo run for someone else. Everything is switched
// by the environment and off unless asked for.

vi.mock("@/lib/auth", () => ({ requireAuth: async () => ({ ok: true }), isAuthenticated: async () => true }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let dataDir: string;
let rawDb: import("better-sqlite3").Database;
const setting = (key: string, value: unknown) =>
  rawDb.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
const HOSTED_VARS = ["ROLO_HOSTED", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-hosted-"));
  process.env.ROLO_DATA_DIR = dataDir;
  const client = await import("@/db/client");
  rawDb = client.rawDb;
  migrate(client.db, { migrationsFolder: path.join(__dirname, "../../src/db/migrations") });
});

afterEach(() => {
  for (const name of HOSTED_VARS) delete process.env[name];
  rawDb.prepare("DELETE FROM settings").run();
});

afterAll(() => {
  rawDb?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("a copy started without the variables", () => {
  it("is exactly what it was: nothing hosted, the client comes from Settings", async () => {
    const hosted = await import("@/lib/hosted");
    const accounts = await import("@/server/sync/accounts");
    const integrations = await import("@/server/integrations");
    expect(hosted.isHosted()).toBe(false);
    expect(hosted.operatorGoogleCreds()).toBeNull();
    expect(accounts.googleClientCreds()).toBeNull();
    const before = await integrations.readIntegrations();
    expect(before).toMatchObject({ hosted: false, google: { credsConfigured: false, credsFromOperator: false } });
    expect(before.extensionToken).not.toBe("");
    setting("google.client_id", "from-settings");
    setting("google.client_secret", "typed-secret");
    expect(accounts.googleClientCreds()).toEqual({ clientId: "from-settings", clientSecret: "typed-secret" });
  });
});

describe("a copy run for someone else", () => {
  it("connects Google with the operator's client and nothing for the user to set up", async () => {
    const accounts = await import("@/server/sync/accounts");
    const integrations = await import("@/server/integrations");
    process.env.ROLO_HOSTED = "1";
    process.env.GOOGLE_CLIENT_ID = " operator-id ";
    process.env.GOOGLE_CLIENT_SECRET = "operator-secret";
    // Whatever was once typed into Settings is not consulted.
    setting("google.client_id", "from-settings");
    setting("google.client_secret", "typed-secret");
    expect(accounts.googleClientCreds()).toEqual({ clientId: "operator-id", clientSecret: "operator-secret" });
    const status = await integrations.readIntegrations();
    expect(status).toMatchObject({ hosted: true, google: { credsConfigured: true, credsFromOperator: true } });
  });

  it("makes no extension token and never asks the public map service anything", async () => {
    const integrations = await import("@/server/integrations");
    const geocode = await import("@/server/sync/geocode");
    setting("geocode.enabled", true);
    expect(geocode.geocodeEnabled()).toBe(true);
    process.env.ROLO_HOSTED = "true";
    expect(geocode.geocodeEnabled()).toBe(false);
    expect(await geocode.runGeocode(Date.now())).toEqual({ looked: 0, placed: 0, contactsPlaced: 0, remaining: 0 });
    expect((await integrations.readIntegrations()).extensionToken).toBe("");
    expect(rawDb.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE '%extension%'").get()).toEqual({ n: 0 });
  });

  it("half a client is no client; odd values of the switch are off", async () => {
    const hosted = await import("@/lib/hosted");
    expect(hosted.operatorGoogleCreds({ GOOGLE_CLIENT_ID: "id" })).toBeNull();
    expect(hosted.operatorGoogleCreds({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "  " })).toBeNull();
    for (const on of ["1", "true", "YES", " on "]) expect(hosted.isHosted({ ROLO_HOSTED: on })).toBe(true);
    for (const off of ["", "0", "false", "no", "maybe"]) expect(hosted.isHosted({ ROLO_HOSTED: off })).toBe(false);
  });
});

describe("the link to the sign-up page", () => {
  it("is shown only for a proper https address", async () => {
    const { signupUrl } = await import("@/lib/hosted");
    expect(signupUrl({})).toBeNull();
    expect(signupUrl({ ROLO_SIGNUP_URL: " https://join.rolo.example " })).toBe("https://join.rolo.example/");
    for (const bad of ["http://join.rolo.example", "javascript:alert(1)", "join.rolo.example", "https://user:pw@join.rolo.example", "   "]) {
      expect(signupUrl({ ROLO_SIGNUP_URL: bad }), bad).toBeNull();
    }
  });
});

describe("the health address", () => {
  it("says the copy can serve, with nothing about its user; and says so when the database could not be brought up to date", async () => {
    const { GET } = await import("@/app/api/health/route");
    const { recordBoot } = await import("@/lib/boot-state");
    rawDb.prepare("INSERT INTO contacts (first_name, display_name, created_at, updated_at) VALUES ('Ana', 'Ana Silva', 1, 1)").run();

    recordBoot({ migrated: true, failed: false });
    const ok = GET();
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toEqual({ ok: true, migrations: "applied", database: true });
    expect(JSON.stringify(body)).not.toMatch(/Ana|contact|\d{3,}/);

    // A migration that failed at start used to be one line in a log.
    recordBoot({ migrated: false, failed: true });
    const broken = GET();
    expect(broken.status).toBe(503);
    expect(await broken.json()).toEqual({ ok: false, migrations: "failed", database: true });
    recordBoot({ migrated: true, failed: false });
    rawDb.prepare("DELETE FROM contacts").run();
  });
});
