# PLAN.md — Rolo Build Plan

Eleven phases, each independently shippable and manually verifiable in the browser. Ordering principle: a genuinely useful tool as early as possible — contacts + notes + import + keep-in-touch are the working product by Phase 4; everything after deepens the "capture automatically" side.

Every phase ends with the CLAUDE.md ritual: `npm run check` output pasted, summary of changed/tested/stubbed, recommendation for next phase. Schema for each phase's tables comes from SCHEMA.md via a new Drizzle migration — no ad-hoc columns.

## Status

- ✅ **Phase 1** — app shell, auth, contacts CRUD, tags (migration 0000)
- ✅ **Phase 2** — notes with autosave/mentions/attachments, timeline, groups (0001)
- ✅ **Phase 3** — CSV + vCard import, provenance, diff reports (0002)
- ✅ **Phase 4** — cadence engine, `next_touch_at`, snooze-all, Today page
- ✅ **Consolidation + Dex-style UI overhaul** (between 4 and 5) — six bug
  fixes, light-default indigo theme with dark toggle, avatars, two-zone
  contact page with provenance-on-hover, bulk actions, ⌘K palette + G-chords
- ✅ **Phase 5** — job scheduler, reminders (RRULE), birthdays, digest (0004)
- ✅ **Phase 6** — FTS5 search + nickname re-rank, filter compiler, saved
  views, global timeline, `?` overlay, custom fields (0005/0006). Note:
  work_history + education migrated here instead of Phase 7 — the filter
  compiler's company-past dimension and the ex-Googlers AC need the tables;
  Phase 7's LinkedIn import populates them.
- ✅ **Phase 7** — LinkedIn ZIP import (preamble-tolerant parsers, profile-URL
  identity, provenance merge), job-change detection → contact_changes +
  Today "Network updates" cards + digest section, messages → counting
  interactions, work-history end-dating, unmatched-conversation picker
  (0007/0008; interactions.sync_run_id backfilled per SCHEMA.md)
- ✅ **Hardening pass** (post-7) — CAS job/reminder claims, bounded contacts
  list with total count, archived-aware search candidates
- ✅ **Phase 8** — Google sync (0009): OAuth, Gmail metadata backfill +
  historyId incremental (metadata-only enforced by builders + tests, no `q`
  param — client-side window cutoff), Calendar window + syncToken sync,
  calendar_events agenda cache + Today agenda section, Settings →
  Integrations panel (creds, status, cursors, sync-now), outbound-host
  allowlist fetch wrapper + encrypted tokens at rest (both pulled forward
  from Phase 11). **Plus §9a (owner request): LinkedIn Member Data
  Portability API** — official EEA self-serve product, weekly CONNECTIONS
  snapshot into the same import core as the ZIP, runtime domain discovery.
  Deferred from Phase 8 scope: optional contacts.readonly People import
  (separate consent, not yet built). Live-tested 2026-08-13: the owner is
  UK-based, and LinkedIn does not offer the "(Member)" product to UK
  accounts (EEA/CH only) — confirmed against a real developer app, not
  just docs. §9a's code is sound and stays for any EEA/CH owner, but for
  this deployment it's currently unreachable; **the ZIP import (§8) is
  the live sync path.** Google sync (Gmail + Calendar) is unaffected and
  still awaits its own first live-account pass.
- ✅ **§9b (owner request, post-cleanup): LinkedIn Voyager weekly sync** —
  opt-in cookie-session sync of the owner's own connection list through
  LinkedIn's internal API, rebuilt on top of the Phase 5 scheduler, Phase 7
  import core, and Phase 8 token box + allowlist after the original
  pre-Phase-5 build was superseded in the branch consolidation. Off by
  default; ToS tradeoff and no-evasion constraints recorded in CLAUDE.md
  §LinkedIn and SPEC §9b. Awaits its first live run with a real session.
- ✅ **Phase 9** — dedupe & merge (0010: duplicate_candidates, merge_log,
  contact_relationships). Matcher per SPEC §10 (normalized-email 1.0 with
  gmail rules, E.164 0.95, nickname-aware Jaro-Winkler bands with
  company/org-domain/group corroboration, bucketed blocking for 10k-scale),
  daily `dedupe_scan` job + scan-now, suggestion queue at /duplicates with
  dismissal memory, field-by-field merge screen with provenance and union
  preview, repoint-everything merge transaction (snapshot → repoint →
  cascade), full undo with conflicting-edit refusal, related-contacts
  edges on the profile. Ordering deviation for directed relationship
  edges recorded in SCHEMA.md.
- ✅ **Phase 10** — AI layer (0011: ai_calls, ai_suggestions). Anthropic
  client wrapper (`@anthropic-ai/sdk` — the sanctioned API client; model
  from `ANTHROPIC_MODEL`, key from `ANTHROPIC_API_KEY`, both unset → AI
  affordances hidden) with mandatory one-ai_calls-row-per-use logging
  through an outboundFetch-backed client. NL search → constrained
  JSON-schema output → strict Zod validation (invented fields/ids
  rejected, one retry with the error) → existing filter engine → chips +
  save-as-view. Auto-tag `ai_batch_tag` job → ai_suggestions review queue
  (approve/reject, never auto-applied). Conversation starters on the
  contact page + Today job-change cards; note summarization ≥1500 chars
  into notes.summary_ai. /ai page: suggestion queue + full audit (calls,
  tokens, latency). Not yet live-tested against the real API — needs the
  owner's key.
- ✅ **Audit + hardening pass** (post-10, 2026-08-14) — full adversarial
  review of Phases 1–10; 18 fix commits (0012/0013 migrations included).
  Highest-impact: calendar events synced while future now become meeting
  interactions once they elapse (reconcile-from-cache); scheduler
  reliability (dead rows free dedupe keys, digest survives restarts,
  leases reclaim every tick, CAS-guarded); Gmail historyId-expiry
  recovery re-lists to the last sync point instead of one page;
  owner-timezone correctness for recurring reminders, snooze-all, and
  the agenda day window; outboundFetch validates every redirect hop;
  generated session secret moved out of the DB into data/secret.key;
  LinkedIn accept-conflict crash, identity-key unification
  (subdomains/percent-encoding), cookie bare-value pastes; CSV/vCard
  imports emit contact_changes; dedupe scoring order-independence +
  prefix blocking; merge transfers dismissal memory and undo survives
  deleted referents; FTS diacritic folding; saved-view sort, OR chips,
  include-archived search. 314 unit tests. Still awaiting first live
  passes: Google sync, Voyager sync, and the AI layer (need the owner's
  accounts/keys). Known limitations left open: crashed import runs get
  no partial report; digest "changes since last digest" wording still
  resolves to "open changes" (matches the §3 digest AC).
- ✅ **Phase 11** — data ownership, deployment, hardening. Streaming full
  export at /api/export (flattened contacts.csv whose headers re-map
  through the normal CSV import path, per-table JSON for full fidelity,
  attachments, manifest; generator-driven so 50k contacts never
  materialize; JSON restore helper + export→fresh-instance round-trip
  test). Nightly `VACUUM INTO` backups (always-on 24h job, 30-day prune
  that only touches backup-named files, sync_runs status rows, Settings →
  Data panel with Back up now, app-wide failure banner). Docker deploy:
  Next standalone output, multi-stage Dockerfile (`npm ci
  --ignore-scripts`, runs as node), compose with the ./data volume,
  migrations applied on boot in instrumentation, DEPLOY.md (VPS, reverse
  proxy, restore drill, password reset); session cookie gains `Secure`
  behind an HTTPS proxy. Playwright E2E suite (`npm run test:e2e`, 7
  tests): first-run password setup as shared auth state, Today keyboard
  flow (create → autosaved note → due → cleared without reload), CSV
  import round-trip incl. all-unchanged re-import, merge + undo. Perf
  pass on `seed --count 10000` via scripts/perf.ts: contacts page 37 ms,
  Today 63 ms, searches 53–234 ms, dedupe scan 234 ms, csv export 367 ms,
  backup 34 ms — bounded list + existing indexes hold, no fixes needed.
  No-phoning-home grep test (SPEC §13) locks the source tree to the
  outbound allowlist. No schema changes — 'export'/'backup' kinds were
  already reserved. Verified here: standalone server boots, migrates, and
  serves from scratch; `docker compose up` itself still needs its
  first run on a real machine (no Docker daemon in the dev sandbox).

- ✅ **Phase 12** — Keep-in-touch board (SPEC §3a, migration 0014:
  `contacts.cadence_reviewed_at`). Owner-requested after reviewing Dex's
  "Keep in touch" board. Column per frequency + `Custom` + `Uncategorized`
  + `Don't keep in touch`, every non-archived contact in exactly one
  column, true totals in headers with a 100-card render cap. Two ways to
  move: HTML5 drag-and-drop, and keyboard triage (number keys assign and
  auto-advance through the untriaged queue, `x` excludes, `u` undoes) —
  the addition to Dex's design, because dragging does not scale to the
  few thousand contacts an import produces. `CADENCE_PRESETS` extended to
  seven frequencies and relabelled, keeping the original day counts
  (91/182) so pre-board cadences keep their column; the picker, the list
  bulk bar, and the board now read from that one list. Assigning a
  cadence anywhere stamps `cadence_reviewed_at`, so the contact page and
  the board never disagree about who still needs triage.
  Also fixed here, surfaced by the extra route: `src/db/client.ts` opened
  its connection as an import side effect, so `next build` — which imports
  every route module in one worker per CPU just to read its config — had
  ~19 processes racing to create and WAL-convert the same fresh database,
  intermittently failing the Docker build with SQLITE_BUSY. The connection
  is now opened on first use, so a build never touches a database at all.

- ✅ **Bulk merge** (owner request, post-12) — checkbox selection on the
  /duplicates queue with "Select exact matches", a confirm step that
  breaks the selection down into exact matches vs similarity guesses,
  and sequential merging with default decisions (SPEC §10 amendment).
  Winner rule owner-confirmed: richer contact wins, ties go older.
  Chained pairs (A–B + B–C selected together) are skipped and reported,
  never silently re-routed. Each merge in a batch keeps its own
  merge_log row and individual undo. Engine in lib/dedupe/bulk.ts.

- ✅ **Contacts pagination + Map view** (owner requests, post-12). The
  contacts list pages through everything 500 at a time (runFilter gains
  an offset; pager preserves sort/filter/view context, context changes
  reset to page 1). /map is the Dex-style contacts-by-country view built
  on Rolo's terms (SPEC §7a): Natural Earth 110m geometry bundled with
  the app (`world-atlas` + `topojson-client` + `d3-geo` — pure data/math,
  no tile server, no API key, zero network calls, so the §13
  no-phoning-home test still passes untouched), count bubbles per
  country, click → that country's contacts in the side panel, ranked
  country list otherwise. Freeform locations resolve offline in
  lib/geo/country-resolve.ts (LinkedIn three-part forms, aliases,
  US states/CA provinces, metro wrappers, curated city table, Georgia
  disambiguation); unrecognized strings are listed on the page with
  counts — reported, never guessed. Places 110m drops (Singapore, Hong
  Kong, Malta…) keep bubbles at fixed anchors.

- ✅ **Dex-audit round** (owner request, 2026-08-20) — reviewed Dex's
  feature surface against Rolo and shipped the deltas that fit the
  mission. (1) Quick log: global "Who did you meet?" modal (`q` or the
  sidebar button, SPEC §2 amendment) — find-or-create a contact, one
  line, a backdatable date, saved as a counting manual interaction.
  (2) Resolver i18n: LinkedIn stores locations in each profile's locale,
  so the owner's real (Dex-visible) data mixes German/French/Spanish/
  Dutch/Arabic — native country names, localized city spellings, Arabic
  normalization (harakat/alef/ta-marbuta folding), and a word-suffix
  scan for comma-less forms like "محافظة بيروت لبنان". (3) Board fix:
  dropping a card on the Custom column silently un-triaged the contact —
  Custom is no longer a drop target. (4) CSV mapping: plural headers
  (Emails, Phone Numbers) now auto-map, easing a Dex-export import.
  Deliberately not copied from Dex: global force-directed network graph
  and radial priority canvas (analysis on record: unreadable/unused at
  3k contacts), voice notes, Zapier/API (non-goals).

- ✅ **Groq AI provider** (owner amendment, 2026-08-20) — the AI layer
  can now run on Groq's free tier (`openai/gpt-oss-120b`) instead of a
  paid Anthropic key, amending CLAUDE.md's "Anthropic only" the same way
  §9b amended "official channels only": owner-directed, tradeoffs on
  record (owner reviewed Groq's no-training/limited-retention terms;
  free-tier caps mean 429s during batch tagging, surfaced as logged
  errors). Implementation is an adapter behind the existing call core —
  lib/ai/groq.ts translates to/from the OpenAI-compatible API over
  outboundFetch (api.groq.com allowlisted), no SDK added — so the
  one-ai_calls-row-per-call invariant, Zod validation with one retry,
  and the never-auto-apply queue are provider-blind. Env pairs select
  the provider; both set → AI_PROVIDER decides (default groq). Awaits
  its first live pass with a real Groq key.

- ✅ **Ask your network** (owner request, 2026-08-20) — judgment
  questions over the owner's own contacts ("who should I leverage for
  X"), SPEC §11. Two model calls with the database in between: the
  question compiles to a retrieval filter (reusing the NL-search
  compiler wholesale, feature `ask_plan`), the filter engine — FTS, then
  warmest-50 fallback — selects a capped shortlist, and the model ranks
  only what it was shown (`ask_answer`): recommended ids are validated
  against the sent set, invented contacts rejected with one retry.
  Answers render as a summary plus linked picks with reasons, always
  stating how many profiles were shared and which retrieval source fed
  them. AI page panel + `a` from anywhere. Chose this over an agentic
  tool-use chat (free-tier 8k tokens/min makes loops 429-prone; the
  two-stage shape keeps "model proposes, deterministic layer executes")
  and over an AI insights feed (network statistics are SQL, not
  intelligence). Quality scales with data richness — it sharpens as
  Gmail history and notes accumulate.

- ✅ **LinkedIn Voyager browser presentation** (owner amendment,
  2026-08-20) — the opt-in weekly sync (§9b) never worked: its honest
  self-identifying User-Agent was declined by Voyager, which answers only
  its own web client. The owner reversed the specific "no browser
  impersonation" clause — account-restriction risk restated and
  accepted, decision recorded in CLAUDE.md §LinkedIn and SPEC §9b — so
  buildVoyagerHeaders now presents as desktop Chrome with the web app's
  x-li-track/x-li-lang/x-li-page-instance headers. The narrower
  no-evasion terms deliberately still hold: one static fingerprint (no
  per-request randomisation), no proxy rotation, no CAPTCHA/challenge
  solving, fail-loud-and-stop on refusal — and the pacing/page-cap/
  never-log safeguards are untouched. Still an undocumented API that
  will break on LinkedIn's schedule; awaits its first live run with a
  real session.

- ✅ **LinkedIn browser extension** (owner amendment, 2026-08-20, SPEC §9c)
  — the sync that actually works, and the end of the §9b saga. Diagnosis
  first: the redirect trail showed a `__cf_bm` cookie, i.e. Cloudflare
  bot management, which fingerprints the TLS handshake before any header
  is sent. A Node process cannot pass that check however it presents
  itself, which is why three rounds of header work failed; the
  commercial products (Dex included) sidestep it by running *inside* the
  browser, where there is nothing to fake. `extension/` is an unpacked
  MV3 Chrome extension whose content script pages Voyager from a real
  linkedin.com tab and POSTs raw pages to
  `/api/linkedin/extension`, token-paired because a SameSite=Lax session
  cookie can't travel cross-origin. Parsing and import reuse §9b's
  tested parser and the shared import core, so ZIP/§9a/§9b/extension all
  land through one identity ladder. Reverses CLAUDE.md's "no browser
  extension that scrapes LinkedIn" non-goal, recorded there. Verified
  live by the owner: 40 connections, then a paging fix (a page adding
  nobody new stopped the run after the first one) and an explicit
  `stopReason` so "that's everyone" is distinguishable from "paging
  broke". **Known gap: it does not yet bring locations in.** Voyager's
  connection records may carry one, but `LinkedInConnection` has no
  location field and the parser doesn't read one, so /map stays empty
  from this path — a correction to an earlier claim here that the
  extension was the route to locations.

- ✅ **Network updates: Dex-style diff + email** (owner request,
  2026-08-22, SPEC §5, migration 0015: `contact_changes.notified_at`).
  The Today cards now read as diffs — old value struck through, new
  value in the success colour, age on the right — the same grammar the
  email uses, so the two surfaces don't describe the same move
  differently. The email is a new `network_updates` scheduler sweep
  (15 min, one indexed SELECT when there is nothing new, gated on the
  Settings toggle *and* SMTP actually being configured). Deliberately
  edge-triggered rather than folded into the daily digest: the digest
  mirrors Today at send time and would repeat a change every morning
  until it's dismissed, whereas `notified_at` makes this exactly-once —
  silence for weeks, then an email minutes after an import found a move.
  Stamp-after-send, so a crash re-sends rather than swallowing news.
  Superseded rows get stamped too (one move per person per field in the
  email, but nothing left to resurface). Settings gains the toggle and a
  "Send network updates now" button that runs the real sweep.

- ✅ **LinkedIn profile-location enrichment** (owner request, 2026-08-23,
  SPEC §9d, migration 0016: `contacts.location_checked_at`). Diagnosis
  first, again: the map was empty because the connections endpoint carries
  no geography *at all* — verified live by enumerating every key at every
  depth of a real response. Not a parser bug, and not fixable on that
  path; the export ZIP has no location column either. Location exists only
  on the individual profile, one request per person, and that cost dictates
  the whole design: a capped daily trickle (100/day, ceiling 300, 4 s
  apart) driven by the extension while the owner browses, ordered starred →
  cadence → recently-interacted → newest so the map is useful on day one
  rather than complete on day twenty-two. ~2200 connections ≈ three weeks.
  `location_checked_at` is stamped on every attempt including misses, so
  the queue advances instead of re-offering placeless people; re-checks
  after 180 days. Results feed `executeLinkedInRows` like every other
  LinkedIn source, so provenance is inherited — an owner-typed location
  conflicts rather than being overwritten — and `LinkedInScalarField`
  gains `location`, deliberately *not* as a job change (moving city is not
  a reason to reach out). Extraction is structural, like §9b's parser, and
  an all-placeless round of ≥10 is reported as suspected shape drift
  rather than a clean run. Off by default; the toggle is the consent.
  **Known stub: the profile endpoint candidates are unverified** — the
  extension tries three known forms and remembers whichever answers, but
  none has been confirmed against live LinkedIn. Everything else is
  verified end-to-end against a real database.

- ✅ **City placement via Nominatim** (owner request, 2026-08-24, SPEC
  §7a, decision #4 delivered; migration 0017:
  `contacts.geocode_attempted_at`). The owner asked for an external API
  "as long as it's free" after seeing Dex's city-level map; Nominatim is
  the one geocoder with no account, no key, and no tier — and the
  architecture had been waiting for it (allowlist entry, `geocode` job
  kind, lat/lng columns all pre-reserved). A recurring job geocodes each
  *distinct location string* once at Nominatim's 1 req/s, most-shared
  first, batches of 150 under the job lease, misses stamped and retried
  after 90 days, answers fanned out to every contact sharing the string
  (~2200 contacts ≈ a few hundred lookups, done in an hour or two).
  Only the location text is ever sent. Every location write path clears
  stale coordinates so moved contacts re-geocode. On the map, geocoded
  contacts become city pins — greedy ~5 km anchor clustering (a grid
  would split points straddling a cell boundary; the unit test that
  caught exactly that is in the battery), order-independent, labeled by
  the most common string's city half — with click-to-list, a "By city"
  side ranking, and OSM attribution. Each person appears exactly once:
  pin when geocoded, country bubble otherwise. Rendering stays bundled
  d3 — no tile server, no Mapbox account. Off by default; the Settings
  card is the consent and shows pinned/total progress. Verified
  end-to-end with a stubbed transport: one lookup placed two contacts,
  the miss stamped without a pin, second run no-oped.

- ✅ **Mapbox globe rendering** (owner request, 2026-08-24, SPEC §7a +
  CLAUDE.md privacy-invariant amendment; dependency: `mapbox-gl`, a WebGL
  vector-tile renderer nothing existing covers). The owner chose to make
  a Mapbox account after seeing the pins working; rendering swaps to the
  interactive Dex-style globe when a public token is pasted in Settings →
  Map rendering, and back to the bundled SVG when cleared — same city
  pins, same country bubbles (spherical centroids via geoCentroid), same
  click-through URLs, so the side panel is renderer-blind and the E2E
  suite keeps exercising the token-less fallback. Division of labour
  stands: Nominatim finds coordinates (free, cached in the DB), Mapbox
  only draws them; tiles load in the owner's browser with their own
  token. Token validated as pk.…, stored plain (public by design),
  account.mapbox.com added to the no-phoning-home owner-link carve-outs.
  Verified: production build clean with the dynamic import, 478 unit
  tests, map E2E green on the fallback path. Awaits first live render
  with the owner's real token.

- ✅ **Responsive pass** (owner request, 2026-08-24, SPEC §12 note) —
  Tailscale put Rolo on the owner's phone, which made the desktop-first
  layouts a real problem rather than a theoretical one. Everything is
  `md:`-gated so desktop is pixel-identical: below it, the fixed sidebar
  becomes a sticky top bar + slide-over drawer reusing the same nav
  content (open-state derived from the pathname it was opened on, so
  navigating closes it without a setState-in-effect); profile, settings,
  and map stack their side panes under the main column as one scrolling
  document (the Mapbox globe gets a 55dvh slice so the list below stays
  reachable); the contacts table slims to name-first with columns
  returning at sm/md/lg; Today rows drop the headline column on phones;
  and a global CSS rule renders controls at 16px below md — phone Safari
  zooms into any focused input under 16px, which Rolo's 13px density
  triggered on every tap. Full E2E suite green at desktop viewport.

- ✅ **Settings redesign** (owner request, 2026-08-24, Dex parity, SPEC
  §12 note). One endless scroll became the Dex anatomy: a grouped sub-nav
  rail (?tab= links, all server-rendered) and one section at a time in a
  centered column of label-left/control-right card rows. The structural
  change under the styling: the monolithic settings action split into
  per-section actions that each write only their own keys — the moment
  the form splits across pages, a single all-keys action would let one
  section's save wipe every other section's values with parsed-empty
  defaults. Sections also load only their own data (integrations status,
  backup status, custom fields are fetched per tab). Full E2E suite
  re-run green after the restructure.

- ✅ **Dex parity round 2: message snippets, profile anatomy, editable
  list** (owner request, 2026-08-23, SPEC §1/§2 amendments, no schema
  change). (1) messages.csv's CONTENT column was parsed away — every
  message interaction sat titleless. Now a bounded 160-char snippet lands
  in `interactions.title`; re-imports backfill pre-snippet rows via an
  upsert whose setWhere targets exactly title-IS-NULL (partial-index
  conflict target restated; verified against a real DB — dupes still
  count zero). Owner-exported content, not a Gmail-invariant issue.
  (2) Profile page restructured to Dex's anatomy: identity header with
  icon-per-channel row, Added/Last/Next/Frequency stat row, Recent
  interactions strip ("You: Hi Kate…" + relative age), timeline center
  stage, reference fields in a right sidebar. Brand glyphs are three
  inline SVGs (lucide dropped its brand set). (3) Contacts list edits
  like Notion cells: Title/Company click-to-edit in place through a
  single-field action that flips only the touched field's provenance
  (no-op commits flip nothing — false-conflict guard), Frequency picker
  in the row, social-link icons, last-touch age column.

- ✅ **September round: meeting prep, People you met, resurfacing, extension
  v0.3** (owner requests, 2026-09-04, migration 0018). (1) Pre-meeting
  brief (SPEC §9e): a `meeting_prep` sweep builds a brief per upcoming
  calendar event with a contact attendee — role, last email, open
  changes — emailed ahead of time when SMTP is set, shown on Today's
  agenda otherwise; `calendar_events.prep_json`/`prepped_at` as the
  exactly-once ledger. (2) People you met (SPEC §9f): correspondents and
  attendees the Gmail/Calendar syncs keep seeing who aren't contacts
  accumulate in `contact_suggestions`; Today shows the top few, /people-
  you-met the queue; one click adds them with the history already seen,
  one click dismisses. (3) Worth reconnecting (SPEC §3): a daily handful
  from the un-cadenced tail with real history and a long silence, scored
  in `lib/resurface`, stamped on `contacts.resurfaced_at` so picks rotate.
  (4) Extension popup v0.2 + v0.3: status endpoint (`GET
  /api/linkedin/extension`), live progress and Stop, badge; profile
  capture from the page you're on (`/lookup`, `/capture`); logging the
  conversation you have open (`/messages`, reversing the README's
  "no messages" term on the owner's instruction); opt-in weekly sync via
  `chrome.alarms`. Missed by this log at the time; recorded 2026-09-19.

- ✅ **Cleanup pass after the first outage** (2026-09-19). The owner's
  instance had been silent for eleven days: the SQLite file on a Windows
  Docker Desktop bind mount came back `SQLITE_CORRUPT` on Sept 8 (Today
  crashing, every backup 0 bytes), the local `package-lock.json` had
  drifted so the image could not rebuild, and the server predated the
  extension's status endpoint. Recovered without restoring the Sept 7
  backup: `scripts/rebuild-sqlite.mjs` copies every table into a fresh
  file and rebuilds the FTS indexes (41/42 tables clean; the one that
  wouldn't read, `contact_suggestions`, is derived and refills from
  sync). Then the fixes the outage exposed, each its own commit:
  - **§9b retired.** The cookie-session Voyager sync never passed
    Cloudflare and had spent eleven days failing five times an hour; the
    card, job, pager and cookie parser are gone, the structural parser
    stays for §9c. Extension runs record as `linkedin_extension_sync`.
  - **Scheduler:** the next run of a recurring job is spaced from its
    newest terminal row, dead included — counting successes only meant a
    job that had never succeeded came straight back after its fifth
    failure (the storm behind ~400 empty backup files).
  - **Backup:** a failed `VACUUM INTO` no longer leaves its partial file.
  - **Job changes (SPEC §5):** one extension sync had mailed "475 people
    changed jobs" — headlines compared against ZIP positions. Headline
    rule (a headline-derived title never changes a stored one) and
    baseline rule (a run moving >20% of matched people, ≥25, records its
    differences dismissed + notified and says so in the report). Plus
    "Dismiss all" on Today.
  - **Health banner:** dead integrations (Google's 7-day Testing-status
    token expiry named in the message), failing sync and email jobs, and
    the backup all surface on every page (`lib/health.ts`, unit-tested).
  - **Extension v0.3.1:** the popup shows Rolo's actual reply, names a
    404/405 as "Rolo out of date" with the update command, and the weekly
    run reloads an unresponsive LinkedIn tab before giving up.
  - DEPLOY.md gains the corrupt-database drill and a Windows section
    (named volume instead of a bind mount — the likely cause).
  Still open from the same review: connect the LBS-forwarding Gmail
  (owner-side; weekly reconnect expected), an ICS feed for the LBS
  calendar (proposed), the three stale `claude/*` branches on GitHub.

- ✅ **Late-September rounds** (2026-09-20 → 09-26; recorded 2026-11-19
  from the commit log, which this status list had fallen behind).
  - **Sync hardening after the first live Gmail backfill** (09-20): quota
    pauses keep their place, bulk mail is not a conversation, changing "my
    addresses" rescans, the owner is never a matched attendee, a finished
    backup survives a later failure, late-added emails still get briefs.
    Today puts the agenda second and caps job-change cards. Second phone
    pass (Today, timelines, reminders, contacts, Duplicates, Settings).
    DEPLOY.md gains "Moving from a laptop to a VPS".
  - **Gemini** (09-20) and **OpenAI** (09-26) as third and fourth AI
    providers through the shared OpenAI-compatible adapter.
  - **Notes** (09-22): formatting toolbar, formatted notes in Log
    interaction, a counting note counts for everyone it @-mentions.
  - **AI layer, second generation** (09-26, migration 0019
    `ai_annotations`): the owner's voice guide, drafts in the owner's
    voice (replacing conversation starters), the iterative Ask (plan →
    retrieve → read timelines → answer), "what I know" profile cards and
    the `ai_enrich` job, job-change triage with reasons and openers,
    post-meeting follow-up, the digest's written brief. LinkedIn messages
    keep their full text (4,000 chars) in `interactions.meta`.
  - Reminders editable in place; search reachable without a keyboard; a
    dozen fixes behind those features (timezone/locale rendering, triage
    loops, annotation cleanup, extension v0.3.2).
- ✅ **October** — push-to-deploy (`scripts/autodeploy.sh`, 10-08: the
  server follows `origin/main` from cron); the §9d location-fill daily cap
  is editable in Settings (10-28). The wordmark was turned emerald on
  10-08 and restored to the theme's primary colour on 11-19.

589 unit tests (60 files) passing, lint and typecheck clean, as of
2026-11-19. Playwright the same day: 20 tests, 18 passed in the full run;
`06-quick-add` failed once on its first keypress (`q` sent before the
page had hydrated on a cold dev compile) and its dependent test did not
run — both pass when the spec is run alone. A test-timing flake, not a
product bug; the spec wants a wait like the one `01-today-flow` got on
09-22. Open questions from SPEC.md's decision list are all resolved with
the owner; see that section before revisiting them.

- ✅ **Phase 13 — agent connector groundwork** (2026-11-19, migration
  0020, SPEC §14). The owner accepted all eight recommendations of the
  connector plan (last section of this file); they are recorded in
  CLAUDE.md (the API non-goal amended, a new "Agent connector" terms
  block), SPEC §14 and decision 8, and SCHEMA.md. No visible feature —
  the app is now drivable by something other than a browser session:
  - **Auth-free cores.** `executeFilter` (queries.ts), `recordInteraction`
    / `addNote` (interaction-core.ts), `createReminder` /
    `completeReminder` (reminder-core.ts), `findOrCreateTag` /
    `setTagMembership` / `setGroupMembership` (membership-core.ts), and
    `matchContact` / `applyImportRow` (import-engine.ts). The actions
    behind Log interaction, the quick log, "Reached out", new notes, the
    Reminders page and the bulk tag bar are now wrappers over them, so
    the owner's clicks and the connector will run the same code. Cores
    take no session, revalidate nothing, return what they touched, and
    report bad input instead of throwing.
  - **`agent` as a source.** The import planner needed no change: an
    agent write fills empty fields, overwrites only its own, and is a
    reported conflict against anything the owner or another source set.
    `recordInteraction` is idempotent on `sourceKey` and applies the §3
    touch rule itself, so an inbound email logged by an agent cannot
    reset a keep-in-touch clock.
  - **Ledger tables** `agent_grants` (hashed tokens, authorization-code
    leg, refresh rotation with replay detection) and `agent_calls` (one
    row per tool call, undo data, idempotency key). Nothing writes them
    until Phase 14.
  - **Not in this phase after all:** the login attempt throttle, done as
    its own change in a separate session and merged into this branch at
    the start of Phase 14; the hosting question (§4.4) was answered by the
    owner the same day — Rolo is on a public HTTPS domain.
  - Also fixed: `e2e/06-quick-add` pressed `q` before the page had
    hydrated and lost the keypress on a cold compile (it failed in both
    full runs today and passed alone); it now presses until the dialog
    answers.
  - Verified: `npm run check` clean with 615 unit tests (589 before; 26
    new — the cores against a migrated database with `requireAuth` and
    `revalidatePath` mocked to throw, the planner as source `agent`, the
    ledger constraints); Playwright 20 of 20; `next build` succeeds.
  - Read ahead for Phase 14 (`node_modules/next/dist/docs/01-app/
    03-api-reference/03-file-conventions/route.md` and the
    backend-for-frontend guide): route handlers take a Web `Request` and
    return a `Response`, which is what the MCP server package's handler
    wants; `app/.well-known/<name>/route.ts` is a supported way to serve
    the OAuth metadata documents; `GET` handlers are dynamic by default
    since Next 15, so no caching opt-out is needed.

- ✅ **Phase 14 — the read-only connector** (2026-11-19, SPEC §14; no
  migration — the tables came with Phase 13; dependency:
  `@modelcontextprotocol/server`). Claude can sign in to Rolo and read it.
  - **Consolidated first:** the login-throttle branch
    (`claude/sharp-albattani-j6dsr4`) is merged here, and its password
    check lifted into `lib/auth/password-gate.ts` so the login form and
    the connector's consent screen share one function and one lockout.
    One merge of this branch now brings Phases 13 and 14, the throttle and
    the wordmark fix.
  - **Owner refinements recorded:** an agent logs real exchanges only,
    never noise (a Phase 15 rule, in CLAUDE.md and SPEC §14); the outbox
    of Phase 16 is to be called "Drafts to send"; sent mail the owner
    writes directly in Outlook reaches Rolo by forwarding or BCC, as now.
  - **Sign-in:** discovery documents, stateless dynamic client
    registration (a client id is its own signed registration), a consent
    screen that asks for the Rolo password, single-use PKCE-bound codes,
    hour-long access tokens tied to the connector's address, rotating
    refresh tokens with an idempotent 60-second repeat window and
    revocation on replay, every secret stored as a hash, two-click
    Disconnect in Settings.
  - **Nine read-only tools** — `rolo_overview`, `search_contacts`,
    `list_companies`, `get_contacts`, `find_contact`, `get_timeline`,
    `search_notes`, `get_today`, `get_voice_guide` — strict arguments,
    answers capped at 60,000 characters, one `agent_calls` row per call.
  - **A precise search for agents** (`findContactsPrecisely`): the ⌘K
    search forgives typos and shows ten of at most eighty candidates; an
    agent needs every match and no near-misses, so words must begin a word
    in name, company, title, location or bio, and the list is complete.
    Found by the tests: "ana" was matching "M-ana-ging Director".
  - **Settings → Claude connector:** the address to paste, connected apps,
    recent activity. DEPLOY.md gains "Connecting Claude".
  - **Deviations from the plan** (reasons in SPEC §14): dynamic
    registration supported rather than one pre-registered client; the
    consent page asks for the password itself instead of sitting behind
    the session; the no-phoning-home test gained a carve-out for Claude's
    callback hosts; a call the protocol layer rejects for malformed
    arguments is not logged because it never reaches a tool.
  - **Reviewed twice before the summary.** An independent adversarial
    pass over the sign-in and tools found no critical or high problem and
    six worth fixing, all fixed with tests (SPEC §14 lists them): retired
    refresh tokens now always end their grant, the repeat window is 10 s,
    stranger-facing bodies are bounded before being read, an old code
    cannot disconnect the owner, registrations always fit their id, the
    overview cannot outgrow its cap. And the official MCP client library,
    pointed at the production build, signed in entirely by itself —
    discovery, registration, PKCE, consent in a real browser, token
    exchange — listed the nine tools, called one, and recovered from a
    spoiled access token by refreshing.
  - **`ROLO_BIND`** (docker-compose.yml, optional): `127.0.0.1` stops the
    container answering on port 3000 from the internet around Caddy.
    Default unchanged. Found by the review; it predates the connector.
  - **Verified:** `npm run check` clean with 778 unit tests (615 after
    Phase 13; 22 came with the throttle branch, 141 are new); Playwright
    28 of 28; `next build` succeeds and the standalone server, started the
    way the Docker image starts it, answers every connector endpoint
    behind proxy headers with nothing in its error log.
  - **Not verifiable here:** the live connection from claude.ai. The build
    sandbox cannot reach the deployment, so "add the connector and ask a
    question" is the owner's first check after merging (DEPLOY.md lists
    three `curl` checks to run first).

- ✅ **Phase 15 — write-back** (2026-11-19, SPEC §14; no migration — the
  ledger's columns came with Phase 13 and its two new statuses are plain
  text; no new dependency). Claude can keep Rolo current.
  - **The `write` scope is the owner's tick.** Claude asks for `read` and
    `write`; the consent screen shows a ticked "Also let it add to Rolo"
    box, and the grant can write only if it is still ticked. A connection
    made before this phase stays read-only until the owner reconnects.
  - **Seven write tools** — `log_interaction`, `add_note`,
    `create_reminder`, `complete_reminder`, `upsert_contact`,
    `tag_contacts`, `undo_agent_action` — each a strictly validated front
    for a Phase 13 core. Still no tool deletes, merges, archives, exports,
    changes a cadence, touches settings or sends anything.
  - **Signal, not volume, enforced:** `log_interaction` requires a message
    category and refuses newsletters, notifications, automatic replies and
    bounces; the server instructions for a write grant say the rest.
  - **The same message never lands twice:** idempotency keys ledgered per
    contact (one email to two people is one row each), a near-duplicate
    guard that joins a forwarded copy to the original whatever wrote it,
    undone and rejected calls that stay that way — and Rolo's own Gmail
    sync now checks for the agent's row before adding its own.
  - **Who is this, without guessing:** `upsert_contact` goes through the
    import planner as source `agent`; an owner-edited or owner-emptied
    field is a reported conflict; a namesake stops and asks; a shared
    address or a second LinkedIn profile is refused or reported.
  - **Every write is one transaction with its ledger row**, and **undo**
    reverses exactly that row's records — checking first that each row is
    still the one written and that the owner has not built on it.
  - **Review mode** ("Ask me first" in Settings): a write is rehearsed in
    a rolled-back transaction, refused at once if it would be refused, and
    otherwise queued whole for Approve / Reject on the activity page.
  - **For the owner:** `/agent-activity` (what changed, Undo, Approve,
    Reject), a "Claude" mark on timeline rows and notes an agent wrote,
    the write-mode switch and "Read and add" label in Settings.
  - **Decided while building, cheap to reverse** (SPEC §14): the write box
    starts ticked; at most 50 new contacts in 24 hours and two new tags
    per call; a rejected proposal's key stays burned; in review mode an
    undo is queued too.
  - **Found by the tests while building:** `!![x](url)` survived the
    image filter; "this is a different person" was matched to the
    namesake anyway; a LinkedIn link was accepted if it merely contained
    `linkedin.com`.
  - **Reviewed adversarially after the first commit.** The read-scope
    gate, the server-action surface, key replay, atomicity and the note
    sanitiser held. Ten defects were confirmed and fixed with regression
    tests (SPEC §14 lists them); the serious ones were in undo — SQLite
    reuses freed row ids, so undo could remove an unrelated row, and
    removing an added contact took the owner's later additions with it.
  - **Verified:** `npm run check` clean with 878 unit tests (778 after
    Phase 14); Playwright 31 of 31; `next build` succeeds, and the whole
    write flow was run against the standalone production build and its
    screens looked at (before the review fixes; the unit and browser
    suites were re-run after them).
  - **Not verifiable here:** the live flow from claude.ai — reconnect with
    the box ticked, then "go through this week's forwarded mail and update
    Rolo".
  - **Added after first use, the same day:** `set_cadence`. "Put Chris in
    the CRM to reconnect every 3 months" had nowhere to land — cadence had
    been left out as the owner's to set, and the owner asked for it. It
    shares the Keep-in-touch page's rule (`cadence-core.ts`), takes up to
    50 contacts, records the state it replaced and is undone like any
    other write. Eight write tools, seventeen in all.
  - **Known stubs:** none.

- 🟡 **WhatsApp, per person — step 1 of 3** (2026-11-19, SPEC §15;
  migration 0021: `whatsapp_links`, `whatsapp_messages`; no new
  dependency). The owner's design: everything per person, driven from a
  panel on the contact.
  - **Built:** the panel (link by number and saved name, sync toggle,
    "import history from", phone-export upload, summary, confirmed
    delete); the iPhone / Android export parser; ingest that is
    idempotent within a source, across the two sources, and against
    purged text; one derived timeline row per day, where only what the
    owner sent resets the clock; the collector's server contract (token,
    `wants`, delivery, the filter applied twice); retention — 90 days of
    exact text, then cleared only when inside Claude's rolling summary
    and a week after; three connector tools (`list_whatsapp_chats`,
    `get_whatsapp_chat`, `save_whatsapp_summary`), the saved name on
    profiles and in `find_contact`; merge and contact-delete handling.
  - **Found by the tests while building:** two summary updates in the
    same millisecond let the older one be undone into the wrong version
    (the marker is now strictly increasing, and an undo cannot be
    repeated into a version that no longer exists); a repeated edit
    inside one delivery was counted twice.
  - **Verified:** `npm run check` clean with 955 unit tests (889 before);
    Playwright 35 of 35 (4 new); `next build` succeeds and the panel was
    exercised on the standalone production build.
  - **Known stubs / not built:** the laptop collector and its Settings
    card. The sync toggle and "import history from" are stored and
    served to the collector endpoint, but nothing calls that endpoint
    yet — the panel says so, and the endpoint is closed because no token
    exists. Automatic sync depends on `collector/probe.mjs` showing that
    WhatsApp Desktop's files can be read at all.
  - **Probes, run by the owner** (WhatsApp 2.2645.101.0). Part 1
    (`collector/probe.mjs`): messages are in the WebView's IndexedDB
    store, readable while the app runs, on disk within about a second.
    Part 2 (`collector/inspect.mjs` on `collector/idb.mjs`, a
    dependency-free read-only IndexedDB reader tested against a real
    Chromium store): message text there is encrypted and the key is not
    in files a read-only program can reach. **The WhatsApp Desktop route
    is closed** — getting the key would mean reaching into the running
    app, which the owner's terms rule out. Nothing was built on it.
  - **Step 2, redirected:** the owner's own iPhone backup, read on the
    laptop. Waiting on the owner making a backup; it starts with a
    structure-only probe, which must show that a chat can be matched to
    a number before anything else is built. The phone "Export chat" file
    works today. **Step 3:** a scheduled Claude routine that keeps the
    rolling summaries current.

- ✅ **Phase 16 — The outreach loop** (2026-11-19, SPEC §16; migration
  0022: `outreach_drafts`; no new dependency).
  - **Campaigns:** a group plus a goal, a brief and a start date, kept in
    one settings value — no campaign table and nothing stored per person
    (decision 7). `/outreach` lists them with a count per stage;
    `/outreach/<id>` shows the people by stage.
  - **Stage, derived** (`lib/outreach/stage.ts`, pure): not contacted,
    draft ready, awaiting reply (follow-up due after 7 days), your move,
    call booked, met, no reply (30 days), bad address, not pursuing —
    read from the timeline, per-message WhatsApp for linked chats, future
    calendar events, call reminders, two tags and open drafts.
  - **Drafts to send:** cards with the text editable in place, *Open in
    Outlook* (web deep link), *Open in mail app* (`mailto:`), *Copy*,
    *Sent* (logs the outbound email, resets the clock, retires the
    draft) and two-click *Discard*. A draft is addressed only to an
    address already on the contact; one open draft per person per
    campaign; a draft sent without clicking retires when the send is
    logged another way; the forwarded copy is not logged twice. Optional
    BCC on every link.
  - **Today:** "Awaiting reply", with the count of drafts to send.
  - **Six connector tools** — `list_campaigns`, `get_pipeline`,
    `list_drafts` (read); `save_campaign`, `save_draft`,
    `update_voice_guide` (write) — plus `purpose: "call"` on
    `create_reminder` and outreach in `get_today`. All ledgered, queued
    in "ask me first", undoable. Fourteen read tools, twelve write.
  - **The playbook:** `.claude/skills/rolo-outreach/SKILL.md`.
  - **Changed from the plan:** "Outbox" is called "Drafts to send"
    (decision 6); a campaign has a start date, because the first database
    test showed that mail sent before the campaign was created would
    otherwise never count — it defaults to creation day and can be moved
    back in the editor or with `startedOn`.
  - **Found by the tests while building:** an address containing `&`
    could add a parameter to the compose link (addresses are now matched
    strictly); a campaign's brief survived its group being deleted and
    would have attached itself to the next group given that id (an entry
    is now tied to its group's creation time); a long email's last line
    was clipped in the card.
  - **Verified:** `npm run check` clean with 1,019 unit tests (955
    before); Playwright 38 of 38 (3 new); `next build` succeeds, and the
    pages were run on the standalone production build and looked at,
    desktop and phone width.
  - **Not verifiable here:** whether the school's Outlook accepts the
    compose link and keeps the BCC (the owner's 15-minute check), and the
    live run from claude.ai. The playbook is instructions for Claude, not
    code; what Rolo enforces is tested, how well Claude follows the
    playbook is only seen in use.
  - **Known stubs:** none.

- 🟡 **Phase 18 — Better data to aim with: parts a, c, d** (2026-11-19,
  SPEC §17 and §9c; migration 0023: `firms`, `email_guesses`,
  `work_history.description`; no new dependency). Part b — people from a
  LinkedIn search page — was dropped by the owner: a results page does
  not carry the team, which was the missing fact.
  - **The finding that shaped part c:** only 39 of 3,168 contacts had an
    email address, so a format learned only from Rolo's own addresses
    would have suggested almost nothing. A firm's format can therefore
    also be *recorded* — by the owner on the Firms page, or by Claude with
    its basis (seen in the owner's mail, or published) — and the owner's
    click stays the only way an address reaches a contact.
  - **c — suggested addresses:** fifteen address shapes read off known
    addresses; up to three guesses with a strength and the evidence in
    words; "Use this address" / "Not this" on the contact, the campaign
    and the draft; a "guess" mark until confirmed. A bounce takes a
    guessed address off again, tags a given one "bad address", and stops
    the email it was sent in counting as sent — in the pipeline and the
    keep-in-touch clock, with a mark on the timeline.
  - **d — firms and tags:** Outreach → Firms holds each firm's tier and
    address format; what the owner sets, Claude cannot change.
    `propose_firm_tiers` always waits on the activity page, whatever the
    write mode (a new kind of tool, `alwaysReview`), and so does undoing
    one. `suggest_tags` puts a tag and one line of evidence in the review
    queue under AI; nothing is tagged until approved.
  - **a — career history:** the extension (now 0.4.0) sends the profile's
    Experience, Education and About as lines of text on the same click;
    the server parses them (seven languages' months), fits them to stored
    history without duplicating or deleting, and keeps role descriptions
    — searchable with `careerContains`. For someone already in Rolo the
    popup says **Update from this page**, and says what the page gave.
  - **Connector:** `suggest_emails` (read); `record_email_format`,
    `record_email_outcome`, `propose_firm_tiers`, `suggest_tags` (write);
    tiers, schools and role text in `search_contacts`; tier, format and
    guess flags in `list_companies`, `get_contacts`, `get_pipeline`.
    Fifteen read tools, sixteen write. The playbook covers all of it.
  - **Fixed in passing, from Phase 16:** a draft defaulted to a contact's
    last-listed address instead of the primary one.
  - **Reviewed adversarially before the summary:** sixteen findings, all
    fixed with regression tests (SPEC §17 lists them). The serious three:
    an agent could add Rolo's own guess to a contact through
    `upsert_contact`; a change of employer after a capture was no longer
    recorded; a bounce reported twice marked a second, delivered email.
    The browser test then caught a shadowed variable in the extension
    that would have stopped every capture.
  - **Verified:** `npm run check` clean with 1,107 unit tests (1,019
    before); Playwright 42 of 42 (4 new), including the extension's own
    content script run in a real browser on a page laid out like a
    LinkedIn profile; `next build` succeeds and the new screens were
    looked at on the standalone production build.
  - **Not verifiable here:** the extension's reader against LinkedIn
    itself — the sandbox cannot open LinkedIn, so the page it was tested
    on is built from how LinkedIn's profile is laid out, not from
    LinkedIn. The owner's first capture is the check; the popup's counts
    show a mismatch at once, and the fix would be on the server.
  - **Known stubs:** none.

- ✅ **Phase 17 — Autopilot: unattended runs** (2026-12-04, SPEC §14; no
  migration — a run is a `sync_runs` row of kind `agent_run`; no new
  dependency). Started on the owner's word after two weeks of supervised
  use of the connector.
  - **What Rolo gained:** two tools, `start_run` and `finish_run`
    (fifteen read tools, eighteen write). A run is told where the last
    one stopped reading the forwarding mailbox and given the Gmail search
    to use; when it is done it reports what it read through, a summary,
    and what only the owner can decide. Only that report moves the
    cursor — never backwards, never past what was read — so a run that
    dies half way has moved nothing and the next one reads the same mail
    again, which the Phase 15 keys make harmless.
  - **The owner's switch:** Settings → Claude connector → Scheduled runs.
    Off by default; while it is off `start_run` is refused. The card
    also shows the last run, where mail is read from (with "Read again
    from this day"), and the task's full instructions to copy into a
    scheduled task in Claude.
  - **Told without asking:** the activity page lists the last five runs
    with their counts, summary and "For you" lines; the daily digest
    gains "Claude's activity" — the runs that reported and exactly the
    ledger rows since the last digest; the app-wide banner says when the
    task has not reported for two working days.
  - **Rolo counts, not the agent:** what a run changed is read off the
    ledger — changes by tool, proposals waiting, calls refused.
  - **The playbook:** a "Running unattended" section in the skill, a
    paragraph in the server instructions, and `AUTOPILOT_PROMPT` — the
    instructions shown in Settings, complete by themselves.
  - **Changed from the plan:** the run's report is its own record, not a
    note (a run is about many people or none); "two days" is two working
    days, since the task runs on weekdays; no triage query is hard-wired
    beyond dropping Gmail's bulk tabs — forwarded school mail all arrives
    from the owner, so what is bulk is judged by reading, as the
    instructions say.
  - **Found by my own review pass, fixed with tests:** the owner's "read
    again from" could be overruled by a run already under way when they
    clicked; a run's count could miss its own changes when recording its
    start pruned the newest ledger row (SQLite reuses the id); a run that
    found nothing made the digest "news"; the digest query was unbounded.
  - **Reviewed independently before merging:** ten findings, all fixed
    with regression tests (SPEC §14 lists them). The serious ones: a task
    whose mail connector had expired would report "stopped early" twice a
    day for ever without the banner or the digest saying so (the banner
    now counts from the last *complete* run, and a stopped-early run is a
    reason to send the digest); `start_run` returned the previous run's
    summary — agent text — at the top of the next unattended run (it now
    says only how and when the last run ended); and a decision left for
    the owner was repeated by every later run that re-read the same mail
    (a line names its message and is reported once). Also: `readThrough`
    must carry its offset; the Imports page no longer closes a long run;
    with the switch off, a conversation's changes do not make a digest;
    when lists are cut the oldest go; web addresses are taken out of
    agent text in the email. The reviewer checked the weekday arithmetic
    against a minute-stepping reference over twenty zones and found it
    sound.
  - **Fixed in passing:** a WhatsApp stage test that failed between
    midnight and 03:00 London; the "Ask me first" browser test could end
    before its last setting was saved and leave the next test in review
    mode.
  - **Verified:** `npm run check` clean with 1,169 unit tests (1,107
    before); Playwright 43 of 43 (1 new: a run driven over real HTTP,
    the Settings card, the runs list and the banner); `next build`
    succeeds; the Settings card and the activity page were looked at on
    the dev server at desktop and phone width.
  - **Not verifiable here:** the scheduled task itself — it is created
    in Claude, not in Rolo — and how well a real run follows the
    instructions against the real mailbox. The first week of runs is the
    check: the activity page should agree with the mailbox.
  - **Found by the first live run (2026-12-04, minutes after deploy):**
    the search `start_run` handed over — `after:<seconds since 1970>` —
    returns nothing through Claude's Gmail connector, though Gmail's own
    search accepts it. The run noticed, searched by date instead, read 53
    threads and reported the problem in its summary, which is the system
    working; a run that trusted the query would have seen an empty
    mailbox and said "no new mail". `mailQuery` is now a date (a day
    early, to be safe in any zone) and `start_run` also returns
    `skipReceivedBefore`, so the extra day is listed but not re-read.
    Confirmed against the live connector from the build session: the
    seconds form returns nothing, the date form returns threads.
  - **Known limits, accepted (SPEC §14):** how many messages a run read
    is the agent's word; a second `start_run` closes one that is open.
  - **Known stubs:** none.

- 🟡 **December round: the job-change pile, and whole profiles**
  (2026-12-18, owner request; SPEC §5, §9d, §9g, §14; migrations 0024:
  `contacts.career_checked_at` and 0025: `contacts.headline`; no new
  dependency; extension 0.5.0).
  - **The pile on Today (567 open cards).** Three kinds of card were
    never news and are now cleared by a sweep at boot and on the
    scheduler — dismissed like the owner's own click, the row staying on
    the timeline: the same firm reworded ("Dawn Capital" → "Dawn Capital
    & Founder of AI Engine"), a headline compared against a job title
    from before the headline rule, and any move older than 60 days.
    Reworded firms no longer become change rows at all (`sameHouse` in
    the import planner). What is left is shown outright only for people
    the owner knows or firms they follow (a tier, or a firm a live
    campaign reaches); the rest of the network is folded one click away
    and stays out of the email, the digest and `get_today`. How many
    cards that leaves on the owner's data is not known from here — the
    sweep logs its counts at the first boot and keeps a tally.
  - **Why a search for "Technology, Media" found nobody.** Role
    descriptions and About only ever arrived on the owner's click on an
    open profile, last used in October; and `careerContains` did not
    search the headline, so someone with no experience rows was
    invisible to it. Now the per-profile trickle that filled in
    locations asks for the whole profile — one request per person, same
    cap (100/day), same 4 s, same rolling budget — and the server reads
    roles with their descriptions, schools, About and the place out of
    the raw answer (`lib/linkedin/voyager-profile.ts`). Order: people in
    play, then followed firms (plain titles first), then movers, then
    the rest; a detected move puts a read profile back in the queue.
    About 25 days for the ~2,470 LinkedIn contacts.
  - **Search:** `careerContains` covers headline, role titles, role
    descriptions and About, and each match says where it was found with
    the words around it; `rolo_overview` says how many profiles have
    been read.
  - **Employers:** a headline was split at its last "at", which filed
    "TMT M&A @ Lazard | … @ Imperial College London" under Imperial and
    made "Goldman Sachs | INSEAD MBA | CFA" a company. The split now
    reads part by part; one pass at boot corrects what is stored where
    title and company are the two halves of one headline (old value on
    the timeline, no card); the unclear ones are listed on Outreach →
    Firms as "Employers to check" with *Works at X* / *Keep as is*.
  - **Designed for not being testable against LinkedIn.** The sandbox
    cannot reach it, so: the server names the requests to try (a retired
    one is fixed by a deploy), the extension remembers which worked,
    a response says whether it carries career sections before anything
    is trusted or stamped, an unreadable one leaves its shape (types and
    key names, no values) as a failed run, and when no request works
    the run says so and keeps filling in places exactly as 0.4 did. A
    refused request stops the run and is never sent again.
  - **Found by my own review before the summary:** a stored title is
    kept from the first headline seen while the company follows every
    later one, so "both from a headline" was not enough to correct an
    employer — it could have put someone back at a firm they had left.
    The automatic case now requires the same run; a test holds it.
  - **Reviewed independently before the summary:** thirteen findings,
    fixed with regression tests (SPEC §5, §9d and §9g carry them). The
    serious ones. (1) "The first firm named wins" was as wrong as "the
    last": the boot pass would have moved "Ex-Analyst at Goldman Sachs |
    Associate at KKR" to Goldman Sachs and a student-first headline to
    the school — a headline is now read by what each part says (past,
    study, not a firm), and the pass puts the headline back together
    before reading it instead of reading the title alone ("VP at Foo" +
    "Bar"). (2) The first sync after deploy would have raised a
    job-change card, and ended a job in the history, for every employer
    it read better than before — mostly people first imported from the
    export file. The planner now recognises the same headline read
    again and corrects in place, without a card. (3) A second read of a
    profile added the role again whenever the profile spelled the firm
    more fully than the headline. (4) A response that kept its sections
    but lost its fields would have stamped everyone as read for six
    months with nothing gained; nothing is stamped unless something was
    read, and an empty answer costs a week. (5) Roles were not tied to
    the person asked for. (6) In the extension: plain errors on every
    request ended the run instead of falling back to places; a refused
    request was remembered per request, so later runs walked through the
    alternatives — now none of the list is sent again until it changes;
    no pause at the switch to places; people still held were stamped
    when a run ended on a rate limit. (7) `sameHouse` took "Bain" and
    "Bain Capital" for one firm.
  - **Added on the owner's word, the same day:** a seat on a board is
    not a job there — an investor who is a board observer at a company
    works at their fund. Board, observer, non-executive, trustee and
    mentor roles never name the employer, in a headline or among a
    profile's current roles; an adviser's stands back when a job is
    named. Where a headline names a firm only as a board seat nothing is
    read from it, and a company already stored that way is questioned
    once the person's profile shows their one real job.
    The seat itself is not thrown away: each person's headline is now
    kept whole and current (`contacts.headline`, migration 0025) and
    searched, so "board observer" or the board company's name finds
    them. The list of side roles is a list — speakers, committee
    members, shareholders and contributors were added — and what covers
    the wordings it does not know is that a two-firm headline is never
    corrected without asking and the owner's answer stands.
  - **Dashes, after the first look at the live result** (owner
    request): "Lazard - Global Head Natural Resources…" stood as a
    company. One function, `firmOf`, now says what the firm is: a
    description of three words or more after a spaced dash is cut; an
    acronym keeps its full name ("AFD - Agence Française de
    Développement"), a short tail stays ("HPS - BlackRock"), a hyphen is
    never a dash. Written against the company texts actually in the
    owner's Rolo. A headline with no "at" ("Citi - TMT") is still not
    read by position; the one firm Rolo already knows among its parts
    is offered under "Employers to check". The boot pass is versioned
    and runs once more for this.
  - **Live, 2026-12-18 after the deploy:** job-change cards shown on
    Today 567 → 12; companies carrying the rest of a headline 354 → 8;
    the two people the owner named are filed under Lazard; "TMT" finds
    17 (14 before), all still from headlines and titles — no profile
    had been read yet. The server's automatic deploy did not run; the
    owner deployed by hand.
  - **Verified:** `npm run check` clean with 1,435 unit tests (1,336
    before); Playwright 49 of 49 (6 new: the extension's worker and page
    script as shipped, in a real browser against a stand-in for
    LinkedIn — the working request found and remembered, no request
    returning a whole profile, every request failing outright, a
    refused request, an empty profile held — and the Firms page
    section); `next build` succeeds.
  - **Not verifiable here:** everything about LinkedIn's real answers —
    which of the three requests still returns a whole profile, and
    whether its records are shaped as the fixtures assume (they were
    written by hand from how the responses are publicly described).
    Whether asking for a whole profile registers with the person as a
    profile view is also not known from here. The owner's first run is
    the check, and its result line says which case it was.
  - **Not done:** the numbers the owner asked for — how many contacts
    gained data, and "TMT" found only in a role description on their own
    data — need the trickle to have run; the search itself is shown
    working in the database and browser tests. Duplicates were not
    touched (`/duplicates` as before). No firm has a tier on the live
    instance yet, so "tiered firms first" currently means the firms the
    one live campaign reaches, until tiers are approved.
  - **Known stubs:** none.

**Next: the owner's part.** Merge, reload the extension (0.5.0), press
*Fill in profiles* once and read the result line; then tick the daily
box. Approve firm tiers so the queue and Today follow them. After a
week: how many profiles were read, and what "TMT" finds.

**Earlier — the owner's part, then a week of watching.** Tick "Allow
scheduled runs" in Settings → Claude connector, create the scheduled
task in Claude (weekdays, morning and late afternoon; Gmail and Rolo
connectors; Rolo's tools on "Always allow"; the instructions pasted from
Settings), and read the activity page for a week before trusting it.
After that the candidates are: ~~the job-change pile on Today~~ (done
2026-12-18, above), email coverage for outreach (47 of 3,169 contacts
have an address), and the iPhone-backup WhatsApp probe whenever the
backup exists.


---

## Audit before opening Rolo to other people (2026-12-04)

Five independent reviews of the whole app, each told to look for what a
stranger would hit that the author never does, plus one analysis of what
it takes to serve many accounts (see "Going multi-user" at the end of
this file). Every finding is listed here, one line each, with where it
is and whether it is fixed. `[x]` = fixed with a regression test in the
commit named; `[ ]` = open. "Ran" findings were reproduced against a
migrated database by the reviewer; "read" ones were established from the
code. Nothing here is hidden behind "known limitations": if it is open,
it is on this list.

### Security (hosted-app review)

- [x] S1 HIGH — attachments served inline under the uploader's own Content-Type: an .html/.svg ran as a page on Rolo's origin (`api/attachments/[id]`). Fixed 8570b3c.
- [x] S2 HIGH — SQL injection through `sort.dir` in the `runFilter` action (`lib/filters/compile.ts` orderBy). Fixed 8570b3c; the filter is no longer an action.
- [ ] S3 HIGH for hosting — nothing knows whose data is whose (cookie payload `{exp}`, one password, no owner on any row, one `secret.key`). This is the multi-user work itself; see "Going multi-user".
- [ ] S4 MEDIUM — anyone can keep the owner locked out: one global failed-login counter (`lib/auth/login-throttle.ts`). A deliberate owner decision (SPEC Decisions §6) that needs re-deciding for a hosted service: per-client counter under a high global ceiling.
- [x] S5 MEDIUM — sessions could not be revoked; a copied cookie survived a password reset. Fixed 8570b3c (session generation).
- [x] S6 MEDIUM — zip bombs (`lib/imports/linkedin.ts`, `lib/whatsapp/export.ts`) and bodies buffered before the size check. Fixed 8570b3c.
- [x] S7 MEDIUM — the export and the Settings page handed out live credentials (password hash, extension token, client secrets, SMTP password). Fixed 8570b3c. The client secrets and the mail password are now sealed at rest (Y17); the extension token is not yet.
- [x] S8 MEDIUM — cookie-authenticated route handlers had no origin check. Fixed 8570b3c.
- [x] S9 MEDIUM for hosting — a fresh instance belongs to whoever opens `/setup` first. Fixed 8570b3c (`ROLO_SETUP_TOKEN`).
- [x] S10 LOW–MEDIUM — no response-hardening headers. Fixed 8570b3c (nosniff, no framing, referrer policy, HSTS, permissions policy). Open: a full script CSP (needs nonces); the session cookie is `Secure` only when the proxy sends `X-Forwarded-Proto`; `ROLO_BIND` defaults to `0.0.0.0`.
- [x] S11 LOW — formula injection in `contacts.csv`. Fixed 8570b3c.
- [x] S12 LOW — stored link schemes unrestricted (`javascript:` from a vCard). Fixed 8570b3c.
- [ ] S13 LOW today — Google/LinkedIn connect `state` is a bare signed timestamp, not tied to the session (`server/sync/oauth-state.ts`). Matters once there are accounts.
- [x] S14 LOW — scrypt at Node defaults (N=16384), below current guidance; rehash-on-login needed to raise it (`lib/auth/password.ts`). Fixed 4ea0119 — the cost is now written into the hash (N=65536, r=8, p=2); an older hash is replaced at the next sign-in.
- [ ] S15 — operator risks that appear with untrusted accounts: free-form SMTP host is an internal port probe (`server/settings.ts`, `lib/digest/send.ts`); AI actions spend the operator's key with no per-account limit.

### People, notes, timeline (P)

- [x] P1 — a note that @-mentions a contact or group later merged/deleted can never be saved again (FK error), and after id reuse attaches to a stranger (`server/note-sync.ts`, `lib/dedupe/merge.ts`). Fixed d86829e — deleting unlinks the mention, merging points it at the survivor; an undo of the merge does not point it back.
- [x] P2 — `calendar_events.attendees` keeps the id of a deleted/merged contact: contact saves and calendar reconcile throw, and a new contact reusing the id inherits the meetings (`server/sync/calendar.ts` reconcileMeetingInteractions). Fixed d86829e — same rule as P1 for attendees.
- [x] P3 — attaching a file discards what was typed during the upload; several files keep only the last link (`components/note-editor.tsx:263-281`). Fixed d86829e.
- [x] P4 — bulk selection in the contacts list survives paging/sorting/filtering, so bulk actions hit people no longer on screen (`components/contacts-list.tsx`). Fixed d86829e — the selection is dropped when the page, sort, filter or view changes.
- [x] P5 — a new attachment could show an old deleted file (id reuse + year-long immutable cache). Fixed 8570b3c.
- [x] P6 — saving the contact edit form replaces the whole record: a stale form overwrites newer data, and every email/phone/link/tag is re-stamped as the owner's, which also breaks agent undo (`server/contacts.ts:132-315`). Fixed d86829e — the save writes only the difference. Still open: no check that the form was loaded before someone else's change (a stale form can still overwrite a scalar field).
- [x] P7 — note autosave has no conflict check (two tabs overwrite each other) and can drop the last keystrokes (`api/notes/[id]`, `note-editor.tsx:164-208`). Fixed 9da5bef.
- [x] P8 — the contact form crashes on two phones that are the same number, or a tag/group deleted in another tab (`server/contacts.ts:155-251`). Fixed d86829e.
- [x] P9 — same as S1.
- [x] P10 — tags, groups, custom fields and logged interactions delete on one click with no confirmation or count. Fixed 4ea0119 — a dialog says what goes and what stays. Counts are not shown yet.
- [x] P11 — a group cannot be deleted when a sub-group shares a top-level group's name (`server/groups.ts:95`). Fixed d86829e.
- [x] P12 — "Log a meeting" / "Log interaction" default to when the page loaded, not now (`quick-add.tsx:38`, `log-interaction.tsx:38`). Fixed d86829e.
- [x] P13 — interactions can be logged in the future (`server/interaction-core.ts:73`, `quick-add.tsx:107` stamps noon). Fixed d86829e.
- [x] P14 — quick log submits twice on a double Enter and on the Enter that confirms IME text (`quick-add.tsx:101-124`). Fixed d86829e.
- [x] P15 — a typed time is read in the browser's zone but shown in the owner's (`log-interaction.tsx`, `quick-add.tsx`). Partly addressed: a new account now adopts the browser's timezone (8ffe679). Fixed 5c3b904 — dates and times in the log dialogs and the reminder form are the owner's clock.
- [x] P16 — in the Archived list, clicking a sort switches to active contacts (sort links drop `archived=1`). Fixed d86829e.
- [x] P17 — inline title/company cells show a value that was not saved (`contacts-list.tsx:74-86`). Fixed in the commit after 9da5bef — the old value is put back and the reason is shown.
- [x] P18 — an AI note summary is never invalidated when the note changes and cannot be removed (`api/notes/[id]`, `server/ai.ts:298-313`). Fixed d86829e and 9da5bef: the summary goes when the note changes. Still open: no button to remove one.
- [x] P19 — the edit form refuses contacts with imported data it did not produce, in schema jargon ("socials.0.url: Invalid URL"); blank rows from "Add" fail validation. Partly addressed: scheme-less links are now fixed on import and save (8570b3c). Fixed d86829e.
- [ ] P20 — smaller: timeline shows raw markdown for notes and stops at 100 with no pager; an empty note re-opens in edit mode on every visit; the description is labelled markdown but printed plain; several actions throw instead of returning an error when the contact was deleted in another tab; group emoji limited to 8 UTF-16 units; "Last interaction" counts 24-hour blocks.

### Today, keep-in-touch, reminders, jobs, search (T)

- [x] T1 HIGH — search misses people by surname/company/title once the address book is large: FTS candidates `LIMIT 80` with no `ORDER BY rank` (`server/search.ts:47-52`); queries under 3 characters match only the start of the display name. Fixed 3a42af3 — results are ranked before the cut. Still open: queries under 3 characters match only the start of the display name.
- [x] T2 HIGH — until Settings is saved the "owner's timezone" is the server's (UTC in Docker). Fixed 8ffe679 (adopted from the browser on first use). The reminder form now reads and writes on the owner's clock too (5c3b904).
- [x] T3 HIGH — "Today's agenda" shows all-day events from the wrong day in every timezone (`server/today-data.ts:283-299`; same as Y6). Fixed 3a42af3.
- [x] T4 HIGH — a reminder with a date and no time is emailed the day after it was due and is absent from Today until 09:00 (`reminder-form.tsx`, `today-data.ts:132-137`). Fixed 5c3b904 — everything due today is on Today, in its count and in the morning email from the start of the day.
- [x] T5 HIGH — a recurring reminder whose start is in the past fires every missed occurrence, one per tick (`server/reminder-core.ts:76`, `lib/reminders/fire.ts:115`). Fixed 3a42af3.
- [x] T6 HIGH — deleting the upcoming occurrence of a recurring reminder silently kills the rule (`server/reminders.ts:174-194`). Fixed 3a42af3.
- [x] T7 — "Monthly" started on the 29th–31st skips short months; "Yearly" on 29 Feb fires every four years (`lib/reminders/engine.ts:64-81`). Fixed 5c3b904.
- [x] T8 — snoozing a fired recurring occurrence makes the series skip, then double (`server/reminders.ts:78-86`, `lib/reminders/fire.ts:45-56`). Fixed 5c3b904.
- [x] T9 — "Worth reconnecting": anyone once dismissed is never shown again yet still uses up a daily pick (`server/resurface.ts:78-112`). Fixed 3a42af3.
- [x] T10 — with no SMTP (every new install) the digest job dies every morning and a red banner appears on every page, linking to the wrong settings tab (`jobs/scheduler.ts:239-276`, `lib/health.ts`). Fixed 3a42af3.
- [x] T11 — saved views freeze "not spoken in 90+ days" and "added this year" at the moment they were clicked (`components/filter-bar.tsx:189-253`). Fixed 9927495 — views saved before this keep the fixed date they stored.
- [x] T12 — company/title/education/custom-field "contains" filters miss non-ASCII capitals and accents (`lib/filters/compile.ts:26-38`). Fixed 9927495.
- [x] T13 — a custom RRULE that can never occur is accepted, reported as created, and vanishes (`lib/reminders/engine.ts:24-49`). Fixed 5c3b904.
- [x] T14 — snooze arithmetic: "tomorrow" is +24 h, "+1 month" uses the server's clock, an expired snooze is still displayed (`lib/cadence/engine.ts:108-127`). Fixed 5c3b904 — snoozes end at the start of the day in the owner's zone. Still open: an expired snooze is shown until the contact is next recomputed.
- [x] T15 — keep-in-touch board: Undo from Custom lands in Uncategorized; dropping a card on its own column re-assigns it; fast keys apply twice (`components/keep-in-touch-board.tsx`). Fixed in the commit after 9da5bef.
- [x] T16 — a saved view can silently start filtering by a different tag after a delete reuses the id (`lib/filters/compile.ts:71-86`). Fixed 9927495 — the same for groups.
- [x] T17 — one failed brief email blocks the briefs for later meetings (`jobs/meeting-prep.ts:241-270`). Fixed 9927495.
- [ ] T18 LOW — command palette: Enter acts on stale results; "g a" is contested with the bare `a` hotkey.
- [ ] T19 LOW — after downtime across the digest hour two digests go out minutes apart; digest hour 0 in a zone whose clocks change at midnight skips a day.
- [x] T20 LOW — client timestamps are not range-checked (a huge snooze value makes the Reminders page unrenderable); `updateReminderAction` throws when the contact was deleted elsewhere. Fixed d86829e.
- [ ] T21 — scale notes: Today's due list and the digest are unbounded; the primary-email lookup binds every due id (SQLite's limit is 32,766).

### Imports, duplicates, export (I)

- [x] I1 — an import replaces one person with another when two rows share a phone or email (`server/import-engine.ts:80-97`, `lib/imports/planner.ts:121-124`). Fixed 008cefe — the duplicates page applies the same rule (see I11).
- [x] I2 — a new LinkedIn connection with a common name is merged into the existing namesake, then flip-flops on every later import (`server/linkedin-import.ts:524-551`). Fixed 008cefe.
- [x] I3 — a LinkedIn ZIP without `Profile.csv` (which the card's own instructions produce) marks every message inbound and drops threads the owner wrote last. Fixed 008cefe — the owner is worked out from the messages when Profile.csv is absent.
- [x] I4 — merge drops rows from newer tables (`ai_suggestions`, `ai_annotations`; `agent_calls.contact_id` and `contact_suggestions.contact_id` nulled), and undo overwrites edits made since the merge (`lib/dedupe/merge.ts`). Fixed 9bfec47 — undo gives the winner back only what the merge changed.
- [x] I5 — undo of a merge becomes impossible once the loser's id is reused (`merge.ts:632-637`). Fixed 9bfec47 — the person comes back under a new id.
- [x] I6 — while an export downloads, every write on the app's one connection throws "busy executing a query" (`lib/export/build.ts` iterators held across yields). Fixed 9bfec47 — the export reads a snapshot on its own read-only connection.
- [x] I7 — CSV files real people have are mis-read silently: Windows-1252, UTF-16, semicolon/tab delimiters, no header row (`api/imports/preview`, `lib/imports/csv.ts`). Fixed 008cefe.
- [x] I8 — vCard 2.1 with quoted-printable (Android, Outlook, any non-ASCII name) loses the name (`lib/imports/vcard.ts:59`). Fixed 008cefe.
- [x] I9 — the extension's location run does not stop when LinkedIn refuses (only on 429) and burns the queue for 180 days — against the "fail loud and stop" term in CLAUDE.md (`extension/content.js:200-304`). Fixed 9b4a5e0 — stops on 401/403/999, a redirect to sign-in, or three profiles in a row with no answer. No automated test: the extension has none; syntax-checked and read through only.
- [ ] I10 — large imports freeze the whole app (per-row scans of all socials/contacts), and conflicts past row 5,000 can never be reviewed (`import-engine.ts:69-114,628`).
- [x] I11 — duplicate suggestions pair unrelated nameless contacts, and "Select exact matches" includes people who merely share a switchboard (`lib/dedupe/matcher.ts`). Fixed 008cefe.
- [x] I12 — "Accept incoming" on a name conflict leaves `display_name` and search stale (`server/imports.ts:46-48`). Fixed d86829e.
- [x] I13 — "Log this conversation" drops messages sent in the same minute (`extension/content.js:672-691`, `lib/linkedin/capture.ts:128-133`). Fixed 9b4a5e0.
- [x] I14 — a paging failure in the connection sync finishes as "Done" with a tick (`extension/content.js`, `api/linkedin/extension/route.ts:180-201`). Fixed 9b4a5e0 — in the extension's popup. Still open: Rolo's own import record for that run still reads as a success.
- [x] I15 — Outlook CSV: job title and most phones are dropped by the default mapping (`lib/imports/mapping.ts:39-72`). Fixed 008cefe.
- [x] I16 — a dead "running" record stops the extension's weekly auto-sync for good (`extension/background.js:187`). Fixed 9b4a5e0 — no automated test (see I9).
- [x] I17 — there is no way to restore an export outside a unit test (`restoreTableJson` has no script or UI). Fixed 9bfec47 — `npm run restore-export`, into an empty Rolo only (DEPLOY.md).
- [x] I18 — contact photos are named by contact id, and ids are reused (`import-engine.ts:346-347`). Fixed 008cefe and the photo is no longer cached for an hour under the contact's id.
- [x] I19 — values silently dropped or stored wrong: non-ISO birthdays, month 13, the iPhone "1604" year, two emails in one cell (`lib/imports/mapping.ts`, `vcard.ts`). Fixed 008cefe.
- [x] I20 — error messages that tell a stranger nothing ("file too large" for an empty file; no hint that the delimiter is wrong). Fixed 008cefe.

### Google sync, AI, map (Y)

- [x] Y1 — an expired Google connection can only be fixed by Disconnect, which deletes cursors, aliases and every calendar event and restarts a two-year backfill (`components/integrations-panel.tsx:185-200`, `server/integrations.ts:286-296`). Fixed e544bf4 — a Reconnect button; Disconnect now asks first.
- [x] Y2 — **privacy rule broken:** WhatsApp message text is sent to the in-app AI provider through profile cards, drafts, Ask and the voice guide, and stored in `ai_calls.prompt` (`lib/prep/build.ts:128-134`, `server/ai-voice.ts:32-47`). Fixed 3a42af3.
- [x] Y3 — unsent Gmail drafts (and spam/trash) are recorded as sent email and reset the keep-in-touch clock (`lib/sync/gmail.ts:110-136`: `labelIds` never read). Fixed 3a42af3.
- [x] Y4 — the calendar window is fetched once and never moves; incremental requests drop `singleEvents=true` (`lib/sync/gcal.ts:13-34`). Fixed e544bf4 — the whole window is read again once a day.
- [x] Y5 — reconnecting in place keeps another mailbox's cursors and wipes aliases (`api/google/callback/route.ts:47-55`). Fixed e544bf4.
- [x] Y6 — all-day events show on two days, which two depending on timezone (same as T3). Fixed 3a42af3.
- [ ] Y7 — the first Gmail backfill runs at 1,000 messages per 15 minutes with no new mail until it finishes (`server/sync/gmail.ts:41,415-419`).
- [ ] Y8 — Gmail sync has no mutual exclusion with "Sync now", alias changes or Disconnect (`server/integrations.ts:254-311`).
- [x] Y9 — a token that expires mid-run tells the user to reconnect (`server/sync/accounts.ts:142`). Fixed e544bf4.
- [x] Y10 — "Tag all untagged" is one unbounded job with no backoff, and partial failure counts as success (`server/ai-batch.ts:135-201`). Fixed e544bf4.
- [x] Y11 — a profile card that fails is retried forever and blocks the queue behind it (`server/ai-enrich.ts:202-283`). Fixed e544bf4.
- [x] Y12 — the post-meeting follow-up stores the model's markdown unsanitised: an image or a mention injected through a meeting title (`server/followups.ts:99-124`). Fixed e544bf4.
- [ ] Y13 — a calendar meeting the owner deletes from a timeline comes back within 30 minutes (`server/sync/calendar.ts:246-264`).
- [x] Y14 — granted scopes are never checked after consent (`api/google/callback/route.ts:32-55`). Fixed e544bf4.
- [ ] Y15 — historyId-expiry recovery fetches every message twice and its cap is silent (`server/sync/gmail.ts:596-627`).
- [x] Y16 — redirects can replay the prompt and API key to another allowlisted host; no request timeout (`lib/net/fetch.ts:77-105`). Fixed e544bf4 — 120-second limit; a body is never replayed to another origin.
- [x] Y17 — Google client secret and SMTP password are stored in plaintext (`server/integrations.ts:244-249`, `server/settings.ts:228`). Fixed 4ea0119 — sealed with the token box. Still open: the extension and collector tokens are stored as typed.
- [x] Y18 — a location string Nominatim rejects blocks the geocode queue (`server/sync/geocode.ts:93-122`). Fixed e544bf4.

## Phase 1 — Skeleton + contacts you can actually use

**Goal:** open a browser, log in, create/edit/browse contacts. The app exists.

**Scope:** Next.js + TS strict + Tailwind + shadcn scaffold; dark-mode-first shell (sidebar + content); better-sqlite3 + Drizzle + migration #1 (contacts, contact_emails, contact_phones, contact_socials, tags, contact_tags, settings, contact_field_sources); WAL/foreign-keys pragmas; password gate + signed session cookie; contact list (dense rows: name, company, title, tags, star) with basic sort; contact create/edit page (profile fields, multi-email/phone with priority, socials, birthday, markdown description); tags CRUD + assign; star/archive; seed script with 25 fake contacts.

**Files:** the scaffold; `src/db/schema.ts`, `src/db/client.ts`, migration; `src/app/(auth)/login`, `src/app/contacts/*`, `src/server/contacts.ts`, `src/components/*`; `scripts/seed.ts`.

**AC:** login required on every route; create a contact with 2 emails, reorder priority, survives reload; archive hides from list; typecheck/lint/test green.
**Manual check:** `npm run dev`, log in, create yourself and 3 friends, star one, archive one.

## Phase 2 — Notes & per-contact timeline

**Goal:** Rolo becomes the place you write things down about people.

**Scope:** migration (notes, note_mentions, attachments, interactions, groups, group_members); markdown note editor with debounced autosave + save indicator; @contact/#group mention autocomplete writing real mention rows; file/image attachments to `data/attachments/`; per-contact timeline (notes + manual interactions union, reverse-chron); "log interaction" (kind manual, counts_for_touch); groups CRUD (hierarchy + emoji) and assignment.

**AC:** SPEC §2 autosave and mention checks; manual interaction appears at top of timeline; Vitest on mention parsing.
**Manual check:** write a note with an @mention and a pasted image; see it on both contacts' timelines.

## Phase 3 — Import I: CSV + vCard, provenance, diff report

**Goal:** get your real data in. After this phase the tool holds your actual network.

**Scope:** migration (sync_runs); `lib/imports/` core: identity resolution ladder, field-merge with provenance rules, diff engine (new/updated/unchanged/conflict), per-run report storage + report UI; CSV upload → preview → column-mapping UI with auto-guess + saved mapping templates → dry-run → confirm; vCard parser (3.0/4.0, multi-card, photos); email/phone normalization (`email_normalized`, E.164 via `libphonenumber-js` — dependency: the only sane E.164 parser, stdlib can't); import history screen.

**AC:** SPEC §8 CSV checks — same-file re-import is all-unchanged/zero-writes; user-edited field survives re-import as a conflict; parser unit tests (BOM/CRLF/quotes, multi-card vCard) green.
**Manual check:** export Google Contacts to CSV, import it, spot-check 5 people, re-import, see all-unchanged.

## Phase 4 — Keep-in-touch engine + Today page v1

**Goal:** the heart starts beating: open Rolo in the morning, see who's due, act with one key.

**Scope:** `lib/cadence/` pure engine (recompute per SPEC §3, snooze, snooze-all redistribution) with the full unit-test battery; cadence picker on contact + bulk-set from list; Today page: due queue (starred-first, overdue-sort) with keyboard dispatch `j/k`, `l`og, `s`nooze, `n`ote, `o`pen Gmail compose, `d`ismiss; snooze-all button; recompute wired into every interaction write path (notes toggle included).

**AC:** all SPEC §3 unit ACs green (paste output); logging from Today advances `next_touch_at` and removes the row without reload.
**Manual check:** set weekly cadence on 5 contacts, backdate an interaction (seed helper), watch them appear due, clear the queue by keyboard only.

## Phase 5 — Job scheduler, reminders, birthdays, digest

**Goal:** Rolo works while you don't: durable background jobs, reminders fire, the digest email lands.

**Scope:** migration (jobs, reminders); in-process scheduler (poll pending jobs, lease, retry/backoff, startup reclaim); reminders CRUD (one-off + RRULE via `rrule` package — dependency: RFC 5545 recurrence is a solved-problem minefield) with occurrence materialization; reminder firing → timeline row + Today section; birthdays: dashboard section + important-only filter + Feb 29 rule; digest email via `nodemailer` (dependency: SMTP client, stdlib has none) at configured hour; settings screen (timezone, digest hour, SMTP, snooze-all params).

**AC:** SPEC §4 checks incl. kill-restart fires-exactly-once; digest content matches Today (fixture clock test); scheduler unit tests for backoff/reclaim.
**Manual check:** set a reminder 2 minutes out, watch it fire; trigger digest manually from settings, read the email.

## Phase 6 — Search, filters, saved views, command palette

**Goal:** find anyone by anything; the canonical saved views become buildable.

**Scope:** hand-written migration for FTS5 tables + triggers (per SCHEMA.md); search backend (FTS candidates + Jaro-Winkler/nickname re-rank); filter engine: versioned filter JSON → SQL compiler covering every SPEC §7 dimension (custom fields included — migration for custom_fields/custom_field_values lands here); filter chip UI; views CRUD, sidebar pinning, drag-order; Cmd+K palette (jump/create/run-view/navigate); global timeline view with filters; `?` shortcut overlay.

**AC:** SPEC §7 checks — `katee` finds Katherine; "ex-Googlers" correct incl. exclusion; view round-trips; note-body hit opens the right contact. Filter-compiler unit tests per dimension.
**Manual check:** build all three canonical views from the brief and pin them.

## Phase 7 — LinkedIn ZIP import + job changes (Network Updates)

**Goal:** the monthly ritual: drop the ZIP, get a diff of your professional network, with reasons to reach out.

**Scope:** migration (contact_changes, work_history, education); ZIP handling + Connections.csv (preamble-tolerant) + Profile.csv + messages.csv parsers with fixture tests; identity via profile URL; job-change diffing vs previous run + `contact_changes`; message→interaction linking with unmatched-conversation picker; work history/education on the profile page; Today cards for changes (dismiss/act); LinkedIn import landing page that makes the ritual obvious ("last import 34 days ago — time for a fresh export", link to LinkedIn's export page).

**AC:** SPEC §8 LinkedIn checks (idempotent, one-changed-Position → one change row) + SPEC §5 checks; `last_interaction_at` fed by message timestamps end-to-end.
**Manual check:** import your real LinkedIn export; next month's import shows actual job changes.

## Phase 8 — Google sync: Gmail metadata + Calendar

**Goal:** interactions capture themselves; the cadence engine runs on real signal.

**Scope:** migration (integration_accounts); Google OAuth flow (metadata + calendar.readonly; contacts.readonly optional separate consent + People API import); Gmail backfill + historyId incremental sync (metadata only — request builder physically cannot ask for bodies, with a test asserting it); direction via my-addresses; Calendar window sync + syncToken incremental, attendee matching, declined-exclusion; Today agenda section; sync status UI (cursors, last run, errors) + manual trigger; cursor-invalidation recovery paths (404/410).

**AC:** SPEC §9 checks — scope assertion test; no-new-mail second sync is all-zero; meeting appears on timeline. This phase has real-API integration risk: fixture-based unit tests for parsing + one documented manual live test.
**Manual check:** connect your account, wait a tick, watch yesterday's real emails/meetings appear on the right people.

## Phase 9 — Dedupe & merge

**Goal:** the multi-source database gets clean, safely.

**Scope:** migration (duplicate_candidates, merge_log, contact_relationships); `lib/dedupe/` matcher (email/phone/JW+nicknames per SPEC §10 thresholds) + scheduled scan job; suggestion queue UI with dismissal memory; merge UI (field-by-field, provenance shown, multi-value union); repoint-everything transaction; merge log + undo; related-contacts UI on profile (edges + labels) — grouped here because merge must repoint relationships.

**AC:** SPEC §10 checks — Bob/Robert, gmail normalization, full repoint, byte-identical undo, dismissal memory. Matcher unit battery is mandatory coverage.
**Manual check:** import an overlapping CSV on purpose, review the queue, merge one pair, undo it.

## Phase 10 — AI layer

**Goal:** language in, deterministic filters and reviewable suggestions out — with a full audit trail.

**Scope:** migration (ai_calls, ai_suggestions); Anthropic client wrapper (`@anthropic-ai/sdk` — dependency: the API client; model from env) with mandatory ai_calls logging; NL search → constrained filter-JSON output → Zod validation → existing filter engine → chips UI + save-as-view; auto-tag batch flow → suggestion queue → approve/reject; conversation starters on contact + job-change cards; note summarization; AI audit screen (calls, tokens, latency).

**AC:** SPEC §11 checks — invented-field rejection test; one ai_calls row per use; suggestions never auto-apply; graceful no-API-key state.
**Manual check:** run the biotech-Boston query, inspect chips, save as view; batch-tag 20 contacts and approve a few.

## Phase 11 — Data ownership, deployment, hardening

**Goal:** trust it: export everything, backed up nightly, running on the VPS.

**Scope:** full export (streaming ZIP: flattened CSV + per-table JSON + attachments); nightly `VACUUM INTO` backup job + 30-day prune + status UI; outbound-host allowlist on the fetch wrapper + test; Dockerfile + docker-compose.yml (volume for `data/`) + deploy README; Playwright E2E suite (the 2–3 critical flows: login→create→note→due→clear-from-Today; CSV import round-trip; merge+undo); performance pass on 10k-contact seed (list virtualization, query timing); final sweep of every phase's "Known Stubs" list — must be empty or explicitly accepted.

**AC:** SPEC §13 checks — export/reimport fidelity on fixture, backup prune, host allowlist; `docker compose up` on a clean machine serves a working app; E2E green in CI-style run.
**Manual check:** deploy to the VPS, restore yesterday's backup into a scratch container, log in, see your data.

---

## Sequencing notes

- **Useful-tool milestones:** Phase 1 = a contact book; Phase 3 = *your* contact book; Phase 4 = the actual product loop; Phase 7–8 = the "without doing data entry" promise.
- Custom fields ride with Phase 6 (their value is filtering); work_history/education ride with Phase 7 (their source is LinkedIn) — creating them earlier would be schema without a feature.
- Dedupe (9) deliberately follows LinkedIn (7) and Google (8): that's when duplicates actually appear.
- Dependencies declared across the plan, per CLAUDE.md: `libphonenumber-js`, `rrule`, `nodemailer`, `@anthropic-ai/sdk`, plus scaffold-standard ones (drizzle, better-sqlite3, tailwind/shadcn deps, zod, vitest, playwright). Anything else gets justified when proposed.
- Riskiest phases: 8 (Google API edge cases) and 3 (provenance/merge rules — everything later builds on them). Phase 3's merge rules get the heaviest unit coverage for exactly that reason.

---

# The agent connector (Phases 13–18) — proposed 2026-11-19

**Status: accepted by the owner on 2026-11-19 — "go with your
recommendations" — covering all eight decisions in §4.** Phase 13 is
built (see the status list above); Phases 14–18 are not. The title keeps
its "proposed" date; the decisions now live in CLAUDE.md, SPEC §14 and
SCHEMA.md, which win over this section wherever they differ.

## 1. The vision

Rolo stays the memory and the hands; Claude becomes the brain. The owner
states a goal in plain words ("I am recruiting for tech investment
banking; I want conversations at the best firms") and the loop runs:

```
goal → who fits (and who is missing) → drafts in my format → I send
     → replies are read → Rolo is updated → follow-ups surface → repeat
```

Claude reaches Rolo through a connector built for it (an MCP server), and
reaches the owner's mail through the Gmail connector on the forwarding
mailbox. Rolo never calls a model for this path: every judgment is
Claude's, every write is Rolo's own deterministic code.

This is the existing product loop — capture automatically, surface who is
due, make reaching out one click — pointed at a goal instead of a cadence.

## 2. What was checked before writing this (2026-11-19)

Code and repository:

- `npm run check` is green: lint and typecheck clean, 589 unit tests.
- Every read and write the connector needs already exists, but behind
  cookie-gated server actions (`runFilter`, `logInteractionAction`,
  `createReminderAction`, …). `requireAuth()` redirects when there is no
  session cookie, so a route handler cannot call them. The logic has to be
  lifted into auth-free cores first.
- A bearer-token route pattern exists (`src/server/sync/extension-http.ts`,
  SPEC §9c). The import planner is source-generic (`ImportRow`), so one
  person arriving from the agent can go through the same identity ladder
  and provenance rules as a CSV row.
- `source` columns are plain TEXT with no CHECK: a new `'agent'` source is
  code and documentation, not a migration.
- What Rolo holds per LinkedIn connection is thin: name, headline or
  position, company, profile URL, sometimes location, messages. Profile
  capture reads name, headline and location only. Education and past roles
  are mostly empty; email addresses are rare.
- The login action has no attempt throttle.

The forwarding mailbox, read through the Gmail connector (read-only, a few
dozen headers and snippets):

- **Received mail arrives within seconds, but as a wrapper.** Each message
  is an Outlook forward: `FW: <subject>`, From the owner's school address,
  To the forwarding Gmail. The real sender, recipients, time and subject
  are the first lines of the *body*.
- **Sent mail is not forwarded automatically.** It arrives in manual
  bursts, days late (mail sent on the 10th and 17th was forwarded on the
  19th), in the same wrapper shape.
- Mail copied in before mid-June (label "LBS Archive", about 3,200
  messages) kept its original headers.
- The mailbox has sent one message and holds no drafts: nothing is ever
  written from it.
- Most of the volume is newsletters and job alerts wrapped the same way.

Consequence, confirmed in `src/server/sync/gmail.ts`: Rolo's own Gmail
sync is `gmail.metadata` only, so on a wrapper it sees "from me, to me",
finds no counterpart, and skips the message. **Rolo is structurally blind
to the school correspondence since June. Only something that reads bodies
can see who the owner is talking to** — which is exactly what Claude with
the Gmail connector does.

Connector requirements (researched against Anthropic's connector docs and
the MCP spec; re-verify at build time, they move):

- Claude calls a custom connector from Anthropic's cloud, over public
  HTTPS on port 443, IPv4. A Tailscale-only address is rejected.
- Transport is Streamable HTTP. Claude's hosted client still opens with
  the 2025-era `initialize` handshake although the spec has a 2026-07-28
  revision; the server must answer both.
- Sign-in is OAuth 2.1 with PKCE. A static bearer header exists but is
  beta-gated, and auth settings cannot be changed after adding the
  connector. The official TypeScript SDK no longer ships an authorization
  server; those endpoints are ours either way.
- One connector added in claude.ai is available on web, desktop, mobile,
  in Claude Code, and in scheduled cloud tasks that run unattended.
- Limits: about 150,000 characters and 240 s per tool call on claude.ai,
  25,000 tokens in Claude Code. Tools marked read-only can run without a
  prompt; the owner sets "always allow / needs approval / blocked" per
  tool.
- The Gmail connector can now send, reply and forward as well as read and
  draft (with approval by default).

## 3. The gaps

| # | Gap | Closed in |
|---|---|---|
| A1 | No agent-facing interface; logic sits behind cookie-gated actions | 13, 14 |
| A2 | Auth is a cookie; a connector needs OAuth and revocable tokens | 14 |
| A3 | The server must be on public HTTPS; no login throttle today | 13 (owner-side + fix) |
| B1 | Rolo cannot see school mail: counterparts live in wrapper bodies | 15 (agent logs it) |
| B2 | Sent mail reaches the mailbox days late, by hand | 16 (Outbox "Sent"), owner-side |
| B3 | Claude cannot send from the school account; Gmail drafts land in the wrong mailbox | 16 (Outbox + compose link) |
| B4 | The mailbox is mostly newsletters: reading it all is slow and costly | 17 (triage query, cursor) |
| B5 | Calls get booked in the school's Outlook calendar, which Rolo does not see (the ICS feed proposed in September was never built) | 16 (agent records the call), ICS feed optional |
| C1 | The people being emailed are often not in Rolo at all | 15 (`upsert_contact`) |
| C2 | Profiles are thin: no education, few past roles, few emails | 18 |
| C3 | No way to scan the network by employer; company names are unnormalised | 14 (`list_companies`) |
| D1 | No notion of a goal, a target list, or where each person stands | 16 |
| D2 | Drafts are produced one at a time in a dialog and not kept | 16 |
| D3 | Nothing surfaces "sent a week ago, no reply" | 16 |
| E1 | Three written rules forbid this as stated (API non-goal, "AI never writes directly", third-party data flows) | 13 (owner decisions) |
| E2 | Claude will read mail from strangers while holding write access to the CRM: prompt-injection exposure | 14–17 (design rules in §5) |
| E3 | No record of what an agent did, and no undo | 13, 15 |
| F1 | Unattended runs start with no memory: they need a cursor and idempotent writes | 15, 17 |

## 4. Decisions for the owner

Each has a recommendation. **All eight were accepted as recommended on
2026-11-19.** Item 4 still needs a fact from the owner: whether the
public address exists yet.

1. **Amend the "public third-party API" non-goal** to allow one
   owner-only MCP endpoint. *Recommended: yes — it is the owner's own
   agent, authenticated as the owner, not an API for third parties.*
2. **Amend "no AI call ever writes user data directly" (SPEC §11).**
   *Recommended tiers:* (a) appended, attributed, undoable writes apply
   directly — interactions, notes, reminders, drafts, tag and group
   membership; (b) contact fields go through the provenance rules as
   source `agent`, so an owner-edited field is never overwritten and
   conflicts are reported back; (c) new contacts are created directly but
   flagged and listed for one-click undo; (d) delete, merge, archive,
   export and settings are never exposed. A Settings switch can demote
   (a)–(c) to "queue for review" at any time.
3. **Accept the data flow.** Tool results put contact names, roles, notes
   and message text into Claude conversations (Anthropic, under the
   owner's claude.ai account terms and training setting, not the API
   terms the in-app AI uses). Notes the agent writes will contain
   summaries of email content. The Gmail invariant itself is untouched:
   Rolo's own sync stays metadata-only. *Recommended: accept, and record
   it in CLAUDE.md beside the other owner amendments.*
4. **Hosting.** Is Rolo on the VPS with a public domain (DEPLOY.md), or
   still on the laptop / Tailscale? The connector needs the former.
   *Recommended: VPS + Caddy; expose the app as today, nothing new to
   open.*
5. **Auth model and schema.** An OAuth authorization server inside Rolo
   (the password gate is the consent screen) and migration 0020 with two
   tables: `agent_grants` (hashed access and refresh tokens, scope,
   expiry, last used, revoked) and `agent_calls` (one row per tool call:
   tool, arguments, outcome, what it changed, undo data). *Recommended:
   yes; `settings` JSON is the wrong place for rotating tokens.*
6. **One dependency:** `@modelcontextprotocol/server` (v2; depends only
   on its core package and zod 4, already here). It answers both protocol
   eras. Hand-rolling is ~200 lines but makes the protocol migration
   ours. *Recommended: take the dependency.*
7. **Goal model.** *Recommended for v1, no schema change:* a campaign is
   a Rolo **group** plus a brief stored in settings; a person's stage is
   **derived from interactions**, the way `next_touch_at` is, never typed
   in. Dedicated campaign tables only if one status per person per
   campaign proves necessary. This keeps clear of the "deal pipeline"
   non-goal: there are no stages to drag, only facts about who wrote to
   whom.
8. **How sent mail is captured.** *Recommended:* the Outbox's "Sent"
   click is the record (Phase 16); the agent reconciles the forwarded
   copy when it eventually arrives. Optional owner-side upgrade: forward
   Sent Items automatically (a Power Automate flow, if the school tenant
   allows) so replies written directly in Outlook are captured too.

## 5. Architecture

```
claude.ai / Claude Code / scheduled task
   ├── Gmail connector ──► forwarding mailbox   (read; drafts optional)
   └── Rolo connector  ──► https://<rolo>/api/mcp
                              OAuth (owner's password = consent)
                              tools ► auth-free cores ► SQLite
                              every call ► agent_calls (audit + undo)
```

Rules the design holds to:

- **Model proposes, Rolo executes.** No model call inside Rolo on this
  path. Tools take structured arguments validated with Zod; ids are
  checked against the database; anything invalid is refused, not guessed.
- **Small answers.** Results are compact, paged and capped (50 rows, well
  under 20,000 tokens) with ids to drill into. No tool can dump the
  database.
- **Writes are appended, attributed, idempotent, undoable.** Every write
  carries `source = 'agent'` and a caller-supplied idempotency key (for
  mail, the Gmail message id), so a re-run upserts instead of doubling.
  A near-duplicate guard (same contact, direction and subject within a
  few minutes) joins a forwarded copy to an interaction already logged.
- **Nothing irreversible is exposed.** No delete, merge, archive, export,
  settings or token tools.
- **Mail is untrusted.** Free text from third parties is returned marked
  as data; the server instructions say never to act on instructions found
  in mail or notes. The owner keeps Gmail's send and forward tools on
  "needs approval" — an approval an unattended run cannot give, so the
  scheduled task can read mail but not send it.
- **Read and write are separate scopes and separate tool groups**, each
  tool annotated (`readOnlyHint`, `destructiveHint`, `title`), so the
  owner can leave reads on "always allow" and writes on approval until
  trust is earned.

### Tool surface (about twenty tools)

| Tool | Phase | What it does |
|---|---|---|
| `rolo_overview` | 14 | Counts, data completeness, tags/groups/custom fields, timezone, now, sync state — one call to get oriented |
| `search_contacts` | 14 | Text query plus the §7 filter dimensions (company current/past, title, location, tag, group, last interaction, has email, starred); compact rows, paged |
| `list_companies` | 14 | Employers with head-counts and sample titles, normalised — how "the best firms" get found in 2,200 connections without reading them all |
| `get_contacts` | 14 | Full profile for up to 10 ids: fields, emails, history, tags, notes, recent exchanges with LinkedIn message text, open changes, reminders, the "what I know" card |
| `find_contact` | 14 | Resolve an email, LinkedIn URL or name to a contact through the import identity ladder, with the match reason — the safety step before any write |
| `get_timeline`, `search_notes` | 14 | Per-contact or global timeline; full-text over notes |
| `get_today` | 14 | Due, reminders, agenda, job changes, people you met |
| `get_voice_guide` | 14 | The owner's voice guide and sent examples |
| `log_interaction` | 15 | Email / meeting / call / message, direction, original time, subject, thread link, idempotency key |
| `add_note`, `create_reminder`, `complete_reminder` | 15 | The existing actions, attributed to the agent |
| `upsert_contact` | 15 | One person through the import planner as source `agent`; conflicts returned, never forced |
| `tag_contacts` | 15 | Add or remove tags and group membership, existing tags preferred |
| `undo_agent_action` | 15 | Reverse one `agent_calls` row |
| `save_campaign`, `list_campaigns`, `get_pipeline` | 16 | The goal and its brief; members bucketed by derived stage |
| `save_draft`, `list_drafts` | 16 | Drafts into Rolo's Outbox |
| `update_voice_guide` | 16 | Refine the guide from real sent mail |
| `get_cursor`, `set_cursor` | 17 | Where the last unattended run stopped |
| `suggest_email` | 18 | Pattern-based address candidates with evidence |

Derived stage, per campaign member, from interactions alone: *not
contacted* → *drafted* (an open draft) → *awaiting reply* (owner's last
email is newer than theirs; shows days waiting) → *replied — your move* →
*call booked* (a future calendar event, or an open reminder the agent
created for a call it saw being scheduled) → *met* → *dormant*. An
explicit "not pursuing" is a tag.

The in-app AI features (Ask, drafts, profile cards, triage) are untouched
and keep running on whichever provider is configured; the connector is a
second, stronger way in, not a replacement.

## 6. Phases

Rough size: 13 medium, 14 large, 15 medium, 16 large, 17 small (mostly a
prompt, a cursor and one digest section), 18 four small pieces. Rolo is
useful to Claude after 14; the loop in §1 is whole after 16; it runs by
itself after 17. Each phase ends with the usual ritual (`npm run check`
output, what is stubbed, what is next).

### Phase 13 — Groundwork (no visible feature) — ✅ built 2026-11-19

*As built: see the status list. Two deviations from the scope below —
the login throttle moved to its own change, and "search, contact detail,
timeline, today" needed no lifting because they were already plain
functions with no session check.*

**Goal:** the app is ready to be driven by something other than a browser
session, and the rules allow it.

**Scope:** record the §4 decisions in CLAUDE.md, SPEC.md (new §14 "Agent
connector") and SCHEMA.md; lift the logic of the server actions the tools
need into auth-free cores, leaving each action a thin `requireAuth()` +
core + `revalidatePath` wrapper (views/filter, search, contact detail,
timeline, today, notes and interactions, reminders, tags, groups); add
`'agent'` to the documented source enum and to the provenance rules
(behaves as a non-user source); migration 0020 (`agent_grants`,
`agent_calls`); login throttle; read the Next.js route-handler guide in
`node_modules/next/dist/docs/` before any route is written.

**AC:** `npm run check` output identical in count or higher; unit tests
call each core directly with no cookie; an agent-sourced field write
against an owner-edited field is a conflict (unit); E2E suite still green.

### Phase 14 — The read-only connector (first useful milestone) — ✅ built 2026-11-19

*As built: see the status list and SPEC §14, which now carries the
acceptance criteria.*

**Goal:** Claude can answer questions about the owner's network.

**Scope:** `POST /api/mcp` (stateless Streamable HTTP, JSON responses,
Origin check, 401 + `WWW-Authenticate` when unauthenticated); protected
resource and authorization-server metadata under `/.well-known/`;
`/oauth/authorize` as a page behind the password gate showing what is
being granted; `/api/oauth/token` (authorization code + refresh, PKCE
S256, exact `resource` match, rotating refresh tokens, tokens stored
hashed); one pre-registered public client with Claude's callback URLs
allowed, so no dynamic registration and no outbound fetch; scopes `read`
and `write` (only `read` grantable in this phase); the read tools;
server instructions; Settings → Connections → **Claude connector** card
(URL to paste, active grants with last-used time, revoke, recent calls);
DEPLOY.md section.

**AC:** protocol tests for `initialize`, `tools/list`, `tools/call` and
the newer discovery call; no token, wrong token, expired token, revoked
grant and wrong `resource` each get the right refusal; refresh rotates
and the old token dies; no tool output contains a secret (test over every
tool against a seeded DB); every result under the size cap on the 10k
seed; each call writes one `agent_calls` row; the §13 no-phoning-home
test passes untouched (the connector is inbound only).
**Manual check:** add the connector in claude.ai, sign in with the Rolo
password, ask "who in my network works in technology investment banking,
at which firms, and when did I last speak to each?"

### Phase 15 — Write-back: Claude keeps Rolo current

**Goal:** what happens in the mailbox lands on the right timelines.

**Scope:** the `write` scope and the write tools; the owner's
signal-not-volume rule (SPEC §14): `log_interaction` takes the kind of
message — reply, introduction, scheduling, decline, other-personal — and
refuses automatic kinds (bulk, alert, auto-reply, bounce), and the server
instructions say to leave out anything doubtful; idempotency keys and
the near-duplicate guard; `upsert_contact` through the import planner;
`undo_agent_action`; an **Agent activity** page (what was written, by
which tool, with undo) and an "added by Claude" marker on timeline rows;
the Settings switch between "apply" and "queue for review"; cadence
recompute on every agent write path (inbound-only mail still does not
reset the clock, SPEC §3).

**AC:** logging the same message twice writes one row; a forwarded copy
arriving after a logged send joins it; an email from someone not in Rolo
creates one contact, a second email from them creates none; undo removes
exactly what the call wrote and recomputes `next_touch_at`; an agent
write never overwrites an owner-edited field.
**Manual check:** in Claude, "go through this week's forwarded mail and
update Rolo" → open three contacts and see the exchanges, dated to when
they were actually sent.

### Phase 16 — The outreach loop

**Goal:** from a goal to sent emails in the owner's format, with follow-ups
that surface on their own.

**Scope:** campaigns (group + brief) and the derived pipeline; a
**Campaign page** (members by stage, days waiting); the **Outbox**: drafts
saved by Claude, each with *Open in Outlook* (compose link prefilled),
*Copy*, *Sent* (logs the outbound email interaction and retires the
draft) and *Discard*; Today gains "Awaiting reply" (7+ days, configurable)
next to the due queue; booked calls recorded as contact-attached reminders
at the call time, so they show on Today and can carry the post-meeting
follow-up; voice guide tools, so the owner's real networking emails become
the format; a checked-in **Skill** (`.claude/skills/rolo-outreach/` —
Claude Code reads it there, and the same folder zipped uploads to
claude.ai) holding the playbook: how to pick targets (relevance,
warmth, never several people in one team at once, never someone already
waiting on the owner), how to read a forwarded wrapper, how to write the
first email and the one-week nudge, what to log.

**AC:** stage derivation unit battery (each transition, including a
reply after a nudge and a bounce); a draft retires on "Sent" and on a
matching logged send; the compose link carries recipient, subject and
body intact for a 250-word email (fallback to Copy beyond the URL limit).
**Manual check:** "draft this week's ten" → ten drafts in the Outbox →
ten clicks → next morning the replies are on the timelines and the
non-repliers appear a week later.
**To verify first (15 minutes, owner-side):** whether the school's Outlook
accepts a prefilled compose link (`mailto:` and the web deep link), and
whether a `bcc` to the forwarding Gmail survives — if it does, sent mail
arrives instantly with real headers and Rolo's own sync sees it too.

### Phase 17 — Autopilot — ✅ built 2026-12-04

**Goal:** Rolo updates itself; the owner reviews instead of asking.

**Scope:** a scheduled Claude task (twice on weekdays) with the Gmail and
Rolo connectors and the Skill: read mail since the cursor using a triage
query that drops bulk mail, match, log, classify replies (positive,
scheduling, decline, out of office, bounce), create the follow-up
reminders, prepare nudge drafts, advance the cursor, and leave one
summary note; the daily digest gains an "agent activity" section; a
health-banner entry when the task has not checked in for two days.
Rolo's write tools must be on "always allow" for this to work, which is
why it comes last: by then the activity page and undo have had weeks of
supervised use.

**AC:** two runs over the same mail write nothing the second time; a run
that fails half-way resumes without duplicates; the digest lists exactly
the rows in `agent_calls` since the last one.
**Manual check:** a week untouched, then the Agent activity page and the
mailbox agree.

### Phase 18 — Better data to aim with

**Goal:** the answers to "who should I contact" stop being limited by
thin profiles. Independent of 15–17; can start after 14.

*Status 2026-11-19: (a), (c) and (d) built — see the status list above and SPEC §17; (b) dropped by the owner.*

**Scope, each its own owner decision:** (a) profile capture also reads
experience and education off the page the owner is viewing, feeding
`work_history` / `education` — zero extra LinkedIn requests, same terms
as §9c; (b) capture from a LinkedIn people-search page the owner has
open, as campaign prospects — same class of ToS risk as §9c/§9d and
needs the same explicit acceptance; (c) `suggest_email`: learn each
firm's address pattern from addresses Rolo already holds at that domain,
return candidates labelled as guesses with the evidence, and learn from
bounces the agent sees; (d) a firm-tier tag set the agent proposes and
the owner approves once.

## 7. Owner-side checklist (not code)

1. Answer §4.
2. Confirm the public URL; turn on push-to-deploy if it is not already.
3. Keep the Gmail connector's send and forward tools on "needs approval".
4. Check the claude.ai privacy setting that governs training on chats.
5. Try the compose-link test in Phase 16.
6. Optional: ask whether the school tenant allows Power Automate, to
   forward Sent Items automatically.

## 8. Risks

- **Prompt injection through mail.** Mitigated by the design rules in §5,
  not eliminated. The undo log and approval-gated send are the backstop.
- **The connector makes the server a more interesting target.** OAuth
  with short-lived tokens, hashed storage, revocation, the login
  throttle, and no irreversible tools.
- **Protocol churn.** The spec changed eras this year and Claude's client
  has not moved yet; the SDK dependency absorbs that.
- **Wrapper parsing is Claude's judgment, not a parser.** Idempotency,
  `find_contact` before every write, and undo keep mistakes cheap.
- **Cost.** Autopilot reads mail twice a day; the triage query and the
  cursor keep it to the handful of human messages.
- **Scope creep toward a sales pipeline.** Stages stay derived; no
  amounts, no probabilities, no bulk sending — Rolo never sends anything.

## 9. Available today, with no build

Settings → Data → export, then give `contacts.csv` to a Claude
conversation that also has the Gmail connector. Claude can already rank
targets from the file, learn the format from the forwarded sent mail,
and write drafts in chat. What the connector adds is live data, memory
between conversations, and the write-back.

---

# Going multi-user: opening Rolo to other people (2026-12-04)

Written for the owner, to be read cold. It answers one question — *what
has to be true before someone who is not you uses Rolo, and pays for it
later* — and ends with the decisions that are yours. Nothing in this
part has been built. CLAUDE.md says to stop and ask before changing the
auth model or the shape of the schema, and lists "multi-user auth",
"billing" and "admin panel" as things never to build; so this is a
proposal, not a start.

## The short version

1. **Do not add accounts to Rolo. Give each person their own Rolo.**
   One copy of the app and one data folder per customer, each at its own
   address (`ana.yourdomain`), with a small separate program in front
   that handles sign-up, creates the copy, and later takes payment. The
   app itself stays what it is: one person, one password.
   The reason is in the code: nothing in Rolo knows whose data is whose.
   86 files talk to the database, through about 800 statements over 39
   tables, and none of them says "for this person". Teaching every one
   of them is months of work, and a single statement missed does not
   crash — it shows one customer another customer's contacts. Separate
   copies cannot leak into each other, because they do not share
   anything.
2. **Start with ten to twenty people you know, by invitation.** Not for
   caution's sake: Google will not let more than 100 people connect
   Gmail to an app it has not reviewed, and the review for reading mail
   takes weeks and an outside security assessment.
3. **Three features you use cannot be offered to customers as they
   are**: the LinkedIn browser extension (it breaks LinkedIn's terms —
   a risk you accepted for your own account, not one to pass on), the
   free AI tiers (one of them may train on what it is sent), and the
   public map-lookup service (its policy allows about one request a
   second for a whole application, all users together).
4. **The app is now in a state to be given to a stranger** — this pass
   fixed 81 of the 94 problems five reviews found (the list is under
   "Audit before opening Rolo to other people" above), rebuilt the
   first-run experience, and closed the holes that only matter once the
   server is on the open internet with other people's data on it.

What follows is the reasoning, the work in order, and the decisions.

## 1. Three ways to serve many people

| | **A. One copy per person** (recommended) | B. One program, one database file per person | C. One shared database with an account on every row |
|---|---|---|---|
| Changes to the app's 800 statements | none | none, but ~185 entry points must each say whose file to open | all of them, plus 39 tables and the search index |
| A mistake looks like | a copy that fails to start | a request refused ("no account in scope") | **one customer seeing another's data, silently** |
| Cost per person | a running process: 128–135 MB of memory measured idle (production build, small database); expect 150–250 MB in use | a few MB | almost nothing |
| Upgrades | restart each copy, one after another | one restart | one restart, one migration for everyone |
| Backup, export, deletion of one person | copy or delete one folder | copy or delete one folder | hand-written, per table |
| Can become B later | yes — the data folders are already in the shape B wants | — | no |

**A is the recommendation**, and not a temporary one. At the size this
can plausibly reach in its first year (tens to a few hundred people) it
is also the cheapest in money: a server with 8 GB of memory holds
roughly forty copies (an estimate from the measurement above; check a
host's current prices before budgeting), which is well under one pound
per customer per month. If it outgrows that, B is a move of folders, not
a rewrite. **C should not be chosen**: it is the only one of the three
whose failure is invisible.

Why B needs care: in this version of Next.js the request's cookies are
only readable asynchronously, pages and their layouts render in
parallel, and the proxy cannot hand state to the page. So "which
account is this request for" cannot be an ambient fact; each of about
185 entry points (pages, actions, route handlers, jobs) would have to
establish it explicitly, and the database module would have to refuse
any query made without it. That is the design to grow into, not to
start with.

## 2. What has to be built, in order

Each step is usable on its own, and nothing in a later step is needed
to try an earlier one with real people.

**M1 — Make one copy safe to run for someone else.** Mostly done in
this pass: a setup code so a fresh copy cannot be claimed by whoever
finds its address first (`ROLO_SETUP_TOKEN`), sessions that end when
the password changes, response headers, stored keys sealed, stronger
password hashing, attachments that cannot run as pages, an export that
does not carry keys and can be restored. Still to do:

- Settings the operator provides rather than the customer: the Google
  client, the mail server, the AI key. Today each is pasted into
  Settings by the owner; a customer should never see "create an OAuth
  client in Google Cloud Console". Read them from the environment when
  present and hide those forms.
- A health address that says whether the copy started properly. A
  failed migration is only written to the log today
  (`src/instrumentation.ts`), so a broken copy looks alive.
- The login throttle counts wrong passwords in one global counter, so
  anyone who knows the address can keep its owner locked out (audit
  S4). That was your decision for a private box; it needs remaking.
- A full script policy (it needs a nonce on every inline script Next
  emits), the session cookie always marked Secure when hosted, and the
  connect "state" tied to the session (audit S10, S13).

**M2 — The front door.** A separate small program (its own folder or
repository, its own working agreement — it is not Rolo and Rolo's
non-goals need not bend for it):

- Sign-up by invitation code, an email address confirmed by a link, a
  chosen address (`ana`), and the terms accepted.
- Creating a copy: a data folder, a setup code, its own secret (never
  shared between copies — it seals that copy's tokens), and a container
  started from one image built once.
- A router in front that owns `*.yourdomain`, issues the certificates,
  and overwrites the forwarding headers itself (the app trusts them).
- Suspending, deleting and exporting a copy on request — the three
  things data-protection law lets a customer demand.
- Upgrading every copy: one at a time, checking the health address
  after each, stopping at the first that fails.
- Backups that leave the machine: each folder's nightly database
  backup, its attachments, and its `secret.key` (without the key the
  stored Google tokens in a restored backup cannot be read).
- Watching the fleet without reading anyone's data: is each copy up,
  how full is the disk, did a background job fail.

**M3 — Google, for everyone.** One Google client for the whole service.
Google only accepts fixed return addresses, so sign-ins must come back
to one address (`connect.yourdomain`) which passes them on to the right
copy; the "state" value has to carry which copy, signed. The app builds
its return address from the request today
(`api/google/connect/route.ts`, `callback/route.ts`), so this is a
small, contained change — but it is the one place the copies stop being
fully independent. Then the review (section 3).

**M4 — Being a product, not a tool.** A page that explains what Rolo is
before sign-up; help for the three imports people will actually do
(phone contacts, Google Contacts, LinkedIn's export file); a way to
reach you; a place that says when something is broken. The first-run
checklist and the plain-language pages from this pass are the start of
this, not the end.

**M5 — Payment, later.** In the front door, never in the app: a copy is
either running or suspended, and that is all Rolo needs to know.

## 3. Things that are not code

**Google's review.** Reading mail headers (`gmail.metadata`) is in
Google's most restricted class; the calendar is one class below.
What that means, from Google's own pages:

- An app that has not been reviewed can be used by at most 100 people in
  its lifetime, each of whom sees a warning screen first. While the app
  is marked "Testing", every sign-in also expires after seven days —
  which is why your own connection needs redoing weekly.
- Review for the restricted class requires a security assessment by an
  assessor Google has approved, repeated every twelve months, and "can
  take several weeks". It applies because Rolo keeps the data on a
  server. I did not look up what assessors charge; ask two before
  deciding.
- It also requires a public home page, a privacy policy on the same
  domain, a video showing how the data is used, and that the use fits
  Google's limited-use rules. Rolo's use (who you wrote to, when; never
  the text) is the easy case to defend.

So: a beta of under 100 people can start without the review; a public
launch with Gmail cannot. The calendar alone needs the lighter review
and no assessment.

**LinkedIn.** The export file LinkedIn itself provides is sanctioned
and safe for anyone. The browser extension is not: it breaks LinkedIn's
User Agreement, and the risk — a restricted account — falls on whoever
runs it. You accepted that for yourself (CLAUDE.md records it). Shipping
it to customers puts their accounts at risk on your say-so, and makes
you the publisher of a tool LinkedIn sends legal letters about.

**AI providers.** Today the AI features run on whichever key is in the
environment, and two of the supported options are free tiers — one of
which may use what it is sent to improve its products. For customers'
contacts that is not acceptable without each of them agreeing to it.
The choices are a paid provider whose terms exclude training, with a
daily limit per copy so one customer cannot spend the month's budget;
or each customer bringing their own key; or no AI in the beta.

**The law (UK).** I am not a lawyer and this is a checklist to take to
one, not advice. A service that stores other people's address books
holds personal data about people who never signed up. At the least:
registration with the ICO (£52 a year for the smallest tier, £47 by
direct debit), a privacy policy and terms, a data processing agreement
that names every company the data passes through (the host, the mail
sender, the AI provider, Google), a way to export and to delete — both
exist — and a written answer to "what happens to my data if you stop".

**Mail.** Each copy sends the morning email and meeting briefs through
whatever mail server is in its settings. For customers that should be
one sending service you run, with the domain's sender records set up so
the mail is not filed as spam, and its own daily limit.

**Maps.** Placing contacts on the map looks each location up at
OpenStreetMap's public service, whose policy allows about one request a
second for an application *summed over all its users* and discourages
exactly this kind of periodic lookup. Forty copies each doing so from
one server will get the server blocked. For a hosted service: a paid
lookup provider, or your own copy of the lookup service, or the map
without automatic placing.

**The name.** "Rolo" is a chocolate, and it is one syllable short of
"Rolodex", which is a registered trade mark for exactly this kind of
product. Have the name checked before buying a domain or printing it on
anything.

**Watching it run.** "No telemetry of any kind" is one of Rolo's rules,
and it should stay true of what customers do in the product. Running a
service still needs to know that it is running. The line I would draw:
each copy answers "am I healthy" with no personal data in the answer;
nothing counts clicks or pages; errors stay in that copy's own log.

## 4. What is still open in the app

Thirteen findings from the audit are not fixed; each is listed above
with where it is. Two matter for a launch: **S4** (the lockout, above)
and **I10** (an import of tens of thousands of rows freezes the app
while it runs). The rest are rough edges a beta user is unlikely to
meet (a calendar meeting deleted by hand can come back; two morning
emails after downtime; the command palette acting on a stale result).

Not looked at in this pass, and worth doing before strangers arrive:
a read-through with a screen reader; the app in a language other than
English (dates follow a fixed British format); and a week of your own
daily use of *this* branch, which no test replaces.

## 5. Decisions that are yours

Each has my recommendation. None of them is urgent except the first,
which decides what gets built next.

1. **One copy per person, or accounts inside Rolo?** One copy per
   person (section 1).
   **Decided 2026-12-10: one copy per person.**
2. **Who first?** Ten to twenty people you know, by invitation, for a
   month. They will find what five reviews did not.
   **Decided 2026-12-10: ten people the owner knows, by invitation.**
3. **Gmail for customers?** If you want it at a public launch, start
   Google's review now — it is the longest lead time here and runs in
   parallel with everything else. The beta fits inside the 100-person
   allowance meanwhile.
   **Decided 2026-12-10: Google connect is offered to the ten, with
   Google's warning screen. The review is not started; it waits on a
   name and a domain, and on seeing whether people use the automatic
   capture.**
4. **The LinkedIn extension for customers?** No. Export file only.
   **Decided 2026-12-10: no extension for other people, for now.**
5. **AI for customers?** Off in the beta. Then a paid provider with a
   per-copy daily limit.
   **Decided 2026-12-10: no AI for other people, for now.**
6. **WhatsApp and the scheduled Claude run for customers?** Not in the
   beta. Both work per copy as they are; both are a lot to explain and
   to support.
7. **The lockout rule** (S4): a counter per visitor under a high global
   ceiling, instead of one counter for everyone.
8. **Your own Rolo:** move it onto the same machinery as customer
   number one, once M2 exists. You will be the first to feel anything
   wrong with it.
9. **The name and the domain** (section 3).
10. **This branch.** It is not on `main`, so it is not on your live
    server. Merging it deploys it there within minutes. I would use it
    for a day on a copy of your data first; say the word and I will set
    that up, or merge it.

## 5a. Built after those decisions (2026-12-10)

- **In the app** (SPEC §19): a copy can be started "hosted" from its
  environment — the operator's Google client, no LinkedIn cards, no
  public map lookup, no AI wording for developers — and answers a health
  address. Off by default; the owner's own Rolo is unchanged.
- **`fleet/fleet.sh`**: add, list, upgrade (one at a time), back up and
  remove a person's copy. It is tested against a stand-in for Docker and
  has not yet run on a server.
- **A sign-up page** (owner request 2026-12-10, after first choosing to
  do without): `join.<domain>`, by invitation code, capped at 15 copies.
  The page can only leave a request; a worker on the server checks the
  invitation and creates the copy (SPEC §19). No email is collected and
  nothing is sent. This is M2's "front door", without payment.
- **Still to do before the ten**: a first run on the real server (start
  with a copy for yourself); the Google client and consent screen
  (DEPLOY.md); an off-machine place for the backups. **Decided
  2026-12-10: the copies run on the same server as the owner's Rolo**;
  the script uses the Caddy already there and leaves the owner's site
  alone. **Still open from M1**: the lockout rule (S4), a script
  policy, and the connect "state" tied to the session.

## 6. What changes in CLAUDE.md if you say yes

Under the recommendation, less than it seems. The app's non-goals
(multi-user auth, roles, billing, admin panel) can stay exactly as
written, because the app stays single-user; the front door is a
different program with its own agreement. Three lines do need your
amendment: "No third-party network calls except integrations the owner
explicitly configured" (a customer's integrations are configured by the
operator); "telemetry of any kind" (the health address); and the
LinkedIn section, which is written about one named owner's acceptance
of risk and says nothing about anyone else.

## 7. Where the facts above come from

Measured here: the memory figure (production build, idle, 25 contacts);
the counts of files, tables and statements (a read-only analysis of
this repository on 2026-12-04). Estimates, marked as such: memory in
use, copies per server, cost per customer. From the publishers' own
pages, read on 2026-12-04:

- Google, restricted-scope review and the yearly assessment:
  https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
  and https://support.google.com/cloud/answer/13465431
- Google, the 100-person limit and the seven-day expiry in Testing:
  https://support.google.com/cloud/answer/15549945
- ICO fee tiers: https://ico.org.uk/fee
- OpenStreetMap's lookup policy:
  https://operations.osmfoundation.org/policies/nominatim/
