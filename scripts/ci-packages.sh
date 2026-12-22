#!/usr/bin/env bash
# Installs Ubuntu packages on a CI runner:  scripts/ci-packages.sh [--limit=<seconds>] <package>...
#
# Index and download, the part that waits for a mirror, run in up to three attempts of at most <seconds> (default 100)
# each, so a connection that hangs costs one attempt and not the job. The normal run takes 16 to 48 s in all; on
# 2026-12-22 one hung for the six minutes the step has, without a line of output. The installation itself runs once,
# without a limit: it reads the downloaded files, and dpkg must not be stopped halfway.
set -euo pipefail

limit=100
if [[ "${1:-}" =~ ^--limit=([1-9][0-9]*)$ ]]; then
  limit="${BASH_REMATCH[1]}"
  shift
fi
[ "$#" -gt 0 ] || { echo "usage: scripts/ci-packages.sh [--limit=<seconds>] <package>..." >&2; exit 2; }
for p in "$@"; do
  [[ "$p" =~ ^[a-z0-9][a-z0-9+.-]*$ ]] || { echo "not a package name: $p" >&2; exit 2; }
done

attempts=3
for ((n = 1; n <= attempts; n++)); do
  # shellcheck disable=SC2016 # "$@" is the inner shell's
  if sudo timeout --kill-after=5 "$limit" sh -c 'apt-get update -q && apt-get install -y -q --download-only "$@"' sh "$@"; then
    sudo apt-get install -y -q --no-download "$@"
    exit 0
  fi
  echo "::warning::package download: attempt $n of $attempts failed or did not finish within $limit s"
done
echo "::error::the packages could not be downloaded in $attempts attempts: $*"
exit 1
