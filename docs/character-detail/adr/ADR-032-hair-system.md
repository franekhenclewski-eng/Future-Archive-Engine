# ADR-032. Hair system: scalp, groom, five representations, colliders and containers, approximate dynamics

**Status.** Accepted for the opt-in `character-detail` engine. Stage III Part V (global stage 4; §7, §8). Not used by
any production stage, render or character-generation workflow.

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
- **Groom** (`hair/groom.ts` 1.1.0 *(as decided at the first Part V commit; superseded in part, see the amendment)*): Poisson-disk roots, a per-style direction field (whorl, parted, tie, radial),
  droop, curl, length jitter, braids; children interpolated from three guides and clumped. `RENDER_CHILDREN = 64`
  per guide in every style preset (enough strands to cover the scalp: coverage ≥ 2 except the buzz cut, which relies
  on the underlayer). Two grooming rules found in the renders: the parting ends at the crown (the 1.0.0 flow parted
  the back of the head down to the nape) and strands that land on the body continue down its front or back
  (`RESTING`; without it long hair slid frictionlessly along the shoulder slope and spread like a sheet). RESTING is a
  grooming rule, not friction physics.
- **Representations** (`hair/representations.ts` 1.2.0 *(as decided at the first Part V commit; superseded in part, see the amendment)*): L0 strands, L1 clumps (same projected strand area), L2 cards,
  L3 envelope, hybrid (cards + every 8th guide); an underlayer (the scalp just above the skin, transparent at the
  hairline) under L0–L2 and the hybrid, because strands at their real width cannot cover the scalp with the counts a
  renderer can afford. L3 is the envelope of the L0 points on an azimuth × elevation grid, closed, with stray groups
  dropped, a pole cap and an edge that fades and closes towards the head (the 1.0.0 shell lost every hanging length;
  the first envelope had holes at the crown, a stair-stepped hairline and an open brim on the afro). Tints are
  normalised so the mean colour is the same at every level.
- **Colliders and containers** (`hair/collision.ts` *(as decided at the first Part V commit; superseded in part, see the amendment)*): solids (radial head surface from the skin, neck capsule,
  shoulder capsules from the rig, or any radial surface such as a torso ray-cast from the dressed body) and containers
  (helmet fitted to the inner wall of the exported shell, hood = head ellipsoid grown by a clearance, open at the face
  and below the collar). **Solids win**: every projection pass ends with the solids, so where a container cannot be
  satisfied without entering the head (the hood proxy is tighter than the head in places) the point stays outside the
  container rather than inside the head. Children are projected after interpolation (interpolating contained guides
  left children up to 11 mm inside the head and 7 mm outside a hood).
- **Dynamics** (`hair/dynamics.ts` 1.2.0 *(as decided at the first Part V commit; superseded in part, see the amendment)*): position-based dynamics on the guides in world space, roots pinned to the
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
- **Secondary dynamics** (`secondary.ts` 1.1.0 *(as decided at the first Part V commit; superseded in part, see the amendment)*): bounded damped springs for cheeks/jowls and ears, pendulum chains
  for accessories; no neck spring (the neck is skinned and corrected already). Every constant is an estimate. The
  springs are advanced with the exact transition of a damped oscillator (`springTransition`: under-, critically and
  over-damped), stable for every frequency and damping the validator accepts (1.0.0 used explicit Euler, which
  the review showed to diverge); they start at their static equilibrium under the frame-0 gravity, and chains start moving with
  their bone (no first-frame jolt).
- **Render evaluation** (`blender/detail_views.py` 1.4.0, validation only *(as decided at the first Part V commit; superseded in part, see the amendment)*): strands as Cycles hair curves with the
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

*As written at the first Part V commit. Bullets 1, 2, 3, 4, 6 and 7 are superseded in part or whole by the amendment
below; they are kept as the record of that state.*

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

## Amendment (Part V rounds A–C2)

What later rounds changed, described at the code of commit e5c6074. Later hair module versions are in the next
amendment (rounds G, K, K2, M).

- **Dynamics 1.3.0.** Constraints run point by point from root to tip (`constraints: 'interleaved'`): the segment
  length, then the colliders, then up to `alternations` (12) rounds of the length restored in the contact's tangent
  plane and the colliders again, so the colliders act last. Contact friction (`friction`, `CONTACT_FRICTION` 0.3, an
  estimate) acts at every contact, including the inside of a helmet or hood: once per substep the point's start
  position, carried by the surface, is re-solved, and the point sticks there or keeps all but friction × push-out
  depth of its move. A point behind a hood's face-opening plane leaves through the opening at its segment length where
  that is nearer than the wall. Settled start (`start: 'settled'`, default): a pre-roll at the frame-0 pose held still
  until no point moves more than `settleTolerance` over a frame and over its last substep (9–40 frames per sequence).
  `HAIR_DYNAMICS_1_2_BEHAVIOUR` (groomed start, lengths then collisions, three passes, friction 0) reproduces 1.2.0 bit
  for bit. Still approximate: no hair–hair contact, no aerodynamics, the friction is a position-level rule, not a
  friction law; every result carries `APPROXIMATION_LABEL`.
- **Measured (1.3.0 defaults).** Worst single guide segment error: ≤ 1e-9 in the walk, run, head turn, jolt and wind
  tests (1.2.0: 15 % in the walk, long hair); after a one-frame jolt of 60° and 10 cm, 0.11 % at 100 guides with no
  item (1.2.0: 177 %; *corrected in the final review:* 2.832 % with the defaults at cbfff51, from `bendingInBody: 'skip'` (a default since 1.5.0; round R/R2's 'push'
  default gave 2.409 %), see the final-review
  amendment below), 2.95 % at 400 guides with no item and 59 % on one frame in a hood at 400 guides (the wall
  friction; friction 0 gives 9.6 %; round C3 verification); 0.04 % while a helmet goes onto an afro; 0.1 % for short
  hair wedged between hood, head and neck at 400 guides. With a still head, every case of {no item, helmet, hood} ×
  {pitch 15°, 30°, −20°, roll 30°} × {short, long, afro} moves no guide point more than 0.001 mm a frame from frame 1,
  at 100 and at 400 guides (1.2.0: long hair up to 7.8 mm a frame at 30° pitch; *corrected in the final review:* at
  400 guides only the afro in the hood at three tilts is tested, see the final-review amendment below). The settled
  state is path-dependent: `settleDamping` 0.1/0.6/1 instead of 0.3 moves it by up to 3.7 mm with no item, 3.9 mm in
  a helmet and 12.1 mm in a hood; `friction` 0 instead of 0.3 by up to 2.3 / 7.0 / 12.4 mm, and with `friction` 0 long hair in a hood does not
  come to rest. Only these still-head cases were measured. `RESTING` stays a grooming rule: friction does not move
  groomed hair on an upright still body; it slows how motion slides hair away from there.
- **Secondary dynamics 1.2.0.** Accessory chains stay out of the sequence's body capsules (chest, neck, shoulders),
  frictionless, and start settled. Spring constants are estimates.
- **Groom 1.2.0** (afro front hairline: front band coverage seen from the front 0.660 → 0.711). **Representations
  1.3.0**: the L3 edge from a blurred occupancy field; hairline largest step 1.5° (long, bob, short) and 0.5° (others),
  parting see-through cells 0 (1.2.0: 1994/1985/881 for long/bob/short); the side step grew (up to 17.5° on afro)
  because the envelope follows the scalp outline; afro L3 still reads as a mushroom with a brim.
- **Collision 1.1.0.** `hoodContainerFromSurface`: the hood container is the head's radial surface plus clearance
  (minimum +28.8 mm on the long groom against the 30 mm target; the ellipsoid proxy, kept as `hoodContainer`, was at
  −30.7 mm). A radial container's surface normal is its own surface's. The dynamics content key does not yet hash a
  container's `surface` (latent; CARRYOVER.md).
- **Torso.** `blender/body_export.py` 1.0.0 and `hair/torso.ts` give the torso collider (`npm run detail --
  hair-body`), replacing the scratch dump; it is not part of the head export.
- **Render evaluation.** `detail_views.py` 1.5.0 with per-style, per-level gains and specular tint
  (`HAIR_RENDER_CALIBRATION` 1.0.0, `hair/render-calibration.ts`) instead of one `MESH_HAIR_GAIN`: 20 of 28
  style/level pairs within ΔE 3 of L0; bob, braid, buzz and short L2 and hybrid stay lighter than L0 at any gain (skin
  shows through the cards). The committed pipeline (`npm run detail -- hair-export | hair-plan | hair-colour |
  hair-sequence`) replaces the scratch scripts.
- **Still open.** No animated hair render (static renders only); production hair stays the catalogue cards; the hood
  is still not a garment's own inner surface; when a hood goes up, long hair jumps about 270 mm in one frame.

Evidence: `tests/character-detail-dynamics.test.ts`, `tests/character-detail-secondary.test.ts`,
`tests/character-detail-hair-surfaces.test.ts`, `tests/character-detail-hair-pipeline.test.ts`; register rows in
[CARRYOVER.md](../CARRYOVER.md).

## Amendment (Part V rounds G, K, K2, M, Q, Q2, R, R2, S, T)

Module versions at commit 75638b8: hair dynamics 1.6.0, collision 1.3.0, groom 1.4.0, representations 1.5.0, hair
pipeline 1.2.0, torso 1.1.0, `HAIR_RENDER_CALIBRATION` 1.2.0, `detail_views.py` 1.7.0 (engine manifest still 0.3.0 /
contract 2.2.0). Evidence: [VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md#hair) (rounds G and M), the module comment of
`hair/dynamics.ts`, register rows in [CARRYOVER.md](../CARRYOVER.md). *Corrected in the final review:* the versions at
cbfff51 are listed in the final-review bullet at the end of this amendment.

- **Round G, correctness (dynamics 1.4.0, collision 1.2.0).** The dynamics content key covers every collider input
  (`colliderKey`: container surface, open exits, solids, head surface, strands; the collision version is in the
  params). Decision: hood-up is an eased, bounded transition by default (`donning: 'eased'`, `containFrames` 15,
  `collarExit`); `HAIR_DYNAMICS_1_3_BEHAVIOUR` keeps 1.3.0 bit for bit. On e2e-01 at guide level long moves at most
  14.4 mm a frame, afro 27.4 mm, short 1.0 mm (before 282–452 mm). The hood from the head surface keeps 30 mm of
  radial clearance at the real skin and root points and rests its collar on the shoulders and neck. New `head-turn`
  scenario (head on the neck, shoulders still).
- **Round G, look and integration.** Card opacity from strand coverage, curled-hair envelope capped at its free edges,
  garment collars as colliders (torso 1.1.0), a hood that can lie over the torso (`over`), colour gains 1.1.0; hair
  pipeline 1.2.0 `sequenceStrands` builds the L0 strands of a dynamics frame with the children against
  `childCollidersAt`.
- **Rounds K and K2 (dynamics 1.5.0, 1.6.0).** The neck-turn whip of long-hair tips comes from the shoulder capsules.
  Decisions: no rest pull towards a target inside a body capsule (`bendingInBody: 'skip'`) and friction from one
  contact (`frictionContact: 'first'`) are defaults; `settle()` throws on a non-finite state; dynamic follow-the-leader
  (`ftlVelocity`) stays opt-in (default 0) because at 0.8 and 0.5 an afro under a hood keeps moving 2.4–5.0 mm a frame
  after it goes up and at 1.0 some tilted afro cases never come to rest. 1.6.0 makes the settled start a fixed point
  when `ftlVelocity` > 0. With the defaults the tips still do not settle (f36–49 at most 144 mm a frame).
- **Round M, hood collar (collision 1.3.0).** Two different implementations had both been called 1.2.0 on the round G
  branches; the merged one is 1.3.0. Decision: a container's open exits are continuous at the collar and at the brim of
  the face opening (`OPEN_CORNER`, `openCornerExit`) instead of the nearer of wall and open side; a point leaves 1 µm
  past an open side. The L0 children no longer flip after the hood is up; during the transition they still move more
  than their guides. `HOOD_CLEARANCE` is documented as radial.
- **Round M, look (representations 1.5.0, groom 1.4.0, `detail_views.py` 1.7.0, calibration 1.2.0).** The envelope
  cap applies only above the ear top (`envelopeCapRegion`), card widths are smoothed (`smoothCardWidths`) and cards
  smooth-shaded, gathered braid and ponytail strands round the ear from above (`routeOverEar`). A hair-hued ponytail
  specular was measured (ΔE 6.7) and not adopted.
- **Round Q, hood collar path (collision 1.4.0, after 75638b8).** The collar path of `openCornerExit` went from K
  straight down to the collar plane, outside the wall where the hood narrows (117 of a 40 000-point verifier sample
  ended outside, up to 24.2 mm). Decision: each place of that way down outside the wall is moved level onto it
  (`levelWallPoint`), the rest of the path stays 1.3.0's bit for bit, and the face opening's fallback is continuous.
  0 results outside in 40 000 + 60 000 + 24 000 seeded points; e2e-01 afro unchanged, long mixed by at most a few mm
  during the transition. Still open: the jump where the nearer open side switches between the collar and the face
  opening (since 1.2.0, not reached on e2e-01).
- **Round Q2, amendment (collision 1.4.1).** 1.4.0 walked the way down on the wall but gave it the straight segment's
  share, so on the eased child wall the result moved up to 3.7× faster than 1.3.0; and its continuous face fallback
  left results outside (5 855 of 200 000 points on a sphere that does not reach its opening). Decision: the way down
  the wall and the way out along the collar plane each get their own share by length (bit-identical to 1.4.0 where K0
  is inside the wall); the face fallback keeps containment and jumps once across the gap, since there no result can
  be both continuous and inside. A polyline arc length was tried and dropped (8× slower, cannot keep 1.4.0's results
  where K0 is inside the wall). The transition regressions against 1.3.0 on e2e-01 long do not shrink.
- **Round R fixes (dynamics 1.7.0, validation only).** Decision: the friction budget's depth is the length of the
  first projection's push (`frictionDepth: 'push'`), not that push along the normal at the solved position ('normal',
  kept for `HAIR_DYNAMICS_1_3_BEHAVIOUR` / `HAIR_DYNAMICS_1_2_BEHAVIOUR`, bit for bit). At a step of the hood's lower
  wall the solved normal is not the direction of the push, the old depth was about half of it, and long hair pitched
  −20° in the body-aware hood cycled stick/slip without settling (0.52 mm a frame); it now settles in 86–91 frames.
  The 60° hood jolt at 400 guides drops from 63 % for 30 frames to 11 % on two frames (100 guides: 6.4 % → 13.4 % on
  one frame). The pre-roll's follow-the-leader share is capped at 1 (the damping lowered instead). Still open: the
  CLI's still head in the e2e-01 hood does not come to rest (long 0.27 mm, afro 3.5 mm a frame), a braid in the
  body-aware hood rolled 30° or pitched −20° (two-substep cycle beside the face opening); the likely shared cause, traced
  only on the fixture's hood, is the stepped lower wall of `hoodContainerFromSurface` (collision), not changed here.
- **Round R2 (dynamics 1.7.0, validation only).** Decision: a point whose rest pull `bendingInBody: 'skip'` leaves
  out gets the whole of gravity, not gravity relative to the rest (`gravityInBody: 'full'`; 'relative' in both
  behaviour presets, which stay bit-identical). Gravity relative to the rest takes out the gravity the groom hangs
  under because the rest pull holds it there; without that pull, long hair grown against the neck in the body-aware
  hood had no gravity on a level head and a push partly upward on a head rolled 30°, drifted into the lower data edge
  of the radial head surface and cycled at up to 14.7 mm a frame (0.075 m shoulders: 4.9–12.0 mm). It now settles in
  60–92 frames. The rule needs the rest target inside the body in the frame's own pose, not only in a substep's
  interpolated one: substeps turn the head frame and move the capsule endpoints linearly, and a first draft without
  that test quadrupled the 60° cranium-hood jolt (13.4 → 55.9 % at 100 guides, 11.4 → 52.4 % at 400). Effects
  measured on the test fixture: the 222-case variant search goes from 31 to 26 cases not at rest (all a braid), the
  CLI neck turn's whipping tips drop from 143.9 to 100.7 mm a frame (f36–f49) and from 24.5 to 7.4 mm at f49, and in
  a hood built without `body` over still shoulders a braid and a ponytail pitched −20° move more than in round R (0.39
  and 0.90 mm a frame). Consequence for the opt-in `ftlVelocity` 0.8: with the default 'full' it no longer settles
  the CLI neck turn (f49 6.9 instead of 1.9 mm a frame); it gives the old result only together with 'relative'.
  Still open: the braid in the body-aware hood (a point between two wall contacts beside the face
  opening creeps; at 400 guides up to about 1 mm a frame), the plain-hood braid and ponytail, the CLI's still head in
  the e2e-01 hood, the CLI neck turn with the defaults (7.4 mm a frame at f49), that `ftlVelocity` 0.8 regression.
- **Round S, amendment (collision 1.5.0).** `hoodContainerFromSurface` dropped each azimuth column straight down from
  its own lowest head row (on e2e-01 −45° at the back, −60° at the sides), so the wall below the head stepped up to
  7.5 mm between columns 5° apart and its normal turned up to 71.5° inside one grid cell; long hair resting on such a
  step with the head pitched −20° cycled stick/slip with hair dynamics 1.6.0 and never came to rest. Decision: every
  column falls from one drape row (the lowest row the head reaches at every azimuth) and keeps the largest horizontal
  distance of the head rows above and below, so the wall is never inside 1.4.1's and never below the head plus the
  clearance; the raises for `over` and `points` taper over the grid points around them (`raiseSmoothly`). The sides
  of the e2e-01 hood are 20–22 mm wider 60–100 mm below the head joint; the collar rests 1.4 mm higher (−100.3 mm).
  Smoothing each column's distance and a Laplace fill were tried and dropped (largest cell turn 64° and 61.5°). Every other
  container and every projection onto a given container are bit-identical to 1.4.1; the dynamics content key changes
  with the version. A garment's own inner surface would still be better.
- **Round T (dynamics 1.7.0 defaults on collision 1.5.0, validation only; the version stays 1.7.0).** Rounds R and R2
  chose their defaults on collision 1.4.1. Decision, by a rule fixed before measuring
  ([VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md#round-t-hair-dynamics-170-defaults-on-collision-150)): the defaults
  are `frictionDepth: 'normal'` and `gravityInBody: 'full'`; 'push' and 'relative' stay selectable, both presets stay
  bit-identical, the content key covers both parameters. Of {push, full}, {push, relative}, {normal, relative} and
  {normal, full} only the last brings every non-braid static case measured to rest (189-case matrix, 42 cases in a hood
  without `body` over still shoulders, 324 fixture variants; e2e-01 CLI still hood long hair 0.0218 mm a frame): with
  the continuous lower wall of collision 1.5.0 the case 'push' was made for rests with 'normal' too, and 'full' is
  still needed for long hair grown against the neck under some shoulder tilts. Consequences: the 60° cranium-hood jolt
  at 400 guides is 1.6.0's again (63 % for 30 frames; 'push' 11 % on two), and 'full' keeps a larger late swing after
  40° pitch or roll on the neck and round R2's `ftlVelocity` 0.8 regression (21 of 58 dynamic metrics worse than
  dynamics 1.6.0 on collision 1.4.1, against 22 with round R2's defaults). Round R's "stepped lower wall ... not
  changed here" describes collision 1.4.1; round S changed it.
- **Final review (cbfff51; documentation only: no code, default, version, content key or fixture changed).** Module
  versions at cbfff51 (the amendment's header names 75638b8): hair dynamics 1.7.0 with the defaults
  `frictionDepth: 'normal'`, `gravityInBody: 'full'`, `bendingInBody: 'skip'`, `frictionContact: 'first'` and
  `ftlVelocity` 0, collision 1.5.0, groom 1.4.0, representations 1.5.0, hair pipeline 1.2.0, torso 1.1.0,
  `HAIR_RENDER_CALIBRATION` 1.2.0, `detail_views.py` 1.7.0; engine 0.3.0 / contract 2.2.0. *Found, not recorded
  before:* the test's one-frame jolt of 60° and 10 cm with no item (long hair, 100 guides, `hard-jolt` in
  `tests/character-detail-dynamics.test.ts`) gives a 2.832 % segment length error with the defaults, not the 0.11 % of
  "Measured (1.3.0 defaults)" above, which is the 1.3.0/1.4.0 value. The test bound has been 3 % since 1.3.0, so the
  test kept passing from 1.5.0 on. The cause is 1.5.0's `bendingInBody: 'skip'`: with 'pull', or with
  `HAIR_DYNAMICS_1_3_BEHAVIOUR`, the same jolt gives 0.109 % (`frictionContact: 'last'` with 'skip' 2.304 %; `frictionDepth`
  and `gravityInBody` do not cause it; measured by a scratch script that runs the test's scenario with one parameter
  changed at a time). Neither the bound nor a default was changed. *Corrected in the final review:* "at 100 and at 400
  guides" in "Measured (1.3.0 defaults)" is test-backed at 100 guides (the 36 cases, bound 0.01 mm a frame from frame
  1) and at 400 guides only for the afro in the hood from the cranium at pitch 15°, 30° and roll 30°; a braid in the
  body-aware hood at 400 guides does not come to rest (round T: up to 968.3 µm a frame pitched −10°, 896.9 µm rolled
  30°). The 1.3.0 amendment's "No animated hair render" was overtaken by four eight-frame 320 px hood-up sequences of
  e2e-01 long hair on three sheets (rounds G, M and S; the round S sheet before/after, rendered on 7ebce4a, not re-rendered with round T's defaults);
  everything else is static, and animated stability is not visually accepted. *Reproducibility:* the measurements of
  rounds R, R2 and T, and the deformation session measurements of the H1 work (H1 steps, C10 mirror, bit identity) in
  [TEMPORAL.md](../../deformation/TEMPORAL.md) (for example `c10pairs.mts`, `bitident.mts`, `cost.mts`,
  `roundG-h1/head21c10.mts`), were made with session scripts that are not committed
  (named in [VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md#round-t-hair-dynamics-170-defaults-on-collision-150) and
  TEMPORAL.md). The committed tests reproduce what they assert; every other figure from those rounds can be re-measured
  only by writing such a script again.
- **Still open.** Long-hair tips in the neck turn with the defaults; the hood jolt segment error at 400 guides; child
  motion during the hood-up transition; strands below the open collar; afro L3 shape (IoU against L0 about 0.73–0.82,
  target 0.9) and shingle-like cards; production hair stays the catalogue cards. Since round T (collision 1.5.0, the
  1.7.0 defaults), not at rest with a still head: a braid in the hoods (42 of 555 fixture cases at 100 guides, up to
  0.19 mm a frame; at 400 guides up to 0.97 mm) and the CLI's e2e-01 hood (long hair creeping 6–14 µm a frame, the afro
  3.66 mm a frame at frame 24); also open: the late swing after neck motion with the shoulders still, the afro after hood-up (guides up to
  3.51 mm a frame f25–f39 against 2.37 on collision 1.4.1), and the hood drawn from the container reads as a drum with
  a hard crease at the drape row (a look decision).

## Amendment, close-out of global stage 4 (dynamics 1.8.0, collision 1.6.0, groom 1.4.2, representations 1.5.1; engine 0.4.0)

Defects of the dynamics and one of the radial surfaces, each mended at its cause, with the old behaviour kept in both
behaviour presets ([module comment](../../../src/engines/character-detail/hair/dynamics.ts),
1.8.0; measurements in [VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md#close-out-hair-dynamics-180)). This amendment
replaces the statements above about cases that do not come to rest, the jolt, the neck turn and the restart when an
item comes off; those describe 1.7.0 and earlier.

- **Torso (`BodyCollider`, `sequenceBody`, torso 1.2.0 `trunkSurface`).** Decision: the hair of a moving head collides
  with the measured upper body of its character, a radial surface carried by the chest, and with the foot of the neck
  on that chest, beside the shoulder capsules. Up to 1.7.0 it knew the capsules alone and moved through the chest and
  the back. The surface from the body export ends at the neck hole, at the arms and where the band of the export ends;
  hair that reached such an edge went round it for ever, so `trunkSurface` closes it: the arms cut at the shoulder
  joints, the hole of the neck filled from its rim, the walls straight down from where the band ends. It follows the
  body down to there (`TORSO_RULES.trunkElMinDeg`, 75° under the chest, with rays between the rows of the grid where
  the body ends). With walls straight down from 40°, as first built, tips stood up to 30.6 mm inside the shirt at the
  small of the back, which goes out again under the shoulder blades (e2e-03, turned −27° and pitched −22°); with walls
  from the last whole row still 25 mm; now one tip up to 10.3 mm while the head turns and 7.1 mm at the end. Worn
  equipment is part of the surface and is exported whole (`body_export.py` 1.1.0). 1.0.0 cut a backpack at the lower
  edge of its band: of the pack of e2e-01-field the lid was left, a plank of two triangles. 46 of 100 strands lay on
  it at frame 0, 23 went through the outline of the pack, and they dropped off it when the head moved (146 mm in one
  frame of the command's head turn). An item with an open edge is left out of the surface. The upper arms stand beside
  it as two capsules a side, fitted to the outermost layer of the sleeve from the shoulder joint to the elbow and
  carried by the bone of the upper arm (`armCapsules`, `ARM_RULES`): without them hair that slid over the edge of the
  trunk went into the arm (e2e-01 turned 61°: 14 of 100 strands more than 5 mm deep in the sleeve and one 16.4 mm; now
  6 and 10.1 mm, because an arm is no capsule). `hair-sequence` therefore needs `--body`. A head pitched back 40° and
  more puts the roots of its nape into the foot of that neck, and next to such a root no point is both outside the
  neck and at its segment length (125 % segment error); for the strand of such a root a capsule of the body reaches no
  farther than the root.
- **Quiet head (`IN_BODY`).** Decision: the rest pull towards a target in the body goes over 20 mm of depth instead of
  ending at the surface. Hair that lies on the body has its rest targets at that surface, and every small motion of the
  head switched the pull of some of them: under a nod of 1° in 4 s, 81 of 100 tips moved more than 1 mm a frame.
- **Rest (`rest: 'hold'`).** Decision: a strand none of whose points left a ball of 1 mm for 15 frames is at rest and is
  held in the head frame while what drives it stays what it came to rest under: the apparent gravity in the head frame
  within 0.1 m/s² and the body around the head within 0.25 mm (`REST`), no wind, no item going on or off. The pre-roll
  of the settled start uses the same rule from its frame 60 on, and its report says where that was needed. Why not a
  tighter solve: what is left of the per-substep corrections against a wall kept strands creeping (0.3 µm a frame, until
  one slipped out under a helmet's edge) or cycling for ever, and every solver change tried in rounds R to T moved the
  cycle to another case. Static friction is what holds real hair there. A first version of the rule compared the head
  bit for bit, so a sway of 0.001 mm brought the cycle back. Consequences: a creep slower than 1 mm in 15 frames under a
  still head is not simulated; the hold does not mend the solve. By the solve alone single strands between two contacts
  still go on for ever (e2e-02 pitched −40° in the hood: 4 of 100, up to 16 mm a frame). So the rule goes on: one second
  after what drives the hair last changed (`REST.slows`) every move relative to the head begins to shrink, and at two
  seconds (`REST.stands`) every strand is held. A strand that finds no way on at its lengths in that second stays where
  it was (it was squeezed by up to 4.8 % of a segment otherwise). That is a rule and not physics, chosen over another
  change of the solver because each of those moved the cycle to another case. It stops a strand where it is, also in the
  middle of its fall: over six motions of the head on the e2e exports with 100 strands each, against the solve alone 4 s
  later, 2 of 100 strands were stopped up to 398 mm short of where they were going (e2e-02 pitched −34° and turned 33°),
  one 94 mm, three up to 49 mm, and in three of the motions none more than 10 mm.
- **Pace (`PACE`, `SLOWED_SPEED`).** Decision: the share of its own moves that hair makes is not all or nothing. With the
  clock of `REST` alone every change beyond its tolerance began the two seconds again at the full pace. A figure that
  breathes and looks about never stays within that tolerance, so the hair on its shoulders never came to rest (a lock
  jumped by up to 31 mm in one frame, 2 to 12 s after the head had stopped), and a head that moved by 1° after a still
  time set the locks that the hold had stopped going again at once, by up to 38 mm a frame. Now the change within
  0.2 s gives a share of the pace, the whole of it from 1 m/s² of apparent gravity or 40 mm of the body around the head
  on; the largest share of the last two seconds counts, faded with its age as `REST` fades the last change. A figure that
  stands and breathes gives a tenth. Hair with less than its full pace is also not thrown by its contacts: what they and
  the segment lengths move it relative to the head is held to 0.05 m/s (a segment that meets a surface head-on is turned by
  √(2Lδ) when it is pushed out by δ, 13 mm for 5 mm). Under the same breathing figure and the same 1° the largest moves are
  now 2.3 and 2.8 mm. All three numbers are estimates. Consequence: under a figure that barely moves hair sinks slowly
  instead of falling, and a strand that a contact should move farther than 2 mm in a frame stands in that body meanwhile
  (up to 3.9 mm deep, one strand of 60).
- **No strand is faster than a fall (`fallSpeed`, the last step of a strand).** Decision: relative to the head no
  point goes faster than hair falls (1 m/s) and what the body does at its place, also where contacts and segment
  lengths would move it farther. The drag and the pull bound what drives a strand, not what the solve makes of it: a
  segment that found no way out near where it was started from another direction at once (next item), and a lock went
  over in one frame, 78.7 mm under a nod of 6.5° and up to 146 mm where hair lay on the lid of a backpack. A point
  that would go farther goes that part of the way, turned about the point before it, so that its segment keeps its
  length, and is led out of what it meets there only where a place at its length is found; where none is, it stands in
  that body for the frames the way takes. Led out, it can go a little beyond the bound: 46 mm in a frame in one of 30
  hard cases, where it would stand 2.6 mm deep otherwise, and 49 mm in the worst of 120 random ones. There is no bound while an item goes off and in the
  pre-roll, nor in the 1.2 and 1.3 presets. Tried and not taken: always out of the body, then the length gives (4.4 %
  in the hood that leaves no room).
- **Grooves (`grooves: 'solve'`).** Decision: a point that touches two colliders and is left off its segment length goes
  onto the line where their two tangent planes meet, at the end nearer to where it was. (Taking the end with the smaller
  error, as the first version did, let a lock jump from end to end for ever, 98 to 170 mm a frame.) Where that end is no
  place either, the walls close in front of the point and it stays where it was before the substep, carried by the head.
  Only a point that has no way out there either and is more than 0.5 % off its length (`GROOVE.astray`) starts elsewhere:
  from the direction its segment has in the groom, then from 26 fixed directions (`WAYS`). Such a start is a jump, which the
  last step of the strand spreads over frames; without the bound of 0.5 %, hair wedged in a hood that leaves it no room jumped for ever (170 to 195 mm a frame), and none is made any
  more once the strands are brought to rest. At the open edge of a container the plane is that of the opening, not the
  wall's: a strand between the neck and a collar that turns with the head was put back on the wall and left through the
  opening again, 10.8 mm a frame for ever. The proposed cause of
  the error, too few substeps, was wrong: 3 to 8 substeps give 2.95 % at 60° and 6.5 % at 75° where 2 give 2.83 %.
- **Whip (`fallSpeed` 1 m/s, `pullSpeed` 1 m/s, `ftlVelocity` 0.8, `friction` 0.4).** Decision: a drag that grows with
  the square of the speed relative to the head; a rest pull that speeds a point up to 1 m/s at most, where it grew with
  the distance from the rest without end (10 g for a lock lying 26 cm away); and dynamic follow-the-leader by default,
  so that the length correction does not put energy in. The drag alone left peaks of 80 to 130 mm a frame. Both speeds
  are estimates (`AIR_DRAG`, `PULL_SPEED`), not measurements. The limit was 2 m/s first; on the torso, where a lock lies
  longer and slips off later, it went back at that speed, 67 mm a frame. At 1 m/s an afro pressed into a helmet did not
  come to rest with friction 0.3, so that is 0.4 now (estimates both; 0.5 was no better). The proposed way, an
  `ftlVelocity` per style, is not needed: the case that kept it opt-in, an afro moving on under a hood, comes to rest
  with the other two. While a hood goes up the velocity is held back, but not what the length correction hands back: a
  point at rest has that too. The price is a slightly larger single step of an afro while a helmet goes on than with
  1.7.0 (e2e-01-helmet 6.2 → 6.8 mm); under a hood that step is smaller now (e2e-01 with 100 guides 11.4 → 6.7 mm), and
  long hair takes smaller ones too. Tried with the
  first version of 1.8.0: handing it back only as the wall closes gave a smaller step on two of three heads, a larger
  one on the third, and more motion after it; no share at all while an item is worn gave 1.7.0's steps again, and under
  a nod of ±1° the braid in the fixture's hood (400 guides) went round its cycle again.
- **Release (`release: 'eased'`).** Decision: a hood that goes down and a helmet that comes off leave the way the hood
  goes on, over `containFrames` frames from the hair as it is, and the strands go back at the same pace; where another
  item goes on in that time, the wall is the new item's and the pace stays. The result now depends on the hair at the
  moment of release, so the earlier rule "the result does not depend on how long the item was worn" holds only for 'restart'.
- **Hem (collision 1.6.0, `EquipmentContainer.hem`, `hemOn`).** Decision: a hood built on a torso keeps its hem on it. The
  wall turns with the head, the open bottom stays where the body is, raised to the highest place where the turned wall
  meets it. Its open bottom turned with the head before, and a head pitched back 40° swept it through the back: long hair
  moved 378 to 391 mm in a frame (24 fps, three heads); now 41 to 45 mm. It is still a rigid container, not cloth.
- **Hair at the edge of a hood that goes on (`donning: 'eased'`, `TAKE_IN`).** Decision: hair that stood in front of an
  opening goes back through that opening, however near the closing wall is, until the hair has its own dynamics again;
  and hair farther out than the wall comes to it within 4 frames. The wall ends at the face opening and at the hem, so
  the tail of an afro strand at the front hairline stayed in front of it until the wall had pressed the rest of the
  strand down; then it went on the wall, through the front of the hood, in one substep of the last frames (35.0 mm in
  one frame on e2e-03 with 100 guides, 36.9 with 1.7.0). And while an item goes on no strand goes faster than 0.2 m/s
  (`TAKE_IN.speed`): the wall presses a strand of an afro together and it folds over at once otherwise, 14.2 mm in a frame
  with 80 guides, up to 18.6 on the heads. The wall itself moves an afro by 0.1 to 0.17 m/s. Tried: 0.3 m/s (up to 13.5
  mm on the heads instead of 13.0, 11.8 instead of 11.2 on the fixture) and 0.15 (12.9 on the fixture). Every point is inside at the end of frame on + `containFrames` − 1, as before. Tried and not
  taken: a wall that takes hair in at 0.1 m/s at any time (hair stood outside a worn helmet for up to 6 frames longer
  than the donning lasts, and hair without room jumped by 87 mm instead of 25); either part alone (29.7 and 32.5 mm left
  on that head); a wall that is closed after 10 of the 15 frames (9.2 mm there, but the afro then moved more in a change
  from the helmet to the hood than when the hood goes on alone); the way back through the opening only while the wall
  closes (the last tails went through it in the frames after).
- **The ellipsoid hood is retired** from the commands (`--hood ellipsoid`). The head skin stood up to 30.7 mm (e2e-01) and
  38.5 mm (e2e-02) out of it, and hair between a wall and the head that wall cuts into cannot rest. `hoodContainer` stays
  for the tests, as a hood that leaves the hair no room.
- **Radial surfaces (collision 1.6.0).** Below its lowest grid row a radial solid fades out straight down instead of
  ending at the row: the radius jumped there by up to 173 mm (head of e2e-02; 158 mm on e2e-01) and
  225.5 mm (torso). A container's wall still ends there (`'cut'`). No groom changes ([VISUAL_VALIDATION.md](../VISUAL_VALIDATION.md#close-out-hair-dynamics-180)).
  The one case of round T that only `gravityInBody: 'full'` brought to rest (long hair, rolled −30°, shoulder radius
  0.075, 'push') was this jump: it moved 4.07 mm a frame and rests with collision 1.6.0 on 1.7.0's solver.
- **Children beside their guide (representations 1.5.1, `resolveStrandCollisions`).** Decision: a child whose guide is
  outside the solids goes to the place beside its guide where that is nearer than its projection: along the normal of the
  surface the guide lies on, no higher than the guide (`besideGuide`). The projection runs along the ray from the centre
  of a surface. Along the upright wall of a trunk that ray runs almost in the surface, so a child 2 to 12 mm under it was
  thrown up to 95 mm along it and came back in one frame: 83.9 mm where no guide moved more than 46.7 (the dressed
  e2e-01-field, head turn, 100 guides; now 48.5 mm, no child farther than 24 mm from its guide). At rest it changes the
  long hair too: the child farthest from its guide goes from 41, 57 and 61 mm to 14, 23 and 18 mm on the three heads, 3
  to 6 % of the points of the strands move, no point is inside a solid; the other six styles change in at most 1.1 % of
  their points, by at most 11.6 mm. The two ways are mixed by a share that is continuous: all the way beside the guide
  where that is half as long as the projection or shorter, nothing where they are equally long or the projection is no
  longer than `COLLISION_MARGIN`. The first version (`f8364d0`) took the shorter one at once, and a child with two ways
  of nearly the same length jumped: 0.1 mm of the guides moved children on e2e-01 by 3.6 mm (1.5.0: 0.2; now 1.3, and
  0.3 for 0.01 mm of the guides), and after a hood had come down they shimmered by up to 8.7 mm a frame over guides that
  moved 0.3. Tried and not taken: the normal at the place where the child stands (69 mm), always towards the guide (53
  mm, and the clump falls together on it).
- **Presets.** `HAIR_DYNAMICS_1_2_BEHAVIOUR` and `HAIR_DYNAMICS_1_3_BEHAVIOUR` give the same results as before bit for bit on
  the same collision version (14 sequences). Collision 1.6.0 is not a parameter, so a
  preset gives other positions than on 1.5.1 where a one-frame jolt puts points into a head below its lowest grid row.
  1.7.0 cannot be selected any more: with its 'skip' the pull now fades over `IN_BODY.depth`.
- **Still open.** The hood is a container and not a garment (production hair stays the catalogue cards, which wear a
  hood as a rigid cap that hides them). Its wall turns with the head and its hem lies on the body, so under a head that
  never stands still the two move against each other. Hair near the hem no longer jumps there under a nod (`PACE`):
  under ±1° at most 2.0 mm a frame over three heads and four poses (1.7.0 up to 111 mm, 1.8.0 before `PACE` 24 mm).
  Tried before that and not taken: a bias towards the side a point is on, leaving under the hem only from where a point
  had already passed it, a wall that widens below the hem. Hair on the body slides under a nod as well where the head is
  turned or pitched back, without a jump: at most 1.5 mm a frame (1.7.0 40 mm). A single lock can still slip off the
  shoulder late, within two seconds after the stop, at the speed of a fall (41.6 mm in a frame at 24 frames a second), and
  under a small nod a lock can still go over from one side of a hood to the other, in some frames instead of one. The
  hold is a rule: a strand can be stopped in the middle of its fall (above). An afro on the nape and the collar of a head
  pitched back by 23° and more moves there in short steps until it is held (up to 5.7 mm a frame with a still head, 0.2
  mm later under a breathing figure).
  Hair can stand between the collar of a garment and the neck, in either of them. The foot of the neck is one round
  capsule, which the real neck is wider than at its base (e2e-02: skin up to 15.6 mm outside it), and the collar
  stands in the neck hole that the trunk closes, so neither of the two is a wall there. The groom puts hair up to 9.5
  mm deep into the shirt of e2e-02 (10 of 100 strands) and 4.6 mm into the skin; a motion of the head takes it
  farther: turned 44°, pitched −33° and rolled 17° up to 28.5 mm into the shirt (55 of 100 strands more than 5 mm, 47
  at the end) and 16.1 mm into the skin of the neck (41, and 34 at the end). It needs the collar as a surface of its
  own and a neck that is measured where it meets the shoulders.
  Hair wedged without room (a hood made from the cranium that presses into the head, pitched 60° to 90° with the body
  in one frame) still comes free by up to 15 mm in a frame later than a second after that, at its segment lengths (0.5
  %). Hair pressed against a wall is at rest because it is held, not because the solver settles it. The look items of
  the rounds above are unchanged.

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
