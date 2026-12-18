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

describe("readEmployer — dashes (owner request 2026-12-18)", () => {
  const known = [{ name: "Citi" }, { name: "Houlihan Lokey" }, { name: "Perella Weinberg" }, { name: "Microsoft" }, { name: "Advent International" }];
  const noEmployer = (title: string) => readEmployer(fromHeadline(title, null), [], known);

  it("cuts a description off a company that came from a headline", () => {
    expect(readEmployer(fromHeadline("Managing Director", "Lazard - Global Head Natural Resources Investment Banking; Co-Head of European Energy"))).toMatchObject({ kind: "fix", company: "Lazard" });
    expect(readEmployer(fromHeadline("Managing Director", "Lazard"))).toBeNull();
  });

  it("leaves a dashed name alone when it is an acronym's full name, a short one, or the export file's", () => {
    expect(readEmployer(fromHeadline("Country Director - Peru", "AFD - Agence Française de Développement"))).toBeNull();
    expect(readEmployer(fromHeadline("Associate", "HPS - BlackRock"))).toBeNull();
    // A firm's own page can be called this; the export file gives it as it is, and nobody is asked about it.
    expect(readEmployer({ ...fromHeadline("Senior Director", "Insight Partners - Venture Capital & Private Equity"), companyFromHeadline: false })).toBeNull();
    // (A bar from the export file is still a question, as before.)
    expect(readEmployer({ ...fromHeadline("Analyst", "Acme | Group Strategy"), companyFromHeadline: false })).toMatchObject({ kind: "check", company: "Acme" });
  });

  it("offers the one firm Rolo already knows among a headline's parts, wherever it sits — and only offers", () => {
    expect(noEmployer("Citi - TMT")).toMatchObject({ kind: "check", company: "Citi" });
    expect(noEmployer("Director - Technology M&A - Houlihan Lokey")).toMatchObject({ kind: "check", company: "Houlihan Lokey" });
    expect(noEmployer("Partner - Financials & Technology - Perella Weinberg")).toMatchObject({ kind: "check", company: "Perella Weinberg" });
    expect(noEmployer("TMT Investment Banking Analyst | Advent International | LBS MFA23’")).toMatchObject({ kind: "check", company: "Advent International" });
  });

  it("offers nothing when no part is a known firm, when two are, or when the firm is one they left", () => {
    expect(noEmployer("Vice President - Technology M&A")).toBeNull();
    expect(noEmployer("Executive Director - Tech / Software M&A")).toBeNull();
    expect(noEmployer("Citi - Houlihan Lokey - Perella Weinberg")).toBeNull();
    expect(noEmployer("Chief Revenue Officer | Head of Sales | ex-Microsoft | Advisor")).toBeNull();
    // A part that only starts like the firm is not the firm, word for word.
    expect(noEmployer("Global Head - Houlihan Lokey Technology Group")).toBeNull();
    expect(noEmployer("Citizens Advice - Volunteer")).toBeNull();
    // Someone with an employer recorded is not second-guessed by this.
    expect(readEmployer(fromHeadline("Citi - TMT", "Barclays"), [], known)).toBeNull();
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
