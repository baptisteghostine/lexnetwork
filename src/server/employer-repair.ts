import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { db, rawDb } from "@/db/client";
import { contactChanges, contactFieldSources, contacts, workHistory } from "@/db/schema";
import { normalizeForChange, sameHouse } from "@/lib/imports/linkedin-plan";
import { readEmployer, type EmployerReading } from "@/lib/linkedin/employer";
import { sameEmployer } from "@/lib/linkedin/profile-sections";
import { firmOf, isSideRole, looksLikeSchool } from "@/lib/linkedin/voyager";
import { getSetting, setSetting } from "@/lib/settings";
import { employers } from "@/server/firms-core";
import { trackedFirms } from "@/server/tracked-firms";

// Employers a headline was misread into (SPEC §9g, owner request
// 2026-12-18). Where both the stored title and the stored company were
// cut from one LinkedIn headline — written by the same run — and it reads
// one way, the company is corrected — once, without a job-change card, with the old value kept on
// the contact's timeline. Everything less certain is only listed, on the
// Firms page, for the owner to settle. Not a "use server" file.

/** Runs whose title and company are the two halves of a headline. */
const HEADLINE_RUN_KINDS = new Set(["linkedin_extension_sync", "linkedin_voyager_sync", "linkedin_profile_capture"]);

const REPAIR_KEY = "repairs.headline_employers";
/**
 * Which reading of headlines the pass last ran with. Raised when the
 * reader learns something that what is already stored should be read
 * again with: 2 = a description after a dash (2026-12-18).
 */
const REPAIR_VERSION = 2;
/** How many people must already be filed under a firm before a headline part is matched against it. */
const KNOWN_EMPLOYER_MIN = 3;
const KEPT_KEY = "employer_check.kept";

export type EmployerFinding = EmployerReading & {
  contactId: number;
  displayName: string;
  title: string | null;
  /** What is stored now. */
  stored: string | null;
  /** With the id, who this is: SQLite gives a deleted contact's id to the next one. */
  createdAt: number;
};

type Row = {
  id: number;
  display_name: string;
  title: string | null;
  company: string | null;
  title_source: string | null;
  title_kind: string | null;
  company_source: string | null;
  company_kind: string | null;
  title_run: number | null;
  company_run: number | null;
  created_at: number;
};

/** Every active contact whose title and company disagree about where they work. */
export function employerFindings(): EmployerFinding[] {
  const rows = rawDb
    .prepare(
      `SELECT c.id, c.display_name, c.title, c.company, c.created_at,
              ts.source AS title_source, tr.kind AS title_kind, ts.sync_run_id AS title_run,
              cs.source AS company_source, cr.kind AS company_kind, cs.sync_run_id AS company_run
         FROM contacts c
         LEFT JOIN contact_field_sources ts ON ts.contact_id = c.id AND ts.field = 'title'
         LEFT JOIN sync_runs tr ON tr.id = ts.sync_run_id
         LEFT JOIN contact_field_sources cs ON cs.contact_id = c.id AND cs.field = 'company'
         LEFT JOIN sync_runs cr ON cr.id = cs.sync_run_id
        WHERE c.archived_at IS NULL AND c.title IS NOT NULL`
    )
    .all() as Row[];
  const firms = trackedFirms().names.map((name) => ({ name }));
  // Firms several people in Rolo are already filed under, by their plain
  // name — what a dash-separated headline can be matched against. Not
  // schools: half the network lists one, and it is rarely the job.
  const known = [...employers().values()]
    .filter((e) => e.contacts >= KNOWN_EMPLOYER_MIN && firmOf(e.name) === e.name && !looksLikeSchool(e.name))
    .map((e) => ({ name: e.name }));
  // The one job each person's own profile says they hold now, where it
  // says exactly one (SPEC §9d): better evidence than any headline.
  // Board seats and the like are held beside a job and are not counted.
  const currentRole = new Map<number, string>();
  const jobs = new Map<number, string[]>();
  for (const r of rawDb.prepare(`SELECT contact_id AS id, company, title FROM work_history WHERE is_current = 1 AND source = 'linkedin_profile'`).all() as {
    id: number;
    company: string;
    title: string | null;
  }[]) {
    if (!isSideRole(r.title)) jobs.set(r.id, [...(jobs.get(r.id) ?? []), r.company]);
  }
  for (const [id, companies] of jobs) if (companies.length === 1) currentRole.set(id, companies[0]);
  const out: EmployerFinding[] = [];
  for (const r of rows) {
    const reading = readEmployer(
      {
        title: r.title,
        company: r.company,
        titleFromHeadline: r.title_source === "linkedin" && HEADLINE_RUN_KINDS.has(r.title_kind ?? ""),
        companyFromHeadline: r.company_source === "linkedin" && HEADLINE_RUN_KINDS.has(r.company_kind ?? ""),
        sameHeadline: r.title_run !== null && r.title_run === r.company_run,
        // No record of who set it is not the owner's word; any other named
        // source is — and so is an employer the owner cleared.
        companyOwned: r.company_source !== null && r.company_source !== "linkedin",
      },
      firms,
      known
    );
    const owned = r.company_source !== null && r.company_source !== "linkedin";
    const held = currentRole.get(r.id);
    const finding: EmployerReading | null =
      reading?.kind === "fix"
        ? reading
        : held && !owned && r.company && !sameHouse(r.company, held)
          ? // Never corrected without asking: the headline is newer than the last time the profile was read.
            { kind: "check", company: held, because: `Their profile lists one current role, at ${held}; the employer recorded is “${r.company}”.` }
          : reading;
    if (finding) out.push({ ...finding, contactId: r.id, displayName: r.display_name, title: r.title, stored: r.company, createdAt: r.created_at });
  }
  return out;
}

/**
 * Put `company` on a contact as a re-reading of what was already there:
 * the field, the headline's own work-history row, and one line on the
 * timeline that is never a Today card. `source` is who decided.
 */
function setEmployer(contactId: number, company: string, source: "linkedin" | "user", now: number): boolean {
  const contact = db.select({ company: contacts.company }).from(contacts).where(eq(contacts.id, contactId)).get();
  if (!contact) return false;
  const old = contact.company;
  if (old === company) return false;
  const key = normalizeForChange("company", company);
  db.transaction(() => {
    db.update(contacts).set({ company, updatedAt: now }).where(eq(contacts.id, contactId)).run();
    db.insert(contactFieldSources)
      .values({ contactId, field: "company", source, syncRunId: null, updatedAt: now })
      .onConflictDoUpdate({ target: [contactFieldSources.contactId, contactFieldSources.field], set: { source, syncRunId: null, updatedAt: now } })
      .run();

    // The row the imports keep from the headline follows the correction.
    const currents = db
      .select()
      .from(workHistory)
      .where(and(eq(workHistory.contactId, contactId), eq(workHistory.isCurrent, true), inArray(workHistory.source, ["linkedin", "linkedin_profile"])))
      .all();
    const already = currents.find((c) => sameEmployer(c.companyNormalized, key));
    const oldKey = old ? normalizeForChange("company", old) : null;
    // Only the row that names the employer being corrected; with no employer recorded there is none.
    const misread = oldKey === null ? undefined : currents.find((c) => c.source === "linkedin" && c.id !== already?.id && c.companyNormalized === oldKey);
    if (misread && already) {
      // Rolo's own reading of the headline, and the real job is already here.
      db.delete(workHistory).where(eq(workHistory.id, misread.id)).run();
    } else if (misread) {
      db.update(workHistory).set({ company, companyNormalized: key }).where(eq(workHistory.id, misread.id)).run();
    } else if (already && already.source === "linkedin" && already.company !== company) {
      db.update(workHistory).set({ company, companyNormalized: key }).where(eq(workHistory.id, already.id)).run();
    } else if (!already) {
      db.insert(workHistory).values({ contactId, company, companyNormalized: key, title: null, isCurrent: true, source: "linkedin", createdAt: now }).run();
    }

    // On the timeline, never on Today: it was read again, nobody moved.
    // A firm that only lost the rest of a headline leaves no line at all.
    if (old && !sameHouse(old, company)) {
      db.insert(contactChanges)
        .values({ contactId, field: "company", oldValue: old, newValue: company, source, detectedAt: now, dismissedAt: now, notifiedAt: now })
        .run();
    }
  });
  return true;
}

export type EmployerRepairResult = { at: number; fixed: number; toCheck: number; version?: number };

/** The one pass over what earlier syncs stored. Safe to run again: a fixed contact no longer reads as wrong. */
export function repairHeadlineEmployers(now = Date.now()): EmployerRepairResult {
  const findings = employerFindings();
  let fixed = 0;
  for (const f of findings) {
    if (f.kind === "fix" && setEmployer(f.contactId, f.company, "linkedin", now)) fixed += 1;
  }
  // The page says how many were corrected in all, across every pass.
  const before = lastEmployerRepair();
  const result = { at: now, fixed, toCheck: findings.filter((f) => f.kind === "check").length };
  setSetting(REPAIR_KEY, { ...result, fixed: (before?.fixed ?? 0) + fixed, version: REPAIR_VERSION });
  return result;
}

export function lastEmployerRepair(): EmployerRepairResult | null {
  return getSetting<EmployerRepairResult>(REPAIR_KEY) ?? null;
}

/** Run the pass if this database has not had it with the current reading. Called once the server is up. */
export function repairHeadlineEmployersOnce(): EmployerRepairResult | null {
  if ((lastEmployerRepair()?.version ?? 1) >= REPAIR_VERSION && lastEmployerRepair()) return null;
  return repairHeadlineEmployers();
}

// ---------- the ones only the owner can settle ----------

/** contact id → the suggestion turned down, and the contact's creation time (an id alone is not an identity). */
type Kept = Record<string, { company: string; createdAt: number }>;

function keptMap(): Kept {
  const stored = getSetting<Kept>(KEPT_KEY);
  return stored && typeof stored === "object" ? stored : {};
}

/** Employers to check: unclear readings the owner has not answered, tracked firms first. */
export function employersToCheck(limit = 200): { total: number; items: EmployerFinding[] } {
  const kept = keptMap();
  const tracked = trackedFirms();
  const open = employerFindings()
    .filter((f) => f.kind === "check")
    // "Keep" answers one suggestion; a different one later is a new question.
    .filter((f) => {
      const k = kept[String(f.contactId)];
      return !(k && k.createdAt === f.createdAt && k.company === normalizeForChange("company", f.company));
    })
    .sort((a, b) => Number(tracked.has(b.company)) - Number(tracked.has(a.company)) || (a.displayName < b.displayName ? -1 : 1));
  return { total: open.length, items: open.slice(0, limit) };
}

/** The owner's click: this is where they work. Their word, so no import changes it back. */
export function acceptEmployer(contactId: number, company: string, now = Date.now()): { ok: true } | { ok: false; error: string } {
  const finding = employerFindings().find((f) => f.contactId === contactId && f.company === company);
  if (!finding) return { ok: false, error: "That suggestion no longer applies — reload the page." };
  setEmployer(contactId, finding.company, "user", now);
  return { ok: true };
}

/** The owner's click: leave it. Remembered against that suggestion only. */
export function keepEmployer(contactId: number, company: string): { ok: true } | { ok: false; error: string } {
  const contact = db.select({ createdAt: contacts.createdAt }).from(contacts).where(eq(contacts.id, contactId)).get();
  if (!contact) return { ok: false, error: "That contact no longer exists." };
  const kept = keptMap();
  kept[String(contactId)] = { company: normalizeForChange("company", company), createdAt: contact.createdAt };
  setSetting(KEPT_KEY, kept);
  return { ok: true };
}
