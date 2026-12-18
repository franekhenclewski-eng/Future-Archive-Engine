#!/usr/bin/env bash
# Future Archive Engine — environment setup (idempotent, non-interactive).
# Installs ffmpeg if missing, installs npm dependencies, verifies the toolchain.
set -euo pipefail
cd "$(dirname "$0")/.."
# Node must satisfy package.json engines.node, written ">=MAJOR[.MINOR[.PATCH]]" (vitest 5 and vite 8 need 22.12+).
# The file is read as JSON, never with require: that runs a package.json/index.js or a package.json.js as code, and
# this runs before the dependency gate
node -e 'const m=/^>=(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(JSON.parse(require("fs").readFileSync("package.json","utf8")).engines.node),v=process.versions.node.split(".").map(Number);process.exit(m&&(v[0]-m[1]||v[1]-(m[2]??0)||v[2]-(m[3]??0))>=0?0:1)' 2>/dev/null \
  || { echo "Node $(node --version 2>/dev/null || echo 'not found') does not satisfy package.json engines.node ($(grep -o '"node": *"[^"]*"' package.json)): install a Node version in that range" >&2; exit 1; }

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "· installing ffmpeg"
  if command -v apt-get >/dev/null 2>&1; then
    SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
    $SUDO apt-get update -qq && $SUDO apt-get install -y -qq ffmpeg
  else
    echo "ffmpeg not found and apt-get unavailable — install ffmpeg ≥ 6 manually" >&2; exit 1
  fi
fi

missing=()
filters="$(ffmpeg -hide_banner -filters 2>/dev/null)"
for f in subtitles flite rubberband xfade ebur128 blackdetect signalstats atempo; do
  grep -qE "^ [A-Z.|]+ $f " <<<"$filters" || missing+=("$f")
done
# read the whole list first, as for the filters: under pipefail, `ffmpeg | grep -q` fails whenever grep exits at its
# first match while ffmpeg still writes (SIGPIPE), and libx264 was then reported missing although it is there
encoders="$(ffmpeg -hide_banner -encoders 2>/dev/null || true)"
grep -q libx264 <<<"$encoders" || missing+=("libx264")
if [ ${#missing[@]} -gt 0 ]; then echo "ffmpeg lacks: ${missing[*]}" >&2; exit 1; fi
echo "· ffmpeg ok ($(ffmpeg -version | head -1 | cut -d' ' -f3))"

# the dependency gate before the install, as in CI: `npm ci` runs install scripts, so a lock or package.json that
# breaks a rule must not reach it (docs/DEPENDENCIES.md). --check-lock leaves out the docs/DEPENDENCIES.md check.
# Plain node, never `npm run`: npm applies the project .npmrc to `npm run`, whose script-shell or node-options would
# replace the gate or load code into it; node reads no .npmrc, and the gate itself checks that file
node scripts/deps-report.mjs --check-lock >/dev/null || { echo "dependency gate failed (node scripts/deps-report.mjs --check-lock): not running npm ci" >&2; exit 1; }
echo "· dependency gate ok"
npm ci --no-audit --no-fund
if ! node -e "require('playwright').chromium.executablePath()" >/dev/null 2>&1 || [ ! -e "$(node -e "console.log(require('playwright').chromium.executablePath())")" ]; then
  echo "· Chromium for Playwright not found — installing"
  npx playwright install chromium
fi
echo "· chromium ok"
npm run -s build:runtime >/dev/null || { echo "runtime build failed (npm run build:runtime): renders need dist/runtime" >&2; exit 1; }
echo "· 3D runtime built"
# free local models (Kokoro TTS, Whisper ASR; Apache-2.0) — ~620 MB once, cached in assets/cache/hf (git-ignored)
if npm run -s fae -- models fetch; then echo "· local speech models ready"; else echo "! could not fetch local speech models — films using provider "kokoro" cannot be voiced until they are fetched; retry: npm run fae -- models fetch" >&2; fi
echo "setup complete — try: npm run check && npm run fae -- engines"
