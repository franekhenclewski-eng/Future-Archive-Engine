#!/usr/bin/env bash
# Retrieve the artifacts of a CI delivery run and check them (docs/production/SCENARIO_H.md, T-github-artifact steps 2-4;
# docs/production/adr/ADR-041-delivery-transports.md):
#
#   2. list the run's artifacts (gh api), with their size, SHA-256 digest and expiry;
#   3. download each zip into a new empty directory and compare its SHA-256 with the digest the API gives;
#   4. unzip each into its own new directory and check what it holds:
#      - the film package (a private repository): `fae deliver --verify` (re-hash against manifest.json, full decode of
#        the media), `fae catalogue verify-file` of the film against the manifest, and the frame at 50 % extracted to
#        look at;
#      - the manifest and QC report only (a public repository): the QC report re-hashed against the manifest; the film
#        is BLOCKED (public repository), never reported as retrieved.
#
# It prints the `fae catalogue receipt` line for the delivery the run recorded (in the runner's catalogue), and ends with
# `result=VERIFIED` (a film package checked), `result=BLOCKED` (manifest and QC report checked, no film) or
# `result=FAILED` (exit 1). Nothing here records a person's retrieval: only `fae catalogue confirm` does.
#
# Usage: scripts/fetch-delivery-artifact.sh [--prefix=<artifact name prefix>] <run id> <new out dir>
#        scripts/fetch-delivery-artifact.sh --check-dir=<unzipped artifact dir>     step 4 only, on a directory
#   --prefix  which artifacts of the run to fetch (default: delivery-, the delivery job's)
# The out dir is created only when its parent exists. Needs: gh (signed in, run inside the repository's checkout or
# with GH_REPO=<owner>/<repo>), sha256sum, unzip, ffprobe and ffmpeg, and this checkout's npm dependencies.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="usage: $0 [--prefix=<name prefix>] <run id> <new out dir> | --check-dir=<dir>"
fae() { (cd "$ROOT" && npm run -s fae -- "$@"); }

RESULT=VERIFIED
CHECKED=0
fail() {
  echo "FAILED: $*" >&2
  RESULT=FAILED
}

# step 4 on one unzipped artifact: NAME DIR FRAMES_DIR. Sets RESULT (BLOCKED, FAILED) and counts the manifests it checked.
check_dir() {
  local name="$1" dir="$2" frames="$3" film dur half
  if [[ ! -f "$dir/manifest.json" ]]; then
    echo "$name: no manifest.json (not a delivery package): $(ls -- "$dir" | head -5 | tr '\n' ' ')"
    return 0
  fi
  CHECKED=$((CHECKED + 1))
  film="$(node -e 'const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(m.film?.file ?? "")' "$dir/manifest.json")"
  if [[ -n "$film" && -f "$dir/$film" ]]; then
    # the film package: re-hash, decode, check the film against the manifest, extract the frame at 50 %
    fae deliver --verify "$dir" || fail "$name: deliver --verify failed"
    fae catalogue verify-file "$dir/$film" --manifest="$dir/manifest.json" || fail "$name: catalogue verify-file failed for $film"
    dur="$(ffprobe -v error -show_entries format=duration -of csv=p=0 -- "$dir/$film")"
    half="$(node -e 'console.log((Number(process.argv[1]) / 2).toFixed(3))' "$dur")"
    ffmpeg -hide_banner -nostdin -v error -y -ss "$half" -i "$dir/$film" -frames:v 1 "$frames/$name-frame-50.png" || fail "$name: no frame at $half s"
    echo "$name: the frame at ${half} s of ${dur} s is $frames/$name-frame-50.png (look at it)"
    return 0
  fi
  # no film here. A public repository's artifact holds manifest.json and qc-report.json only; anything more is a film
  # package that lost its film: FAILED, never BLOCKED
  local others
  others="$(cd -- "$dir" && ls -A | grep -vxE 'manifest\.json|qc-report\.json' || true)"
  if [[ -n "$others" ]]; then
    fail "$name: the film ${film:-(manifest.json names none)} is not in the package, which holds other files ($(echo "$others" | head -5 | tr '\n' ' '))"
    return 0
  fi
  # the manifest and QC report only: the QC report against the manifest; the film was not uploaded
  node -e '
    const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
    const dir = process.argv[1];
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const f = (m.files ?? []).find((x) => x.path === "qc-report.json");
    if (!f) { console.error("manifest.json lists no qc-report.json"); process.exit(1); }
    const sha = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, "qc-report.json"))).digest("hex");
    if (sha !== f.sha256) { console.error(`qc-report.json has sha256 ${sha}, not the one manifest.json lists, ${f.sha256}`); process.exit(1); }
    console.log(`qc-report.json matches manifest.json (${m.project} v${m.version}, ${m.quality}; the film ${m.film?.file ?? "(none)"} is not in this artifact)`);
  ' "$dir" || fail "$name: the QC report does not match the manifest"
  [[ "$RESULT" == FAILED ]] || RESULT=BLOCKED
  echo "BLOCKED (public repository): $name holds manifest.json and the QC report only; the film was not uploaded"
}

finish() {
  if [[ "$RESULT" == VERIFIED && "$CHECKED" -eq 0 ]]; then
    echo "no delivery manifest in what was checked: nothing is verified" >&2
    RESULT=FAILED
  fi
  echo "result=$RESULT"
  [[ "$RESULT" != FAILED ]]
}

if [[ "${1:-}" == --check-dir=* ]]; then
  DIR="${1#--check-dir=}"
  [[ -d "$DIR" ]] || {
    echo "$USAGE" >&2
    exit 2
  }
  DIR="$(cd -- "$DIR" && pwd)"
  FRAMES="$(mktemp -d)"
  check_dir "$(basename -- "$DIR")" "$DIR" "$FRAMES"
  finish
  exit $?
fi

PREFIX="delivery-"
if [[ "${1:-}" == --prefix=* ]]; then
  PREFIX="${1#--prefix=}"
  shift
fi
RUN="${1:-}"
OUT="${2:-}"
[[ "$RUN" =~ ^[0-9]{1,20}$ && -n "$OUT" ]] || {
  echo "$USAGE" >&2
  exit 2
}
[[ "$PREFIX" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || {
  echo "invalid --prefix: $PREFIX" >&2
  exit 2
}
# a new, empty directory, whose parent exists: a download is never mixed with older files, nor put somewhere unexpected
if [[ -e "$OUT" ]] && [[ -n "$(ls -A -- "$OUT")" ]]; then
  echo "$OUT is not empty: give a new directory" >&2
  exit 2
fi
[[ -d "$(dirname -- "$OUT")" ]] || {
  echo "$(dirname -- "$OUT") does not exist" >&2
  exit 2
}
mkdir -p -- "$OUT"
OUT="$(cd -- "$OUT" && pwd)"

# step 2: the run's artifacts
LIST="$OUT/artifacts.json"
gh api --paginate "repos/{owner}/{repo}/actions/runs/$RUN/artifacts" --jq '.artifacts[] | {id, name, size_in_bytes, digest, expired, expires_at}' >"$LIST"
echo "artifacts of run $RUN:"
cat "$LIST"
# every field is there ("-" for none): tabs are white space to `read`, so an empty field would shift the others
mapfile -t ROWS < <(PREFIX="$PREFIX" node -e '
  const rows = require("node:fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  for (const a of rows) if (a.name.startsWith(process.env.PREFIX)) console.log([a.id, a.name, a.digest || "-", a.expired ? "expired" : "-", a.expires_at || "-"].join("\t"));
' "$LIST")
if [[ ${#ROWS[@]} -eq 0 ]]; then
  echo "run $RUN has no artifact named ${PREFIX}*" >&2
  echo "result=FAILED"
  exit 1
fi

RECORD=""
for row in "${ROWS[@]}"; do
  IFS=$'\t' read -r ID NAME DIGEST EXPIRED EXPIRES <<<"$row"
  [[ "$ID" =~ ^[0-9]+$ && "$NAME" =~ ^[A-Za-z0-9._-]+$ ]] || {
    fail "unexpected artifact id or name: $ID $NAME"
    continue
  }
  if [[ "$EXPIRED" == expired ]]; then
    fail "$NAME ($ID) has expired ($EXPIRES): it can no longer be retrieved"
    continue
  fi
  if [[ "$DIGEST" == - ]]; then
    fail "$NAME: the API gives no digest, so a download cannot be checked"
    continue
  fi
  # step 3: download and compare the digest
  ZIP="$OUT/$NAME.zip"
  gh api "repos/{owner}/{repo}/actions/artifacts/$ID/zip" >"$ZIP"
  GOT="$(sha256sum -- "$ZIP" | cut -d' ' -f1)"
  WANT="${DIGEST#sha256:}"
  if [[ "$GOT" != "$WANT" ]]; then
    fail "$NAME: the download's sha256 $GOT is not the API digest $WANT"
    continue
  fi
  echo "$NAME ($ID): $(stat -c %s -- "$ZIP") B, sha256 $GOT = the API digest; expires $EXPIRES"
  # step 4: unzip into a new empty directory and check what it holds
  DIR="$OUT/$NAME"
  mkdir -- "$DIR"
  unzip -q -- "$ZIP" -d "$DIR"
  if [[ -f "$DIR/delivery.json" && ! -f "$DIR/manifest.json" ]]; then
    RECORD="$DIR/delivery.json"
    echo "$NAME: the delivery record of the run"
    continue
  fi
  check_dir "$NAME" "$DIR" "$OUT"
done

if [[ -n "$RECORD" ]]; then
  node -e '
    const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const d = r.delivery;
    if (!d) process.exit(0);
    const state = process.argv[2] === "VERIFIED" ? "--state=automated --manifest-verified --decode-ok" : `--state=failed --evidence="${process.argv[2] === "BLOCKED" ? "BLOCKED (public repository)" : "retrieval check failed"}"`;
    console.log(`the run recorded delivery ${d.id} of ${r.project} v${r.version} in the runner catalogue; its receipt there would be:`);
    console.log(`  fae catalogue receipt ${r.project} v${r.version} --delivery=${d.id} ${state} --workflow-run=${process.argv[3]}`);
  ' "$RECORD" "$RESULT" "$RUN"
fi
finish
