// Reading a contact's current employer back out of what a headline left
// behind (SPEC §9g, owner request 2026-12-18). Pure.
//
// Until 2026-12-18 a headline was split at its last "at": "TMT M&A @
// Lazard | Economics & Data Science @ Imperial College London" filed the
// person under Imperial, and "TMT IB at Goldman Sachs | INSEAD MBA | CFA"
// made "Goldman Sachs | INSEAD MBA | CFA" a company. The headline itself
// was never stored — but its two halves were, as title and company, so
// the misreading can be undone exactly where both halves came from one
// headline. Anything short of that is a question for the owner, not a fix.

import { houseKey, sameHouse } from "@/lib/imports/linkedin-plan";
import { firmOf, HEADLINE_SEGMENT, headlineParts, readHeadline, saysLeft } from "@/lib/linkedin/voyager";

export type EmployerEvidence = {
  title: string | null;
  company: string | null;
  /** The stored title was cut from a LinkedIn headline. */
  titleFromHeadline: boolean;
  /** The stored company was cut from a LinkedIn headline. */
  companyFromHeadline: boolean;
  /**
   * Both were written by the same run, so they are the two halves of one
   * headline. A title is kept from the first headline seen while the
   * company follows every later one, so without this the title may be
   * naming a firm the person has since left.
   */
  sameHeadline: boolean;
  /** The company was set — or cleared — by the owner, or by a source that is not LinkedIn: it stands. */
  companyOwned: boolean;
};

export type EmployerReading = {
  /** 'fix' = both halves came from one headline and it reads one way; 'check' = the owner decides. */
  kind: "fix" | "check";
  company: string;
  /** One line, in words the owner can read on a page. */
  because: string;
};

/** A firm the owner follows, as a name and the words that find it in a title. */
export type KnownFirm = { name: string };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "ex-Goldman Sachs", "formerly Lazard": a firm they left is not where they are. */
const LEFT_BEFORE = /(?:\bex[\s-]|\bformer(?:ly)?\s|\bpreviously\s|\bprev\.?\s|\bpast\s)(?:[\p{L}&.'-]+\s){0,2}$/iu;

const firmPatterns = new Map<string, RegExp>();

/** The first known firm a title names as whole words, unless it is named as a past one. */
function firmNamedIn(title: string, firms: KnownFirm[]): string | null {
  let best: { name: string; at: number } | null = null;
  for (const firm of firms) {
    const name = firm.name.trim();
    if (name.length < 3) continue;
    let pattern = firmPatterns.get(name);
    if (!pattern) {
      pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`, "iu");
      firmPatterns.set(name, pattern);
    }
    const m = pattern.exec(title);
    if (!m) continue;
    if (LEFT_BEFORE.test(title.slice(0, m.index))) continue;
    if (best === null || m.index < best.at || (m.index === best.at && name.length > best.name.length)) best = { name, at: m.index };
  }
  return best?.name ?? null;
}

/**
 * What a contact's stored title and company say about where they work
 * now, when that differs from the stored company. Null when the two
 * agree, when there is nothing to read, or when the owner set the company.
 */
export function readEmployer(e: EmployerEvidence, trackedFirms: KnownFirm[] = [], knownEmployers: KnownFirm[] = []): EmployerReading | null {
  if (e.companyOwned) return null;
  const company = e.company?.replace(/\s+/g, " ").trim() || null;
  const title = e.title?.replace(/\s+/g, " ").trim() || null;

  const bothHalves = title !== null && company !== null && e.titleFromHeadline && e.companyFromHeadline && e.sameHeadline;

  // (1) Both halves of one headline are here: put it back together and
  // read it as it would be read today. (Reading the title alone would
  // not do — "VP at Foo" + "Bar" was "VP at Foo at Bar", and is at Bar.)
  if (bothHalves) {
    const reading = readHeadline(`${title} at ${company}`);
    if (reading.company && !sameHouse(company, reading.company)) {
      return {
        // One firm named: corrected. Two the person could be at: the owner says.
        kind: reading.certain ? "fix" : "check",
        company: reading.company,
        because: `The headline reads “${title} at ${company}”: the job is at ${reading.company}.`,
      };
    }
  }

  // (2) The company still carries more than the firm: the rest of a
  // headline after a bar ("Goldman Sachs | INSEAD MBA | CFA"), or a
  // description after a dash ("Lazard - Global Head of Natural
  // Resources"). From a headline it is cut. From anywhere else a bar is
  // a question for the owner, and a dash is left alone: firms' own pages
  // carry names like that, and the export file gives them as they are.
  if (company) {
    const head = firmOf(company);
    if (head && head !== company) {
      const afterBar = (company.split(HEADLINE_SEGMENT)[0] ?? company).trim() !== company;
      if (e.companyFromHeadline || afterBar) {
        return {
          kind: e.companyFromHeadline ? "fix" : "check",
          company: head,
          because: `“${company}” is a firm followed by ${afterBar ? "the rest of a headline" : "a description"}.`,
        };
      }
    }
  }

  // (3) The halves are not known to be one headline, but the title, in
  // one of several parts, names another firm: "TMT M&A @ Lazard | …".
  if (title && !bothHalves && title.split(HEADLINE_SEGMENT).length > 1) {
    const named = readHeadline(title).company;
    if (named && (company === null || !sameHouse(company, named))) {
      return {
        kind: "check",
        company: named,
        because: company
          ? `The headline names ${named}, but the employer recorded is “${company}”.`
          : `The headline names ${named} and no employer is recorded.`,
      };
    }
  }

  // (4) The title mentions a firm the owner follows, and the company is another or none.
  if (title) {
    const named = firmNamedIn(title, trackedFirms);
    if (named && (company === null || !sameHouse(company, named))) {
      return {
        kind: "check",
        company: named,
        because: company
          ? `The headline mentions ${named}, but the employer recorded is “${company}”.`
          : `The headline mentions ${named} and no employer is recorded.`,
      };
    }
  }
  // (5) No employer, and a headline with no "at" whose parts are set
  // apart by bars or dashes — "Citi - TMT", "Director - Technology M&A -
  // Houlihan Lokey". Where the firm sits cannot be told from the
  // wording; only that one part is, word for word, a firm other people
  // in Rolo already work at. One such firm: offered. Two, or none: nothing.
  if (title && company === null && knownEmployers.length > 0 && readHeadline(title).company === null) {
    const parts = headlineParts(title);
    if (parts.length >= 2) {
      const byKey = new Map(knownEmployers.map((f) => [houseKey(f.name), f.name] as const));
      const named = new Set<string>();
      for (const part of parts) {
        if (saysLeft(part)) continue;
        const firm = byKey.get(houseKey(part));
        if (firm) named.add(firm);
      }
      if (named.size === 1) {
        const [firm] = [...named];
        return { kind: "check", company: firm, because: `The headline names ${firm}, where other people in Rolo work, and no employer is recorded.` };
      }
    }
  }
  return null;
}
