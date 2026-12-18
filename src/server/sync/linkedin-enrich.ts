import "server-only";

import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { db, rawDb } from "@/db/client";
import { contactFieldSources, contacts, contactSocials, syncRuns } from "@/db/schema";
import {
  clampDailyCap,
  isPlainTitle,
  nextBatch,
  publicIdentifierFromUrl,
  RECHECK_AFTER_MS,
  summarize,
  type EnrichCandidate,
  type EnrichResult,
  type EnrichSummary,
} from "@/lib/linkedin/enrich";
import { normalizeLinkedInUrl } from "@/lib/imports/linkedin";
import { isSideRole } from "@/lib/linkedin/voyager";
import { FULL_PROFILE_REQUESTS, parseVoyagerProfile, payloadSketch } from "@/lib/linkedin/voyager-profile";
import { getSetting, ownerTimezone } from "@/lib/settings";
import { localDateKey } from "@/lib/time";
import { executeLinkedInRows } from "@/server/linkedin-import";
import { applyCareer, type ProfileSectionsResult } from "@/server/linkedin-profile";
import { listCampaignRecords } from "@/server/outreach-core";
import { trackedFirms } from "@/server/tracked-firms";

// Server half of the profile enricher (SPEC §9d): the place and, since
// 2026-12-18, the career history — roles with what the person wrote
// under each, schools, About — of people already in Rolo. The extension
// does the fetching — it is the only thing that can, since Cloudflare
// fingerprints the TLS handshake of anything else (SPEC §9c) — and this
// module decides who to ask about and what to do with the answers.
//
// Nothing here writes a contact field directly. Results go back through
// executeLinkedInRows, the same core the ZIP and the connection sync use,
// so a location inherits the identity ladder and the provenance rules for
// free: a location the owner typed by hand is never silently overwritten,
// it is reported as a conflict like any other field.

export function enrichEnabled(): boolean {
  return getSetting<boolean>("linkedin_enrich.enabled") ?? false;
}

export function dailyCap(): number {
  return clampDailyCap(getSetting<number>("linkedin_enrich.daily_cap"));
}

/**
 * Contacts whose profile was asked for since `since` — the spent half of
 * today's budget. One request answers for the place and the career both,
 * so a contact counts once whichever stamp it left.
 */
export function checkedSince(since: number): number {
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(contacts)
    .where(sql`(${contacts.locationCheckedAt} >= ${since} OR ${contacts.careerCheckedAt} >= ${since})`)
    .get();
  return row?.n ?? 0;
}

/**
 * Everyone whose profile is worth asking for: active, with a LinkedIn
 * profile, and either never read or read long enough ago to be worth
 * re-asking — for the place, or (with `career`) for the career history.
 * Someone whose employer changed since their profile was read is due at
 * once: that is how a profile is kept current when a person moves.
 *
 * Contacts who already have a location are deliberately included when
 * their check is stale — someone who moved city is exactly the person the
 * map should stop showing in the wrong country. The provenance rules
 * decide whether the new value is allowed to land.
 *
 * `career: false` is what an extension from before 2026-12-18 is served:
 * it reads only the top of a profile, so offering it people who are due
 * for their career would spend the budget on the same people every day.
 */
export function enrichCandidates(now: number, opts: { career?: boolean } = {}): EnrichCandidate[] {
  const career = opts.career ?? true;
  const stale = now - RECHECK_AFTER_MS;
  const rows = db
    .select({
      contactId: contacts.id,
      url: contactSocials.url,
      starred: contacts.starred,
      cadenceDays: contacts.cadenceDays,
      lastInteractionAt: contacts.lastInteractionAt,
      createdAt: contacts.createdAt,
      locationCheckedAt: contacts.locationCheckedAt,
      careerCheckedAt: contacts.careerCheckedAt,
      title: contacts.title,
      company: contacts.company,
    })
    .from(contacts)
    .innerJoin(contactSocials, eq(contactSocials.contactId, contacts.id))
    .where(and(isNull(contacts.archivedAt), eq(contactSocials.platform, "linkedin")))
    .all();

  // When each person's employer was last seen to change (SPEC §5).
  const movedAt = new Map<number, number>();
  if (career) {
    for (const r of rawDb.prepare(`SELECT contact_id AS id, MAX(detected_at) AS at FROM contact_changes WHERE field = 'company' GROUP BY contact_id`).all() as {
      id: number;
      at: number;
    }[]) {
      movedAt.set(r.id, r.at);
    }
  }
  const campaignGroups = career
    ? listCampaignRecords()
        .filter((c) => c.archivedAt === null)
        .map((c) => c.groupId)
    : [];
  const inCampaign = new Set<number>();
  if (campaignGroups.length > 0) {
    for (const r of rawDb
      .prepare(`SELECT DISTINCT contact_id AS id FROM group_members WHERE group_id IN (${campaignGroups.map(() => "?").join(",")})`)
      .all(...campaignGroups) as { id: number }[]) {
      inCampaign.add(r.id);
    }
  }
  const tracked = career ? trackedFirms() : null;

  // One entry per contact: a contact can carry several LinkedIn URLs
  // (merge history, raw + normalized), and asking twice about the same
  // person would spend the budget on nothing.
  const byContact = new Map<number, EnrichCandidate>();
  for (const r of rows) {
    if (byContact.has(r.contactId)) continue;
    const moved = career && r.careerCheckedAt !== null && (movedAt.get(r.contactId) ?? 0) > r.careerCheckedAt;
    const wantsLocation = r.locationCheckedAt === null || r.locationCheckedAt < stale;
    // Asked within the week and still unread: the answer carried nothing.
    const askedLately = r.locationCheckedAt !== null && r.locationCheckedAt > now - RETRY_UNREAD_AFTER_MS;
    const wantsCareer = career && (moved || ((r.careerCheckedAt === null || r.careerCheckedAt < stale) && !askedLately));
    if (!wantsLocation && !wantsCareer) continue;
    const normalized = normalizeLinkedInUrl(r.url);
    const publicIdentifier = normalized
      ? publicIdentifierFromUrl(normalized)
      : null;
    if (publicIdentifier === null) continue; // company/school page, not a person
    byContact.set(r.contactId, {
      contactId: r.contactId,
      publicIdentifier,
      starred: r.starred,
      hasCadence: r.cadenceDays !== null,
      lastInteractionAt: r.lastInteractionAt,
      createdAt: r.createdAt,
      ...(career
        ? {
            inCampaign: inCampaign.has(r.contactId),
            atTrackedFirm: tracked?.has(r.company) ?? false,
            plainTitle: isPlainTitle(r.title),
            movedSinceRead: moved,
          }
        : {}),
    });
  }
  return [...byContact.values()];
}

export type EnrichBatch = {
  profiles: { publicIdentifier: string }[];
  /** What is left of today's budget after this batch is handed out. */
  remainingToday: number;
  /** Everyone still waiting, so the popup can show honest progress. */
  queued: number;
};

/** Hand the extension the next slice of work. */
export function takeEnrichBatch(now: number, batchSize: number, opts: { career?: boolean } = {}): EnrichBatch {
  const candidates = enrichCandidates(now, opts);
  const cap = dailyCap();
  const spent = checkedSince(startOfDayWindow(now));
  const batch = nextBatch(candidates, {
    batchSize,
    dailyCap: cap,
    checkedToday: spent,
  });
  return {
    profiles: batch.map((c) => ({ publicIdentifier: c.publicIdentifier })),
    remainingToday: Math.max(0, cap - spent - batch.length),
    queued: candidates.length,
  };
}

/** The requests that return a whole profile, for the extension to try in order (SPEC §9d). */
export function fullProfileRequests(): { key: string; path: string }[] {
  return FULL_PROFILE_REQUESTS.map((r) => ({ ...r }));
}

/**
 * The daily budget is a rolling 24 hours, not a calendar day. A calendar
 * reset would let a run that started at 23:50 spend two days of budget in
 * ten minutes, which is exactly the burst this design avoids.
 */
export function startOfDayWindow(now: number): number {
  return now - 24 * 60 * 60 * 1000;
}

export type EnrichApplied = {
  summary: EnrichSummary;
  runId: number | null;
  stats: { new: number; updated: number; unchanged: number; conflicts: number };
};

/**
 * Record a round of results. Every attempted profile is stamped as checked
 * — including the ones with no location — so the queue advances instead of
 * offering the same placeless people again tomorrow.
 */
export function applyEnrichResults(
  results: EnrichResult[],
  contactIdsByIdentifier: Map<string, number>,
  now: number
): EnrichApplied {
  const summary = summarize(results);
  // Only enrich people we already know. These identifiers came from our own
  // queue, so a miss means the contact was merged or deleted while the
  // batch was in flight — and a row with a location but no name would
  // otherwise create a nameless contact out of that race.
  const located = results.filter(
    (r): r is EnrichResult & { location: string } =>
      r.location !== null && contactIdsByIdentifier.has(r.publicIdentifier)
  );

  let runId: number | null = null;
  let stats = { new: 0, updated: 0, unchanged: 0, conflicts: 0 };

  if (located.length > 0) {
    // Name fields are left empty on purpose: these rows exist to carry a
    // location onto a contact the profile URL already identifies, and an
    // empty field is never written (imports do not delete).
    const outcome = executeLinkedInRows({
      connections: located.map((r) => ({
        firstName: "",
        lastName: "",
        profileUrl: `linkedin.com/in/${r.publicIdentifier}`,
        profileUrlRaw: `https://www.linkedin.com/in/${r.publicIdentifier}`,
        email: null,
        company: null,
        position: null,
        connectedOn: null,
        location: r.location,
      })),
      messages: [],
      ownerName: null,
      runKind: "linkedin_profile_enrich",
      fileName: `profile-enrich-${new Date(now).toISOString().slice(0, 10)}`,
      fileSha256: null,
    });
    runId = outcome.runId;
    stats = {
      new: outcome.report.stats.new,
      updated: outcome.report.stats.updated,
      unchanged: outcome.report.stats.unchanged,
      conflicts: outcome.report.stats.conflicts,
    };
  }

  const stamped = results
    .map((r) => contactIdsByIdentifier.get(r.publicIdentifier))
    .filter((id): id is number => id !== undefined);
  for (const id of stamped) {
    db.update(contacts)
      .set({ locationCheckedAt: now })
      .where(eq(contacts.id, id))
      .run();
  }

  return { summary, runId, stats };
}

/** How full the map is: LinkedIn-sourced contacts, and how many have a
 * location. Drives the Settings progress line. */
export function linkedInLocationCounts(): { total: number; located: number } {
  const row = db
    .select({
      total: sql<number>`count(DISTINCT ${contacts.id})`,
      located: sql<number>`count(DISTINCT CASE WHEN ${contacts.location} IS NOT NULL AND ${contacts.location} != '' THEN ${contacts.id} END)`,
    })
    .from(contacts)
    .innerJoin(contactSocials, eq(contactSocials.contactId, contacts.id))
    .where(
      and(isNull(contacts.archivedAt), eq(contactSocials.platform, "linkedin"))
    )
    .get();
  return { total: row?.total ?? 0, located: row?.located ?? 0 };
}

/** contactId lookup for the identifiers in a batch, so results can be stamped. */
export function contactIdsFor(identifiers: string[]): Map<string, number> {
  const wanted = new Set(identifiers.map((i) => i.toLowerCase()));
  const map = new Map<string, number>();
  if (wanted.size === 0) return map;
  const rows = db
    .select({ contactId: contactSocials.contactId, url: contactSocials.url })
    .from(contactSocials)
    .where(eq(contactSocials.platform, "linkedin"))
    .all();
  for (const r of rows) {
    const normalized = normalizeLinkedInUrl(r.url);
    const id = normalized ? publicIdentifierFromUrl(normalized) : null;
    if (id !== null && wanted.has(id) && !map.has(id)) map.set(id, r.contactId);
  }
  return map;
}

// ---------- a whole profile (career history, 2026-12-18) ----------

/** How soon someone whose profile gave nothing is asked about again. */
export const RETRY_UNREAD_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export type ProfileApplied = {
  /** False when nobody in Rolo has this profile address any more. */
  known: boolean;
  shape: "full" | "card";
  /** What the response was read as. */
  read: { roles: number; schools: number; about: boolean; location: boolean };
  /** Whether anything on the contact changed because of it. */
  gained: boolean;
  career: ProfileSectionsResult | null;
  /**
   * A whole profile with nothing on it — no role, no school, no About.
   * Either the person filled nothing in, or the reader no longer matches
   * what LinkedIn sends; one answer cannot tell. Not stamped as read —
   * asked about again in a week — unless the extension marks them
   * (`missing`) once a later profile has shown the reader still works.
   */
  empty?: boolean;
  /** The profile at this address carries another name than the contact: nothing was written. */
  otherPerson?: boolean;
};

/** Lower-case, accents off, split into words. */
function nameWords(...parts: (string | null | undefined)[]): string[] {
  return parts
    .join(" ")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1);
}

/** One row per day for the profiles read that day, so the run list and the overview can say what happened. */
function tallyProfileRead(now: number, gained: boolean): void {
  const fileName = `profiles-read-${localDateKey(ownerTimezone(), now)}`;
  const run = db
    .select({ id: syncRuns.id, statsJson: syncRuns.statsJson })
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, "linkedin_profile_enrich"), eq(syncRuns.fileName, fileName)))
    .orderBy(desc(syncRuns.id))
    .get();
  let stats = { total: 0, new: 0, updated: 0, unchanged: 0, conflicts: 0, errors: 0 };
  if (run?.statsJson) {
    try {
      stats = { ...stats, ...(JSON.parse(run.statsJson) as Partial<typeof stats>) };
    } catch {
      // An unreadable tally starts again from zero.
    }
  }
  stats.total += 1;
  if (gained) stats.updated += 1;
  else stats.unchanged += 1;
  if (run) {
    db.update(syncRuns).set({ statsJson: JSON.stringify(stats), finishedAt: now, status: "success" }).where(eq(syncRuns.id, run.id)).run();
  } else {
    db.insert(syncRuns).values({ kind: "linkedin_profile_enrich", fileName, status: "success", statsJson: JSON.stringify(stats), startedAt: now, finishedAt: now }).run();
  }
}

/**
 * Apply one profile response the extension fetched. The place goes
 * through the import core as before; roles, schools and About are fitted
 * by the same planner the page capture uses (adds and fills in, never
 * removes, never a job-change card). Stamps follow what was really read:
 * the place is always looked for; the career stamp is left only by a
 * response that carries career sections, so a top-card answer does not
 * put anyone out of reach for six months.
 */
export function applyProfilePayload(publicIdentifier: string, payload: unknown, now = Date.now()): ProfileApplied {
  const identifier = publicIdentifier.trim().toLowerCase();
  const parsed = parseVoyagerProfile(payload, identifier);
  const read = { roles: parsed.roles.length, schools: parsed.schools.length, about: parsed.about !== null, location: parsed.location !== null };
  // Only enrich people we already know (see applyEnrichResults).
  const contactId = contactIdsFor([identifier]).get(identifier);
  if (contactId === undefined) return { known: false, shape: parsed.shape, read, gained: false, career: null };

  let gained = false;
  const before = db
    .select({ location: contacts.location, company: contacts.company, title: contacts.title, firstName: contacts.firstName, lastName: contacts.lastName, displayName: contacts.displayName })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .get();
  // A profile address can pass to someone else. When the profile's name
  // shares no word with the contact's, it is another person: nothing of
  // theirs is written, and the address is not asked about again for a while.
  const theirs = parsed.name ? nameWords(parsed.name.first, parsed.name.last) : [];
  const ours = nameWords(before?.firstName, before?.lastName, before?.displayName);
  if (theirs.length > 0 && ours.length > 0 && !theirs.some((w) => ours.includes(w))) {
    db.update(contacts).set({ locationCheckedAt: now, careerCheckedAt: now }).where(eq(contacts.id, contactId)).run();
    return { known: true, shape: parsed.shape, read, gained: false, career: null, otherPerson: true };
  }
  const sameText = (a: string | null | undefined, b: string) => (a ?? "").replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
  if (parsed.location !== null && !sameText(before?.location, parsed.location)) {
    // Through the import core, so an owner-typed location is a conflict and never overwritten.
    const outcome = executeLinkedInRows({
      connections: [
        {
          firstName: "",
          lastName: "",
          profileUrl: `linkedin.com/in/${identifier}`,
          profileUrlRaw: `https://www.linkedin.com/in/${identifier}`,
          email: null,
          company: null,
          position: null,
          connectedOn: null,
          location: parsed.location,
        },
      ],
      messages: [],
      ownerName: null,
      runKind: "linkedin_profile_enrich",
      fileName: `profile-enrich-${new Date(now).toISOString().slice(0, 10)}`,
      fileSha256: null,
    });
    if (outcome.report.stats.updated > 0) gained = true;
  }

  let career: ProfileSectionsResult | null = null;
  if (parsed.shape === "full") {
    career = applyCareer(contactId, { roles: parsed.roles, schools: parsed.schools, about: parsed.about }, now);
    if (career.rolesAdded + career.rolesUpdated + career.schoolsAdded + career.schoolsUpdated > 0 || career.bio === "set") gained = true;

    // An employer nobody recorded, and a profile with exactly one current
    // job (board seats aside): filling an empty field is new information, not a job change
    // (SPEC §5), so it is written without a card. A different employer
    // than the one recorded is never written here — it is listed for the
    // owner under "Employers to check" (SPEC §9g).
    // A board seat or an observer's is held beside a job, not instead of one.
    const current = parsed.roles.filter((r) => r.isCurrent && !isSideRole(r.title));
    if (current.length === 1 && before) {
      const set: { company?: string; title?: string } = {};
      if (!before.company?.trim()) set.company = current[0].company;
      if (!before.title?.trim() && current[0].title) set.title = current[0].title;
      if (set.company !== undefined || set.title !== undefined) {
        db.transaction(() => {
          db.update(contacts).set({ ...set, updatedAt: now }).where(eq(contacts.id, contactId)).run();
          for (const field of Object.keys(set) as ("company" | "title")[]) {
            db.insert(contactFieldSources)
              .values({ contactId, field, source: "linkedin", syncRunId: null, updatedAt: now })
              .onConflictDoUpdate({ target: [contactFieldSources.contactId, contactFieldSources.field], set: { source: "linkedin", syncRunId: null, updatedAt: now } })
              .run();
          }
        });
        gained = true;
      }
    }
  }

  // The headline on the profile is the freshest there is.
  if (parsed.headline) {
    const headline = parsed.headline.slice(0, 500);
    db.update(contacts).set({ headline }).where(and(eq(contacts.id, contactId), sql`${contacts.headline} IS NOT ${headline}`)).run();
  }
  const empty = parsed.shape === "full" && parsed.roles.length === 0 && parsed.schools.length === 0 && parsed.about === null;
  const careerRead = parsed.shape === "full" && !empty;
  // Nothing read — a top card, or a whole profile with nothing on it —
  // leaves the career stamp as it was. The place stamp doubles as "last
  // asked", and the queue waits a week before asking about someone again
  // whose career is still unread (`enrichCandidates`): long enough that a
  // few such people at its head cannot hold it up day after day, short
  // enough that a reader LinkedIn has outgrown costs little.
  db.update(contacts)
    .set({ locationCheckedAt: now, ...(careerRead ? { careerCheckedAt: now } : {}) })
    .where(eq(contacts.id, contactId))
    .run();
  if (careerRead) tallyProfileRead(now, gained);
  return { known: true, shape: parsed.shape, read, gained, career, ...(empty ? { empty: true } : {}) };
}

/**
 * Profiles with nothing to read, once the run has shown that is about
 * them and not about LinkedIn: a member who left, a profile that shows
 * this account only its top, a profile with nothing filled in. Both
 * stamps, so the queue moves past them instead of asking every day.
 */
export function stampUnanswered(identifiers: string[], now = Date.now()): number {
  const ids = contactIdsFor(identifiers.map((i) => i.trim().toLowerCase()));
  for (const id of ids.values()) {
    db.update(contacts).set({ locationCheckedAt: now, careerCheckedAt: now }).where(eq(contacts.id, id)).run();
  }
  return ids.size;
}

/**
 * Keep what a failed read was made of — record types and key names, no
 * values — as a failed run, so a change in LinkedIn's response can be
 * fixed from the report. At most one a day.
 */
export function recordUnreadableProfile(payload: unknown, detail: string, now = Date.now()): void {
  const fileName = `profile-shape-${localDateKey(ownerTimezone(), now)}`;
  const existing = db
    .select({ id: syncRuns.id })
    .from(syncRuns)
    .where(and(eq(syncRuns.kind, "linkedin_profile_enrich"), eq(syncRuns.fileName, fileName)))
    .get();
  if (existing) return;
  db.insert(syncRuns)
    .values({
      kind: "linkedin_profile_enrich",
      fileName,
      status: "failed",
      error: detail.slice(0, 500),
      reportJson: JSON.stringify({ kind: "profile_shape", sketch: payloadSketch(payload) }),
      startedAt: now,
      finishedAt: now,
    })
    .run();
}

/** How much of the network has been read, and what it gave. */
export function careerCounts(): { profilesRead: number; withCareerHistory: number; withRoleDescriptions: number; withAbout: number } {
  const row = rawDb
    .prepare(
      `SELECT
         (SELECT count(*) FROM contacts WHERE archived_at IS NULL AND career_checked_at IS NOT NULL) AS profilesRead,
         (SELECT count(DISTINCT w.contact_id) FROM work_history w JOIN contacts c ON c.id = w.contact_id
           WHERE c.archived_at IS NULL AND w.source = 'linkedin_profile') AS withCareerHistory,
         (SELECT count(DISTINCT w.contact_id) FROM work_history w JOIN contacts c ON c.id = w.contact_id
           WHERE c.archived_at IS NULL AND w.description IS NOT NULL AND w.description != '') AS withRoleDescriptions,
         (SELECT count(*) FROM contacts WHERE archived_at IS NULL AND bio IS NOT NULL AND bio != '') AS withAbout`
    )
    .get() as { profilesRead: number; withCareerHistory: number; withRoleDescriptions: number; withAbout: number };
  return row;
}

export type EnrichProgress = {
  enabled: boolean;
  dailyCap: number;
  /** Lookups still allowed in the rolling 24-hour window. */
  remainingToday: number;
  /** Contacts waiting for a lookup (never checked, or stale). */
  queued: number;
  located: number;
  linkedInContacts: number;
  /** Contacts whose whole profile has been read, and how many of those have role text. */
  profilesRead: number;
  withRoleDescriptions: number;
};

/**
 * One line of truth for the extension popup: whether the trickle is on,
 * how much of today's budget is left, and how far it has got. Read-only,
 * so opening the popup never spends budget or stamps anyone checked.
 */
export function enrichProgress(now: number): EnrichProgress {
  const cap = dailyCap();
  const counts = linkedInLocationCounts();
  const career = careerCounts();
  return {
    enabled: enrichEnabled(),
    dailyCap: cap,
    remainingToday: Math.max(0, cap - checkedSince(startOfDayWindow(now))),
    queued: enrichCandidates(now).length,
    located: counts.located,
    linkedInContacts: counts.total,
    profilesRead: career.profilesRead,
    withRoleDescriptions: career.withRoleDescriptions,
  };
}
