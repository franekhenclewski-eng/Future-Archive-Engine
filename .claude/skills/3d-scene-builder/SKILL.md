---
name: 3d-scene-builder
description: Build or modify 3D sets, props, materials and lighting presets in the Three.js runtime (src/engines/render) so they match the Visual Bible. Use when a story needs a new location or prop, when a set looks wrong in look-dev, or when adding animatable controls.
---

# 3D scene builder

The runtime lives in `src/engines/render/runtime` and runs inside headless Chromium. The **contract** with stories is
`src/engines/render/library/catalog.ts`; every anchor, control, preset and prop you add there must exist in the runtime and
vice versa.

## Adding or changing a set

1. Catalog entry in `catalog.ts`: `id`, `scope` (control prefix, e.g. `lab`), `anchors` (named points stories use),
   `controls` (animatable 0..1-ish values with a description), `lightingPresets` (default control values +
   exposure), `footstepSurface`, `defaultAmbience`, a semver `version` (bump it when anchors, surfaces or the layout
   move), optional `surfaces` (named contact points for hands/seats, resolved like anchors). Layout numbers that
   characters touch belong in data (`library/layouts/<set>.ts`, e.g. `LAB_CONSOLE`) shared by the builder and the
   catalog, never duplicated as literals in the builder.
2. Builder in `runtime/environments/<name>.ts` exporting `build<Name>(ctx: BuildContext)`; register it in
   `runtime/main.ts`. Use the kit:
   - `geometry.ts`: `worldBox` (bevelled, world-scaled UVs), `worldPlane`, `cylinder`, `tube`, `lathe`, `mergeStatic`
     (merge static meshes per material to keep draw calls low — SwiftShader is CPU-bound).
   - `materials.ts`: `ctx.materials.surface('concreteWall', {repeat})` etc. Procedural seeded PBR recipes; add a
     recipe rather than loading textures.
   - `screens.ts` animated CRT canvases; `atmosphere.ts` particles, light cones, glow sprites.
   - What people walk on goes through the floor, never on top of it: a road, a painted line or a hazard zone is a
     patch of `levelFloor(...)` (or `room({ floorPatches })`), which cuts the floor along its outline. A plane laid
     2 to 15 mm over the floor is a step: the validator refuses a walk across it, or a shoe sinks into it.
   - Stairs come from one table: a `Flight` in `library/floors.ts` (base, heading, rise, width), drawn by `stairs()` of
     `runtime/kit/architecture.ts` and stood on through `stairTreads` (`library/stairs.ts`). The last tread is level with the
     floor it leads to and ends at its edge: no gap, no lip and no railing in the way. Risers up to 0.2 m, treads 0.3 m deep.
   - `library/floors.ts` is the set's floor for the validator, the walk planner and the foot metrics. Every raised level
     goes into `levels`, and every object that stands on the floor into `objects` with its outline and a plain name
     ("stool", "crate"): the validator then warns when a character is staged in it, and the story generator keeps clear.
     `tests/floor-parity.test.ts` compares both with the drawn set and names what is missing or misplaced.
   - Open ground (dunes) is a pure height function in `library/terrain.ts`, `ground(seed)` of the set's floor entry. The
     mesh is built from the same function, so a foot stands on the drawn triangles (`tests/open-ground.test.ts`).
3. Drive animation through the control bus: `ctx.controls.define('lab.power', 1)` and read
   `ctx.controls.get(...)` inside `ctx.onUpdate((t) => …)`. Never use wall-clock time or `Math.random()` —
   use `t` and `ctx.rand`.
4. Lights: motivated sources only (docs/VISUAL_BIBLE.md §3). Max 2 shadow-casting lights visible per shot; lights
   with intensity ≈ 0 are hidden automatically.

## Adding a prop

Catalog entry (controls + documented `params`) + builder in `runtime/props.ts`. Register targets
(`ctx.targets.set('<id>.part', object)`) for anything a camera or character should aim at, and add each one to
`PROP_TARGETS` in `src/engines/render/library/catalog.ts` (a set's own targets: `ENV_TARGETS`; a part that moves:
`{ moving: true }`). `resolveTarget` there is the only resolver: the validator, the locomotion plan and the production plan
refuse a target that is not in the table.

## Exporting to the Cycles backend

The Cycles backend imports the set as a GLB (`runtime/describe.ts`). Custom shaders have no glTF form: give such a
mesh `userData.exportMaterial()` (a standard emissive/colour substitute) or `userData.exportNote` (left out and
reported, e.g. haze cones, sky domes). Lines, points and sprites are not exported. Check
`npx tsx src/cli/parity.ts testbed-material-parity preview` after changing materials a character stands in, and run
`npx tsx src/cli/renderer-compare.ts --quick` after any change that both renderers draw: it runs parity, lookref, the
reference-library check and the baseline and summarises them against the eighteen renderer properties
(docs/production/RENDERER_COMPARISON.md); `--full` covers every shot and adds `cycles-temporal` and `colorcheck`.
What must match between the renderers and what may differ: docs/production/RENDERERS.md §3–§4.

## The set across a cut (continuity)

A set is drawn from the seed of its scene (`ctx.payload.setSeed`, the shot seed of the first shot of the scene:
`setSeedOf`, `src/core/scenes.ts`): use it for set dressing, props, procedural materials and open ground, so that every shot
of a scene shows one room. What moves in the air (particles, haze) and the camera's drift take the shot's own seed
(`ctx.payload.seed`). The look's spot and directional light targets aim at the look's subject, else at the first-listed cast
member, and are set inputs too. `npx tsx src/cli/continuity.ts <id> --resolve` exports the sets: it fails when a shot
loaded again, or the next shot of the scene with the same set inputs, exports another one (invariant `environment`,
docs/production/CONTINUITY.md, "The set across a cut"). `tests/scenes.test.ts` checks every environment without a browser.

## Look-dev loop (mandatory for visual changes)

```bash
npx tsx src/cli/lookdev.ts archive-001-the-last-signal preview S04:2 S05:1.8 S10:2
```
Open the PNGs in `output/<id>/lookdev/` and judge against docs/VISUAL_BIBLE.md: readable silhouettes, no blown
highlights (bloom threshold 0.9), no floating objects (check contact shadows), believable scale (door 2.1 m,
desk 0.9 m). Finish with one `final` still before rendering a film.

## Looks: reusable rigs, materials, atmospheres (new productions only)

For a new production (never ARCHIVE 001–003) a spec can opt into versioned look components: `"look": {"preset":
"lab-clean@1.2.0"}` (use the newest version of a component: from 1.1.0 the bloom of grades and looks matches Cycles, 1.1.0 rigs
stand under the ceilings of the interior sets, and `validate` warns about a rig light outside the room) or individual `lighting`, `atmosphere`, `camera`, `grade` refs, per production or per shot
(docs/LOOK_LIBRARY.md). `"ambientOcclusion": "set@1.0.0"` (or a number ≤ 1) calibrates the Three.js ambient to the
measured occlusion of the set (docs/LIGHTING.md "Ambient calibration"). New props and sets can use the PBR presets (`pbrMaterial(ctx, findPreset('metal-brushed'))`,
docs/MATERIALS.md); the `material-swatches` prop shows a set of them. Never edit a published component: add a new
version and regenerate `src/core/look/snapshots.json`. Compare both renderers and each light group with
`npx tsx src/cli/lookref.ts <id> preview --lights=S01` (docs/LIGHTING.md, docs/REFERENCE_SCENES.md); after a
Three.js-only change add `--reuse-cycles=<earlier run dir>` to skip the Cycles renders.

## Performance budget (final quality, 4 vCPU)

≤ 1.5 s/frame for interiors. Measure what an effect costs and adds with
`npx tsx src/cli/bench-render.ts final --project <id> --shots S01,S02 --variants base,ao,dof,envMap,all` (also
`samples=<n>`, `shadowMapSize=<n>`, `textureSize=<n>`): median ms per frame and PSNR / ΔE of each variant against the
base, under `output/_bench/render/<run>/` (docs/production/RENDERERS.md §6.1 has the measured values).
Watch: shadow-casting lights, transparent overdraw (cones, particles), texture size
(`quality.textureSize`). Changing anything under `src/engines/render`, `src/engines/character` or `src/core` changes the runtime
hash and invalidates every cached shot.
