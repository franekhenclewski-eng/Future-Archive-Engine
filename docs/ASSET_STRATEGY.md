# Asset & storage strategy

## What lives where

| Kind | Location | In git? | Why |
|---|---|---|---|
| Specs, scripts, concepts, approvals, run history | `projects/<id>/` | **yes** | Small text, the creative record |
| Code-generated geometry, textures, SFX, music | generated at render time | no (code is) | Deterministic from code + seed — storing them adds nothing |
| Fonts (OFL / Apache) | `assets/fonts/` + `assets/fonts/licenses/` | **yes** | Small, licence verified, required for identical captions |
| Recorded narration | `projects/<id>/voice/*.wav` | small: yes; large: external | Usually < 1 MB per film; move to object storage if it grows |
| Runtime bundle | `dist/runtime/` | no | Rebuilt automatically from a source hash |
| Shot intermediates, audio stems, final MP4, QC previews, logs | `output/<id>/` | **no** (.gitignore) | Large, reproducible |
| Run state / cache keys | `output/<id>/state.json` | no | Container-local cache |
| Contact sheet of a released film | `docs/*.jpg` | yes (≤ 300 KB) | Lets reviewers see results from the repo |

## Sizes (ARCHIVE 001, final quality)

Shot intermediates (x264 CRF 12) ≈ tens of MB in total; final MP4 ≈ 10–20 MB; audio stems ≈ 50 MB (WAV).
A full `output/<id>` is ~100 MB — fine for a session, not for git.

## Keeping finished films

Cloud containers are ephemeral. To keep a film:
1. Download it from the session (the CLI prints the path), or
2. publish it to object storage / a release asset (needs an account the user chooses — not configured), or
3. re-render: same spec + same commit ⇒ same frames (≈ 12 min).

Option 3 is always available, which is why heavy outputs are not committed.

## Third-party assets (future)

If a model, texture or sound is ever imported it must be CC0/CC-BY or similarly verifiable, stored under
`assets/<kind>/<name>/` with `LICENSE` and `SOURCE.md` (URL, author, licence, date), and be < 5 MB; bigger
assets go to Git LFS or object storage with a manifest committed instead.
