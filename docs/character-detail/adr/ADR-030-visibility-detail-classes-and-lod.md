# ADR-030. Visibility from coverage and proxies, six detail classes, a whole-shot LOD schedule

**Status.** Accepted for the opt-in `character-detail` engine (contract 2.0.0). Stage III Part V
(global stage 4), §3.

## Problem

A character's appearance detail (eyes, teeth, tongue, lashes, brows, hair, scalp, ears, skin, hands, clothing,
equipment) should cost work only where it can be seen or where it matters although unseen: a shadow, a reflection, a
simulation that must be warm when the part appears, a collider. The decision has to hold across the §3 cases (helmet
with an opaque, clear or open visor; hood; gloves; boots; clothing; held objects; a turn that reveals a part; equipment
put on or taken off), it must not flicker, and it must give the same answer for a frame however the frames are
evaluated: in order, out of order, one at a time, in parallel, with or without a cache.

## Alternatives

1. **Render everything at full detail.** Simple and always correct on screen; pays for every hidden eye under an
   opaque visor and every hair simulation inside a helmet.
2. **Screen-size LOD only** (the usual engine LOD). Cheap per frame; does not know that a part is inside a helmet or
   behind closed lips, so it keeps drawing and simulating hidden parts.
3. **Renderer queries** (occlusion queries, visibility buffers). Exact for the frame drawn, but needs a renderer
   (Part VI), reacts one frame late, and cannot see ahead to prewarm a simulation.
4. **Analytic visibility per component** from what is worn (coverage) and simple bone-attached proxies (spheres) with
   a camera, occluders and the jaw, classified into a small set of states, then a per-shot plan. Chosen.

## Decision

- **Coverage** (`coverage.ts`): each worn item states, per canonical region, `exposed`, `partial` (a fraction),
  `covered-transparent` (with a transmission) or `covered-opaque`. Regions combine monotonically: any opaque cover
  wins; partial fractions combine as 1 − Π(1 − f); partial over glass stays partial with the glass's transmission;
  adding an item never uncovers a region (tested on every pair of seven items). A visor's transmission comes from its
  material preset (`optics.ts`, [ADR-033](ADR-033-cover-optics-and-iris-measurement.md)).
- **Visibility** (`visibility.ts`): per component and frame one of `visible`, `partial`, `through-transparent`,
  `subpixel`, `back-facing`, `occluded`, `contained`, `off-screen`, with the visible fraction, the transmission, the
  projected size in pixels and its relevance (shadow, reflection, simulation, future). Proxies are spheres in the
  bone frames, scaled by the head; occluders are spheres with a transmission (0 opaque … 1 clear). A component is
  `enclosed` when it is inside an opaque worn item or behind lips parted less than the threshold: a certain, discrete
  state.
- **Six detail classes** (`dependency.ts`): `render-visible`, `low-detail-proxy` (hidden but casting a shadow or seen
  in a reflection), `hidden-simulation-relevant` (simulated, not drawn), `collision` (a collider of another
  simulation), `retained-source` (kept loaded for a later frame) and `hidden-unnecessary`. A dependency graph with
  render and simulation nodes and five edge kinds (render input, simulation input, collider, occludes, shadow) carries
  requirements: a drawn hair needs its simulation and its scalp; a hair simulation needs the head, body, clothing and
  equipment as colliders. Render detail and simulation detail are separate nodes, so a hidden hair can still be
  simulated and a visible one can be drawn from a warm simulation.
- **LOD** (`lod.ts`): five levels (L0–L3, off) from the projected size, thresholds from the smallest feature of each
  component at 2 px per feature, hysteresis 15 %. The schedule is computed for the whole shot: dips (a run coarser
  than both neighbours) shorter than 8 frames are filled from the coarser of their finer neighbours, symmetrically,
  so a one-frame flash or a one-frame occlusion causes no change; longer dips act at their first frame. Absent and
  sealed frames are hard: never held, never filled. Prewarm 12 frames before a part becomes visible, crossfade over
  6 frames. The same rule decides drawn or not drawn in the plan, so the plan and the LOD schedule never disagree.
- **Shot plan** (`shot.ts`): visibility per frame (cached by content), the held planning visibility, the per-frame
  class plan, the LOD schedule, and statistics against full detail and against screen-size LOD only.
- **No hidden state.** Every function is pure. `lodAt(frame)` recomputes the schedule from the inputs (1.0.0 kept a
  memo keyed by array identity, which returned stale results after the inputs were edited in place). The visibility
  cache is keyed by the sha256 of the stable JSON of every input plus the engine version and contract; a hit returns
  the result an evaluation would return.

## Reasons

- Coverage and proxies give the "why" with every decision (each state carries its reasons), which a renderer query
  cannot, and they see the whole shot, so simulations are prewarmed before the part appears.
- A whole-shot schedule is the only way to debounce symmetrically without a frame's result depending on which frames
  were evaluated before it (§0.3): an online hold remembers the past and is not random-access.
- Sealed parts are certain, so holding them would draw what cannot be seen; occlusion by a moving object is an
  estimate, so short gaps are held to avoid flicker.

## Evidence

- Against Blender ray casts of five real characters (9 jaw/gaze states × 5 views, `visibility-groundtruth.json`):
  1564 of 1575 classes agree; hidden is never predicted where the ray cast sees ≥ 2 % of the sampled vertices; the 11
  disagreements are all below 5 % (eyes in profile, tongue in three-quarter).
- Tests: `tests/character-detail-visibility.test.ts`, `tests/character-detail-lod.test.ts` (§3.6 scenarios, random
  access, order independence, one-frame flashes at the first, middle and last frame, sealed visor and lips, door
  occluder, plan consistency on five shots, invalid options and inputs).
- `npm run detail -- bench`: seven shots (96–300 frames, 13–16 components): the plan costs 0.13–0.74 of full detail
  and 0.16–0.86 of screen-size LOD only (relative cost units, not measured render time); the plan digest is identical
  over repeats, with a warm cache, with the shots planned in reverse order on one cache, and in a worker thread.
  Planning takes 0.3–1.5 ms per frame on 4 vCPU (two runs; [PERFORMANCE.md](../PERFORMANCE.md)).

## Limitations

- Proxies are spheres: thin parts at grazing angles (eyes in profile) are at the edge of the model; partial
  visibility is a sampled fraction, not a pixel count.
- The model knows the view path only: reflections on a visor, refraction at its edges and the light lost through
  glass are not modelled ([VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md) F12–F14).
- The visibility cache does not make planning faster on these shots: computing the content key costs about as much
  as the evaluation it saves (CPU profile of the 300-frame shot: key ≈ 1.2 × evaluation). Its value is that a cached
  result is never stale, not speed.
- Relative cost units are weights, not measured render times; the saving in a real renderer is Part VI's to measure.
- Static and kinematic scenes only; no animated render was inspected.

## Consequences

Contract 2.0.0 (breaking against 1.0.0, which no stage consumed): occluder transmission now means 0 = opaque,
partial coverage carries the transmission of its uncovered share, `enclosed` is new, the LOD hold is the whole-shot
debounce, `lodAt` has no memo, clothing proxies exist only for worn garments, and the ground-truth comparison reports
the reached-but-hidden cases. A renderer that consumes the plans (Part VI) reads `ShotPlan` and must not re-derive
visibility on its own.
