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
- Use anchors and targets instead of raw numbers when possible: `"target": "@unit7.core"`, `"@lead.head"`.
- Leave 0.3–0.5 m of headroom on mediums; avoid cutting at joints.

## Camera profiles and composition presets (look library)

A production with a `look` can name a camera profile (`documentary-s35`, `cinema-ff-prime`, `vintage-anamorphic-look`,
`clean-reference`): sensor (scales depth of field only; framing stays the full-frame vertical lens), default f-stop,
vignette, distortion, chromatic aberration (shared post stage, same in both renderers) and shutter (Cycles motion
blur). `composeCamera(preset, …)` in `src/core/look/camera.ts` returns ordinary spec values for wide, medium,
close-up, extreme close-up, over-the-shoulder, detail and moving shots inside the lens grammar (docs/CAMERA.md).

## Checking

Render stills at two times per shot (start and end of the move):
`npx tsx src/cli/lookdev.ts <id> preview S06:0.2 S06:4.0`. Look for: target drifting out of frame, camera inside
geometry (walls are at x = ±5, z = −7 and +7 in the lab), horizon tilt you did not intend, foreground objects
blocking the subject.

## Gotchas

- Lens is measured on the vertical axis: 24 mm in portrait is wider than you expect from landscape habits.
- `track` lag 0.15 is natural; > 0.4 lets the subject leave frame on direction changes.
- Transition handles: a shot followed by a dissolve renders extra frames — keep the move going through them.
