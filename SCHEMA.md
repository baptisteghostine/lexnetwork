# SCHEMA.md — Rolo Data Model

SQLite via better-sqlite3 + Drizzle. Conventions:
- `id` = `INTEGER PRIMARY KEY` (SQLite rowid alias) unless noted.
- Timestamps = `INTEGER` unix epoch **milliseconds**, named `*_at`. Nullable when the event may not have happened.
- Booleans = `INTEGER` 0/1.
- `source` columns = TEXT enum: `'user' | 'csv' | 'vcard' | 'linkedin' | 'google_contacts' | 'gmail' | 'calendar' | 'merge' | 'ai' | 'agent' | 'whatsapp'` (`whatsapp` = the derived per-day rows of a linked chat, SPEC §15; ai only ever via approved suggestions; `agent` = the owner's Claude writing through the connector, SPEC §14, added 2026-11-19 — no migration, the columns are plain TEXT).
- All FKs declared with `ON DELETE` behavior stated; `PRAGMA foreign_keys = ON` at every connection open, plus `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`.

Tables the brief listed are all here, plus **four additions** (each flagged inline): `contact_field_sources`, `duplicate_candidates`, `ai_suggestions`, `settings`. Rationale in their sections; if you'd rather fold any of them elsewhere, say so before Phase 1.

---

## contacts

| column | type | notes |
|---|---|---|
| id | INTEGER PK | |
| first_name | TEXT | nullable |
| last_name | TEXT | nullable |
| display_name | TEXT NOT NULL | maintained by app on write: `first last` → else email → else phone → else "Unnamed"; avoids COALESCE soup in every query and is what FTS indexes |
| photo_path | TEXT | relative path under `data/attachments/` |
| title | TEXT | current title (denormalized from work_history's current row when imports write both) |
| company | TEXT | current company, same note |
| location | TEXT | freeform as entered |
| location_lat / location_lng | REAL | nullable; set by the geocode job (SPEC §7a) |
| location_checked_at | INTEGER | nullable; last LinkedIn profile-location lookup (SPEC §9d), stamped on every attempt including misses so the queue advances |
| headline | TEXT | nullable; added 2026-12-18 (migration 0025). The person's LinkedIn headline exactly as written, at most 500 characters, refreshed by every sync or profile read that carries one (SPEC §9g). `title` and `company` are read out of it once and then guarded by provenance; this is the whole line, kept for search — including what is not their job (a board seat, an advisory role). LinkedIn's text: no provenance row, never a change or a conflict, never hand-edited |
| career_checked_at | INTEGER | nullable; added 2026-12-18 (migration 0024). Last time the enricher read this contact's *whole* profile — roles, schools, About (SPEC §9d). Stamped only when something was read (a role, a school or About), for a profile the run has shown to be genuinely empty or gone, or when the address now carries another person's name; a top-card answer or a lone empty one leaves it as it was, and the person is asked about again a week after `location_checked_at` (which every answer stamps, so it doubles as "last asked"). Due again after 180 days, or when a company change is detected after it |
| geocode_attempted_at | INTEGER | nullable; last Nominatim lookup for this location string (SPEC §7a), stamped on misses too, cleared with lat/lng whenever the location text changes |
| bio | TEXT | short one-liner from imports |
| description_md | TEXT | owner's freeform markdown |
| birthday_month | INTEGER | 1–12, nullable |
| birthday_day | INTEGER | 1–31, nullable (month+day set together, CHECK) |
| birthday_year | INTEGER | nullable independently |
| starred | INTEGER NOT NULL DEFAULT 0 | |
| archived_at | INTEGER | null = active; timestamp beats a boolean (you'll want "archived when") |
| cadence_days | INTEGER | null = no keep-in-touch |
| cadence_assigned_at | INTEGER | base for next_touch when no interaction yet |
| cadence_reviewed_at | INTEGER | when the owner last made a keep-in-touch decision. Splits the two meanings of `cadence_days IS NULL`: never triaged (null) vs deliberately excluded (set) — the board's `Uncategorized` and `Don't keep in touch` columns (SPEC §3a). Added in migration 0014 |
| snoozed_until | INTEGER | cleared by counting interactions |
| last_interaction_at | INTEGER | **derived** — max counting interaction; recomputed by cadence engine |
| next_touch_at | INTEGER | **derived** — see SPEC §3; the single most-queried column |
| resurfaced_at | INTEGER | nullable; when this contact was last offered as a "Worth reconnecting" pick (SPEC §3). Gates the cooldown so picks rotate. Added in migration 0018 |
| resurface_dismissed_at | INTEGER | nullable; the owner waved the pick away ("not now"). Same cooldown. Added in migration 0018 |
| created_at / updated_at | INTEGER NOT NULL | |

Why birthday as three INTs, not a date string: year-less birthdays are the common case; separate columns make the "birthdays in next 7 days incl. year wrap" query a sane indexed expression instead of substr() gymnastics.

**Indexes**
- `idx_contacts_next_touch ON contacts(next_touch_at) WHERE archived_at IS NULL AND cadence_days IS NOT NULL` — the Today queue.
- `idx_contacts_birthday ON contacts(birthday_month, birthday_day) WHERE archived_at IS NULL`
- `idx_contacts_company ON contacts(company)` , `idx_contacts_created ON contacts(created_at)`, `idx_contacts_starred ON contacts(starred) WHERE starred = 1`
- `idx_contacts_last_interaction ON contacts(last_interaction_at)` — "haven't spoken since" filters.

## contact_field_sources  *(added table — provenance per scalar field)*

| column | type | notes |
|---|---|---|
| contact_id | INTEGER FK → contacts ON DELETE CASCADE | |
| field | TEXT | e.g. 'title', 'company', 'location', 'bio', 'birthday' |
| source | TEXT NOT NULL | enum above |
| sync_run_id | INTEGER FK → sync_runs ON DELETE SET NULL | which run set it |
| updated_at | INTEGER NOT NULL | |
| PK | (contact_id, field) | |

Of the four added tables this is the one I feel strongest about: per-field provenance is a stated core requirement, and a JSON blob on `contacts` would be unqueryable for "show me everything LinkedIn last touched" and un-diffable in conflict resolution. Multi-value tables below carry their own `source` column instead (each row has exactly one origin).

## contact_emails

| column | type |
|---|---|
| id | INTEGER PK |
| contact_id | INTEGER NOT NULL FK → contacts ON DELETE CASCADE |
| email | TEXT NOT NULL (as entered) |
| email_normalized | TEXT NOT NULL (lowercased; gmail dot/plus-stripped) |
| label | TEXT ('work','home','other'…) |
| priority | INTEGER NOT NULL DEFAULT 0 (0 = primary) |
| source | TEXT NOT NULL |
| created_at | INTEGER NOT NULL |

- `UNIQUE(contact_id, email_normalized)`
- `idx_emails_normalized ON contact_emails(email_normalized)` — **the** join column for Gmail sync, dedupe, and import identity. Not globally unique: two not-yet-merged contacts may share one; dedupe finds them via this index.

## contact_phones

Same shape: `phone_raw`, `phone_e164` (nullable — not everything parses), `label`, `priority`, `source`. `UNIQUE(contact_id, phone_e164)`, `idx_phones_e164 ON contact_phones(phone_e164) WHERE phone_e164 IS NOT NULL`.

## contact_socials

`id, contact_id FK CASCADE, platform TEXT ('linkedin','twitter','github','website','other'), url TEXT NOT NULL, handle TEXT, source, created_at`.
- `UNIQUE(contact_id, url)`
- `idx_socials_url ON contact_socials(url)` — LinkedIn profile URL is the identity key for LinkedIn imports; this index makes that lookup fast. Partial index `idx_socials_linkedin ON contact_socials(contact_id) WHERE platform='linkedin'` serves the has-linkedin filter.

## work_history

`id, contact_id FK CASCADE, company TEXT NOT NULL, company_normalized TEXT NOT NULL, title TEXT, start_date TEXT (ISO 'YYYY-MM' or 'YYYY'), end_date TEXT nullable, is_current INTEGER NOT NULL DEFAULT 0, description TEXT (added 2026-11-19, migration 0023), source, created_at`.
- `description` is what the person wrote about the role on their profile (SPEC §9c career history), at most 1,500 characters — third-party text. Only rows with `source = 'linkedin_profile'` (read off a captured profile page) normally have one. The LinkedIn imports keep one current row with `source = 'linkedin'` from the headline; a capture converts that row to `linkedin_profile` rather than adding a second, and the imports leave a `linkedin_profile` current row at the same employer alone.
- `idx_work_company ON work_history(company_normalized)` — powers "current OR past company" filters ("ex-Googlers").
- Dates as TEXT because sources give partial dates ('2021', '2021-03'); lexicographic ISO ordering still sorts correctly. Flagged below.

## education

`id, contact_id FK CASCADE, school TEXT NOT NULL, degree TEXT, field TEXT, start_year INTEGER, end_year INTEGER, source, created_at`. `idx_education_school ON education(school)`.

## notes

`id, contact_id INTEGER FK → contacts ON DELETE CASCADE nullable (null = standalone note), body_md TEXT NOT NULL DEFAULT '', summary_ai TEXT nullable, counts_for_touch INTEGER NOT NULL DEFAULT 0, created_at, updated_at`.
- `idx_notes_contact ON notes(contact_id, created_at DESC)`.
- The note's timeline entry is the note row itself (kind 'note' in the union), *not* duplicated into `interactions` — one source of truth; the cadence engine's "max counting interaction" query unions notes where `counts_for_touch=1` — both `notes.contact_id = ?` and notes joined through `note_mentions.contact_id = ?` (SPEC §3, 2026-09-22).
- Notes written in the "Log interaction" dialog are ordinary note rows with `created_at` = the interaction's `occurred_at` and `counts_for_touch = 0` (the interaction row carries the touch).

## note_mentions

`id, note_id FK → notes ON DELETE CASCADE, contact_id FK → contacts ON DELETE CASCADE nullable, group_id FK → groups ON DELETE CASCADE nullable, CHECK (one of contact_id/group_id set)`.
- `UNIQUE(note_id, contact_id, group_id)`; `idx_mentions_contact ON note_mentions(contact_id)` — "notes mentioning this person" on their timeline.

## attachments

`id, note_id INTEGER NOT NULL FK → notes ON DELETE CASCADE, filename TEXT NOT NULL, mime TEXT NOT NULL, size_bytes INTEGER NOT NULL, path TEXT NOT NULL (relative, under data/attachments/), created_at`.
- `idx_attachments_note ON attachments(note_id)`. Files on disk, path in DB (SQLite blobs would bloat backups and exports). Contact photos reuse the same directory but are referenced from `contacts.photo_path` directly — photos aren't note-owned.

## interactions

Everything externally-sourced or manually logged (notes live in `notes`):

| column | type | notes |
|---|---|---|
| id | INTEGER PK | |
| contact_id | INTEGER NOT NULL FK → contacts ON DELETE CASCADE | |
| kind | TEXT NOT NULL | 'email' \| 'meeting' \| 'message' \| 'manual' \| 'reminder_fired' |
| direction | TEXT | 'inbound' \| 'outbound' \| null |
| occurred_at | INTEGER NOT NULL | |
| title | TEXT | subject / event title / free text. For email: subject only — never a body |
| meta | TEXT (JSON) | thread id, other participants, event id, conversation id |
| source | TEXT NOT NULL | |
| source_key | TEXT | idempotency key: gmail msg id, calendar event+occurrence id, linkedin convo+ts |
| counts_for_touch | INTEGER NOT NULL | precomputed at insert per SPEC §3 rules |
| sync_run_id | INTEGER FK → sync_runs ON DELETE SET NULL | |
| created_at | INTEGER NOT NULL | |

- `UNIQUE(contact_id, source, source_key) WHERE source_key IS NOT NULL` — the idempotency backbone: one email to 3 contacts = 3 rows, each unique per contact; re-sync upserts cleanly.
- `idx_interactions_contact_time ON interactions(contact_id, occurred_at DESC)` — per-contact timeline.
- `idx_interactions_time ON interactions(occurred_at DESC)` — global timeline.
- `idx_interactions_touch ON interactions(contact_id, occurred_at DESC) WHERE counts_for_touch = 1` — the cadence engine's max() lookup.
- `meta` for LinkedIn messages (source 'linkedin', kind 'message'): `{body}` — the full message text capped at 4,000 chars (2026-09-26); `title` keeps the 160-char snippet. Email rows carry `{threadId, …}` and never a body (CLAUDE.md privacy invariant).

## reminders

`id, contact_id FK → contacts ON DELETE SET NULL nullable, title TEXT NOT NULL, body TEXT, due_at INTEGER NOT NULL, rrule TEXT nullable, series_id INTEGER nullable (self-reference: occurrences point at the defining reminder), fired_at INTEGER, completed_at INTEGER, snoozed_until INTEGER, created_at, updated_at`.
- Recurring model: the defining row holds the RRULE; each materialized occurrence is its own row with `series_id` → definer, so firing/completing an occurrence is a plain update and history is queryable. Next occurrence materialized when the current fires/completes.
- `idx_reminders_due ON reminders(due_at) WHERE completed_at IS NULL AND rrule IS NULL` (occurrences + one-offs), `idx_reminders_contact ON reminders(contact_id)`.

## tags / contact_tags

- `tags: id, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT NOT NULL, created_at`.
- `contact_tags: contact_id FK CASCADE, tag_id FK → tags ON DELETE CASCADE, created_at, PK(contact_id, tag_id)`, `idx_contact_tags_tag ON contact_tags(tag_id)` (filter side).

## groups / group_members

- `groups: id, name TEXT NOT NULL, emoji TEXT, parent_id INTEGER FK → groups ON DELETE SET NULL, sort_order INTEGER, created_at`. Uniqueness is two partial indexes rather than one `UNIQUE(parent_id, name)`: SQLite treats NULLs as distinct in unique indexes, so root-level names need `UNIQUE(name) WHERE parent_id IS NULL` plus `UNIQUE(parent_id, name) WHERE parent_id IS NOT NULL`. Depth capped in app at 3 — descendant queries use a recursive CTE; fine at personal scale.
- `group_members: group_id FK CASCADE, contact_id FK CASCADE, created_at, PK(group_id, contact_id)`, index on `(contact_id)`.

## custom_fields / custom_field_values

- `custom_fields: id, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL ('text','number','date','single_select','multi_select'), options TEXT (JSON array for selects), sort_order INTEGER, created_at`.
- `custom_field_values: id, custom_field_id FK CASCADE, contact_id FK CASCADE, value_text TEXT, value_number REAL, value_date INTEGER, value_json TEXT (multi_select array), UNIQUE(custom_field_id, contact_id)`.
- Typed columns (one populated per kind) instead of a single TEXT: keeps number/date filters real comparisons with `idx_cfv_field_number ON custom_field_values(custom_field_id, value_number)`, `..._date`, `..._text` indexes.

## views

`id, name TEXT NOT NULL, filter_json TEXT NOT NULL (versioned {v:1,...}), sort_json TEXT, pinned INTEGER NOT NULL DEFAULT 0, sort_order INTEGER, created_at, updated_at`.
- Filters are code-versioned JSON; a migration bumps `v` and rewrites when the filter schema changes. Flagged below.
- A tag or group id in a filter is not an identity (ids are handed out again). When a tag or group is deleted, every view that named it has that id replaced by its negative (`server/view-refs.ts`): a marker that matches nothing and can never be reused, so the view reports that it lost a tag instead of adopting the next one created. Relative clauses (`lastInteraction.days`, `createdAt.thisYear`, 2026-12-04) are resolved when the filter runs; a stored `at`/`from` is a fixed moment.

## contact_relationships

`id, contact_a_id FK CASCADE, contact_b_id FK CASCADE, label TEXT ('introduced_by','colleague','spouse','friend','knows'…free text allowed), directed INTEGER 0/1, note TEXT, created_at`.
- `UNIQUE(contact_a_id, contact_b_id, label)`, index on `contact_b_id`. Ordering rule (amended in Phase 9 — the original "always canonicalize a<b + directed flag" was self-contradictory, since forcing a<b can flip a directed edge's meaning): **undirected edges are stored canonicalized `contact_a_id < contact_b_id`; directed edges store semantic order**, reading A→B ("A introduced_by B"). UI renders both ways.

## integration_accounts

`id, provider TEXT NOT NULL ('google','linkedin' — UNIQUE, one connection per provider), account_email TEXT NOT NULL, scopes TEXT NOT NULL, access_token TEXT, refresh_token TEXT, token_expires_at INTEGER, gmail_history_id TEXT, gmail_backfill_done INTEGER DEFAULT 0, calendar_sync_token TEXT, people_sync_token TEXT, my_addresses TEXT (JSON array incl. aliases, for direction detection), linkedin_domains TEXT (JSON array — snapshot domains observed for this token; CONNECTIONS is required for sync and must be discovered, not assumed), linkedin_snapshot_at INTEGER, status TEXT ('active','error','revoked'), last_error TEXT, created_at, updated_at`.
- Tokens at rest are encrypted with a key from `SESSION_SECRET`-derived KDF (single-user box, but the SQLite file gets backed up/copied around — don't leave refresh tokens plaintext in backups). Implemented in `src/lib/crypto.ts` (AES-256-GCM, scrypt-derived key); rotating the secret invalidates stored tokens, which surfaces as a "reconnect" status. When `SESSION_SECRET` isn't set, the generated secret is persisted to `data/secret.key` (0600) — deliberately **outside the database**, so a copied `rolo.db` doesn't carry the key that decrypts its own tokens.
- 'linkedin' rows added 2026-08-13 for the Member Data Portability API (SPEC §9a). LinkedIn self-serve tokens usually have no refresh token — expiry (~60 days) means reconnect.

## calendar_events  *(added table — Today agenda cache)*

`id, event_key TEXT NOT NULL UNIQUE (Google event id; recurring instances are unique under singleEvents=true), account_id FK → integration_accounts ON DELETE CASCADE, summary TEXT, starts_at INTEGER NOT NULL, ends_at INTEGER, all_day INTEGER DEFAULT 0, status TEXT NOT NULL ('confirmed','tentative' — cancelled events are deleted rows), my_response TEXT ('accepted','declined','tentative','needsAction'), attendees TEXT (JSON [{email, name, contact_id|null}] — matched at sync time), html_link TEXT, prep_json TEXT (the pre-meeting brief as built, SPEC §9e; migration 0018), prepped_at INTEGER (exactly-once ledger for the brief having reached the owner — stamped after the email sends, or immediately when email is off; migration 0018), updated_at`.
- `idx_calendar_events_start ON calendar_events(starts_at)` — the agenda query.
- Why a table: interactions hold only *past* meetings; the agenda needs today's and upcoming events without a live API call at page render. Bounded by the sync window (past 1y/future 60d), so it self-prunes as the window slides.

## sync_runs

Covers **both** API syncs and file imports (one lifecycle: started → stats → finished/failed):

`id, kind TEXT NOT NULL ('gmail','calendar','google_contacts','csv_import','vcard_import','linkedin_import','linkedin_api_sync','linkedin_voyager_sync' (retired 2026-09-19; historical rows only),'linkedin_extension_sync','linkedin_profile_enrich','linkedin_profile_capture','dedupe_scan','export','whatsapp_export' (a phone export uploaded on a contact),'whatsapp_sync' (a collector delivery that added messages or was partly refused),'agent_run' (one unattended run of the owner's scheduled Claude task — SPEC §14, Phase 17; see below),'backup'), integration_account_id FK ON DELETE SET NULL, file_name TEXT, file_sha256 TEXT, mapping_json TEXT (CSV column mapping used), cursor_before TEXT, cursor_after TEXT, status TEXT ('running','success','failed','partial'), stats_json TEXT ({new, updated, unchanged, conflicts, errors,…}), report_json TEXT (row-level diff report; large, loaded lazily), error TEXT, started_at, finished_at`.
- `idx_sync_runs_kind ON sync_runs(kind, started_at DESC)`, `idx_sync_runs_sha ON sync_runs(file_sha256)` (the "already imported this exact file" check).
- An `agent_run` row (added 2026-12-04, no migration — the columns were already here): `status` is `running` from `start_run`, `success` (complete) or `partial` (stopped early) from `finish_run`, `failed` when a newer run started before it reported. `cursor_before` / `cursor_after` are epoch ms as text: the moment the forwarding mailbox had been read through before and after; `cursor_after` is NULL on a run that never reported, which is why such a run moves nothing. `stats_json` = `{grantId, afterCallId, mailRead, changes, queued, problems, byTool}` — Rolo's own count from `agent_calls`, except `mailRead`, which is the agent's. `report_json` = `{summary, forOwner: [{text, contactId, contactCreatedAt, about}]}` — agent text, cleaned on write; `contactCreatedAt` travels with the id because ids are reused; `about` is the message a line is about (`gmail:<message id>`), by which a later run's line about the same message is dropped. The Imports page's sweep of rows left `running` skips this kind. The cursor is not stored anywhere else: it is read off the newest `success`/`partial` row. Written only by `src/server/agent/runs.ts`.

- `linkedin_profile_enrich` rows since 2026-12-18 (SPEC §9d): one per day named `profiles-read-<date>` whose `stats_json` counts whole profiles read (`total`), how many gained something (`updated`) and how many did not (`unchanged`), updated in place as the day's profiles arrive; `profile-enrich-<date>` rows as before, one per location actually written; and at most one a day named `profile-shape-<date>`, `status = 'failed'`, whose `report_json` is `{ kind: 'profile_shape', sketch: { types, keys } }` — what an unreadable response was made of (record types and key names), never anything it said.

## contact_changes

`id, contact_id FK CASCADE, field TEXT NOT NULL, old_value TEXT, new_value TEXT, source TEXT NOT NULL, sync_run_id FK SET NULL, detected_at INTEGER NOT NULL, dismissed_at INTEGER, acted_at INTEGER (owner logged an interaction from the card), notified_at INTEGER (went out in a network-updates email)`.
- `notified_at` is the exactly-once ledger for the network-updates email (SPEC §5): the sweep only ever picks rows where it is NULL, and stamps them after the send returns. It is independent of `dismissed_at`/`acted_at` — the daily digest still mirrors whatever Today shows, emailed or not.
- Rows can be inserted or left dismissed without the owner's click (2026-12-18): the sweep in SPEC §5 sets `dismissed_at` and `notified_at` together on what is not news, and an employer re-read from a headline (SPEC §9g) is inserted with both set — on the timeline, never a card or an email.
- `idx_changes_open ON contact_changes(detected_at DESC) WHERE dismissed_at IS NULL AND acted_at IS NULL` — the Today cards. `idx_changes_contact ON contact_changes(contact_id, detected_at DESC)` — timeline.

## merge_log

`id, winner_contact_id INTEGER NOT NULL (no FK — winner may itself later merge away; keep the log immutable), loser_contact_id INTEGER NOT NULL, loser_snapshot_json TEXT NOT NULL (full loser row + all child rows), repointed_json TEXT NOT NULL (id lists per table moved to winner), field_decisions_json TEXT NOT NULL, merged_at INTEGER NOT NULL, undone_at INTEGER`.
- Everything needed for undo is in the log itself; no soft-deleted ghost contact rows.
- 2026-12-04: the snapshot also holds the loser's `ai_suggestions` and its `contact_profile` annotation; `repointed_json.moved` also lists `agent_calls` and `contact_suggestions` rows pointed at the winner. An undo restores the loser under a new id when the old one is taken (the log row keeps the old id: it is a record of the merge, not a pointer), and writes back to the winner only the columns the merge changed that still hold what the merge left. Mentions in note bodies and calendar attendees that were pointed at the winner stay there.
- `field_decisions_json` holds `{decisions, winnerBefore, winnerAfter}` — the winner's full pre-merge row (undo restores it byte-identical) and post-merge row (undo compares profile columns against it and refuses when they've since been edited).

## contact_suggestions  *(added table — "People you met" queue, migration 0018)*

`id, email_normalized TEXT NOT NULL UNIQUE, email TEXT NOT NULL, name TEXT, source TEXT NOT NULL ('calendar','gmail' — where first seen), outbound_count / inbound_count / meeting_count INTEGER NOT NULL DEFAULT 0, first_seen_at, last_seen_at INTEGER NOT NULL, last_title TEXT, recent_json TEXT (JSON [{kind, key, occurredAt, title, direction}], newest first, bounded), dismissed_at INTEGER, contact_id FK SET NULL (set on approval, or when a contact later gained this email), created_at, updated_at`.
- Written by the Gmail and Calendar syncs for every counterpart/attendee that matches no contact (SPEC §9f). Reading is ranked in code (`lib/suggestions/rank.ts`): a person you wrote to outranks one who wrote to you; a meeting outranks both; obvious machines (noreply, notifications, calendar resources) never enter.
- `recent_json` is why approval needs no API call: the backfill inserts those sightings as interactions (idempotent on `source_key`), then the next sync carries on.
- `idx_suggestions_open ON contact_suggestions(last_seen_at DESC) WHERE dismissed_at IS NULL AND contact_id IS NULL` — the queue.

## duplicate_candidates  *(added table — dedupe queue)*

`id, contact_a_id FK CASCADE, contact_b_id FK CASCADE (canonical a<b), score REAL NOT NULL, reasons_json TEXT NOT NULL (['email_match','jw:0.93','same_company']), status TEXT NOT NULL ('open','dismissed','merged'), created_at, resolved_at`.
- `UNIQUE(contact_a_id, contact_b_id)` — dismissal memory lives here (`status='dismissed'` rows persist and suppress re-suggestion).

## jobs

`id, kind TEXT NOT NULL ('gmail_sync','calendar_sync','linkedin_sync','digest','network_updates','meeting_prep','backup','dedupe_scan','reminder_fire','geocode','ai_batch_tag'), payload_json TEXT, dedupe_key TEXT (UNIQUE where NOT NULL — prevents double-enqueue of e.g. today's digest), run_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER, status TEXT NOT NULL ('pending','running','success','failed','dead'), attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5, last_error TEXT, created_at`.
- `idx_jobs_pending ON jobs(run_at) WHERE status = 'pending'` — the scheduler's poll (every ~15 s). Backoff: `run_at += 2^attempts * 30s`. Stale 'running' rows older than a lease window are reclaimed at startup (crash recovery). Recurring jobs re-enqueue their next run on completion — one interval after the newest terminal row, success *or* dead (a job that never succeeds must not come straight back after its last attempt; fixed 2026-09-19) — schedule lives in code, durability in this table.
- Implementation note (Phase 5): reminder firing does NOT create per-fire job rows — the scheduler tick sweeps due reminders inline, with `reminders.fired_at` as the exactly-once ledger (idempotent across crashes, no reminder↔job sync to keep straight). The `reminder_fire` kind stays reserved for future one-off scheduled fires if ever needed.

## ai_calls

`id, feature TEXT NOT NULL ('nl_search','auto_tag','openers','summarize','ask_plan','ask_answer','meeting_prep', and since 2026-09-26 'voice','change_triage','draft','ask_step','enrich','digest','followup'), model TEXT NOT NULL, prompt TEXT NOT NULL, response TEXT, input_tokens INTEGER, output_tokens INTEGER, latency_ms INTEGER, status TEXT ('success','error'), error TEXT, created_at`.
- `idx_ai_calls_feature ON ai_calls(feature, created_at DESC)`. Prompt/response stored verbatim for audit; a settings toggle can truncate stored prompts later if the table gets fat.

## ai_annotations  *(added 2026-09-26, migration 0019)*

`id, kind TEXT NOT NULL ('change_triage','contact_profile','meeting_followup'), subject_id INTEGER NOT NULL, payload_json TEXT NOT NULL, model TEXT NOT NULL, ai_call_id FK SET NULL, created_at, updated_at`. `UNIQUE (kind, subject_id)`.
- Model-written sidecars keyed by the row they describe: a job change's triage (`subject_id` = `contact_changes.id`), a contact's "what I know" profile (`contacts.id`), a meeting's follow-up ledger (`calendar_events.id`). Regenerating replaces the row. No FK to the subject because the subject table varies by kind; orphans are harmless and pruned opportunistically.
- Payload shapes are documented next to their builders in `src/lib/ai/`. Nothing in an annotation is authoritative: contact fields, changes and events are never written from one.
- `contact_profile` payload: `{summary, facts: [{label, value}], relationship: {strength 1–5, why}, openQuestions: [], basedOn: {notes, exchanges}}`; `null` payload = nothing to summarise yet (stamped so the job moves on). `change_triage` payload: `{kind, significance, reason, opener}`.
- Settings keys added alongside: `ai.voice_examples` (owner-pasted messages), `ai.voice_guide` (the generated style guide, editable), `ai.voice_generated_at`, `ai.triage.hide_below` (significance under which a triaged change is folded away on Today, default 0.3), `digest.last_sent_at`, `digest.only_when_changed`.

## agent_grants  *(added 2026-11-19, migration 0020 — SPEC §14)*

`id, client_id TEXT NOT NULL, client_name TEXT, scope TEXT NOT NULL ('read' | 'read write'), resource TEXT NOT NULL (the MCP URL the tokens are bound to), code_hash TEXT, code_expires_at INTEGER, code_challenge TEXT (PKCE S256), redirect_uri TEXT, access_token_hash TEXT, access_expires_at INTEGER, refresh_token_hash TEXT, refresh_expires_at INTEGER, previous_refresh_hash TEXT, created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER`.
- One row per client the owner authorised through the connector's sign-in. Its life: created at consent with only the authorization-code columns set; the token endpoint exchanges the code for an access and a refresh token — `code_hash` stays as the "already used" marker (a second presentation revokes the grant), `code_challenge` is cleared; each refresh rotates both tokens; `revoked_at` ends it. Rows nobody exchanged are swept a day after their code expired. Codes live in this table rather than in memory because the consent page and the token route are separate requests, and may be separate module instances.
- **Every secret is stored as its SHA-256 hex and never in clear** — the code, the access token, the refresh token. The tokens are long random strings, so a plain hash is enough (no salt needed, and lookups stay a single indexed equality). `previous_refresh_hash` holds the refresh token the current one replaced. Presented again within 10 seconds it gets the same new pair back (the pair is a keyed function of the token presented, so nothing in clear is needed to repeat it). Any other retired token needs no column at all: a refresh token names its grant and is signed (`rr_<id>.<nonce>.<HMAC>`), so one that verifies and is not current is known to be retired, and revokes the grant. The rotation time is not stored: it is `access_expires_at` minus the access-token lifetime. A used code's `code_hash` revokes on replay only until `code_expires_at`.
- `UNIQUE(code_hash)`, `UNIQUE(access_token_hash)`, `UNIQUE(refresh_token_hash)` — each partial on NOT NULL; `idx_agent_grants_previous_refresh`.
- Included in the full export like every table: the hashes are not credentials, and a backup restored onto the same address keeps the owner signed in.
- Written by the consent action and the token endpoint, read by the MCP endpoint's gate and Settings → Claude connector (`src/server/agent/grants.ts`, Phase 14). Client registrations are *not* stored anywhere: a client id is its own signed registration (SPEC §14).

## agent_calls  *(added 2026-11-19, migration 0020 — SPEC §14)*

`id, grant_id FK → agent_grants ON DELETE SET NULL, tool TEXT NOT NULL, args_json TEXT NOT NULL, status TEXT NOT NULL ('success','error','refused','queued','rejected'), error TEXT, summary TEXT, contact_id FK → contacts ON DELETE SET NULL, writes_json TEXT, idempotency_key TEXT, duration_ms INTEGER, created_at INTEGER NOT NULL, undone_at INTEGER`.
- One row per tool call the connector serves, reads included — the agent's equivalent of `ai_calls`, and the source of the activity page and of undo. `args_json` is the validated arguments as called; `summary` is the one line the activity page shows; `contact_id` is the person the call was about when it was about one (a call touching several lists them in `writes_json`).
- `status` (plain TEXT, so the two Phase 15 values needed no migration): `success`; `refused` (bad arguments, a rule said no, or an approved proposal that no longer made sense); `error` (it broke inside Rolo — the message is here for the owner, never returned to the caller); `queued` (review mode: a valid write waiting for the owner, nothing run yet); `rejected` (the owner turned a proposal down).
- `writes_json` is NULL for a read, a refusal and a proposal. For a write that ran it is the list of what it changed, in the order written — `[]` when the call found nothing to do (a duplicate, an already-complete reminder). A row id is not an identity here (no AUTOINCREMENT: a freed id is reused), so each record also carries something only the original row has, which undo checks before touching anything; `sig` is a 16-hex-digit fingerprint of the row's content as written, and a row whose fingerprint has moved is the owner's. Shapes (`WriteRecord`, `src/server/agent/ledger.ts`):
  - `{table:"interactions", op:"insert", id, contactId, key, snoozedBefore?}` — `key` is the row's `source_key`; `snoozedBefore` the snooze the write cleared, if any.
  - `{table:"notes", op:"insert", id, contactId, createdAt, sig}` — `sig` over body, counts-for-touch and contact.
  - `{table:"reminders", op:"insert", id, createdAt, sig}` — `sig` over title, body, due date, contact, rule, snooze and completion; not over `fired_at`.
  - `{table:"reminders", op:"complete", id, completedAt, nextOccurrenceId, nextSig?}`
  - `{table:"contacts", op:"insert", id, createdAt}`
  - `{table:"contacts", op:"update", id, createdAt, fields:[{field, before, beforeSource, after}], emails, socialUrls, changeIds}` — each field's previous value and who had set it; the normalized addresses and profile URLs the call added; the `contact_changes` rows it produced.
  - `{table:"contacts", op:"cadence", id, createdAt, before, after}` — the keep-in-touch state replaced and the one set, each `{cadenceDays, cadenceAssignedAt, cadenceReviewedAt, snoozedUntil}`; undo restores `before` only while the row still holds `after`.
  - `{table:"tags", op:"insert", id, name}`
  - `{table:"outreach_drafts", op:"insert", id, contactId, createdAt, replacedId}` — undo removes the draft only while it is open and `updated_at` still equals `createdAt`, and reopens `replacedId` if that draft is still as this write left it (discarded at the same moment).
  - `{table:"campaigns", op:"save", groupId, groupName, marker, createdGroup, createdCampaign}` — a save of the `outreach.campaigns` entry for that group (not a table); undo applies only while the entry still holds `marker`.
  - `{table:"settings", op:"voice_guide", marker}` — a replaced voice guide; undo applies only while `ai.voice_generated_at` still holds `marker`.
  - A `reminders` insert may carry `purpose:"call"`: the reminder marks a booked call (SPEC §16).
  - `{table:"firms", op:"tier", key, name, before, after}` and `{table:"firms", op:"email_format", key, name, before, after}` — a firm is named by its key, not a row id; `before` and `after` are the tier (or format) columns as replaced and as set, and undo restores `before` only while the row still holds `after`.
  - `{table:"email_guesses", op:"bounce", record}` — `record` holds the guessed address taken off the contact as it was (`retracted`), the tag added (`tagged: {tagId, tagName, …}` — undo checks the tag still has that name), the email marked (`send: {id, occurredAt, createdAt, countedForTouch}`), and `stamp`, the contact's `updated_at` as the bounce left it; each part is reversed only while still as the bounce left it, the email only if the row is the one recorded, and the address only if the contact has not been edited since (otherwise it is merely offered again).
  - `{table:"email_guesses", op:"confirm", contactId, email, previous}`
  - `{table:"ai_suggestions", op:"insert", ids, createdAt}` — tag suggestions; undo deletes those still `pending` with that creation time.
  - `{table:"contact_tags", op:"add"|"remove", tagId, tagName, contactIds, at}` and `{table:"group_members", op:"add"|"remove", groupId, groupName, contactIds, at}` — only the contacts whose membership actually flipped; `at` is when, which is how undo tells its own memberships from ones the owner re-added.
- `undone_at` marks a reversed call; the row itself is never deleted, so the log stays honest about what happened. An `undo_agent_action` call is its own row (`writes_json = '[]'`).
- `idempotency_key` holds the caller's key plus the contact the call was about — `<key>#contact:<id>`, or the bare key when it was about no single contact — so one message concerning two people is one write each. It is set only on a write that changed something, on a proposal, and kept on a rejection (a rejected proposal stays rejected); a refused or no-op call leaves it NULL so the corrected retry can use the key.
- `uq_agent_calls_idempotency ON (tool, idempotency_key) WHERE idempotency_key IS NOT NULL AND status = 'success'` — a repeated call is answered from the first instead of writing twice; a failed attempt does not burn its key.
- `idx_agent_calls_time ON (created_at)`, `idx_agent_calls_contact ON (contact_id, created_at)` (a contact's "added by Claude" rows), `idx_agent_calls_writes ON (created_at) WHERE writes_json IS NOT NULL` (the activity page, which lists writes).
- Both FKs are SET NULL: the log outlives a revoked-and-deleted grant and a deleted contact. Rows that changed nothing (`writes_json` NULL, or `'[]'` on anything but an undo) are pruned after 90 days, at most once a day, on the back of a call being recorded — except proposals still `queued`. Rows that wrote something, and undos, are the audit trail and stay.
- Written only by the tool dispatcher (`callAgentTool`) and the owner's Approve / Reject / Undo; a write tool's row is inserted in the same transaction as the write. `args_json` is stubbed past 4,000 characters — except on a `queued` row, which is run from it on approval and so keeps its (schema-bounded) arguments whole — and never holds a token. A call that failed validation stores `{"_invalid":true,"keys":[…]}`: the names of what was sent, not the values.

## whatsapp_links  *(added 2026-11-19, migration 0021 — SPEC §15)*

`id, contact_id FK → contacts ON DELETE CASCADE NOT NULL, wa_id TEXT NOT NULL, saved_name TEXT NOT NULL, sync_enabled INTEGER NOT NULL DEFAULT 0, sync_from INTEGER, collector_covered_from INTEGER, last_synced_at INTEGER, summary_md TEXT, summary_covers_through INTEGER, summary_updated_at INTEGER, summary_prev_md TEXT, summary_prev_covers_through INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL`.
- One row per contact whose 1:1 WhatsApp chat the owner linked — the whole of what Rolo knows about the owner's WhatsApp. `uq_whatsapp_links_contact ON (contact_id)`: one chat per contact. `uq_whatsapp_links_wa_id ON (wa_id)`: one contact per number.
- `wa_id` is the chat's identity: the number in E.164 digits without `+`. `saved_name` is what the owner calls the person in WhatsApp ("John" for Chris) — an alias for display and lookup, never used to decide whose messages these are.
- `sync_enabled` is the only thing that puts the number on the laptop collector's list. `sync_from` is the "import history from" date (NULL = from `created_at`). `collector_covered_from` is the earliest moment the collector has confirmed reading; `last_synced_at` the last time it reported on this chat.
- `summary_md` is the rolling summary of older history, written through the agent connector; `summary_covers_through` is the time of the last message it reflects, and is what allows text up to there to be cleared. `summary_updated_at` is a strictly increasing marker (never reused, even within a millisecond): an undo applies only to the update that still holds it. `summary_prev_*` hold the one earlier version an undo restores.
- Written only by `src/server/whatsapp-core.ts`. Merge moves the row to the winner (`CHILD_TABLES`); a merge where both contacts have one is refused.

## whatsapp_messages  *(added 2026-11-19, migration 0021 — SPEC §15)*

`id, link_id FK → whatsapp_links ON DELETE CASCADE NOT NULL, message_key TEXT NOT NULL, direction TEXT NOT NULL ('inbound','outbound'), sent_at INTEGER NOT NULL, kind TEXT NOT NULL ('text','media','call','other'), body TEXT, source TEXT NOT NULL ('collector','export'), purge_after INTEGER, body_purged_at INTEGER, created_at INTEGER NOT NULL`.
- One row per message of a linked chat. `uq_whatsapp_messages_key ON (link_id, message_key)`; `idx_whatsapp_messages_time ON (link_id, sent_at)`.
- `message_key` is WhatsApp's own message id (collector) or `export:<32 hex>` — a hash of chat, direction, second, text and position among identical lines (phone export, which has no ids).
- `body` is text only. Media has `kind = 'media'` and no body: nothing but text ever leaves the laptop.
- Retention: `purge_after` is set when the text is both older than 90 days and at or before the link's `summary_covers_through`; the text is cleared (`body = NULL`, `body_purged_at` set) once that time passes and it is still covered. **The row is kept**: counts hold, and a re-import matches it by time and direction and cannot bring the text back.
- The timeline does not read this table: each day's messages are folded into one `interactions` row — `source = 'whatsapp'`, `source_key = 'wa-day:<YYYY-MM-DD>'` in the owner's timezone, `kind = 'message'`, `counts_for_touch = 1` only when the day holds an outbound message, `meta = {channel, day, count, sent, received, body?}` — which is **derived**: rebuilt whenever these rows change and never hand-written.

## outreach_drafts  *(added 2026-11-19, migration 0022 — SPEC §16)*

`id, contact_id FK → contacts ON DELETE CASCADE NOT NULL, group_id FK → groups ON DELETE SET NULL, kind TEXT NOT NULL ('first','nudge','reply','other'), to_email TEXT, subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' ('open','sent','discarded'), source TEXT NOT NULL ('agent','user'), interaction_id FK → interactions ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER, discarded_at INTEGER`.
- One row per email written for the owner to send from their own mail account — "Drafts to send". Rolo never sends it.
- `group_id` is the campaign it was written for (a campaign is a group, below); NULL for a draft outside any campaign, or once that group is deleted.
- `to_email` is always one of the contact's own addresses at the time of writing, or NULL when they had none. `body` is plain text.
- At most one `open` row per `(contact_id, group_id)`, enforced in `outreach-core.ts` (a replacement discards the old row in the same transaction).
- `interaction_id` is the timeline row that records the send: the one the "Sent" click wrote (`source_key = 'draft:<id>'`), or the one logged another way that the draft was matched to.
- `updated_at` moves on an owner edit, which is how undo tells an untouched draft from the owner's.
- `idx_outreach_drafts_status ON (status, created_at)` (the list), `idx_outreach_drafts_contact ON (contact_id, status)` (the one-open rule, the pipeline).
- Written only by `src/server/outreach-core.ts`. Merge moves rows to the winner (`CHILD_TABLES`).

**There is no campaigns table and no per-person outreach state.** A campaign is a `groups` row plus an entry in the `outreach.campaigns` setting; a person's stage is derived from `interactions`, `whatsapp_messages`, `calendar_events`, `reminders`, `contact_tags` and open drafts each time it is shown (`src/lib/outreach/stage.ts`).

## firms  *(added 2026-11-19, migration 0023 — SPEC §17)*

`id, company_key TEXT NOT NULL, name TEXT NOT NULL, tier TEXT, tier_source TEXT ('user','agent'), tier_note TEXT, email_domain TEXT, email_pattern TEXT, email_source TEXT ('user','agent'), email_basis TEXT ('seen_in_mail','published'), email_note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL`.
- What somebody has settled about an employer: its tier and how its email addresses are formed. **Not a companies table**: a contact belongs to a firm only through the text of `contacts.company`, and `company_key` is that text's comparison form (`normalizeForCompare('company', …)` — the folding `list_companies` uses). `uq_firms_key ON (company_key)`. `name` is the spelling shown.
- `tier` is a short owner-chosen name; `idx_firms_tier ON (tier)`. `email_pattern` is one of `EMAIL_PATTERNS` (`lib/outreach/email-pattern.ts`), e.g. `first.last`; `email_domain` a hostname that is not a mailbox provider or a school.
- `*_source` says who set each half. A half with source `user` is never changed by an agent. `email_basis` and the notes are an agent's account of where its value came from (agent text, cleaned on write).
- A row with neither a tier nor a domain is deleted. Written only by `src/server/firms-core.ts`.

## email_guesses  *(added 2026-11-19, migration 0023 — SPEC §17)*

`id, contact_id FK → contacts ON DELETE CASCADE NOT NULL, email_normalized TEXT NOT NULL, domain TEXT NOT NULL, pattern TEXT NOT NULL, status TEXT NOT NULL ('accepted','confirmed','bounced','dismissed'), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL`.
- What Rolo remembers about an address it worked out for someone. **Suggestions are not stored** — they are computed when shown. A row exists once the owner has acted on one, or it bounced: `accepted` (on the contact as a `contact_emails` row with `source = 'guess'`, not yet proven), `confirmed` (they answered from it, or the owner said it works), `bounced` (taken off the contact; never offered to them again), `dismissed` (the owner said "not this").
- `uq_email_guesses_contact_email ON (contact_id, email_normalized)`. `idx_email_guesses_domain ON (domain, status)`: bounces per shape at a domain weigh against that shape for everyone else.
- An `accepted` row's address is excluded from the evidence a firm's format is learned from; a `confirmed` one counts.
- Written only by `src/server/email-guess-core.ts`. Merge moves rows to the winner (`CHILD_TABLES`), dropping one the winner already has.

**A bounced email** is an `interactions` row whose `meta` JSON has `"bounced": true` and `"bouncedAddress": "<address>"` and whose `counts_for_touch` is 0. It stays on the timeline with a mark, and the outreach stage rule ignores it. `bouncedAddress` is what makes a second report of the same bounce a no-op: only an email sent after the last one marked for that address can be marked.

## ai_suggestions  *(added table — approval queue)*

`id, kind TEXT NOT NULL ('tag'), contact_id FK CASCADE, payload_json TEXT NOT NULL ({tagName, isNewTag, confidence, rationale}), ai_call_id FK SET NULL, status TEXT ('pending','approved','rejected'), created_at, resolved_at`.
- Generic enough for future suggestion types; "AI never writes directly" is enforced by making this the only path.
- Since 2026-11-19 (SPEC §17) the connector's `suggest_tags` writes here too: `payload_json` then carries `"source": "agent"`, `rationale` is the agent's evidence (cleaned), `confidence` is 1 and not shown, and `ai_call_id` is NULL. The queue is shown whether or not the in-app AI is enabled.

## settings  *(added table)*

`key TEXT PRIMARY KEY, value TEXT NOT NULL (JSON)`. Timezone, digest hour, SMTP config, snooze-all params, password hash, failed-login throttle state (`auth.login_throttle`), birthday-Feb-29 rule, my-addresses default, geocoder config. A settings table beats env vars for anything the UI should edit.

- `whatsapp_collector.token` → the laptop collector's bearer token (SPEC §15). Absent until the collector's Settings card exists, which keeps `/api/whatsapp/collector` closed. `whatsapp_collector.last_seen_at` → epoch ms of the collector's last call.
- `outreach.campaigns` → `{ "<group id>": { goal, briefMd, startedAt, createdAt, updatedAt, archivedAt, marker, prev, groupCreatedAt } }` (SPEC §16). `startedAt`: only exchanges from then on count towards the campaign. `marker` is strictly increasing per campaign and names the save an undo may reverse; `prev` is the goal, brief and start before that save. `groupCreatedAt` is the group's `created_at`: an entry whose group has a different one belongs to a deleted group that had the same id, and is ignored.
- `outreach.nudge_after_days` (default 7), `outreach.dormant_after_days` (default 30), `outreach.bcc` (an address added to every compose link, or empty).
- `ai.voice_guide_prev` → `{guide, generatedAt}`: the voice guide before the agent's last `update_voice_guide`, for one undo. `ai.voice_generated_at` doubles as that update's marker (strictly increasing).
- `agent.write_mode` → `'apply'` (default, also when absent) or `'review'`: whether the connector's writes apply at once or wait on the activity page for the owner's approval (SPEC §14, Phase 15).
- `agent.autopilot` → `{ enabled, enabledAt, readFrom: { at, setAt } | null }` (SPEC §14, Phase 17). `enabled` is the owner's switch for scheduled runs — absent or false, `start_run` is refused. `enabledAt` restarts the "has it reported" clock and fixes where a first run starts reading. `readFrom` is the owner's "read mail again from": `at` is the day, `setAt` when they chose it; it outranks the last run's cursor until a run that began after `setAt` has finished. Written only by the owner's actions in Settings — no connector tool touches it.
- `auth.password_hash` → `scrypt$N=65536,r=8,p=2$<salt>$<hash>` (2026-12-04): the cost is part of the hash. A three-part hash (`scrypt$<salt>$<hash>`) is from before, was made at Node's defaults, still verifies, and is replaced at the next successful sign-in. `auth.session_generation` → an integer every session cookie is issued under and checked against; changing the password adds one, which signs every existing session out.
- **Sealed values** (2026-12-04): `google.client_secret`, `linkedin.client_secret` and `smtp.pass` are stored as `{ "sealed": "<boxed>" }` — `lib/crypto` `encryptToken` under the session secret, like the OAuth tokens — never as typed. A plain string is an older save: it is read as it is and sealed the next time it is read (`lib/secret-settings.ts`). The extension and collector tokens are not sealed yet.
- `changes.settled` → `{ at, reworded, headlineTitle, expired }`: how many open job changes the sweep has cleared so far, by reason (SPEC §5, 2026-12-18). A tally for display; the rows themselves carry `dismissed_at`.
- `repairs.headline_employers` → `{ at, fixed, toCheck, version }`: the pass that re-read employers out of misread headlines (SPEC §9g). `version` is the reading it last ran with (absent = 1; 2 = dashes) — the pass runs again at boot only when the code's version is higher; `fixed` adds up across passes.
- `employer_check.kept` → `{ "<contact id>": { company, createdAt } }`: "Keep as is" answers on the Firms page (SPEC §9g) — the suggestion turned down (in comparison form) and the contact's `created_at`, because an id alone is not an identity.
- `onboarding.dismissed_at` → epoch ms the owner dismissed the getting-started list on Today (SPEC §18). The steps themselves are derived, never stored.
- `calendar.window_synced_at` → epoch ms the whole calendar window was last read; after 24 h the next sync reads it again instead of only what changed (SPEC §18).
- `ai.enrich_failures` → `{ "<contact id>": { count, at, newest } }`: profile cards that failed, so they are not retried on every run (SPEC §18). At most 500 entries, oldest dropped. A contact id here is only a hint — the entry is ignored once the contact's data is newer than `newest`.
- `linkedin_voyager.session` / `linkedin_voyager.enabled` → **retired 2026-09-19** with SPEC §9b; no code reads them any more (a Disconnect before the retirement cleared the session). Historical note: the owner's pasted LinkedIn cookie pair (SPEC §9b), boxed with `lib/crypto` `encryptToken` (same at-rest encryption as OAuth tokens — a live LinkedIn login must not sit plaintext in backups; rotating the session secret invalidates it, surfaced as "reconnect"). `linkedin_voyager.enabled` → boolean, the weekly-sync opt-in toggle.

---

## FTS5 setup

Two external-content virtual tables (index only; content stays in the base tables), kept in sync by triggers — checked into a hand-written migration since Drizzle doesn't model virtual tables:

```sql
CREATE VIRTUAL TABLE contacts_fts USING fts5(
  display_name, company, title, location, bio,
  content='contacts', content_rowid='id',
  tokenize='trigram remove_diacritics 1'
);
-- trigram tokenizer => substring + typo-tolerant matching on short fields,
-- at the cost of a bigger index. Fine at personal scale (<100k rows).
-- remove_diacritics folds "björn" → "bjorn" at index time (migration 0012)
-- because the query side strips diacritics — both sides must agree or
-- accented names are unfindable.

CREATE VIRTUAL TABLE notes_fts USING fts5(
  body_md,
  content='notes', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
-- word-based for prose; trigram on note bodies would triple index size for
-- little gain — you search notes by words, contacts by name fragments.

-- Sync triggers (same pattern for notes_fts):
CREATE TRIGGER contacts_ai AFTER INSERT ON contacts BEGIN
  INSERT INTO contacts_fts(rowid, display_name, company, title, location, bio)
  VALUES (new.id, new.display_name, new.company, new.title, new.location, new.bio);
END;
CREATE TRIGGER contacts_ad AFTER DELETE ON contacts BEGIN
  INSERT INTO contacts_fts(contacts_fts, rowid, display_name, company, title, location, bio)
  VALUES ('delete', old.id, old.display_name, old.company, old.title, old.location, old.bio);
END;
CREATE TRIGGER contacts_au AFTER UPDATE ON contacts BEGIN
  INSERT INTO contacts_fts(contacts_fts, rowid, ...) VALUES ('delete', old.id, ...);
  INSERT INTO contacts_fts(rowid, ...) VALUES (new.id, ...);
END;
```

Search flow: FTS candidates (name/company/title/notes) → app-side re-rank with Jaro-Winkler + nickname map on the name portion → grouped results. Emails/phones are searched via their normalized-column indexes (prefix `LIKE 'x%'`), not FTS.

## Filter → index map (every SPEC §7 filter has a plan)

| Filter | Served by |
|---|---|
| group (incl. descendants) | recursive CTE on groups + `group_members(contact_id)` PK |
| tag | `idx_contact_tags_tag` |
| last-interaction before/after | `idx_contacts_last_interaction` |
| title contains | `contacts_fts` (trigram) |
| company current/past | `idx_contacts_company` + `idx_work_company` (UNION) |
| education | `idx_education_school` |
| location radius | bounding-box on `location_lat/lng` then haversine in app (no R-tree needed at this scale) |
| has-linkedin | `idx_socials_linkedin` |
| created-at | `idx_contacts_created` |
| custom field predicates | typed `idx_cfv_*` indexes |
| due / starred / archived | partial indexes on contacts |
| birthdays upcoming | `idx_contacts_birthday` |

## Things you might regret in 6 months (flagged now)

1. **Denormalized `title`/`company` on contacts alongside `work_history`.** Two writers must stay consistent (imports write both; the "current" work_history row is the truth). I chose it because every list row and FTS entry needs title/company and joining work_history for that is silly — but it's the classic drift risk. The import layer is the only writer of both; keep it that way.
2. **`report_json` on sync_runs** can get large (a 5k-row LinkedIn diff). It's lazy-loaded and prunable (keep last N reports per kind), but if it annoys, it splits into a `sync_run_rows` table later — cheap migration, flagged so it's a decision not an accident.
3. **Partial dates as TEXT in work_history.** Sorts fine, but no arithmetic. If you ever want "tenure length" features, this becomes a parse. Accepted for import fidelity.
4. **Filter JSON in `views` (and `mapping_json`, `payload_json`, …).** Versioned (`{v:1}`) and validated with Zod at read time, but JSON-in-TEXT always rots quietly. The version field + a "rewrite on load, warn on unknown" policy is the mitigation.
5. **Notes outside `interactions`.** The timeline is a UNION of notes + interactions + contact_changes + fired reminders. Keeps one source of truth per entity but makes the global timeline query a 4-way UNION ALL with per-branch limits. At single-user scale this is fine; if it ever isn't, the fix is a materialized `timeline_entries` table fed by the same writers.
6. **`merge_log` has no FK on contact ids** (deliberate — log must survive later merges/deletes), which means the undo path must verify referents still exist. The code owns that invariant, not the DB.
7. **Epoch-ms integers everywhere** are great for math and indexing, invisible in `sqlite3` CLI spelunking. `strftime` wrappers in a `queries.md` crib sheet will help; alternatively a `datetime` view per table if you find yourself in the CLI often.
