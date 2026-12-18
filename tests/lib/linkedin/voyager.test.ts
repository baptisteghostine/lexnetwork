import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  linkedInUrlFromIdentifier,
  parseConnectionsResponse,
  firmOf,
  headlineParts,
  legacySplitHeadline,
  readHeadline,
  splitHeadline,
  voyagerToConnection,
} from "@/lib/linkedin/voyager";

const fixture = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "../../fixtures/linkedin-connections-page.json"),
    "utf8"
  )
) as unknown;

describe("parseConnectionsResponse", () => {
  const page = parseConnectionsResponse(fixture);

  it("finds every person in the payload", () => {
    expect(page.connections).toHaveLength(3);
    expect(page.connections.map((c) => c.publicIdentifier).sort()).toEqual([
      "ada-lovelace-1815",
      "alan-turing",
      "grace-hopper",
    ]);
  });

  it("lowercases identifiers so casing can't split one person into two", () => {
    const grace = page.connections.find((c) => c.firstName === "Grace");
    expect(grace?.publicIdentifier).toBe("grace-hopper");
  });

  it("ignores company entities in the same included array", () => {
    expect(
      page.connections.some((c) => c.publicIdentifier === "analytical-engines")
    ).toBe(false);
  });

  it("pairs the connection date with the right profile via URN", () => {
    const ada = page.connections.find((c) => c.firstName === "Ada");
    expect(ada?.connectedAt).toBe(1690000000000);
    const grace = page.connections.find((c) => c.firstName === "Grace");
    expect(grace?.connectedAt).toBe(1700000000000);
  });

  it("keeps a profile whose connection element carried no date", () => {
    const alan = page.connections.find((c) => c.firstName === "Alan");
    expect(alan).toBeDefined();
    expect(alan?.connectedAt).toBeNull();
  });

  it("falls back to `occupation` when `headline` is absent", () => {
    const alan = page.connections.find((c) => c.firstName === "Alan");
    expect(alan?.headline).toBe("Cryptanalyst @ Bletchley Park");
  });

  it("reads the reported total from paging", () => {
    expect(page.total).toBe(4);
  });

  it("returns empty rather than throwing on a drifted shape", () => {
    // The caller treats empty as a loud failure; the parser itself must not crash.
    expect(parseConnectionsResponse({ unexpected: true }).connections).toEqual([]);
    expect(parseConnectionsResponse(null).connections).toEqual([]);
    expect(parseConnectionsResponse([]).connections).toEqual([]);
  });

  it("deduplicates a profile repeated across the payload", () => {
    const doubled = {
      included: [
        { entityUrn: "a", firstName: "Ada", publicIdentifier: "ada" },
        { entityUrn: "b", lastName: "Lovelace", publicIdentifier: "ada" },
      ],
    };
    const parsed = parseConnectionsResponse(doubled);
    expect(parsed.connections).toHaveLength(1);
    // Merged rather than first-wins: the second copy supplied the surname.
    expect(parsed.connections[0].firstName).toBe("Ada");
    expect(parsed.connections[0].lastName).toBe("Lovelace");
  });

  it("skips records with an identifier but no name at all", () => {
    const nameless = { included: [{ publicIdentifier: "ghost" }] };
    expect(parseConnectionsResponse(nameless).connections).toEqual([]);
  });
});

describe("splitHeadline", () => {
  it("splits the common 'Title at Company' shape", () => {
    expect(splitHeadline("Principal Engineer at Analytical Engines")).toEqual({
      title: "Principal Engineer",
      company: "Analytical Engines",
    });
  });

  it("splits on '@' too", () => {
    expect(splitHeadline("Cryptanalyst @ Bletchley Park")).toEqual({
      title: "Cryptanalyst",
      company: "Bletchley Park",
    });
  });

  it("uses the last separator when a headline has several", () => {
    expect(splitHeadline("Looking at options at Acme")).toEqual({
      title: "Looking at options",
      company: "Acme",
    });
  });

  it("leaves an unsplittable headline whole rather than guessing", () => {
    expect(splitHeadline("Rear Admiral")).toEqual({
      title: "Rear Admiral",
      company: null,
    });
    expect(splitHeadline("Acme | Engineer")).toEqual({
      title: "Acme | Engineer",
      company: null,
    });
  });

  it("reads a headline in parts, and the first part that names a firm wins", () => {
    // Until 2026-12-18 the last "at" won, which filed this person under Imperial.
    expect(splitHeadline("TMT M&A @ Lazard | Economics & Data Science @ Imperial College London")).toEqual({
      title: "TMT M&A",
      company: "Lazard",
    });
    expect(splitHeadline("TMT Investment Banking at Goldman Sachs | INSEAD MBA | CFA Charterholder")).toEqual({
      title: "TMT Investment Banking",
      company: "Goldman Sachs",
    });
    expect(splitHeadline("Analyst at HSBC · LBS")).toEqual({ title: "Analyst", company: "HSBC" });
  });

  it("keeps what came before the part that names the firm", () => {
    expect(splitHeadline("Economics & Data Science | TMT M&A @ Lazard | Imperial")).toEqual({
      title: "Economics & Data Science | TMT M&A",
      company: "Lazard",
    });
  });

  it("does not take a firm someone left for their employer", () => {
    expect(splitHeadline("TMT IB at Lazard | Former Investment Associate at PPF, Citi IB")).toEqual({
      title: "TMT IB",
      company: "Lazard",
    });
    expect(splitHeadline("Former Investment Associate at PPF | TMT IB at Lazard")).toEqual({
      title: "Former Investment Associate at PPF | TMT IB",
      company: "Lazard",
    });
    expect(splitHeadline("Formerly VP at Acme")).toEqual({ title: "Formerly VP at Acme", company: null });
    // "Ex-" before a firm says where they were, not that this job is over.
    expect(splitHeadline("Ex-McKinsey consultant at Stripe")).toEqual({ title: "Ex-McKinsey consultant", company: "Stripe" });
  });

  it("lets a past role, a place of study and a non-firm stand back when several parts name something", () => {
    // Found by review: "first part wins" filed each of these under the wrong one.
    expect(splitHeadline("Ex-Analyst at Goldman Sachs | Associate at KKR").company).toBe("KKR");
    expect(splitHeadline("MSc Finance student at London Business School | Incoming IB Analyst at Goldman Sachs").company).toBe("Goldman Sachs");
    expect(splitHeadline("Alumnus at INSEAD | Partner at Dawn Capital").company).toBe("Dawn Capital");
    expect(splitHeadline("Good at numbers | Analyst at Lazard")).toEqual({ title: "Good at numbers | Analyst", company: "Lazard" });
    // Only study to go on: that is where they are.
    expect(splitHeadline("MSc student at LSE | BSc at Bocconi").company).toBe("LSE");
    // One firm named is the employer however the role is worded.
    expect(splitHeadline("MBA Candidate at INSEAD").company).toBe("INSEAD");
    expect(splitHeadline("Engineer at stripe").company).toBe("stripe");
  });

  it("says when it had to choose between two firms", () => {
    expect(readHeadline("Analyst at Lazard | Founder at Sidecar Labs")).toEqual({ title: "Analyst", company: "Lazard", certain: false });
    expect(readHeadline("TMT M&A @ Lazard | Economics @ Imperial College London").certain).toBe(true);
    expect(readHeadline("Analyst at Lazard | Mentor at Lazard").certain).toBe(true);
    expect(readHeadline("VP at Foo at Bar")).toEqual({ title: "VP at Foo", company: "Bar", certain: true });
    expect(readHeadline("MSc student at LSE | BSc at Bocconi").certain).toBe(false);
  });

  it("never takes a board seat for a job (owner, 2026-12-18)", () => {
    // An investor is an observer on a portfolio company's board; they work at the fund.
    expect(readHeadline("Partner at Index Ventures | Board Observer at Acme")).toEqual({ title: "Partner", company: "Index Ventures", certain: true });
    expect(readHeadline("Board Observer at Acme | Principal at Dawn Capital")).toMatchObject({ company: "Dawn Capital", certain: true });
    expect(readHeadline("Investor at Atomico | Board Member at Foo | Non-Executive Director at Bar | Trustee at Baz")).toMatchObject({ company: "Atomico", certain: true });
    expect(readHeadline("Analyst at Lazard | Board member at Charity X")).toMatchObject({ company: "Lazard", certain: true });
    // Named only as a board seat: no employer is read from it at all.
    expect(readHeadline("Growth investor | Board Observer at Acme")).toEqual({ title: "Growth investor | Board Observer at Acme", company: null, certain: true });
    expect(readHeadline("NED at Acme | Board Director at Globex").company).toBeNull();
    // Other things people list beside a job.
    for (const beside of ["Keynote Speaker at Web Summit", "Committee Member at BVCA", "Contributor at Forbes", "Shareholder at Monzo", "Mentor at Techstars"]) {
      expect(readHeadline(`${beside} | Associate at Verdane`).company, beside).toBe("Verdane");
      expect(readHeadline(beside).company, beside).toBeNull();
    }
    // …and a title that only sounds like one of them is still a job.
    expect(readHeadline("Member of Technical Staff at Anthropic").company).toBe("Anthropic");
    // An adviser stands back when a job is named, and counts when alone.
    expect(readHeadline("Advisor at Startup | Partner at Fund One")).toMatchObject({ company: "Fund One", certain: true });
    expect(readHeadline("Financial Advisor at Morgan Stanley").company).toBe("Morgan Stanley");
    expect(readHeadline("Senior Advisor at General Atlantic | Board Member at HSBC").company).toBe("General Atlantic");
  });

  it("remembers how a headline used to be read", () => {
    expect(legacySplitHeadline("TMT M&A @ Lazard | Economics @ Imperial College London")).toEqual({
      title: "TMT M&A @ Lazard | Economics",
      company: "Imperial College London",
    });
    expect(legacySplitHeadline("Analyst at Goldman Sachs | INSEAD MBA").company).toBe("Goldman Sachs | INSEAD MBA");
    expect(legacySplitHeadline("Rear Admiral")).toEqual({ title: "Rear Admiral", company: null });
    expect(legacySplitHeadline(null)).toEqual({ title: null, company: null });
  });

  it("does not split on 'at' inside a word", () => {
    expect(splitHeadline("Database Architect")).toEqual({
      title: "Database Architect",
      company: null,
    });
  });

  it("keeps the headline whole when a split would leave an empty side", () => {
    expect(splitHeadline("Engineer at ")).toEqual({
      title: "Engineer at",
      company: null,
    });
  });

  it("handles null and blank", () => {
    expect(splitHeadline(null)).toEqual({ title: null, company: null });
    expect(splitHeadline("   ")).toEqual({ title: null, company: null });
  });
});

describe("firmOf — the firm in a company text that carries more", () => {
  // Every string here is a company text as it stands in the owner's Rolo (2026-12-18).
  it("cuts a description that follows a dash", () => {
    const cut: [string, string][] = [
      ["Lazard - Global Head Natural Resources Investment Banking; Co-Head of European Energy, Power", "Lazard"],
      ["Insight Partners - Venture Capital & Private Equity", "Insight Partners"],
      ["Canaccord Genuity - Global Capital Markets", "Canaccord Genuity"],
      ["Quantile - An LSEG Business", "Quantile"],
      ["BNP Paribas CIB - CFA level 1 passed", "BNP Paribas CIB"],
      ["Minuba - Entrepreneur - Investor - Board Member", "Minuba"],
      ["thrad - Paid ads in LLMs", "thrad"],
      ["Amphasys - Advancing biological AI with cellular insights", "Amphasys"],
      ["Lazard – Global Head of Natural Resources", "Lazard"],
    ];
    for (const [text, firm] of cut) expect(firmOf(text), text).toBe(firm);
  });

  it("leaves an acronym with its full name", () => {
    for (const text of [
      "AFD - Agence Française de Développement",
      "EPFL - Swiss Federal Technology Institute of Lausanne",
      "KAIRA - Karlsruhe Intelligent Robotics Association",
      "CMN - Constructions Mécaniques de Normandie",
      "AIChE - American Institute of Chemical Engineers",
      "S.A.M.E. - Vins du Liban et Produits Orientaux",
    ]) {
      expect(firmOf(text), text).toBe(text);
    }
  });

  it("leaves a short tail, which is part of how the firm is called", () => {
    for (const text of ["Societe Generale - FORGE", "HPS - BlackRock", "RAISE - Private Equity", "Hines Associates - M&A", "Greater Paris University Hospitals - AP-HP", "NGE - BTP", "Geahchan Audit Firm - GAF"]) {
      expect(firmOf(text), text).toBe(text);
    }
  });

  it("never touches a hyphen inside a name", () => {
    for (const text of ["Simon-Kucher", "EY-Parthenon", "Paris 1 Panthéon-Sorbonne", "Migros-Gruppe / Groupe Migros / Migros", "EPFL- Member of watchmakers association", "Coca-Cola Europacific Partners plc group"]) {
      expect(firmOf(text), text).toBe(text);
    }
  });

  it("still drops what follows a bar, and then looks at the dash", () => {
    expect(firmOf("Goldman Sachs | INSEAD MBA | CFA Charterholder")).toBe("Goldman Sachs");
    expect(firmOf("Lazard - Global Head of Natural Resources | Board Member")).toBe("Lazard");
    expect(firmOf("AFD - Agence Française de Développement | Paris")).toBe("AFD - Agence Française de Développement");
    expect(firmOf("Jefferies")).toBe("Jefferies");
  });

  it("is what a headline's company is read through", () => {
    expect(readHeadline("Managing Director at Lazard - Global Head Natural Resources Investment Banking; Co-Head of European Energy")).toEqual({
      title: "Managing Director",
      company: "Lazard",
      certain: true,
    });
    expect(readHeadline("Country Director - Peru at AFD - Agence Française de Développement").company).toBe("AFD - Agence Française de Développement");
    expect(readHeadline("Director - TMT at Rothschild & Co")).toEqual({ title: "Director - TMT", company: "Rothschild & Co", certain: true });
  });

  it("does not guess where the firm is in a headline with no 'at'", () => {
    for (const headline of ["Citi - TMT", "Director - Technology M&A - Houlihan Lokey", "Vice President - Technology M&A", "PJT Partners - LBS MFA’26"]) {
      expect(readHeadline(headline), headline).toEqual({ title: headline, company: null, certain: true });
    }
    expect(headlineParts("Director - Technology M&A - Houlihan Lokey | LBS")).toEqual(["Director", "Technology M&A", "Houlihan Lokey", "LBS"]);
  });
});

describe("linkedInUrlFromIdentifier", () => {
  it("builds the canonical profile URL, lowercased and encoded", () => {
    expect(linkedInUrlFromIdentifier("Ada-Lovelace")).toBe(
      "https://www.linkedin.com/in/ada-lovelace"
    );
    expect(linkedInUrlFromIdentifier("josé-garcía")).toBe(
      "https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa"
    );
  });
});

describe("voyagerToConnection", () => {
  it("produces the shared LinkedInConnection row with the profile URL as identity", () => {
    const row = voyagerToConnection({
      publicIdentifier: "ada-lovelace",
      firstName: "Ada",
      lastName: "Lovelace",
      headline: "Principal Engineer at Analytical Engines",
      connectedAt: 1690000000000,
    });
    expect(row.profileUrlRaw).toBe("https://www.linkedin.com/in/ada-lovelace");
    // Normalized identity key — what the import engine's rung-0 match uses.
    expect(row.profileUrl).toBe("linkedin.com/in/ada-lovelace");
    expect(row.firstName).toBe("Ada");
    expect(row.lastName).toBe("Lovelace");
    expect(row.position).toBe("Principal Engineer");
    expect(row.company).toBe("Analytical Engines");
    expect(row.connectedOn).toBe("2023-07-22");
  });

  it("carries no email — Voyager connections have none", () => {
    // This is why profile-URL matching has to be rung 0 of the identity ladder:
    // without it every weekly sync would re-create the same people.
    const row = voyagerToConnection({
      publicIdentifier: "ada-lovelace",
      firstName: "Ada",
      lastName: null,
      headline: null,
      connectedAt: null,
    });
    expect(row.email).toBeNull();
    expect(row.firstName).toBe("Ada");
    expect(row.lastName).toBe("");
    expect(row.position).toBeNull();
    expect(row.company).toBeNull();
    expect(row.connectedOn).toBeNull();
  });
});
