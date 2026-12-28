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
| `measureShotFeet(src, payload, frames, opts)`, `freshFrames(total)`, `FeetSource`, `ShotFootContact` | the foot contact of a loaded shot: `FAE.feet` samples of every frame, every 12th frame plus the first and the last sampled again on a newly loaded page, the sub-frames the discontinuity bisection asks for (batched) → the contact-metrics report of `src/engines/character/contact-metrics.ts`; what must be measured (cast, frames) comes from the payload |
| `measureFeet({...})` | the foot contact of a finished shot, without rendering it → its `footContact` record and the full report |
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
  uses `src/cli/lookdev.ts`. Both draw the newest figures the library has, or stop (`--as-production`: the figures of a film
  today).

## Dependencies

character (rig and locomotion inside the same browser bundle; the only two-way pair, allowed by the architecture
test), core, lib/media (ffmpeg, encoding args). No network. Chromium comes pre-installed (Playwright 1.63 pinned).

## Errors and logging

Browser console errors and page errors are logged per shot and counted; a shot whose frame count or size does not
match is re-rendered (`verifyShotFile` in the pipeline). Transient browser failures are retried by the runner.

A shot rendered by `renderShot` (a run with `--frames none`; by default every tier keeps its frames and the pipeline
encodes them from files, ADR-037) has its frames piped into one ffmpeg process (`ffmpegPipe` in
`src/lib/media/ffmpeg.ts`). An encoder that exits before the shot's last frame (a full disk, a kill, a binary that does
not start) fails that shot with the encoder's own error (`ffmpeg exited <code>` and the end of its output, the error of
the start, or `ffmpeg exited before its input ended` for an exit 0): the frame loop stops at the failed write and the
`.partial.mp4` is removed. It does not end the process, as it did while nothing handled the pipe's error or the
encoder's exit, so the other shots of the run are not lost with it. The Cycles look grade
(`src/engines/cycles/grade-stage.ts`) and the exposure preview's PNG decode also fail with the child's error and never
end the process.

## Cache

Shot key = visual fields of the shot + render frames + cast definitions + **bundle hash** + quality + seed + the
shot's locomotion (`loco`: the version and the hash of its plans; design D10).
The bundle hash is taken from the built files, so edits that do not change the bundle (comments, Node-only core
modules) do not re-render anything; narration/caption/sound edits never re-render.

## Tests

`tests/catalog.test.ts`, `tests/optics.test.ts`, `tests/pipeline.test.ts`, `tests/pipeline-v2.test.ts`,
`tests/encode.test.ts`, `tests/ffmpeg-pipe.test.ts` (an encoder that exits early fails the shot),
`tests/shot-render-frames.test.ts` and `tests/frames.test.ts` (kept frames, resume, the canaries, failed frames),
`tests/runtime-session.test.ts` (`RuntimeSession.open` closes the browser when a step after the launch fails).
Locomotion and foot contact: `tests/locomotion-runtime.test.ts` and `tests/locomotion-determinism-runtime.test.ts`
(the plan controller on the Node character harness: the six metrics against the owner limits, sequential against
fresh evaluation over start and fps), `tests/foot-contact-host.test.ts` (`measureShotFeet`, the batched bisection, the `footContact`
record of `renderShotFrames`), `tests/foot-contact-drawn.test.ts` (the metrics on the drawn feet: a correct walk passes;
raised, sliding, tilted, missing or hidden feet fail), `tests/foot-contact-cases.test.ts` (the cases of
`src/cli/foot-contact.ts`), `tests/character-purity.test.ts`. The floor table: `tests/ground.test.ts` and
`tests/floor-parity.test.ts` (rays cast down on every built set, and the outlines of what stands on the floor against
what is drawn), `tests/floor-flush.test.ts` (paint and grating level with the floor, `levelFloor`, walks across them).

## Changelog

- 2.8.0 + contract 1.8.0 — Stage III Part VI (global stage 4), close-out: sets. Contract 1.8.0 adds `fixedPoint` (a point of the spec
  before the shot runs) and `movedBy` (what the characters of a shot change in its set).
  - One set for a scene: `RuntimeShot.setSeed`, the seed of the first shot of the scene (`setSeedOf`, `src/core/scenes.ts`),
    draws the dressing of the set, the props, the materials and the open ground. The camera, the particles in the air and
    the noise of the passes keep `seed`. Before, a cut inside a scene turned the stools, changed the textures and moved
    the dunes ([CONTINUITY.md](../production/CONTINUITY.md#the-set-across-a-cut)).
- 2.7.0 + contract 1.7.0 — locomotion 2.0.0 (design D1–D10, ADR-050). Contract 1.7.0 adds `objectsIn`.
  - The runtime payload carries `locomotion: { version, plans }` (`shotLocomotion`, from `planShot` of the
    character engine, with the measured legs of identity models). `runtime/character.ts` draws each
    character from its plan (`sampleAt`): root, pelvis and both two-segment feet; `runtime/legs.ts` reaches
    the planned ankle and ball analytically (hip–knee–ankle in the plane of the planned knee, clamped at
    the leg's reach), so the planted foot stays where the plan put it. The controller of legacy locomotion 1.0.0 and the planted-foot IK
    of contact models 2 and 3 are removed, and the payload has no field `contact` any more. A set has one geometry: what it kept as it
    was for the films on the old walk went with that walk.
  - The camera follows `rootAt` of the plan for a tracked character (`runtime/camera.ts`).
  - `FAE.feet(frames)` v2 (`runtime/feet.ts`): heel, ball, toe tip and the sole frame of both feet, for the procedural
    rig and for identity models, with the planned contact window, at any time including sub-frames. What it reports is
    drawn: up to ten vertices of the sole per foot (medial and lateral, under the heel, the foot and the toe), the
    heel, ball and toe tip as points fixed to the drawn foot and toe bones, and the lowest vertex of each region. A
    foot without drawn vertices reports none (null), never a value.
  - Every rendered shot with characters is measured: `renderShot` and `renderShotFrames` write
    `output/<id>/qc/foot-contact/<quality>/<shot>.json` and return `footContact` (drift, penetration, lift, IK error,
    discontinuities, unexplained lock loss, fresh-load mismatch, what was not measured; pass against
    `FOOT_CONTACT_LIMITS`); the Three.js backend records it in the shot's state for the QC check. The cast and the
    frame count are the payload's, and a foot outside the set's floor is not measured, so a missing one fails. A
    measurement that throws is tried once more on a newly loaded page; if it fails again the shot keeps its render and
    has no record, and the render stage measures a cached shot without a current record again (`measureFeet`), without
    rendering it.
  - M4: when a selected frame that is rendered again differs from its record, every frame of the shot is rendered again
    from a fresh load, so no film mixes frames of two runtime states. The event `frames.nondeterministic`
    (`rerendered: true`) is written before the frames are discarded, a retry after a crash finishes
    the whole shot, and the frames stay named in the shot's record (`frameSet.nondeterministic`), which QC reports. (The
    overlap canary of a resumed shot is separate: it discards the kept frames.)
  - Paint has no height. The road, its centre line and the service track of the array exterior, the walkway lines and
    the drop zone of the research platform, the corridor's lines, the biotech laboratory's line and the floor behind the
    laboratory's door are cut into the floor instead of lying 1 to 15 mm over it (`runtime/geometry.ts` `levelFloor`:
    one surface, one material per patch, no overlap, so nothing flickers, and Cycles gets the same mesh), and the
    corridor's grating is let into it (its bars were 31 mm over it). `tests/floor-flush.test.ts` walks across and along every
    one of them within the owner's limits. In the biotech laboratory the desk's stool stands clear of the operator's
    place. Environment versions: array exterior, biotech laboratory, service corridor and research platform 1.1.0.
  - Steps have one table (`library/stairs.ts`): the control centre's aisles, the telescope's steps and the stairs of the
    research platform are drawn from the treads that the floor table gives to the feet. Up to here the last tread of the
    control centre ended 5 cm in front of the tier, whose metal edge went on across the aisle as a 2 cm lip; the last step
    of the telescope ended 5 cm before the round edge of its platform; the stairs of the research platform came down in the
    laboratory module's wall and under a railing. The treads of the control centre are 0.30 m deep (0.27 m), because the
    boots of the two largest identities had their ball on the edge of a shorter one. `tests/floor-parity.test.ts` holds every tread to
    the picture.
  - The floor table (`library/floors.ts`) has every level that is left: the pad of the station exterior, the chamfers of
    the laboratory's platform and the control centre's tiers, and the ring around the observatory's dome slot. Beyond
    its area a set has no floor: `floorAt` gives null, and the foot metrics report such a foot as not measured.
    `tests/floor-parity.test.ts` casts rays down on every built set and holds the table to 2 mm.
  - The ground of the station exterior is a pure function of the seed (since 2.8.0 the scene's) (`library/terrain.ts`); the mesh is built from it
    (the same vertices as before, bit for bit) and `floorAt(env, x, z, seed)` reads it on the drawn triangles, with its
    slope. Without a seed the set has its pad only. `shotSeed` (`src/core/math.ts`) is the one formula for the seed of a
    shot (and through it of a scene); `noiseField` moved there from `runtime/textures.ts`, which still exports it.
  - The floor table also has the outlines of what stands on the floor (`objects`, `objectAt`): desks, stools, racks,
    crates, railings, stilts. The same test holds them to the drawn sets both ways. `fae validate` warns about a foot in
    one of them (`story/furniture.ts`), the story generator stages nobody there, and
    `tests/cast-clear-of-set.test.ts` looks at the feet and legs of every committed testbed on the drawn set and props,
    and at the room between two characters.
  - What stands on a set's floor gives way to the shot (`objectsIn(envId, characters, at)`: the outlines as the shot has them,
    one answer for the runtime and for the validator): a stool of the control room that nobody sits on is pushed aside when
    someone stands in its place. The control room is entered at x = 2 on the top tier, where the shots and the floor table
    have the entrance: a sliding door with a passage behind it, open when somebody comes through. The laboratory's entrance
    door stands wide open beside its approach, and the outer desks of the control room's last row stand 35 cm further out.
    `tests/cast-clear-of-set.test.ts` walks the cast of ARCHIVE 001–003 through all of it.
  - The shadow maps of a set go to the lamps that light the ground under the action most (`ctx.shadowCasters`), as many as
    before: the first lamp of a ceiling rig, two of the four lamps of the laboratory, one floodlight of the platform and one
    work light of the observatory had them whatever the shot showed, and a runner at the other end of the corridor cast no
    shadow. `tests/set-shadows.test.ts`.
  - A prop on open ground stands on the drawn ground and leans with it; its height counts from there, in the runtime and for
    `@prop` targets (`tests/open-ground.test.ts`). It kept its height over the level of the pad and hovered over a dune.
  - Shot keys gain `loco` (see Cache): every key of a shot changes once.
- 2.6.1 — Stage III Part VI (global stage 4), WP11 (ADR-037, activation of `frames.persist`). Contract unchanged.
  `renderShot` streams a shot into ffmpeg with the encoder arguments of the encode from kept frames
  (`deterministicIntermediateArgs` of `src/lib/media/encode-frames.ts`: x264's threaded lookahead off and, on an
  AVX-512 CPU, x264's AVX-512 code off), so the same frames give the same intermediate whether they were streamed or
  kept. Before, the streamed encode passed `INTERMEDIATE_ARGS` as they are, and on an AVX-512 CPU its bytes depended on
  what x264's memory held. The bytes of a streamed intermediate change on an AVX-512 CPU (and wherever the threaded
  lookahead decided otherwise); the frames are drawn as before and the shot key is unchanged, so an intermediate already
  in the cache is kept, not encoded again. Test: `tests/shot-render-frames.test.ts` ("--frames none streams with the
  arguments of the encode from kept frames"). The activation itself is a configuration change, not a runtime one:
  since 2026-12-21 `config/render.json` sets `frames.persist` to `png` at every tier (ADR-037, amendment 2026-12-21),
  so a Three.js shot renders through `renderShotFrames` and is encoded from its kept frames unless the run passes
  `--frames none`.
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
