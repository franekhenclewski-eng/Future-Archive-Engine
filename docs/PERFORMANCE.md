# Performance — where the time goes (measured)

All figures were measured in a 4 vCPU / 16 GB cloud container without a GPU (Chromium + SwiftShader). Each figure
names its source. Re-measure after any change to the render, audio or encode path and update this page.

## A film run, by stage

Source: `projects/archive-001-the-last-signal/production.json`, run `2026-12-03T17-54-47-445Z` (preview
quality, 11 shots, 43.2 s, 1296 frames, nothing cached):

| Stage | Seconds | Share |
|---|---|---|
| render (3D, parallel workers) | 206 | 56 % |
| compose (filter graph + delivery encode) | 92 | 25 % |
| qc (decode, loudness, exposure, Whisper on every line) | 48 | 13 % |
| audio (Kokoro narration, SFX, mix, master) | 19 | 5 % |
| validate, approval, runtime, captions | < 2 | — |

The render dominates; the compose step was the second-largest cost, mostly the delivery encode at the `slow`
x264 preset — paid on every draft and preview too.

### Draft runs after the changes

Source: the run logs of `2026-12-04T04-04-27-759Z` (001), `2026-12-04T04-08-16-658Z` (002) and
`2026-12-04T04-11-59-415Z` (003). Draft quality, review encode, every shot rendered (nothing cached), 3 workers,
CPU-limited. Seconds per stage:

| Film | framing | render | audio | compose | qc | total |
|---|---|---|---|---|---|---|
| ARCHIVE 001 (11 shots, 1323 frames, 268 ms/frame) | 5 | 129 | 11 | 38 | 44 | 228 |
| ARCHIVE 002 (10 shots, 1179 frames, 351 ms/frame) | 6 | 147 | 14 | 19 | 35 | 222 |
| ARCHIVE 003 (10 shots, 1167 frames, 378 ms/frame) | 6 | 160 | 13 | 20 | 37 | 237 |

A whole draft film takes under 4 minutes end to end. The 001 compose ran 2× longer than 002/003's. The cause was
not investigated; possible factors are its 11 shots and its flash/whiteout filters. These are not comparable with
the preview run above: drafts render at a lower resolution and fewer samples.

Re-running a draft after a caption-only fix (every shot cached and verified; audio, captions, compose and QC re-run)
took 67 s for ARCHIVE 002 and 66 s for ARCHIVE 003 (04:18:04 → 04:19:11 → 04:20:17 wall clock).

## Changes made from this audit

| Change | Measured effect |
|---|---|
| Drafts and previews use a review encode (`REVIEW_VIDEO_ARGS`: `veryfast`, CRF 23); final keeps `slow`, CRF 22 | 10 s of ARCHIVE 001: 13.8 s → 3.5 s (4×); SSIM against the source 0.978 → 0.965; still bit-reproducible (`tests/encode.test.ts`) |
| Framing preflight (`fae framing`) before any render | measured 5.5–6.4 s for a whole film (2.4–2.6 s for one shot); catches an off-frame character before a 20–25 min final render |
| Exposure preview (`fae exposure`) | measured 3.3–6.6 s per shot at draft quality (37–66 s per film); dark or clipped shots found without a film render |

## Render features at final quality

Source: `npx tsx src/cli/bench-render.ts final` (details and method in [RENDERING.md](RENDERING.md)): base
1304 ms/frame; reflections ×1.45, AO ×1.80, DOF ×1.32; all three 3066 ms/frame (×2.35). AO is therefore on only
at final quality.

## The locomotion plan of a shot

Every reader of a shot's feet (validator, audio, captions' film description, shot key, Three.js host, Cycles) calls
`planShot`, so one run plans the same shot several times. The plan is kept in memory by the hash of its inputs (the last
64), and a changed input is another plan.

Measured 2026-12-22 on the 39 testbed shots with characters: CPU time of one process on a machine that was busy with
other work (load above 40 on 4 vCPU, which raises CPU time too), the first call after a warm-up shot:

| `planShot` | median | 90 % | max | all 39 shots |
|---|---|---|---|---|
| first call | 27 ms | 171 ms | 919 ms (`testbed-hybrid-control` S02, a walk over raised floor) | 2.7 s |
| the same shot again, before the plan was kept | 26 ms | 141 ms | 452 ms | 2.2 s |
| the same shot again | 11 ms | 43 ms | 62 ms | 0.7 s |

Measured again on 2026-12-23 with the steps, the run, the open ground and the straight walk joined, the same way (load 10 to
17; three processes, which agree within 10 %), on the 45 testbed shots with characters:

| `planShot` | median | 90 % | max | all 45 shots |
|---|---|---|---|---|
| first call | 28 ms | 450 ms | 985 ms (`testbed-locomotion-extended` S01, a walk down two steps) | 5.4 s |
| the same shot again | 0.5 ms | 3 ms | 10 ms | 0.06 s |

A repeated call still resolves the inputs (floor, anchors, targets), because their hash decides. The design's guess of 50 ms per shot
holds for a character that stands or sits, not for a walk: what counts is that a film of ten shots plans in a few seconds at
most, once, against minutes of rendering.

## Not changed, and why

- **Render workers** are already memory-aware (`limitedBy` in each run's timing record says whether CPU or memory
  set the worker count).
- **QC's Whisper pass** is what makes the narration line checks possible; its share of the 48 s was not measured
  separately. It is skipped only offline, with a WARN.
- **Shot cache:** only shots whose visual key changed re-render; audio-only edits re-run audio, compose and QC.

## Remaining cost drivers

- SwiftShader: CPU rasterisation is the hard ceiling. A GPU container would change every figure above.
- The final delivery encode at `slow` (about 1 min per 43 s film, extrapolated from the 10 s measurement) is kept
  deliberately: it is paid once per final.

## Optimization review, December 2026 (Cycles backend, parity, look-dev)

Measured on the 4 vCPU container (no GPU), Blender 4.5.17, review profile (540×960, 16 samples). Status per line:
*fixed*, *measured — no change*, *proposed*.

| Area | Finding (measured) | Status |
|---|---|---|
| Cache behaviour | Three.js shot keys cover only visual fields; Cycles keys add `cyclesSourceHash()` (the statically imported `.py` and every `.json` under `src/engines/cycles/blender`), the MakeHuman asset pins (Part 3), the profile and the Blender minor version; identity assets are keyed by identity + builder source hashes. No stale-reuse path found. | measured — no change |
| Cache over-invalidation | The Cycles source hash includes parity-only code (`pose_source.py`): editing it re-renders every cached Cycles shot (20–25 min each at final) although production output cannot change. Excluding files is only safe with a guarantee they never run in production. | proposed (low priority) |
| Scene initialization | One Blender parity pass = ~45 s build (character 43–47 s, set 1.6–4.7 s) + ~35 s frame; the character is rebuilt and its acting baked for every one of the five passes per shot (~3.7 of ~6.5 min). | proposed: render all parity variants in one Blender process (est. −40 % per shot) |
| Duplicated computation | Single-frame Cycles renders (parity, baseline, look-dev) still bake the acting for every frame of the shot; secondary motion needs the history, so a shorter bake would change pixels slightly. | proposed (only with a measured equivalence check) |
| Unnecessary re-rendering | An interrupted Cycles shot restarts at frame 0 (`renderShotCycles` clears its frame folder): the hybrid testbed's S02 was stopped at 30/75 frames and all 30 were lost. Frame-level resume needs a key over contract + adapter sources + Blender version per frame folder. | proposed (medium priority) |
| Resource loading | Chromium + runtime page open in 0.15–0.19 s (3 runs); the runtime bundle check hashes sources in ~6 ms. Reusing a session instead of `renderStills` saves under 0.5 s per parity shot. | measured — no change |
| Logging | GLTFExporter printed the same "Merged metalnessMap and roughnessMap" warning once per material on every set export (14 identical lines per parity shot). Repeated identical runtime warnings are now logged once per session; errors are never deduplicated. | fixed |
| Memory | Blender peak RSS 1.7–1.9 GB per parity/hybrid pass (`peakRssMb`, new report field); Three.js workers keep their measured 0.9–1.45 GB budgets (`WORKER_MEMORY_MB`). One Blender at a time (runner `blenderSlot`) stays right for 4 vCPU. | measured — no change |
| Safe parallelism | Cycles uses every core; running a Three.js worker beside it costs Blender frame time (not measured in isolation here). Not changed. | measured — no change |

## Part 1 changes, December 2026 (resume, cache key, one Blender process)

Three items that the optimization review above listed as *proposed* are now done. Their rows above are kept as
they were measured; this section records what changed and the numbers after.

| Area | Before | After (measured) | Status |
|---|---|---|---|
| Unnecessary re-rendering | An interrupted Cycles shot restarted at frame 0. | Frame-level resume (`cycles/resume.ts`, `frames.json`). Hybrid S03, draft, 90 frames, interrupted after 30 (354 s), one frame then deliberately truncated: the re-run reused 29 frames, found the damaged one, rendered 61 and took 526 s. The uninterrupted render takes 636 s. | fixed, verified end to end |
| Cache over-invalidation | The Cycles source hash covered every file under `cycles/blender`: editing parity-only code (`pose_source.py`, now also `parity.py`) re-rendered every cached Cycles shot. | The production key is the static import closure of `render_contract.py`. Parity code is imported only when `FAE_PARITY_PASSES` is set (`tests/cycles.test.ts` checks both properties). | fixed |
| Scene initialization | Five Blender processes per parity shot, each building the character and baking its acting again. | One process renders every own- and shared-pose pass (frame, plate, matte, lighting experiments). Only the cycles-spec materials need a second process. Over three runs: S02 does 6 passes in 209–232 s, against 640–950 s as 6 one-pass processes (one pass: 106–159 s); S03 does them in 286–317 s, against 1030–1120 s (one pass: 172–187 s). | fixed |

**The resume key and the set export.** The first end-to-end interruption test failed: the re-run discarded all
30 finished frames. Three's GLTFExporter encodes textures asynchronously and appends each to the GLB's binary
buffer as its encoding finishes. Two exports of the same set therefore contain the same images in a different order,
and their bytes differ, so a key over the GLB's bytes never matched. The key now hashes the GLB's content
(`glbContentHash`: every `bufferView` reference replaced by the hash of the bytes it points at). Three real exports
of hybrid S03 give one hash. The unit tests only exercised the manifest logic, which is why this needed the
end-to-end run.

**What a resumed shot still pays.** Every attempt rebuilds the scene in Blender (scene contract, set import,
characters, acting bake): 100–146 s at draft for hybrid S03. Only the frames are saved, not this set-up. The saving
therefore grows with frame cost: at final quality (about 3 s or more per frame, 20–25 min per shot) an interruption
late in a shot now costs about one build instead of the whole shot.

**Integrity.** A frame is reused only if all of these hold:
- the render key matches: contract, set content, Blender-side sources, pinned MakeHuman assets and Blender version
  (`src/engines/cycles/fingerprint.ts`);
- the file still has its recorded SHA-256;
- it is a complete PNG of the expected size: its chunks are walked from the signature, IHDR first, at least one
  IDAT with data, an empty IEND that ends the file, and no chunk past the end (CRCs are not checked).

Otherwise the frame is deleted and rendered again. A changed input discards every frame, so frames of two
configurations are never mixed.

Benchmarks of the render paths are in docs/RENDER_BASELINE.md, with their history in
`docs/benchmarks/history.jsonl`.


## Scene-build cache (Part 4)

Each Cycles render process builds every cinematic character from scratch: MakeHuman body, costume, helmet, modules
and materials (`cycles/blender/builder.py`). That took 39–47 s per character on 4 vCPU, on every shot, every
resume and every look-dev pass. The build result is now cached as a `.blend` library per character build and
appended on later builds.

**Key.** sha256 over the cache format, the Blender version, the costume iteration (`FAE_CHAR_ITER`), the figure
name, the identity record and the bytes of the builder sources (`builder.py`, `costume.py`, `mh.py`, `pose.py`,
`materials.py`) and of the pinned MakeHuman asset files. A change of any of them is a new key, so a stale build is
never appended. A file that cannot be read is rebuilt and overwritten, never trusted (status `unreadable`). Files are
written to a temporary name and renamed, so an interrupted write leaves no partial file under a key. The temporary name
carries the process id; what a stopped Blender left of one is removed by the next build that writes to the cache.

**Where.** `FAE_BUILD_CACHE`: a directory, or `0` / empty to turn the cache off. The Node side sets it to
`output/_cache/blender-build/` unless the environment sets it (`cycles/blender.ts`), so it lives and dies with
`output/`. About 17.6 MB per character and key. There is no eviction: an old key's file stays until `output/_cache`
is deleted, which is always safe. The render report lists the status per character (`buildCache`: off / miss / hit /
unreadable).

**Correctness, data level** (`cycles/blender/check_build_cache.py`, researcher-hb04). Each scene was reduced to a
digest of everything a render reads:
- objects, parents and bones, world matrices (after the pose is evaluated), custom properties;
- modifiers, constraints, vertex groups and weights;
- vertices, faces with their UVs, attributes and shape keys;
- armature bones and pose, materials and their node trees.

Faces are compared as a set: two fresh builds already have the same faces in a different order (bmesh does not
keep face order from run to run). Results: cold = fresh, warm = fresh, a corrupted file rebuilt = fresh, and two
figures of the same identity in one scene (name clashes) warm = fresh. Times: fresh 30.0 s, warm 0.2 s.

**Correctness and time, pixel level** (`npx tsx src/cli/build-cache-bench.ts testbed-cinematic-reference S01 S07`,
run `20261206-113644`, preview profile at scale 0.25). The same frame is rendered four times: twice without the cache
(fresh-a, fresh-b), then with an empty cache (cold), then again (warm).

| Shot | Run | Build s | Characters s | Frame s | Peak RSS MB | PSNR vs fresh-a (dB) | Cache |
|---|---|---|---|---|---|---|---|
| S01 (1 figure) | fresh-a | 44.9 | 42.4 | 17.9 | 1421 | — | off |
| | fresh-b | 49.5 | 47.2 | 16.6 | 1417 | 46.9 | off |
| | cold | 45.9 | 44.2 | 17.1 | 1417 | 86.5 | miss |
| | warm | **14.8** | 12.7 | 16.1 | 1431 | 86.5 | hit |
| S07 (2 figures) | fresh-a | 87.2 | 83.8 | 19.0 | 2241 | — | off |
| | fresh-b | 85.9 | 83.2 | 18.4 | 2232 | 84.5 | off |
| | cold | 90.4 | 87.1 | 19.1 | 2242 | 81.8 | miss, miss |
| | warm | **28.8** | 26.0 | 20.0 | 2235 | 81.8 | hit, hit |

What this shows:
- **Warm renders are identical to cold renders**: RMSE 0 in both shots. Against an uncached build they differ by
  no more than two uncached builds differ from each other.
- **Uncached builds were never bit-reproducible.** Two fresh builds differ by RMSE 1.15 code values in S01
  (46.9 dB) and 0.02 in S07 (84.5 dB): the same faces in a different order sample differently. With the cache, every render after the first
  uses the same mesh, so repeated renders of a shot are now reproducible. This also helps A/B comparisons.
- **Time.** Character build time falls by about 30 s per character, from 42–47 s to 13 s. What remains in the
  "character" stage is posing and the acting bake, which depend on the shot. Wall time per process for S01 falls from
  64–67 s to 32 s. The hit rate on the second run is 100 %. Peak memory does not change, and the cold run's extra write is within the run-to-run
  spread of the fresh builds.
- **Decision:** the cache stays on by default. The data and pixel checks found no difference beyond the existing
  build-to-build noise, and the rest of the render path is untouched. `FAE_BUILD_CACHE=0` restores the old path
  exactly.

**Blender 5.0.1 (Stage III Part VI, global stage 4).** The cache key includes the Blender version, so a 5.0.1 build
never appends a 4.5.17 one. M9 (`build-cache-bench.ts testbed-cinematic-reference S01`, run `20261220-093714`, 270×480,
review profile) repeated the S01 measurement: build without the cache 43.1 / 43.2 s, into an empty cache 41.0 s (miss),
from the cache 13.2 s (hit); the character stage 41.4 → 11.5 s; the cached frame identical to the frame of the build
that wrote it (RMSE 0); PSNR against the first build without the cache 48.6 dB for the second build and 81.1 dB for the
cached one. The two-character S07 was not measured on 5.0.1 (NOT TESTED). On the reference suite (M5, run
`20261218-234035`), Cycles 5.0.1 costs the same per frame as 4.5.17 within about 8 %. X20 ran M5 again at a92e2de
(run `20261221-065716`, 2026-12-21) on a 2.10 GHz host under load (1-minute load 3.75–9.13 at its suite's step
boundaries, up to 11.4 in 30-s samples taken during the suite): the Cycles first-frame sum
rose 42 % (264.0 s), the next-frame sum 38 % (260.3 s) and the Three.js next frames 37–62 %, with byte-identical scene
contracts and pixel-identical Cycles frames for S01, S04 and S05, so the machine, not the code; the M5 figures stay the
cost record.
The tables and their reading are in [production/RENDERERS.md](production/RENDERERS.md) §5.2 and §5.3; the figures above
for 4.5.17 stay as measured.
