# Asset & storage strategy

## What lives where

| Kind | Location | In git? | Why |
|---|---|---|---|
| Specs, scripts, concepts, approvals, run history | `projects/<id>/` | **yes** | Small text, the creative record |
| Code-generated geometry, textures, SFX, music | generated at render time | no (code is) | Deterministic from code + seed — storing them adds nothing |
| Fonts (SIL OFL-1.1; [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)) | `assets/fonts/` + `assets/fonts/licenses/` | **yes** | Small, licence verified, required for identical captions |
| Recorded narration | `projects/<id>/voice/*.wav` | small: yes; large: external | Usually < 1 MB per film; move to object storage if it grows |
| Runtime bundle | `dist/runtime/` | no | Rebuilt automatically from a source hash |
| Local ML models (Kokoro-82M TTS, Whisper base.en ASR; Apache-2.0) | `assets/cache/hf/` | **no** (.gitignore) | ~620 MB; downloaded once with `fae models fetch` from the Hugging Face repos named in `src/integrations/models/models.ts` (licence recorded there) |
| Look-dev sheets of films in progress | `docs/lookdev-*.jpg` | yes (≤ 300 KiB, see below) | Preview stills, labelled as look-dev, not renders |
| Shot intermediates, audio stems, final MP4, QC previews, logs | `output/<id>/` | **no** (.gitignore) | Large, reproducible |
| Run state / cache keys | `output/<id>/state.json` | no | Container-local cache |
| Third-party resources prepared for later roadmap stages (tools, models, reference data, CC0 textures) | `assets/cache/resources/<id>/` | **no** (.gitignore) | about 1.46 GB (1 456 990 756 bytes; 30 resources, 40 files); pinned by SHA-256 in `config/resources.json`, restored by `scripts/fetch-resources.sh`; licences in [resources/RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md); none is used by a film yet |
| Contact sheet of a released film | `docs/*.jpg` | yes (≤ 300 KiB, see below) | Lets reviewers see results from the repo |

## Images in `docs/`

Every tracked JPEG or PNG under `docs/` is at most **300 KiB = 307,200 bytes**; `tests/docs-images.test.ts` enforces
it. Four sheets from 2026-12-04, shown in [character-visual/06-iteration-2.md](character-visual/06-iteration-2.md),
are allowlisted by name in that test. They were added before the rule covered every image under `docs/` (the
earlier "≤ 300 KB" rows above named only film contact sheets and look-dev sheets):

| File | Bytes |
|---|---|
| `docs/character-visual/motion-sheet-iter2.jpg` | 409,849 |
| `docs/character-visual/walk-4view-iter2.jpg` | 352,517 |
| `docs/character-visual/engine-benchmark-A.jpg` | 324,927 |
| `docs/character-visual/comparison-iter2.jpg` | 313,798 |

Do not add to the list: make a new sheet smaller instead (narrower, or a lower JPEG quality; `make_sheet.py` in
`poc/character-visual/tools/` writes small sheets). When one of these four is re-encoded under the limit or removed,
its entry must go too: the test fails on an entry that no longer matches an oversized image. Across the whole
repository, `tests/repo-hygiene.test.ts` refuses any tracked file over 1 MiB.

## Sizes (ARCHIVE 001, measured 2026-12-04)

| `output/<id>/…` | Size | What |
|---|---|---|
| `shots/` | 572 MB | shot intermediates (x264 CRF 12), final and preview qualities together — the render cache |
| `audio/` | 78 MB | mix and stems (WAV), narration takes, cue sheet |
| `final/` | 110 MB | `<id>.mp4` (final, 45 MB) and `<id>.preview.mp4` (70 MB; preview frames are upscaled, which costs bits) |
| `qc/` | 0.4 MB | report, contact sheet, thumbnail, waveform — of the **last** run only |

About 760 MB per film: fine for a session, never for git.

## Drafts, previews and finals; what to keep

- **Names say the quality:** `final/<id>.mp4` is final quality only; drafts and previews are
  `final/<id>.draft.mp4` and `final/<id>.preview.mp4`. Every run's history entry in `production.json` records the
  quality, the spec hash, whether the script was approved (unapproved drafts are labelled UNAPPROVED), the
  narration provider, the engine versions and the MP4's sha256.
- **`qc/` holds the last run only;** each version directory keeps its own copy (below). A production without
  catalogue versions (films made before the catalogue) still gets batch 1's package when delivered:
  `npm run fae -- deliver <id>` → `output/<id>/delivery/<quality>-<runId>/` with the MP4, captions, QC report,
  contact sheet, audio report, spec and script, config snapshot, timing, the four states, the limitations and a
  `manifest.json` with every file's sha256. Every file but the MP4 is the package's own copy; the MP4 is hard-linked.
  Deliver refuses a film whose bytes differ from the recorded sha256, before and again once it is in the package,
  or a QC report that belongs to another file. Delivered again, this package is rewritten (a known limitation).
  `npm run fae -- deliver --verify <dir>` re-hashes any package against its `manifest.json` and exits 1 on a
  changed, missing or extra file; run it before you hand a package on.
- **Retention in a session:**
  - keep `shots/` while you iterate: it is what makes re-renders cheap;
  - drafts and previews are disposable once the final exists: after each registration the catalogue keeps the files
    of the newest 5 versions per tier other than final and prunes older ones that are neither approved nor delivered
    (`fae clean <id> versions` does the same on demand); the history keeps every run's record;
  - keep the version directory and the delivery package of a final until the film is retrieved and confirmed.
- **Freeing space:** `npm run fae -- clean <id>` shows what each category would free (kept frames once their shot
  verified, stale shot files, old unpinned versions, confirmed outbox staging); name the categories to remove them.
  `output/<id>/shots/` is the largest part (the next run re-renders every shot). Never delete
  `projects/<id>/production.json` or `projects/<id>/catalogue.json`: they are the record.

## Keeping finished films

Stage III Part VI (global stage 4) gave every film a place and a record; the files themselves still live only in
`output/` (or in `FAE_OUTPUT_DIR`), which a cloud container does not keep.

- **Versions.** Every run that reaches `register` adds a read-only version directory
  `output/<id>/outputs/v<NNNN>-<quality>/`: the film (a hard link, or a copy where the file system has none), its
  captions, the derived preview and poster, the QC report with its contact sheet, thumbnail and waveform,
  `render-report.json`, `render-config.json`, `validation.json` and a `manifest.json`
  ([production/adr/ADR-040-output-catalogue.md](production/adr/ADR-040-output-catalogue.md)). The catalogue
  `projects/<id>/catalogue.json` is committed and holds each version's hashes, status and history, so the hash of an
  approved film is in git even when its bytes are gone. Finals and pinned versions (approved, or delivered at least
  once) are never pruned. A version whose directory is gone cannot be approved or delivered until it is made again.
- **Deliveries.** `fae deliver` builds a package `delivery/v<NNNN>-<time>-<6 hex>/` from a version and never rewrites
  it. A transport stages it: `local` (a folder on this machine), `outbox` (an agent session sends the files as file
  cards or an artifact) or `github-artifact` (the CI `delivery` job). The catalogue records each delivery as `staged`;
  a receipt (`sent`, `automated`) and a person's confirmation (`user-confirmed`) are separate records
  ([production/adr/ADR-041-delivery-transports.md](production/adr/ADR-041-delivery-transports.md),
  [HOWTO.md](HOWTO.md#deliver-a-version-and-confirm-it-arrived)). A production counts as delivered only once an
  approved version has a delivery whose retrieval was verified: `automated` (a program checked the manifest and
  decoded the film) or `user-confirmed` (a person retrieved and played it). A `staged` or `sent` delivery is not a
  retrieval.
- **Kept frames.** `config/render.json` `frames.persist` is `png` for every tier since 2026-12-21 (ADR-037, amendment
  2026-12-21): Three.js frames are written as PNG files under `output/<id>/frames/` (git-ignored) and the shot is
  encoded from them; `--frames none` pipes them into the encoder for one run. `frames.retain` says how long they stay:
  `until-shot-verified` (the default) releases a shot's frames once its encode is verified; `until-delivered` and
  `always` keep more. The default retention for final quality is the owner's open decision P6-O3
  ([engine-evaluation/PART6_DECISIONS.md](engine-evaluation/PART6_DECISIONS.md)); the recommendation is
  `until-shot-verified` (≈ 1.8 GB peak per film, against ≈ 5–6 GB for `until-delivered`).
- **ARCHIVE 001–003.** Their catalogue is the untracked `output/<id>/catalogue.local.json`. When one of their finals is
  approved, its entry (hashes and paths) is also written to `projects/<id>/catalogue.json`, to be committed; drafts and
  finals in review never are. Their derived preview and poster are made and stay outside git, and their films never
  carry `fae_*` MP4 tags, which change a film's bytes: the validator refuses the opt-in (P6-O2, decided 2026-12-22).
- **The public repository carries no film.** Only the small JPEG sheets in `docs/` are committed. The CI `delivery`
  job uploads the delivery record, `manifest.json` and the QC report, no film, because a public repository's
  artifacts can be downloaded by anyone; the film is BLOCKED (public repository) until the owner decides (security
  owner actions O5 and O8, [security/PUBLIC_REPOSITORY_SECURITY.md](security/PUBLIC_REPOSITORY_SECURITY.md)). The
  `draft-film` job still uploads its scratch-narration draft film until O5 is decided.
- **Re-render.** The same spec and the same commit give the same frames (≈ 20–25 min at final quality on 4 vCPU).
  Each run's engine version (git commit, runtime bundle hash) is recorded in `production.json`, so the exact code
  that produced a film can always be checked out again. This is why heavy outputs are not committed.

## Third-party assets (future)

If a model, texture or sound is ever imported it must be CC0/CC-BY or similarly verifiable, stored under
`assets/<kind>/<name>/` with `LICENSE` and `SOURCE.md` (URL, author, licence, date), and be < 5 MB; bigger
assets go to Git LFS or object storage with a manifest committed instead.
