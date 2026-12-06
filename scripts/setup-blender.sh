#!/usr/bin/env bash
# Install the pinned Blender versions of config/blender.json (docs/BLENDER_ENVIRONMENT.md).
#
#   scripts/setup-blender.sh            every install a role names (production and generation)
#   scripts/setup-blender.sh 5.0.1      one version
#
# Idempotent: an install whose binary already reports the pinned version is left alone. Archives come only from
# download.blender.org (the config's schema refuses any other host) and are verified against the pinned SHA-256
# before extraction. Downloaded archives stay in ~/.cache/fae/blender for reuse; nothing is deleted.
set -euo pipefail
cd "$(dirname "$0")/.."

want="${1:-}"
cache="${HOME}/.cache/fae/blender"
mkdir -p "$cache"

# version, archive, url, sha256, dir of every install a role uses (or of the one asked for)
plan=$(node -e '
const c = JSON.parse(require("fs").readFileSync("config/blender.json", "utf8"));
const want = process.argv[1];
const used = new Set(Object.values(c.roles));
for (const [v, i] of Object.entries(c.installs)) {
  if (want ? v !== want : !used.has(v)) continue;
  console.log([v, i.archive, i.url, i.sha256, i.dir].join(" "));
}' "$want")

if [ -z "$plan" ]; then
  echo "setup-blender: nothing to install (${want:-no role names an install}; see config/blender.json)" >&2
  exit 1
fi

while read -r version archive url sha dir; do
  if [ -x "$dir/blender" ] && "$dir/blender" --factory-startup -b --version 2>/dev/null | grep -q "^Blender ${version}\b"; then
    echo "setup-blender: ${version} already installed at ${dir}"
    continue
  fi
  case "$url" in https://download.blender.org/release/*) ;; *) echo "setup-blender: refusing ${url}" >&2; exit 1 ;; esac
  if [ ! -f "$cache/$archive" ] || ! echo "${sha}  $cache/$archive" | sha256sum -c --status; then
    echo "setup-blender: downloading ${url}"
    curl -fL --retry 4 --retry-delay 5 -o "$cache/$archive.part" "$url"
    mv "$cache/$archive.part" "$cache/$archive"
  fi
  echo "${sha}  $cache/$archive" | sha256sum -c - || { echo "setup-blender: checksum mismatch for ${archive}" >&2; exit 1; }
  parent=$(dirname "$dir")
  mkdir -p "$parent"
  tar -xJf "$cache/$archive" -C "$parent"
  [ -x "$dir/blender" ] || { echo "setup-blender: ${archive} did not extract to ${dir}" >&2; exit 1; }
  "$dir/blender" --factory-startup -b --version | head -1
done <<<"$plan"
