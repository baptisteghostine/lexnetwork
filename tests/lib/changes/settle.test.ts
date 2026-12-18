import { describe, expect, it } from "vitest";

import { CHANGE_SHELF_LIFE_DAYS, isRelevantChange, settleReason } from "@/lib/changes/settle";
import { houseKey, planConnection, sameHouse, type LinkedInSnapshot } from "@/lib/imports/linkedin-plan";
import type { LinkedInConnection } from "@/lib/imports/linkedin";

// SPEC §5 (2026-12-18): which detected job changes stay a reason to
// reach out, and which were never a move.

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 18);

describe("sameHouse", () => {
  it("sees one firm behind a reworded headline", () => {
    // The three from the owner's Today page.
    expect(sameHouse("Dawn Capital", "Dawn Capital & Founder of AI Engine")).toBe(true);
    expect(sameHouse("Luminance | Legal-Grade™ AI", "Luminance | Contract Intelligence")).toBe(true);
    expect(sameHouse("Project A | DeepTech and DefenceTech", "Project A | DeepTech & DefenceTech")).toBe(true);
    expect(sameHouse("Goldman Sachs", "Goldman Sachs International")).toBe(true);
    expect(sameHouse("Rothschild & Co.", "Rothschild and Co")).toBe(true);
  });

  it("sees the firm behind a description after a dash, and not behind an acronym's full name", () => {
    expect(sameHouse("Lazard - Global Head Natural Resources Investment Banking", "Lazard")).toBe(true);
    expect(sameHouse("Insight Partners - Venture Capital & Private Equity", "Insight Partners")).toBe(true);
    expect(houseKey("Lazard - Global Head Natural Resources Investment Banking")).toBe("lazard");
    // Left whole, so compared whole.
    expect(houseKey("AFD - Agence Française de Développement")).toBe("afd agence française de développement");
    expect(sameHouse("HPS - BlackRock", "BlackRock")).toBe(false);
  });

  it("still sees a move", () => {
    expect(sameHouse("Scriba | AUB ’26 CCE", "tradias | AUB ’26 CCE")).toBe(false);
    expect(sameHouse("Sidley Austin", "J.P. Morgan")).toBe(false);
    expect(sameHouse("Citi", "Citizens Bank")).toBe(false);
    expect(sameHouse("", "Acme")).toBe(false);
  });

  it("does not take a one-word name for the longer firm that starts with it", () => {
    // Found by review: each of these is a move between two firms.
    for (const [a, b] of [["Bain", "Bain Capital"], ["Apollo", "Apollo Hospitals"], ["Meta", "Meta Financial Group"], ["Capital", "Capital One"], ["Oxford", "Oxford Economics"], ["First", "First Republic"]]) {
      expect(sameHouse(a, b), `${a} / ${b}`).toBe(false);
    }
    // …unless all that follows is a legal form or a place.
    expect(sameHouse("Lazard", "Lazard Ltd")).toBe(true);
    expect(sameHouse("Rothschild", "Rothschild and Co")).toBe(true);
    expect(sameHouse("Evercore", "Evercore International")).toBe(true);
  });

  it("keys on the part before the first bar", () => {
    expect(houseKey("Goldman Sachs | INSEAD MBA | CFA Charterholder")).toBe("goldman sachs");
    expect(houseKey("Acme, Inc.")).toBe("acme");
  });
});

describe("settleReason", () => {
  const fresh = NOW - 3 * DAY;

  it("clears a firm reworded", () => {
    expect(settleReason({ field: "company", oldValue: "Dawn Capital", newValue: "Dawn Capital & Founder of AI Engine", detectedAt: fresh, runKind: "linkedin_extension_sync" }, NOW)).toBe("reworded");
  });

  it("clears a headline compared against a title, from before the headline rule", () => {
    expect(settleReason({ field: "title", oldValue: "Analyst", newValue: "Jefferies | London Business School", detectedAt: fresh, runKind: "linkedin_voyager_sync" }, NOW)).toBe("headline_title");
    // A title that moved in the export file's Position column is a real one.
    expect(settleReason({ field: "title", oldValue: "Analyst", newValue: "Associate", detectedAt: fresh, runKind: "linkedin_import" }, NOW)).toBeNull();
    // A run no longer on record proves nothing.
    expect(settleReason({ field: "title", oldValue: "Analyst", newValue: "Associate", detectedAt: fresh, runKind: null }, NOW)).toBeNull();
  });

  it("lets a move go once it is past its shelf life, and not a day before", () => {
    const move = { field: "company", oldValue: "Sidley Austin", newValue: "J.P. Morgan", runKind: "linkedin_extension_sync" };
    expect(settleReason({ ...move, detectedAt: NOW - CHANGE_SHELF_LIFE_DAYS * DAY }, NOW)).toBeNull();
    expect(settleReason({ ...move, detectedAt: NOW - (CHANGE_SHELF_LIFE_DAYS + 1) * DAY }, NOW)).toBe("expired");
  });

  it("keeps a recent move", () => {
    expect(settleReason({ field: "company", oldValue: "Starling Bank", newValue: "Lockwood", detectedAt: fresh, runKind: "linkedin_extension_sync" }, NOW)).toBeNull();
    expect(settleReason({ field: "company", oldValue: null, newValue: "Lockwood", detectedAt: fresh, runKind: null }, NOW)).toBeNull();
  });
});

describe("isRelevantChange", () => {
  const stranger = { everInteracted: false, starred: false, onCadence: false, inGroup: false, atTrackedFirm: false };

  it("folds a stranger at a firm the owner does not follow", () => {
    expect(isRelevantChange(stranger)).toBe(false);
  });

  it("shows anyone the owner knows, and anyone at a followed firm", () => {
    for (const key of Object.keys(stranger) as (keyof typeof stranger)[]) {
      expect(isRelevantChange({ ...stranger, [key]: true })).toBe(true);
    }
  });
});

describe("planConnection — the same firm reworded is not a move", () => {
  const row = (company: string | null): LinkedInConnection => ({
    firstName: "Zoe",
    lastName: "Qin",
    profileUrl: "linkedin.com/in/zoe",
    profileUrlRaw: "https://www.linkedin.com/in/zoe",
    email: null,
    company,
    position: "Principal",
    titleFromHeadline: true,
    connectedOn: null,
    location: null,
  });
  const stored = (company: string, source: string | undefined = "linkedin"): LinkedInSnapshot => ({
    contactId: 1,
    values: { first_name: "Zoe", last_name: "Qin", company, title: "Principal", location: null },
    provenance: source ? { company: source } : {},
  });

  it("writes nothing and reports nothing when the headline grows", () => {
    const plan = planConnection(row("Dawn Capital & Founder of AI Engine"), stored("Dawn Capital"));
    expect(plan.changes).toEqual([]);
    expect(plan.writes).toEqual([]);
    expect(plan.status).toBe("unchanged");
  });

  it("takes the plainer spelling without calling it a move", () => {
    const plan = planConnection(row("Goldman Sachs"), stored("Goldman Sachs | INSEAD MBA | CFA Charterholder"));
    expect(plan.changes).toEqual([]);
    expect(plan.writes).toEqual([{ field: "company", value: "Goldman Sachs" }]);
  });

  it("does not trade a fuller name for a shorter one", () => {
    const plan = planConnection(row("Goldman Sachs"), stored("Goldman Sachs International"));
    expect(plan.writes).toEqual([]);
    expect(plan.changes).toEqual([]);
  });

  it("corrects a headline that used to be read differently, without calling it a move", () => {
    // Stored is what the old reader made of this very headline.
    const headline = "TMT M&A @ Lazard | Economics @ Imperial College London";
    const plan = planConnection({ ...row("Lazard"), headline }, stored("Imperial College London"));
    expect(plan.changes).toEqual([]);
    expect(plan.writes).toEqual([{ field: "company", value: "Lazard" }]);
    expect(plan.reread).toBe(true);
    // …but leaves it, for the owner, when the headline names two firms they could be at.
    const two = planConnection({ ...row("Lazard"), headline: "Analyst at Lazard | Founder at Sidecar Labs" }, stored("Sidecar Labs"));
    expect(two.writes).toEqual([]);
    expect(two.changes).toEqual([]);
    expect(two.reread).toBeUndefined();
    // A board seat the old reader took for the employer is corrected like any other misreading.
    const seat = planConnection({ ...row("Index Ventures"), headline: "Partner at Index Ventures | Board Observer at Acme" }, stored("Acme"));
    expect(seat.writes).toEqual([{ field: "company", value: "Index Ventures" }]);
    expect(seat.changes).toEqual([]);
    expect(seat.reread).toBe(true);
    // …and what the owner typed is not rewritten by it.
    expect(planConnection({ ...row("Lazard"), headline }, stored("Imperial College London", "user")).writes).toEqual([]);
  });

  it("a new headline is still a move", () => {
    const plan = planConnection({ ...row("Evercore"), headline: "VP at Evercore" }, stored("Lazard"));
    expect(plan.changes).toEqual([{ field: "company", old: "Lazard", new: "Evercore" }]);
    expect(plan.reread).toBeUndefined();
  });

  it("cuts a description off the company on the next sync, with no job change", () => {
    const headline = "Managing Director at Lazard - Global Head Natural Resources Investment Banking";
    const plan = planConnection({ ...row("Lazard"), headline }, stored("Lazard - Global Head Natural Resources Investment Banking"));
    expect(plan.writes).toEqual([{ field: "company", value: "Lazard" }]);
    expect(plan.changes).toEqual([]);
    // An acronym's full name is read the same as it always was: nothing to do.
    const afd = "AFD - Agence Française de Développement";
    expect(planConnection({ ...row(afd), headline: `Country Director - Peru at ${afd}` }, stored(afd)).writes).toEqual([]);
  });

  it("neither rewrites nor disputes what the owner typed", () => {
    const plan = planConnection(row("Goldman Sachs"), stored("Goldman Sachs International", "user"));
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("still reports a real move", () => {
    const plan = planConnection(row("Lockwood"), stored("Starling Bank"));
    expect(plan.changes).toEqual([{ field: "company", old: "Starling Bank", new: "Lockwood" }]);
  });
});
