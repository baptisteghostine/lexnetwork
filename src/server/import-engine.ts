import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { and, eq, isNull, lt, ne } from "drizzle-orm";

import { DATA_DIR, db } from "@/db/client";
import {
  contactChanges,
  contactEmails,
  contactFieldSources,
  contactPhones,
  contacts,
  contactSocials,
  syncRuns,
} from "@/db/schema";
import {
  deriveDisplayName,
  normalizeEmail,
} from "@/lib/contacts/normalize";
import { normalizeLinkedInUrl } from "@/lib/imports/linkedin";
import { toE164 } from "@/lib/imports/phone";
import { couldBeSamePerson, effectiveName, planRow, type StoredSnapshot } from "@/lib/imports/planner";
import { isImportableRow } from "@/lib/imports/mapping";
import {
  summarize,
  type ImportRow,
  type ImportStats,
  type RowPlan,
  type ScalarField,
} from "@/lib/imports/types";
import { getSetting } from "@/lib/settings";

export type ImportKind = "csv_import" | "vcard_import";

/** Provenance source string for a run kind. */
function sourceOf(kind: ImportKind): string {
  return kind === "csv_import" ? "csv" : "vcard";
}

const PHOTO_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

function phoneRegion(): string | undefined {
  return getSetting<string>("phone_default_region") ?? undefined;
}

// ---------- identity ladder (SPEC §8) ----------

export type ContactMatch = {
  contactId: number;
  matchedBy: "url" | "email" | "phone" | "name";
};

/** Resolve a row to an existing contact, or null — never creates. */
export function matchContact(
  row: ImportRow,
  e164: (raw: string) => string | null = (raw) => toE164(raw, phoneRegion())
): ContactMatch | null {
  // Rung 1 of the SPEC §8 ladder: a source-stable external id. For file
  // imports that is a profile URL the row carries — matching it first
  // keeps a re-import from duplicating a name-only contact whose URL we
  // already stored (two John Smiths, one of them ours).
  for (const s of row.socials) {
    const exact = db
      .select({ contactId: contactSocials.contactId })
      .from(contactSocials)
      .where(eq(contactSocials.url, s.url))
      .get();
    if (exact) return { contactId: exact.contactId, matchedBy: "url" };
    const norm = normalizeLinkedInUrl(s.url);
    if (norm) {
      const stored = db
        .select({ contactId: contactSocials.contactId, url: contactSocials.url })
        .from(contactSocials)
        .where(eq(contactSocials.platform, "linkedin"))
        .all();
      const hit = stored.find((r) => normalizeLinkedInUrl(r.url) === norm);
      if (hit) return { contactId: hit.contactId, matchedBy: "url" };
    }
  }
  // An address or a number can belong to several people — an info@
  // mailbox, a switchboard, a family landline. Everyone who has it is
  // looked at, and the row is theirs only if the names could be one
  // person's. Otherwise it is a new contact (and the duplicates page can
  // still offer the pair). Taking the first holder renamed Alice to Bob.
  const incoming = effectiveName(row);
  for (const e of row.emails) {
    const hits = db
      .select({ contactId: contactEmails.contactId, firstName: contacts.firstName, lastName: contacts.lastName })
      .from(contactEmails)
      .innerJoin(contacts, eq(contacts.id, contactEmails.contactId))
      .where(eq(contactEmails.emailNormalized, normalizeEmail(e.email)))
      .orderBy(contactEmails.contactId)
      .all();
    const hit = hits.find((h) => couldBeSamePerson(incoming, h));
    if (hit) return { contactId: hit.contactId, matchedBy: "email" };
  }
  for (const p of row.phones) {
    const num = e164(p.phone);
    if (!num) continue;
    const hits = db
      .select({ contactId: contactPhones.contactId, firstName: contacts.firstName, lastName: contacts.lastName })
      .from(contactPhones)
      .innerJoin(contacts, eq(contacts.id, contactPhones.contactId))
      .where(eq(contactPhones.phoneE164, num))
      .orderBy(contactPhones.contactId)
      .all();
    const hit = hits.find((h) => couldBeSamePerson(incoming, h, true));
    if (hit) return { contactId: hit.contactId, matchedBy: "phone" };
  }
  // Name match only when the row has no email/phone AND exactly one
  // active contact matches — otherwise create new, dedupe queue handles it.
  if (row.emails.length === 0 && row.phones.length === 0) {
    const name = [row.firstName, row.lastName]
      .filter(Boolean)
      .join(" ")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
    const full = name || row.fullName?.trim().toLowerCase().replace(/\s+/g, " ");
    if (full) {
      const hits = db
        .select({ id: contacts.id, displayName: contacts.displayName })
        .from(contacts)
        .where(isNull(contacts.archivedAt))
        .all()
        .filter((c) => c.displayName.toLowerCase().replace(/\s+/g, " ") === full);
      if (hits.length === 1) {
        return { contactId: hits[0].id, matchedBy: "name" };
      }
    }
  }
  return null;
}

function loadSnapshot(contactId: number): StoredSnapshot | null {
  const c = db.select().from(contacts).where(eq(contacts.id, contactId)).get();
  if (!c) return null;
  const provenanceRows = db
    .select()
    .from(contactFieldSources)
    .where(eq(contactFieldSources.contactId, contactId))
    .all();
  const provenance: StoredSnapshot["provenance"] = {};
  for (const r of provenanceRows) {
    provenance[r.field as ScalarField] = r.source;
  }
  const emails = db
    .select()
    .from(contactEmails)
    .where(eq(contactEmails.contactId, contactId))
    .all();
  const phones = db
    .select()
    .from(contactPhones)
    .where(eq(contactPhones.contactId, contactId))
    .all();
  const socials = db
    .select()
    .from(contactSocials)
    .where(eq(contactSocials.contactId, contactId))
    .all();
  const birthday =
    c.birthdayMonth && c.birthdayDay
      ? `${String(c.birthdayMonth).padStart(2, "0")}-${String(c.birthdayDay).padStart(2, "0")}${c.birthdayYear ? `-${c.birthdayYear}` : ""}`
      : null;
  return {
    id: c.id,
    values: {
      first_name: c.firstName,
      last_name: c.lastName,
      title: c.title,
      company: c.company,
      location: c.location,
      bio: c.bio,
      birthday,
    },
    provenance,
    emailsNormalized: emails.map((e) => e.emailNormalized),
    phonesE164: phones.map((p) => p.phoneE164).filter((v): v is string => !!v),
    phonesRaw: phones.map((p) => p.phoneRaw),
    socialUrls: socials.map((s) => s.url),
  };
}

// ---------- apply ----------

const FIELD_COLUMNS: Record<
  Exclude<ScalarField, "birthday">,
  "firstName" | "lastName" | "title" | "company" | "location" | "bio"
> = {
  first_name: "firstName",
  last_name: "lastName",
  title: "title",
  company: "company",
  location: "location",
  bio: "bio",
};

export function applyScalarWrite(
  contactId: number,
  field: ScalarField,
  value: string | null,
  birthday: ImportRow["birthday"] | undefined,
  now: number
): void {
  if (field === "birthday") {
    db.update(contacts)
      .set({
        birthdayMonth: birthday?.month ?? null,
        birthdayDay: birthday?.day ?? null,
        birthdayYear: birthday?.year ?? null,
        updatedAt: now,
      })
      .where(eq(contacts.id, contactId))
      .run();
    return;
  }
  db.update(contacts)
    .set({
      [FIELD_COLUMNS[field]]: value,
      updatedAt: now,
      // A changed location invalidates its geocoded pin (SPEC §7a).
      ...(field === "location"
        ? { locationLat: null, locationLng: null, geocodeAttemptedAt: null }
        : {}),
    })
    .where(eq(contacts.id, contactId))
    .run();
}

export function upsertProvenance(
  contactId: number,
  field: ScalarField,
  source: string,
  syncRunId: number | null,
  now: number
): void {
  db.insert(contactFieldSources)
    .values({ contactId, field, source, syncRunId, updatedAt: now })
    .onConflictDoUpdate({
      target: [contactFieldSources.contactId, contactFieldSources.field],
      set: { source, syncRunId, updatedAt: now },
    })
    .run();
}

function applyPlan(
  plan: RowPlan,
  row: ImportRow,
  source: string,
  runId: number | null,
  e164: (raw: string) => string | null
): number {
  const now = Date.now();

  let contactId: number;
  if (plan.contactId === null) {
    const inserted = db
      .insert(contacts)
      .values({
        displayName: plan.displayName,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: contacts.id })
      .get();
    contactId = inserted.id;
  } else {
    contactId = plan.contactId;
  }

  for (const w of plan.writes) {
    applyScalarWrite(contactId, w.field, w.incoming, row.birthday, now);
    upsertProvenance(contactId, w.field, source, runId, now);
    // SPEC §5: every import carrying title/company emits a change row when
    // it overwrites a real prior value (filling an empty field is new info,
    // not a change; the planner already filtered normalization-only diffs).
    if (
      (w.field === "title" || w.field === "company") &&
      w.previous !== null &&
      w.previous !== ""
    ) {
      db.insert(contactChanges)
        .values({
          contactId,
          field: w.field,
          oldValue: w.previous,
          newValue: w.incoming,
          source,
          syncRunId: runId,
          detectedAt: now,
        })
        .run();
    }
  }

  const existingEmailCount = db
    .select({ id: contactEmails.id })
    .from(contactEmails)
    .where(eq(contactEmails.contactId, contactId))
    .all().length;
  plan.newEmails.forEach((e, i) => {
    db.insert(contactEmails)
      .values({
        contactId,
        email: e.email,
        emailNormalized: normalizeEmail(e.email),
        label: e.label ?? null,
        priority: existingEmailCount + i,
        source,
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
  });

  const existingPhoneCount = db
    .select({ id: contactPhones.id })
    .from(contactPhones)
    .where(eq(contactPhones.contactId, contactId))
    .all().length;
  plan.newPhones.forEach((p, i) => {
    db.insert(contactPhones)
      .values({
        contactId,
        phoneRaw: p.phone,
        phoneE164: e164(p.phone),
        label: p.label ?? null,
        priority: existingPhoneCount + i,
        source,
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
  });

  for (const s of plan.newSocials) {
    db.insert(contactSocials)
      .values({
        contactId,
        platform: s.platform,
        url: s.url,
        source,
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
  }

  // Photo: only fills an empty slot — imports never replace a chosen photo.
  if (row.photoBase64) {
    const c = db
      .select({ photoPath: contacts.photoPath })
      .from(contacts)
      .where(eq(contacts.id, contactId))
      .get();
    // Only the picture types a browser shows as a picture; anything else
    // a vCard calls a photo is left out. The file name carries a random
    // part: named by the contact's id alone, a deleted contact's picture
    // was the next contact's file (ids are handed out again).
    const ext = PHOTO_EXTENSIONS[row.photoBase64.mime.trim().toLowerCase()];
    if (c && !c.photoPath && ext) {
      const rel = path.join("attachments", "photos", `${contactId}-${crypto.randomBytes(6).toString("hex")}.${ext}`);
      fs.mkdirSync(path.join(DATA_DIR, "attachments", "photos"), {
        recursive: true,
      });
      try {
        fs.writeFileSync(
          path.join(DATA_DIR, rel),
          Buffer.from(row.photoBase64.data, "base64")
        );
        db.update(contacts)
          .set({ photoPath: rel })
          .where(eq(contacts.id, contactId))
          .run();
      } catch {
        // Bad base64 → skip photo, keep the rest of the row.
      }
    }
  }

  syncDisplayName(contactId);
  return contactId;
}

/**
 * Keep `display_name` in step with the name, then the primary email, then
 * the primary phone — after any write that could have changed one of them
 * (an import row, or the undo of one).
 */
export function syncDisplayName(contactId: number): void {
  const final = db.select().from(contacts).where(eq(contacts.id, contactId)).get();
  if (!final) return;
  const primaryEmail = db
    .select({ email: contactEmails.email })
    .from(contactEmails)
    .where(eq(contactEmails.contactId, contactId))
    .orderBy(contactEmails.priority)
    .get();
  const primaryPhone = db
    .select({ phoneRaw: contactPhones.phoneRaw })
    .from(contactPhones)
    .where(eq(contactPhones.contactId, contactId))
    .orderBy(contactPhones.priority)
    .get();
  const displayName = deriveDisplayName({
    firstName: final.firstName,
    lastName: final.lastName,
    primaryEmail: primaryEmail?.email ?? null,
    primaryPhone: primaryPhone?.phoneRaw ?? null,
  });
  if (displayName !== final.displayName) {
    db.update(contacts).set({ displayName }).where(eq(contacts.id, contactId)).run();
  }
}

// ---------- one row, any source ----------

export type ApplyImportRowResult =
  | {
      ok: true;
      /** What was (or, on a dry run, would be) written, and what conflicted. */
      plan: RowPlan;
      /** The matched or newly created contact; null only for a dry-run "new". */
      contactId: number | null;
    }
  | { ok: false; error: string };

/**
 * One person through the identity ladder and the field-conflict rules
 * (SPEC §8), as `source` — the single-row door the agent connector uses
 * (SPEC §14) and the same code path a CSV row takes. Conflicts are
 * reported in the plan and never forced: a field the owner edited, or
 * another source set, keeps its stored value while the row's other
 * fields still apply. No sync run is created; `runId` only stamps
 * provenance when the caller has one.
 */
export function applyImportRow(
  row: ImportRow,
  opts: {
    source: string;
    runId?: number | null;
    dryRun?: boolean;
    /**
     * Write to this contact instead of resolving one — the caller has
     * already decided who the row is about (the connector's "add this
     * email to contact 12"). The ladder is skipped, and so is the
     * needs-an-identity check: the contact is the identity.
     */
    contactId?: number;
    /**
     * Create a contact without consulting the ladder — the caller has
     * already established that nobody matches (the connector, after its
     * own email/profile check and a namesake the agent ruled out).
     */
    createNew?: boolean;
  }
): ApplyImportRowResult {
  if (!opts.source) return { ok: false, error: "source is required." };
  const region = phoneRegion();
  const e164 = (raw: string) => toE164(raw, region);
  let snapshot: StoredSnapshot | null;
  let matchedBy: ContactMatch["matchedBy"] | null = null;
  if (opts.contactId !== undefined) {
    snapshot = loadSnapshot(opts.contactId);
    if (!snapshot) return { ok: false, error: "Contact not found." };
  } else {
    if (!isImportableRow(row)) {
      return { ok: false, error: "A person needs at least a name, an email or a phone." };
    }
    const match = opts.createNew ? null : matchContact(row, e164);
    snapshot = match ? loadSnapshot(match.contactId) : null;
    matchedBy = match?.matchedBy ?? null;
  }
  const plan = planRow(row, snapshot, opts.source, e164);
  plan.matchedBy = matchedBy;
  if (opts.dryRun) return { ok: true, plan, contactId: plan.contactId };
  const contactId = db.transaction(() =>
    applyPlan(plan, row, opts.source, opts.runId ?? null, e164)
  );
  plan.contactId = contactId;
  return { ok: true, plan, contactId };
}

// ---------- orchestration ----------

// A run older than this still marked 'running' means the process died
// mid-import (rows are applied per-row transactionally, so partial work
// is consistent — the run just never got its final status).
const STALE_RUN_MS = 60 * 60 * 1000;

export function reclaimStaleRuns(): void {
  db.update(syncRuns)
    .set({
      status: "failed",
      error: "Interrupted — the app stopped before this run finished.",
      finishedAt: Date.now(),
    })
    .where(
      and(
        eq(syncRuns.status, "running"),
        // An agent's run (SPEC §14, Phase 17) is not the app's process:
        // it is closed by its own finish_run or by the next start_run.
        ne(syncRuns.kind, "agent_run"),
        lt(syncRuns.startedAt, Date.now() - STALE_RUN_MS)
      )
    )
    .run();
}

export type ImportRunResult =
  | { duplicateOf: number }
  | { runId: number | null; stats: ImportStats; plans: RowPlan[] };

export function executeImport(opts: {
  rows: ImportRow[];
  kind: ImportKind;
  fileName: string;
  fileSha256: string;
  mappingJson?: string;
  dryRun: boolean;
  force?: boolean;
}): ImportRunResult {
  const region = phoneRegion();
  const e164 = (raw: string) => toE164(raw, region);

  if (!opts.dryRun && !opts.force) {
    const dup = db
      .select({ id: syncRuns.id })
      .from(syncRuns)
      .where(
        and(
          eq(syncRuns.fileSha256, opts.fileSha256),
          eq(syncRuns.status, "success")
        )
      )
      .get();
    if (dup) return { duplicateOf: dup.id };
  }

  let runId: number | null = null;
  if (!opts.dryRun) {
    runId = db
      .insert(syncRuns)
      .values({
        kind: opts.kind,
        fileName: opts.fileName,
        fileSha256: opts.fileSha256,
        mappingJson: opts.mappingJson ?? null,
        status: "running",
        startedAt: Date.now(),
      })
      .returning({ id: syncRuns.id })
      .get().id;
  }

  const plans: RowPlan[] = [];
  // Dry-run can't see its own would-be inserts, so track provisional keys to
  // flag in-file duplicates honestly.
  const provisionalKeys = new Set<string>();

  for (const row of opts.rows) {
    if (!isImportableRow(row)) {
      plans.push({
        status: "error",
        contactId: null,
        matchedBy: null,
        displayName: "(empty row)",
        writes: [],
        conflicts: [],
        newEmails: [],
        newPhones: [],
        newSocials: [],
        error: "Row has no name, email, or phone.",
      });
      continue;
    }
    try {
      const match = matchContact(row, e164);
      const snapshot = match ? loadSnapshot(match.contactId) : null;
      const plan = planRow(row, snapshot, sourceOf(opts.kind), e164);
      plan.matchedBy = match?.matchedBy ?? null;

      if (opts.dryRun && plan.status === "new") {
        // SPEC §8: a second in-file row resolving to the same contact diffs
        // against the first's result — the preview must predict that with
        // every identity key the confirm run will match on (email, E.164
        // phone, social URL), not just emails.
        const keys = [
          ...row.emails.map((e) => `e:${normalizeEmail(e.email)}`),
          ...row.phones
            .map((p) => e164(p.phone))
            .filter((n): n is string => !!n)
            .map((n) => `p:${n}`),
          ...row.socials.map((s) => `u:${normalizeLinkedInUrl(s.url) ?? s.url}`),
        ];
        const dupKey = keys.find((k) => provisionalKeys.has(k));
        if (dupKey) {
          plan.status = "updated";
          plan.error = "Merges with an earlier row in this file.";
        }
        keys.forEach((k) => provisionalKeys.add(k));
      }

      if (!opts.dryRun && plan.status !== "error") {
        db.transaction(() => {
          // Backfill the id so the stored report can link new contacts.
          plan.contactId = applyPlan(plan, row, sourceOf(opts.kind), runId, e164);
        });
      }
      plans.push(plan);
    } catch (err) {
      plans.push({
        status: "error",
        contactId: null,
        matchedBy: null,
        displayName: row.fullName ?? row.emails[0]?.email ?? "(row)",
        writes: [],
        conflicts: [],
        newEmails: [],
        newPhones: [],
        newSocials: [],
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  }

  const stats = summarize(plans);
  if (runId !== null) {
    // Fail loud with a reason: zero rows = the file yielded nothing
    // importable (empty/headers-only/drifted shape), all-errors = every
    // row failed. Neither is a quiet failed-with-null-error.
    const failure =
      stats.total === 0
        ? "No importable rows — the file is empty or its shape wasn't recognized."
        : stats.errors === stats.total
          ? `All ${stats.total} row(s) failed to apply.`
          : null;
    db.update(syncRuns)
      .set({
        status: failure ? "failed" : "success",
        error: failure,
        statsJson: JSON.stringify(stats),
        reportJson: JSON.stringify(plans.slice(0, 5000)),
        finishedAt: Date.now(),
      })
      .where(eq(syncRuns.id, runId))
      .run();
  }
  return { runId, stats, plans };
}
