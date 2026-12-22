# ADR-037. Frame persistence, frame manifests v2, resume compatibility keys and the PNG intermediate

**Status.** Accepted (draft). Stage III Part VI (global stage 4), work package 4 (group GA). Default off: every tier of
`frames.persist` in `config/render.json` stays `none`, so a Three.js shot still streams its frames into the encoder and
the output of every existing production is unchanged. Cycles keeps its frames as before, now through the shared library,
and its intermediates are the bytes the Cycles backend made before (shown on a real shot, see "A real Cycles shot").
Turning a tier on is left to a later package, after its gates (see "Consequences").

*Amendment (2026-12-21, WP11):* since 2026-12-21 every tier of `frames.persist` in `config/render.json` is `png`: a
Three.js shot keeps its frames and is encoded from them by default, and `--frames none`, or a configuration file without
the `frames` block, streams. The first activation attempt (2026-12-20) switched no tier on; render 2.6.1 gave both
Three.js encodes the same x264 arguments, and the second attempt switched every tier on. See "Amendment (2026-12-21,
WP11): activation of `frames.persist`, second attempt".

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
  srgb-display`, per frame `{sha256, bytes, runId, ms?}`, per failed frame `{error, attempts, at}` (a longer error is
  kept to 500 characters, its start and its end: `headAndTail`, since X19 O6), the `runs` that wrote into the set, and
  `released` once retention deleted the frames.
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
  158.0.8127.36 and ANGLE SwiftShader (Vulkan 1.3.0, Subzero): every pair equal. Draft and final were therefore marked
  resume-capable; preview and high were not (the gate was not run for them).
  *Amendment (2026-12-22):* the gate draws all four tiers and passed at preview and high too, so every tier is
  resume-capable. See "Amendment (2026-12-22): preview and high resume mid-shot".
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
  files with 37 recorded: the resume deleted the unrecorded one and drew that frame again. After a review of the gate
  (2026-12-21) the in-process aborts flush the records drawn before them first, so the last record reaches the disk
  only by the flush when the render loop ends by the abort: without that flush (a mutant of `renderShot` that skips
  it on an abort) case 1 fails with 36 records instead of 37, where before the change the batched flush could write
  the 37th and hide it. The scratch trees moved to `output/_scratch/scenario-g-*` (git-ignored), as the design sets.
  The file then passed again, 4 of 4 in 697 s (kill at 38 files, 37 recorded and reused).
- **Selected frames:** `fae render <id> --shot S05 --frames 40-47`. Refused before any render when the range is outside
  the shot, when the shot has no kept frames, when retention released them (`frames of S05 were deleted after
  verification (retain: until-shot-verified); re-render the shot`), when they are stale (the message names the changed
  inputs), when frames outside the range are missing, and, for Three.js, on a tier that is not resume-capable.
  Otherwise those frames are rendered again and compared with the frames they replace (the determinism canary): a
  difference is logged as `nondeterministic frame S05/f0042` and journalled (`frames.nondeterministic`). Then the shot
  is validated, encoded and verified again.
  The frames that differed stay in the run state (`unfinishedDifferences`, `state.json`) until the shot is finished, and
  then in its record. A render that fails after them (the encoder, a full disk) has replaced the frames it compared with:
  its retry, or the next run, reads them from there and does not reuse the older file of the shot.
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
    *Amendment (2026-12-21, WP11):* taken in render 2.6.1. One function, `deterministicIntermediateArgs`
    (`src/lib/media/encode-frames.ts`), gives the arguments of both Three.js encodes: `renderShot` streams with it and
    `encodeShotFromFrames` uses it by default (`x264Capabilities` is probed once per ffmpeg binary, so a shot awaits it
    once, never per frame). Cycles, its grade stage and `colorcheck` keep their arguments. The bytes of a streamed
    Three.js intermediate change on an AVX-512 CPU (and wherever the threaded lookahead decided otherwise); the frames
    and the shot keys do not, so an intermediate already in the cache is kept. `tests/shot-render-frames.test.ts`
    checks the command `renderShot` starts and, with the streamed encoder's memory filled with another byte, that a
    `--frames none` render gives the intermediate of the `--frames png` render of the same frames; on the old
    `renderShot` the command check fails on every CPU, and the byte check failed on an AVX-512 CPU (x264 164 r3108).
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
  *Amendment (2026-12-20, WP11):* the activation was measured and no tier is switched on: the intermediate of kept
  frames did not equal the streamed one at any tier measured, because the two encodes use different x264 arguments on
  an AVX-512 CPU (the frames are the same). §8.1 stays PARTIAL for draft, preview, high and final. Evidence, gates and
  what would let a tier pass: "Amendment (2026-12-20, WP11): activation of `frames.persist`" below.
  *Amendment (2026-12-21, WP11):* the check was run again on render 2.6.1 and passed at every tier: `frames.persist` is
  `png` for draft, preview, high and final, and §8.1 is PASS for all four. Preview and high still could not resume
  mid-shot (they can since 2026-12-22, last amendment). See "Amendment (2026-12-21, WP11): activation of
  `frames.persist`, second attempt" below.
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

## Amendment (2026-12-20, WP11): activation of `frames.persist`

Work package 11, items 1 (gates) and 2 (activation). Measured on 2026-12-20 and 2026-12-21; the gate tests were run
again on 2026-12-21 at `23ec377`. **No tier is switched on.** `frames.persist` stays `none` for draft, preview, high and
final in `config/render.json`, and brief §8.1 (frames → encode as the default) stays **PARTIAL** for all four Three.js
tiers; the check that failed is the activation check below. A run keeps frames only with `--frames png` (or a frame
range), as before.

**The rule** (design, WP11 item 2): a tier is switched on only when, at that tier, a `--frames png` render of one shot
of each of ARCHIVE 001, 002 and 003 (scratch copies) gives an intermediate whose sha256 equals the streamed render's;
preview and draft also need an overhead of at most 5 %. A tier whose check fails or was not run stays `none`.

**Setup.** One scratch tree per mode (`FAE_PROJECTS_DIR` and `FAE_OUTPUT_DIR` under `output/_scratch/`, deleted
afterwards) holding byte copies of the archives' `project.json`, `script.md` and `concepts.md` (sha256 checked against
the tracked files); `fae render <id> --shot <S> --quality <q> --frames none|png --workers 1`, one run at a time in the
heavy lane, on 4 vCPU shared with other work (`FAE_OPERATOR=claude-agent`; the test-fixture script approval of each
scratch copy was deleted with it). ffmpeg 6.1.1-3ubuntu5 (`-buildconf` hash `f1e6bf8a39fc8b4d`), x264 core 164 r3108,
which detects AVX-512 on this CPU. The code under `src/` was that of `8d1532f` in every run (`23ec377`, which landed
during the runs, changed tests and documents only). Job time is the shot's render job in the run journal (`running` to
`done`: scene build, frames, encode, verify, and for `png` the validation and the release); load is the 1-minute load
average sampled every 5 s during the run.

| Shot (frames) | Tier | Runs none / png | Intermediate sha256, streamed (`none`) | Intermediate sha256, kept frames (`png`) | Equal | Job s, median none / png | Overhead | Mean load none / png | Kept frames, released after verify |
|---|---|---|---|---|---|---|---|---|---|
| ARCHIVE 001 S07 (102) | draft | 4 / 5 | `a1afe9a824045d28` (4 of 4) | `84db4ef537051300` (5 of 5) | no | 39.7 / 40.8 (3 interleaved runs each) | +2.7 % | 6.22 / 6.89 | 102 PNG, 41.3 MB (0.40 MB a frame, 360×640) |
| ARCHIVE 001 S07 (102) | preview | 3 / 3 | `f83ea8c9bcee77af` (3 of 3) | `498ee6751b277e3c` (3 of 3) | no | 87.6 / 87.7 (interleaved) | +0.1 % | 2.74 / 3.36 | 102 PNG, 90.0 MB (0.88 MB a frame, 540×960) |
| ARCHIVE 001 S07 (102) | final | 1 / 1 | `b85187e6e55066e1` | `52002cc9d556d80e` | no | 390.4 / 470.7 | +20.6 % (confounded) | 3.25 / 10.41 | 102 PNG, 327.2 MB (3.21 MB a frame, 1080×1920) |
| ARCHIVE 002 S01 (102) | final | 1 / 1 | `7a6916234eb5824f` | `492c18ba345664b7` | no | 492.4 / 599.0 | +21.7 % | 3.66 / 3.69 | 102 PNG, 419.6 MB (4.11 MB a frame) |
| ARCHIVE 003 S01 (102, with cast) | final | not run | | | | | | | |
| ARCHIVE 001, 002, 003 | high | not run | | | | | | | |

Full sha256 values of the eight intermediates (every run of a row gave its row's value):
- draft, ARCHIVE 001 S07, `none`: `a1afe9a824045d28ce12ad7a392ee68ab69cb5293b7fc8e7097883dfe37bb57d`
- draft, ARCHIVE 001 S07, `png`: `84db4ef5370513004e51b8f50e3cf908e69f7de870af98cf0a7c1b504e71be63`
- preview, ARCHIVE 001 S07, `none`: `f83ea8c9bcee77af44a248815477df25bc8497d7202520c3441446a450d2a276`
- preview, ARCHIVE 001 S07, `png`: `498ee6751b277e3c7ce5aaacdb66e66430ea7c2d3c2bb970a941d585323aaef8`
- final, ARCHIVE 001 S07, `none`: `b85187e6e55066e1fd431f8f4c5b37375dafca8108fab82f26dc8edeb6c527b2`
- final, ARCHIVE 001 S07, `png`: `52002cc9d556d80edf6b15329c9560cc7a1c75c643ee4ec7d2d2a1b1d8b2f779`
- final, ARCHIVE 002 S01, `none`: `7a6916234eb5824fbe56f62030d565914fe1ab198e74d69f23bce8d21598652f`
- final, ARCHIVE 002 S01, `png`: `492c18ba345664b7c99ae7b8c7212e487e5bdc53c873b270b4dae576ae532c99`

The intermediates themselves were deleted with the scratch trees, so these values cannot be hashed again. The lines per
run (wall and job time, load at start and end, the render report, `frameSet` and the release record) were in the work
package's working record outside the repository, which is not kept; the figures of the tables here are taken from it.

**Why the check fails: the encoder arguments, not the frames.**
- Each path is reproducible on its own (the counts in the table).
- The PNG files that `png` runs kept, piped through the streamed path's command (`image2pipe` with
  `INTERMEDIATE_ARGS`, as `renderShot` runs it), give the streamed run's sha256 exactly: draft ARCHIVE 001 (4 of 4
  tries, one of them paced at 0.33 s a frame), final ARCHIVE 001 and final ARCHIVE 002. Encoded with the frames
  path's arguments (`encodeFromFramesArgs`), the same files give the `png` run's sha256. The renderer drew the same
  pixels in both modes.
- On an AVX-512 CPU the frames encode passes `deterministicX264(INTERMEDIATE_ARGS, x264Capabilities())` (lookahead off,
  x264's AVX-512 code off) and the streamed encode passes `INTERMEDIATE_ARGS` as they are ("x264's AVX-512 macroblock
  tree" above). From the draft files: `sync-lookahead=0` alone gives the streamed bytes, `asm` without `AVX512` alone
  gives the `png` bytes, both give the `png` bytes, and piping with the deterministic arguments gives the `png` bytes
  too. The two draft files have the same x264 option string and frame types; their decoded frames 0 to 40 are equal
  and 60 of the 102 differ from frame 41 on.
- High was not run. The arguments do not depend on the tier, so the same mismatch is expected there: an inference,
  not a measurement.

**Overhead.** Draft (+2.7 %) and preview (+0.1 %) meet the 5 % rule: their `png` render loop is faster per frame (no
encoder runs beside it), and the encode from files after the loop takes about what that saved. At final the `png` job
took 20.6 % and 21.7 % longer, one run each. From the log times (render loop, then the tail): ARCHIVE 001 streamed
380.7 s + 6.1 s, `png` 438.6 s + 26.0 s; ARCHIVE 002 streamed 474.9 s + 14.3 s, `png` 539.4 s + 55.6 s. The `png`
tail is the encode from files with AVX-512 off. The `png` render loop was 13.6 % (002) to 15.2 % (001) slower, for a
reason not established; both final `png` runs carried a watcher that copied every frame as it appeared (327 and 420 MB,
for the re-encode check above), and ARCHIVE 001's ran at about three times the load of its streamed run. The final
figure is therefore an upper bound with confounds; it is to be measured again, without the watcher and at low load,
before final is switched on (the design sets no overhead limit for final and high).

**Disk.** Every `png` run kept exactly 102 PNGs, the shot's `renderFrames` (the folder's maximum, `frames.json`
`released.frames` and `frameSet.count` agree), and released them once the shot verified (`retain:
until-shot-verified`). Per frame: 0.40 MB at draft, 0.88 MB at preview, 3.21 and 4.11 MB at final (the plan's probe:
about 3.6 MB). High was not measured. With one worker the peak is one shot's set, at most 420 MB here.

**Frames inspected** (final, kept frame `f0051`, 1080×1920 RGBA). ARCHIVE 001 S07: the receiver's cream nameplate on
the dark body, a blue-violet bloom above it, the background falling off into depth-of-field blur; two small white
wedges stick out at the left and right ends of the plate (bracket or tab geometry, for the set's owner to look at; not
judged here). ARCHIVE 002 S01: a monitor reading "SECTOR 7 / LIVE" with four waveform traces, a specular glare and
out-of-focus keys below. No black frame, tearing or missing texture in either.

**Gates (item 1),** run on 2026-12-21 at `23ec377` in the heavy lane with `VITEST_MAX_WORKERS=2` and
`--reporter=verbose`, every file read to its end: the first four files in one vitest run (4 files, 20 of 20 tests,
471.7 s; load 4.6 at the start and 9.3 at the end, with other work on the machine), scenario G in a run of its own (1
file, 4 of 4 tests, 675.3 s; load 9.3 at the start and 2.0 at the end). Nothing was skipped.

| Gate | Test file | Result at `23ec377` |
|---|---|---|
| encode equivalence on real frames: from files = streamed with the same arguments | `tests/encode-equivalence.test.ts` | PASS, 15 of 15 tests, none skipped (synthetic `a7f24ed463ffa53f`, the default arguments with AVX-512 logged as different, `1dc12e37d9f3974e`; Cycles `811a67730941c5f7`; real draft frames `cd0355463253466e`, preview `0ffe5b8459904428`) |
| seek determinism at draft and final, the basis of `FRAME_RESUME_CAPABLE.threejs` (`draft` and `final` true, `preview` and `high` false; unchanged) | `tests/frame-seek-determinism.test.ts` | PASS, 2 of 2 (draft 98.0 s, final 249.2 s) |
| scenario G: interrupted draft runs resume from kept frames (above, "Overlap canary") | `tests/scenario-g-recovery.test.ts` | PASS, 4 of 4 (675.3 s: reference 194.6 s, case 1 206.7 s, case 2 185.9 s, negative 86.5 s; case 2: 38 files, 37 recorded and reused, 1 drawn again; the canary matched at `f0036` in both resumes; both films equal the reference by framemd5) |
| QC verdict stability | `tests/qc-verdict-stability.test.ts` | PASS, 2 of 2 |
| render-stage parity (streamed shot files of three renders, byte for byte) | `tests/render-stage-parity.test.ts` | PASS, 1 of 1 (440.3 s: one worker, three workers and `renderOneShot` byte-identical) |

The gates show that the kept-frame path, its resume and its encode are sound. None of them compares a kept-frame
intermediate with a streamed one encoded with other arguments, which is what the activation check compares.

**Shot keys.** `config/render.json` is not changed, and the kept-frame key is not part of a shot's key. The key gate of
X8 (every `visualShotKey` of the 13 specs, ARCHIVE 001–003 and the testbeds, at every tier with a fixed runtime hash,
plus the script, profile and look-component hashes: 608 shot keys, 416 lines) gives output whose sha256 is
`bd4f9b11cbc3b35178a6b51f7e4b8eb44f15c9c03d1b72527efc2032d919c52d` at `23ec377`, equal to its reference.

**What would let a tier pass** (not decided here):
1. Give the streamed path the same arguments, `deterministicX264(INTERMEDIATE_ARGS, x264Capabilities())` in
   `renderShot`: the hand-off to the encode package named above. The draft evidence says both paths would then give
   `84db4ef5…`. It changes the bytes of every Three.js intermediate streamed after it on an AVX-512 CPU, the archives'
   included, and `tests/render-stage-parity.test.ts` compares streamed bytes.
2. Or define the check as frame identity: the kept frames, piped through the streamed command, reproduce the streamed
   sha256 (passed at draft for ARCHIVE 001 and at final for ARCHIVE 001 and 002). Switching a tier on that basis
   changes the bytes of the intermediates the tier makes by default, so the design's "byte-identical intermediates"
   line for frame persistence would need amending.

*2026-12-21:* the first is implemented (render 2.6.1, "Decision, per backend" above); the activation check has to be
run again on that code, and until it passes every tier stays `none`.

Either way the runs not made come first: ARCHIVE 003 S01 at final, the three archives at high, and final measured again
without the watcher. Until then every tier stays `none`, a Three.js shot interrupted without `--frames png` renders
again from frame 0, and preview and high cannot resume mid-shot even with kept frames.

*2026-12-21, second attempt:* those runs were made on render 2.6.1 (ARCHIVE 003 at final, the three archives at high,
final again without the watcher, and every tier again on all three archives); the check passed at every tier and every
tier is now `png`. See the next amendment.

## Amendment (2026-12-21, WP11): activation of `frames.persist`, second attempt

Work package 11, item 2, run again on render 2.6.1, the first way forward of the amendment above. **Every tier is
switched on:** `frames.persist` is `png` for draft, preview, high and final in `config/render.json`, and brief §8.1
(frames → encode as the default) is **PASS** for all four Three.js tiers. A Three.js shot keeps its frames as PNG
files, is encoded from them, and they are released once the shot verified (`retain: until-shot-verified`, unchanged).
`--frames none` streams for one run, recorded as the `frames-none` downgrade (ADR-042).

**The rule** is the one above: at a tier, a `--frames png` render of one shot of each of ARCHIVE 001, 002 and 003
(scratch copies) must give an intermediate whose sha256 equals the streamed render's; preview and draft also need an
overhead of at most 5 % on ARCHIVE 001 (median of three interleaved runs per mode).

**The code measured.** `a52000f` on branch `part6-wp11a` (render 2.6.1: `deterministicIntermediateArgs` gives both
Three.js encodes the same x264 arguments, "Decision, per backend" above), runtime bundle `aea9bf3649d1a0ef`.

**Setup.** As in the first attempt: one scratch tree per mode under `output/_scratch/` holding byte copies of the
archives' `project.json`, `script.md` and `concepts.md` where it exists (sha256 checked against the tracked files
before and after the runs, 16 of 16; no `production.json`); `fae render <id> --shot <S> --quality <q> --frames none|png
--workers 1 --yes`, one run at a time in the heavy lane on 4 vCPU shared with other work, `FAE_OPERATOR=claude-agent`
(the test-fixture script approval that `--yes` recorded in each scratch copy was deleted with it). ffmpeg
6.1.1-3ubuntu5 (`-buildconf` hash `f1e6bf8a39fc8b4d`, recorded in every `frameSet.encoder`), x264 core 164 r3108, which
detects AVX-512 on this CPU; Chromium with SwiftShader. No frame-copy watcher this time: only the 1-minute load average
and the free disk were sampled, every 5 s. Shots: ARCHIVE 001 S07 and ARCHIVE 002 S01 (102 frames, no cast), ARCHIVE
003 S01 (102 frames, with cast). 38 runs, exit code 0 in each, `framesRendered` 102 in each render report, and in each
the sha256 in `state.json` equals the sha256 of the file. Job time is the shot's render job in the run journal, as
above; load is the mean of the samples.

| Tier | Shot | Runs none / png | Intermediate sha256, streamed = kept frames | Equal | Job s, none / png (median) | Overhead | Mean load none / png | Kept frames, released after verify |
|---|---|---|---|---|---|---|---|---|
| final | ARCHIVE 001 S07 | 2 / 2 | `52002cc9d556d80e` | yes | 455.4 / 477.2 | +4.8 % (pairs +4.0 %, +5.7 %) | 3.93, 1.25 / 6.90, 1.14 | 102 PNG, 327,195,002 B |
| final | ARCHIVE 002 S01 | 1 / 1 | `492c18ba345664b7` | yes | 578.7 / 614.7 | +6.2 % | 2.54 / 5.73 | 102 PNG, 419,600,578 B |
| final | ARCHIVE 003 S01 | 1 / 1 | `65a3e497b9bcdd7f` | yes | 521.6 / 500.9 | −4.0 % | 2.73 / 5.52 | 102 PNG, 218,132,105 B |
| high | ARCHIVE 001 S07 | 1 / 1 | `bb7226b1630f5558` | yes | 256.7 / 287.4 | +12.0 % | 4.56 / 6.39 | 102 PNG, 190,370,761 B |
| high | ARCHIVE 002 S01 | 1 / 1 | `5d11161efcf2c371` | yes | 314.6 / 325.5 | +3.5 % | 3.41 / 1.39 | 102 PNG, 242,961,796 B |
| high | ARCHIVE 003 S01 | 1 / 1 | `02e07cdb01cbe600` | yes | 274.4 / 283.5 | +3.3 % | 1.19 / 1.21 | 102 PNG, 128,016,679 B |
| preview | ARCHIVE 001 S07 | 3 / 3 (and 1 / 1 warm-up) | `498ee6751b277e3c` | yes | 85.7 / 82.4 | −3.9 % | 1.35, 1.40, 1.29 / 1.30, 1.26, 1.22 | 102 PNG, 89,970,399 B |
| preview | ARCHIVE 002 S01 | 1 / 1 | `5e1f64f9864d1508` | yes | 107.5 / 106.3 | −1.1 % | 1.65 / 1.32 | 102 PNG, 111,190,299 B |
| preview | ARCHIVE 003 S01 | 1 / 1 | `6e55855aceeedd62` | yes | 112.0 / 107.2 | −4.3 % | 1.18 / 1.26 | 102 PNG, 60,694,641 B |
| draft | ARCHIVE 001 S07 | 3 / 3 (and 1 / 1 warm-up) | `84db4ef537051300` | yes | 39.9 / 41.4 | +3.7 % | 1.69, 1.43, 1.44 / 1.69, 1.46, 1.21 | 102 PNG, 41,313,623 B |
| draft | ARCHIVE 002 S01 | 1 / 1 | `1463ad2394bafd72` | yes | 61.1 / 62.5 | +2.3 % | 1.59 / 1.52 | 102 PNG, 50,984,545 B |
| draft | ARCHIVE 003 S01 | 1 / 1 | `6d2c51f624d70387` | yes | 60.8 / 60.1 | −1.2 % | 1.32 / 1.59 | 102 PNG, 28,000,213 B |

Full sha256 values (streamed and kept frames gave the same value in every row; every run of a row gave its row's value):
- final: ARCHIVE 001 S07 `52002cc9d556d80edf6b15329c9560cc7a1c75c643ee4ec7d2d2a1b1d8b2f779`, ARCHIVE 002 S01
  `492c18ba345664b7c99ae7b8c7212e487e5bdc53c873b270b4dae576ae532c99`, ARCHIVE 003 S01
  `65a3e497b9bcdd7f8523f27ac9729bd6c685a75c95da63a8fa6d61ed1e0c7dff`
- high: ARCHIVE 001 S07 `bb7226b1630f55587a5731edb00d25f9d8664d425309a6fc707b590f087cfa64`, ARCHIVE 002 S01
  `5d11161efcf2c371817c17464964d41c40014e4c387dda424a29a4446f76ac4b`, ARCHIVE 003 S01
  `02e07cdb01cbe6005951fd38e4424829af5ce1f753dee0afc9fd7e6123f41b98`
- preview: ARCHIVE 001 S07 `498ee6751b277e3c7ce5aaacdb66e66430ea7c2d3c2bb970a941d585323aaef8`, ARCHIVE 002 S01
  `5e1f64f9864d150841dbd405a02a6658d4e449175d316cd963f0f24a87419329`, ARCHIVE 003 S01
  `6e55855aceeedd6210e30668c9c45058832708f023c9174c067b7b8996a936b6`
- draft: ARCHIVE 001 S07 `84db4ef5370513004e51b8f50e3cf908e69f7de870af98cf0a7c1b504e71be63`, ARCHIVE 002 S01
  `1463ad2394bafd72970c3f2da3b5163089c3a46511c81d989a86e1ea3fee402f`, ARCHIVE 003 S01
  `6d2c51f624d703876e92eb639531bd87426856a27b9cab097a2382e97eebde6b`

Repeats gave one value each: draft ARCHIVE 001 8 of 8 runs, preview ARCHIVE 001 8 of 8, final ARCHIVE 001 4 of 4. The
streamed values now equal the first attempt's kept-frame values wherever both exist (draft `84db4ef5…`, preview
`498ee675…`, final ARCHIVE 001 `52002cc9…`, final ARCHIVE 002 `492c18ba…`): render 2.6.1 changed the streamed bytes, as
its amendment says, and not the kept-frame bytes. As before, the intermediates were deleted with the scratch trees.

**Verdicts.**

| Tier | sha256 check ARCHIVE 001 / 002 / 003 | Overhead, ARCHIVE 001 | Verdict |
|---|---|---|---|
| final | PASS / PASS / PASS | +4.8 % (no limit applies) | PASS: `png` |
| high | PASS / PASS / PASS | +12.0 %, one pair at unequal load (no limit applies) | PASS: `png` |
| preview | PASS / PASS / PASS | −3.9 %, at most 5 % | PASS: `png` |
| draft | PASS / PASS / PASS | +3.7 %, at most 5 % | PASS: `png` |

**Overhead.** From each run's log (render loop: scene built to last frame; tail: last frame to shot rendered): at draft
and preview the `png` render loop is as fast as the streamed one or faster per frame (no encoder runs beside it), and its
tail (encode from files, validation, release) adds 1 to 4 s. At final, at low load (ARCHIVE 001, second pair, load about
1.2), the loop took 436.8 s with `png` and 421.1 s streamed (+3.7 %), the tail 12.1 s and 3.6 s; the final `png` tail
is 12 to 29 s. High and final are one run per mode per archive (two for final ARCHIVE 001) under varying load, so their
figures are indications: high ARCHIVE 001 ran its `png` half at load 6.39 against 4.56, while ARCHIVE 002 and 003 at
equal or lower load gave +3.5 % and +3.3 %. The first attempt's +20.6 % and +21.7 % at final (with a frame-copy watcher,
and x264's AVX-512 code off only on the `png` side) are not reproduced.

**Disk.** Every `png` run kept exactly 102 PNGs (`frameSet.count` = `released.frames` = the shot's `renderFrames`), the
same byte count on every repeat, and released them once the shot verified. Per frame: 0.27 to 0.50 MB at draft (360×640
RGBA), 0.60 to 1.09 MB at preview (540×960), 1.26 to 2.38 MB at high (810×1440), 2.14 to 4.11 MB at final (1080×1920);
the plan's probe gave about 3.6 MB at final. The admission bound (`DISK_BOUNDS.frameBytesPerPixel`,
2.4 bytes a pixel: 0.55, 1.24, 2.80 and 4.98 MB a frame) is above every set, whose averages reached 83 to 90 % of it;
a 102-frame final shot is admitted at about 508 MB plus `reserveMB` (2048). The bound and the reserve are unchanged;
`tests/estimate-disk.test.ts` checks the measured sets against the bound and the disk plan. With one worker the peak is
one shot's set (420 MB here); the lowest free disk during any run was 3407 MB. `fae estimate` keeps counting the files a
run leaves behind (shot MP4s, and Cycles frames, which no run releases): with the committed retention, kept Three.js
frames are freed shot by shot and count in preflight's disk plan and the job admission only.

**Frames inspected** (final, frame 51 decoded from each kept-frame intermediate, 1080×1920, byte-identical to the
streamed file). ARCHIVE 001 S07: the cream receiver nameplate on the dark body, a blue-violet bloom above, the
background in depth-of-field blur; the two small white wedges at the ends of the plate are still there (for the set's
owner, not judged here). ARCHIVE 002 S01: the "SECTOR 7 / LIVE" monitor with four waveform traces, a soft glare and
out-of-focus keys below. ARCHIVE 003 S01 (first look at this shot): two suited figures walking towards the camera in a
dark room, the front one in a white hard hat holding a tablet with a green waveform; a thin dark vertical line runs from
the hard hat down over the front figure's face to the chest (strap or harness geometry, or a clipping line; for the
character's owner, not judged here). No black frame, tearing or missing texture in any of them.

**The change.**
- `config/render.json`: `frames.persist` `png` for draft, preview, high and final, and its `$comment`. The parsed
  `RenderConfig` before and after differs only in `frames.persist` (52 keys compared; the schema drops `$comment`).
- The schema defaults in `src/core/config.ts` stay `none` (its comment says why): they apply only to a configuration file
  without the `frames` block or a tier it leaves out, that is one written before Part VI, which streamed. Every
  production run reads the committed file, which names all four tiers, so the default never decides one; and a file
  that does not mention frames should not start keeping them on disk (up to 508 MB a final shot by the bound).
- Tests pin the shipped behaviour: `tests/pipeline-seams.test.ts` (the committed file keeps frames at every tier; a
  file without the block, or a tier it leaves out, streams), `tests/shot-render-frames.test.ts` (a render without
  `--frames` keeps the frames and gives the intermediate of `--frames none`), `tests/render-stage.test.ts` (every Three.js
  job is admitted against the disk at the bound), `tests/estimate-disk.test.ts` (the measured sets), and the
  preflight, register and render-stage tests that expect kept frames by default or pass `--frames none` where they test
  the streamed path.
- After the change, with no `--frames` option, a scratch copy of ARCHIVE 001 S07 rendered at draft and at preview
  (`FAE_OPERATOR=claude-agent`, `--yes`, scratch copy deleted afterwards) recorded `frames.persist` `png` from the
  config in its `render-config.json`, kept and released 102 frames (`frameSet.mode` `png`) and gave `84db4ef5…` and
  `498ee675…`, the values above: the config takes the path the `--frames png` runs took.

**Shot keys.** `frames.persist` is in no shot key (`visualShotKey` does not read it, and the kept-frame key is not part
of a shot's key), so intermediates already in the cache stay valid. The key gate of X8 gives
`bd4f9b11cbc3b35178a6b51f7e4b8eb44f15c9c03d1b72527efc2032d919c52d` after the change, equal to its reference. The run
record's `renderConfig.hash` does include it, so runs after the change record another render-configuration hash; no code
compares that hash to reuse anything.

**Resume.** `FRAME_RESUME_CAPABLE.threejs` is unchanged: draft and final `true`, preview and high `false`. Keeping frames
at preview and high therefore gives no mid-shot resume there: a shot interrupted part-way at those tiers leaves its
partial set, and the next run discards it and renders the shot again from frame 0 (the log says `not resume-capable
yet`, preflight lists the frames as not reused), and `render --shot S --frames a-b` is refused there. At draft and final
an interrupted Three.js shot now resumes from its last recorded frame by default, behind the overlap canary. Making
preview and high resume-capable needs the seek-determinism gate (`tests/frame-seek-determinism.test.ts`) at those tiers.

**Not run.** The check covers one shot per archive per tier on one machine (AVX-512, ffmpeg 6.1.1-3ubuntu5, x264 164
r3108, SwiftShader): byte identity holds per ffmpeg build, and since both encodes now take the same arguments it is
expected on other machines too, but that was not measured. High and final overheads rest on one or two runs per mode.
No whole film was rendered with kept frames for this amendment. The seek-determinism gate at preview and high was not
run. Scenario G and the QC-verdict-stability gate were not run again on render 2.6.1; the encode-equivalence,
render-stage-parity, shot-render-frames and frame-seek-determinism gates passed at `a52000f` (36 of 36 tests).

**A comparison with CI changes the browser too** (recorded 2026-12-22). The frames of this ADR were drawn by Chromium
158.0.8127.36, the build a cloud session's image holds in the place of Playwright 1.63.0's own revision 1243; CI
downloads that revision, 153.0.8010.12 ([DEPENDENCIES.md](../../DEPENDENCIES.md), "Upgrades deliberately not taken").
A byte difference between frames of this machine and frames of CI can therefore come from the browser as well as from
the CPU, and a record of such a comparison names both. A frame set never mixes them: its key holds the Chromium version
and the WebGL renderer.

## Amendment (2026-12-22): preview and high resume mid-shot

`FRAME_RESUME_CAPABLE.threejs` is `true` at every tier. The seek-determinism gate
(`tests/frame-seek-determinism.test.ts`) now draws draft, preview, high and final on every run of the file, in CI's
`integration-render` too, so a tier cannot stay marked without its proof.

Run on 2026-12-22 in the heavy lane (`testbed-cinematic-reference` S05 and S11, frames 7 and 8 drawn after a fresh load
against the same frames of an uninterrupted render, SHA-256 of the PNG; Chromium 158.0.8127.36, SwiftShader):

| Tier | S05 f7, f8 | S11 f7, f8 | Result |
|---|---|---|---|
| draft | `dbfb2daafedb`, `3015bfda9c8d` | `998ee9cc5799`, `3dd63ae84308` | equal (350 s, load about 25) |
| preview | `e5bcde977356`, `6459439a61cc` | `3958939f3bc2`, `3b73dfbd831d` | equal (446 s, load about 40) |
| high | `45d87c46dc08`, `cb7e21a5a7c2` | `b9d3a0aa6bfe`, `3e6320d416ff` | equal (213 s, load about 18) |

Final was not proven again on that machine that day: with other work at a load of 40 to 50 its test ran into its 900 s
limit. Its proof is the runs of 2026-12-17 and 2026-12-21 above, and CI's runs of 2026-12-22 (`7248dfe`, its own
Chromium), which passed at draft and final. In the same run the first attempt at high ended when the system's
out-of-memory killer took its browser; the run in the table was made later, alone in the lane.

A shot interrupted part-way at preview or high now resumes from its last recorded frame, behind the overlap canary, as at
draft and final, and `render --shot S --frames a-b` works there. The refusal, the log line and preflight's text for a
tier that is not capable stay for a tier added later without the gate. No shot key and no frame key changes.
