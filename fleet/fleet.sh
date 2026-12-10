#!/usr/bin/env bash
# Rolo for other people: one copy per person (SPEC §19, DEPLOY.md
# "Running Rolo for other people").
#
# Runs on the server, by whoever operates it. Each person gets a container
# of their own with a data folder of their own, reachable only through the
# web server in front, at <name>.<FLEET_DOMAIN>. Nothing is shared between
# copies: not the database, not the secret that seals its tokens.
#
# Two ways to sit in front (FLEET_PROXY, worked out by itself if unset):
#   host       the server already runs Caddy for something else — your own
#              Rolo, say. That Caddy serves the copies too: each copy
#              listens on a port of its own that only this machine can
#              reach, and this script keeps a file of sites that the
#              server's Caddyfile imports. Your own site is not touched.
#   container  nothing holds ports 80 and 443 yet: the script starts a
#              Caddy container that does.
#
#   fleet.sh init                 build the image, start the front door
#   fleet.sh add <name>           create a person's copy
#   fleet.sh list                 every copy and whether it is healthy
#   fleet.sh upgrade              rebuild, then restart copies one at a time
#   fleet.sh backup               pack each copy's backups into FLEET_ROOT/backups
#   fleet.sh remove <name>        stop a copy and set its data aside (never deletes)
#   fleet.sh proxy                rewrite the Caddyfile and reload it
#
# Settings come from fleet/fleet.env (see fleet.env.example) or the
# environment. This script never deletes a person's data.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
if [ -f "$HERE/fleet.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$HERE/fleet.env"
  set +a
fi

DOCKER="${FLEET_DOCKER:-docker}"
ROOT="${FLEET_ROOT:-/srv/rolo-fleet}"
DOMAIN="${FLEET_DOMAIN:-}"
IMAGE="${FLEET_IMAGE:-rolo-fleet}"
NETWORK="${FLEET_NETWORK:-rolo-fleet}"
MEMORY="${FLEET_MEMORY:-512m}"
TLS="${FLEET_TLS:-on}"
PROXY="rolo-fleet-proxy"
HOST_CADDYFILE="${FLEET_HOST_CADDYFILE:-/etc/caddy/Caddyfile}"
PROXY_RELOAD="${FLEET_PROXY_RELOAD:-systemctl reload caddy}"
PORT_BASE="${FLEET_PORT_BASE:-3101}"
# A Caddyfile already on the server means a Caddy already owns the web ports.
MODE="${FLEET_PROXY:-}"
if [ -z "$MODE" ]; then
  if [ -f "$HOST_CADDYFILE" ]; then MODE="host"; else MODE="container"; fi
fi
case "$MODE" in host | container) ;; *) printf 'fleet: FLEET_PROXY must be "host" or "container".\n' >&2; exit 1 ;; esac
HEALTH_TRIES="${FLEET_HEALTH_TRIES:-30}"
HEALTH_WAIT="${FLEET_HEALTH_WAIT:-2}"

say() { printf '%s\n' "$*"; }
die() { printf 'fleet: %s\n' "$*" >&2; exit 1; }

need_domain() {
  [ -n "$DOMAIN" ] || die "FLEET_DOMAIN is not set. Copy fleet/fleet.env.example to fleet/fleet.env and fill it in."
}

# A name is a web address and a folder: lower-case letters, digits and
# hyphens, starting with a letter. A few are kept back so nobody's copy
# looks like part of the service itself.
valid_name() {
  case "$1" in
    www|admin|api|app|mail|connect|rolo|fleet|proxy|status|help|support) return 1 ;;
  esac
  printf '%s' "$1" | grep -Eq '^[a-z][a-z0-9-]{1,30}$' && ! printf '%s' "$1" | grep -q -- '--'
}

copy_dir() { printf '%s/copies/%s' "$ROOT" "$1"; }
container() { printf 'rolo-%s' "$1"; }
host_of() { printf '%s.%s' "$1" "$DOMAIN"; }

copies() {
  [ -d "$ROOT/copies" ] || return 0
  for d in "$ROOT/copies"/*/; do
    [ -f "${d}copy.env" ] && basename "$d"
  done
  return 0
}

random_code() {
  # Twelve characters a person can read down the phone.
  LC_ALL=C tr -dc 'a-hjkmnp-z2-9' </dev/urandom | head -c 12 || true
}

# Ask the copy itself whether it can serve. The container publishes no
# port, so the question is put from inside it.
healthy() {
  "$DOCKER" exec "$(container "$1")" node -e \
    "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" \
    >/dev/null 2>&1
}

wait_healthy() {
  local i=0
  while [ "$i" -lt "$HEALTH_TRIES" ]; do
    if healthy "$1"; then return 0; fi
    i=$((i + 1))
    sleep "$HEALTH_WAIT"
  done
  return 1
}

port_of() { cat "$(copy_dir "$1")/port" 2>/dev/null || true; }

# The next port after the highest one any copy has.
next_port() {
  local highest=$((PORT_BASE - 1)) name p
  for name in $(copies); do
    p="$(port_of "$name")"
    if [ -n "$p" ] && [ "$p" -gt "$highest" ]; then highest="$p"; fi
  done
  printf '%s' $((highest + 1))
}

start_copy() { # name, image tag
  local name="$1" tag="$2" dir
  dir="$(copy_dir "$name")"
  local publish=()
  if [ "$MODE" = "host" ]; then
    # Reachable from this machine only (127.0.0.1) — never from outside.
    publish=(-p "127.0.0.1:$(port_of "$name"):3000")
  fi
  "$DOCKER" run -d \
    --name "$(container "$name")" \
    --restart unless-stopped \
    --network "$NETWORK" \
    --memory "$MEMORY" \
    --env-file "$dir/copy.env" \
    -v "$dir/data:/app/data" \
    ${publish[@]+"${publish[@]}"} \
    "$IMAGE:$tag" >/dev/null
}

stop_copy() {
  "$DOCKER" stop "$(container "$1")" >/dev/null 2>&1 || true
  "$DOCKER" rm "$(container "$1")" >/dev/null 2>&1 || true
}

write_caddyfile() {
  need_domain
  mkdir -p "$ROOT"
  local scheme=""
  [ "$TLS" = "off" ] && scheme="http://"
  {
    say "# Written by fleet.sh — do not edit; run 'fleet.sh proxy' instead."
    if [ -n "${FLEET_EMAIL:-}" ] && [ "$TLS" != "off" ]; then
      say "{"
      say "	email $FLEET_EMAIL"
      say "}"
    fi
    local name
    for name in $(copies); do
      say ""
      say "$scheme$(host_of "$name") {"
      say "	encode gzip"
      # Uploads are capped here as well as in the app (imports: 50 MB).
      say "	request_body {"
      say "		max_size 60MB"
      say "	}"
      if [ "$MODE" = "host" ]; then
        say "	reverse_proxy 127.0.0.1:$(port_of "$name")"
      else
        say "	reverse_proxy $(container "$name"):3000"
      fi
      say "}"
    done
  } >"$ROOT/Caddyfile"
  # The server's Caddy runs as its own user and has to be able to read this.
  chmod 644 "$ROOT/Caddyfile"
}

run_reload() {
  # shellcheck disable=SC2086
  $PROXY_RELOAD >/dev/null 2>&1
}

reload_proxy() {
  write_caddyfile
  if [ "$MODE" = "host" ]; then
    run_reload || die "the server's Caddy did not accept the new list of copies (it keeps running with the old one). Try: caddy validate --config $HOST_CADDYFILE"
    return 0
  fi
  if "$DOCKER" inspect "$PROXY" >/dev/null 2>&1; then
    "$DOCKER" exec "$PROXY" caddy reload --config /etc/caddy/Caddyfile >/dev/null \
      || die "the front door did not accept the new list of copies; see: $DOCKER logs $PROXY"
  fi
}

# Host mode: the server's own Caddyfile gets one line that reads the
# file of copies. Nothing else in it is changed, a copy of it is kept
# first, and if Caddy refuses the result the line is taken out again.
ensure_host_import() {
  local line="import $ROOT/Caddyfile"
  [ -f "$HOST_CADDYFILE" ] || die "$HOST_CADDYFILE is not there. Set FLEET_PROXY=container to let this script run its own web server, or FLEET_HOST_CADDYFILE to where yours is."
  if grep -Fqx "$line" "$HOST_CADDYFILE"; then return 0; fi
  cp "$HOST_CADDYFILE" "$HOST_CADDYFILE.before-rolo-fleet"
  printf '\n# Other people'"'"'s copies of Rolo — kept by fleet/fleet.sh\n%s\n' "$line" >>"$HOST_CADDYFILE"
  if ! run_reload; then
    cp "$HOST_CADDYFILE.before-rolo-fleet" "$HOST_CADDYFILE"
    run_reload || true
    die "the server's Caddy refused the added line, so $HOST_CADDYFILE was put back as it was. Your own site is unaffected."
  fi
  say "Added one line to $HOST_CADDYFILE (the file as it was: $HOST_CADDYFILE.before-rolo-fleet)."
}

cmd_init() {
  need_domain
  mkdir -p "$ROOT/copies" "$ROOT/backups" "$ROOT/removed" "$ROOT/proxy-data"
  "$DOCKER" network inspect "$NETWORK" >/dev/null 2>&1 || "$DOCKER" network create "$NETWORK" >/dev/null
  say "Building the image (a few minutes the first time)…"
  "$DOCKER" build -q -t "$IMAGE:current" "$REPO" >/dev/null
  write_caddyfile
  if [ "$MODE" = "host" ]; then
    ensure_host_import
    say "Using the Caddy already on this server; your existing site is not changed."
  elif ! "$DOCKER" inspect "$PROXY" >/dev/null 2>&1; then
    "$DOCKER" run -d --name "$PROXY" --restart unless-stopped --network "$NETWORK" \
      -p 80:80 -p 443:443 \
      -v "$ROOT/Caddyfile:/etc/caddy/Caddyfile:ro" \
      -v "$ROOT/proxy-data:/data" \
      caddy:2 >/dev/null
  fi
  say "Ready. Add someone with: fleet.sh add <name>"
}

cmd_add() {
  need_domain
  local name="${1:-}"
  [ -n "$name" ] || die "usage: fleet.sh add <name>"
  valid_name "$name" || die "'$name' cannot be used as a name. Use 2–31 lower-case letters, digits or hyphens, starting with a letter (for example: ana, ben-hart)."
  local dir
  dir="$(copy_dir "$name")"
  [ ! -e "$dir" ] || die "there is already a copy called '$name'."
  if [ -e "$ROOT/removed" ] && ls "$ROOT/removed" 2>/dev/null | grep -q "^$name-"; then
    say "Note: a copy called '$name' was removed earlier; its data is still under $ROOT/removed and is not touched."
  fi
  "$DOCKER" image inspect "$IMAGE:current" >/dev/null 2>&1 || die "no image yet — run: fleet.sh init"

  local code
  code="$(random_code)"
  [ "${#code}" -eq 12 ] || die "could not make a setup code."
  mkdir -p "$dir/data"
  # The app runs as the image's unprivileged user (uid 1000).
  chown 1000:1000 "$dir/data" 2>/dev/null || say "Note: could not hand $dir/data to uid 1000; if the copy fails to start, run this script as root."
  next_port >"$dir/port.new"
  # Private to whoever runs this script: it holds the setup code and the
  # Google client secret. (In a subshell, so nothing written later — the
  # list of sites the web server reads — inherits the restriction.)
  (
    umask 077
    {
      say "# $(host_of "$name") — created $(date -u +%Y-%m-%d). Kept private: it holds the setup code."
      say "ROLO_HOSTED=1"
      say "ROLO_ALLOWED_ORIGINS=$(host_of "$name")"
      say "ROLO_SETUP_TOKEN=$code"
      [ -n "${GOOGLE_CLIENT_ID:-}" ] && say "GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID"
      [ -n "${GOOGLE_CLIENT_SECRET:-}" ] && say "GOOGLE_CLIENT_SECRET=$GOOGLE_CLIENT_SECRET"
      true
    } >"$dir/copy.env"
  )
  mv "$dir/port.new" "$dir/port"

  start_copy "$name" current
  if ! wait_healthy "$name"; then
    die "the copy was created but did not come up. Look at: $DOCKER logs $(container "$name")"
  fi
  reload_proxy

  local scheme="https"
  [ "$TLS" = "off" ] && scheme="http"
  say ""
  say "Done. Send them these two things, separately if you can:"
  say "  Address:     $scheme://$(host_of "$name")"
  say "  Setup code:  $code"
  say "They open the address, type the code, and choose their own password."
  if [ -n "${GOOGLE_CLIENT_ID:-}" ]; then
    say ""
    say "Before they can connect Google, in Google Cloud Console:"
    say "  1. Credentials → your OAuth client → Authorised redirect URIs → add"
    say "       $scheme://$(host_of "$name")/api/google/callback"
    say "  2. If the app is still in Testing: Audience → Test users → add their Google address."
  fi
}

cmd_list() {
  need_domain
  local name state health size
  printf '%-16s %-40s %-10s %-9s %s\n' NAME ADDRESS STATE HEALTH DATA
  for name in $(copies); do
    state="$("$DOCKER" inspect -f '{{.State.Status}}' "$(container "$name")" 2>/dev/null || echo "absent")"
    if healthy "$name"; then health="ok"; else health="NOT OK"; fi
    size="$(du -sh "$(copy_dir "$name")/data" 2>/dev/null | cut -f1 || echo "?")"
    printf '%-16s %-40s %-10s %-9s %s\n' "$name" "$(host_of "$name")" "$state" "$health" "$size"
  done
}

cmd_upgrade() {
  need_domain
  say "Building the new image…"
  "$DOCKER" build -q -t "$IMAGE:next" "$REPO" >/dev/null
  local name dir stamp done_count=0
  stamp="$(date -u +%Y%m%d-%H%M%S)"
  for name in $(copies); do
    dir="$(copy_dir "$name")"
    say "→ $name"
    stop_copy "$name"
    # The copy is stopped, so its database file is whole: keep one from
    # just before the new version first opens it.
    if [ -f "$dir/data/rolo.db" ]; then
      mkdir -p "$dir/data/backups"
      cp "$dir/data/rolo.db" "$dir/data/backups/before-upgrade-$stamp.db" 2>/dev/null || true
    fi
    start_copy "$name" next
    if ! wait_healthy "$name"; then
      say "  did not come up on the new version — putting it back on the old one."
      stop_copy "$name"
      start_copy "$name" current
      if wait_healthy "$name"; then
        say "  back on the old version and answering."
      else
        say "  NOT answering on the old version either. Its database from before the upgrade is $dir/data/backups/before-upgrade-$stamp.db"
      fi
      die "stopped at '$name' after upgrading $done_count. The copies after it were not touched and are still on the old version. See: $DOCKER logs $(container "$name")"
    fi
    done_count=$((done_count + 1))
  done
  # Only now is the new image the one new copies and restarts use.
  "$DOCKER" tag "$IMAGE:next" "$IMAGE:current"
  say "Upgraded $done_count."
}

cmd_backup() {
  need_domain
  local keep="${FLEET_BACKUP_KEEP_DAYS:-14}" name dir stamp out
  stamp="$(date -u +%Y%m%d)"
  mkdir -p "$ROOT/backups"
  for name in $(copies); do
    dir="$(copy_dir "$name")/data"
    out="$ROOT/backups/$name-$stamp.tar.gz"
    # The app writes a whole, consistent database file to backups/ every
    # night; that, the attached files, and the key that opens the stored
    # Google tokens are what a restore needs. The live database file is
    # left out on purpose: copied while in use it may not be whole.
    local parts=()
    [ -d "$dir/backups" ] && parts+=("backups")
    [ -d "$dir/attachments" ] && parts+=("attachments")
    [ -f "$dir/secret.key" ] && parts+=("secret.key")
    if [ "${#parts[@]}" -eq 0 ]; then
      say "$name: nothing to pack yet"
      continue
    fi
    tar -czf "$out" -C "$dir" "${parts[@]}"
    chmod 600 "$out"
    say "$name: $out"
  done
  # Old packs go; nothing else in this script removes anything.
  find "$ROOT/backups" -maxdepth 1 -name '*.tar.gz' -mtime "+$keep" -delete 2>/dev/null || true
  say "Copy $ROOT/backups to another machine — a backup on the same disk is not one."
}

cmd_remove() {
  need_domain
  local name="${1:-}"
  [ -n "$name" ] || die "usage: fleet.sh remove <name>"
  local dir
  dir="$(copy_dir "$name")"
  [ -f "$dir/copy.env" ] || die "there is no copy called '$name'."
  stop_copy "$name"
  mkdir -p "$ROOT/removed"
  local aside
  aside="$ROOT/removed/$name-$(date -u +%Y%m%d-%H%M%S)"
  mv "$dir" "$aside"
  reload_proxy
  say "'$name' is stopped and no longer reachable."
  say "Its data was set aside, not deleted: $aside"
  say "Delete that folder yourself once you are sure (they may ask for an export first)."
}

case "${1:-}" in
  init) cmd_init ;;
  add) shift; cmd_add "$@" ;;
  list) cmd_list ;;
  upgrade) cmd_upgrade ;;
  backup) cmd_backup ;;
  remove) shift; cmd_remove "$@" ;;
  proxy) reload_proxy; say "Front door updated: $(copies | wc -l | tr -d ' ') copies." ;;
  *)
    say "usage: fleet.sh init | add <name> | list | upgrade | backup | remove <name> | proxy"
    exit 2
    ;;
esac
