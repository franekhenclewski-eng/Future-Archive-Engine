# 8. Reusable modular environments — current state and proposal

Status: **proposed** (nothing in this document is implemented unless marked otherwise). Legend as in document 07.

**Update (document 09 §9.7):** E5 (set versions) is done for all eight sets; E2 (surfaces derived from layout
data) and the first step of E1 (layout as data) are done for the lab-interior console only, verified
byte-identical on ARCHIVE 001 preview stills. Everything else below remains proposed.

## 8.1 What exists (done+verified, in use by ARCHIVE 001–003 and the testbed)

- **Catalog** (`src/engines/render/library/catalog.ts`, `EnvironmentEntry`): per environment an id, a control
  scope, anchors, animatable controls, lighting presets, documented `params`, footstep surface, interior/exterior
  and default ambience. It is the contract between the story validator, the audio engine and the runtime.
- **Kit** (`src/engines/render/runtime/kit/`): parametric building blocks shared by all eight sets —
  architecture (`room`, `doorway`, `stairs`, `railing`, `grating`, `pipeRun`, `ceilingRig`, `practicalLamp`, …),
  equipment (`controlDesk`, `monitorWall`, `serverRack`, `labBench`, `specimenTank`, `stool`, …) and sky.
- **Set builders** (`src/engines/render/runtime/environments/*.ts`, 214–655 lines each): one function per
  environment that places kit parts, lights, screens and controls. Layout lives in code.
- **Cross-backend reuse** (document 07): the Cycles backend imports the set the runtime built as a GLB, so a set is
  defined once for both backends.

What is *not* reusable today: the layout of a set (where desks, racks and doors are) is code, not data; a new film
needing "the control room, but smaller, with two tiers" means editing or copying a builder; anchors are hand-kept
in the catalog and can drift from the geometry, and facts the validator needs (the desk height the testbed's
S03 tripped on) are not published at all.

## 8.2 Proposal

| # | Change | Why | Cost / risk |
|---|---|---|---|
| E1 | **Layout as data**: a set is a JSON layout (one versioned layout file per environment) of kit parts with transforms and parameters; the builder becomes a generic interpreter plus per-set special effects (map display, alarms) | New variants without code; layouts diff cleanly; Blender can read the same layout later | medium; must reproduce the current eight sets pixel-identically before switching (regression stills of ARCHIVE 001–003 at draft) |
| E2 | **Derived anchors and surfaces**: kit parts publish named points (desk front edge, keyboard top, seat, door threshold) and surface heights; the catalog's anchors come from the layout | The validator can check reach, sitting, walking paths against real geometry; no drift | low once E1 exists |
| E3 | **Variants by parameters** (`shot.environment.params` already exists): tiers, desk rows, room size, damage state, lighting preset | One environment serves several films with a different identity | low |
| E4 | **Walkable areas**: each layout declares floor polygons per tier and blocked boxes; `walk` paths are validated against them | Characters stop walking through desks; the Cycles walk planner gets floor heights from data | medium |
| E5 | **Set manifest and semver** per environment (layout version, kit version, anchor list), in the render engine manifest | Films pin the set version they were approved with; a set change cannot silently change an approved film | low |
| E6 | **Cycles-native set export** (optional): build the set in Blender from the same layout instead of importing the GLB | Proper Cycles materials, emissive screens with real textures, line objects (LED strips) | high; only if GLB import limits the look |

Order: E5 → E2 (for the existing sets, hand-written) → E1 on one set (control-center, it has the testbed) with a
pixel-regression gate → E3/E4 → E6 only on evidence.

## 8.3 Rules for a new film (ARCHIVE 004+) until then

- Reuse a catalog environment and its `params` and lighting presets before asking for a new set (docs/HOWTO.md,
  "Next-generation film").
- Stage contact actions at standing height, or seat the character (`sit`, document 09 §9.4); `fae validate`
  checks reach from the standing or seated shoulder.
- A new set is a new builder plus a catalog entry plus anchors, with a look-dev sheet; it does not change any
  existing set used by an approved film.
