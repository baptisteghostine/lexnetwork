import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// Timestamps are unix epoch milliseconds (see SCHEMA.md conventions).
// `source` values: 'user' | 'csv' | 'vcard' | 'linkedin' | 'google_contacts'
//                | 'gmail' | 'calendar' | 'merge' | 'ai' | 'agent'
// ('agent' = the owner's Claude through the connector, SPEC §14.)

export const contacts = sqliteTable(
  "contacts",
  {
    id: integer("id").primaryKey(),
    firstName: text("first_name"),
    lastName: text("last_name"),
    // Derived: maintained by app on every write (see SCHEMA.md).
    displayName: text("display_name").notNull(),
    photoPath: text("photo_path"),
    title: text("title"),
    company: text("company"),
    // The person's LinkedIn headline exactly as they wrote it, refreshed
    // by every sync that carries one (SPEC §9g, 2026-12-18). `title` and
    // `company` are read out of it once and then guarded by provenance;
    // this is the whole line — including what is not their job, like a
    // board seat — kept for search. LinkedIn's text, never hand-edited.
    headline: text("headline"),
    location: text("location"),
    locationLat: real("location_lat"),
    locationLng: real("location_lng"),
    // Last time the LinkedIn profile enricher (SPEC §9d) looked this
    // contact up, whether or not it found anything. Stamped on every
    // attempt so the queue advances past people whose profile carries no
    // location instead of retrying them forever; a re-check window lets
    // them come round again eventually.
    locationCheckedAt: integer("location_checked_at"),
    // Last time the same enricher read this contact's whole profile —
    // roles with their descriptions, schools, About (SPEC §9d, career
    // history, 2026-12-18). Stamped only when LinkedIn answered with a
    // response that carries those sections, whether or not it had any;
    // a response that was only the top of the profile stamps nothing here.
    careerCheckedAt: integer("career_checked_at"),
    // Last Nominatim lookup for this contact's location string (SPEC §7a
    // city placement, decision #4). Stamped on misses too, same rationale
    // as location_checked_at; cleared by imports when the location text
    // itself changes, so a moved contact re-geocodes.
    geocodeAttemptedAt: integer("geocode_attempted_at"),
    bio: text("bio"),
    descriptionMd: text("description_md"),
    birthdayMonth: integer("birthday_month"),
    birthdayDay: integer("birthday_day"),
    birthdayYear: integer("birthday_year"),
    starred: integer("starred", { mode: "boolean" }).notNull().default(false),
    archivedAt: integer("archived_at"),
    cadenceDays: integer("cadence_days"),
    cadenceAssignedAt: integer("cadence_assigned_at"),
    // When the owner last made a keep-in-touch decision about this person.
    // Distinguishes "deliberately no cadence" from "never triaged" — both
    // of which have cadence_days IS NULL. Drives the board's
    // Uncategorized vs "Don't keep in touch" columns (SPEC §3a).
    cadenceReviewedAt: integer("cadence_reviewed_at"),
    snoozedUntil: integer("snoozed_until"),
    // Derived: recomputed by the cadence engine, never hand-written.
    lastInteractionAt: integer("last_interaction_at"),
    // Derived: recomputed by the cadence engine, never hand-written.
    nextTouchAt: integer("next_touch_at"),
    // "Worth reconnecting" (SPEC §3, owner request 2026-09-04): when this
    // contact was last offered as a resurface pick, and when the owner
    // waved one away. Both gate the cooldown so picks rotate through the
    // un-cadenced long tail instead of repeating.
    resurfacedAt: integer("resurfaced_at"),
    resurfaceDismissedAt: integer("resurface_dismissed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("idx_contacts_next_touch")
      .on(t.nextTouchAt)
      .where(sql`archived_at IS NULL AND cadence_days IS NOT NULL`),
    index("idx_contacts_birthday")
      .on(t.birthdayMonth, t.birthdayDay)
      .where(sql`archived_at IS NULL`),
    index("idx_contacts_starred").on(t.starred).where(sql`starred = 1`),
    index("idx_contacts_company").on(t.company),
    index("idx_contacts_created").on(t.createdAt),
    index("idx_contacts_last_interaction").on(t.lastInteractionAt),
  ]
);

export const contactEmails = sqliteTable(
  "contact_emails",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    emailNormalized: text("email_normalized").notNull(),
    label: text("label"),
    priority: integer("priority").notNull().default(0),
    source: text("source").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_emails_contact_normalized").on(
      t.contactId,
      t.emailNormalized
    ),
    index("idx_emails_normalized").on(t.emailNormalized),
  ]
);

export const contactPhones = sqliteTable(
  "contact_phones",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    phoneRaw: text("phone_raw").notNull(),
    phoneE164: text("phone_e164"),
    label: text("label"),
    priority: integer("priority").notNull().default(0),
    source: text("source").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_phones_contact_e164").on(t.contactId, t.phoneE164),
    index("idx_phones_e164")
      .on(t.phoneE164)
      .where(sql`phone_e164 IS NOT NULL`),
  ]
);

export const contactSocials = sqliteTable(
  "contact_socials",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    url: text("url").notNull(),
    handle: text("handle"),
    source: text("source").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_socials_contact_url").on(t.contactId, t.url),
    index("idx_socials_url").on(t.url),
    index("idx_socials_linkedin")
      .on(t.contactId)
      .where(sql`platform = 'linkedin'`),
  ]
);

export const tags = sqliteTable("tags", {
  id: integer("id").primaryKey(),
  name: text("name").notNull().unique(),
  color: text("color").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const contactTags = sqliteTable(
  "contact_tags",
  {
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    tagId: integer("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.tagId] }),
    index("idx_contact_tags_tag").on(t.tagId),
  ]
);

// Per-field provenance for scalar contact fields (see SCHEMA.md).
export const contactFieldSources = sqliteTable(
  "contact_field_sources",
  {
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    field: text("field").notNull(),
    source: text("source").notNull(),
    syncRunId: integer("sync_run_id").references(() => syncRuns.id, {
      onDelete: "set null",
    }),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.field] })]
);

// One row per sync tick or file import (see SCHEMA.md).
export const syncRuns = sqliteTable(
  "sync_runs",
  {
    id: integer("id").primaryKey(),
    // 'csv_import' | 'vcard_import' | 'linkedin_import' | 'gmail' |
    // 'calendar' | 'google_contacts' | 'dedupe_scan' | 'export' | 'backup'
    kind: text("kind").notNull(),
    fileName: text("file_name"),
    fileSha256: text("file_sha256"),
    // Column mapping used (CSV), JSON.
    mappingJson: text("mapping_json"),
    cursorBefore: text("cursor_before"),
    cursorAfter: text("cursor_after"),
    // 'running' | 'success' | 'failed' | 'partial'
    status: text("status").notNull(),
    // {new, updated, unchanged, conflicts, errors}, JSON.
    statsJson: text("stats_json"),
    // Row-level diff report, JSON — large, load lazily.
    reportJson: text("report_json"),
    error: text("error"),
    startedAt: integer("started_at").notNull(),
    finishedAt: integer("finished_at"),
  },
  (t) => [
    index("idx_sync_runs_kind").on(t.kind, t.startedAt),
    index("idx_sync_runs_sha").on(t.fileSha256),
  ]
);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  // JSON-encoded value.
  value: text("value").notNull(),
});

export const contactChanges = sqliteTable(
  "contact_changes",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    // 'company' | 'title'
    field: text("field").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    source: text("source").notNull(),
    syncRunId: integer("sync_run_id").references(() => syncRuns.id, {
      onDelete: "set null",
    }),
    detectedAt: integer("detected_at").notNull(),
    dismissedAt: integer("dismissed_at"),
    // Owner logged an interaction from the Today card.
    actedAt: integer("acted_at"),
    // Stamped when this change went out in a network-updates email, so the
    // next one only carries what the owner hasn't been told yet. Distinct
    // from the daily digest, which mirrors whatever Today shows right now
    // and may therefore repeat a change until it's dismissed or acted on.
    notifiedAt: integer("notified_at"),
  },
  (t) => [
    // The Today "reason to reach out" cards.
    index("idx_changes_open")
      .on(t.detectedAt)
      .where(sql`dismissed_at IS NULL AND acted_at IS NULL`),
    index("idx_changes_contact").on(t.contactId, t.detectedAt),
  ]
);

// Pulled forward from Phase 7 (shape verbatim from SCHEMA.md): the Phase 6
// filter compiler's "current OR past company" and education dimensions —
// and the ex-Googlers AC — need these to exist. LinkedIn import populates
// them in Phase 7.
export const workHistory = sqliteTable(
  "work_history",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    company: text("company").notNull(),
    companyNormalized: text("company_normalized").notNull(),
    title: text("title"),
    // ISO 'YYYY-MM' or 'YYYY' — sources give partial dates; lexicographic
    // ISO ordering still sorts correctly (SCHEMA.md).
    startDate: text("start_date"),
    endDate: text("end_date"),
    isCurrent: integer("is_current", { mode: "boolean" })
      .notNull()
      .default(false),
    // What the person wrote about the role on their profile (SPEC §9c
    // profile capture, 2026-11-19) — where a team or coverage area is
    // usually said when the headline does not say it. Bounded on write.
    description: text("description"),
    source: text("source").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_work_company").on(t.companyNormalized)]
);

export const education = sqliteTable(
  "education",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    school: text("school").notNull(),
    degree: text("degree"),
    field: text("field"),
    startYear: integer("start_year"),
    endYear: integer("end_year"),
    source: text("source").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_education_school").on(t.school)]
);

export const customFields = sqliteTable("custom_fields", {
  id: integer("id").primaryKey(),
  name: text("name").notNull().unique(),
  // 'text' | 'number' | 'date' | 'single_select' | 'multi_select'
  kind: text("kind").notNull(),
  // JSON array for select kinds.
  options: text("options"),
  sortOrder: integer("sort_order"),
  createdAt: integer("created_at").notNull(),
});

export const customFieldValues = sqliteTable(
  "custom_field_values",
  {
    id: integer("id").primaryKey(),
    customFieldId: integer("custom_field_id")
      .notNull()
      .references(() => customFields.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    // One populated per kind — keeps number/date filters real comparisons.
    valueText: text("value_text"),
    valueNumber: real("value_number"),
    valueDate: integer("value_date"),
    // multi_select array, JSON.
    valueJson: text("value_json"),
  },
  (t) => [
    uniqueIndex("uq_cfv_field_contact").on(t.customFieldId, t.contactId),
    index("idx_cfv_field_number").on(t.customFieldId, t.valueNumber),
    index("idx_cfv_field_date").on(t.customFieldId, t.valueDate),
    index("idx_cfv_field_text").on(t.customFieldId, t.valueText),
  ]
);

export const views = sqliteTable("views", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  // Versioned {v:1,...} — code-versioned JSON (SCHEMA.md).
  filterJson: text("filter_json").notNull(),
  sortJson: text("sort_json"),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const integrationAccounts = sqliteTable(
  "integration_accounts",
  {
    id: integer("id").primaryKey(),
    // 'google' | 'linkedin' — one connection per provider (SPEC §9/§9a).
    provider: text("provider").notNull(),
    accountEmail: text("account_email").notNull(),
    scopes: text("scopes").notNull(),
    // Encrypted at rest via lib/crypto (SESSION_SECRET-derived key).
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    tokenExpiresAt: integer("token_expires_at"),
    gmailHistoryId: text("gmail_history_id"),
    gmailBackfillDone: integer("gmail_backfill_done", { mode: "boolean" })
      .notNull()
      .default(false),
    calendarSyncToken: text("calendar_sync_token"),
    peopleSyncToken: text("people_sync_token"),
    // JSON array incl. aliases, for email direction detection.
    myAddresses: text("my_addresses"),
    // JSON array of snapshot domains the LinkedIn token can actually pull
    // (observed at connect time — LinkedIn varies this per product/version).
    linkedinDomains: text("linkedin_domains"),
    linkedinSnapshotAt: integer("linkedin_snapshot_at"),
    // 'active' | 'error' | 'revoked'
    status: text("status").notNull(),
    lastError: text("last_error"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("uq_integration_provider").on(t.provider)]
);

export const calendarEvents = sqliteTable(
  "calendar_events",
  {
    id: integer("id").primaryKey(),
    // Google event id (instances of recurring events have unique ids
    // under singleEvents=true) — the upsert key.
    eventKey: text("event_key").notNull(),
    accountId: integer("account_id")
      .notNull()
      .references(() => integrationAccounts.id, { onDelete: "cascade" }),
    summary: text("summary"),
    startsAt: integer("starts_at").notNull(),
    endsAt: integer("ends_at"),
    allDay: integer("all_day", { mode: "boolean" }).notNull().default(false),
    // Google event status: 'confirmed' | 'tentative' (cancelled = deleted row).
    status: text("status").notNull(),
    // Owner's own response: 'accepted' | 'declined' | 'tentative' | 'needsAction'.
    myResponse: text("my_response"),
    // JSON [{email, name, contactId|null}] — matched at sync time.
    attendees: text("attendees"),
    htmlLink: text("html_link"),
    // Pre-meeting brief (SPEC §9e): the brief as built, and the
    // exactly-once ledger for having told the owner about it.
    prepJson: text("prep_json"),
    preppedAt: integer("prepped_at"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_calendar_event").on(t.eventKey),
    index("idx_calendar_events_start").on(t.startsAt),
  ]
);

// "People you met" (SPEC §9f): calendar attendees and email counterparts
// who aren't contacts yet. Suggestion only — SPEC §9's "never auto-create"
// stands; approving one is the owner's click. recent_json carries enough
// metadata (message ids, subjects, event keys, dates) to backfill the
// interactions on approval without another API call.
export const contactSuggestions = sqliteTable(
  "contact_suggestions",
  {
    id: integer("id").primaryKey(),
    emailNormalized: text("email_normalized").notNull(),
    email: text("email").notNull(),
    name: text("name"),
    // 'calendar' | 'gmail' — where first seen; both sources keep bumping it.
    source: text("source").notNull(),
    // Sightings by kind, so ranking can weigh "I wrote to them" over
    // "they wrote to me" and a meeting over both.
    outboundCount: integer("outbound_count").notNull().default(0),
    inboundCount: integer("inbound_count").notNull().default(0),
    meetingCount: integer("meeting_count").notNull().default(0),
    firstSeenAt: integer("first_seen_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
    lastTitle: text("last_title"),
    // JSON [{kind, key, occurredAt, title, direction}] — newest first,
    // bounded (SUGGESTION_RECENT_MAX).
    recentJson: text("recent_json"),
    dismissedAt: integer("dismissed_at"),
    // Set on approval, or when a contact later gained this email.
    contactId: integer("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_suggestions_email").on(t.emailNormalized),
    index("idx_suggestions_open")
      .on(t.lastSeenAt)
      .where(sql`dismissed_at IS NULL AND contact_id IS NULL`),
  ]
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: integer("id").primaryKey(),
    // 'gmail_sync' | 'calendar_sync' | 'digest' | 'backup' | 'dedupe_scan' |
    // 'reminder_fire' | 'geocode' | 'ai_batch_tag' | 'meeting_prep'
    kind: text("kind").notNull(),
    payloadJson: text("payload_json"),
    // Prevents double-enqueue of e.g. today's digest.
    dedupeKey: text("dedupe_key"),
    runAt: integer("run_at").notNull(),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
    // 'pending' | 'running' | 'success' | 'failed' | 'dead'
    status: text("status").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lastError: text("last_error"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_jobs_pending").on(t.runAt).where(sql`status = 'pending'`),
    uniqueIndex("uq_jobs_dedupe")
      .on(t.dedupeKey)
      .where(sql`dedupe_key IS NOT NULL`),
  ]
);

export const reminders = sqliteTable(
  "reminders",
  {
    id: integer("id").primaryKey(),
    // Contact-attached reminders survive contact deletion as standalone.
    contactId: integer("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    title: text("title").notNull(),
    body: text("body"),
    dueAt: integer("due_at").notNull(),
    // RFC 5545 recurrence — held only by the defining row of a series.
    rrule: text("rrule"),
    // Occurrences point at the defining reminder.
    seriesId: integer("series_id"),
    firedAt: integer("fired_at"),
    completedAt: integer("completed_at"),
    snoozedUntil: integer("snoozed_until"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    // Occurrences + one-offs — what the scheduler and Today scan.
    index("idx_reminders_due")
      .on(t.dueAt)
      .where(sql`completed_at IS NULL AND rrule IS NULL`),
    index("idx_reminders_contact").on(t.contactId),
  ]
);

export const groups = sqliteTable(
  "groups",
  {
    id: integer("id").primaryKey(),
    name: text("name").notNull(),
    emoji: text("emoji"),
    parentId: integer("parent_id").references((): AnySQLiteColumn => groups.id, {
      onDelete: "set null",
    }),
    sortOrder: integer("sort_order"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    // SQLite treats NULLs as distinct in unique indexes, so root-level
    // uniqueness needs its own partial index.
    uniqueIndex("uq_groups_parent_name")
      .on(t.parentId, t.name)
      .where(sql`parent_id IS NOT NULL`),
    uniqueIndex("uq_groups_root_name")
      .on(t.name)
      .where(sql`parent_id IS NULL`),
  ]
);

export const groupMembers = sqliteTable(
  "group_members",
  {
    groupId: integer("group_id")
      .notNull()
      .references(() => groups.id, { onDelete: "cascade" }),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.contactId] }),
    index("idx_group_members_contact").on(t.contactId),
  ]
);

export const notes = sqliteTable(
  "notes",
  {
    id: integer("id").primaryKey(),
    // null = standalone note (not attached to a contact).
    contactId: integer("contact_id").references(() => contacts.id, {
      onDelete: "cascade",
    }),
    bodyMd: text("body_md").notNull().default(""),
    summaryAi: text("summary_ai"),
    countsForTouch: integer("counts_for_touch", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_notes_contact").on(t.contactId, t.createdAt)]
);

export const noteMentions = sqliteTable(
  "note_mentions",
  {
    id: integer("id").primaryKey(),
    noteId: integer("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    contactId: integer("contact_id").references(() => contacts.id, {
      onDelete: "cascade",
    }),
    groupId: integer("group_id").references(() => groups.id, {
      onDelete: "cascade",
    }),
  },
  (t) => [
    uniqueIndex("uq_mentions_note_contact")
      .on(t.noteId, t.contactId)
      .where(sql`contact_id IS NOT NULL`),
    uniqueIndex("uq_mentions_note_group")
      .on(t.noteId, t.groupId)
      .where(sql`group_id IS NOT NULL`),
    index("idx_mentions_contact").on(t.contactId),
  ]
);

export const attachments = sqliteTable(
  "attachments",
  {
    id: integer("id").primaryKey(),
    noteId: integer("note_id")
      .notNull()
      .references(() => notes.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    // Relative to DATA_DIR, e.g. "attachments/12/photo.png".
    path: text("path").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_attachments_note").on(t.noteId)]
);

export const interactions = sqliteTable(
  "interactions",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    // 'email' | 'meeting' | 'message' | 'manual' | 'reminder_fired'
    kind: text("kind").notNull(),
    // 'inbound' | 'outbound' | null
    direction: text("direction"),
    occurredAt: integer("occurred_at").notNull(),
    title: text("title"),
    // JSON: thread id, participants, event id, conversation id…
    meta: text("meta"),
    source: text("source").notNull(),
    // Idempotency key for synced/imported rows (gmail msg id, event id…).
    sourceKey: text("source_key"),
    countsForTouch: integer("counts_for_touch", { mode: "boolean" }).notNull(),
    // Which sync/import run wrote this row (SCHEMA.md; column added by
    // migration #9 — 0001 omitted it).
    syncRunId: integer("sync_run_id").references(() => syncRuns.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_interactions_source")
      .on(t.contactId, t.source, t.sourceKey)
      .where(sql`source_key IS NOT NULL`),
    index("idx_interactions_contact_time").on(t.contactId, t.occurredAt),
    index("idx_interactions_time").on(t.occurredAt),
    index("idx_interactions_touch")
      .on(t.contactId, t.occurredAt)
      .where(sql`counts_for_touch = 1`),
  ]
);

// Dedupe suggestion queue (SCHEMA.md `duplicate_candidates`, SPEC §10).
// Dismissal memory lives here: 'dismissed' rows persist and suppress
// re-suggestion — and a merge transfers the loser's dismissals to the
// winner before the cascade. The merged pair's own row dies with the
// loser via FK cascade (the loser id no longer exists to re-suggest);
// 'merged' stays in the status enum for potential future use.
export const duplicateCandidates = sqliteTable(
  "duplicate_candidates",
  {
    id: integer("id").primaryKey(),
    // Canonical a < b.
    contactAId: integer("contact_a_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    contactBId: integer("contact_b_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    score: real("score").notNull(),
    // e.g. ["email_match","jw:0.93","same_company"]
    reasonsJson: text("reasons_json").notNull(),
    // 'open' | 'dismissed' | 'merged'
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    resolvedAt: integer("resolved_at"),
  },
  (t) => [
    uniqueIndex("uq_duplicate_pair").on(t.contactAId, t.contactBId),
    index("idx_duplicates_status").on(t.status, t.score),
  ]
);

// Merge audit + undo source of truth (SCHEMA.md `merge_log`). Deliberately
// no FKs on contact ids: the winner may itself merge away later and the
// log must stay immutable — the undo path verifies referents in code.
export const mergeLog = sqliteTable(
  "merge_log",
  {
    id: integer("id").primaryKey(),
    winnerContactId: integer("winner_contact_id").notNull(),
    loserContactId: integer("loser_contact_id").notNull(),
    // Full loser row + all child rows, enough to rebuild it byte-identical.
    loserSnapshotJson: text("loser_snapshot_json").notNull(),
    // Id lists per table moved to the winner, for repointing back on undo.
    repointedJson: text("repointed_json").notNull(),
    fieldDecisionsJson: text("field_decisions_json").notNull(),
    mergedAt: integer("merged_at").notNull(),
    undoneAt: integer("undone_at"),
  },
  (t) => [index("idx_merge_log_time").on(t.mergedAt)]
);

// Related-contacts edges (SCHEMA.md `contact_relationships`). Canonical
// contact_a_id < contact_b_id; direction-bearing labels set `directed`
// with the convention that the relation reads A→B ("A introduced_by B").
export const contactRelationships = sqliteTable(
  "contact_relationships",
  {
    id: integer("id").primaryKey(),
    contactAId: integer("contact_a_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    contactBId: integer("contact_b_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    directed: integer("directed", { mode: "boolean" }).notNull().default(false),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_relationship").on(t.contactAId, t.contactBId, t.label),
    index("idx_relationships_b").on(t.contactBId),
  ]
);

// AI audit log (SCHEMA.md `ai_calls`, SPEC §11): one row per model call,
// prompt/response verbatim, token counts, latency — the audit screen's
// source of truth. No AI call ever skips this table.
export const aiCalls = sqliteTable(
  "ai_calls",
  {
    id: integer("id").primaryKey(),
    // 'nl_search' | 'auto_tag' | 'openers' | 'summarize' | 'ask_plan' |
    // 'ask_answer' | 'meeting_prep' | 'voice' | 'change_triage' | 'draft' |
    // 'ask_step' | 'enrich' | 'digest' | 'followup'
    feature: text("feature").notNull(),
    model: text("model").notNull(),
    prompt: text("prompt").notNull(),
    response: text("response"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: integer("latency_ms"),
    // 'success' | 'error'
    status: text("status").notNull(),
    error: text("error"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_ai_calls_feature").on(t.feature, t.createdAt)]
);

// AI suggestion queue (SCHEMA.md `ai_suggestions`, SPEC §11): output always
// lands here for review — "AI never writes user data directly" is enforced
// by making this the only path.
// AI annotations (SPEC §11, owner request 2026-09-26): model-written,
// non-authoritative sidecars keyed by what they describe — a job change's
// triage (kind 'change_triage', subject = contact_changes.id), a
// contact's "what I know" profile ('contact_profile', subject =
// contacts.id), a meeting's follow-up ledger ('meeting_followup',
// subject = calendar_events.id). Never a contact field: an annotation is
// shown beside the data, and regenerating one replaces the row.
export const aiAnnotations = sqliteTable(
  "ai_annotations",
  {
    id: integer("id").primaryKey(),
    kind: text("kind").notNull(),
    subjectId: integer("subject_id").notNull(),
    payloadJson: text("payload_json").notNull(),
    model: text("model").notNull(),
    aiCallId: integer("ai_call_id").references(() => aiCalls.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("uq_ai_annotations_subject").on(t.kind, t.subjectId)]
);

export const aiSuggestions = sqliteTable(
  "ai_suggestions",
  {
    id: integer("id").primaryKey(),
    // 'tag' for now; generic for future suggestion kinds.
    kind: text("kind").notNull(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    // {tagName, isNewTag, confidence, rationale}
    payloadJson: text("payload_json").notNull(),
    aiCallId: integer("ai_call_id").references(() => aiCalls.id, {
      onDelete: "set null",
    }),
    // 'pending' | 'approved' | 'rejected'
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    resolvedAt: integer("resolved_at"),
  },
  (t) => [index("idx_ai_suggestions_status").on(t.status, t.createdAt)]
);

// Agent connector ledger (SCHEMA.md `agent_grants` / `agent_calls`, SPEC
// §14; migration 0020). The owner's Claude reaches Rolo through an MCP
// endpoint: a grant is one client the owner authorised, a call is one
// tool invocation. Tokens are stored as SHA-256 hex and never in clear.
export const agentGrants = sqliteTable(
  "agent_grants",
  {
    id: integer("id").primaryKey(),
    clientId: text("client_id").notNull(),
    // What Settings shows for it ("Claude").
    clientName: text("client_name"),
    // Space-separated: 'read' | 'read write'
    scope: text("scope").notNull(),
    // The MCP URL these tokens are bound to (RFC 8707 audience).
    resource: text("resource").notNull(),
    // Authorization-code leg: set at consent, cleared when exchanged.
    codeHash: text("code_hash"),
    codeExpiresAt: integer("code_expires_at"),
    // PKCE S256 challenge and the redirect the code was issued to.
    codeChallenge: text("code_challenge"),
    redirectUri: text("redirect_uri"),
    accessTokenHash: text("access_token_hash"),
    accessExpiresAt: integer("access_expires_at"),
    refreshTokenHash: text("refresh_token_hash"),
    refreshExpiresAt: integer("refresh_expires_at"),
    // The refresh token the current one replaced: seeing it again means
    // a rotated token was replayed, and the grant is revoked.
    previousRefreshHash: text("previous_refresh_hash"),
    createdAt: integer("created_at").notNull(),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
  },
  (t) => [
    uniqueIndex("uq_agent_grants_code")
      .on(t.codeHash)
      .where(sql`code_hash IS NOT NULL`),
    uniqueIndex("uq_agent_grants_access")
      .on(t.accessTokenHash)
      .where(sql`access_token_hash IS NOT NULL`),
    uniqueIndex("uq_agent_grants_refresh")
      .on(t.refreshTokenHash)
      .where(sql`refresh_token_hash IS NOT NULL`),
    index("idx_agent_grants_previous_refresh").on(t.previousRefreshHash),
  ]
);

export const agentCalls = sqliteTable(
  "agent_calls",
  {
    id: integer("id").primaryKey(),
    grantId: integer("grant_id").references(() => agentGrants.id, {
      onDelete: "set null",
    }),
    tool: text("tool").notNull(),
    // The validated arguments, as called. Never a token.
    argsJson: text("args_json").notNull(),
    // 'success' | 'error' | 'refused'
    status: text("status").notNull(),
    error: text("error"),
    // One line for the activity page: "Logged an email to Ana Silva".
    summary: text("summary"),
    // The person the call was about, when it was about one.
    contactId: integer("contact_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    // Null for a read. For a write: [{table, id, op, before?}] — what it
    // changed and what undoing it needs.
    writesJson: text("writes_json"),
    // Caller-supplied; a repeat of a successful call is answered from the
    // first one instead of writing twice.
    idempotencyKey: text("idempotency_key"),
    durationMs: integer("duration_ms"),
    createdAt: integer("created_at").notNull(),
    undoneAt: integer("undone_at"),
  },
  (t) => [
    index("idx_agent_calls_time").on(t.createdAt),
    index("idx_agent_calls_contact").on(t.contactId, t.createdAt),
    index("idx_agent_calls_writes")
      .on(t.createdAt)
      .where(sql`writes_json IS NOT NULL`),
    uniqueIndex("uq_agent_calls_idempotency")
      .on(t.tool, t.idempotencyKey)
      .where(sql`idempotency_key IS NOT NULL AND status = 'success'`),
  ]
);

// ---------- WhatsApp, per person (SPEC §15) ----------

// One row per contact whose 1:1 WhatsApp chat the owner has linked. The
// row is the whole of what Rolo knows about the owner's WhatsApp: no chat
// list, no other numbers. Identity is the number, never the name.
export const whatsappLinks = sqliteTable(
  "whatsapp_links",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    // The chat's identity: the number in E.164 digits, no "+".
    waId: text("wa_id").notNull(),
    // What the owner calls this person in WhatsApp ("John" for Chris).
    savedName: text("saved_name").notNull(),
    syncEnabled: integer("sync_enabled", { mode: "boolean" }).notNull().default(false),
    // Import history from this moment on; null = from when it was linked.
    syncFrom: integer("sync_from"),
    // The earliest moment the laptop collector has confirmed covering.
    collectorCoveredFrom: integer("collector_covered_from"),
    // Last time the collector reported on this chat, even with nothing new.
    lastSyncedAt: integer("last_synced_at"),
    // The rolling summary of everything older than the retained text.
    summaryMd: text("summary_md"),
    // Every message up to here is reflected in summary_md.
    summaryCoversThrough: integer("summary_covers_through"),
    summaryUpdatedAt: integer("summary_updated_at"),
    // The version before the last update, so one update can be undone.
    summaryPrevMd: text("summary_prev_md"),
    summaryPrevCoversThrough: integer("summary_prev_covers_through"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_whatsapp_links_contact").on(t.contactId),
    uniqueIndex("uq_whatsapp_links_wa_id").on(t.waId),
  ]
);

// One row per message of a linked chat. The row outlives its text: after
// retention the body is cleared and the row stays, so counts hold and a
// later re-import cannot bring purged text back.
export const whatsappMessages = sqliteTable(
  "whatsapp_messages",
  {
    id: integer("id").primaryKey(),
    linkId: integer("link_id")
      .notNull()
      .references(() => whatsappLinks.id, { onDelete: "cascade" }),
    // WhatsApp's own message id (collector), or "export:<hash>" (phone export).
    messageKey: text("message_key").notNull(),
    // 'inbound' | 'outbound'
    direction: text("direction").notNull(),
    sentAt: integer("sent_at").notNull(),
    // 'text' | 'media' | 'call' | 'other' — media itself never leaves the laptop.
    kind: text("kind").notNull(),
    body: text("body"),
    // 'collector' | 'export'
    source: text("source").notNull(),
    // Set when the text is both past retention and covered by the summary;
    // the text is cleared once this passes (and it is still covered).
    purgeAfter: integer("purge_after"),
    bodyPurgedAt: integer("body_purged_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_whatsapp_messages_key").on(t.linkId, t.messageKey),
    index("idx_whatsapp_messages_time").on(t.linkId, t.sentAt),
  ]
);

// ---------- Outreach (SPEC §16) ----------

// "Drafts to send": an email written for the owner to send themselves.
// Rolo never sends mail; a draft ends when the owner says it was sent
// (or a matching send is logged), or discards it.
export const outreachDrafts = sqliteTable(
  "outreach_drafts",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    // The campaign this draft belongs to — a campaign is a group (SPEC §16).
    groupId: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
    // 'first' | 'nudge' | 'reply' | 'other'
    kind: text("kind").notNull(),
    toEmail: text("to_email"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    // 'open' | 'sent' | 'discarded'
    status: text("status").notNull().default("open"),
    // 'agent' | 'user'
    source: text("source").notNull(),
    // The timeline row that records the send, once there is one.
    interactionId: integer("interaction_id").references(() => interactions.id, { onDelete: "set null" }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    sentAt: integer("sent_at"),
    discardedAt: integer("discarded_at"),
  },
  (t) => [
    index("idx_outreach_drafts_status").on(t.status, t.createdAt),
    index("idx_outreach_drafts_contact").on(t.contactId, t.status),
  ]
);

// ---------- Firms and address guesses (SPEC §17) ----------

// What Rolo knows about an employer as a firm: its tier, and how its
// email addresses are formed. Keyed by the same comparison form that
// folds spellings in list_companies — there is no companies table, and
// a contact belongs to a firm only through the text of `contacts.company`.
export const firms = sqliteTable(
  "firms",
  {
    id: integer("id").primaryKey(),
    companyKey: text("company_key").notNull(),
    // The spelling shown, as first recorded.
    name: text("name").notNull(),
    tier: text("tier"),
    // 'user' | 'agent' — who set the tier. An agent's is one the owner approved.
    tierSource: text("tier_source"),
    tierNote: text("tier_note"),
    emailDomain: text("email_domain"),
    // One of EMAIL_PATTERNS (lib/outreach/email-pattern.ts), e.g. 'first.last'.
    emailPattern: text("email_pattern"),
    // 'user' | 'agent'
    emailSource: text("email_source"),
    // For an agent's: 'seen_in_mail' | 'published'.
    emailBasis: text("email_basis"),
    emailNote: text("email_note"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [uniqueIndex("uq_firms_key").on(t.companyKey), index("idx_firms_tier").on(t.tier)]
);

// An address Rolo worked out for someone rather than was given. A row
// exists only once the owner has acted on a suggestion (or one bounced):
// suggestions themselves are computed, never stored.
export const emailGuesses = sqliteTable(
  "email_guesses",
  {
    id: integer("id").primaryKey(),
    contactId: integer("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    emailNormalized: text("email_normalized").notNull(),
    domain: text("domain").notNull(),
    pattern: text("pattern").notNull(),
    // 'accepted' (on the contact, unproven) | 'confirmed' (they answered
    // from it) | 'bounced' | 'dismissed' (the owner said no)
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("uq_email_guesses_contact_email").on(t.contactId, t.emailNormalized),
    index("idx_email_guesses_domain").on(t.domain, t.status),
  ]
);

export type Contact = typeof contacts.$inferSelect;
export type NewContact = typeof contacts.$inferInsert;
export type ContactEmail = typeof contactEmails.$inferSelect;
export type ContactPhone = typeof contactPhones.$inferSelect;
export type ContactSocial = typeof contactSocials.$inferSelect;
export type Tag = typeof tags.$inferSelect;
