# Rolo LinkedIn Sync (browser extension)

Syncs your own LinkedIn connections into your self-hosted Rolo — including
the **locations**, **roles and what people wrote about them** that
LinkedIn's connection list and export ZIP leave out.

## Why this exists as an extension

Rolo's server-side sync (SPEC §9b) cannot work, and no amount of tuning
will change that. LinkedIn sits behind Cloudflare bot management, which
fingerprints the **TLS handshake** — sent before any header. Node's
signature is unmistakably not Chrome's, so the request is classified as a
bot and redirected in a loop. Headers can't fix a TLS fingerprint.

Inside the browser there is nothing to fake:

| | Rolo's server | This extension |
|---|---|---|
| TLS fingerprint | Node's — flagged | Chrome's, because it is Chrome |
| `sec-fetch-site: same-origin` | a claim | literally true |
| Cloudflare bot check | fails it | already passed, by you browsing |
| Cookies | pasted, decaying | live, browser-managed |

This is the same mechanism the commercial personal CRMs use.

## Terms this was built under

- **It breaches LinkedIn's User Agreement.** Automated access is against
  their terms and the enforcement risk — account restriction — is on your
  account, not on Rolo. The owner accepted this explicitly; see
  CLAUDE.md §LinkedIn and SPEC §9c.
- **Polite pacing, kept:** serial requests, 2.5 s between pages, a hard
  250-page cap, LinkedIn's own page size of 40. Burst traffic is what
  actually gets accounts flagged.
- **No evasion beyond being a real browser:** no fingerprint spoofing, no
  proxy rotation, no CAPTCHA or challenge solving. If LinkedIn declines,
  the sync stops and says so.
- **Reads only what's yours, and only what's on screen.** Your own
  connection list; the profile page you have open; the conversation you
  have open (owner-amended 2026-09-04 — originally "no messages"; the
  messaging capture reads the thread you're looking at, stores a
  first-line snippet per message like the ZIP import does, and makes no
  request LinkedIn didn't already answer for your own page view).
  Nothing written back to LinkedIn.

## Install (one minute)

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and select this `extension/` folder
4. In Rolo: **Settings → Integrations → Browser extension** → copy the
   pairing token
5. Click the extension icon, paste the token (and your Rolo address if it
   isn't `http://localhost:3000`), click **Save**

The token is needed because the POST arrives cross-origin, where Rolo's
`SameSite=Lax` session cookie would never be sent.

## Use

1. Open **https://www.linkedin.com/mynetwork/invite-connect/connections/**
   in a tab, logged in (the popup has an *Open connections page* link if
   you aren't there)
2. Click the extension icon → **Sync connections**
3. Leave the tab open. Progress shows in the popup and on the toolbar
   badge; closing the popup doesn't stop the sync, and reopening it picks
   the progress back up

At 2.5 s per 40 connections, ~3,000 connections takes roughly three
minutes.

### On a profile page

Open anyone's profile and the popup leads with whether they're in Rolo:
*In Rolo since Mar 2026 · last spoke 12d ago · due Thu* with **Open in
Rolo**, or *Not in Rolo* with **Add to Rolo**. Adding reads the name,
headline and location off the page you're already looking at (LinkedIn's
own embedded data first, the visible heading as fallback) — no extra
request to LinkedIn — and sends it through the same import as everything
else: if they were already in Rolo under that profile URL, it updates
rather than duplicates, keeps anything you'd typed by hand, and a changed
headline shows up as a job change on Today.

**Career history (0.4.0).** The same click also reads the profile's
Experience, Education and About off the page — the place a team or
sector is usually said. For someone already in Rolo the button reads
**Update from this page**. The popup says what the page gave ("This
page: 4 experience entries · 2 education entries · about") before you
click and what changed after. Nothing is requested from LinkedIn: only
what is on the page you opened is read, so scroll down first if the
sections have not loaded, or open "Show all experiences" for the whole
list. If the popup says nothing could be read, LinkedIn has changed its
layout — tell Rolo's maintainer; the fix is on the server.

### In a conversation

Open a thread under Messaging and the popup offers **Log in Rolo**: the
messages on screen — direction, time, and a first line, cut to the same
bound the ZIP import uses — land on that person's timeline, keyed so a
later ZIP import of the same thread adds nothing twice. If they aren't in
Rolo and the thread header links to their profile, they're added first;
if it doesn't, the popup says to open their profile and add them.
Scroll further up the thread before logging to include older messages.

### Filling in profiles (0.5.0)

The connections list carries a name and a headline. Where someone is,
the roles they have held and what they wrote under each, their schools
and their About text are on their profile — one request per person.
Turn on **Fill in profiles** in Rolo (Settings → Integrations), then
press **Fill in profiles** in the popup. It reads up to the day's cap
(100 by default), four seconds apart, and stops. Rolo decides the order:
people you are working with, then the firms you follow — people whose
title does not say what they work on first — then everyone else.

The extension does not read the answers; it hands each one to Rolo,
which does. Rolo also names the request to use, so when LinkedIn changes
it the fix is on the server and you do not need to reload anything. The
first time, the extension tries the requests Rolo names in order and
remembers the one that returns a whole profile.

What it tells you when it is done: *Asked for 100 profiles · 97 read in
full · 81 gained something new · 412 roles between them.* If it says
career history could not be read, LinkedIn answered but not with what
Rolo expected: places are still filled in, Rolo has kept what the answer
looked like (no names, no text), and the fix is on the server. If
LinkedIn refuses a request, the run stops at once. No other request is
tried because of it: from then on only places are read, and the popup
says why, until Rolo's list of requests is changed on the server.

Tick **Fill in profiles daily on its own** to have this run once a day
without you — in a LinkedIn tab if one is open, otherwise a background
tab it closes again. The daily cap is Rolo's, so the daily run reads
what one click would have. Off by default.

### Weekly on its own

Tick **Sync weekly on its own** in the popup and the extension runs the
connection sync once a week without you: in a LinkedIn tab if one is
open, otherwise in a background tab it opens at the connections page and
closes again when the sync lands. First run is a minute after you tick
it, so you can see it work. Same pacing as a click; if you're logged out
the run fails on the missing session and the badge shows `!` — it never
retries on its own. A LinkedIn tab that doesn't answer (Chrome put it to
sleep, or it was loaded before the extension was last reloaded) is
reloaded once before the run gives up. Off by default, because opening a tab unprompted is a
bigger ask than answering a click.

### What the popup shows

- **Status dot** — *Paired*, *Token rejected*, *Rolo offline*, *Rolo out
  of date* (the server predates this popup — update it), or *Not paired*,
  checked every time it opens. A rotated token shows up here, not three
  pages into a sync, and whatever Rolo actually replied is printed under
  the buttons.
- **Connections** — how many LinkedIn contacts Rolo holds, and the last
  sync: when, and what it changed (`+12 new, 40 updated`).
- **Profiles** — how many have been read in full (`412 / 2,180 read`),
  how many are queued, and how much of today's budget is left. Says *off
  in Rolo settings* until you turn the trickle on.
- **Stop** — replaces the action buttons while a run is going. Stopping a
  connection sync still imports the pages already fetched (imports only
  ever add or update, so a partial list is just a shorter one). Stopping
  the profile trickle hands back the profiles already read so they're
  stamped, not re-offered tomorrow.
- **Badge** — page count while running, `✓` when it lands, `!` when it
  didn't, `■` when you stopped it. Cleared when you open the popup.
- The gear opens the pairing form again (address + token, *Save & test*).
  The footer opens Rolo, or its Integrations page, in a new tab.

The popup keeps no state of its own. Pairing is in `chrome.storage.local`;
run progress is one `run` record the page script writes as it goes; and
everything about Rolo comes from one `GET /api/linkedin/extension` on
open. Dark mode follows the system.

Results land through Rolo's normal LinkedIn import: same identity ladder
(profile URL first), same provenance rules, same job-change detection and
Today cards. Re-running is safe — imports only ever add or update, and a
contact is never deleted because it stopped appearing.

## When it breaks

It reads an undocumented API, so it will break when LinkedIn changes it.
Failures are loud: zero parsed connections is an error, never a silent
"you have no connections". The parser lives in
`src/lib/linkedin/voyager.ts` and is deliberately structural (duck-typed
profile objects anywhere in the payload) to survive renames.

## Filling in locations

The connections list carries **no location** — verified against a live
payload by enumerating every key at every depth. Names, headlines, photos,
connection dates; nothing geographic. The export ZIP has no location
column either. Location exists only on each individual profile, which
costs one request per person.

So **Fill in locations** is a slow trickle, not a sweep:

- A capped number of profiles a day (default 100, ceiling 300), 4 s apart
- Most important people first — starred, then anyone on a keep-in-touch
  cadence, then whoever you spoke to most recently
- Each contact is fetched once, not every sync; locations barely move
- Stop any time. Closing the tab pauses it; nothing is half-written

At ~2,200 connections that's roughly three weeks — but the map is worth
looking at after the first day, because the people you actually track are
at the front of the queue.

Turn it on first in Rolo: **Settings → Integrations → Fill in locations
from profiles**. It's off by default because per-profile access is a
bigger ask than reading your own connection list, and that's your call to
make.

### When *this* breaks

The profile endpoint has moved before, so the extension tries the known
forms and remembers whichever answers. Location extraction is structural —
it looks for place-shaped keys anywhere in the response rather than a
fixed path — and rejects URNs and bare ids that share those key names.
A round of ten or more profiles where *none* had a location is reported as
suspected shape drift, not as a clean run. Keys live in
`src/lib/linkedin/enrich.ts`.
