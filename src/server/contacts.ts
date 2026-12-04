"use server";

import fs from "node:fs";
import path from "node:path";

import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { DATA_DIR, db } from "@/db/client";
import {
  attachments,
  contactEmails,
  contactFieldSources,
  contactPhones,
  contacts,
  contactSocials,
  contactTags,
  groupMembers,
  groups,
  noteMentions,
  notes,
  reminders,
  tags,
} from "@/db/schema";
import { requireAuth } from "@/lib/auth";
import { recomputeContact } from "@/lib/cadence/recompute";
import { pruneOrphanAnnotations } from "@/server/ai-annotations";
import { MEMBERSHIP_BATCH_MAX, setTagMembership } from "@/server/membership-core";
import {
  deriveDisplayName,
  isValidBirthday,
  normalizeEmail,
  safeWebUrl,
} from "@/lib/contacts/normalize";
import { toE164 } from "@/lib/imports/phone";
import { getSetting } from "@/lib/settings";
import { unlinkMentionsOf } from "@/server/note-sync";
import { relinkAttendeeEmails, repointAttendeeContact } from "@/server/sync/calendar";

const emailRow = z.object({
  email: z.string().trim().email(),
  label: z.string().trim().max(40).optional().default(""),
});
const phoneRow = z.object({
  phone: z.string().trim().min(1).max(40),
  label: z.string().trim().max(40).optional().default(""),
});
const socialRow = z.object({
  platform: z.enum(["linkedin", "twitter", "github", "website", "other"]),
  // A web address only (and "www.acme.com" gains its https://): the link
  // is rendered as something to click, so it may not be a script.
  url: z
    .string()
    .trim()
    .max(500)
    .transform((value, ctx) => {
      const url = safeWebUrl(value);
      if (url === null) {
        ctx.addIssue({ code: "custom", message: "is not a web address" });
        return z.NEVER;
      }
      return url;
    }),
});

const contactPayload = z.object({
  firstName: z.string().trim().max(100).default(""),
  lastName: z.string().trim().max(100).default(""),
  title: z.string().trim().max(200).default(""),
  company: z.string().trim().max(200).default(""),
  location: z.string().trim().max(200).default(""),
  bio: z.string().trim().max(1000).default(""),
  descriptionMd: z.string().max(100_000).default(""),
  birthdayMonth: z.number().int().nullable().default(null),
  birthdayDay: z.number().int().nullable().default(null),
  birthdayYear: z.number().int().min(1900).max(2100).nullable().default(null),
  emails: z.array(emailRow).max(20).default([]),
  phones: z.array(phoneRow).max(20).default([]),
  socials: z.array(socialRow).max(20).default([]),
  tagIds: z.array(z.number().int()).max(100).default([]),
  groupIds: z.array(z.number().int()).max(100).default([]),
});

export type ContactPayload = z.infer<typeof contactPayload>;
export type ContactFormState = { error?: string };

// Scalar fields whose provenance we track (SPEC §1). Multi-value rows carry
// their own source column.
type ScalarFieldName =
  | "first_name"
  | "last_name"
  | "title"
  | "company"
  | "location"
  | "bio"
  | "description_md"
  | "birthday";

/**
 * Rows added with "Add" and left empty are not mistakes to report — they
 * are nothing. Dropped before validation, which used to answer an empty
 * row with "emails.0.email: Invalid email address".
 */
function dropBlankRows(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const keep = (list: unknown, field: string) =>
    Array.isArray(list)
      ? list.filter((row) => typeof (row as Record<string, unknown> | null)?.[field] === "string" && ((row as Record<string, string>)[field]).trim() !== "")
      : list;
  out.emails = keep(out.emails, "email");
  out.phones = keep(out.phones, "phone");
  out.socials = keep(out.socials, "url");
  return out;
}

const FIELD_WORDS: Record<string, string> = {
  firstName: "First name",
  lastName: "Last name",
  title: "Title",
  company: "Company",
  location: "Location",
  bio: "Bio",
  descriptionMd: "Notes about this person",
  birthdayYear: "Birthday year",
  emails: "Email",
  phones: "Phone",
  socials: "Link",
};

/** A validation failure in the words on the form: "Link 2 is not a web address." */
function describeIssue(issue: { path: PropertyKey[]; message: string; code?: string; maximum?: unknown }): string {
  const [field, index] = issue.path;
  const name = FIELD_WORDS[String(field)] ?? "A field";
  const which = typeof index === "number" ? `${name} ${index + 1}` : name;
  if (issue.code === "too_big" && typeof issue.maximum === "number") {
    return `${which} is too long — ${issue.maximum.toLocaleString("en-GB")} characters at most.`;
  }
  if (String(field) === "emails") return `${which} is not an email address.`;
  if (String(field) === "socials") return `${which} is not a web address.`;
  return `${which}: ${issue.message}`;
}

function parsePayload(formData: FormData): ContactPayload | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("payload") ?? "{}"));
  } catch {
    return { error: "Malformed form payload." };
  }
  const parsed = contactPayload.safeParse(dropBlankRows(raw));
  if (!parsed.success) {
    return { error: describeIssue(parsed.error.issues[0]) };
  }
  const p = parsed.data;
  if (!isValidBirthday(p.birthdayMonth, p.birthdayDay)) {
    return { error: "Birthday needs both a valid month and day." };
  }
  if (
    !p.firstName &&
    !p.lastName &&
    p.emails.length === 0 &&
    p.phones.length === 0
  ) {
    return { error: "A contact needs at least a name, email, or phone." };
  }
  return p;
}

function scalarValues(p: ContactPayload) {
  return {
    firstName: p.firstName || null,
    lastName: p.lastName || null,
    title: p.title || null,
    company: p.company || null,
    location: p.location || null,
    bio: p.bio || null,
    descriptionMd: p.descriptionMd || null,
    birthdayMonth: p.birthdayMonth,
    birthdayDay: p.birthdayDay,
    birthdayYear: p.birthdayYear,
    displayName: deriveDisplayName({
      firstName: p.firstName,
      lastName: p.lastName,
      primaryEmail: p.emails[0]?.email ?? null,
      primaryPhone: p.phones[0]?.phone ?? null,
    }),
  };
}

/**
 * Bring the contact's emails, phones and links to what the form holds —
 * changing only what differs. A row the owner did not touch keeps its
 * source, its creation time and (for links) its handle: rewriting every
 * row as "typed by you" on each save made imported addresses look
 * hand-edited, and took away an agent's ability to undo what it added
 * (its undo recognises its own rows by source and time). Duplicates in
 * the form collapse instead of failing on the unique index.
 */
function writeMultiValueRows(contactId: number, p: ContactPayload, now: number) {
  // ---- emails, keyed by normalised address
  const wantEmails = new Map<string, { email: string; label: string | null; priority: number }>();
  p.emails.forEach((e) => {
    const normalized = normalizeEmail(e.email);
    if (!wantEmails.has(normalized)) {
      wantEmails.set(normalized, { email: e.email, label: e.label || null, priority: wantEmails.size });
    }
  });
  const haveEmails = db.select().from(contactEmails).where(eq(contactEmails.contactId, contactId)).all();
  for (const row of haveEmails) {
    const want = wantEmails.get(row.emailNormalized);
    if (!want) {
      db.delete(contactEmails).where(eq(contactEmails.id, row.id)).run();
    } else if (row.email !== want.email || row.label !== want.label || row.priority !== want.priority) {
      db.update(contactEmails)
        .set({ email: want.email, label: want.label, priority: want.priority })
        .where(eq(contactEmails.id, row.id))
        .run();
    }
  }
  const keptEmails = new Set(haveEmails.map((r) => r.emailNormalized));
  for (const [normalized, want] of wantEmails) {
    if (keptEmails.has(normalized)) continue;
    db.insert(contactEmails)
      .values({ contactId, email: want.email, emailNormalized: normalized, label: want.label, priority: want.priority, source: "user", createdAt: now })
      .run();
  }
  // A meeting already synced with this address as an unmatched attendee
  // becomes theirs now, not at the next prep sweep (SPEC §9e).
  relinkAttendeeEmails(new Set(wantEmails.keys()), contactId, now);

  // ---- phones, keyed by E.164 where the number parses, else as typed
  const region = getSetting<string>("phone_default_region") ?? undefined;
  const phoneKey = (raw: string, e164: string | null) => e164 ?? `raw:${raw.trim()}`;
  const wantPhones = new Map<string, { raw: string; e164: string | null; label: string | null; priority: number }>();
  p.phones.forEach((ph) => {
    const e164 = toE164(ph.phone, region);
    const key = phoneKey(ph.phone, e164);
    if (!wantPhones.has(key)) {
      wantPhones.set(key, { raw: ph.phone, e164, label: ph.label || null, priority: wantPhones.size });
    }
  });
  const havePhones = db.select().from(contactPhones).where(eq(contactPhones.contactId, contactId)).all();
  const keptPhones = new Set<string>();
  for (const row of havePhones) {
    const key = phoneKey(row.phoneRaw, row.phoneE164);
    const want = wantPhones.get(key);
    if (!want || keptPhones.has(key)) {
      db.delete(contactPhones).where(eq(contactPhones.id, row.id)).run();
      continue;
    }
    keptPhones.add(key);
    if (row.phoneRaw !== want.raw || row.label !== want.label || row.priority !== want.priority) {
      db.update(contactPhones)
        .set({ phoneRaw: want.raw, label: want.label, priority: want.priority })
        .where(eq(contactPhones.id, row.id))
        .run();
    }
  }
  for (const [key, want] of wantPhones) {
    if (keptPhones.has(key)) continue;
    db.insert(contactPhones)
      .values({ contactId, phoneRaw: want.raw, phoneE164: want.e164, label: want.label, priority: want.priority, source: "user", createdAt: now })
      .run();
  }

  // ---- links, keyed by address
  const wantSocials = new Map<string, string>();
  p.socials.forEach((s) => {
    if (!wantSocials.has(s.url)) wantSocials.set(s.url, s.platform);
  });
  const haveSocials = db.select().from(contactSocials).where(eq(contactSocials.contactId, contactId)).all();
  for (const row of haveSocials) {
    const platform = wantSocials.get(row.url);
    if (platform === undefined) {
      db.delete(contactSocials).where(eq(contactSocials.id, row.id)).run();
    } else if (row.platform !== platform) {
      db.update(contactSocials).set({ platform }).where(eq(contactSocials.id, row.id)).run();
    }
  }
  const keptUrls = new Set(haveSocials.map((r) => r.url));
  for (const [url, platform] of wantSocials) {
    if (keptUrls.has(url)) continue;
    db.insert(contactSocials)
      .values({ contactId, platform, url, handle: null, source: "user", createdAt: now })
      .run();
  }
}

// Stamp provenance only for fields this save actually changed (SPEC §1:
// hand-editing *a field* flips that field to user — an untouched save must
// not flip imported fields and provoke false conflicts on re-import).
function changedScalarFields(
  p: ContactPayload,
  prev: typeof contacts.$inferSelect | undefined
): ScalarFieldName[] {
  const vals = scalarValues(p);
  const pairs: [ScalarFieldName, unknown, unknown][] = [
    ["first_name", vals.firstName, prev?.firstName ?? null],
    ["last_name", vals.lastName, prev?.lastName ?? null],
    ["title", vals.title, prev?.title ?? null],
    ["company", vals.company, prev?.company ?? null],
    ["location", vals.location, prev?.location ?? null],
    ["bio", vals.bio, prev?.bio ?? null],
    ["description_md", vals.descriptionMd, prev?.descriptionMd ?? null],
  ];
  const changed = pairs
    .filter(([, next, before]) => next !== before)
    .map(([field]) => field);
  const birthdayBefore = prev
    ? [prev.birthdayMonth, prev.birthdayDay, prev.birthdayYear]
    : [null, null, null];
  const birthdayNext = [p.birthdayMonth, p.birthdayDay, p.birthdayYear];
  if (birthdayNext.some((v, i) => v !== birthdayBefore[i])) {
    changed.push("birthday");
  }
  return changed;
}

function writeProvenance(
  contactId: number,
  fields: ScalarFieldName[],
  now: number
) {
  for (const field of fields) {
    db.insert(contactFieldSources)
      .values({ contactId, field, source: "user", updatedAt: now })
      .onConflictDoUpdate({
        target: [contactFieldSources.contactId, contactFieldSources.field],
        set: { source: "user", updatedAt: now },
      })
      .run();
  }
}

/**
 * Tags as the form holds them: memberships that stay are left alone (and
 * keep the time they were made), ones unticked are removed, new ones
 * added. A tag deleted in another tab since the form was opened is
 * ignored rather than failing the whole save.
 */
function writeTags(contactId: number, tagIds: number[], now: number) {
  const wanted = new Set(tagIds);
  const existing = wanted.size
    ? new Set(db.select({ id: tags.id }).from(tags).where(inArray(tags.id, [...wanted])).all().map((t) => t.id))
    : new Set<number>();
  const have = new Set(
    db.select({ tagId: contactTags.tagId }).from(contactTags).where(eq(contactTags.contactId, contactId)).all().map((r) => r.tagId)
  );
  for (const tagId of have) {
    if (!wanted.has(tagId)) {
      db.delete(contactTags).where(and(eq(contactTags.contactId, contactId), eq(contactTags.tagId, tagId))).run();
    }
  }
  for (const tagId of wanted) {
    if (have.has(tagId) || !existing.has(tagId)) continue;
    db.insert(contactTags).values({ contactId, tagId, createdAt: now }).run();
  }
}

/** Groups, by the same rule as tags. */
function writeGroups(contactId: number, groupIds: number[], now: number) {
  const wanted = new Set(groupIds);
  const existing = wanted.size
    ? new Set(db.select({ id: groups.id }).from(groups).where(inArray(groups.id, [...wanted])).all().map((g) => g.id))
    : new Set<number>();
  const have = new Set(
    db.select({ groupId: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.contactId, contactId)).all().map((r) => r.groupId)
  );
  for (const groupId of have) {
    if (!wanted.has(groupId)) {
      db.delete(groupMembers).where(and(eq(groupMembers.contactId, contactId), eq(groupMembers.groupId, groupId))).run();
    }
  }
  for (const groupId of wanted) {
    if (have.has(groupId) || !existing.has(groupId)) continue;
    db.insert(groupMembers).values({ contactId, groupId, createdAt: now }).run();
  }
}

export async function createContactAction(
  _prev: ContactFormState,
  formData: FormData
): Promise<ContactFormState> {
  await requireAuth();
  const p = parsePayload(formData);
  if ("error" in p) return p;
  const now = Date.now();
  // better-sqlite3 is a single synchronous connection: statements issued via
  // `db` inside this callback run within the BEGIN/COMMIT drizzle emits.
  const contactId = db.transaction(() => {
    const row = db
      .insert(contacts)
      .values({ ...scalarValues(p), createdAt: now, updatedAt: now })
      .returning({ id: contacts.id })
      .get();
    writeMultiValueRows(row.id, p, now);
    writeProvenance(row.id, changedScalarFields(p, undefined), now);
    writeTags(row.id, p.tagIds, now);
    writeGroups(row.id, p.groupIds, now);
    return row.id;
  });
  revalidatePath("/contacts");
  redirect(`/contacts/${contactId}`);
}

export async function updateContactAction(
  contactId: number,
  _prev: ContactFormState,
  formData: FormData
): Promise<ContactFormState> {
  await requireAuth();
  const p = parsePayload(formData);
  if ("error" in p) return p;
  const now = Date.now();
  db.transaction(() => {
    const prev = db
      .select()
      .from(contacts)
      .where(eq(contacts.id, contactId))
      .get();
    const locationChanged =
      (scalarValues(p).location ?? null) !== (prev?.location ?? null);
    db.update(contacts)
      .set({
        ...scalarValues(p),
        updatedAt: now,
        // A changed location invalidates its pin (SPEC §7a).
        ...(locationChanged
          ? { locationLat: null, locationLng: null, geocodeAttemptedAt: null }
          : {}),
      })
      .where(eq(contacts.id, contactId))
      .run();
    writeMultiValueRows(contactId, p, now);
    writeProvenance(contactId, changedScalarFields(p, prev), now);
    writeTags(contactId, p.tagIds, now);
    writeGroups(contactId, p.groupIds, now);
  });
  revalidatePath("/contacts");
  revalidatePath(`/contacts/${contactId}`);
  redirect(`/contacts/${contactId}`);
}

// The inline-editable table cells (SPEC §7: the list edits like cells,
// not like a form). One field per save keeps the provenance rule exact:
// only the touched field flips to 'user'.
const INLINE_FIELDS = {
  title: "title",
  company: "company",
  location: "location",
} as const;
type InlineField = keyof typeof INLINE_FIELDS;

const inlineFieldInput = z.object({
  contactId: z.number().int().positive(),
  field: z.enum(["title", "company", "location"]),
  value: z.string().trim().max(200),
});

export async function updateContactFieldAction(input: {
  contactId: number;
  field: InlineField;
  value: string;
}): Promise<{ ok: true; value: string | null } | { error: string }> {
  await requireAuth();
  const parsed = inlineFieldInput.safeParse(input);
  if (!parsed.success) {
    return {
      error:
        typeof input?.value === "string" && input.value.trim().length > 200
          ? "That is too long to save — 200 characters at most."
          : "That could not be saved.",
    };
  }
  const { contactId, field } = parsed.data;
  const value = parsed.data.value || null;

  const prev = db
    .select()
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .get();
  if (!prev) return { error: "Contact not found." };
  // An untouched commit (click in, click out) must not flip provenance to
  // 'user' — that would provoke a false conflict on the next import.
  if ((prev[INLINE_FIELDS[field]] ?? null) === value) {
    return { ok: true, value };
  }

  const now = Date.now();
  db.transaction(() => {
    db.update(contacts)
      .set({
        [INLINE_FIELDS[field]]: value,
        updatedAt: now,
        // A changed location invalidates its pin (SPEC §7a).
        ...(field === "location"
          ? { locationLat: null, locationLng: null, geocodeAttemptedAt: null }
          : {}),
      })
      .where(eq(contacts.id, contactId))
      .run();
    db.insert(contactFieldSources)
      .values({ contactId, field, source: "user", updatedAt: now })
      .onConflictDoUpdate({
        target: [contactFieldSources.contactId, contactFieldSources.field],
        set: { source: "user", updatedAt: now },
      })
      .run();
  });
  revalidatePath("/contacts");
  revalidatePath(`/contacts/${contactId}`);
  return { ok: true, value };
}

export async function toggleStarAction(contactId: number): Promise<void> {
  await requireAuth();
  const row = db
    .select({ starred: contacts.starred })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .get();
  if (!row) return;
  db.update(contacts)
    .set({ starred: !row.starred, updatedAt: Date.now() })
    .where(eq(contacts.id, contactId))
    .run();
  revalidatePath("/contacts");
  revalidatePath(`/contacts/${contactId}`);
}

export async function setArchivedAction(
  contactId: number,
  archived: boolean
): Promise<void> {
  await requireAuth();
  db.update(contacts)
    .set({
      archivedAt: archived ? Date.now() : null,
      updatedAt: Date.now(),
    })
    .where(eq(contacts.id, contactId))
    .run();
  revalidatePath("/contacts");
  revalidatePath(`/contacts/${contactId}`);
}

export async function bulkAddTagAction(
  contactIds: number[],
  tagId: number
): Promise<void> {
  await requireAuth();
  const ids = contactIds.filter((n) => Number.isInteger(n)).slice(0, MEMBERSHIP_BATCH_MAX);
  setTagMembership(ids, tagId, true);
  revalidatePath("/contacts");
}

export async function bulkSetArchivedAction(
  contactIds: number[],
  archived: boolean
): Promise<void> {
  await requireAuth();
  const ids = contactIds.filter((n) => Number.isInteger(n)).slice(0, 1000);
  const now = Date.now();
  db.transaction(() => {
    for (const contactId of ids) {
      db.update(contacts)
        .set({ archivedAt: archived ? now : null, updatedAt: now })
        .where(eq(contacts.id, contactId))
        .run();
    }
  });
  revalidatePath("/contacts");
  revalidatePath("/today");
}

export async function deleteContactAction(
  contactId: number,
  confirmName: string
): Promise<{ error?: string }> {
  await requireAuth();
  const row = db
    .select({
      displayName: contacts.displayName,
      photoPath: contacts.photoPath,
    })
    .from(contacts)
    .where(eq(contacts.id, contactId))
    .get();
  if (!row) return {};
  if (confirmName.trim() !== row.displayName) {
    return { error: "Typed name doesn't match — contact not deleted." };
  }
  // Collect file paths before the cascade removes the rows that point at
  // them; note attachments and the photo are owned by the contact's data.
  const noteIds = db
    .select({ id: notes.id })
    .from(notes)
    .where(eq(notes.contactId, contactId))
    .all()
    .map((n) => n.id);
  const files = noteIds.length
    ? db
        .select({ path: attachments.path })
        .from(attachments)
        .where(inArray(attachments.noteId, noteIds))
        .all()
        .map((f) => f.path)
    : [];
  if (row.photoPath) files.push(row.photoPath);
  // SPEC §4: a surviving reminder becomes standalone *with a note in its
  // body* — "Send Sarah the deck" firing later must still say who Sarah
  // was. The FK only nulls contact_id; the annotation is on us.
  const attachedReminders = db
    .select({ id: reminders.id, body: reminders.body })
    .from(reminders)
    .where(eq(reminders.contactId, contactId))
    .all();
  for (const r of attachedReminders) {
    const note = `(Was attached to deleted contact "${row.displayName}".)`;
    db.update(reminders)
      .set({
        body: r.body ? `${r.body}\n\n${note}` : note,
        updatedAt: Date.now(),
      })
      .where(eq(reminders.id, r.id))
      .run();
  }
  // A counting note filed here may have been a touch for everyone it
  // @-mentioned (SPEC §3); the cascade takes the note and its mentions,
  // so those contacts' derived columns are recomputed once it is gone.
  const mentioned = db
    .selectDistinct({ contactId: noteMentions.contactId })
    .from(noteMentions)
    .innerJoin(notes, eq(noteMentions.noteId, notes.id))
    .where(and(eq(notes.contactId, contactId), isNotNull(noteMentions.contactId)))
    .all()
    .map((m) => m.contactId)
    .filter((id): id is number => id !== null && id !== contactId);
  // Notes on other people that @-mention this one keep the name as plain
  // text, and stored meeting attendees stop pointing at the id: it is
  // about to be free, and the next contact to get it must inherit neither.
  unlinkMentionsOf("contact", contactId);
  repointAttendeeContact(contactId, null, Date.now());
  db.delete(contacts).where(eq(contacts.id, contactId)).run();
  // The cascade took this contact's change rows too; their AI verdicts and
  // the profile card must not outlive them (ids get reused).
  pruneOrphanAnnotations("contact_profile");
  pruneOrphanAnnotations("change_triage");
  for (const id of mentioned) recomputeContact(id);
  for (const rel of files) {
    fs.rmSync(path.join(DATA_DIR, rel), { force: true });
  }
  revalidatePath("/contacts");
  redirect("/contacts");
}
