# Character detail engine (Stage III Part V, opt-in)

**Purpose.** Appearance detail for generated characters, for validation: which parts of a character (eyes, teeth,
hair, skin regions, equipment) need detail in a shot, decided from coverage and visibility; facial anatomy, eye and
oral checks on exported head geometry; rig compatibility contracts for the face, jaw, eyes, scalp and hair; a hair
system with approximate dynamics; identity consistency checks. Full documentation:
[docs/character-detail/README.md](../character-detail/README.md).

**Status.** Opt-in, validation only. Registered in `src/pipeline/engines.ts` with `required: false`; run modes default
to `disabled`; `production-opt-in` is refused while `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` is false, and every mode
but `disabled` is refused for ARCHIVE 001–003. No production render, approved project or character-generation
workflow uses it. Renderer integration is Stage III Part VI.

## Public interface (`src/engines/character-detail/index.ts`)

| Export | Meaning |
|---|---|
| `manifest` | id `character-detail`, version, contract |
| `resolveDetailMode`, `DETAIL_MODES`, `DETAIL_MODE_ENV`, `PRODUCTION_STAGES_USE_CHARACTER_DETAIL` | run modes (`modes.ts`) |
| contracts (`contracts.ts`) | regions, components, coverage, visibility states, detail classes, LOD levels, plans, dependency edges, groom spec, strands, colliders, check statuses, `APPROXIMATION_LABEL` |
| `toDetailRegions`, `REGION_TABLES`, `coverageOf`, `combineRegion` (`regions.ts`, `coverage.ts`) | canonical regions from every region vocabulary; coverage of each region by worn items (monotone combination) |
| `presetOptics`, `OPTICS_VERSION` (`optics.ts`) | effective transmission of a cover material preset, one and two passes |
| `measureIris`, `checkIris` (`iris.ts`) | iris ring colour of an eye texture against the declared colour |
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
| colliders (`hair/collision.ts`) | head radial surface, ellipsoid, neck and shoulder capsules, radial surfaces from any mesh (`radialSurfaceFromMesh`), helmet and hood containers (`hoodContainerFromSurface`: the head surface plus clearance, with `over` lying over the neck and torso; `rayExit`, `containerClearance`, `containerMesh`), `projectInPlace`, `touches`, `measureClipping` |
| torso (`hair/torso.ts`) | the upper torso as a radial collider from a Blender body export (`blender/body_export.py`, `parseBodyExport`, `torsoSurfaceFromBody`, `torsoSurfaceFile`; the neck cut applies to skin only, garment collars stay colliders) |
| groom (`hair/groom.ts`) | `GroomSpec` validation, `STYLE_PRESETS`, `growGroom`, `bindChildren`, `childStrands`, `groomStats`, `RESTING` |
| representations (`hair/representations.ts`) | L0 strands, L1 clumps, L2 cards (`cardOpacity`), L3 envelope (curled hair capped at its edges: `capEnvelopeAtEdges`, `nearScalpRadius`), hybrid, underlayer; `hairBudget`, `representationChecks`, `meanColour`, `strandCoverage` |
| hair measures (`hair/measures.ts`) | direction raster, L3 envelope hairline / see-through / lumpiness, strand coverage by scalp zone and view |
| hair render pipeline (`hair/pipeline.ts`, `hair/render-calibration.ts`) | bone-local strand and mesh files and render plans for `detail_views.py` (`boneLocalTransform`, `hairRenderPlan`), LOD colour (CIE76), lightness distribution and silhouette IoU against L0 (`lodLightness`, `silhouetteIoU`), the versioned colour-gain table `HAIR_RENDER_CALIBRATION` and `calibrationStep`; commands `hair-body`, `hair-export`, `hair-plan`, `hair-colour`, `hair-sequence` (`src/cli/detail-hair.ts`) |
| hair dynamics (`hair/dynamics.ts`) | approximate position-based guide dynamics on the timeline: head frames, body colliders, wind, helmet/hood events, `containedRest` |
| timeline (`timeline.ts`) | `CheckpointedSimulation`, `CheckpointStore`, content keys (`sequenceKey`, `inputsDigest`) |
| secondary (`secondary.ts`) | approximate facial soft tissue, ear and accessory dynamics (`SecondaryDynamics`) |

## Boundaries

- Reads bone frames of motion tracks and head geometry exported from Blender (`blender/head_export.py`); never
  consumes corrected body positions from the deformation engine (H1 safe boundary, [deformation/TEMPORAL.md §9](../deformation/TEMPORAL.md)).
- Imports no renderer. Tested in `tests/character-detail-boundary.test.ts`.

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

## Versioning and rollback

- Engine version and contract live in `src/engines/character-detail/manifest.ts`.
- Roll back this engine alone: remove `src/engines/character-detail`, its entry in `src/pipeline/engines.ts` and its
  tests, then `npm run check`. No other engine depends on it.
