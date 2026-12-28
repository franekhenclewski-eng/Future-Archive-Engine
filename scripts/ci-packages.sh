#!/usr/bin/env bash
# Installs Ubuntu packages on a CI runner:  scripts/ci-packages.sh [--limit=<seconds>] [--most=<seconds>] <package>...
#
# Index and download, the part that waits for a mirror, run in attempts of at most <seconds> (default 100) each, so a
# connection that hangs costs one attempt and not the job: three attempts that bring nothing fail the step. An attempt
# that brought something does not count: apt goes on from the files it has, until <most> (default ten minutes) after the
# start, when the attempt that then runs is stopped as well. The normal run takes 16 to 48 s; on 2026-12-22 one hung for
# the six minutes the step had, without a line of output, and on 2026-12-28 a mirror gave 0.35 MB/s, for which three
# attempts were too short. Recommended packages stay out: a speech model and drivers for video cards, about 40 of 94 MB,
# which no test uses. The installation itself runs once, without a limit: it reads the downloaded files, and dpkg must
# not be stopped halfway.
set -euo pipefail

limit=100
most=600
while [[ "${1:-}" =~ ^--(limit|most)=([1-9][0-9]*)$ ]]; do
  if [ "${BASH_REMATCH[1]}" = limit ]; then limit="${BASH_REMATCH[2]}"; else most="${BASH_REMATCH[2]}"; fi
  shift
done
[ "$#" -gt 0 ] || { echo "usage: scripts/ci-packages.sh [--limit=<seconds>] [--most=<seconds>] <package>..." >&2; exit 2; }
for p in "$@"; do
  [[ "$p" =~ ^[a-z0-9][a-z0-9+.-]*$ ]] || { echo "not a package name: $p" >&2; exit 2; }
done

attempts=3
# the bytes that apt has on disk so far: index, packages and the part of a package that it was stopped in
have() { { sudo du -scb /var/lib/apt/lists /var/cache/apt/archives 2>/dev/null || true; } | tail -n 1 | cut -f 1; }

before="$(have)"
n=0
while [ "$n" -lt "$attempts" ] && left=$((most - SECONDS)) && [ "$left" -gt 0 ]; do
  if [ "$left" -gt "$limit" ]; then left="$limit"; fi
  # shellcheck disable=SC2016 # "$@" is the inner shell's
  if sudo timeout --kill-after=5 "$left" sh -c 'apt-get update -q && apt-get install -y -q --no-install-recommends --download-only "$@"' sh "$@"; then
    sudo apt-get install -y -q --no-install-recommends --no-download "$@"
    exit 0
  fi
  now="$(have)"
  if [ "${now:-0}" -gt "${before:-0}" ]; then
    echo "::notice::package download: not finished within $left s, but it goes on ($(((now - before) / 1000)) kB more)"
  else
    n=$((n + 1))
    echo "::warning::package download: attempt $n of $attempts failed or did not finish within $left s"
  fi
  before="$now"
done
echo "::error::the packages could not be downloaded in $SECONDS s: $*"
exit 1
