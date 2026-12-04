---
name: character-animation
description: Define recurring characters and stage their actions (walks, work, reactions, held props) in shots, keeping them consistent across a film. Use when adding a character, blocking character movement in a shot, or fixing pose/foot-sliding/consistency problems.
---

# Character animation

Files: `src/engines/character/characters.ts` (library), `src/engines/character/locomotion.ts` (pure walk solver shared with the
footstep audio), `src/engines/character/runtime/character.ts` (rig + clips).

## Consistency model

A cast member in the spec (`cast: [{id: "lead", character: "ilse-maren", role}]`) always resolves to the same
`CharacterDef`: height, build, skin, hair, coat colour and trim, accessories, gait. Never re-describe a
character inside a shot. A wardrobe or look change is a new character definition with a story reason.

New character: add a `CharacterDef` (height 1.55–1.95 m, `build` 0–1, palette colours from `style.ts`), then
render a look-dev still next to an existing character to compare scale and style.

## Cinematic identities (both render backends)

A `CharacterDef` with a `cinematic` block (body shape, `sealed-suit` system version, preset, helmet, marking) can
also be drawn by the Cycles backend (MakeHuman CC0 body). Current: `researcher-hb04`, `operator-ops11`,
`security-sec02`. After changing any definition run `npm run fae -- characters export` (the test fails when
`src/engines/cycles/blender/identities.json` drifts); `characters list` shows the identity hashes. The Blender
acting library performs `idle`, `walk` (one per shot), `look`, `look-around`, `point`, `press`, `reach`, `type`
and carries `tablet` only; anything else keeps the shot on Three.js (`fae validate` says why). Test scenes for
this live in `testbeds/`, never in the ARCHIVE films.

**Reach.** Characters do not step or bend into a target. A `press` / `reach` / `type` target must be within the
arm of a *standing* character: shoulder at about 0.81 × height, arm + hand about 0.41 × height (measured on the
cinematic rig; `src/pipeline/staging.ts`). A keyboard on a 0.79 m desk is out of reach standing, and there is no seated
or bending pose yet (proposed) — use a target at standing height, or keep desk work off-screen. `fae validate` warns; the Cycles report gives the fingertip error and
QC `cycles-contact` fails above 30 mm.

## Staging actions (`shot.characters[].actions`)

| clip | needs | notes |
|---|---|---|
| `idle` | – | breathing, weight shift |
| `walk` | `path` (anchors/vectors), optional `speed` (m/s, default 1.0) | ramps in/out; heading follows the path; footsteps generated automatically |
| `type` | target or position at a console | hands to keyboard height |
| `reach` | `target` | arm IK-ish reach toward the target |
| `look` | `target` | head/eyes layer, combines with other clips |
| `stare` | `target` | frozen attention; use before a reveal |
| `recoil` | `start` at the impact time | step back + arm raise; must not overlap an active walk (validator) |
| `crouch-inspect` | target | knees bent, head down toward target |

Clips blend over 0.4 s. `intensity` scales the pose amplitude. `holding: "flashlight"` adds a working
spotlight (control `<cast>.flashlight` 0/1) — use it in dark presets, aim with `look`.

## Rules of thumb

- Walk distances at 1.0 m/s: 4 m ≈ 4.4 s including ramps. Check that a walk ends inside the shot (+ handle).
- Place characters at anchors (`consoleOperator`, `doorInside`, `walkway`) to keep continuity between shots.
- Climax reaction timing: `recoil.start` = `post.flash` key = `impact-boom.at` = `musicCut`.
- Two characters in frame: offset them in depth, not just x, so silhouettes do not merge.

## Debug

`npx tsx src/cli/lookdev.ts <id> preview S03:0.5 S03:2.5 S03:4.2` — check feet on the floor, no sliding (step
phase must match travel), arms not intersecting the torso, flashlight beam pointing where the head looks.
Unit tests in `tests/audio.test.ts` assert that footsteps fall only while walking.
