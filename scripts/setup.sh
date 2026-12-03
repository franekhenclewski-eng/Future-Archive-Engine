#!/usr/bin/env bash
# Future Archive Engine — environment setup (idempotent, non-interactive).
# Installs ffmpeg if missing, installs npm dependencies, verifies the toolchain.
set -euo pipefail
cd "$(dirname "$0")/.."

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
ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libx264 || missing+=("libx264")
if [ ${#missing[@]} -gt 0 ]; then echo "ffmpeg lacks: ${missing[*]}" >&2; exit 1; fi
echo "· ffmpeg ok ($(ffmpeg -version | head -1 | cut -d' ' -f3))"

npm ci --no-audit --no-fund
if ! node -e "require('playwright').chromium.executablePath()" >/dev/null 2>&1 || [ ! -e "$(node -e "console.log(require('playwright').chromium.executablePath())")" ]; then
  echo "· Chromium for Playwright not found — installing"
  npx playwright install chromium
fi
echo "· chromium ok"
npm run -s build:runtime >/dev/null && echo "· 3D runtime built"
# free local models (Kokoro TTS, Whisper ASR; Apache-2.0) — ~620 MB once, cached in assets/cache/hf (git-ignored)
if npm run -s fae -- models fetch; then echo "· local speech models ready"; else echo "! could not fetch local speech models — films using provider "kokoro" cannot be voiced until they are fetched; retry: npm run fae -- models fetch" >&2; fi
echo "setup complete — try: npm run check && npm run produce:archive-001"
