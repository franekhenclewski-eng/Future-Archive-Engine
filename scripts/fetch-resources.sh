#!/usr/bin/env bash
# Download the pinned third-party resources of config/resources.json into assets/cache/resources/<id>/ (git-ignored).
#
#   scripts/fetch-resources.sh                  every resource
#   scripts/fetch-resources.sh cmudict gitleaks only these ids
#   scripts/fetch-resources.sh --list           ids, sizes and licences, no download
#
# Every file is pinned by SHA-256: a file whose hash differs from the pin is deleted and the script stops; it is never
# used silently. A file already present with the right hash is not downloaded again. Only https URLs are accepted.
# Nothing here installs anything or changes the production runtime: the resources are prepared for later roadmap
# stages (docs/resources/RESOURCE_REGISTRY.md). The cache does not survive a cloud container; re-run this script.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "${1:-}" = "--list" ]; then
  node -e '
const c = JSON.parse(require("fs").readFileSync("config/resources.json", "utf8"));
for (const r of c.resources) {
  const mb = r.files.reduce((s, f) => s + f.bytes, 0) / 1e6;
  console.log(`${r.id.padEnd(24)} ${mb.toFixed(1).padStart(7)} MB  stages ${r.stages.join(",").padEnd(5)} ${r.licence}`);
}'
  exit 0
fi

# id, file name, url, sha256 of every file of the resources asked for (all when none are named)
plan=$(node -e '
const c = JSON.parse(require("fs").readFileSync("config/resources.json", "utf8"));
const want = process.argv.slice(1);
const known = new Set(c.resources.map((r) => r.id));
for (const w of want) if (!known.has(w)) { console.error(`fetch-resources: unknown id ${w}`); process.exit(2); }
for (const r of c.resources) {
  if (want.length && !want.includes(r.id)) continue;
  for (const f of r.files) console.log([r.id, f.name, f.url, f.sha256].join(" "));
}' "$@")

cache="assets/cache/resources"
mkdir -p "$cache"
while read -r id name url sha; do
  case "$url" in https://*) ;; *) echo "fetch-resources: refusing non-https url ${url}" >&2; exit 1 ;; esac
  case "$name" in */* | .* | "") echo "fetch-resources: refusing file name ${name}" >&2; exit 1 ;; esac
  dir="$cache/$id"
  out="$dir/$name"
  mkdir -p "$dir"
  if [ -f "$out" ] && echo "${sha}  ${out}" | sha256sum -c --status; then
    echo "fetch-resources: ${id}/${name} present"
    continue
  fi
  echo "fetch-resources: downloading ${id}/${name}"
  curl -fsSL --retry 4 --retry-delay 5 -o "${out}.part" "$url"
  if ! echo "${sha}  ${out}.part" | sha256sum -c --status; then
    echo "fetch-resources: sha256 mismatch for ${id}/${name} (upstream changed?): refusing it" >&2
    rm -f -- "${out}.part"
    exit 1
  fi
  mv -- "${out}.part" "$out"
done <<<"$plan"
echo "fetch-resources: done (${cache})"
