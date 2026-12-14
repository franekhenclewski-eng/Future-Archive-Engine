#!/usr/bin/env bash
# Install the MPFB add-on (MakeHuman Plugin For Blender) for the optional `mpfb` body-provider comparison
# (docs/character-system/MPFB_ADAPTER.md). The owner approved this GPL-3.0 dependency on 2026-12-06 for evaluation.
#
#   scripts/setup-mpfb.sh
#
# MPFB is GPL-3.0-or-later. It is NOT part of this repository and never committed: the archive is pinned by SHA-256,
# downloaded from extensions.blender.org into ~/.cache/fae/mpfb and installed as a Blender extension into a separate
# extensions directory (~/.cache/fae/blender-extensions, BLENDER_USER_EXTENSIONS), so the user's own Blender setup is
# untouched. Nothing in the FAE pipeline needs it: `mh-skeletal` uses only CC0 MakeHuman assets and FAE code.
# Idempotent: an install whose manifest already names the pinned version is left alone.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=2.0.18
SHA=c075b3e9b94b8e5556a5f03f4653602d02ea306de08126e8f55ed6dee28a2dad
ARCHIVE="add-on-mpfb-v${VERSION}.zip"
URL="https://extensions.blender.org/download/sha256:${SHA}/${ARCHIVE}?repository=%2Fapi%2Fv1%2Fextensions%2F&blender_version_min=4.2.0"
CACHE="${HOME}/.cache/fae/mpfb"
EXT="${FAE_BLENDER_EXTENSIONS:-${HOME}/.cache/fae/blender-extensions}"
mkdir -p "$CACHE" "$EXT"

manifest="$EXT/user_default/mpfb/blender_manifest.toml"
if [ -f "$manifest" ] && grep -q "^version = \"${VERSION}\"" "$manifest"; then
  echo "setup-mpfb: MPFB ${VERSION} already installed in ${EXT}"
  exit 0
fi

if [ ! -f "$CACHE/$ARCHIVE" ] || ! echo "${SHA}  $CACHE/$ARCHIVE" | sha256sum -c --status; then
  echo "setup-mpfb: downloading ${ARCHIVE} from extensions.blender.org"
  curl -fL --retry 4 --retry-delay 5 -o "$CACHE/$ARCHIVE.part" "$URL"
  echo "${SHA}  $CACHE/$ARCHIVE.part" | sha256sum -c --status || { echo "setup-mpfb: checksum mismatch" >&2; exit 1; }
  mv "$CACHE/$ARCHIVE.part" "$CACHE/$ARCHIVE"
fi

BLENDER=$(node -e '
const c = JSON.parse(require("fs").readFileSync("config/blender.json", "utf8"));
console.log(c.installs[c.roles.generation].dir + "/blender");')
BLENDER_USER_EXTENSIONS="$EXT" "$BLENDER" -b --factory-startup --command extension install-file -r user_default -e "$CACHE/$ARCHIVE"
grep -q "^version = \"${VERSION}\"" "$manifest" || { echo "setup-mpfb: install did not produce ${manifest}" >&2; exit 1; }
echo "setup-mpfb: MPFB ${VERSION} installed in ${EXT} (GPL-3.0-or-later; not part of the repository)"
