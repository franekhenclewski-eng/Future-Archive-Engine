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
- **`qc/` holds the last run only.** Package a film you want to keep right after its run:
  `npm run fae -- deliver <id>` → `output/<id>/delivery/<quality>-<runId>/` with the MP4, captions, QC report,
  contact sheet, audio report, spec and script, config snapshot, timing, the four states, the limitations and a
  `manifest.json` with every file's sha256. A package never changes after delivery: every file but the MP4 is the
  package's own copy, because the next run rewrites `qc/` and the captions in place. The MP4 is hard-linked (no
  second copy while the original exists): compose replaces it in `final/` by renaming a new file over it.
  Deliver refuses a film whose bytes differ from the recorded sha256, before and again once it is in the package
  (another run may compose the same quality meanwhile), or a QC report that belongs to another file. `npm run fae -- deliver --verify output/<id>/delivery/<quality>-<runId>` re-hashes a package against its
  `manifest.json` and exits 1 on a changed, missing or extra file; run it before you hand a package on.
- **Retention in a session:**
  - keep `shots/` while you iterate: it is what makes re-renders cheap;
  - drafts and previews are disposable once the final exists — the history keeps their record;
  - keep delivery folders of finals until the film is downloaded or published.
- **Freeing space:** delete `output/<id>/shots/` (the largest part; the next run re-renders every shot) or old
  `delivery/` folders. Never delete `projects/<id>/production.json` — it is the record.

## Keeping finished films

Cloud containers are ephemeral. To keep a film:
1. Download it from the session (the CLI prints the path), or
2. publish it to object storage / a release asset (needs an account the user chooses — not configured), or
3. re-render: same spec + same commit ⇒ same frames (≈ 20–25 min at final quality on 4 vCPU).

Option 3 is always available, which is why heavy outputs are not committed. Each run's engine version (git
commit, runtime bundle hash) is recorded in `production.json`, so the exact code that produced a film can always
be checked out again.

## Third-party assets (future)

If a model, texture or sound is ever imported it must be CC0/CC-BY or similarly verifiable, stored under
`assets/<kind>/<name>/` with `LICENSE` and `SOURCE.md` (URL, author, licence, date), and be < 5 MB; bigger
assets go to Git LFS or object storage with a manifest committed instead.
