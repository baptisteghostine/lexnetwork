import fs from "node:fs";
import path from "node:path";

import { expect, test } from "playwright/test";

import { fieldInput, openE2eDb } from "./helpers";

// SPEC §17 and §9c career history, in a real browser: a firm gets a tier
// and an address format, Rolo suggests an address and the owner accepts
// it, a bounce is shown on the timeline — and the extension's own page
// reader, run against a profile page laid out the way LinkedIn lays one
// out, brings a person's roles and schools into Rolo.

test.describe.configure({ mode: "serial" });

const TOKEN = "e2e-extension-token-0123456789abcdef";
let contactUrl = "";
let contactId = 0;

function withDb<T>(fn: (db: ReturnType<typeof openE2eDb>) => T): T {
  const db = openE2eDb();
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

test("a firm gets a tier and an address format; what the owner types is checked", async ({ page }) => {
  await page.goto("/contacts/new");
  await fieldInput(page, "First name").fill("Dev");
  await fieldInput(page, "Last name").fill("Guessable");
  await fieldInput(page, "Company").fill("E2E Partners");
  await page.getByRole("button", { name: "Create contact" }).click();
  await expect(page).toHaveURL(/\/contacts\/\d+$/);
  contactUrl = page.url();
  contactId = Number(contactUrl.split("/").pop());
  // Nothing is known about the firm yet, so nothing is suggested.
  await expect(page.getByTestId("email-guess")).toHaveCount(0);

  await page.goto("/outreach");
  await page.getByRole("link", { name: /Firms: tiers and address formats/ }).click();
  await expect(page.getByRole("heading", { name: /Firms/, level: 1 })).toBeVisible();
  await expect(page.getByText(/No firm has a tier or an address format yet/)).toBeVisible();

  const add = page.locator("form").filter({ has: page.getByRole("button", { name: "Add" }) });
  await add.getByLabel(/^Firm/).fill("Nobody Works Here");
  await add.getByLabel("Tier").fill("Elite boutique");
  await add.getByRole("button", { name: "Add" }).click();
  await expect(add.getByRole("alert")).toContainText("Nobody in Rolo works at");

  await add.getByLabel(/^Firm/).fill("E2E Partners");
  await add.getByLabel("Email domain").fill("gmail.com");
  await add.getByRole("button", { name: "Add" }).click();
  await expect(add.getByRole("alert")).toContainText("mailbox provider or a school");

  await add.getByLabel("Email domain").fill("e2epartners.test");
  await add.getByLabel(/^Built like/).selectOption("flast");
  await add.getByRole("button", { name: "Add" }).click();
  const row = page.getByTestId("firm-row").filter({ hasText: "E2E Partners" });
  await expect(row).toContainText("1 person");
  await expect(row).toContainText("asilva@e2epartners.test");
  await expect(row).toContainText("set by you");
  await expect(page.getByRole("region", { name: "Elite boutique" })).toContainText("E2E Partners");
});

test("Rolo suggests an address with its evidence; only accepting it puts it on the contact", async ({ page }) => {
  await page.goto(contactUrl);
  const guess = page.getByTestId("email-guess");
  await expect(guess).toContainText("dguessable@e2epartners.test");
  await expect(guess).toContainText("guess · likely");
  await expect(guess).toContainText("the format you set for E2E Partners");
  expect(withDb((db) => db.prepare("SELECT count(*) AS n FROM contact_emails WHERE contact_id = ?").get(contactId))).toEqual({ n: 0 });

  await guess.getByRole("button", { name: "Use this address" }).click();
  await expect(page.getByTestId("email-guess")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "dguessable@e2epartners.test", exact: true })).toBeVisible();
  await expect(page.getByText("guess", { exact: true })).toBeVisible();
  expect(withDb((db) => db.prepare("SELECT email, source FROM contact_emails WHERE contact_id = ?").all(contactId))).toEqual([{ email: "dguessable@e2epartners.test", source: "guess" }]);
  expect(withDb((db) => db.prepare("SELECT status, pattern FROM email_guesses WHERE contact_id = ?").all(contactId))).toEqual([{ status: "accepted", pattern: "flast" }]);

  // "It works" is the owner saying the guess was right.
  await page.getByRole("button", { name: "it works" }).click();
  await expect(page.getByText("guess, confirmed")).toBeVisible();
  expect(withDb((db) => db.prepare("SELECT status FROM email_guesses WHERE contact_id = ?").all(contactId))).toEqual([{ status: "confirmed" }]);
});

test("an email that came back is marked on the timeline", async ({ page }) => {
  withDb((db) => {
    const now = Date.now();
    db.prepare(
      `INSERT INTO interactions (contact_id, kind, direction, occurred_at, title, meta, source, counts_for_touch, created_at)
       VALUES (?, 'email', 'outbound', ?, 'E2E-BOUNCED-SUBJECT', '{"bounced":true}', 'user', 0, ?)`
    ).run(contactId, now - 3600_000, now);
  });
  await page.goto(contactUrl);
  const row = page.locator("ol").last().locator("li").filter({ hasText: "E2E-BOUNCED-SUBJECT" });
  await expect(row.getByText("bounced", { exact: true })).toBeVisible();
});

// A profile page laid out as LinkedIn lays one out: each visible line in an
// aria-hidden span with a screen-reader copy beside it, a role's own text
// in a list nested under it, several roles nested under one employer.
const line = (text: string) => `<div><span aria-hidden="true">${text}</span><span class="visually-hidden">${text}</span></div>`;
const PROFILE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Ana Capture | LinkedIn</title></head><body><main>
<section><h1>Ana Capture</h1><div class="text-body-medium break-words">Tech M&amp;A at E2E Partners</div></section>
<section><div id="about"></div><h2>${line("About")}</h2><div>${line("I cover software and internet companies.")}</div><button>…see more</button></section>
<section><div id="experience"></div><h2>${line("Experience")}</h2><ul>
  <li>${line("Vice President")}${line("E2E Partners · Full-time")}${line("Jan 2022 - Present · 2 yrs 11 mos")}${line("London, England, United Kingdom · Hybrid")}
    <ul><li>${line("TMT investment banking: software and internet coverage.")}</li><li>${line("Skills: M&amp;A · Valuation")}</li></ul></li>
  <li>${line("Morgan Example")}${line("Full-time · 4 yrs")}
    <ul><li>${line("Associate")}${line("Jan 2020 - Dec 2021 · 2 yrs")}</li><li>${line("Analyst")}${line("Jan 2018 - Dec 2019 · 2 yrs")}<ul><li>${line("Healthcare coverage.")}</li></ul></li></ul></li>
  <li><a href="#">${line("Show all 9 experiences")}</a></li>
</ul></section>
<section><div id="education"></div><h2>${line("Education")}</h2><ul>
  <li>${line("London Business School")}${line("Master of Business Administration - MBA, Finance")}${line("2016 - 2018")}</li>
</ul></section>
</main></body></html>`;

test("the extension reads a profile's roles and schools off the page, and Rolo shows them once each", async ({ page, request }) => {
  withDb((db) => db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('linkedin_extension.token', ?)").run(JSON.stringify(TOKEN)));

  // The extension's content script, as shipped, on a page served in place of LinkedIn. Nothing leaves the machine.
  await page.route("https://www.linkedin.com/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: PROFILE_HTML }));
  await page.addInitScript(() => {
    const noop = () => {};
    // The script registers listeners with the extension runtime; a page has none.
    (window as unknown as Record<string, unknown>).chrome = {
      runtime: { onMessage: { addListener: noop }, sendMessage: async () => null },
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: noop } },
    };
  });
  await page.goto("https://www.linkedin.com/in/ana-capture-e2e/");
  await page.addScriptTag({ content: `${fs.readFileSync(path.join(__dirname, "../extension/content.js"), "utf8")}\nwindow.__read = () => ({ profile: readProfile(), sections: readSections() });` });
  const read = await page.evaluate(() => (window as unknown as { __read: () => { profile: Record<string, unknown>; sections: { experience: { lines: string[]; children: { lines: string[] }[] }[]; education: unknown[]; about: string | null } } }).__read());
  expect(read.profile).toMatchObject({ publicIdentifier: "ana-capture-e2e", fullName: "Ana Capture", headline: "Tech M&A at E2E Partners" });
  // Lines as a reader sees them: one per line, the screen-reader copies left out, nested entries kept apart.
  expect(read.sections.experience[0].lines).toEqual(["Vice President", "E2E Partners · Full-time", "Jan 2022 - Present · 2 yrs 11 mos", "London, England, United Kingdom · Hybrid"]);
  expect(read.sections.experience[0].children.map((c) => c.lines)).toEqual([["TMT investment banking: software and internet coverage."], ["Skills: M&A · Valuation"]]);
  expect(read.sections.experience[1].children[1].lines).toEqual(["Analyst", "Jan 2018 - Dec 2019 · 2 yrs", "Healthcare coverage."]);
  expect(read.sections.education).toHaveLength(1);
  expect(read.sections.about).toBe("About\nI cover software and internet companies.");

  expect((read.sections as { page?: string }).page).toBe("profile");

  // A "show all experiences" page is read as a list and nothing more: its heading is not anybody's name.
  await page.goto("https://www.linkedin.com/in/ana-capture-e2e/details/experience/");
  await page.addScriptTag({ content: `${fs.readFileSync(path.join(__dirname, "../extension/content.js"), "utf8")}\nwindow.__read = () => ({ profile: readProfile(), sections: readSections() });` });
  const details = await page.evaluate(() => (window as unknown as { __read: () => { profile: Record<string, unknown>; sections: Record<string, unknown> } }).__read());
  expect(details.profile).toEqual({ publicIdentifier: "ana-capture-e2e", firstName: null, lastName: null, fullName: null, headline: null, location: null });
  expect(details.sections.page).toBe("details");

  // What the extension would post, posted.
  const res = await request.post("/api/linkedin/extension/capture", { headers: { authorization: `Bearer ${TOKEN}` }, data: read });
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { contactId: number; created: boolean; career: Record<string, unknown> };
  expect(body).toMatchObject({ created: true, career: { read: { roles: 3, schools: 1, about: true }, rolesAdded: 2, rolesUpdated: 1, schoolsAdded: 1, bio: "set" } });
  const again = await request.post("/api/linkedin/extension/capture", { headers: { authorization: `Bearer ${TOKEN}` }, data: read });
  expect((await again.json()) as Record<string, unknown>).toMatchObject({ created: false, career: { rolesAdded: 0, rolesUpdated: 0, schoolsAdded: 0 } });
  expect((await request.post("/api/linkedin/extension/capture", { data: read })).status()).toBe(401);

  await page.goto(`/contacts/${body.contactId}`);
  await expect(page.getByText("TMT investment banking: software and internet coverage.")).toBeVisible();
  await expect(page.getByText("Healthcare coverage.")).toBeVisible();
  await expect(page.getByText("2022-01 – now")).toBeVisible();
  await expect(page.getByText("I cover software and internet companies.")).toBeVisible();
  await expect(page.getByText("London Business School")).toBeVisible();
  expect(withDb((db) => db.prepare("SELECT count(*) AS n FROM work_history WHERE contact_id = ?").get(body.contactId))).toEqual({ n: 3 });
});

// ---------- whole profiles through the extension's own run (SPEC §9d, 2026-12-18) ----------

/** What LinkedIn's API is stood in for: a whole profile, in the newer shape. */
function wholeProfile(slug: string, description: string | null): unknown {
  return {
    included: [
      {
        $type: "com.linkedin.voyager.dash.identity.profile.Profile",
        entityUrn: `urn:li:fsd_profile:${slug}`,
        publicIdentifier: slug,
        // Everyone the run reads here was added with this surname.
        firstName: "E2E",
        lastName: "Backfill",
        summary: `About ${slug}.`,
        geoLocation: { "*geo": "urn:li:fsd_geo:1" },
        "*profilePositionGroups": "urn:li:collectionResponse:p",
      },
      { $type: "com.linkedin.voyager.dash.common.Geo", entityUrn: "urn:li:fsd_geo:1", defaultLocalizedName: "London, England, United Kingdom" },
      {
        $type: "com.linkedin.voyager.dash.identity.profile.Position",
        title: "Investment Banking Analyst",
        companyName: "E2E Bank",
        description,
        dateRange: { start: { month: 9, year: 2023 } },
      },
    ],
  };
}

type Run = { ok: boolean; error?: string; result?: { attempted: number; located: number; whole: number; gained: number; roles: number; mode: string; stopReason: string; warning: string | null } };
type Answer = { status?: number; body?: unknown };

/**
 * The extension as shipped — its worker, then its page script — on a page
 * served in place of linkedin.com, with `linkedIn` answering in LinkedIn's
 * place and Rolo reached through this test's own server (a page cannot be
 * given an extension's permissions). Nothing leaves the machine. The one
 * change: the four seconds between profiles are not waited out here.
 */
async function mountExtension(page: import("playwright/test").Page, request: import("playwright/test").APIRequestContext, linkedIn: (url: URL) => Answer) {
  const asked: string[] = [];
  await page.route("https://www.linkedin.com/**", (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/voyager/api/")) return route.fulfill({ contentType: "text/html; charset=utf-8", body: "<html><body><main>feed</main></body></html>" });
    asked.push(url.pathname + url.search);
    const answer = linkedIn(url);
    return route.fulfill({ status: answer.status ?? 200, contentType: "application/json", body: JSON.stringify(answer.body ?? {}) });
  });
  await page.route("https://rolo.test/**", async (route) => {
    const req = route.request();
    const res = await request.fetch(new URL(req.url()).pathname, { method: req.method(), headers: { authorization: req.headers().authorization ?? "", "content-type": "application/json" }, data: req.postData() ?? undefined });
    await route.fulfill({ status: res.status(), contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, body: await res.text() });
  });
  await page.context().addCookies([{ name: "JSESSIONID", value: "ajax:e2e", domain: "www.linkedin.com", path: "/" }]);
  await page.addInitScript((token) => {
    const noop = () => {};
    const w = window as unknown as Record<string, unknown>;
    // Kept across reloads of the stand-in page, as chrome.storage is.
    const store: Record<string, unknown> = { roloUrl: "https://rolo.test", token, ...JSON.parse(sessionStorage.getItem("ext-store") ?? "{}") };
    const listeners: ((msg: unknown, sender: unknown, respond: (v: unknown) => void) => unknown)[] = [];
    const send = (msg: unknown) =>
      new Promise((resolve) => {
        let open = false;
        for (const l of listeners) open = l(msg, {}, resolve) === true || open;
        if (!open) resolve(null);
      });
    w.chrome = {
      runtime: { onMessage: { addListener: (l: (typeof listeners)[number]) => listeners.push(l) }, sendMessage: send },
      storage: {
        local: {
          get: async (keys: unknown) => {
            if (typeof keys === "string") return { [keys]: store[keys] };
            if (Array.isArray(keys)) return Object.fromEntries(keys.map((k) => [k, store[k]]));
            return { ...(keys as Record<string, unknown>), ...Object.fromEntries(Object.keys(keys as object).filter((k) => k in store).map((k) => [k, store[k]])) };
          },
          set: async (patch: Record<string, unknown>) => {
            Object.assign(store, patch);
            sessionStorage.setItem("ext-store", JSON.stringify(store));
          },
        },
        onChanged: { addListener: noop },
      },
      action: { setBadgeBackgroundColor: async () => {}, setBadgeText: async () => {} },
      alarms: { get: async () => null, create: async () => {}, clear: async () => {}, onAlarm: { addListener: noop } },
      tabs: { query: async () => [], sendMessage: async () => null, create: async () => ({}), remove: async () => {}, reload: async () => {} },
    };
    w.__run = (type: string) => send({ type });
    w.__store = store;
  }, TOKEN);
  const worker = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
  const script = fs.readFileSync(path.join(__dirname, "../extension/content.js"), "utf8");
  expect(script).toContain("const PROFILE_DELAY_MS = 4000;");
  const load = async () => {
    await page.goto("https://www.linkedin.com/feed/");
    await page.addScriptTag({ content: `(() => {${worker}\n})();` });
    await page.addScriptTag({ content: script.replace("const PROFILE_DELAY_MS = 4000;", "const PROFILE_DELAY_MS = 20;") });
  };
  await load();
  return {
    asked,
    /** A new run in a freshly loaded tab, as the next day's would be. */
    reload: load,
    run: async () => (await page.evaluate(() => (window as unknown as { __run: (t: string) => Promise<unknown> }).__run("startEnrich"))) as Run,
    memory: async () => await page.evaluate(() => (window as unknown as { __store: { profileRequests?: { working: string | null; refusedFor: string | null; noneFor: string | null } } }).__store.profileRequests),
  };
}

/** People for the run to read; everyone already in the database is marked as read. */
function queueForReading(people: [name: string, slug: string][]): number[] {
  const now = Date.now();
  return withDb((db) => {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('linkedin_extension.token', ?)").run(JSON.stringify(TOKEN));
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('linkedin_enrich.enabled', 'true')").run();
    db.prepare("UPDATE contacts SET location_checked_at = ?, career_checked_at = ?").run(now - 2 * 86_400_000, now - 2 * 86_400_000);
    return people.map(([name, slug]) => {
      const id = Number(
        db
          .prepare("INSERT INTO contacts (first_name, last_name, display_name, title, company, created_at, updated_at) VALUES (?, 'Backfill', ?, 'Investment Banking Analyst', 'E2E Bank', ?, ?)")
          .run(name, `${name} Backfill`, now, now).lastInsertRowid
      );
      db.prepare("INSERT INTO contact_socials (contact_id, platform, url, source, created_at) VALUES (?, 'linkedin', ?, 'linkedin', ?)").run(id, `https://www.linkedin.com/in/${slug}`, now);
      return id;
    });
  });
}

const topOfProfile = (slug: string): unknown => ({
  included: [
    { $type: "com.linkedin.voyager.dash.identity.profile.Profile", publicIdentifier: slug, firstName: "E2E", lastName: "Backfill", geoLocation: { "*geo": "urn:li:fsd_geo:2" } },
    { $type: "com.linkedin.voyager.dash.common.Geo", entityUrn: "urn:li:fsd_geo:2", defaultLocalizedName: "Paris, Île-de-France, France" },
  ],
});

test("the extension's profile run finds the request that works, reads each person once, and Rolo keeps what they wrote", async ({ page, request }) => {
  const [tmt, plain, gone] = queueForReading([
    ["Tara", "e2e-tmt-in-role"],
    ["Paul", "e2e-plain"],
    ["Gina", "e2e-left-linkedin"],
  ]);
  // The first request Rolo names is one LinkedIn no longer serves; the
  // second returns whole profiles; one member has left.
  const ext = await mountExtension(page, request, (url) => {
    const slug = url.searchParams.get("memberIdentity") ?? "";
    if (url.search.includes("FullProfileWithEntities-93")) return { status: 400 };
    if (!url.search.includes("FullProfileWithEntities-35") || slug === "e2e-left-linkedin") return { status: 404 };
    return { body: wholeProfile(slug, slug === "e2e-tmt-in-role" ? "Technology, Media & Telecom (TMT) coverage: software and IT services." : null) };
  });

  const first = await ext.run();
  expect(first.error).toBeUndefined();
  expect(first.result).toMatchObject({ attempted: 3, whole: 2, gained: 2, roles: 2, mode: "career", stopReason: "every contact has been checked", warning: null });

  // The retired request was tried once, on the first person only; after
  // that one request per person, and never a second for anyone.
  expect(ext.asked.filter((u) => u.includes("FullProfileWithEntities-93"))).toHaveLength(1);
  expect(ext.asked.filter((u) => u.includes("FullProfileWithEntities-35"))).toHaveLength(3);
  expect(ext.asked.every((u) => u.startsWith("/voyager/api/identity/"))).toBe(true);
  expect(ext.asked).toHaveLength(4);
  expect(await ext.memory()).toMatchObject({ working: "dash-full-35", refusedFor: null });

  // What Rolo holds now.
  expect(withDb((db) => db.prepare("SELECT title, company, description, source FROM work_history WHERE contact_id = ?").all(tmt))).toEqual([
    { title: "Investment Banking Analyst", company: "E2E Bank", description: "Technology, Media & Telecom (TMT) coverage: software and IT services.", source: "linkedin_profile" },
  ]);
  expect(withDb((db) => db.prepare("SELECT id, location, career_checked_at IS NOT NULL AS read FROM contacts WHERE id IN (?, ?, ?) ORDER BY id").all(tmt, plain, gone))).toEqual([
    { id: tmt, location: "London, England, United Kingdom", read: 1 },
    { id: plain, location: "London, England, United Kingdom", read: 1 },
    // A member who left: looked for, nothing found, not asked again tomorrow.
    { id: gone, location: null, read: 1 },
  ]);

  // A second run the same day asks LinkedIn for nothing.
  const before = ext.asked.length;
  expect((await ext.run()).result).toMatchObject({ attempted: 0, stopReason: "every contact has been checked" });
  expect(ext.asked).toHaveLength(before);

  // And the owner sees it on the person's page.
  await page.goto(`/contacts/${tmt}`);
  await expect(page.getByText("Technology, Media & Telecom (TMT) coverage: software and IT services.")).toBeVisible();
  await expect(page.getByText("About e2e-tmt-in-role.")).toBeVisible();
});

test("when no request returns a whole profile the run says so, keeps filling in places, and does not ask again", async ({ page, request }) => {
  const ids = queueForReading([
    ["Ann", "e2e-card-1"],
    ["Bea", "e2e-card-2"],
    ["Cy", "e2e-card-3"],
    ["Dee", "e2e-card-4"],
  ]);
  // LinkedIn answers every request, but only ever with the top of the profile.
  const ext = await mountExtension(page, request, (url) => ({ body: topOfProfile(url.searchParams.get("memberIdentity") ?? url.pathname.split("/")[5] ?? "") }));

  const first = await ext.run();
  expect(first.error).toBeUndefined();
  expect(first.result).toMatchObject({ whole: 0, mode: "places" });
  expect(first.result?.warning).toMatch(/Career history could not be read/);
  expect(first.result?.warning).toMatch(/dash-full-93: answered without career sections/);
  expect(first.result?.attempted).toBe(4);
  // Three people were tried on every request Rolo names; nobody after them.
  expect(ext.asked.filter((u) => u.includes("FullProfileWithEntities"))).toHaveLength(6);
  expect(ext.asked.filter((u) => u.includes("/profileView"))).toHaveLength(3);
  // Places were still read for all four, and nobody's career is marked as read.
  expect(withDb((db) => db.prepare(`SELECT location, career_checked_at AS c FROM contacts WHERE id IN (${ids.join(",")})`).all())).toEqual(
    ids.map(() => ({ location: "Paris, Île-de-France, France", c: null }))
  );
  // What the answer was made of is kept for the fix; nothing it said.
  const kept = withDb((db) => db.prepare("SELECT status, error, report_json FROM sync_runs WHERE file_name LIKE 'profile-shape-%'").all()) as { status: string; error: string; report_json: string }[];
  expect(kept).toHaveLength(1);
  expect(kept[0].status).toBe("failed");
  expect(kept[0].report_json).not.toContain("e2e-card");

  // The next day: the same list from Rolo is not tried again.
  withDb((db) => db.prepare(`UPDATE contacts SET location_checked_at = NULL WHERE id = ?`).run(ids[0]));
  await ext.reload();
  const before = ext.asked.length;
  const second = await ext.run();
  expect(second.result).toMatchObject({ mode: "places", attempted: 1 });
  expect(second.result?.warning).toMatch(/Career history is not being read/);
  expect(ext.asked.slice(before).some((u) => u.includes("FullProfileWithEntities"))).toBe(false);
});

test("a refusal stops the run, and no other whole-profile request is tried because of it — then or later", async ({ page, request }) => {
  withDb((db) => db.prepare("DELETE FROM sync_runs WHERE file_name LIKE 'profile-shape-%'").run());
  const [id] = queueForReading([["Rae", "e2e-refused"]]);
  // The first request Rolo names is refused; the second would have worked.
  const ext = await mountExtension(page, request, (url) => {
    if (url.search.includes("FullProfileWithEntities-93")) return { status: 403 };
    if (url.search.includes("FullProfileWithEntities-35")) return { body: wholeProfile("e2e-refused", "Software coverage.") };
    if (url.search.includes("WebTopCardCore")) return { body: topOfProfile("e2e-refused") };
    return { status: 404 };
  });

  const first = await ext.run();
  expect(first.ok).toBe(false);
  expect(first.error).toMatch(/LinkedIn refused the request \(HTTP 403\)/);
  // One request, then nothing.
  expect(ext.asked).toHaveLength(1);
  expect(withDb((db) => db.prepare("SELECT career_checked_at AS c, location_checked_at AS l FROM contacts WHERE id = ?").get(id))).toEqual({ c: null, l: null });
  expect(await ext.memory()).toMatchObject({ working: null, refusedFor: "dash-full-93,dash-full-35,legacy-view" });

  // Another day: the request that would have worked is not tried on the
  // strength of the refusal. Places are read as they always were, and the
  // run says why career history is not.
  await ext.reload();
  const second = await ext.run();
  expect(second.result).toMatchObject({ whole: 0, mode: "places", attempted: 1 });
  expect(second.result?.warning).toMatch(/LinkedIn refused a request Rolo named/);
  expect(ext.asked.filter((u) => u.includes("FullProfileWithEntities"))).toHaveLength(1);
  expect(withDb((db) => db.prepare("SELECT location, career_checked_at AS c FROM contacts WHERE id = ?").get(id))).toEqual({ location: "Paris, Île-de-France, France", c: null });
});

test("when every whole-profile request fails outright, the run falls back to places instead of stopping", async ({ page, request }) => {
  withDb((db) => db.prepare("DELETE FROM sync_runs WHERE file_name LIKE 'profile-shape-%'").run());
  const ids = queueForReading([
    ["Eli", "e2e-fail-1"],
    ["Fay", "e2e-fail-2"],
    ["Gus", "e2e-fail-3"],
    ["Hal", "e2e-fail-4"],
  ]);
  // Found by review: plain errors on all three used to end the run with nothing remembered.
  const ext = await mountExtension(page, request, (url) => {
    if (url.search.includes("WebTopCardCore")) return { body: topOfProfile(url.searchParams.get("memberIdentity") ?? "") };
    return { status: url.search.includes("FullProfileWithEntities") ? 400 : 404 };
  });
  const first = await ext.run();
  expect(first.error).toBeUndefined();
  expect(first.result).toMatchObject({ mode: "places", whole: 0, attempted: 4, located: 1 });
  expect(first.result?.warning).toMatch(/dash-full-93: HTTP 400; dash-full-35: HTTP 400; legacy-view: HTTP 404/);
  // Three people tried on the three requests, then the fourth read the old way.
  expect(ext.asked.filter((u) => u.includes("FullProfileWithEntities"))).toHaveLength(6);
  expect(ext.asked.filter((u) => u.includes("WebTopCardCore"))).toHaveLength(1);
  expect(ext.asked).toHaveLength(10);
  // Nobody who got no answer is marked as anything.
  expect(withDb((db) => db.prepare(`SELECT location_checked_at IS NOT NULL AS l, career_checked_at AS c FROM contacts WHERE id IN (${ids.join(",")}) ORDER BY id`).all())).toEqual([
    { l: 0, c: null },
    { l: 0, c: null },
    { l: 0, c: null },
    { l: 1, c: null },
  ]);
  expect(await ext.memory()).toMatchObject({ working: null, noneFor: "dash-full-93,dash-full-35,legacy-view" });
});

test("a profile with nothing on it is marked as read only once a later one shows the reader still works", async ({ page, request }) => {
  const [before, withRole, after] = queueForReading([
    ["Ivy", "e2e-empty-before"],
    ["Jon", "e2e-has-role"],
    ["Kit", "e2e-empty-after"],
  ]);
  const emptyProfile = (slug: string): unknown => ({
    included: [{ $type: "com.linkedin.voyager.dash.identity.profile.Profile", publicIdentifier: slug, firstName: "E2E", lastName: "Backfill", "*profilePositionGroups": "urn:li:collectionResponse:none" }],
  });
  const ext = await mountExtension(page, request, (url) => {
    const slug = url.searchParams.get("memberIdentity") ?? "";
    if (!url.search.includes("FullProfileWithEntities-93")) return { status: 404 };
    return { body: slug === "e2e-has-role" ? wholeProfile(slug, "Industrials coverage.") : emptyProfile(slug) };
  });
  const run = await ext.run();
  expect(run.error).toBeUndefined();
  expect(run.result).toMatchObject({ attempted: 3, whole: 1, roles: 1, mode: "career" });
  expect(ext.asked).toHaveLength(3);
  expect(withDb((db) => db.prepare("SELECT id, career_checked_at IS NOT NULL AS read FROM contacts WHERE id IN (?, ?, ?) ORDER BY id").all(before, withRole, after))).toEqual([
    // Empty, and the next person read in full: that was about them.
    { id: before, read: 1 },
    { id: withRole, read: 1 },
    // Empty, and nothing after it to say the reader still works: asked again in a week.
    { id: after, read: 0 },
  ]);
});

test("an employer Rolo is unsure of waits on the Firms page for the owner's answer", async ({ page }) => {
  const now = Date.now();
  const [asked, kept] = withDb((db) => {
    const run = Number(db.prepare("INSERT INTO sync_runs (kind, status, started_at) VALUES ('linkedin_import', 'success', ?)").run(now).lastInsertRowid);
    return (["Uma", "Vic"] as const).map((name) => {
      const id = Number(
        db
          .prepare("INSERT INTO contacts (first_name, last_name, display_name, title, company, created_at, updated_at) VALUES (?, 'Unsure', ?, 'Consultant @ ClientCo E2E | on assignment', 'Agency E2E', ?, ?)")
          .run(name, `${name} Unsure`, now, now).lastInsertRowid
      );
      for (const field of ["title", "company"]) db.prepare("INSERT INTO contact_field_sources (contact_id, field, source, sync_run_id, updated_at) VALUES (?, ?, 'linkedin', ?, ?)").run(id, field, run, now);
      return id;
    });
  });

  await page.goto("/outreach/firms");
  const section = page.getByRole("region", { name: "Employers to check" });
  await expect(section.getByTestId("employer-check-row")).toHaveCount(2);
  if (process.env.E2E_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.E2E_SCREENSHOT_DIR, "firms-employers-to-check.png"), fullPage: true });

  const uma = section.getByTestId("employer-check-row").filter({ hasText: "Uma Unsure" });
  await expect(uma).toContainText("filed under Agency E2E");
  await uma.getByRole("button", { name: "Works at ClientCo E2E" }).click();
  await expect(section.getByTestId("employer-check-row")).toHaveCount(1);
  await section.getByTestId("employer-check-row").filter({ hasText: "Vic Unsure" }).getByRole("button", { name: "Keep as is" }).click();
  await expect(page.getByRole("region", { name: "Employers to check" })).toHaveCount(0);

  expect(withDb((db) => db.prepare("SELECT c.company, s.source FROM contacts c JOIN contact_field_sources s ON s.contact_id = c.id AND s.field = 'company' WHERE c.id = ?").get(asked))).toEqual({
    company: "ClientCo E2E",
    source: "user",
  });
  expect(withDb((db) => db.prepare("SELECT company FROM contacts WHERE id = ?").get(kept))).toEqual({ company: "Agency E2E" });
});
