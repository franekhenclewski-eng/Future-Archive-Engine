#!/usr/bin/env bash
# Render benchmark matrix on one scene (same build, camera, lights): Cycles and Eevee at several settings.
# Usage: bench_render.sh [SCENE] [RES] [FRAME]    e.g. bench_render.sh A 0.5 1
# Writes output/poc-character/bench/<scene>_<config>/still_fNNN.png and appends timings to bench/results.tsv.
set -euo pipefail
cd "$(dirname "$0")/../../.."
B=${BLENDER:-/opt/blender-4.5.17-linux-x64/blender}
SCENE=${1:-A}
RES=${2:-0.5}
FRAME=${3:-1}
OUTDIR=output/poc-character/bench
mkdir -p "$OUTDIR"
run() {
  local name=$1; shift
  local log="$OUTDIR/${SCENE}_${name}.log"
  EGL_PLATFORM=surfaceless "$B" -b --factory-startup --python poc/character-visual/blender/scenes.py -- \
    --scene "$SCENE" --mode still --frame "$FRAME" --res "$RES" --out "_bench_${name}" "$@" >"$log" 2>&1 || true
  local t
  t=$(grep -E '^RENDER' "$log" | awk '{print $2}' | tr -d s)
  printf '%s\t%s\t%s\t%s\t%s\n' "$SCENE" "$RES" "$name" "${t:-FAILED}" "$*" | tee -a "$OUTDIR/results.tsv"
}
CONFIGS=${CONFIGS:-"cycles128 cycles32 cycles16nohaze cycles32fastvol eevee64 eevee16 eevee8draft"}
for c in $CONFIGS; do
  case $c in
    cycles128) run "$c" --engine cycles --samples 128 ;;
    cycles32) run "$c" --engine cycles --samples 32 ;;
    cycles16nohaze) run "$c" --engine cycles --samples 16 --nohaze ;;
    cycles32fastvol) run "$c" --engine cycles --samples 32 --volstep 4 ;;
    eevee64) run "$c" --engine eevee --samples 64 --quality high ;;
    eevee16) run "$c" --engine eevee --samples 16 --quality standard ;;
    eevee8draft) run "$c" --engine eevee --samples 8 --quality draft ;;
  esac
done
