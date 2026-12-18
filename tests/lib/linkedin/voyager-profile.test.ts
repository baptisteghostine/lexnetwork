import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { FULL_PROFILE_REQUESTS, parseVoyagerProfile, payloadSketch } from "@/lib/linkedin/voyager-profile";

// SPEC §9d, career history (2026-12-18): reading a whole profile out of
// the response LinkedIn's own web app asks for.

const fixture = (name: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../../fixtures/linkedin-profiles", name), "utf8"));

describe("parseVoyagerProfile — the newer shape", () => {
  const p = parseVoyagerProfile(fixture("dash-full.json"), "maya-okafor");

  it("knows it is a whole profile", () => {
    expect(p.shape).toBe("full");
  });

  it("reads each role once, with what the person wrote under it", () => {
    expect(p.roles).toHaveLength(2);
    expect(p.roles[0]).toEqual({
      company: "Lazard",
      title: "Investment Banking Analyst",
      startDate: "2024-07",
      endDate: null,
      isCurrent: true,
      description: "TMT M&A. Software and internet coverage.\n- Sell-side of a UK vertical software business\n- Buy-side work for a European payments group",
    });
  });

  it("finds an employer that is only referred to", () => {
    expect(p.roles[1]).toMatchObject({ company: "Rothschild & Co", title: "Summer Analyst", startDate: "2023-06", endDate: "2023-08", isCurrent: false, description: null });
  });

  it("leaves out volunteering, projects, certificates and honours", () => {
    expect(p.roles.map((r) => r.company)).toEqual(["Lazard", "Rothschild & Co"]);
  });

  it("reads schools, by name or by reference", () => {
    expect(p.schools).toEqual([
      { school: "Imperial College London", degree: "MSc", field: "Finance", startYear: 2022, endYear: 2023 },
      { school: "University of Warwick", degree: "BSc", field: "Economics", startYear: 2019, endYear: 2022 },
    ]);
  });

  it("keeps the About text, with its paragraphs and without runs of blank lines", () => {
    expect(p.about).toBe(
      "Analyst in Lazard's London office.\n\nI work on sell-side and buy-side mandates across Technology, Media & Telecom, mostly software and internet.\n\nPreviously at Imperial."
    );
  });

  it("takes the person's own place, not one of their roles'", () => {
    expect(p.location).toBe("London, England, United Kingdom");
  });

  it("reads the same person under a renamed address when the response is about one person", () => {
    expect(parseVoyagerProfile(fixture("dash-full.json"), "maya-okafor-old").about).toContain("Technology, Media & Telecom");
  });
});

describe("parseVoyagerProfile — the older shape", () => {
  const p = parseVoyagerProfile(fixture("legacy-view.json"), "tomas-reyes");

  it("reads roles dated with timePeriod", () => {
    expect(p.shape).toBe("full");
    expect(p.roles).toEqual([
      {
        company: "Houlihan Lokey",
        title: "Associate",
        startDate: "2022-01",
        endDate: null,
        isCurrent: true,
        description: "FinTech group. Payments, lending and capital markets technology.",
      },
      { company: "Houlihan Lokey", title: "Analyst", startDate: "2019-09", endDate: "2021-12", isCurrent: false, description: null },
    ]);
  });

  it("reads the school and the place kept on the profile itself", () => {
    expect(p.schools).toEqual([{ school: "IE Business School", degree: "Master in Finance", field: null, startYear: 2018, endYear: 2019 }]);
    // The identifier is on the nested mini-profile; the About text and
    // the place are on the record around it.
    expect(p.location).toBe("London, England, United Kingdom");
    expect(p.about).toBe("Coverage of European fintech.");
  });
});

describe("parseVoyagerProfile — what is not a whole profile", () => {
  it("calls the top of a profile a card and takes no career from it", () => {
    const p = parseVoyagerProfile(fixture("top-card.json"), "maya-okafor");
    expect(p.shape).toBe("card");
    expect(p.roles).toEqual([]);
    expect(p.schools).toEqual([]);
    expect(p.location).toBe("London, England, United Kingdom");
    expect(p.headline).toBe("Investment Banking Analyst at Lazard");
  });

  it("tells an empty profile from a response without sections", () => {
    const p = parseVoyagerProfile(fixture("dash-empty.json"), "sam-quiet");
    expect(p.shape).toBe("full");
    expect(p.roles).toEqual([]);
    expect(p.about).toBeNull();
  });

  it("reads nothing, and says card, from a response of another kind", () => {
    for (const payload of [null, "text", [], {}, { included: [{ foo: 1 }] }, JSON.parse(fs.readFileSync(path.join(__dirname, "../../fixtures/linkedin-connections-page.json"), "utf8"))]) {
      const p = parseVoyagerProfile(payload, "anyone");
      expect(p.shape).toBe("card");
      expect(p.roles).toEqual([]);
      expect(p.about).toBeNull();
    }
  });

  it("does not take the About text of someone else the response mentions", () => {
    const payload = {
      included: [
        { publicIdentifier: "a-person", firstName: "A", lastName: "Person", summary: "Mine.", "*profilePositionGroups": "x" },
        { publicIdentifier: "b-person", firstName: "B", lastName: "Person", summary: "Somebody else's." },
      ],
    };
    expect(parseVoyagerProfile(payload, "a-person").about).toBe("Mine.");
    expect(parseVoyagerProfile(payload, "c-person").about).toBeNull();
  });

  it("bounds long text", () => {
    const payload = {
      included: [
        { publicIdentifier: "x", firstName: "X", summary: "a".repeat(5000), "*profilePositionGroups": "x" },
        { title: "Analyst", companyName: "Acme", dateRange: { start: { year: 2020 } }, description: "b".repeat(5000) },
        { title: "Intern", companyName: "Acme", dateRange: { start: { year: 2019 }, end: { year: 2019 } } },
      ],
    };
    const p = parseVoyagerProfile(payload, "x");
    expect(p.about).toHaveLength(2000);
    expect(p.roles[0].description).toHaveLength(1500);
    expect(p.roles[0].startDate).toBe("2020");
  });
});

describe("payloadSketch", () => {
  it("keeps what a response was made of and nothing it said", () => {
    const sketch = payloadSketch(fixture("dash-full.json"));
    expect(sketch.types).toContain("com.linkedin.voyager.dash.identity.profile.Position");
    expect(sketch.keys).toContain("companyName");
    const text = JSON.stringify(sketch);
    for (const said of ["Maya", "Okafor", "Lazard", "TMT", "London", "maya-okafor", "urn:li"]) expect(text).not.toContain(said);
  });
});

describe("FULL_PROFILE_REQUESTS", () => {
  it("only names paths under LinkedIn's own API, each with a place for the identifier", () => {
    expect(FULL_PROFILE_REQUESTS.length).toBeGreaterThan(0);
    for (const r of FULL_PROFILE_REQUESTS) {
      expect(r.path.startsWith("/voyager/api/")).toBe(true);
      expect(r.path).toContain("{id}");
      expect(r.path).not.toContain("..");
    }
    expect(new Set(FULL_PROFILE_REQUESTS.map((r) => r.key)).size).toBe(FULL_PROFILE_REQUESTS.length);
  });
});
