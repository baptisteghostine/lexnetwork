# Deploying Rolo

Rolo is a single-container, single-user app. The only state is the `data/`
directory (SQLite database, attachments, backups) — everything else is
rebuildable from this repository.

## VPS quick start

```bash
git clone <this repo> rolo && cd rolo
docker compose up -d --build
```

First boot applies all database migrations automatically, then serves on
port 3000 (`ROLO_PORT` in the environment or a `.env` file changes the host
port). Open the app and the first-run screen asks you to create the
password.

### Behind a reverse proxy (recommended)

Terminate TLS at Caddy/nginx/Traefik and proxy to `127.0.0.1:3000`. Then
tell Rolo its public host, or Next.js rejects every Server Action as a
CSRF mismatch:

```bash
# .env next to docker-compose.yml
ROLO_ALLOWED_ORIGINS=rolo.example.com
```

Caddy example (automatic TLS):

```
rolo.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

When the app is reached over HTTPS, the session cookie is set with the
`Secure` flag automatically (detected via `X-Forwarded-Proto`, which every
mainstream proxy sends).

### Environment variables

| Variable | Purpose |
|---|---|
| `ROLO_ALLOWED_ORIGINS` | Comma-separated `host[:port]` allowed for Server Actions behind a proxy. `*.example.com` wildcards work. |
| `SESSION_SECRET` | Optional fixed secret for session cookies and the token box. Unset → a generated secret persists in `data/secret.key`. Rotating it logs you out and invalidates stored OAuth tokens ("reconnect" in Settings). |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Optional; both set → AI features run on OpenAI (paid; key from platform.openai.com; model ID exactly as `GET /v1/models` lists it). |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional; both set → AI features appear via Gemini's free tier (key from aistudio.google.com; model e.g. `gemini-3.6-flash`). |
| `GROQ_API_KEY`, `GROQ_MODEL` | Optional; the Groq free-tier alternative (key from console.groq.com; model e.g. `openai/gpt-oss-120b`). |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Optional; the Anthropic alternative. When several providers are configured, `AI_PROVIDER=openai\|gemini\|groq\|anthropic` picks (default openai, then gemini, then groq). |
| `ROLO_SETUP_TOKEN` | Optional. A code the first-run screen asks for before anyone can choose the password. Without it, a fresh instance belongs to whoever opens its address first — fine on your own machine, not on a public address. Not needed once the password exists. |
| `ROLO_HOSTED`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Only for copies run for other people ("Running Rolo for other people" below); `fleet/fleet.sh` sets them. Leave unset on your own Rolo. |
| `ROLO_PORT` | Host port for docker compose (default 3000). |

## Windows (Docker Desktop)

Rolo runs fine on a Windows laptop under Docker Desktop, with one change:
keep `data/` on a **named Docker volume**, not the default `./data` bind
mount. SQLite in WAL mode depends on file locking that Docker Desktop's
Windows file sharing does not honour, and a bind-mounted database was
corrupted that way once (2026-09-08; see "Corrupt database" below).

One-time setup, in PowerShell from the checkout:

```powershell
docker compose stop
Copy-Item docker-compose.windows.yml docker-compose.override.yml   # gitignored; merged automatically
# copy the existing data into the new volume (skip on a fresh install)
docker compose run --rm --no-deps -v ${PWD}\data:/from --entrypoint sh rolo -c "cp -a /from/. /app/data/"
docker compose up -d --build
```

After that `docker compose` commands work as before. The data now lives in
the `lexnetwork_rolo-data` volume rather than the folder, so to get at
backups or the database file use the container:

```powershell
docker compose cp rolo:/app/data/backups .\backups-copy      # pull the nightly backups out
docker compose cp .\rolo-YYYYMMDD-HHMMSS.db rolo:/app/data/rolo.db   # restore one (container stopped first)
```

## Moving from a laptop to a VPS

A laptop is a bad server: scheduled emails wait for it to wake, the
extension's weekly sync needs it on, and Docker Desktop's file sharing can
corrupt the database. The move is a copy of `data/` and four settings.

**0. Pick a box.** Any Linux VPS with 4 GB RAM (the Next.js build needs
~2 GB; Hetzner CX22 or a DigitalOcean 4 GB droplet both do) running
Ubuntu 24.04, plus a domain or subdomain you control (`rolo.example.com`
pointed at the box's IP as an A record).

**1. On the VPS**, as root:

```bash
apt update && apt install -y docker.io docker-compose-v2 caddy git
git clone https://github.com/<you>/lexnetwork.git rolo && cd rolo   # private repo: use a fine-grained token as the password
printf 'ROLO_ALLOWED_ORIGINS=rolo.example.com\n' > .env
```

Caddy gives you HTTPS with no further setup. Put this in `/etc/caddy/Caddyfile`
and run `systemctl reload caddy`:

```
rolo.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

**2. Stop the laptop instance first** — two Rolos syncing the same Gmail
and calendar would each send the emails. On the laptop:

```powershell
docker compose stop
```

**3. Copy the data.** Everything is in `data/` (database, attachments,
backups, `secret.key` — the last one matters: it encrypts the stored
OAuth tokens, so without it the VPS asks you to reconnect Google). From
the laptop, PowerShell:

```powershell
scp -r .\data root@rolo.example.com:/root/rolo/data
```

Then on the VPS `chown -R 1000:1000 /root/rolo/data` (the container runs
as `node`, uid 1000) and start it:

```bash
docker compose up -d --build
```

**4. Four settings to update**, now that the address changed:

- Google Cloud Console → Credentials → the OAuth client → add
  `https://rolo.example.com/api/google/callback` to the redirect URIs.
- Rolo → Settings → General → **App URL** = `https://rolo.example.com`
  (links inside the emails).
- The extension popup → gear → **Rolo address** = `https://rolo.example.com`,
  Save & test. The pairing token is unchanged (it lives in the database).
- Tailscale can be removed from the picture, or kept on the VPS as a
  second, private door — Caddy's public HTTPS plus Rolo's password gate is
  the setup this document assumes.

**5. Retire the laptop copy.** Leave the container stopped (`docker
compose down` on the laptop) so it can never wake up and sync in
parallel. The `data/` folder there is a fine extra backup of the day you
moved.

Updating on the VPS is the same two commands as anywhere (`git pull`,
`docker compose up -d --build`); backups run nightly into `data/backups/`
and should be copied off the box on your own schedule (see below).

## Backups & restore

A nightly job runs SQLite `VACUUM INTO data/backups/rolo-<timestamp>.db`
and prunes backups older than 30 days. Status (and a "Back up now" button)
is in **Settings → Data**; a failed backup shows a red banner in the app.

Copy `data/backups/` somewhere off the machine on your own schedule —
`rsync`/restic/whatever you already use. Each file is a complete,
standalone database.

**Restore** (also the "restore into a scratch container" drill):

```bash
docker compose down
cp data/backups/rolo-YYYYMMDD-HHMMSS.db data/rolo.db
rm -f data/rolo.db-wal data/rolo.db-shm
docker compose up -d
```

Attachments are files under `data/attachments/` and are not inside the
database — back that directory up alongside `data/backups/`.

**Corrupt database** (`SqliteError: database disk image is malformed` in
the logs, Today crashing while other pages work, every new backup 0 bytes).
Before restoring an old backup, try rebuilding the live file: when the
tables still read, `scripts/rebuild-sqlite.mjs` copies every row into a
fresh database, rebuilds the search indexes, and only reports "clean" when
row counts and `integrity_check` agree. It runs inside the production
image, so nothing needs installing:

```bash
docker compose stop
cp -r data data-corrupt-$(date +%F)          # keep the damaged original
cp scripts/rebuild-sqlite.mjs data/rebuild.mjs
docker compose run --rm --no-deps --entrypoint node rolo /app/data/rebuild.mjs
# only if the last line is "RESULT: clean rebuild":
rm -f data/rolo.db data/rolo.db-wal data/rolo.db-shm data/rebuild.mjs
mv data/rolo-rebuilt.db data/rolo.db
docker compose up -d
```

On the Windows named-volume setup the same drill runs through the
container: `docker compose cp scripts/rebuild-sqlite.mjs rolo:/app/data/rebuild.mjs`
to put the script in place, `docker compose cp rolo:/app/data ./data-corrupt`
for the safety copy, and `docker compose run --rm --no-deps --entrypoint sh rolo`
for the `rm`/`mv` steps.

If the rebuild reports a failing table, fall back to the newest good
backup above. Seen once on Windows, where SQLite's WAL locking on a
Docker Desktop bind mount is the usual culprit; the named-volume setup
under "Windows (Docker Desktop)" above avoids it.

There is also the one-click **full export** (Settings → Data): a ZIP with
a flattened `contacts.csv`, per-table JSON, and all attachments. It is
read from a snapshot, so the app keeps working while it downloads and
the file is one moment in time.

**Putting an export back.** An export restores into an *empty* Rolo —
a new machine, or a fresh data folder — never on top of existing data:

```bash
# app stopped; ROLO_DATA_DIR pointing at an empty folder (or an empty ./data)
npm run restore-export -- /path/to/rolo-export-2026-12-04-09-00.zip
```

It refuses, and says why, if the folder already holds people or if the
export was made by a newer version of Rolo. An export deliberately
leaves out everything that is a key rather than data — the password,
the extension and connector tokens, the Google client secret, the mail
password — so afterwards: start Rolo, choose a password on the first
screen, and reconnect Google in Settings. `secret.key` is not in an
export either; stored Google tokens encrypted with the old key are
unreadable on the new machine, which is why Google is reconnected.

## Running Rolo for other people

Each person gets a copy of their own — a container and a data folder —
at `<name>.<your domain>` (SPEC §19). One script does it:
`fleet/fleet.sh`. It has been tested against a stand-in for Docker, not
yet on a real server: do the first `init` and `add` with yourself as the
person, and read what it prints.

### Once

1. **A server and a name.** A machine with Docker, and a domain whose
   every sub-name points at it. With DuckDNS that is already true:
   `anything.yourname.duckdns.org` resolves to the same machine as
   `yourname.duckdns.org`.
   **The same server as your own Rolo is fine** (owner decision
   2026-12-10). The script sees the Caddy already there
   (`/etc/caddy/Caddyfile`) and uses it: each copy listens on a port
   only that machine can reach (3101, 3102, …), and the script adds one
   line to your Caddyfile that reads its own file of sites — your own
   site's lines are not touched, the file as it was is kept beside it as
   `Caddyfile.before-rolo-fleet`, and if Caddy refuses the line it is
   taken out again. Run the script as root (`sudo`), since it edits that
   file and reloads Caddy.
   On a machine with nothing on ports 80 and 443 the script starts a
   Caddy container of its own instead. `FLEET_PROXY=host|container`
   forces either.
   Sharing means your address book and theirs are on one disk and one
   machine: a copy cannot read another's data, but an outage is
   everyone's.
2. **Settings.** `cp fleet/fleet.env.example fleet/fleet.env` and fill in
   `FLEET_DOMAIN`. The file is ignored by git and holds the Google
   client secret: keep it readable by you only (`chmod 600`).
3. **Google** (skip to run copies without Google connect). In Google
   Cloud Console — the menu names move, the things do not:
   - a project; the **Gmail API** and **Google Calendar API** enabled;
   - the consent screen: audience *External*, your app name and email,
     and the two permissions `gmail.metadata` and `calendar.readonly`;
   - an **OAuth client** of type *Web application*; its ID and secret go
     in `fleet/fleet.env`.
   While the app's status is *Testing*, only Google addresses you list
   under *Test users* can connect, and each connection expires after
   seven days (the person presses Reconnect; nothing is re-read).
   Publishing the app without Google's review should lift the weekly
   expiry — I could confirm that only from forum answers, not from
   Google's own pages, so watch for it. Either way people see a "Google
   hasn't verified this app" screen, and no more than 100 people in all
   can connect until Google has reviewed the app.
4. `fleet/fleet.sh init` — builds the image and starts the front door.

### The sign-up page

So that people you invite can create their own Rolo without you:

```bash
sudo fleet/fleet.sh signup-on     # the page, at join.<your domain>
sudo fleet/fleet.sh invite 10     # ten invitation codes
```

Send each person one code and the address `https://join.<your domain>`.
They type the code, choose an address (`ana`), and about half a minute
later are choosing their password in their own Rolo. A code makes one
Rolo; `fleet.sh invites` shows which are unused and who used the rest.
At most 15 copies can exist (`FLEET_MAX_COPIES` in `fleet/fleet.env`).

`signup-on` also installs a small service, `rolo-fleet-worker`, which is
what actually creates the copies; the page itself can only ask. If
sign-ups sit on "Setting up your Rolo…", look at
`systemctl status rolo-fleet-worker` and at
`/srv/rolo-fleet/signup/worker.log`.

To show a "Get a Rolo of your own" link under your own sign-in form, add
`ROLO_SIGNUP_URL=https://join.<your domain>` to the `.env` beside
`docker-compose.yml` and run `docker compose up -d`.

Someone who signs up this way still needs you for one thing if they want
Google: their redirect address added at Google, and their Google address
under Test users while the app is in Testing (`fleet.sh add` prints the
redirect address; for a sign-up it is
`https://<their name>.<your domain>/api/google/callback`).

`sudo fleet/fleet.sh signup-off` stops the page; codes and copies stay.

### Creating a copy yourself

```bash
fleet/fleet.sh add ana
```

It prints their address and a setup code. Send them both. They open the
address, type the code, choose a password — from then on it is theirs,
and you cannot sign in to it. It also prints one address to add at
Google (Credentials → your client → Authorised redirect URIs), without
which their "Connect Google" ends in an error page; and reminds you to
add their Google address under Test users while the app is in Testing.

### Looking after them

```bash
fleet/fleet.sh list                 # every copy: running? answering?
git pull && fleet/fleet.sh upgrade  # new version, one copy at a time
fleet/fleet.sh backup               # pack each copy's backups
fleet/fleet.sh remove ana           # stop it; the data is set aside, not deleted
```

- **Upgrades** stop at the first copy that does not come up on the new
  version, put that one back on the old version, and leave the rest
  untouched. Each copy's database is copied aside just before the new
  version opens it (`data/backups/before-upgrade-….db`).
- **Backups** land in `FLEET_ROOT/backups`, one file per copy per day,
  kept 14 days. Run it nightly from cron after the app's own 03:00
  backup, and copy that folder to another machine — a backup on the
  same disk is not one. Each file holds that person's whole address
  book: treat it accordingly.
- **Removing** someone never deletes anything. Their folder moves to
  `FLEET_ROOT/removed`; delete it by hand when they have had the chance
  to export (Settings → Backup & export, in their own copy).
- **Memory.** One copy idles at about 130 MB; each is capped at 512 MB
  (`FLEET_MEMORY`). Ten fit comfortably in 4 GB.

What a hosted copy does not have: the LinkedIn browser extension, the
in-app AI, automatic city lookup for the map, and the morning email
(there is no mail server behind it yet).

## Connecting Claude (the agent connector)

Rolo can let your own Claude search and read it and — if you allow it
when connecting — keep it up to date (SPEC §14). It is off until you
connect something.

**What it needs from the deployment.** Claude calls the connector from
Anthropic's servers, not from your computer, so the address has to be:

- public HTTPS on port 443 — the Caddy setup above is exactly that;
- a hostname with a public IPv4 `A` record. A Tailscale-only address, a
  home address behind carrier-grade NAT, or an IPv6-only name will not
  work. Check from a machine outside your network:

  ```bash
  dig +short rolo.example.com
  ```

  Every address it prints must be a public one.
- the address Rolo is really served at, not one that redirects to it.

No environment variable or setting is needed: Rolo works out its public
address from the `X-Forwarded-Proto` and `X-Forwarded-Host` headers Caddy
sends, the same way the session cookie learns it is on HTTPS.

**Before connecting**, three checks from any machine:

```bash
curl -s https://rolo.example.com/.well-known/oauth-protected-resource/api/mcp
```

```bash
curl -s https://rolo.example.com/.well-known/oauth-authorization-server
```

```bash
curl -si -X POST https://rolo.example.com/api/mcp | head -n 12
```

The first two return JSON that names your own address. The third returns
`401` with a `www-authenticate` header pointing at the first — that is
Rolo asking Claude to sign in, and it is the healthy answer.

**Connecting.**

1. In Rolo, open Settings → Claude connector and copy the connector
   address (it ends in `/api/mcp`).
2. In Claude, open Settings → Connectors → Add custom connector, paste
   the address, and leave the advanced settings alone.
3. Claude opens Rolo's consent page. It names the app, says what it may
   do, and asks for your Rolo password. Leave "Also let it add to Rolo"
   ticked to let Claude log exchanges, write notes, set reminders, add
   people, tag them and set how often to keep in touch; untick it for a
   read-only connection. Allow it.
4. Ask Claude something only Rolo knows — "who do I know at …".

**A connection made before write-back existed is read-only** and stays
so. To let it write: Settings → Claude connector → Disconnect, remove the
connector in Claude, and add it again (steps 1–3). The card shows "Read
and add" next to a connection that can write.

The same connector then works in Claude on the web, desktop and phone,
and in Claude Code. If Claude's dialog insists on an OAuth client ID, the
Settings card shows one to paste; the secret stays empty.

**Living with it.**

- Settings → Claude connector lists every connected app with when it was
  last used, the last fifteen things it asked for, and a Disconnect
  button that takes effect at once.
- Everything Claude changes is listed under "See and undo changes" on
  that card, each with an Undo. Undo takes back exactly what that one
  action wrote, and keeps anything you have edited since.
- The same card chooses how changes land: "Apply straight away" (the
  default) or "Ask me first", where each change waits on that page for
  your Approve or Reject.
- Claude cannot delete, merge or archive anything, overwrite a field you
  typed, or send a message — there are no tools for those.
- A connection stays alive as long as it is used at least once in 90
  days.
- The consent password shares the login's lockout: five wrong attempts
  on either screen lock both for a while.
- Changing Rolo's address (a new domain) disconnects everything — tokens
  are tied to the address they were issued for. Connect again at the new
  one.
- Rotating `SESSION_SECRET`, or losing `data/secret.key`, also means
  connecting again: client registrations and refreshes are signed with it.

**One thing to close on a VPS.** `docker compose` publishes port 3000 on
every network interface, and a port Docker publishes is reachable from
the internet even when `ufw` says otherwise — so Rolo is also answering
on plain `http://your-server:3000`, around Caddy and without TLS. Unless
you use that on purpose (reaching it over Tailscale, say), add this to
the `.env` next to `docker-compose.yml` and restart:

```bash
ROLO_BIND=127.0.0.1
```

Rolo then listens only to Caddy on the same machine. This was true before
the connector existed; the connector is a good reason to close it.

**If Claude says "Couldn't reach the MCP server"**, it is almost always
the address: run the `dig` and `curl` checks above from outside your
network. **If it says "Authorization failed"** after you allowed it,
check that the address you pasted is the one in Settings, character for
character, and that nothing in front of Rolo redirects it.

**Outreach (SPEC §16).** After an update that adds tools, Claude may
still show the old list: open the connector in Claude's settings and
refresh or reconnect it. The playbook Claude follows is in the repository
at `.claude/skills/rolo-outreach/` — Claude Code reads it there; for
claude.ai, zip that folder and upload it as a Skill in Claude's
settings. Before the first batch, send yourself one draft: Outreach →
*Open in Outlook* on your school account, and check the recipient,
subject and text arrive intact (and the BCC, if you set one).

**Firms, address guesses and fuller profiles (SPEC §17, §9c).** Three
things to do once after this update:

- *Reload the browser extension* (it is now 0.4.0): open
  `chrome://extensions`, find Rolo LinkedIn Sync and press the reload
  arrow — or "Load unpacked" again from the updated `extension/` folder.
  Then open the LinkedIn profile of someone in Rolo: the popup should say
  how many experience and education entries the page shows, and
  **Update from this page** brings them in. If it says nothing could be
  read, LinkedIn's page is laid out differently from what was built
  against; say so and it is fixed on the server.
- *Refresh the connector in Claude* so the five new tools appear.
- *Tell Rolo one firm's address format* (Outreach → Firms) and look at a
  person there who has no email: a suggested address appears on their
  page with the evidence. Nothing is put on anyone until you click
  **Use this address**.

## Forgot the password

The reset script only needs Node and the data directory — run it from a
checkout on the VPS (container can stay up; the change is immediate):

```bash
npm install --ignore-scripts
ROLO_DATA_DIR=./data npm run reset-password -- <newpassword>
```

The same command gets you back in when the login is **locked out**. After five
wrong passwords in a row Rolo refuses further attempts for 30 seconds, doubling
with each failure after that up to 15 minutes; the login form says how long is
left. Waiting it out and logging in normally clears the count. So does the
reset script, immediately — pass your current password if you only want the
lockout lifted. The count is shared by everyone who can reach the login page,
so on a public domain a lockout you didn't cause means someone else has been
guessing.

## Updating

```bash
git pull
docker compose up -d --build
```

Migrations are append-only and apply automatically on boot.

### Automatic updates (push to deploy)

The server can watch GitHub itself, so an update never needs an SSH login
— useful when SSH isn't reachable from where you are (an office laptop,
a network that blocks port 22). Install once, on the server:

```bash
cd ~/rolo && git pull
(crontab -l 2>/dev/null; echo "*/5 * * * * $HOME/rolo/scripts/autodeploy.sh") | crontab -
./scripts/autodeploy.sh        # first run by hand: deploys whatever main has that the box doesn't
```

From then on, every five minutes `scripts/autodeploy.sh` fetches
`origin/main`; when it has moved past what is live it fast-forwards,
rebuilds the container, prunes old images, and checks the login page
answers. `git push` to `main` from any machine — or a Claude session — is
the whole deploy, live within about five minutes plus the build.

What it does when things go wrong, all in `autodeploy.log` next to the
repo (`tail -f ~/rolo/autodeploy.log` to watch a deploy):

- A failed build is retried on the next two ticks, then it gives up on
  that commit with a loud line and waits for the next push (or a run by
  hand).
- Local edits on the server stop it: it only ever fast-forwards, never
  forces. `git status` shows what's in the way.
- Two ticks never overlap; a build longer than five minutes just delays
  the next check.

`ROLO_PORT` in `.env` is read for the health check, so a changed host
port needs no edit here. Remove the crontab line to go back to manual
updates.
