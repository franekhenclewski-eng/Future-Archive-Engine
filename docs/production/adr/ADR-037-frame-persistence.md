# ADR-037. Frame persistence, frame manifests v2, resume compatibility keys and the PNG intermediate

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 4 (group GA). Default off: every tier of
`frames.persist` in `config/render.json` stays `none`, so a Three.js shot still streams its frames into the encoder and
the output of every existing production is unchanged. Cycles keeps its frames as before, now through the shared library,
and its intermediates are the bytes the Cycles backend made before (shown on a real shot, see "A real Cycles shot").
Turning a tier on is left to a later package, after its gates (see "Consequences").

## Problem

- A Three.js shot pipes its PNG frames from Chromium into ffmpeg (`image2pipe`) and keeps nothing. An interrupted shot
  starts again at frame 0 (at final quality, about 3 s a frame on 4 vCPU, a 135-frame shot loses up to about 7 minutes),
  and one bad frame cannot be rendered again on its own.
- The Cycles backend kept its frames (`src/engines/cycles/resume.ts`, a `frames.json` of version 1: key, size, and the
  hash and size of each frame), with gaps:
  - a changed key discarded every frame silently: the log did not say which input changed;
  - `recordFrame(dir, frame)` recorded into whatever manifest the folder held. A render whose folder another run had
    prepared again for another key recorded its frame into that key's set: two configurations in one shot;
  - the manifest was rewritten after every frame, through one temporary name (`frames.json.tmp`) for every writer;
  - a frame that failed was not tracked, and the PNG check covered the size only (not the bit depth or colour type);
  - the encode wrote `<shot>.mp4.partial.mp4`, one name for every run.
- The brief makes frames → encode the workflow (§8.1) and asks for an explicit rule before source frames are deleted
  (§11.1).

## Alternatives

1. **Keep streaming; resume a shot from frame 0.** No disk cost. An interruption at final costs the whole shot, and a
   frame cannot be rendered again on its own.
2. **Keep frames per backend** (Cycles' version-1 manifest, a second format for Three.js). Two implementations of the
   same guards, which drift apart.
3. **One frames library for both backends, a versioned manifest whose key is the authority, an encode from the
   validated files, and a per-tier switch that stays off until the gates pass.** Chosen.

## Decision

### The library and the manifest

- `src/lib/media/frames.ts` imports only `core` (the area rule of `tests/architecture.test.ts`): the quality is a plain
  string there, and the caller verifies the encoded file. It holds the manifest, the key checks, the frame writes, the
  sequence validation and the read-only inspection for both backends.
- `src/engines/cycles/resume.ts` is a shim. It re-exports `FRAME_MANIFEST`, `frameName`, `frameKey`, `glbContentHash`,
  `pngComplete` and `readManifest`, and keeps wrappers with the old signatures, `prepareFrames(dir, key, total, width,
  height)` and `recordFrame(dir, frame)`. `tests/cycles-resume.test.ts` passes unchanged.
- **Manifest `fae.frames/2`** (`frames.json`): `key` (the authority), `facts` (the inputs of the key, readable; used for
  diagnostics only, never to decide a reuse), `backend`, `shot`, `quality`, `width`, `height`, `fps`, `total`,
  `format: png`, `bitDepth: 8` and `channels` (`rgb` for Cycles, `rgba` for the Three.js canvas), `colour:
  srgb-display`, per frame `{sha256, bytes, runId, ms?}`, per failed frame `{error, attempts, at}`, the `runs` that
  wrote into the set, and `released` once retention deleted the frames.
- A version-1 file is read and upgraded in memory: its records are kept (run `v1`), it declares no PNG layout and no
  inputs. A file of any other schema is not trusted: the folder is treated as having no manifest. In a version-2 file,
  an entry of the wrong type (a frame or failure record, a recorded input, a release) counts as absent.

### Keys: when two frames are compatible

- **Three.js** (frames in `output/<id>/frames/<quality>/<shot>/`):
  `hashJson({v: 1, shotKey, payloadHash, renderFrames, size: [w, h], format: 'png', depth: 8, channels: 'rgba',
  browser: {chromium, gl}})`.
  - `shotKey` is the shot intermediate's key (visual fields, cast, runtime bundle, quality, fps, seed, identity models).
  - `payloadHash` (`payloadHashOf` in `src/engines/render/host/render-shot.ts`) is the hash of the payload the host builds
    for the runtime, so host-side code that shapes the pictures (the seed formula, look resolution) is covered.
  - `browser` is `RuntimeSession.fingerprint()`: the Chromium version and the WebGL renderer
    (`UNMASKED_RENDERER_WEBGL`), read once per session in a page of its own. A Playwright or SwiftShader update never
    mixes frames of two builds in one shot.
  - `facts`: `shotKey`, `runtimeHash`, `qualityProfile` (version and profile hash), `payloadHash`, `models`,
    `renderFrames`, `fps`, `seed`, `chromium`, `gl`, `engine.git`, `engine.dirty`.
- **Cycles** (frames in `output/<id>/cycles/<quality>/<shot>/frames/`, the path is unchanged): the key is unchanged,
  `frameKey([scene.json, set.glb], cyclesAdapterFacts(blender))`. The scene contract holds the device, so CPU and GPU
  frames never mix in one shot. `facts` add the scene and set hashes, the profile, the device, the render size and the
  frame count, so a discard can say what changed.
- Narration, captions and audio are not covered, on purpose: they do not change a pixel.

### Never mix configurations

| Guard | Where | Effect |
|---|---|---|
| The manifest's key, size or PNG layout differs from the run's | `prepareFrames` | every frame is discarded; the log names the changed inputs (`KeyDiff`, e.g. `runtimeHash a1 → b2; size 360x640 → 540x960`) |
| A recorded frame's file changed, is incomplete or has another bit depth or colour type | `prepareFrames`, `validateSequence` (`pngComplete` checks IHDR bytes 24 and 25) | the frame is deleted and rendered again |
| An unrecorded file in the folder | `prepareFrames`, `validateSequence` | deleted (never trusted) |
| A frame recorded for a key the folder no longer has (another writer prepared it again) | `recordFrame(dir, f, expectedKey, rec)`; the flush compares the key on disk | `FrameKeyMismatchError`; the shot fails permanently and the other writer's manifest is not overwritten |

### Write path

- **Atomic per frame.** A frame is written to `.f0042.png.<runId>.fae-tmp` and renamed into place (the repository's
  temporary-name convention, git-ignored). No fsync per frame: a frame torn by a power loss fails its hash or PNG check
  later and is rendered again.
- **Batched manifest flush.** Records are kept in memory and written every 8 records or 2 s, and always at shot end, on
  abort and on error (atomic, fsynced). A pending flush is also registered as a synchronous exit hook
  (`src/core/exit-hooks.ts`), so a process that ends through the hooks loses no recorded frame. The run's signal
  handler (`onInterruption` in `src/pipeline/run-signals.ts`, ADR-035) runs the hooks before it records the run and
  exits, so a SIGINT or SIGTERM loses none (`tests/run-status.test.ts` checks that the hooks run before the exit). A
  SIGKILL or a power loss loses at most the records since the last flush, whose files are unrecorded and deleted at the
  next prepare (`tests/frames.test.ts` kills a writer with SIGKILL and checks this).
- **Failed frames.** A frame whose render throws gets a failure record (`attempts`, last error) and the shot attempt
  fails. A frame rendered `FRAME_ATTEMPTS` (3) times without success fails the job naming the frame (`frame S03/f0002
  failed 3 times (last: …)`), and the error is not retried. The failure records survive a render of the shot again from
  frame 0 with the same key (a tier that cannot seek, an overlap canary that did not match); a key change drops them
  with the frames. For Cycles, the frame in flight is the first frame of the render list that Blender has not
  reported, and only once Blender reported the end of the scene build (`FAE_BUILD <s>s`; the builder's
  `FAE_BUILD_CACHE` lines are printed before it). An abort is not a failure.

### Three.js: kept frames, resume and the canaries

- **Mode.** `frameModeOf`: `--frames png|none` for the run, else `frames.persist[quality]`; a frame range always keeps
  frames; Cycles always does. With `none` the streaming `renderShot` runs as before (it now also checks the run's
  `signal` before every frame).
- **`renderShotFrames`** loads the shot once, renders the frames to do into the folder, records each under the set's
  key, and inspects framing after the last frame, as the streamed path does.
- **Resume capability.** `FRAME_RESUME_CAPABLE` in `src/lib/media/frames.ts` says per backend and tier whether a shot
  may resume from its kept frames in a fresh session. Cycles: every tier (frames are seeded per frame from the scene
  contract). Three.js: a tier is switched on only once the seek-determinism gate
  (`tests/frame-seek-determinism.test.ts`) passed for it. On any other tier a partial set is rendered again from
  frame 0, as before frames were kept, and the log says so.
- **The gate:** session A renders frames 0 to 8 of a testbed shot in order; a new browser session B loads the shot and
  renders frames 7 and 8 directly; the PNG sha256 values must be equal. Two shots of the cinematic reference testbed
  with time-dependent content (S05: alarm lights of the emergency-alert look; S11: particles of the industrial-dust look),
  at draft and at final (AO, depth of field, environment reflections, grain). Run on 2026-12-17 with Chromium
  158.0.8127.36 and ANGLE SwiftShader (Vulkan 1.3.0, Subzero): every pair equal. Draft and final are therefore marked
  resume-capable; preview and high are not (the gate was not run for them).
- **Overlap canary** on every Three.js frame-level resume: the last recorded frame before the first frame to render is
  rendered again in the fresh session and compared with its record. On a match the shot continues; on a mismatch every
  kept frame is discarded, the log says `seek-nondeterministic S05 f0063`, the shot is loaded again and rendered from
  frame 0, and the run journal gets a `frames.seek-nondeterministic` event. The cost is one frame per resumed shot. The
  gate covers two shots; the canary covers every other one.
  *Amendment (2026-12-21, WP11):* scenario G (`tests/scenario-g-recovery.test.ts`, the WP11 gate of kept frames;
  Chromium 158.0.8127.36, SwiftShader) resumes whole draft runs of a copy of `testbed-temporal-reference` (S01–S03, 54
  frames each) made with `--frames png` and one worker. One run is aborted in process once frame 37 of S02 is drawn
  (the abort flushes the manifest: 37 records); another, `fae produce` in a child process, is killed with SIGKILL
  while S02 renders (only the records of the last batched flush survive, at least k − 8 of the k files on disk, and
  the resume deletes the unrecorded files). Both are reconciled as `interrupted`. On resume (`fae resume`'s plan in
  process, `fae resume` in a child) S01 is cached, S02 reuses every recorded frame, the canary matches, no
  `frames.seek-nondeterministic` event is recorded, and the film's framemd5 (every decoded video and audio frame)
  equals that of an uninterrupted run. A lens edit of S02 after an interrupted shot render discards its 8 kept frames,
  with the KeyDiff (`shotKey`, `payloadHash`) in the log, and draws the shot again from frame 0. Four local runs
  passed on 2026-12-20 and 2026-12-21, 581 to 783 s each. In the first two the kill came right after a flush (37
  files, all recorded); the test then waits for a moment with records pending, and in the last two the kill left 38
  files with 37 recorded: the resume deleted the unrecorded one and drew that frame again.
- **Selected frames:** `fae render <id> --shot S05 --frames 40-47`. Refused before any render when the range is outside
  the shot, when the shot has no kept frames, when retention released them (`frames of S05 were deleted after
  verification (retain: until-shot-verified); re-render the shot`), when they are stale (the message names the changed
  inputs), when frames outside the range are missing, and, for Three.js, on a tier that is not resume-capable.
  Otherwise those frames are rendered again and compared with the frames they replace (the determinism canary): a
  difference is logged as `nondeterministic frame S05/f0042` and journalled (`frames.nondeterministic`). Then the shot
  is validated, encoded and verified again.
- **The canary compares pictures, not files.** Blender writes the render date and times into every PNG it saves
  (`tEXt` chunks `Date`, `RenderTime`, `cycles.*`), so two renders of one picture are two different files. Before a
  selected frame is deleted, `forgetFrames` reads its picture hash (`pngImageHash`: the sha256 of the PNG header and of
  the decompressed image data, so neither text chunks nor the way the data is split into chunks count), and
  `samePicture` compares the new frame with it (with the file hash when the old file could not be read).

### Encode from frames and the PNG intermediate

- `validateSequence` runs before every encode: frames `f0000` to `f(N−1)`, every one recorded, with its recorded hash and
  size, a complete PNG of the set's size and layout; unrecorded frame files are deleted and reported. It returns the
  sha256 of `frames.json` the encode used.
- `encodeShotFromFrames` (`src/lib/media/encode-frames.ts`): `ffmpeg -framerate fps -start_number 0 -i f%04d.png
  -frames:v N [-vf scale=W:H:flags=lanczos] <intermediate arguments> -r fps -an <shot>.<runId>.partial.mp4`, then the
  caller's `verify` (frame count and size, `verifyShotFile` from the pipeline: `lib/media` may not import the pipeline),
  then a rename over the target. A refused file leaves neither the partial file nor a replaced target. The partial name
  is per run, so two runs never share one.
- **x264's threaded lookahead.** The plan expected the frames encode to equal the streamed encode byte for byte (its
  probe gave one hash for both). Measured here with ffmpeg 6.1.1-3ubuntu5, that holds only by chance: with x264's
  default threaded lookahead, frame-type decisions depend on how fast frames arrive. Nine encodes of one 24-frame
  180×320 RGBA sequence piped with 0 to 500 ms between frames gave four different files, and two encodes at the same
  pacing differed; `-threads 1` still varied. With `-x264-params sync-lookahead=0` every pacing gave the same file. The
  frames read back from a pipe decoded identically to the files (framemd5), so the difference is the encoder's.
  Encodes from files were reproducible (the 24-frame sequence nine times, six of them in parallel; 75 Cycles frames
  eight times, six of them in parallel).
- **x264's AVX-512 macroblock tree (CI of pull request 18, 2026-12-20).** On the CI runner the encode from files and
  the streamed encode of the same 24 synthetic frames, both with the lookahead off, differed (`1dc12e37…` and
  `ed4305f4…`); they matched here. The cause is x264 164 r3108 (Ubuntu 24.04, the x264 of ffmpeg 6.1.1-3ubuntu5) on an
  AVX-512 CPU: its AVX-512 macroblock-tree code reads memory the encoder allocated and never wrote, so the bytes depend
  on what that memory held. Measured on an AVX-512 Xeon with identical input (`showinfo` checksums, `-stats_enc_pre`
  frame map and x264 option string the same in every run): glibc `MALLOC_PERTURB_` 1, 85 and 170 gave three different
  files, each reproducible 30 of 30 times, and pipe and files gave the same file under the same fill; with `mbtree=0`,
  without AVX-512 (`asm=` with the other detected capabilities) or with no asm at all, every fill gave one file.
  Without a fill, `image2pipe` reading the 24 frames from one file gave another file in 1 to 4 runs of each series of
  8 to 40 runs, `image2` in none of 70, so whether the two paths matched depended on their heap histories (demuxer,
  decoder threads, load).
  Whether this also explains the pacing differences and the 75-frame result above was not checked.
- **Turning the lookahead off changes some outputs.** From files, the default arguments and `sync-lookahead=0` gave the
  same bytes for short sequences (360×640 with 36 frames, 540×960 with 36, 1080×1920 with 45, the 24-frame synthetic
  sequence, 12 real Three.js frames), at about the same speed (default / lookahead off: 0.99 / 1.06 s, 1.90 / 1.78 s,
  6.59 / 5.80 s). They did not for the 75 real Cycles frames of the hybrid-control testbed's S02 (324×576 scaled to
  360×640): default `2b8ac5b1a89da413`, lookahead off `e2c485c221eb7527`, with the same x264 option string and the
  same pattern of frame types, but other decoded pictures (framemd5). `-start_number 0 -frames:v N` changed nothing.
- **Decision, per backend:**
  - Three.js frames are encoded with the lookahead off and, on an AVX-512 CPU, x264's AVX-512 code off
    (`deterministicX264` with `x264Capabilities()`, which reads the capabilities x264 detects from a one-frame encode
    once per ffmpeg binary (a failed probe is not kept) and passes them back without `AVX512`; `encodeShotFromFrames`
    with its default `lookahead: 'off'`): a shot encoded from kept frames is a function of its frames and the arguments
    only, and equals the same frames streamed with the same arguments. Without AVX-512, 30 frames at 1080×1920 took
    13.9 s against 15.1 s with it (no asm: 37.2 s). The streamed path's arguments are not changed here
    (`src/lib/media/encoding.ts` belongs to the encode package): with `frames.persist` at `none` every Three.js shot
    encodes exactly as before. With kept frames, a Three.js intermediate cannot be promised equal to a default streamed
    encode, because that encode has no single result. On an AVX-512 CPU that includes x264's heap: 30 real draft
    frames of the cinematic reference S03 (360×640) streamed with the intermediate arguments gave four files under five
    heap fills (none, 1, 7, 85, 170), while 60 runs without a fill gave one; with `deterministicX264` every fill gave
    that one file. `tests/render-stage-parity.test.ts` compares streamed shot files of three renders byte for byte, so
    it depends on the heap staying the same.
  - Cycles keeps its arguments as given (`lookahead: 'as-given'`): it always encoded from files, which is reproducible,
    so its intermediates stay the bytes the Cycles backend made before (shown below on the real shot). On an AVX-512
    CPU those bytes keep x264's dependence on its heap; two encodes from files have matched in every run so far.
  - Passing the intermediate arguments through `deterministicX264` (lookahead off and, on an AVX-512 CPU, AVX-512 off;
    `sync-lookahead=0` alone is not enough there) would make every streamed encode reproducible and equal to the frames
    encode. It changes the bytes of some outputs (the 75-frame case, and with AVX-512 the synthetic sequence), so it is
    a hand-off to the encode package, not a change made here.
- **Equivalence evidence** (`tests/encode-equivalence.test.ts`; each result is logged with `encoderInfo()`, because
  byte identity holds per ffmpeg build; run on 2026-12-17 with ffmpeg 6.1.1-3ubuntu5, `-buildconf` hash
  `f1e6bf8a39fc8b4d`): synthetic RGBA frames, 24 at 180×320 (from files = streamed with the lookahead off,
  `1dc12e37d9f3974e`, reproducible, frames past the count never read); Cycles-style RGB frames scaled to the run size
  (the Cycles encode = the command Cycles used before, `811a67730941c5f7`); real Three.js frames of the cinematic
  reference S03, 12 frames, at draft (`cd0355463253466e`) and at preview (`0ffe5b8459904428`) (from files = streamed
  with the lookahead off). The default arguments from files are logged beside each case and not asserted: they gave
  the same bytes in every case of the test, but not on the 75-frame shot. Run again on 2026-12-20 with x264's AVX-512
  code off on the same AVX-512 machine (each line now also logs x264's capabilities): synthetic `a7f24ed463ffa53f`
  (the default arguments, with AVX-512, still give `1dc12e37d9f3974e`, logged as different), draft
  `cd0355463253466e` and preview `0ffe5b8459904428` unchanged, Cycles `811a67730941c5f7` unchanged. A new case encodes
  from frames under two heap fills and streams under a third: one file (before the change, two).
- **PNG, 8 bits, for both backends.** Three.js frames are the canvas's RGBA PNG bytes as the streamed path pipes them
  (no decode, no re-encode); Cycles frames are 8-bit RGB as `render_contract.py` writes them. No OpenEXR and no 16-bit
  PNG: the canvas is 8-bit and display-referred, every Cycles consumer is 8-bit, and EXR would cost several times the
  storage for the same values. Alpha is not stripped: that needs a decode and an encode per frame and would break byte
  equality with the stream.

### A real Cycles shot

Run on 2026-12-17 on a copy of the hybrid-control testbed (`FAE_PROJECTS_DIR` and `FAE_OUTPUT_DIR` in a scratch
folder, `FAE_CYCLES=1`, Blender 5.0.1 on the CPU, draft profile), shot S02, 75 frames, through `renderOneShot`, every
intermediate verified:

| Run | Time | Frames | Intermediate |
|---|---|---|---|
| fresh | 633.8 s | 75 rendered and recorded (`fae.frames/2`, `rgb`, 8 bits) | 360×640, 75 frames |
| the manifest rewritten as version 1 (as the Cycles backend wrote it before), rendered again | 10.3 s | 75 reused, Blender not started | the same bytes |
| `--frames 3-4`, then `--frames 10-11` | 87.8 s, 93.5 s | 73 reused, 2 rendered | the same bytes |
| the final code, the kept frames encoded again | 10.5 s | 75 reused | `2b8ac5b1a89da413`, byte-identical to the base code's command run on the same frame files |

The first three runs encoded with the lookahead off (`e2c485c221eb7527`), before the per-backend decision above. The
frames the range runs rendered again are other files than the ones they replaced, and the intermediate did not change
after either run. The first range run still compared files and flagged both frames as nondeterministic, which is why
the canary now compares pictures; the second compared pictures (frames 10 and 11: equal) and logged no event.

Without Blender, `tests/cycles-frames.test.ts` drives the same code through a stand-in that speaks
`render_contract.py`'s protocol and writes a render time into every PNG: resume after a failure in a frame or after
the last one, failure records up to `FRAME_ATTEMPTS`, a changed input, report reuse, a selected-frame re-render with
the picture canary, a folder prepared again by another writer, and an abort.

The same run on a copy of the material-parity testbed (S01) failed inside Blender, on a defect that is older than this
package: in `src/engines/cycles/blender/render_contract.py` the loops that print the set export's notes (`for n in
notes.get('skipped', [])` and the same for `substituted`) reuse the name `n` of the frame count, so a render without a
frame list fails at `range(n)` (`TypeError: 'str' object cannot be interpreted as an integer`) whenever the export left
out or substituted parts (the seven haze light cones of the industrial-dust look, in the S01 shots of the
material-parity, generated-body and tablet-grip testbeds). The Cycles backend passes no frame list when it renders
every frame of a shot, as before. The failed-frame path recorded the failure (`cycles frame failed`, 1 attempt). It is
not fixed here: the fix (another loop variable) changes the Cycles source hash, so every cached Cycles shot would render
again; it is reported to the Cycles owner.

### Retention and the shot record

- `frames.retain` in `config/render.json` (unchanged: `until-shot-verified`, `reserveMB` 2048). `until-shot-verified`
  deletes a Three.js shot's frames once its intermediate verified, and keeps the manifest with `released` (when, why, how
  many, the manifest's sha256 at encode), so a later `--frames a-b` can say why the frames are gone. `until-delivered`
  and `always` keep them. Cycles frames are never released (as before).
- `ShotState.frameSet` (the name the pipeline seams gave it; `frames` is already the frame count): `{mode: 'png', key,
  manifestSha256, count, reused, rendered, encoder: encoderInfo()}`, set only for a shot encoded from kept frames. A run
  state that carries one is marked `schema: 2` (`PipelineState.schema`); a state of streamed shots keeps no marker.

### `fae frames`

`fae frames <id> [--quality q] [--fast] [--json]` (`src/cli/commands/frames.ts`) lists every kept-frame folder of a
project per tier and shot without changing anything: the backend, recorded, verified, missing, failed and damaged
frames, unrecorded files, bytes, the runs that wrote them, a release, and whether the recorded inputs still match the
project (those that can be computed without a browser or Blender; the browser build and the Blender version are
reported as not checked). `--fast` checks sizes instead of hashes. It takes no lock, so it may run beside a render: a
frame that the render deletes while it is read counts as damaged, not as an error.

## Reasons

- One library gives both backends the same guards; the Cycles path keeps its key, its folder and its behaviour.
- The key is the only authority: `facts` explain a discard but never decide one, so a missing or renamed fact cannot
  make two configurations look compatible.
- Batched flushes bound the crash loss to 8 frames without an fsync per frame; the exit hook makes the loss zero for an
  end that runs the hooks (the signal handler runs them).
- The capability table and the overlap canary make frame-level resume opt-in per tier and self-checking per shot: a
  shot that does not seek deterministically costs one extra frame and a full render, never a seam.
- Turning the threaded lookahead off only for kept Three.js frames, and keeping the Cycles arguments as given, keeps
  every existing output unchanged while making the new path reproducible.
- Comparing pictures instead of files keeps the determinism canary quiet for metadata that changes on every render,
  and still catches a changed pixel.

## Consequences

- Nothing changes for an existing production until a tier's `frames.persist` is `png` or a run passes `--frames png`.
  The plan has a later package flip `final` and `high` after the gates, and `preview` and `draft` only if the measured
  overhead is at most 5 %. Until then brief §8.1 (frames → encode as the default) is PARTIAL for the Three.js tiers, and
  a tier whose gate has not run (preview, high) cannot resume mid-shot.
- Kept Three.js frames cost disk: the plan's probe measured about 0.5 MB a frame at 360×640 and 0.6 to 1.1 MB at
  540×960 (RGBA), about 3.6 MB at 1080×1920. Admission against free disk and `reserveMB` is the scheduler's.
- A Cycles render whose run is aborted stops before the scene build, before Blender starts and after it ends; Blender
  itself is not interrupted (`runBlender` takes no signal).
  *Amendment (2026-12-20, WP11):* since cycles 0.8.2 (Part VI X1: commit 43a027c, merged in a8f0e70) a running
  Blender is stopped by the abort: SIGTERM, then SIGKILL after 3 s (`src/engines/cycles/blender.ts`); the frames it
  finished are kept in `frames.json` and the frame it was drawing is not recorded as failed
  (`tests/cycles-abort.test.ts`).
- The run journal gets `frames.seek-nondeterministic` and `frames.nondeterministic` events; a render report that lists
  them is the reporting package's.
- `fae help` lists `frames`; `render --frames a-b` and `--frames png|none` are honoured instead of refused.
- Until the `render_contract.py` defect above is fixed, a fresh Cycles render of a shot whose set export left out or
  substituted parts fails, as it did before this package; its failure is now recorded per frame.

## Differences from the plan

- Frame temporary files end in `.fae-tmp` (the repository's convention, git-ignored), not `.tmp`.
- The encode verifies the partial file through the caller's callback before the rename, instead of the caller
  verifying the renamed target: a refused file never replaces a good one.
- `pngComplete(buf, w, h, depth?, channels?)` checks depth and colour type only when asked, so frames of a version-1
  manifest (which declared no layout) stay reusable.
- `payloadHashOf` uses the repository's 16-hex `hash16` of the payload, not a separate `hashJson`.
- `ShotState.frameSet` instead of `ShotState.frames` (see above), and it is set only for kept frames, so a streamed
  shot's state is unchanged.
- A forced render (`--force`, `render --shot S`) re-renders the shot but keeps valid frames of the same key, as the
  Cycles backend already did: they are the same frames by construction. With the default retention they are gone once
  the shot verified, so a forced render draws every frame again.
- The plan's `render-report.json` entries become run-journal events here; the report file is not this package's.
- The plan's output neutrality (byte identity of the frames encode and the streamed encode with the same arguments)
  holds only with x264's threaded lookahead off; the frames encode of Three.js turns it off, and Cycles keeps its
  arguments (see "x264's threaded lookahead").
- The determinism canary compares pictures (`pngImageHash`), not PNG files: Blender's PNGs carry render times.
- The plan's comparison of a two-shot compose was not repeated: the compose reads the shot intermediates, and the
  intermediates are shown byte-identical shot by shot.
