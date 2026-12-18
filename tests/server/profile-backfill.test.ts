import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Owner request 2026-12-18, against a real database: whole profiles read
// through the extension endpoint (SPEC §9d), career search over what they
// bring (§14), employers a headline was misread into (§9g), and the
// job-change pile kept to what is news (§5).

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", () => ({ requireAuth: async () => {} }));

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const TOKEN = "backfill-extension-token-0123456789";

let dataDir: string;
let rawDb: import("better-sqlite3").Database;
let enrich: typeof import("@/server/sync/linkedin-enrich");
let repair: typeof import("@/server/employer-repair");
let changes: typeof import("@/server/changes-core");
let tools: typeof import("@/server/agent/tools");
let firms: typeof import("@/server/firms-core");
let route: typeof import("@/app/api/linkedin/enrich/route");
let importer: typeof import("@/server/linkedin-import");
let voyager: typeof import("@/lib/linkedin/voyager");

function ins(table: string, row: Record<string, unknown>): number {
  const keys = Object.keys(row);
  return Number(rawDb.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...Object.values(row)).lastInsertRowid);
}
const rows = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => rawDb.prepare(sql).all(...p) as T[];
const one = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => rawDb.prepare(sql).get(...p) as T;

const nameOf = new Map<string, [string, string]>();

/** A contact as an extension sync would have left them: title and company cut from a headline. */
function person(name: string, slug: string, title: string | null, company: string | null, extra: Record<string, unknown> = {}, from: "headline" | "zip" | "user" = "headline"): number {
  const [first, ...rest] = name.split(" ");
  nameOf.set(slug, [first, rest.join(" ")]);
  const cid = ins("contacts", { first_name: first, last_name: rest.join(" ") || null, display_name: name, title, company, created_at: NOW - 100 * DAY, updated_at: NOW - 100 * DAY, ...extra });
  ins("contact_socials", { contact_id: cid, platform: "linkedin", url: `https://www.linkedin.com/in/${slug}`, source: "linkedin", created_at: NOW - 100 * DAY });
  const run = from === "user" ? null : ins("sync_runs", { kind: from === "headline" ? "linkedin_extension_sync" : "linkedin_import", status: "success", started_at: NOW - 100 * DAY });
  const source = from === "user" ? "user" : "linkedin";
  if (title) ins("contact_field_sources", { contact_id: cid, field: "title", source, sync_run_id: run, updated_at: NOW - 100 * DAY });
  if (company) {
    ins("contact_field_sources", { contact_id: cid, field: "company", source, sync_run_id: run, updated_at: NOW - 100 * DAY });
    if (from !== "user") {
      ins("work_history", { contact_id: cid, company, company_normalized: company.toLowerCase(), title, is_current: 1, source: "linkedin", created_at: NOW - 100 * DAY });
    }
  }
  return cid;
}

/** A whole-profile response for `slug`, in the newer shape. */
function profile(slug: string, opts: { roles?: { title: string; company: string; start: [number, number]; end?: [number, number]; description?: string }[]; about?: string; place?: string; school?: string } = {}): unknown {
  return {
    included: [
      {
        $type: "com.linkedin.voyager.dash.identity.profile.Profile",
        entityUrn: `urn:li:fsd_profile:${slug}`,
        publicIdentifier: slug,
        firstName: nameOf.get(slug)?.[0] ?? "Unknown",
        lastName: nameOf.get(slug)?.[1] ?? "Person",
        summary: opts.about ?? null,
        geoLocation: opts.place ? { "*geo": "urn:li:fsd_geo:1" } : null,
        "*profilePositionGroups": "urn:li:collectionResponse:p",
      },
      ...(opts.place ? [{ $type: "com.linkedin.voyager.dash.common.Geo", entityUrn: "urn:li:fsd_geo:1", defaultLocalizedName: opts.place }] : []),
      ...(opts.roles ?? []).map((r, i) => ({
        $type: "com.linkedin.voyager.dash.identity.profile.Position",
        entityUrn: `urn:li:fsd_profilePosition:(${slug},${i})`,
        title: r.title,
        companyName: r.company,
        description: r.description ?? null,
        dateRange: { start: { month: r.start[1], year: r.start[0] }, ...(r.end ? { end: { month: r.end[1], year: r.end[0] } } : {}) },
      })),
      ...(opts.school ? [{ $type: "com.linkedin.voyager.dash.identity.profile.Education", schoolName: opts.school, degreeName: "MSc", dateRange: { start: { year: 2020 }, end: { year: 2021 } } }] : []),
    ],
  };
}

const topCard = (slug: string, place: string): unknown => ({
  included: [
    { $type: "com.linkedin.voyager.dash.identity.profile.Profile", publicIdentifier: slug, firstName: nameOf.get(slug)?.[0] ?? "Unknown", lastName: nameOf.get(slug)?.[1] ?? "Person", geoLocation: { "*geo": "urn:li:fsd_geo:1" } },
    { $type: "com.linkedin.voyager.dash.common.Geo", entityUrn: "urn:li:fsd_geo:1", defaultLocalizedName: place },
  ],
});

async function post(body: unknown, token: string | null = TOKEN): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await route.POST(
    new NextRequest("http://localhost/api/linkedin/enrich", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

type SearchRow = { id: number; name: string; careerMatch?: { in: string[]; excerpt: string } };
function search(args: Record<string, unknown>): { total: number; contacts: SearchRow[] } {
  const res = tools.callAgentTool("search_contacts", args, { grantId: null, scopes: ["read"], now: NOW });
  expect(res.isError, res.text.slice(0, 300)).toBe(false);
  return JSON.parse(res.text) as { total: number; contacts: SearchRow[] };
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rolo-backfill-"));
  process.env.ROLO_DATA_DIR = dataDir;
  const client = await import("@/db/client");
  rawDb = client.rawDb;
  migrate(client.db, { migrationsFolder: path.join(__dirname, "../../src/db/migrations") });
  enrich = await import("@/server/sync/linkedin-enrich");
  repair = await import("@/server/employer-repair");
  changes = await import("@/server/changes-core");
  tools = await import("@/server/agent/tools");
  firms = await import("@/server/firms-core");
  route = await import("@/app/api/linkedin/enrich/route");
  importer = await import("@/server/linkedin-import");
  voyager = await import("@/lib/linkedin/voyager");
});

beforeEach(() => {
  for (const t of ["agent_calls", "contact_changes", "contacts", "groups", "firms", "settings", "sync_runs", "interactions"]) rawDb.prepare(`DELETE FROM ${t}`).run();
  ins("settings", { key: "timezone", value: JSON.stringify("Europe/London") });
  ins("settings", { key: "linkedin_extension.token", value: JSON.stringify(TOKEN) });
  ins("settings", { key: "linkedin_enrich.enabled", value: JSON.stringify(true) });
});

afterAll(() => {
  rawDb?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("whose profile is read first", () => {
  it("campaign people, then followed firms with plain titles, then followed firms, then everyone else", async () => {
    const plainAtTiered = person("Plain Tiered", "plain-tiered", "Investment Banking Analyst", "Lazard");
    person("Said Tiered", "said-tiered", "TMT M&A Analyst", "Lazard");
    person("Plain Elsewhere", "plain-elsewhere", "Analyst", "Acme");
    const inCampaign = person("In Campaign", "in-campaign", "Student", "Some School");
    person("Coworker Of Campaign", "coworker", "Associate", "Some School");
    expect(firms.setFirmTier({ company: "Lazard", tier: "Elite boutique", source: "user" }, NOW)).toMatchObject({ ok: true });
    const group = ins("groups", { name: "Tech M&A", created_at: NOW - DAY });
    ins("group_members", { group_id: group, contact_id: inCampaign, created_at: NOW });
    ins("settings", { key: "outreach.campaigns", value: JSON.stringify({ [group]: { goal: "g", briefMd: "", startedAt: NOW - DAY, createdAt: NOW - DAY, updatedAt: NOW - DAY, archivedAt: null, marker: 1, prev: null, groupCreatedAt: NOW - DAY } }) });

    const { data } = await post({ action: "next", v: 2, batchSize: 10 });
    expect((data.profiles as { publicIdentifier: string }[]).map((p) => p.publicIdentifier)).toEqual([
      "in-campaign",
      // Followed firms, plain titles first. A campaign reaches "Some School",
      // so the campaign member's colleague is followed like the tiered firm's people.
      "plain-tiered",
      "coworker",
      "said-tiered",
      "plain-elsewhere",
    ]);
    expect(data.career).toBe(true);
    expect((data.requests as { key: string; path: string }[]).every((r) => r.path.startsWith("/voyager/api/") && r.path.includes("{id}"))).toBe(true);
    expect(plainAtTiered).toBeGreaterThan(0);
  });

  it("serves an older extension places only, and never people who are due only for their career", async () => {
    const located = person("Has Place", "has-place", "Analyst", "Acme", { location: "London", location_checked_at: NOW - 30 * DAY });
    person("No Place", "no-place", "Analyst", "Acme");
    const v1 = await post({ action: "next", batchSize: 10 });
    expect((v1.data.profiles as { publicIdentifier: string }[]).map((p) => p.publicIdentifier)).toEqual(["no-place"]);
    expect(v1.data.requests).toBeUndefined();
    // …and a current one that found no working request asks the same way.
    const fallback = await post({ action: "next", v: 2, career: false, batchSize: 10 });
    expect((fallback.data.profiles as unknown[]).length).toBe(1);
    const v2 = await post({ action: "next", v: 2, batchSize: 10 });
    expect((v2.data.profiles as unknown[]).length).toBe(2);
    expect(located).toBeGreaterThan(0);
    // Someone asked about within the week whose career is still unread waits out the week.
    rawDb.prepare("UPDATE contacts SET location_checked_at = ? WHERE id = ?").run(Date.now() - DAY, located);
    expect(((await post({ action: "next", v: 2, batchSize: 10 })).data.profiles as unknown[]).length).toBe(1);
  });

  it("puts someone back in the queue when their employer changes after their profile was read", () => {
    const moved = person("Moved Since", "moved-since", "Analyst", "Acme", { location_checked_at: NOW - DAY, career_checked_at: NOW - 10 * DAY });
    person("Read Recently", "read-recently", "Analyst", "Acme", { location_checked_at: NOW - DAY, career_checked_at: NOW - 10 * DAY });
    expect(enrich.enrichCandidates(NOW)).toEqual([]);
    ins("contact_changes", { contact_id: moved, field: "company", old_value: "Acme", new_value: "Globex", source: "linkedin", detected_at: NOW - DAY });
    expect(enrich.enrichCandidates(NOW).map((c) => c.contactId)).toEqual([moved]);
    expect(enrich.enrichCandidates(NOW)[0].movedSinceRead).toBe(true);
  });

  it("counts a profile once against the day's budget, whichever stamp it left", async () => {
    ins("settings", { key: "linkedin_enrich.daily_cap", value: JSON.stringify(3) });
    for (let i = 0; i < 6; i++) person(`P ${i}`, `p-${i}`, "Analyst", "Acme");
    const first = await post({ action: "next", v: 2, batchSize: 10 });
    const batch = first.data.profiles as { publicIdentifier: string }[];
    expect(batch).toHaveLength(3);
    for (const p of batch) await post({ action: "profile", v: 2, publicIdentifier: p.publicIdentifier, payload: profile(p.publicIdentifier, { place: "London" }) });
    const second = await post({ action: "next", v: 2, batchSize: 10 });
    expect(second.data.profiles).toEqual([]);
    expect(second.data.queued).toBe(3);
    expect(second.data.remainingToday).toBe(0);
  });
});

describe("a whole profile", () => {
  const maya = () =>
    profile("maya", {
      place: "London, England, United Kingdom",
      about: "I cover software and internet.",
      school: "Imperial College London",
      roles: [
        { title: "Investment Banking Analyst", company: "Lazard", start: [2024, 7], description: "TMT M&A team. Sell-side mandates in software." },
        { title: "Summer Analyst", company: "Rothschild & Co", start: [2023, 6], end: [2023, 8] },
      ],
    });

  it("lands once: roles with their descriptions, the school, About and the place", async () => {
    const id = person("Maya Okafor", "maya", "Investment Banking Analyst", "Lazard");
    const res = await post({ action: "profile", v: 2, publicIdentifier: "Maya", payload: maya() });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ known: true, shape: "full", gained: true, read: { roles: 2, schools: 1, about: true, location: true } });
    expect(rows("SELECT company, title, start_date, end_date, is_current, description, source FROM work_history WHERE contact_id = ? ORDER BY is_current DESC", id)).toEqual([
      // The row the sync kept from the headline became the real role.
      { company: "Lazard", title: "Investment Banking Analyst", start_date: "2024-07", end_date: null, is_current: 1, description: "TMT M&A team. Sell-side mandates in software.", source: "linkedin_profile" },
      { company: "Rothschild & Co", title: "Summer Analyst", start_date: "2023-06", end_date: "2023-08", is_current: 0, description: null, source: "linkedin_profile" },
    ]);
    expect(one("SELECT bio, location, title, company FROM contacts WHERE id = ?", id)).toEqual({
      bio: "I cover software and internet.",
      location: "London, England, United Kingdom",
      title: "Investment Banking Analyst",
      company: "Lazard",
    });
    expect(rows("SELECT school FROM education WHERE contact_id = ?", id)).toEqual([{ school: "Imperial College London" }]);
    expect(one<{ l: number; c: number }>("SELECT location_checked_at AS l, career_checked_at AS c FROM contacts WHERE id = ?", id)).toEqual({ l: expect.any(Number), c: expect.any(Number) });
    // Never a job-change card.
    expect(rows("SELECT id FROM contact_changes")).toEqual([]);

    // The same answer again changes nothing.
    const again = await post({ action: "profile", v: 2, publicIdentifier: "maya", payload: maya() });
    expect(again.data).toMatchObject({ gained: false });
    expect(one<{ n: number }>("SELECT count(*) AS n FROM work_history WHERE contact_id = ?", id).n).toBe(2);
    expect(one<{ n: number }>("SELECT count(*) AS n FROM education WHERE contact_id = ?", id).n).toBe(1);

    // One row for the day says how many were read and how many gained something.
    const tally = rows<{ stats_json: string; status: string }>("SELECT stats_json, status FROM sync_runs WHERE file_name LIKE 'profiles-read-%'");
    expect(tally).toHaveLength(1);
    expect(JSON.parse(tally[0].stats_json)).toMatchObject({ total: 2, updated: 1, unchanged: 1 });
    expect(enrich.careerCounts()).toEqual({ profilesRead: 1, withCareerHistory: 1, withRoleDescriptions: 1, withAbout: 1 });
  });

  it("fills an empty employer from the one current role, and never replaces a recorded one", async () => {
    const blank = person("No Employer", "no-employer", null, null);
    const other = person("Other Employer", "other-employer", "Analyst", "Imperial College London");
    await post({ action: "profile", v: 2, publicIdentifier: "no-employer", payload: profile("no-employer", { roles: [{ title: "Associate", company: "Jefferies", start: [2022, 1] }] }) });
    await post({ action: "profile", v: 2, publicIdentifier: "other-employer", payload: profile("other-employer", { roles: [{ title: "Associate", company: "Jefferies", start: [2022, 1] }] }) });
    expect(one("SELECT title, company FROM contacts WHERE id = ?", blank)).toEqual({ title: "Associate", company: "Jefferies" });
    expect(one("SELECT title, company FROM contacts WHERE id = ?", other)).toEqual({ title: "Analyst", company: "Imperial College London" });
    expect(rows("SELECT id FROM contact_changes")).toEqual([]);
    // Two current jobs say nothing certain about which is the employer.
    const two = person("Two Jobs", "two-jobs", null, null);
    await post({
      action: "profile",
      v: 2,
      publicIdentifier: "two-jobs",
      payload: profile("two-jobs", { roles: [{ title: "Partner", company: "Fund A", start: [2020, 1] }, { title: "Founder", company: "Startup B", start: [2021, 1] }] }),
    });
    expect(one("SELECT company FROM contacts WHERE id = ?", two)).toEqual({ company: null });
    // Board seats are not jobs (owner, 2026-12-18): an investor with a fund
    // role and two boards works at the fund; someone with only a board seat
    // is not filed under it.
    const investor = person("Board Sitter", "board-sitter", null, null);
    await post({
      action: "profile",
      v: 2,
      publicIdentifier: "board-sitter",
      payload: profile("board-sitter", {
        roles: [
          { title: "Board Observer", company: "Portfolio Co", start: [2024, 3] },
          { title: "Principal", company: "Fund A", start: [2020, 1] },
          { title: "Non-Executive Director", company: "Other Co", start: [2022, 1] },
        ],
      }),
    });
    expect(one("SELECT title, company FROM contacts WHERE id = ?", investor)).toEqual({ title: "Principal", company: "Fund A" });
    expect(one<{ n: number }>("SELECT count(*) AS n FROM work_history WHERE contact_id = ?", investor).n).toBe(3);
    const seatOnly = person("Seat Only", "seat-only", null, null);
    await post({ action: "profile", v: 2, publicIdentifier: "seat-only", payload: profile("seat-only", { roles: [{ title: "Board Observer", company: "Portfolio Co", start: [2024, 3] }] }) });
    expect(one("SELECT company FROM contacts WHERE id = ?", seatOnly)).toEqual({ company: null });
  });

  it("keeps an owner-typed place and an owner-written bio", async () => {
    const id = person("Owner Knows", "owner-knows", "Analyst", "Acme", { location: "Zurich", bio: "Met at the conference." });
    ins("contact_field_sources", { contact_id: id, field: "location", source: "user", updated_at: NOW });
    ins("contact_field_sources", { contact_id: id, field: "bio", source: "user", updated_at: NOW });
    await post({ action: "profile", v: 2, publicIdentifier: "owner-knows", payload: profile("owner-knows", { place: "London", about: "LinkedIn's words." }) });
    expect(one("SELECT location, bio FROM contacts WHERE id = ?", id)).toEqual({ location: "Zurich", bio: "Met at the conference." });
  });

  it("does not mark a career as read on the strength of a top card: the person is asked about again in a week", async () => {
    const id = person("Card Only", "card-only", "Analyst", "Acme");
    const res = await post({ action: "profile", v: 2, publicIdentifier: "card-only", payload: topCard("card-only", "Paris, France") });
    expect(res.data).toMatchObject({ known: true, shape: "card", read: { roles: 0, location: true } });
    expect(one("SELECT location FROM contacts WHERE id = ?", id)).toEqual({ location: "Paris, France" });
    expect(enrich.enrichCandidates(NOW + DAY).map((c) => c.contactId)).toEqual([]);
    expect(enrich.enrichCandidates(Date.now() + 8 * DAY).map((c) => c.contactId)).toEqual([id]);
    expect(one("SELECT career_checked_at AS c FROM contacts WHERE id = ?", id)).toEqual({ c: null });
    expect(enrich.careerCounts().profilesRead).toBe(0);
    expect(rows("SELECT id FROM sync_runs WHERE file_name LIKE 'profiles-read-%'")).toEqual([]);
  });

  it("a whole profile with nothing on it is not taken for a career read", async () => {
    // Found by review: LinkedIn keeping the sections and renaming a field
    // inside them would otherwise stamp everyone as read with nothing gained.
    const id = person("Sam Quiet", "sam-quiet", "Analyst", "Acme");
    const res = await post({ action: "profile", v: 2, publicIdentifier: "sam-quiet", payload: profile("sam-quiet") });
    expect(res.data).toMatchObject({ known: true, shape: "full", empty: true, gained: false });
    expect(enrich.enrichCandidates(Date.now() + 8 * DAY).map((c) => c.contactId)).toEqual([id]);
    // Once the run has read someone else in full, the extension marks them.
    await post({ action: "missing", v: 2, identifiers: ["sam-quiet"] });
    expect(enrich.enrichCandidates(Date.now() + 8 * DAY)).toEqual([]);
  });

  it("writes nothing from an answer that is not about the person asked for", async () => {
    // Found by review. No record for them at all:
    const id = person("Asked For", "asked-for", "Analyst", "Acme");
    const stray = { included: [{ title: "Partner", companyName: "Somewhere", dateRange: { start: { year: 2020 } }, description: "x" }, { title: "Analyst", companyName: "Elsewhere", dateRange: { start: { year: 2018 }, end: { year: 2020 } } }] };
    expect((await post({ action: "profile", v: 2, publicIdentifier: "asked-for", payload: stray })).data).toMatchObject({ shape: "card", read: { roles: 0 } });
    // …or the address now belongs to somebody with another name:
    nameOf.set("asked-for", ["Completely", "Different"]);
    const other = await post({ action: "profile", v: 2, publicIdentifier: "asked-for", payload: profile("asked-for", { about: "Not them.", roles: [{ title: "CEO", company: "Other Co", start: [2020, 1] }] }) });
    expect(other.data).toMatchObject({ otherPerson: true, gained: false });
    expect(one("SELECT bio, company FROM contacts WHERE id = ?", id)).toEqual({ bio: null, company: "Acme" });
    expect(rows("SELECT company FROM work_history WHERE contact_id = ?", id)).toEqual([{ company: "Acme" }]);
    // A married name or a nickname still shares a word.
    nameOf.set("asked-for", ["Asked", "Newname"]);
    expect((await post({ action: "profile", v: 2, publicIdentifier: "asked-for", payload: profile("asked-for", { about: "Them." }) })).data).toMatchObject({ gained: true });
  });

  it("a second read does not add the role again when the profile spells the firm more fully", async () => {
    // Found by review: the headline says "Goldman Sachs", the profile "Goldman Sachs International".
    const id = person("Gia Suffix", "gia-suffix", "Analyst", "Goldman Sachs");
    const payload = () => profile("gia-suffix", { roles: [{ title: "Analyst", company: "Goldman Sachs International", start: [2023, 7] }] });
    await post({ action: "profile", v: 2, publicIdentifier: "gia-suffix", payload: payload() });
    await post({ action: "profile", v: 2, publicIdentifier: "gia-suffix", payload: payload() });
    await post({ action: "profile", v: 2, publicIdentifier: "gia-suffix", payload: payload() });
    expect(rows("SELECT company, title, start_date, is_current, source FROM work_history WHERE contact_id = ?", id)).toEqual([
      // One row, under the spelling the contact's company has.
      { company: "Goldman Sachs", title: "Analyst", start_date: "2023-07", is_current: 1, source: "linkedin_profile" },
    ]);
  });

  it("never creates anyone, and refuses what is not a profile", async () => {
    const res = await post({ action: "profile", v: 2, publicIdentifier: "stranger", payload: profile("stranger", { roles: [{ title: "A", company: "B", start: [2020, 1] }] }) });
    expect(res.data).toMatchObject({ known: false, gained: false });
    expect(one<{ n: number }>("SELECT count(*) AS n FROM contacts").n).toBe(0);
    expect((await post({ action: "profile", v: 2, publicIdentifier: "x", payload: "text" })).status).toBe(400);
    expect((await post({ action: "profile", v: 2, payload: {} })).status).toBe(400);
    expect((await post({ action: "profile", v: 2, publicIdentifier: "x", payload: {} }, "wrong-token")).status).toBe(401);
    expect((await post({ action: "profile", v: 2, publicIdentifier: "x", payload: {} }, null)).status).toBe(401);
  });

  it("is refused while the owner's switch is off", async () => {
    rawDb.prepare("DELETE FROM settings WHERE key = 'linkedin_enrich.enabled'").run();
    person("Anyone", "anyone", "Analyst", "Acme");
    expect((await post({ action: "next", v: 2 })).status).toBe(409);
    expect((await post({ action: "profile", v: 2, publicIdentifier: "anyone", payload: profile("anyone") })).status).toBe(409);
  });

  it("moves the queue past a member who left, and keeps the shape of an answer nothing could be read from", async () => {
    const gone = person("Left LinkedIn", "left-linkedin", "Analyst", "Acme");
    expect((await post({ action: "missing", v: 2, identifiers: ["left-linkedin", "nobody-here"] })).data).toEqual({ stamped: 1 });
    expect(one("SELECT location_checked_at IS NOT NULL AS l, career_checked_at IS NOT NULL AS c FROM contacts WHERE id = ?", gone)).toEqual({ l: 1, c: 1 });

    await post({ action: "unreadable", v: 2, payload: topCard("someone-real", "Secret City"), detail: "dash-full-93: HTTP 400; legacy-view: answered without career sections" });
    await post({ action: "unreadable", v: 2, payload: topCard("someone-else", "Other City"), detail: "again" });
    const kept = rows<{ status: string; error: string; report_json: string }>("SELECT status, error, report_json FROM sync_runs WHERE file_name LIKE 'profile-shape-%'");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ status: "failed", error: expect.stringContaining("HTTP 400") });
    expect(kept[0].report_json).toContain("publicIdentifier");
    expect(kept[0].report_json).not.toContain("someone-real");
    expect(kept[0].report_json).not.toContain("Secret City");
  });
});

describe("career search", () => {
  it("finds someone who says TMT only under a role, and says that is where", async () => {
    const generic = person("Generic Title", "generic-title", "Investment Banking Analyst", "Jefferies");
    const inHeadline = person("Says It Up Front", "says-it", "TMT M&A Analyst", "Rothschild & Co");
    const inAbout = person("Says It In About", "in-about", "Associate", "Evercore");
    person("Says Nothing", "says-nothing", "Investment Banking Analyst", "Jefferies");
    const noHistory = person("No Experience Rows", "no-rows", "TMT banker, between roles", null);

    // Before any profile is read, only headlines can match.
    expect(search({ careerContains: "TMT" }).contacts.map((c) => c.id).sort()).toEqual([inHeadline, noHistory].sort());
    expect(search({ careerContains: "Technology, Media" }).total).toBe(0);

    await post({
      action: "profile",
      v: 2,
      publicIdentifier: "generic-title",
      payload: profile("generic-title", { roles: [{ title: "Investment Banking Analyst", company: "Jefferies", start: [2023, 9], description: "Technology, Media & Telecom (TMT) group — software and IT services coverage." }] }),
    });
    await post({ action: "profile", v: 2, publicIdentifier: "in-about", payload: profile("in-about", { about: "Banker covering TMT across Europe.", roles: [{ title: "Associate", company: "Evercore", start: [2021, 1] }] }) });
    await post({ action: "profile", v: 2, publicIdentifier: "says-nothing", payload: profile("says-nothing", { roles: [{ title: "Investment Banking Analyst", company: "Jefferies", start: [2023, 9], description: "Healthcare group." }] }) });

    const tmt = search({ careerContains: "TMT", sort: "name" });
    expect(tmt.total).toBe(4);
    const byId = new Map(tmt.contacts.map((c) => [c.id, c]));
    expect(byId.get(generic)?.careerMatch).toEqual({
      in: ["role description"],
      excerpt: "Investment Banking Analyst at Jefferies: Technology, Media & Telecom (TMT) group — software and IT services coverage.",
    });
    expect(byId.get(inAbout)?.careerMatch?.in).toEqual(["about"]);
    expect(byId.get(inHeadline)?.careerMatch?.in).toEqual(["headline", "job title"]);
    // No experience rows at all: the headline alone is searched, and found.
    expect(byId.get(noHistory)?.careerMatch?.in).toEqual(["headline"]);

    // The wording the owner tried, which found nobody before.
    expect(search({ careerContains: "Technology, Media" }).contacts.map((c) => c.id)).toEqual([generic]);
    // It narrows like any other argument.
    expect(search({ careerContains: "tmt", company: "Jefferies" }).contacts.map((c) => c.id)).toEqual([generic]);
    expect(search({ careerContains: "100%_off" }).total).toBe(0);

    const overview = JSON.parse(tools.callAgentTool("rolo_overview", {}, { grantId: null, scopes: ["read"], now: NOW }).text) as { contacts: Record<string, number> };
    expect(overview.contacts).toMatchObject({ profilesRead: 3, withCareerHistory: 3, withRoleDescriptions: 2, withAbout: 1 });
  });
});

describe("employers a headline was misread into", () => {
  it("corrects the plain ones once, without a card, and lists the rest for the owner", () => {
    const shaan = person("Shaan S", "shaan", "TMT M&A @ Lazard | Economics & Data Science", "Imperial College London");
    const jordi = person("Jordi Y", "jordi", "TMT Investment Banking", "Goldman Sachs | INSEAD MBA | CFA Charterholder");
    const typed = person("Typed By Owner", "typed", "TMT M&A @ Lazard | Economics", "Imperial College London", {}, "user");
    const zip = person("From The Export", "zip", "Consultant @ ClientCo | on assignment", "Accenture", {}, "zip");
    const fine = person("Already Right", "fine", "Analyst", "Jefferies");

    expect(repair.repairHeadlineEmployersOnce()).toMatchObject({ fixed: 2, toCheck: 1 });
    expect(one("SELECT company, title FROM contacts WHERE id = ?", shaan)).toEqual({ company: "Lazard", title: "TMT M&A @ Lazard | Economics & Data Science" });
    expect(one("SELECT company FROM contacts WHERE id = ?", jordi)).toEqual({ company: "Goldman Sachs" });
    expect(one("SELECT company FROM contacts WHERE id = ?", typed)).toEqual({ company: "Imperial College London" });
    expect(one("SELECT company FROM contacts WHERE id = ?", zip)).toEqual({ company: "Accenture" });
    expect(one("SELECT company FROM contacts WHERE id = ?", fine)).toEqual({ company: "Jefferies" });
    // The headline's own work-history row followed; nothing was added beside it.
    expect(rows("SELECT company, is_current FROM work_history WHERE contact_id = ?", shaan)).toEqual([{ company: "Lazard", is_current: 1 }]);
    expect(rows("SELECT company FROM work_history WHERE contact_id = ?", jordi)).toEqual([{ company: "Goldman Sachs" }]);
    // On the timeline, never on Today or in an email.
    // (A firm that only lost the rest of a headline leaves no line.)
    expect(rows("SELECT contact_id, old_value, new_value, dismissed_at IS NOT NULL AS dismissed, notified_at IS NOT NULL AS notified FROM contact_changes ORDER BY contact_id")).toEqual([
      { contact_id: shaan, old_value: "Imperial College London", new_value: "Lazard", dismissed: 1, notified: 1 },
    ]);
    // Once per database.
    expect(repair.repairHeadlineEmployersOnce()).toBeNull();
    expect(repair.repairHeadlineEmployers()).toMatchObject({ fixed: 0 });

    // Company search now finds them (the firm's people, by its plain name).
    expect(search({ company: "Lazard" }).contacts.map((c) => c.id)).toEqual([shaan]);

    const open = repair.employersToCheck();
    expect(open.items.map((f) => [f.contactId, f.company])).toEqual([[zip, "ClientCo"]]);
    expect(repair.keepEmployer(zip, "ClientCo")).toEqual({ ok: true });
    expect(repair.employersToCheck().total).toBe(0);
  });

  it("leaves alone what a headline reads the same way today, however many firms it names", () => {
    // Found by review: each of these was "corrected" to the wrong firm.
    const twoAts = person("Two Ats", "two-ats", "VP at Foo", "Bar");
    const left = person("Left Gs", "left-gs", "Ex-Analyst at Goldman Sachs | Associate", "KKR");
    const student = person("Student First", "student-first", "MSc Finance student at London Business School | Incoming IB Analyst", "Goldman Sachs");
    const cleared = person("Owner Cleared", "owner-cleared", "TMT M&A @ Lazard | Economics", null);
    ins("contact_field_sources", { contact_id: cleared, field: "company", source: "user", updated_at: NOW });
    expect(repair.repairHeadlineEmployers()).toMatchObject({ fixed: 0, toCheck: 0 });
    expect(rows("SELECT id, company FROM contacts ORDER BY id")).toEqual([
      { id: twoAts, company: "Bar" },
      { id: left, company: "KKR" },
      { id: student, company: "Goldman Sachs" },
      { id: cleared, company: null },
    ]);
    expect(one("SELECT source FROM contact_field_sources WHERE contact_id = ? AND field = 'company'", cleared)).toEqual({ source: "user" });
  });

  it("the next sync corrects a misread employer without a card, in place, and still reports a real move", () => {
    // Found by review: someone first imported from the export file (a real
    // title) whose company a later headline rewrote — the pass cannot
    // vouch for them, and the sync used to raise "Imperial → Lazard".
    const id = person("Zip First", "zip-first", "Analyst", "Imperial College London");
    const zipRun = ins("sync_runs", { kind: "linkedin_import", status: "success", started_at: NOW - 200 * DAY });
    rawDb.prepare("UPDATE contact_field_sources SET sync_run_id = ? WHERE contact_id = ? AND field = 'title'").run(zipRun, id);
    const two = person("Two Firms", "two-firms", "Analyst", "Sidecar Labs");
    const seat = person("On A Board", "on-a-board", "Partner", "Acme");
    const mover = person("Real Mover", "real-mover", "Analyst", "Lazard");
    expect(repair.repairHeadlineEmployers()).toMatchObject({ fixed: 0 });

    const sync = (rowsIn: { slug: string; first: string; last: string; headline: string }[]) =>
      importer.executeLinkedInRows({
        connections: rowsIn.map((r) => voyager.voyagerToConnection({ publicIdentifier: r.slug, firstName: r.first, lastName: r.last, headline: r.headline, connectedAt: null })),
        messages: [],
        ownerName: null,
        runKind: "linkedin_extension_sync",
      });
    const { report } = sync([
      { slug: "zip-first", first: "Zip", last: "First", headline: "TMT M&A @ Lazard | Economics @ Imperial College London" },
      { slug: "two-firms", first: "Two", last: "Firms", headline: "Analyst at Lazard | Founder at Sidecar Labs" },
      { slug: "on-a-board", first: "On", last: "Board", headline: "Partner at Index Ventures | Board Observer at Acme" },
      { slug: "real-mover", first: "Real", last: "Mover", headline: "Associate at Evercore" },
    ]);
    expect(report.jobChanges.map((c) => [c.contactId, c.old, c.new])).toEqual([[mover, "Lazard", "Evercore"]]);
    expect(one("SELECT company, title FROM contacts WHERE id = ?", id)).toEqual({ company: "Lazard", title: "Analyst" });
    // One current job, the one that was misread, corrected where it stood — nothing ended.
    expect(rows("SELECT company, is_current, end_date FROM work_history WHERE contact_id = ?", id)).toEqual([{ company: "Lazard", is_current: 1, end_date: null }]);
    // Two firms they could be at: left as it was, for the owner.
    expect(one("SELECT company FROM contacts WHERE id = ?", two)).toEqual({ company: "Sidecar Labs" });
    // The board an investor sits on was never where they work: moved to the fund, no card.
    expect(one("SELECT company FROM contacts WHERE id = ?", seat)).toEqual({ company: "Index Ventures" });
    expect(rows("SELECT contact_id FROM contact_changes WHERE dismissed_at IS NULL")).toEqual([{ contact_id: mover }]);
    // The board seat is not their employer, but it is not thrown away
    // either (owner, 2026-12-18): the headline is kept whole, and found.
    expect(one("SELECT headline FROM contacts WHERE id = ?", seat)).toEqual({ headline: "Partner at Index Ventures | Board Observer at Acme" });
    const found = search({ careerContains: "board observer" });
    expect(found.contacts.map((c) => c.id)).toEqual([seat]);
    expect(found.contacts[0].careerMatch).toEqual({ in: ["headline"], excerpt: "Partner at Index Ventures | Board Observer at Acme" });
    expect(search({ careerContains: "Acme" }).contacts.map((c) => c.id)).toEqual([seat]);
    // A headline that gains a second board keeps up, with no card and the employer unmoved.
    const again = sync([{ slug: "on-a-board", first: "On", last: "Board", headline: "Partner at Index Ventures | Board Observer at Acme | Board Member at Globex" }]);
    expect(again.report.jobChanges).toEqual([]);
    expect(one("SELECT headline, company FROM contacts WHERE id = ?", seat)).toEqual({ headline: "Partner at Index Ventures | Board Observer at Acme | Board Member at Globex", company: "Index Ventures" });
    expect(search({ careerContains: "Globex" }).contacts.map((c) => c.id)).toEqual([seat]);
    // The same sync again changes nothing.
    expect(sync([{ slug: "zip-first", first: "Zip", last: "First", headline: "TMT M&A @ Lazard | Economics @ Imperial College London" }]).report.stats).toMatchObject({ unchanged: 1, updated: 0 });
  });

  it("does not put someone back at a firm their first headline named", () => {
    // Title from the first sync, company from a later one: two headlines.
    const id = person("Moved On", "moved-on", "TMT M&A @ Lazard | Economics", "Evercore");
    const later = ins("sync_runs", { kind: "linkedin_extension_sync", status: "success", started_at: NOW - 10 * DAY });
    rawDb.prepare("UPDATE contact_field_sources SET sync_run_id = ? WHERE contact_id = ? AND field = 'company'").run(later, id);
    expect(repair.repairHeadlineEmployers()).toMatchObject({ fixed: 0, toCheck: 1 });
    expect(one("SELECT company FROM contacts WHERE id = ?", id)).toEqual({ company: "Evercore" });
    expect(repair.employersToCheck().items[0]).toMatchObject({ contactId: id, company: "Lazard", stored: "Evercore" });
  });

  it("lists someone whose profile names another current employer than the one recorded", async () => {
    const id = person("Stale Employer", "stale-employer", "Investment Banking", "Imperial College London");
    await post({ action: "profile", v: 2, publicIdentifier: "stale-employer", payload: profile("stale-employer", { roles: [{ title: "Analyst", company: "Jefferies", start: [2024, 9] }] }) });
    expect(one("SELECT company FROM contacts WHERE id = ?", id)).toEqual({ company: "Imperial College London" });
    expect(repair.employersToCheck().items).toMatchObject([{ contactId: id, company: "Jefferies", kind: "check" }]);
    expect(repair.repairHeadlineEmployers()).toMatchObject({ fixed: 0 });
    expect(repair.acceptEmployer(id, "Jefferies")).toEqual({ ok: true });
    expect(one("SELECT company FROM contacts WHERE id = ?", id)).toEqual({ company: "Jefferies" });
    // One current job, at the employer the owner confirmed: the misread row is gone, the real one stays.
    expect(rows("SELECT company, source, is_current FROM work_history WHERE contact_id = ?", id)).toEqual([{ company: "Jefferies", source: "linkedin_profile", is_current: 1 }]);
  });

  it("does not question an employer because the profile also lists a board seat", async () => {
    const id = person("Fund Partner", "fund-partner", "Partner", "Fund A");
    await post({
      action: "profile",
      v: 2,
      publicIdentifier: "fund-partner",
      payload: profile("fund-partner", { roles: [{ title: "Partner", company: "Fund A", start: [2019, 1] }, { title: "Board Observer", company: "Portfolio Co", start: [2023, 5] }] }),
    });
    expect(repair.employersToCheck().total).toBe(0);
    // …and a recorded board company is questioned once the profile shows the one real job.
    rawDb.prepare("UPDATE contacts SET company = 'Portfolio Co' WHERE id = ?").run(id);
    expect(repair.employersToCheck().items).toMatchObject([{ contactId: id, company: "Fund A" }]);
  });

  it("reads what is stored again when the reader learns about dashes, and only cuts what is a description", async () => {
    // The pass has run before, as it had on the owner's Rolo, without the dash rule.
    ins("settings", { key: "repairs.headline_employers", value: JSON.stringify({ at: NOW - DAY, fixed: 300, toCheck: 4 }) });
    const lazard = person("Md Dash", "md-dash", "Managing Director", "Lazard - Global Head Natural Resources Investment Banking; Co-Head of European Energy");
    const afd = person("Acronym Name", "acronym-name", "Country Director - Peru", "AFD - Agence Française de Développement");
    const short = person("Short Tail", "short-tail", "Associate", "HPS - BlackRock");
    const fromFile = person("From File", "from-file", "Senior Director", "Insight Partners - Venture Capital & Private Equity", {}, "zip");
    const hyphen = person("Hyphen Name", "hyphen-name", "Consultant", "Simon-Kucher");
    for (let i = 0; i < 3; i++) person(`Citi Person ${i}`, `citi-${i}`, "Analyst", "Citi");
    const noAt = person("No At", "no-at", "Citi - TMT", null);
    const noFirm = person("No Firm", "no-firm", "Vice President - Technology M&A", null);

    expect(repair.repairHeadlineEmployersOnce()).toMatchObject({ fixed: 1 });
    expect(rows("SELECT id, company FROM contacts WHERE id IN (?, ?, ?, ?, ?, ?, ?) ORDER BY id", lazard, afd, short, fromFile, hyphen, noAt, noFirm)).toEqual([
      { id: lazard, company: "Lazard" },
      { id: afd, company: "AFD - Agence Française de Développement" },
      { id: short, company: "HPS - BlackRock" },
      { id: fromFile, company: "Insight Partners - Venture Capital & Private Equity" },
      { id: hyphen, company: "Simon-Kucher" },
      // Never written on a guess about where the firm sits in the line…
      { id: noAt, company: null },
      { id: noFirm, company: null },
    ]);
    // …offered instead, for the one whose headline names a firm three people already work at.
    expect(repair.employersToCheck().items.map((f) => [f.contactId, f.company])).toEqual([[noAt, "Citi"]]);
    // The same firm, so no line on the timeline and no card; the work-history row followed.
    expect(rows("SELECT id FROM contact_changes")).toEqual([]);
    expect(rows("SELECT company FROM work_history WHERE contact_id = ?", lazard)).toEqual([{ company: "Lazard" }]);
    // Counted with what earlier passes corrected, and not run a third time.
    expect(repair.lastEmployerRepair()).toMatchObject({ fixed: 301, version: 2 });
    expect(repair.repairHeadlineEmployersOnce()).toBeNull();
    // The owner's click is what files them.
    expect(repair.acceptEmployer(noAt, "Citi")).toEqual({ ok: true });
    expect(search({ company: "Citi" }).total).toBe(4);
    expect(search({ company: "Lazard" }).contacts.map((c) => c.id)).toEqual([lazard]);
  });

  it("the owner's click sets the employer as their own word", () => {
    const zip = person("From The Export", "zip", "Consultant @ ClientCo | on assignment", "Accenture", {}, "zip");
    expect(repair.acceptEmployer(zip, "Somewhere Else")).toMatchObject({ ok: false });
    expect(repair.acceptEmployer(zip, "ClientCo")).toEqual({ ok: true });
    expect(one("SELECT company FROM contacts WHERE id = ?", zip)).toEqual({ company: "ClientCo" });
    expect(one("SELECT source FROM contact_field_sources WHERE contact_id = ? AND field = 'company'", zip)).toEqual({ source: "user" });
    expect(repair.employersToCheck().total).toBe(0);
  });

  it("a kept answer is not carried over to whoever gets the id next", () => {
    const zip = person("From The Export", "zip", "Consultant @ ClientCo | on assignment", "Accenture", {}, "zip");
    repair.keepEmployer(zip, "ClientCo");
    rawDb.prepare("DELETE FROM contacts WHERE id = ?").run(zip);
    const next = person("Somebody New", "new", "Consultant @ ClientCo | on assignment", "Accenture", { created_at: NOW }, "zip");
    expect(next).toBe(zip);
    expect(repair.employersToCheck().total).toBe(1);
  });
});

describe("the job-change pile", () => {
  it("clears what is not news and leaves a recent move", () => {
    const a = person("A", "a", "Principal", "Dawn Capital");
    const sync = ins("sync_runs", { kind: "linkedin_extension_sync", status: "success", started_at: NOW });
    const zipRun = ins("sync_runs", { kind: "linkedin_import", status: "success", started_at: NOW });
    const change = (row: Record<string, unknown>) => ins("contact_changes", { contact_id: a, field: "company", source: "linkedin", sync_run_id: sync, detected_at: NOW - DAY, ...row });
    const reworded = change({ old_value: "Dawn Capital", new_value: "Dawn Capital & Founder of AI Engine" });
    const headline = change({ field: "title", old_value: "Analyst", new_value: "Jefferies | London Business School" });
    const old = change({ old_value: "Sciences Po", new_value: "Morgan Stanley", detected_at: NOW - 118 * DAY });
    const move = change({ old_value: "Starling Bank", new_value: "Lockwood" });
    const promotion = change({ field: "title", old_value: "Analyst", new_value: "Associate", sync_run_id: zipRun });
    const acted = change({ old_value: "X", new_value: "X | tagline", acted_at: NOW });

    expect(changes.settleOpenChanges(NOW)).toEqual({ reworded: 1, headline_title: 1, expired: 1 });
    const state = new Map(rows<{ id: number; open: number; notified: number }>("SELECT id, dismissed_at IS NULL AS open, notified_at IS NOT NULL AS notified FROM contact_changes").map((r) => [r.id, r]));
    for (const id of [reworded, headline, old]) expect(state.get(id)).toMatchObject({ open: 0, notified: 1 });
    for (const id of [move, promotion, acted]) expect(state.get(id)?.open).toBe(1);
    expect(changes.settledTally()).toMatchObject({ reworded: 1, headlineTitle: 1, expired: 1 });
    // Nothing left to clear the second time; the tally stands.
    expect(changes.settleOpenChanges(NOW)).toEqual({ reworded: 0, headline_title: 0, expired: 0 });
    expect(changes.settledTally()).toMatchObject({ reworded: 1, headlineTitle: 1, expired: 1 });
  });

  it("shows moves by people the owner knows and at firms they follow, and folds the rest", () => {
    const stranger = person("Stranger", "stranger", "Analyst", "Globex");
    const known = person("Known", "known", "Analyst", "Globex");
    const atTiered = person("At Tiered", "at-tiered", "Analyst", "Lazard International");
    const starred = person("Starred", "starred", "Analyst", "Globex", { starred: 1 });
    ins("interactions", { contact_id: known, kind: "manual", occurred_at: NOW - 30 * DAY, source: "user", counts_for_touch: 1, created_at: NOW });
    person("Anchor", "anchor", "Analyst", "Lazard");
    expect(firms.setFirmTier({ company: "Lazard", tier: "Elite boutique", source: "user" }, NOW)).toMatchObject({ ok: true });
    expect([...changes.relevantChangeContacts([stranger, known, atTiered, starred])].sort()).toEqual([known, atTiered, starred].sort());
  });
});
