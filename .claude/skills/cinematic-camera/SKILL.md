---
name: cinematic-camera
description: Design shot framing, lens choice and camera movement for Future Archive shots (camera block of the spec) and fix composition problems found in look-dev. Use when blocking a new shot list, when shots feel flat or repetitive, or when validation reports jump cuts or lens-grammar warnings.
---

# Cinematic camera

Reference: docs/CAMERA.md (rigs, lens model) and docs/VISUAL_BIBLE.md §5.

## Blocking a sequence

1. List beats and the single piece of information each shot must deliver. One idea per shot.
2. Assign shot sizes so that consecutive shots differ in size **or** place **or** move (the validator warns
   otherwise). Plan ≥ 4 sizes per film.
3. Pick the lens from the grammar (`lensGrammar` in `src/core/style.ts`) — wide for geography, ≥ 40 mm for
   evidence inserts, 40–50 mm for reactions.
   Reactions are a **lost profile**, never a frontal close-up of an uncovered face: camera beside and slightly
   behind the shoulder on the same side of the line as the next over-the-shoulder, head on a third, aim just past
   the face (a portrait 50 mm frame is only ±11° wide). The validator warns on frontal close-ups
   (`src/engines/story/faces.ts`, `characterStyle` in style.ts).
4. Pick the move by intent: `dolly` push-in = discovery; `crane` = reveal; `orbit` = unease; `track` = follow a
   walker; `static` = evidence or tableau. Movement speed escalates with the story; stillness after the climax.
5. Handheld: 0.15–0.25 early, 0.3–0.45 in escalation. `roll` (≤ 5°) only from escalation. Climax shake via a
   `post.shake` track keyed to the same time as the impact SFX and `post.flash`.

## Vertical composition rules

- Subject in the upper-middle third; eyes/screens around y ≈ 0.35–0.45 of frame height.
- Keep the bottom ~22% (caption zone) free of key information.
- Use anchors and targets instead of raw numbers when possible: `"target": "@unit7.core"`, `"@lead.head"`. Only
  props and sets with an entry in `PROP_TARGETS` / `ENV_TARGETS` (`src/engines/render/library/catalog.ts`: `unit7`, the
  note, the telescope eyepiece, the dish, the probe) have targets; give coordinates for any other prop, because the
  validator refuses its `@` name.
- Leave 0.3–0.5 m of headroom on mediums; avoid cutting at joints.

## Camera profiles and composition presets (look library)

A production with a `look` can name a camera profile (`documentary-s35`, `cinema-ff-prime`, `vintage-anamorphic-look`,
`clean-reference`): sensor (scales depth of field only; framing stays the full-frame vertical lens), default f-stop,
vignette, distortion, chromatic aberration (shared post stage, same in both renderers) and shutter (Cycles motion
blur). `composeCamera(preset, …)` in `src/core/look/camera.ts` returns ordinary spec values for wide, medium,
close-up, extreme close-up, over-the-shoulder, detail and moving shots inside the lens grammar (docs/CAMERA.md).

## Checking

Before rendering, `npx tsx src/cli/production-plan.ts <id> [--shot S01,S02]` prints the plan per shot (read-only,
ARCHIVE films included): the derived scenes and sequences, and per shot every value with its source, among them the lens
against the grammar for the shot size and whether a fixed camera end point is below the local floor (end points on a
runtime target or outside the set's walkable area are named untested) (`src/pipeline/production-plan.ts`,
docs/production/SCENES_AND_SHOTS.md).

Render stills at two times per shot (start and end of the move):
`npx tsx src/cli/lookdev.ts <id> preview S06:0.2 S06:4.0`. Look for: target drifting out of frame, camera inside
geometry (walls are at x = ±5, z = −7 and +7 in the lab), horizon tilt you did not intend, foreground objects
blocking the subject.

**Camera continuity (report-only).** `npx tsx src/cli/continuity.ts <id> --resolve` samples the camera of every drawn
frame and records position, orientation and field-of-view jumps inside a shot in `output/<id>/qc/continuity.json`;
the limits are `cameraQc` in `src/core/style.ts` (floors per second, raised by `camera.handheld` and `post.shake`, and
a step ratio against the neighbouring steps). Every finding asks for a person (a whip pan or a `step` easing can be
meant); production QC does not judge it (docs/production/VISUAL_QC.md §4). The same command lists a camera profile
that changes between adjacent shots, with both values and not marked for review (docs/production/CONTINUITY.md).

**Rig matrix.** `tests/camera-rigs.test.ts` films one draft still per rig type (static, dolly, orbit, track, crane,
pov) and requires each to be non-blank with its subject's head and chest in frame; a rig type added to the schema
fails it until the matrix films it too. It needs Chromium.

What each renderer is for and how the two differ (motion blur exists only in Cycles; depth of field and noise differ):
docs/production/RENDERERS.md §2–§4.

## Gotchas

- Lens is measured on the vertical axis: 24 mm in portrait is wider than you expect from landscape habits.
- `track` lag 0.15 is natural; > 0.4 lets the subject leave frame on direction changes.
- Transition handles: a shot followed by a dissolve renders extra frames — keep the move going through them.
