#!/usr/bin/env bash
# Put walklab views side by side into one review video (12 fps when rendered every 2nd frame).
# Usage: assemble_views.sh DIR OUT.mp4 FPS VIEW1 [VIEW2 ...]
set -euo pipefail
dir=$1; out=$2; fps=$3; shift 3
inputs=(); filter=""; i=0
for v in "$@"; do
  inputs+=(-framerate "$fps" -pattern_type glob -i "$dir/${v}_*.png")
  filter+="[$i:v]"
  i=$((i + 1))
done
ffmpeg -v error -y "${inputs[@]}" -filter_complex "${filter}hstack=inputs=$i,format=yuv420p" -c:v libx264 -preset veryfast -crf 23 "$out"
echo "wrote $out"
