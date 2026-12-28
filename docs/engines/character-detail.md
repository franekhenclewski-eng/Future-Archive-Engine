# Character detail engine (Stage III Part V, opt-in)

**Purpose.** Appearance detail for generated characters, for validation: which parts of a character (eyes, teeth,
hair, skin regions, equipment) need detail in a shot, decided from coverage and visibility; facial anatomy, eye and
oral checks on exported head geometry; rig compatibility contracts for the face, jaw, eyes, scalp and hair; a hair
system with approximate dynamics; identity consistency checks. Full documentation:
[docs/character-detail/README.md](../character-detail/README.md).

**Status.** Opt-in, validation only. Registered in `src/pipeline/engines.ts` with `required: false`; run modes default
to `disabled`; `production-opt-in` is refused while `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` is false, and every mode
but `disabled` is refused for ARCHIVE 001–003. No production render, approved project or character-generation
workflow uses it. Renderer integration is Stage III Part VI (global stage 4).

**How it is switched** ([ADR-048](../production/adr/ADR-048-engine-activation.md)). The manifest's `activation` is
`run-mode`: the mode is the `--mode` flag of `npm run detail -- head-export`, `views` or `hair-body`, else
`FAE_CHARACTER_DETAIL`, else `disabled` (`resolveRunMode` in `src/core/run-mode.ts`; an unknown mode is an error, never
a fallback). Its `production: false` is the value `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` reads, so `production-opt-in`
stays refused until a production stage consumes the engine;
[docs/character-detail/README.md](../character-detail/README.md) is what opens it. `npm run fae -- engines` prints the
switch, the state now, whether a production consumes the engine and that document. With
`FAE_CHARACTER_DETAIL=validation`, a production run's QC also reports the `character-detail-plan` check
(`src/pipeline/character-qc.ts`); nothing is handed to a renderer.

## Public interface (`src/engines/character-detail/index.ts`)

| Export | Meaning |
|---|---|
| `manifest` | id `character-detail`, version, contract |
| `resolveDetailMode`, `DETAIL_MODES`, `DETAIL_MODE_ENV`, `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` | run modes (`modes.ts`) |
| contracts (`contracts.ts`) | regions, components, coverage, visibility states, detail classes, LOD levels, plans, dependency edges, groom spec, strands, colliders, check statuses, `APPROXIMATION_LABEL` |
| `toDetailRegions`, `REGION_TABLES`, `coverageOf`, `combineRegion` (`regions.ts`, `coverage.ts`) | canonical regions from every region vocabulary; coverage of each region by worn items (monotone combination) |
| `presetOptics`, `OPTICS_VERSION` (`optics.ts`) | (1.2.0) effective transmission of a cover material preset, thin sheets included, one and two passes |
| `measureIris`, `checkIris` (`iris.ts`) | (1.0.0) iris ring colour of an eye texture against the declared colour |
| `componentVisibility`, `mouthOpening`, `compareGroundTruth`, proxies (`visibility.ts`) | per-component visibility state, fraction, transmission, screen size, relevance, `enclosed` |
| `planDetail`, `DEFAULT_DEPENDENCIES`, `validateGraph` (`dependency.ts`) | the six detail classes from visibility and the render/simulation dependency graph |
| `lodSchedule`, `lodAt`, `fillShortRuns`, `resolveLodOptions` (`lod.ts`) | whole-shot LOD schedule: thresholds, hysteresis, symmetric hold, prewarm, crossfade |
| `DetailCache`, `detailKey` (`cache.ts`) | content-keyed bounded cache with invalidation |
| `planShot`, `planDigest` (`shot.ts`) | per-shot plan: visibility, classes, LOD, statistics against full detail and screen-size LOD |
| `parseIdentity`, `identityFingerprint`, `checkIdentityConsistency` (`identity.ts`) | identity parameters and their consistency across representations |
| `readHeadExport` and geometry helpers (`head-export.ts`) | validated access to `fae.character-detail.head-export/1` |
| `eyeReport`, `faceReport`, `oralReport` (`eyes.ts`, `face.ts`, `oral.ts`) | eye, facial landmark/region and oral checks per export |
| `RIG_CONTRACTS`, `checkRigContract`, `rigChecks` (`rig-contracts.ts`) | facial, jaw, eye, scalp, hair and hair-strand rig contracts (1.0.0) and deformation scopes |
| `judgeExpressions` (`expression.ts`) | the generator's `expressions` block as an independent check |
| `writeHeadFixture` (`fixture.ts`) | reduced head exports for tests |
| scalp (`hair/scalp.ts`) | hair head frame (`headFrameFromBone`), scalp from an exported skin or an ellipsoid, landmarks, `scalpChecks`, card-root coverage, `buildScalpFixture` |
| colliders (`hair/collision.ts`) | (1.6.0) head radial surface (continuous at the edge of a solid's data inside the grid since 1.5.1 and below its lowest row since 1.6.0; `edge: 'cut'` for containers), ellipsoid, neck and shoulder capsules, radial surfaces from any mesh (`radialSurfaceFromMesh`), helmet and hood containers (`hoodContainerFromSurface`: the head surface plus clearance, with `over` lying over the neck and torso, and since 1.6.0 with a hem that stays on that torso when the head turns: `hem`, `hemHeight`, `hemOn`; `rayExit`, `containerClearance`, `containerMesh`; open exits continuous at the collar and the face opening's brim: `OPEN_CORNER`, `openCornerExit`, whose collar path stays inside the container since 1.4.0 and shares the path by the length of its pieces since 1.4.1; the hood's wall below the head continuous since 1.5.0, draped from one row with tapered raises; `colliderKey`; `HOOD_CLEARANCE` is radial), radial surfaces in a frame of their own (`RadialSurface.axes`, `colliderToWorld`, `colliderToLocal`, since 1.6.0), `projectInPlace`, `touches`, `measureClipping` |
| torso (`hair/torso.ts`) | (1.2.0) the upper torso as a radial collider from a Blender body export (`blender/body_export.py`, `parseBodyExport`, `torsoSurfaceFromBody`, `torsoSurfaceFile`; the neck cut applies to skin only, garment collars stay colliders; worn equipment is exported whole since `body_export.py` 1.1.0, and an item with an open edge, cut by the band of an older export, is left out); `trunkSurface` closes it for the dynamics (as far down as the band of the export goes, with a wall straight down from where it ends, `TORSO_RULES.trunkElMinDeg`, the arms cut at the shoulder joints, the neck hole filled) and `armCapsules` measures two capsules for each upper arm around the middle of its sleeve (`ARM_RULES`), carried by the bone of the arm |
| groom (`hair/groom.ts`) | (1.4.2) `GroomSpec` validation, `STYLE_PRESETS`, `growGroom` (gathered strands round the ear: `routeOverEar`, `EAR_ROUTE`), `bindChildren`, `childStrands`, `groomStats`, `RESTING` |
| representations (`hair/representations.ts`) | (1.5.1) L0 strands (a child that has to leave the body leaves it beside its guide: `resolveStrandCollisions`), L1 clumps, L2 cards (`cardOpacity`, widths smoothed along the card: `smoothCardWidths`), L3 envelope (curled hair capped at its edges above the ear top: `capEnvelopeAtEdges`, `nearScalpRadius`, `envelopeCapRegion`), hybrid, underlayer; `hairBudget`, `representationChecks`, `meanColour`, `strandCoverage` |
| hair measures (`hair/measures.ts`) | (1.0.0) direction raster, L3 envelope hairline / see-through / lumpiness, strand coverage by scalp zone and view |
| hair render pipeline (`hair/pipeline.ts`, `hair/render-calibration.ts`) | bone-local strand and mesh files and render plans for `detail_views.py` (`boneLocalTransform`, `hairRenderPlan`), the body of a sequence (`sequenceBody`, pipeline 1.3.0: the shoulder capsules, the upper arms, the torso and the foot of the neck on the chest), L0 strands of a dynamics frame with the children against `childCollidersAt` (`sequenceStrands`, pipeline 1.2.0), LOD colour (CIE76), lightness distribution and silhouette IoU against L0 (`lodLightness`, `silhouetteIoU`), the versioned colour-gain table `HAIR_RENDER_CALIBRATION` (1.2.0) and `calibrationStep`; `blender/detail_views.py` 1.8.0; commands `hair-body`, `hair-export`, `hair-plan`, `hair-colour`, `hair-sequence` (`src/cli/detail-hair.ts`) |
| hair dynamics (`hair/dynamics.ts`) | approximate position-based guide dynamics on the timeline (1.8.0): head frames, body colliders (`BodyCollider`: capsules and radial surfaces), wind, helmet/hood events, `containedRest`, settled start, contact friction (`CONTACT_FRICTION`), eased hood-up (`donning: 'eased'`, `containFrames` 15, `collarExit`; since 1.8.0 hair in front of an opening goes in through it, `TAKE_IN`), `childCollidersAt` for L0 children, a content key over every collider input, no rest pull into the body (`bendingInBody: 'skip'`, fading over `IN_BODY.depth`), friction from one contact (`frictionContact: 'first'`) with its depth along the solved normal (`frictionDepth: 'normal'`, default again since round T; 'push', the length of the projection's push, opt-in), the whole of gravity on a point whose rest pull is skipped and whose rest target is inside the body in the frame's own pose (`gravityInBody: 'full'`), dynamic follow-the-leader (`ftlVelocity`, default 0.8 since 1.8.0, 0 before; settled start a fixed point with it, pre-roll share at most 1), and since 1.8.0 strands held at rest, all of them 2 s after what drives the hair last changed (`rest`, `REST`), the share of its own moves that hair makes under a figure that is never quite still (`PACE`, `SLOWED_SPEED`), points between two colliders solved on the line where they meet (`grooves`, `GROOVE`), the drag of the air (`fallSpeed`, `AIR_DRAG`), a speed limit of the rest pull (`pullSpeed`, `PULL_SPEED`) and an eased release (`release`); `HAIR_DYNAMICS_1_2_BEHAVIOUR`, `HAIR_DYNAMICS_1_3_BEHAVIOUR` |
| timeline (`timeline.ts`) | (1.0.0) `CheckpointedSimulation`, `CheckpointStore`, content keys (`sequenceKey`, `inputsDigest`) |
| secondary (`secondary.ts`) | (1.2.0) approximate facial soft tissue, ear and accessory dynamics (`SecondaryDynamics`) |

## Boundaries

- Reads bone frames of motion tracks and head geometry exported from Blender (`blender/head_export.py`); never
  consumes corrected body positions from the deformation engine (H1 safe boundary, [deformation/TEMPORAL.md §9](../deformation/TEMPORAL.md)).
- Imports no renderer. Tested in `tests/character-detail-boundary.test.ts`.
- Its Blender scripts load one module of another engine: `head_export.py` takes `dominant_labels` (the skin labels)
  from the character engine's `src/engines/character/generation/blender/vertex_labels.py`, which `appearance_gen.py`
  also uses and which imports nothing. Tested in the same file and in `tests/shared-helpers.test.ts` (defined once).

## Changelog

- 0.1.0 — Stage III Part V (contract 1.0.0): manifest, run modes, contracts, head export and detail-view scripts.
- 0.1.0 — contract 2.0.0 (breaking; contract 1.0.0 had no consumer): occluder `transmission` is 0 = opaque … 1 = clear
  (1.0.0 used 1 = opaque) and values outside 0..1 are refused; partial coverage carries the transmission of its
  uncovered share (1 when nothing covers it); `ComponentVisibility.enclosed` (inside an opaque worn item or behind
  closed lips: no shadow, no proxy, no hold); the LOD hold is a symmetric whole-shot debounce (`fillShortRuns`) also
  applied to drawn/not drawn; `lodAt` keeps no memo; clothing proxies only for worn garments; screen size from the
  shown proxies; `GroundTruthComparison.reachedButHidden`. Commands `check`, `expressions`, `fixture`, `bench`.
- 0.2.0 — contract 2.1.0 (additive): hair system exported from the engine index (scalp 1.0.0, groom 1.1.0,
  representations 1.2.0, hair dynamics 1.2.0), checkpointed timeline 1.0.0, secondary dynamics 1.1.0
  ([ADR-032](../character-detail/adr/ADR-032-hair-system.md)); command `scalp-fixture`; `detail_views.py` 1.4.0 draws
  strands as Cycles hair curves and the mesh levels with calibrated materials.
- 0.3.0 — contract 2.2.0 (additive; Part V rounds A–C2): hair dynamics 1.3.0 (settled start, interleaved
  constraints with 12 alternations, contact friction at every contact including helmet and hood walls, a hood's
  face-opening exit, `HAIR_DYNAMICS_1_2_BEHAVIOUR`, `CONTACT_FRICTION`), secondary dynamics 1.2.0 (accessory chains
  against body capsules, settled chain start), groom 1.2.0, representations 1.3.0, collision 1.1.0
  (`hoodContainerFromSurface`, `containerClearance`, `containerMesh`), torso 1.0.0 with `blender/body_export.py` 1.0.0
  (input `fae.character-detail.body-export/1`), hair measures 1.0.0, hair pipeline 1.0.0, render calibration 1.0.0,
  `detail_views.py` 1.5.0, `head_export.py` 1.3.0 (lid bones driven by an eye bone count as eye-driven), detail check
  `face.brow-follow`; commands `hair-body`, `hair-export`, `hair-plan`, `hair-colour`, `hair-sequence`. Why the bump
  is safe: the manifest version and contract feed only `detailKey` (`cache.ts`), the key of the in-memory evaluation
  cache that `planShot` uses; no stored file, test pin or production fingerprint contains it. A probe run on
  2026-12-13 planned three shots (short hair; long hair under a clear visor; afro in a hood) with 0.2.0/2.1.0 and with
  0.3.0/2.2.0: `planDigest` byte-identical (442 394 bytes of stable JSON), `detailKey` different, as intended.
  Known open at this version (CARRYOVER.md): the hair dynamics content key does not hash a container's `surface`
  (fixed in round G, below).
- 0.3.0 (manifest not bumped) — module changes of Part V rounds G, K, K2 and M, at commit 75638b8: hair dynamics 1.4.0
  (round G: eased hood-up, content key over every collider input, `childCollidersAt`), 1.5.0 (round K:
  `bendingInBody`, `frictionContact`, `settle()` refuses a non-finite state, opt-in `ftlVelocity`) and 1.6.0 (round
  K2: settled start a fixed point with `ftlVelocity`); collision 1.2.0 (round G: `colliderKey`, clearance at the real
  points, `over`, `openExits`) and 1.3.0 (round M: `OPEN_CORNER`, `openCornerExit`); groom 1.3.0 / 1.4.0
  (`routeOverEar`); representations 1.4.0 / 1.5.0 (`cardOpacity`, `envelopeCapRegion`, `smoothCardWidths`); torso
  1.1.0; hair pipeline 1.1.0 / 1.2.0 (`lodLightness`, `silhouetteIoU`, `sequenceStrands`); `HAIR_RENDER_CALIBRATION`
  1.1.0 / 1.2.0; `detail_views.py` 1.6.0 / 1.7.0. The manifest version and contract stay 0.3.0 / 2.2.0: no probe was
  run to show that a bump leaves every stored key and fingerprint unchanged (the probe in the 0.3.0 entry covered only
  0.2.0 → 0.3.0), and the module versions are hashed where their outputs are keyed (the dynamics content key carries the
  collision version). Details: CHANGELOG.md 0.16.0, [ADR-032](../character-detail/adr/ADR-032-hair-system.md).
  Round Q (after that commit): collision 1.4.0, the collar path of `openCornerExit` stays inside the container
  (`levelWallPoint`) and the face opening's fallback is continuous; manifest still 0.3.0. Round Q2: collision 1.4.1,
  the collar path's speed follows its length on a widened wall (the way down the wall by its chord, within about 12 %
  of the arc; locally up to about 1.9× steeper than 1.4.0 where 1.4.0 equalled 1.3.0), and the face opening's fallback keeps results
  inside the container again (one jump across the gap where a container does not reach its opening); manifest still
  0.3.0. Round S: collision 1.5.0, the hood's wall below the head is continuous (one drape row for every azimuth,
  raises tapered over the grid points around them); manifest still 0.3.0.
- 0.3.0 (manifest not bumped) — hair dynamics 1.7.0 (round R fixes): the friction budget's depth is the length of
  the projection's push (`frictionDepth: 'push'`; 'normal' in `HAIR_DYNAMICS_1_3_BEHAVIOUR` and
  `HAIR_DYNAMICS_1_2_BEHAVIOUR`, which stay bit-identical), the pre-roll's follow-the-leader share is at most 1
  (`settle().ftlShare`, `settle().damping`). The dynamics content key carries its version and every parameter. Round
  R2, folded into 1.7.0: a point whose rest pull is skipped gets the whole of gravity where its rest target is inside
  the body in the frame's own pose (`gravityInBody: 'full'`; 'relative' in both behaviour presets, which stay
  bit-identical, and with `frictionDepth: 'normal'` it reproduces 1.6.0). With it the opt-in `ftlVelocity` 0.8 no
  longer settles the CLI neck turn unless `gravityInBody: 'relative'` is set too (docs/character-detail/VISUAL_VALIDATION.md,
  round R2). Round T, still 1.7.0: on collision 1.5.0 the defaults are `frictionDepth: 'normal'` and `gravityInBody:
  'full'`, chosen by a rule fixed before measuring ('push' and 'relative' stay selectable; the presets unchanged;
  docs/character-detail/VISUAL_VALIDATION.md, round T).
- Review fixes of PR #1 (engine 0.3.0 / contract 2.2.0 unchanged): collision 1.5.1, groom 1.4.1, torso 1.1.1.
  `radialRadius` is continuous at the edge of a radial solid's data inside the grid: where 1.5.0 had a surface the
  radius is unchanged, and beyond it, where 1.5.0 returned 0, it fades to 0 over the rest of the edge cell (1.5.0 jumped
  there from 0 to the full radius and threw points that crossed the line out along the ray). Not changed: below the
  grid's lowest row the radius is 0, so it still jumps there where that row has data (e2e-01: up to 158 mm on the head
  at −60°, 225.5 mm on the torso at −40°). A container's own wall keeps the 1.5.0 edge (`edge: 'cut'`; a wall that
  faded towards its centre would pull hair in); a hood built `over` or on radial body solids reads those solids with the
  fade (bit-identical on the e2e-01 torso). `radialSurfaceFromMesh` culls a triangle only where the ray from the centre
  cannot hit it (the narrowest cone round its centroid's direction that holds its corners; 1.5.0 skipped any triangle
  whose centroid was more than 36.9° off the ray, also large triangles the ray hits); the e2e head surfaces and the
  torsos cast from the local round B2 body exports (e2e-01, e2e-01-helmet) are bit-identical, a torso cast from a body
  mesh with such triangles can differ (torso 1.1.1). Groom 1.4.1: the projection and `touches` of a solid read the
  fade; every place in the groom that reads the head surface as a position on the head reads it with `'cut'` (the
  whorl and tie radius, the height above the head that weights the flow, the pull back to the hair layer), since a
  faded radius beyond the head's data is not a height above the head. Measured against collision 1.5.0 / groom 1.4.0
  on the e2e-01 scalp fixtures (base, field, helmet) with the neck and shoulder colliders, at 120 guides and at each
  preset's default count: every style is bit-identical. With the base fixture's torso as a collider only long hair
  moves: 154 of 2880 points up to 20.2 mm (120 guides), 353 of 9600 up to 26.9 mm (default guides); 1.5.0 left 5 and
  10 of those points up to 25.3 mm inside the strip beyond the torso's data that 1.5.1 counts as torso, 1.5.1 none.
  `groomKey` and the hair dynamics key (it holds the collision version) change; no production fingerprint does. The
  hair measurements in docs/character-detail/ were taken on collision 1.5.0 / groom 1.4.0 and are not re-measured;
  every bound in the test suite holds on 1.5.1 (the braid test measures over the head surface's data, as on 1.5.0).
- 0.4.0 (contract 2.3.0, additive; close-out of global stage 4): hair dynamics 1.8.0 (a strand at rest is held, `rest`;
  hair under a figure that barely moves goes at a share of its pace, `PACE`; a hood that goes on takes the hair at its edge
  in through its opening, `TAKE_IN`;
  points in the groove between two colliders, `grooves`; the drag of the air, `fallSpeed`; a limit of the rest pull,
  `pullSpeed`; the same bound for what contacts and segment lengths make of a move, and a slower one, `TAKE_IN.speed`, while
  an item goes on; `ftlVelocity` 0.8 by default; an eased release of a hood or helmet, `release`; the behaviour presets keep
  the old values, and on the same collision version they are bit-identical), collision 1.6.0 (a radial solid
  fades out below its lowest grid row; every groom measured is bit-identical, groom 1.4.2; it is not a parameter of the
  dynamics, so after a one-frame jolt that pushes points below that row a preset gives other positions than on 1.5.1),
  the torso in the dynamics (`BodyCollider`, `IN_BODY`, `CONTACT_FRICTION` 0.4, torso 1.2.0 `trunkSurface`, pipeline 1.3.0
  `sequenceBody`, `RadialSurface.axes`; `hair-sequence` needs `--body`; the children stay beside their guides on it,
  representations 1.5.1) with the upper arms beside it (`armCapsules`), a hood whose hem stays on that torso (`hem`),
  the ellipsoid hood retired from the commands, `body_export.py` 1.1.0 (worn equipment whole), `head_export.py` 1.4.0 and
  the check `eyes.diagonal-gaze` (four diagonal gaze states), `detail_views.py` 1.8.0 (the head turned on the neck).
  The content keys of grooms and dynamics change with their versions; no production fingerprint does.

## Versioning and rollback

- Engine version and contract live in `src/engines/character-detail/manifest.ts`.
- Roll back this engine alone: remove `src/engines/character-detail`, its entry in `src/pipeline/engines.ts` and its
  tests, then `npm run check`. No other engine depends on it.
  *Corrected in the final review:* no other engine imports it, but more than the engine entry depends on it; a
  rollback also removes or changes the CLI `src/cli/detail.ts`, `src/cli/detail-hair.ts` and `src/cli/detail-bench.ts`,
  the `detail` script in package.json, the `characterDetail` entry of `ENGINES` in `src/pipeline/engines.ts`, its
  tests (`tests/character-detail-*.test.ts`) and fixtures (`tests/fixtures/character-detail/`), and
  `tests/face-corrections-blender.test.ts` with `tests/blender/face_corrections.py`, which imports `head_export` from
  `src/engines/character-detail/blender/`, and `tests/appearance-corrections.test.ts`, which imports `IRIS_RANGES` and
  `EYE_CONTRACT` from the engine (the
  appearance profiles themselves in `src/engines/character/system/appearance.ts` only cite the engine's checks in
  comments). The documentation under docs/character-detail/ and the links to it would be left pointing at removed code.
