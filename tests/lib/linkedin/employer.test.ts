import { describe, expect, it } from "vitest";

import { readEmployer, type EmployerEvidence } from "@/lib/linkedin/employer";

// SPEC §9g (2026-12-18): reading the employer back out of what a
// misread headline left in a contact's title and company.

const fromHeadline = (title: string | null, company: string | null): EmployerEvidence => ({
  title,
  company,
  titleFromHeadline: true,
  companyFromHeadline: company !== null,
  sameHeadline: true,
  companyOwned: false,
});

describe("readEmployer — clear enough to correct", () => {
  it("takes the firm the headline leads with over a school named later", () => {
    const r = readEmployer(fromHeadline("TMT M&A @ Lazard | Economics & Data Science", "Imperial College London"));
    expect(r).toMatchObject({ kind: "fix", company: "Lazard" });
    expect(r?.because).toContain("Imperial College London");
  });

  it("takes it over a former employer named later", () => {
    expect(readEmployer(fromHeadline("TMT IB at Lazard | Former Investment Associate", "PPF, Citi IB"))).toMatchObject({ kind: "fix", company: "Lazard" });
  });

  it("cuts the rest of the headline off a company", () => {
    expect(readEmployer(fromHeadline("TMT Investment Banking", "Goldman Sachs | INSEAD MBA | CFA Charterholder"))).toMatchObject({ kind: "fix", company: "Goldman Sachs" });
    expect(readEmployer(fromHeadline("Investment Banking Analyst", "HSBC | LBS"))).toMatchObject({ kind: "fix", company: "HSBC" });
  });

  it("is satisfied once corrected", () => {
    expect(readEmployer(fromHeadline("TMT M&A @ Lazard | Economics & Data Science", "Lazard"))).toBeNull();
    expect(readEmployer(fromHeadline("TMT Investment Banking", "Goldman Sachs"))).toBeNull();
  });

  it("does not mistake the same house for a disagreement", () => {
    expect(readEmployer(fromHeadline("Analyst at Goldman Sachs | LBS", "Goldman Sachs International"))).toBeNull();
  });
});

describe("readEmployer — only the owner can say", () => {
  it("asks when the title or the company did not come from a headline", () => {
    const typed = { ...fromHeadline("Consultant @ ClientCo | on assignment", "Accenture"), titleFromHeadline: false, companyFromHeadline: false };
    expect(readEmployer(typed)).toMatchObject({ kind: "check", company: "ClientCo" });
    const zip = { ...fromHeadline("Analyst", "Acme | Group Strategy"), companyFromHeadline: false };
    expect(readEmployer(zip)).toMatchObject({ kind: "check", company: "Acme" });
  });

  it("reads a later part exactly as a fresh headline would be read", () => {
    expect(readEmployer(fromHeadline("Economics & Data Science | TMT M&A @ Lazard | MSc", "Imperial College London"))).toMatchObject({ kind: "fix", company: "Lazard" });
  });

  it("puts the headline back together before reading it", () => {
    // Found by review: the title alone still holds an "at" that never named the employer.
    expect(readEmployer(fromHeadline("VP at Foo", "Bar"))).toBeNull();
    expect(readEmployer(fromHeadline("Head of Growth at Scale", "Stripe | Angel investor"))).toMatchObject({ kind: "fix", company: "Stripe" });
    expect(readEmployer(fromHeadline("Investment Banking at Goldman Sachs, previously", "Lazard"))).toBeNull();
  });

  it("leaves someone where they are when the other firm is one they left, or where they study", () => {
    expect(readEmployer(fromHeadline("Ex-Analyst at Goldman Sachs | Associate", "KKR"))).toBeNull();
    expect(readEmployer(fromHeadline("MSc Finance student at London Business School | Incoming IB Analyst", "Goldman Sachs"))).toBeNull();
    expect(readEmployer(fromHeadline("Alumnus at INSEAD | Partner", "Dawn Capital"))).toBeNull();
    expect(readEmployer(fromHeadline("Good at numbers | Analyst", "Lazard"))).toBeNull();
  });

  it("asks when the headline names two firms the person could be at", () => {
    expect(readEmployer(fromHeadline("Analyst at Lazard | Founder", "Sidecar Labs"))).toMatchObject({ kind: "check", company: "Lazard" });
  });

  it("moves an investor from the board they sit on to the fund they work at", () => {
    expect(readEmployer(fromHeadline("Partner at Index Ventures | Board Observer", "Acme"))).toMatchObject({ kind: "fix", company: "Index Ventures" });
    expect(readEmployer(fromHeadline("Analyst at Lazard | Board member", "Charity X"))).toMatchObject({ kind: "fix", company: "Lazard" });
    // Read from the board seat alone, there is nothing better to put in its place.
    expect(readEmployer(fromHeadline("Growth investor | Board Observer", "Acme"))).toBeNull();
  });

  it("asks when the title and the company are from two different headlines", () => {
    // The title is kept from the first headline seen; the company follows
    // each later one. Here the person has moved on to Evercore since.
    const later = { ...fromHeadline("TMT M&A @ Lazard | Economics & Data Science", "Evercore"), sameHeadline: false };
    expect(readEmployer(later)).toMatchObject({ kind: "check", company: "Lazard" });
    // The rest of a headline on the company is cut off either way: that reads the company alone.
    const tail = { ...fromHeadline("Analyst", "Evercore | LBS MiF"), sameHeadline: false };
    expect(readEmployer(tail)).toMatchObject({ kind: "fix", company: "Evercore" });
  });

  it("asks when the headline only mentions a firm the owner follows", () => {
    const firms = [{ name: "Lazard" }, { name: "Citi" }];
    expect(readEmployer(fromHeadline("Lazard TMT M&A | Imperial", "Imperial College London"), firms)).toMatchObject({ kind: "check", company: "Lazard" });
    expect(readEmployer(fromHeadline("Lazard TMT M&A", null), firms)).toMatchObject({ kind: "check", company: "Lazard" });
    // Whole words: "Citizens" does not mention Citi.
    expect(readEmployer(fromHeadline("Citizens Advice volunteer", "Imperial College London"), firms)).toBeNull();
  });

  it("does not take a firm someone left for where they are", () => {
    const firms = [{ name: "Lazard" }, { name: "Goldman Sachs" }];
    expect(readEmployer(fromHeadline("Founder | ex-Lazard", "Stealth"), firms)).toBeNull();
    expect(readEmployer(fromHeadline("Building in fintech, formerly Goldman Sachs", "Stealth"), firms)).toBeNull();
    expect(readEmployer(fromHeadline("Former Analyst at Lazard | now building", "Stealth"), firms)).toBeNull();
  });
});

describe("readEmployer — left alone", () => {
  it("never questions what the owner set, or cleared", () => {
    expect(readEmployer({ ...fromHeadline("TMT M&A @ Lazard | Economics", "Imperial College London"), companyOwned: true })).toBeNull();
    expect(readEmployer({ ...fromHeadline("TMT M&A @ Lazard | Economics", null), companyOwned: true })).toBeNull();
  });

  it("has nothing to say about a plain title", () => {
    expect(readEmployer(fromHeadline("Investment Banking Analyst", "Jefferies"))).toBeNull();
    expect(readEmployer(fromHeadline(null, "Jefferies"))).toBeNull();
    expect(readEmployer(fromHeadline("Student", null))).toBeNull();
  });
});
