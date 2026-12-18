// Reading a whole profile out of the response LinkedIn's own web app
// asks for (SPEC §9d, career history added 2026-12-18): the roles with
// what the person wrote under each, the schools, the About text, and the
// place. Pure — no network, no DB.
//
// The same rules as every other Voyager parser here: this is an
// undocumented API whose shape drifts, so nothing walks a fixed path. A
// role is any record that *looks like* one — a title, an employer and a
// date range — wherever it sits; both shapes LinkedIn has used (the older
// `timePeriod`, the newer `dateRange`) are read; and a response that
// carries no career sections at all is reported as such (`shape`) rather
// than passing for a person with no career.
//
// The output is the same `CapturedRole` / `CapturedSchool` the page
// capture produces (§9c), so one planner fits both to what Rolo holds.

import { extractLocation } from "@/lib/linkedin/enrich";
import { BIO_MAX, ROLE_DESCRIPTION_MAX, type CapturedRole, type CapturedSchool } from "@/lib/linkedin/profile-sections";

export type VoyagerProfile = {
  /**
   * 'full' when the response carries the profile's career sections (even
   * empty ones); 'card' when it is only the top of the profile — a name,
   * a headline, a place. Roles and schools are only trusted from 'full'.
   */
  shape: "full" | "card";
  headline: string | null;
  location: string | null;
  about: string | null;
  roles: CapturedRole[];
  schools: CapturedSchool[];
  /** The name on the profile, for checking it is still the person Rolo knows under this address. */
  name: { first: string | null; last: string | null } | null;
};

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** Every record in the payload, wherever it sits. */
function collect(value: unknown, out: Rec[], depth = 0): void {
  if (depth > 14) return;
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  out.push(value);
  for (const item of Object.values(value)) collect(item, out, depth + 1);
}

/** Keys under which a full profile lists its positions, with or without the reference star. */
const CAREER_SECTION_KEY = /^\*?(profilePositionGroups|profilePositions|positionGroups|positionGroupView|positionView)$/;

/** Entries of other profile sections that also carry a title or an organisation. */
const NOT_A_JOB = /volunteer|certification|course|honor|award|project|publication|patent|testscore|language|skill|organization|recommendation|positiongroup/i;

function typeOf(rec: Rec): string {
  return str(rec.$type) ?? str(rec._type) ?? "";
}

/** {month, year} → 'YYYY-MM'; {year} → 'YYYY'. */
function partialDate(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const year = typeof value.year === "number" ? value.year : null;
  if (year === null || !Number.isInteger(year) || year < 1900 || year > 2100) return null;
  const month = typeof value.month === "number" && Number.isInteger(value.month) && value.month >= 1 && value.month <= 12 ? value.month : null;
  return month === null ? String(year) : `${year}-${String(month).padStart(2, "0")}`;
}

/** The two ends of a `dateRange` (newer) or a `timePeriod` (older); null when the record has neither. */
function datesOf(rec: Rec): { start: string | null; end: string | null } | null {
  if (isRecord(rec.dateRange)) return { start: partialDate(rec.dateRange.start), end: partialDate(rec.dateRange.end) };
  if (isRecord(rec.timePeriod)) return { start: partialDate(rec.timePeriod.startDate), end: partialDate(rec.timePeriod.endDate) };
  return null;
}

function bounded(text: string | null, max: number): string | null {
  if (!text) return null;
  const clean = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The name behind a reference: `companyName` on the record itself, else a
 * nested `{name}`, else the record another key points at by URN.
 */
function nameFor(rec: Rec, plain: string, nested: string, byUrn: Map<string, Rec>): string | null {
  const direct = str(rec[plain]);
  if (direct) return direct;
  const inner = rec[nested];
  if (isRecord(inner)) return str(inner.name);
  for (const key of [`*${nested}`, `${nested}Urn`, nested]) {
    const urn = str(rec[key]);
    const target = urn ? byUrn.get(urn) : undefined;
    const name = target ? str(target.name) : null;
    if (name) return name;
  }
  return null;
}

/**
 * Read a profile response. `publicIdentifier` says whose profile was
 * asked for, so the About text and the place are taken from that person's
 * record and not from anyone else the response mentions.
 */
export function parseVoyagerProfile(payload: unknown, publicIdentifier: string): VoyagerProfile {
  const records: Rec[] = [];
  collect(payload, records);

  const byUrn = new Map<string, Rec>();
  for (const rec of records) {
    for (const key of ["entityUrn", "objectUrn", "dashEntityUrn"]) {
      const urn = str(rec[key]);
      if (urn && !byUrn.has(urn)) byUrn.set(urn, rec);
    }
  }

  // ---------- the person ----------
  const wanted = publicIdentifier.trim().toLowerCase();
  const people = records.filter((r) => str(r.publicIdentifier) !== null && (str(r.firstName) !== null || str(r.lastName) !== null));
  const mine = people.filter((r) => str(r.publicIdentifier)!.toLowerCase() === wanted);
  // A member who renamed their address answers under the new one: when the
  // response is about exactly one person, that is who was asked for.
  const distinct = new Set(people.map((r) => str(r.publicIdentifier)!.toLowerCase()));
  const own = mine.length > 0 ? mine : distinct.size === 1 ? people : [];
  // The older shape keeps the identifier on a nested mini-profile and the
  // About text and place on the record around it: that record is theirs too.
  // (Nested, or — in the normalized form the extension asks for — referred to by URN.)
  const ownUrns = new Set(own.flatMap((r) => ["entityUrn", "objectUrn", "dashEntityUrn"].map((k) => str(r[k])).filter((u): u is string => u !== null)));
  const around = records.filter((r) => (isRecord(r.miniProfile) && own.includes(r.miniProfile)) || (str(r["*miniProfile"]) !== null && ownUrns.has(str(r["*miniProfile"]) as string)));
  const profile = [...around, ...own];
  const firstOf = (key: string): string | null => {
    for (const r of profile) {
      const v = str(r[key]);
      if (v) return v;
    }
    return null;
  };

  // ---------- roles ----------
  const roles: CapturedRole[] = [];
  const seenRoles = new Set<string>();
  let describedRoles = 0;
  for (const rec of records) {
    const type = typeOf(rec);
    if (NOT_A_JOB.test(type)) continue;
    const title = str(rec.title);
    const isPosition = /(^|\.)Position$/.test(type);
    if (title === null && !isPosition) continue;
    const dates = datesOf(rec);
    if (dates === null && !isPosition) continue;
    const company = nameFor(rec, "companyName", "company", byUrn);
    if (!company) continue;
    const start = dates?.start ?? null;
    const end = dates?.end ?? null;
    const key = `${fold(company)}|${fold(title ?? "")}|${start ?? ""}`;
    if (seenRoles.has(key)) continue;
    seenRoles.add(key);
    const description = bounded(str(rec.description), ROLE_DESCRIPTION_MAX);
    if (description) describedRoles += 1;
    roles.push({
      company: company.slice(0, 200),
      title: title ? title.slice(0, 200) : null,
      startDate: start,
      endDate: end,
      // A role with a start and no end is held now; one with no dates at all says nothing either way.
      isCurrent: start !== null && end === null,
      description,
    });
  }

  // ---------- schools ----------
  const schools: CapturedSchool[] = [];
  const seenSchools = new Set<string>();
  for (const rec of records) {
    const type = typeOf(rec);
    if (type !== "" && !/Education$/.test(type)) continue;
    const school = nameFor(rec, "schoolName", "school", byUrn);
    // Without a type, only a record that names its school itself is one.
    if (!school || (type === "" && str(rec.schoolName) === null)) continue;
    const dates = datesOf(rec);
    const degree = str(rec.degreeName);
    const key = `${fold(school)}|${fold(degree ?? "")}|${dates?.start ?? ""}`;
    if (seenSchools.has(key)) continue;
    seenSchools.add(key);
    const yearOf = (d: string | null | undefined) => (d ? Number(d.slice(0, 4)) : null);
    schools.push({
      school: school.slice(0, 200),
      degree: degree ? degree.slice(0, 200) : null,
      field: str(rec.fieldOfStudy)?.slice(0, 200) ?? null,
      startYear: yearOf(dates?.start),
      endYear: yearOf(dates?.end),
    });
  }

  // ---------- what kind of response this is ----------
  const hasSections = records.some((r) => Object.keys(r).some((k) => CAREER_SECTION_KEY.test(k)));
  const hasGroups = records.some((r) => /PositionGroup$/.test(typeOf(r)));
  // The top of a profile names the current job and nothing more: one role,
  // no description. Sections, or more than that, mean the whole profile.
  // …and only when the response is about the person asked for: roles in
  // an answer that does not name them are nobody's Rolo can vouch for.
  const shape: VoyagerProfile["shape"] = own.length > 0 && (hasSections || hasGroups || roles.length >= 2 || describedRoles > 0) ? "full" : "card";

  // ---------- the place ----------
  let location: string | null = null;
  if (shape === "card") {
    // Nothing in a top card can be mistaken for the person's place.
    location = extractLocation(payload);
  } else {
    // A full profile also carries a place on every role, so the person's
    // own is read from their record: the geo it points at, else the
    // strings the older shape kept on the profile itself.
    for (const r of profile) {
      const geo = r.geoLocation;
      const refs = [str(r["*geoLocation"]), str(r.geoUrn), ...(isRecord(geo) ? [str(geo["*geo"]), str(geo.geoUrn), str(geo.geo)] : [])];
      for (const urn of refs) {
        const target = urn ? byUrn.get(urn) : undefined;
        const name = target ? (str(target.defaultLocalizedName) ?? str(target.defaultLocalizedNameWithoutCountryName)) : null;
        if (name) {
          location = name;
          break;
        }
      }
      if (location) break;
      if (isRecord(geo)) {
        const inner = isRecord(geo.geo) ? (str(geo.geo.defaultLocalizedName) ?? str(geo.geo.defaultLocalizedNameWithoutCountryName)) : null;
        if (inner) {
          location = inner;
          break;
        }
      }
    }
    if (!location) {
      const city = firstOf("geoLocationName");
      const country = firstOf("geoCountryName");
      location = city && country && !fold(city).includes(fold(country)) ? `${city}, ${country}` : (city ?? firstOf("locationName"));
    }
    if (location && (location.length > 120 || /^urn:/i.test(location))) location = null;
  }

  return {
    shape,
    headline: firstOf("headline") ?? firstOf("occupation"),
    location,
    about: bounded(firstOf("summary"), BIO_MAX),
    roles: shape === "full" ? roles : [],
    schools: shape === "full" ? schools : [],
    name: own.length > 0 ? { first: firstOf("firstName"), last: firstOf("lastName") } : null,
  };
}

/**
 * What a response was made of, without any of what it said: the record
 * types and the key names, most frequent first. Kept with a failed read
 * so a shape change can be fixed from the report alone — no names, no
 * text, nothing about the person.
 */
export function payloadSketch(payload: unknown, max = 60): { types: string[]; keys: string[] } {
  const records: Rec[] = [];
  collect(payload, records);
  const tally = (values: string[]) => {
    const counts = new Map<string, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, max)
      .map(([v]) => v.slice(0, 120));
  };
  return {
    types: tally(records.map(typeOf).filter(Boolean)),
    // Key names only where they look like names: a map keyed by URN would put ids here.
    keys: tally(records.flatMap((r) => Object.keys(r)).filter((k) => /^[*$]?[A-Za-z][A-Za-z0-9_]{0,60}$/.test(k))),
  };
}

/**
 * The requests that return a whole profile, in the order to try them.
 * `{id}` is the public identifier. They live on the server, not in the
 * extension, so that when LinkedIn retires one the fix is a deploy — the
 * extension only ever asks linkedin.com for a path under /voyager/api/
 * that this list names. Unverified against LinkedIn from the build
 * sandbox, which cannot reach it: the first run is the check, and the
 * extension reports which answered.
 */
export const FULL_PROFILE_REQUESTS: readonly { key: string; path: string }[] = [
  {
    key: "dash-full-93",
    path: "/voyager/api/identity/dash/profiles?q=memberIdentity&memberIdentity={id}&decorationId=com.linkedin.voyager.dash.deco.identity.profile.FullProfileWithEntities-93",
  },
  {
    key: "dash-full-35",
    path: "/voyager/api/identity/dash/profiles?q=memberIdentity&memberIdentity={id}&decorationId=com.linkedin.voyager.dash.deco.identity.profile.FullProfileWithEntities-35",
  },
  { key: "legacy-view", path: "/voyager/api/identity/profiles/{id}/profileView" },
];
