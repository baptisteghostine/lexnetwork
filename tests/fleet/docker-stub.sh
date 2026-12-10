#!/usr/bin/env bash
# A stand-in for `docker`, for tests/fleet/fleet.test.ts. It remembers
# which images and containers "exist" as files under $STUB_STATE and
# writes every call to $STUB_STATE/calls.log. A container is unhealthy
# when "<name>:<tag>" is a line of $STUB_STATE/unhealthy.
set -euo pipefail
S="$STUB_STATE"
mkdir -p "$S"
printf '%s\n' "$*" >>"$S/calls.log"
cmd="$1"; shift
case "$cmd" in
  network)
    sub="$1"; shift
    if [ "$sub" = "inspect" ]; then [ -f "$S/net-$1" ]; else touch "$S/net-$1"; fi ;;
  build)
    while [ "$#" -gt 0 ]; do
      if [ "$1" = "-t" ]; then touch "$S/img-${2//[:\/]/_}"; shift; fi
      shift
    done ;;
  tag) [ -f "$S/img-${1//[:\/]/_}" ] && touch "$S/img-${2//[:\/]/_}" ;;
  image) shift; [ -f "$S/img-${1//[:\/]/_}" ] ;;
  run)
    name=""; last=""
    while [ "$#" -gt 0 ]; do
      [ "$1" = "--name" ] && name="$2"
      last="$1"; shift
    done
    printf '%s' "${last##*:}" >"$S/c-$name"
    echo "fake-container-id" ;;
  stop) [ -f "$S/c-$1" ] ;;
  rm) rm -f "$S/c-$1" ;;
  inspect)
    fmt=""
    if [ "$1" = "-f" ]; then fmt="$2"; shift 2; fi
    [ -f "$S/c-$1" ] || exit 1
    [ -n "$fmt" ] && echo "running" || echo "{}" ;;
  exec)
    name="$1"; shift
    [ -f "$S/c-$name" ] || exit 1
    if [ "$1" = "node" ]; then
      tag="$(cat "$S/c-$name")"
      if [ -f "$S/unhealthy" ] && grep -qx "${name#rolo-}:$tag" "$S/unhealthy"; then exit 1; fi
    fi ;;
  logs) : ;;
  *) echo "docker-stub: unexpected command $cmd" >&2; exit 64 ;;
esac
