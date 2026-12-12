# ADR-032. Hair system: scalp, groom, five representations, colliders and containers, approximate dynamics

**Status.** Accepted for the opt-in `character-detail` engine. Stage III Part V (§7, §8). Not used by any production
stage, render or character-generation workflow.

## Problem

The brief asks for a reusable hair system: strands, clumps, cards, curves and hybrids, far LOD, scalp, collisions,
wind, helmet and hood containment, deterministic, and secondary motion of the face, ears and accessories, all of it
labelled for what it is. The repository had only the MakeHuman hair card meshes of the appearance catalogue
(`short02`, `bob01`, `ponytail01`, `afro01`, `long01`, `braid01`): one fixed mesh per style, no strands, no LOD, no
collision with equipment (a helmet clipped them) and no motion.

## Alternatives

1. **Keep the catalogue cards.** No representation choice, no containment, no dynamics; ruled out by §7.
2. **Blender's own hair (curves + simulation nodes).** Renderer-bound: the groom and its motion would exist only
   inside Blender, the Three.js path could not use them, and Blender's hair dynamics are not deterministic across
   frame orders without baking.
3. **A third-party groom or hair simulation library.** None found with a licence the repository accepts and a
   JavaScript/TypeScript implementation; native ones would add a build dependency for validation-only code.
4. **Own pure-TypeScript system** (chosen): scalp from the exported skin, guide strands grown by rules, children and
   representations derived from the guides, colliders and containers in the head frame, position-based dynamics on a
   checkpointed timeline. Renderer-independent data (polylines, meshes) that any renderer can draw.

## Decision

- **Scalp** (`hair/scalp.ts`): the head-weighted skin of a head export above a hairline built from measured landmarks
  (brows, chin, ears) and stated rules (facial thirds, nape near the lobes), judged against anthropometric ranges and
  the MakeHuman card roots; an analytic ellipsoid fallback.
- **Groom** (`hair/groom.ts` 1.1.0): Poisson-disk roots, a per-style direction field (whorl, parted, tie, radial),
  droop, curl, length jitter, braids; children interpolated from three guides and clumped. `RENDER_CHILDREN = 64`
  per guide in every style preset (enough strands to cover the scalp: coverage ≥ 2 except the buzz cut, which relies
  on the underlayer). Two grooming rules found in the renders: the parting ends at the crown (the 1.0.0 flow parted
  the back of the head down to the nape) and strands that land on the body continue down its front or back
  (`RESTING`; without it long hair slid frictionlessly along the shoulder slope and spread like a sheet). RESTING is a
  grooming rule, not friction physics.
- **Representations** (`hair/representations.ts` 1.2.0): L0 strands, L1 clumps (same projected strand area), L2 cards,
  L3 envelope, hybrid (cards + every 8th guide); an underlayer (the scalp just above the skin, transparent at the
  hairline) under L0–L2 and the hybrid, because strands at their real width cannot cover the scalp with the counts a
  renderer can afford. L3 is the envelope of the L0 points on an azimuth × elevation grid, closed, with stray groups
  dropped, a pole cap and an edge that fades and closes towards the head (the 1.0.0 shell lost every hanging length;
  the first envelope had holes at the crown, a stair-stepped hairline and an open brim on the afro). Tints are
  normalised so the mean colour is the same at every level.
- **Colliders and containers** (`hair/collision.ts`): solids (radial head surface from the skin, neck capsule,
  shoulder capsules from the rig, or any radial surface such as a torso ray-cast from the dressed body) and containers
  (helmet fitted to the inner wall of the exported shell, hood = head ellipsoid grown by a clearance, open at the face
  and below the collar). **Solids win**: every projection pass ends with the solids, so where a container cannot be
  satisfied without entering the head (the hood proxy is tighter than the head in places) the point stays outside the
  container rather than inside the head. Children are projected after interpolation (interpolating contained guides
  left children up to 11 mm inside the head and 7 mm outside a hood).
- **Dynamics** (`hair/dynamics.ts` 1.2.0): position-based dynamics on the guides in world space, roots pinned to the
  head frame, Verlet with damping relative to the head's rigid motion, shape matching towards the rest carried by the
  head, follow-the-leader lengths, collisions, seeded wind, equipment events (contain over `containFrames`, release
  from a deterministic contained rest). A sequence starts in motion: a virtual frame −1 continues the motion of its
  first two head frames (`frameBefore`), so a head already turning at frame 0 carries the hair without a start jolt
  (1.1.0 started from rest: 83.7 mm deviation on the first frames of a moving start; 1.2.0: 0). Containers and
  contained rests are keyed per giving of an item (`id#n`), so a later event never changes an earlier frame, and an
  item changed at frame 0 releases nothing (1.1.0 threw). **Approximate**: every result carries `APPROXIMATION_LABEL`; this is not a
  physical hair simulation (no hair–hair contact, no friction, no aerodynamics).
- **Timeline** (`timeline.ts`): the state of frame f is always frames 0 … f stepped in order from the initial state;
  checkpoints and a cursor only shorten the run. No hidden state: random access, repeats, resets and other instances
  give bit-identical results; checkpoints are keyed by a content digest of every input.
- **Secondary dynamics** (`secondary.ts` 1.1.0): bounded damped springs for cheeks/jowls and ears, pendulum chains
  for accessories; no neck spring (the neck is skinned and corrected already). Every constant is an estimate. The
  springs are advanced with the exact transition of a damped oscillator (`springTransition`: under-, critically and
  over-damped), stable for every frequency and damping the validator accepts (1.0.0 used explicit Euler, which
  the review showed to diverge); they start at their static equilibrium under the frame-0 gravity, and chains start moving with
  their bone (no first-frame jolt).
- **Render evaluation** (`blender/detail_views.py` 1.4.0, validation only): strands as Cycles hair curves with the
  Principled Hair BSDF (Chiang, colour parametrisation; colour fed as `(colour × tint)^2.5`, because the BSDF maps a
  linear 0.08 to a light blond absorption), cards/envelope/underlayer as meshes at `MESH_HAIR_GAIN × colour`.

## Evidence

Tests: `tests/character-detail-hair.test.ts` (scalp, colliders, groom, representations; fixtures reduced from the
real e2e-01 exports) and `tests/character-detail-dynamics.test.ts` (timeline determinism; static, head turn, walk,
run labelled NOT VALIDATED, jolt, helmet on/off, hood, camera change, repeats, wind, performance). Renders and
measurements: [VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md#hair) and [PERFORMANCE.md](../PERFORMANCE.md#hair).
Highlights (e2e-01, 400 guides × 64 children):

- strand points inside the head, neck or torso after the build: 0 in all seven styles (roots excluded: they lie on the
  skin); long hair in a hood: 41 % of guide points outside it before containment, 0 after; afro in the e2e-01 helmet:
  33 % outside before, 0 after (long hair is inside that large dome already: 0 before and after, so long hair alone
  does not test the helmet);
- walk (rig fixture, motion engine): no guide point inside head, neck or shoulders beyond 0.5 mm; tip excursion
  3.8 mm (short) to 19.4 mm (long);
- regression measures of the grooming rules: share of nape points on the midline 0.002 → 0.06; long hair on a
  synthetic trapezius slope: 54 % of the points below the shoulder line outside |x| = 0.11 m → < 1 %.

## Limitations

- Approximate dynamics: the worst single segment of a long guide is stretched or compressed by up to 15 % in the walk
  (collisions run after the length pass); no hair–hair collision; accessories do not collide with the body.
- The torso collider of the renders is ray-cast from a body dump made by a scratch script, not by the engine; the
  tests use shoulder capsules (rig) and synthetic colliders.
- The hood is a proxy (grown head ellipsoid); its jagged opening in the renders is the proxy's mesh, not hair.
- L2 cards and the L3 envelope differ from L0 in colour by a few ΔE (VISUAL_VALIDATION.md, LOD colour); L3 is a
  far-distance stand-in and looks like a cap up close.
- Only static renders of the groom were inspected; the dynamics were measured, not watched as an animation.
- The groom is at rest for `restOrientation` (upright by default). A sequence whose head starts tilted begins with the
  groomed shape and settles under gravity in the first frames: static head pitched 30°, long hair tips move up to
  22.9 mm and stop moving (< 0.1 mm a frame) after 29 frames; short hair 3.2 mm, 5 frames (15°: 10.8 mm / 21 frames
  and 1.6 mm / 3 frames). A caller that starts on a tilted head should pass its orientation as `restOrientation`.
- At three-quarter distance the L3 envelope shows a stair-stepped hairline (its 72 × 48 cells); at far distance only
  the parting notch of long hair remains visible.
- Ponytail/braid ties are rules; no tie object or elastic is modelled.

## Review

An adversarial review of the uncommitted Part V work ran before the commit: three reviewers (hair geometry, hair and
secondary dynamics, code committed earlier in Part V) and three verifiers that tried to refute each finding. 21
findings: 17 confirmed and fixed, code findings with a regression test and documentation findings in place (among
them the L1 clumps that clipped the head after resampling, the curl turns, vertex- instead of edge-connected mesh
pieces, the L3 budget, the frame-0 equipment crash, the first-frame jolts, Euler divergence of the secondary
springs, the content key without `elMax`); 4 were already fixed when verified. The review is evidence that these
defects were found and fixed, not that none remain.

## Consequences

- A renderer can draw any level from plain data; Stage III Part VI decides how a production renderer consumes it.
- Nothing changes production hair: the catalogue cards stay what productions use. Activating the hair system in a
  production workflow needs the owner's approval (brief §1).
