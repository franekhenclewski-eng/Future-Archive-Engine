# Render engine

**Purpose.** Draw the pictures. A Three.js runtime (sets, props, lights, cameras, post-processing, characters) is
bundled with Vite and driven frame by frame in headless Chromium on SwiftShader.

## Public interface

`src/engines/render/index.ts` (Node, no browser):

| Export | Meaning |
|---|---|
| `environments`, `props`, `resolveAnchor`, `POST_CONTROLS` | the asset catalog: the contract between the story validator and the runtime |
| `QUALITY`, `WORKER_MEMORY_MB`, `QualityName`, `QualityProfile` | final / preview / draft profiles and per-worker memory |

`src/engines/render/host/index.ts` (loads Playwright):

| Export | Input → output |
|---|---|
| `ensureRuntimeBuilt(log)` | builds `dist/runtime` if its sources changed → **bundle hash** (render cache key) |
| `RuntimeSession`, `renderShot({...})` | spec + shot + quality → `output/<id>/shots/<q>/<shot>.mp4` (+ inspection samples for QC framing) |
| `renderShotFrames({...})` | the frames to do of one shot → PNG files in its kept-frame folder, each recorded under the set's key (`src/lib/media/frames.ts`, ADR-037); the caller encodes them |
| `measureShotFeet(src, payload, frames)`, `freshFrames(total)`, `FeetSource`, `ShotFootContact` | the foot contact of a loaded shot: `FAE.feet` samples of every frame, a fresh-load check of 12 frames, the sub-frames the discontinuity bisection asks for (batched) → the contact-metrics report of `src/engines/character/contact-metrics.ts` |
| `payloadHashOf`, `canaryFrame`, `RendererFingerprint` | parts of the key of kept Three.js frames (the runtime payload's hash; the Chromium build and WebGL renderer) and the frame the overlap canary renders again |
| `renderStills(spec, requests, quality, dir)` | look-dev PNGs |

## Inputs and outputs

- Inputs: a validated spec, quality profile, runtime bundle.
- Outputs: per-shot intermediates (x264 CRF 12), stills, framing samples (`FAE.inspect`).

## Look-dev

- `src/cli/lookdev-env.ts`: renders fixed views of one location under one lighting preset, with an optional
  stand-in character for scale, and tiles them into `output/_lookdev/env/<env>-<preset>.jpg`. Usage:
  `npx tsx src/cli/lookdev-env.ts <environment> [preset] [preview|final] [time]`.
- [../lookdev-environments.jpg](../lookdev-environments.jpg) is a dated sheet: it was committed with the tool on
  2026-12-03, when the six modular-kit locations were added, and has not been re-rendered since. It is a
  look-dev preview, not a render of a film.
- Per-shot stills of a film: `npm run fae -- stills <id> S04:1.5 --quality draft`; the CLAUDE.md look-dev loop
  uses `src/cli/lookdev.ts`.

## Dependencies

character (rig and locomotion inside the same browser bundle; the only two-way pair, allowed by the architecture
test), core, lib/media (ffmpeg, encoding args). No network. Chromium comes pre-installed (Playwright 1.63 pinned).

## Errors and logging

Browser console errors and page errors are logged per shot and counted; a shot whose frame count or size does not
match is re-rendered (`verifyShotFile` in the pipeline). Transient browser failures are retried by the runner.

A shot's frames are piped into one ffmpeg process (`ffmpegPipe` in `src/lib/media/ffmpeg.ts`). An encoder that exits
before the shot's last frame (a full disk, a kill, a binary that does not start) fails that shot with the encoder's
own error (`ffmpeg exited <code>` and the end of its output, the error of the start, or
`ffmpeg exited before its input ended` for an exit 0): the frame loop stops at the failed write and the
`.partial.mp4` is removed. It does not end the process, as it did while nothing handled the pipe's error or the
encoder's exit, so the other shots of the run are not lost with it. The Cycles look grade
(`src/engines/cycles/grade-stage.ts`) and the exposure preview's PNG decode also fail with the child's error and never
end the process.

## Cache

Shot key = visual fields of the shot + render frames + cast definitions + **bundle hash** + quality + seed + the
shot's locomotion (`loco`: the version, and for a planned shot the hash of its plans; design D10).
The bundle hash is taken from the built files, so edits that do not change the bundle (comments, Node-only core
modules) do not re-render anything; narration/caption/sound edits never re-render.

## Tests

`tests/catalog.test.ts`, `tests/optics.test.ts`, `tests/pipeline.test.ts`, `tests/pipeline-v2.test.ts`,
`tests/encode.test.ts`, `tests/ffmpeg-pipe.test.ts` (an encoder that exits early fails the shot),
`tests/shot-render-frames.test.ts` and `tests/frames.test.ts` (kept frames, resume, the canaries, failed frames),
`tests/runtime-session.test.ts` (`RuntimeSession.open` closes the browser when a step after the launch fails).
Locomotion and foot contact: `tests/locomotion-runtime.test.ts` and `tests/locomotion-determinism-runtime.test.ts`
(the plan controller on the Node character harness: the six metrics against the owner limits, sequential against
fresh evaluation over start and fps), `tests/locomotion-legacy-runtime.test.ts` (the frozen legacy controller of
pinned productions), `tests/foot-contact-host.test.ts` (`measureShotFeet`, the batched bisection, the `footContact`
record of `renderShotFrames`), `tests/character-purity.test.ts`.

## Changelog

- 2.7.0 + contract 1.6.0 — locomotion 2.0.0 (design D1–D10, ADR-050).
  - The runtime payload carries `locomotion: { version, mode, plans }` (`shotLocomotion`, from `planShot` of the
    character engine, with the measured legs of identity models). In `plan` mode `runtime/character.ts` draws each
    planned character from its plan (`sampleAt`): root, pelvis and both two-segment feet; `runtime/legs.ts` reaches
    the planned ankle and ball analytically (hip–knee–ankle in the plane of the planned knee, with a soft reach
    limit), so the planted foot stays where the plan put it. A production pinned to legacy locomotion
    (`src/core/locomotion-pin.ts`) is drawn by `runtime/legacy-controller.ts`, the 1.0.0 controller frozen as it was
    (its frames are unchanged). The planted-foot IK of contact models 2 and 3 (`runtime/contact.ts`) is removed; the
    payload field `contact` is no longer read.
  - The camera follows `rootAt` of the plan for a tracked character (`runtime/camera.ts`).
  - `FAE.feet(frames)` v2 (`runtime/feet.ts`): heel, ball, toe tip and the sole frame of both feet, for the procedural
    rig and for identity models (their foot and toe bones and lowest skinned vertices), with the planned contact
    window, at any time including sub-frames.
  - Every rendered shot with characters is measured: `renderShotFrames` writes
    `output/<id>/qc/foot-contact/<shot>.json` and returns `footContact` (drift, penetration, lift, IK error,
    discontinuities, unexplained lock loss, fresh-load mismatch; pass against `FOOT_CONTACT_LIMITS`); the Three.js
    backend records it in the shot's state for the QC check.
  - M4: when the overlap canary finds a nondeterministic shot, every frame of the shot is rendered again from a fresh
    load (the event carries `rerendered: true`), so no film mixes frames of two runtime states.
  - Shot keys gain `loco` (see Cache): every key of a shot of a planned production changes once; a pinned
    production's keys change once by the constant `loco: { v: '1.0.0' }`.
- 2.6.0 — Stage III Part VI (global stage 4). Contract unchanged (the new host exports are additive). The engine
  version is not part of any cache key.
  - WP4 (ADR-037): `renderShotFrames` renders a shot's frames into its kept-frame folder and records each one, so an
    interrupted render resumes from its last recorded frame; an overlap canary renders the last recorded frame again
    and discards every frame on a mismatch (`seek-nondeterministic`); a selected-frame re-render logs a changed picture
    as `nondeterministic frame`; a frame that fails `FRAME_ATTEMPTS` times fails the shot, and an abort is not a
    failure. The key of kept frames adds `payloadHashOf` and the `RendererFingerprint`. It runs only when a run keeps
    frames (`--frames png`, a frame range, or a tier whose `frames.persist` is `png`); `frames.persist` is `none` for
    every tier, so a shot still streams into the encoder through `renderShot`, which now checks the run's signal
    before every frame.
  - Fixes: `renderShot` awaits each frame's write, so an encoder that exits early fails the shot with its own error
    instead of ending the process; `RuntimeSession.open` closes the browser when a step after the launch fails (the
    open browser kept the process alive). The quality profile hash is computed by `hashOf` of `src/core/canonical.ts`
    (ADR-049; the same hash, held by the golden vectors of `tests/canonical.test.ts`). A comment in `pbr.ts` states
    the range of the height field.
- 2.5.0 — optional bloom input clamp (`look.bloomClamp: "glint-clamp@1.0.0"`, decision D3) and per-shot
  in-scattering strength (`shot.look.inscatter`, decision D4). Both off unless a spec names them; ARCHIVE payloads
  and frames unchanged.
- 2.4.0 + contract 1.4.0 — floor data per set (`library/floors.ts`: walkable area with door approaches, raised
  levels, stairs; `floorAt`), shared by the control centre builder, the composer and the validator; object-ID matte
  pass (`runtime/matte.ts`); `FAE.feet(frames)` (ankle and toe samples with the expected contact); optional payload
  fields `contact: 2` and `tone: 'neutral'` (parity lighting experiment only).
- 2.3.0 + contract 1.3.0 — catalog: every environment has a semver `version`; optional `surfaces` (named points on working surfaces, resolvable like anchors); `seatHeight` on seat props (stool 0.65, office chair 0.51). The lab-interior console is layout data (`library/layouts/lab-interior.ts`, `LAB_CONSOLE`, `labSurfaces`) shared by the builder and the catalog; ARCHIVE 001 preview stills byte-identical. Document 09 §9.7.
- 2.2.0 + contract 1.2.0 — optional `models` in the runtime payload (cast id → identity model URL); the host serves identity assets from `output/_assets/identities` under `assets/identities/` (`resolveServedFile`, refuses paths outside both roots). Without `models` rendering is unchanged.
- 2.1.0 + contract 1.1.0 — the runtime can describe a loaded shot for other backends: `FAE.sample(frame)` (camera, lights, exposure, fog) and `FAE.exportSet(frame)` (GLB of the static set), exposed as `RuntimeSession.sample()` / `exportSet()` (`src/engines/render/runtime/describe.ts`). Rendering is unchanged.
- 2.0.0 — GTAO, thin-lens DOF, PMREM reflections, six new sets, modular kit (production upgrade).
- 2.0.0+contract 1.0.0 — public entries; encoding args moved to `src/lib/media/encoding.ts`; render cache keyed
  by the built bundle hash instead of the source hash.

## Versioning and rollback

- Implementation version and contract version live in `src/engines/render/manifest.ts` (rules: `src/core/engine.ts`).
- Bump `version` with every change to this engine and add a line to the changelog below.
- Bump `contract` MAJOR when a public export of `src/engines/render/index.ts` changes incompatibly, then update the `dependsOn`
  range of every dependant and run `npm run fae -- engines`.
- Roll back this engine alone: `git checkout <commit> -- src/engines/render` then `npm run check` and
  `npm run fae -- engines`. The architecture test fails if the rolled-back code imports an engine its manifest
  does not declare; the registry fails if contracts no longer match.
