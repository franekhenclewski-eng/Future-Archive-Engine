/**
 * Guide-strand dynamics (Stage III Part V, §7; global stage 4): deterministic position-based dynamics on the guide
 * strands of a groom, in WORLD space, driven by per-frame head frames (the hair head frame of scalp.ts in the world)
 * and body colliders.
 *
 * Approximate: kinematic/position-based secondary motion, not a physical simulation (APPROXIMATION_LABEL). Every
 * result carries that label. What it does, per frame (fixed dt = 1/fps, `substeps` substeps, the head frame
 * interpolated between the previous and the current frame per substep):
 *
 * 1. roots pinned to the head frame (the groom's roots carried rigidly);
 * 2. Verlet integration: velocity relative to the head's rigid motion damped by `damping` (fraction per 1/30 s) and by
 *    the drag of the air (`fallSpeed`, 1.8.0), plus gravity relative to the groom's rest (the groom already hangs under
 *    gravity: only the change of gravity in the head frame acts, so a still head keeps the groom exactly), plus a
 *    deterministic seeded wind (optional);
 * 3. bending (shape matching in the root frame): each point pulled towards its rest position carried by the head frame
 *    (`stiffness`: fraction of the distance per 1/30 s; rigid at the root, the spec value 1 cm out, falling to
 *    (1 − tipFreedom) of it 30 cm further, BENDING_PROFILE; since 1.8.0 it speeds a point up to `pullSpeed` at most). Rest
 *    targets relative to the parent point were tried first and are unstable for long strands (a 24-point strand gained
 *    energy until the tips flew 0.5 m out in a straight walk), so the targets are absolute in the head frame;
 * 4. constraints (`constraints: 'interleaved'`, 1.3.0; one pass, `iterations: 1`), point by point from the root to the
 *    tip: the segment length restored from the point before (follow-the-leader), then the colliders; where a collider
 *    moved the point, the length is restored inside the contact's tangent plane (the point keeps its height over the
 *    surface and slides along it; a radial restore pushed it straight back in when the segment met the surface head-on)
 *    and the colliders are applied again, up to `alternations` times (12), so the colliders act last. The plane is the
 *    true surface normal (surfaceNormal for the head-frame colliders, the opening's plane for a point that left a hood
 *    through its face opening, away from the axis for capsules): the push direction of a radial or ellipsoid projection
 *    is not the normal (with the push direction as the plane, the 36 settled-start cases below also come to rest, at
 *    most 0.0021 mm a frame from frame 1 instead of 0.0009 mm, after longer pre-rolls in a helmet or hood: 27–47 frames
 *    instead of 9–36; in the walk and the run the largest frame-to-frame acceleration of a guide point is the same for
 *    short hair and the afro and within 1.4 % for long hair; a 0.1–0.2 mm/frame chatter noted for it earlier was not
 *    reproduced). 1.2.0 (`'lengths-then-collisions'`, three passes) restored every length of a strand and then ran
 *    every collider, so the colliders stretched the segments they moved: up to 15 % length error in a walk (long hair,
 *    0.153). Segment error with 12 alternations: ≤ 1e-9 in the walk, run, head turn, jolt and wind scenarios of the
 *    tests, 0.11 % after a single-frame jolt of 60° and 10 cm (4 alternations: 0.44 %; an earlier 1.3.0 draft with 4:
 *    39 %), 0.04 % while a helmet goes onto an afro (4: 1.4 %), 0.1 % for short hair wedged between a hood, the head
 *    and the neck (400 guides; 4: 2.3 %). The alternations run only while a collider still moves the point: 12 instead
 *    of 4 makes 0.6 % more collider calls in the walk (400 guides × 12 points; no difference in wall time beyond the
 *    noise), 3 % in the jolt and 21 % while the helmet goes on. *Corrected in the final review:* the jolt's 0.11 % is
 *    the 1.3.0/1.4.0 default; since 1.5.0 the default `bendingInBody` 'skip' (comment 7) raises it to 2.832 % at 1.7.0
 *    (cbfff51, defaults; the test bound has been 3 % since 1.3.0, so the test kept passing and the change went
 *    unrecorded), 0.109 % with `bendingInBody` 'pull' or HAIR_DYNAMICS_1_3_BEHAVIOUR (frictionContact 'last' with
 *    'skip': 2.304 %; frictionDepth and gravityInBody do not cause it). 1.8.0 solves such a point in the groove between
 *    the two colliders it touches (`grooves`): below 0.1 %;
 * 5. collisions: points pulled into the container of a worn helmet/hood first, then pushed out of the head surface
 *    (radial, head frame) and further head-frame solids (neck), and out of the body (BodyCollider, world: the shoulder
 *    capsules; since 1.8.0 also the torso and the foot of the neck, carried by the chest) last: where the container does
 *    not enclose the body the solids win (a point can end outside the container there).
 *    Interleaved order: a point behind a hood's face-opening plane leaves through the opening instead of onto the wall
 *    where that is nearer, at its segment length from the point before (the radial projection alone moved a point just
 *    behind the plane at the rim a millimetre into the hood and a point just in front of it not at all: strands at the
 *    rim flipped between the two every substep, 1.9 mm, unseen at the frame rate; an afro in a hood with the head
 *    pitched 15°, 400 guides);
 * 6. contact friction (`friction`, 1.3.0; CONTACT_FRICTION, an estimate): approximate and position-level, not a
 *    friction law of a physical simulation. Once per substep, after a point's length and colliders are solved, at the
 *    contact that pushed it last (head surface, head-frame solids, the inside of a helmet or hood, the body): its
 *    position at the start of the substep carried by that surface (the head frame's rigid motion; a capsule's rigid
 *    motion from its endpoints, capsulePointBefore) is put back at the segment length and through the colliders; when
 *    the solved position is within friction × depth of it (depth: how far the first projection pushed the point out),
 *    the point stays there (it sticks), else it moves from there towards the solved position by all but friction ×
 *    depth, and the length and the colliders are restored again. There is no normal force: the push-out depth per
 *    substep stands in for it. Friction at the container walls is what lets hair pressed into a helmet or hood come to
 *    rest. The rest shape pulls such hair into the wall (long hair in a hood: its rest hangs 15–40 cm below the hood,
 *    about 16 mm per substep), and without friction there the small errors of the per-point solve (the length restored
 *    before the projection, the radial container projection, one contact plane in the wedge between the hood and the
 *    neck) become tangential pushes that the Verlet momentum keeps going: an earlier 1.3.0 draft with frictionless
 *    walls left long hair in a hood, head pitched 30° or −20° from frame 0, in a cycle of up to 0.16 / 0.44 mm a frame
 *    (pre-roll not converged after 600 frames). That draft's friction (the tangential displacement cut in the first
 *    collider pass, before the length restore) did not settle at the walls either: an afro in a helmet from frame 0
 *    moved 0.06–0.31 mm a frame after 600 pre-roll frames and 0.03–0.36 mm after 2000. The groom-time RESTING rule
 *    (groom.ts: where a strand lying on the body rests, a grooming rule, not friction physics) sets where hair lies on
 *    an upright still body, and friction does not change that (the groom is the rest there); friction slows how fast
 *    body motion or a gravity change slide hair away from it, and it acts in the pre-roll of the settled start, so for
 *    a head tilted at frame 0 or a container worn from frame 0 it changes where hair comes to rest (friction 0 instead
 *    of 0.3, settled-start cases below, 100 guides: up to 2.3 mm with no item, long hair on the shoulders; 7.0 mm for
 *    an afro in a helmet; in a hood 4.2 mm for short hair and 12.4 mm for an afro, and long hair does not come to rest
 *    without it). The two do not count the same effect twice: RESTING sets where groomed hair lies, friction how it
 *    leaves that.
 *
 * 7. body contact after a head turn on the neck (1.5.0). The rest shape is carried by the head; the shoulders are not.
 *    After a 70° turn with the shoulders still (CLI hair-sequence head-turn, e2e-01 export, long hair, 400 guides) the
 *    rest targets of hair lying on the shoulders are inside a shoulder capsule or on its far side, and with 1.4.0 the
 *    tips kept moving 55–185 mm a frame from frame 26 (head still from frame 25) to frame 49 (31.7 mm). Two mechanisms,
 *    measured per substep on one strand: (a) the pull towards a target inside the capsule is turned by the capsule's
 *    radial push-out into a slide over its surface; (b) follow-the-leader gives the whole correction to the child, so
 *    the points pulled over the shoulder drag every point after them at their own speed (k10–k23 of the strand moved
 *    together, 25.5 mm a substep, while their own rest pull braked them) and the contact solve doubled their kinetic
 *    energy within a frame. Neither friction (0 or 2), substeps 4 or 8, the constraint order, gravity, a wider margin,
 *    inelastic contact nor tipFreedom removed it; without the shoulder capsules the same hair moves ≤ 1.2 mm a frame
 *    from frame 26. 1.5.0 `bendingInBody` 'skip' (default) stops (a): from frame 36 at most 144 mm a frame instead of
 *    185, frame 49 24.5 mm. `ftlVelocity` 1 (dynamic follow-the-leader, Müller, Kim and Chentanez 2012: a share of
 *    each correction given back to the point before as velocity) stops (b): from frame 36 at most 16.6 mm a frame,
 *    frame 40 7.7 mm, frame 49 1.6 mm. It was opt-in (default 0) up to 1.7.0. It changes the rest of a strand that a contact or a
 *    tilted head bends (at rest each point keeps its share of its child's length correction as velocity, P ≠ Q), and
 *    1.5.0's pre-roll neither carried that velocity into the initial state nor ran at the sequence's damping (which
 *    scales it): 18 settled-start and hood tests failed with it as the default. 1.6.0: the pre-roll scales its share
 *    so that (1 − damping) × share is the sequence's, measures the last substep from its start (P − Q is no longer a
 *    movement), and carries the rest velocity into the initial state, so the settled start is a fixed point of the
 *    sequence's step with it too (0.8 or 0.5: all 36 settled-start cases at rest, at most 1.2 µm a frame from frame 1).
 *    It stayed opt-in because a hood going up did not hold with it: on the test fixture an afro keeps moving
 *    2.4–5.0 mm a frame for the 20 frames after the hood is up (0.8; 0.5: 2.6–4.6 mm; 0: below 1 mm 18 frames after),
 *    and long hair is not monotone while the velocity comes back (0.12–0.80 mm a frame). 1 is at the edge of stability:
 *    an afro in a helmet or hood with the head pitched 15–30° or −20° from frame 0 never came to rest (2.5–3.9 mm a
 *    frame after 600 pre-roll frames); gating the feedback by contact (only where the point before or its child touches
 *    no container, no head-frame collider, or only a body capsule) left long hair with a pitched or rolled head unsettled
 *    instead (24 µm–1.3 mm a frame); 0.9 left long hair in a helmet, head rolled 30°, at 3.7 µm a frame after 600 frames.
 *    1.8.0 makes 0.8 the default (below).
 *    CLI head-turn (1.5.0, 400 guides), frames 26–35 / 36–49 / 40–49 / 45–49 / 49 in mm a frame: 0 173.7 / 143.9 / 58.7 /
 *    31.9 / 24.5; 0.5 169.9 / 129.2 / 21.8 / 9.0 / 4.5; 0.8 175.0 / 58.1 / 16.4 / 3.7 / 1.9; 1 178.7 / 16.6 / 7.7 / 3.1
 *    / 1.6.
 *
 * Settled start (`start: 'settled'`, 1.3.0): initial() runs a pre-roll of the strands at the frame-0 pose held still
 * (head and body still, the frame-0 equipment hard, no wind), from the groomed (contained) rest, with the pre-roll
 * damping `settleDamping`, until no point moves more than `settleTolerance` over a frame and over its last substep (a
 * cycle of two substeps does not move over a frame) or `settleFrames` frames have run (settle() reports which). It is
 * pure and inside the content key. The settled state is then carried by the head to the virtual frame −1 below. A head
 * pitched or rolled at frame 0, or hair pressed into a container from frame 0, starts at rest. What the tests hold, on
 * the test fixture (the rig's shoulders carried with the head, the hood from the cranium): every case of {no item,
 * helmet, hood} × {pitch 15°, 30°, −20°, roll 30°} × {short, long, afro} at 100 guides moves no point more than 0.01 mm
 * a frame from frame 1, and so does an afro in the hood pitched 15° or 30° or rolled 30° at 400 guides; 1.7.0 adds the
 * body-aware hood from the head surface with long hair pitched −20°, long hair rolled ±30° over shoulders of radius
 * 0.055 and 0.075, and a braid pitched 0° and 20° (1.2.0 started from the groom: long hair moved up to 7.8 mm a frame
 * with a head pitched 30°). By the solve alone (`rest` 'creep') not every style, container and groom comes to rest (1.8.0
 * below holds a strand that is at rest: every case listed here is then still); the list of what was measured not to
 * with the 1.7.0 defaults on collision 1.5.0 (round T below; docs/character-detail/CARRYOVER.md) is all braid apart from the
 * CLI's still hood: a braid in the body-aware hood rolled 30° or pitched −20° or −30° (100 guides, 30–69 µm a frame,
 * decaying) or tilted −25° about (1, ±1, 0)/√2 (193 / 139 µm a frame; every version measured), at 400 guides also level
 * or pitched −10° or rolled −30° (up to about 1 mm a frame), a braid pitched −20° or −30° or rolled 30° in a hood built
 * without `body` over shoulders that stay while the head tilts (31–69 µm a frame), and long hair (at most 0.022 mm a
 * frame), short hair, a braid and an afro (3.5 mm a frame) in the hood of the CLI's e2e-01 export on a still head
 * (pre-roll not converged). (Round R2's "complete list" missed the braid tilted about (1, ±1, 0)/√2.) A still upright head
 * settles in one frame (the groom is the rest). Pre-roll: 9–36 frames for those cases at 100
 * guides and 9–40 at 400 (the earlier 1.3.0 draft: 600 frames, not converged, for long hair in a hood at every tilt,
 * 400 guides); it runs once per sequence definition (memoised), each frame one simulated frame at the frame-0 pose.
 * Wall time on a shared 4-vCPU machine (load average 8–13, so an upper bound): 0.01–1.0 s per case at 100 guides,
 * 0.05–4.4 s at 400 guides (long hair in a hood 2.0–4.4 s; the draft 21–28 s). The settled start needs the wall
 * friction: with `friction` 0, long hair in a hood (every tilt above) and short hair in a hood pitched 30° or −20°
 * still move after 600 pre-roll frames (settle() reports converged false). Where contacts and friction hold the hair,
 * the rest is not unique and the settled state depends on the path the pre-roll took, so on `settleDamping`: over the
 * 36 cases (100 guides), settleDamping 0.1, 0.6 or 1 instead of 0.3 moves the settled guide points by up to 3.7 mm with
 * no item (long hair on the shoulders; short hair 0.16 mm, the afro 0; friction 0: 3.5 mm), 3.9 mm in a helmet (afro)
 * and 12.1 mm in a hood (afro pitched 15° with settleDamping 1; long hair 8.4 mm, short hair 1.8 mm); every one of
 * those pre-rolls converged. It stays deterministic and inside the content key. HAIR_DYNAMICS_1_2_BEHAVIOUR selects the
 * 1.2.0 behaviour (groomed start, lengths then collisions, three passes, no friction): the same results as 1.2.0, bit
 * for bit.
 *
 * 1.4.0 changes only sequences with a container (helmet, hood): HairDonning 'eased' over containFrames 15 (1.3.0: the
 * linear ramp over 4), the wall projection along its normal (`containProjection`), the open bottom as an exit
 * (`collarExit`). Without equipment the results are those of 1.3.0 bit for bit, and HAIR_DYNAMICS_1_3_BEHAVIOUR selects
 * the 1.3.0 container behaviour (both compared bit for bit with 1.3.0 on the test fixtures, 100 guides, 40 frames: no
 * item, a helmet and the surface hood on and off). The content key covers every input the simulation reads (1.3.0
 * left out a container's radial surface, the strand arrays behind groom.key and the collision code's version).
 *
 * 1.5.0 changes the default where a point touches a body capsule: `bendingInBody` 'skip' (comment 7) and
 * `frictionContact` 'first' (the friction budget, the carry and the restore plane from one contact; 1.4.0 took the budget
 * from the first projection and the carry and plane from the last collider of the alternations). settle() throws on a
 * non-finite state (before, NaN compared false and the pre-roll reported converged). HAIR_DYNAMICS_1_3_BEHAVIOUR and
 * HAIR_DYNAMICS_1_2_BEHAVIOUR select 'pull', 'last' and ftlVelocity 0: bit for bit as before (6 sequences of 30 frames per preset:
 * long and short, 100 guides, a turn with still shoulders, a hood going up, a helmet coming off). Not fixed in 1.5.0: an afro
 * in the e2e-01 hood (hood kept on) still has a late burst of one strand point at the opening (1.4.0: 2.25 mm at frame
 * 48; 1.5.0: 1.20 mm; no body contact, a different cause), and a 60° one-frame jolt in a hood keeps a large segment
 * error at 400 guides (test fixture: 1.4.0 67.7 %, 1.5.0 63.4 %, friction 0 46.6 %; above 3 % for 30 frames; 100
 * guides 8.2 % → 6.4 %): bounding the friction step to 0.02–0.1 of the segment length gave 54–89 % and is not used.
 *
 * 1.6.0 changes only `ftlVelocity` > 0 (opt-in): its settled start is a fixed point of the step (the pre-roll keeps the
 * rest velocity, settle().velocity; comment 7), and settleDamping 1 is refused with it. With ftlVelocity 0 (the default,
 * and HAIR_DYNAMICS_1_3_BEHAVIOUR / HAIR_DYNAMICS_1_2_BEHAVIOUR) the pre-roll, the initial state and the step run the
 * 1.5.0 code paths unchanged.
 *
 * 1.7.0 measures the friction budget's contact depth as the length of the first projection's push (`frictionDepth`
 * 'push', the default from round R to round R2, opt-in since round T below; ≤ 1.6.0 and the default since round T
 * 'normal': that push along the wall normal at the solved position), and keeps the pre-roll's
 * follow-the-leader share at most 1. Defect (round R): long hair in the body-aware hood from the head surface, head
 * pitched −20°, groom grown against the neck only, did not come to rest with 1.6.0 (pre-roll 600 frames, frame 0 0.20 mm
 * from the settled state, 0.52 mm a frame; 1.4.0 converged). 'first' and 'last' (1.5.0) differ from pre-roll frame 1, and
 * 'first' ended with points of one strand (head-local about (72, 30, −75 … −130) mm) on the hood's lower wall, where the
 * straight-down extension below each 5° azimuth column of the hood surface steps (collision.ts hoodContainerFromSurface:
 * horizontal radius 73 → 80.5 mm between two neighbouring columns; the wall normal there turns by up to 34° within a
 * cell). The bending pulled such a point about 2.4 mm a substep into the wall, the projection along the normal at the
 * radial projection landed on another face, and the push along the solved normal was 1.52 mm of a 2.64 mm push: a budget
 * of 0.46–0.73 mm against a slip of 0.77–1.24 mm, so the point slid, was pulled back in, and the strand cycled stick/slip
 * with a period of 4 frames (0.22 / 0.31 / 0.53 mm a frame). Switched to 'last' at pre-roll frame 30 or 300 the cycle
 * went on bit for bit; the shoulders took no part (the same numbers without body capsules or with the plain hood). The
 * length of the push is what the projection had to correct, the stand-in for the normal force; the two depths agree
 * where the push is along the solved normal. Tried and not used: 'last' (converges this case; a 60° one-frame jolt in
 * the cranium hood at 100 guides 14.2 % instead of 6.4 %), the tangential slip of Macklin et al. 2014 (long hair still
 * moving 0.52 mm a frame; a braid worse, 0.10 / 1.37 mm). Measured (round O verifier fixture: 7 styles × {no item,
 * helmet, hood} × {level, pitch 20°, roll 30°, pitch −20°}, 100 guides, shoulders carried, body-aware hood): 1.6.0 left
 * 3 of 84 cases moving (long/hood/pitch −20° 520 µm a frame; braid/hood roll 30° 44 µm, pitch −20° 69 µm), 1.7.0 the two
 * braid cases (unchanged: a two-substep cycle at the wall beside the face opening), the others at most 1.9 µm a frame
 * from frame 1 (1.6.0: 1.3 µm). Jolt of 60° and 10 cm in one frame, long hair in the cranium hood worn from frame 0
 * (worst segment error, frames above 3 %): 400 guides 63.4 % (30) → 11.4 % (2); 100 guides 6.4 % (2) → 13.4 % (2);
 * surface hood 400 guides 3.9 % → 7.6 % (1 frame each), 100 guides 0.3 %; helmet ≤ 2.8 % both. CLI head-turn (e2e-01
 * long, 400 guides) unchanged: frames 26–35 / 36–49 / 40–49 / 45–49 / 49 173.6 / 143.9 / 58.7 / 31.9 / 24.5 mm a
 * frame. Not fixed: the CLI's own static hood (e2e-01 export, 400 guides, head level and still, hood worn from frame 0)
 * still does not come to rest: long hair 0.68 → 0.27 mm a frame, an afro 3.66 → 3.55 mm a frame (points on the hood
 * wall and at the collar plane; VISUAL_VALIDATION.md, round R); with a hood that does not rest on the body (no `body`)
 * over shoulders that stay while the head pitches −20°, long hair flips 0.26 mm every frame (1.6.0: the 0.52 mm cycle;
 * 'last' settles it, so points there touch a shoulder and the wall in one substep; without the shoulders, with them
 * carried, or with the body-aware hood it settles too); after the e2e-01 hood goes up some frames
 * move up to 0.8 mm more and others less (docs/character-detail/VISUAL_VALIDATION.md, round R). The share (1.6.0:
 * ftlVelocity × (1 − d) / (1 − settle d)
 * per substep, 1.12 for long hair at ftlVelocity 1) is capped at 1, and where it would exceed 1 the pre-roll runs at
 * the lower damping that gives the same product (settle().ftlShare, settle().damping); below 1 nothing changes.
 * HAIR_DYNAMICS_1_3_BEHAVIOUR and HAIR_DYNAMICS_1_2_BEHAVIOUR select 'normal': bit for bit as before, and so is
 * `frictionDepth: 'normal'` with `gravityInBody: 'relative'` and the other defaults against 1.6.0.
 *
 * 1.7.0 also gives a point whose rest pull `bendingInBody` 'skip' leaves out the whole of gravity (`gravityInBody`
 * 'full', default; 'relative' ≤ 1.6.0). Defect (round R verifier, test fixture: rig shoulders carried, the body-aware
 * hood, groom grown against the neck only, long hair, 100 guides): rolled +30°, shoulders of radius 0.055, the strand
 * cycled with a period of 6 frames at up to 14.7 mm a frame since 1.5.0 (1.4.0 and 'pull' settled); radius 0.075 rolled
 * +30° settled with 1.6.0 and moved up to 4.9 mm a frame with frictionDepth 'push'; radius 0.065 / 0.075 rolled ±30°
 * 10.3–13.7 mm a frame. Cause, traced substep by substep: gravity relative to the rest (comment 2) is g (down − R lRest),
 * the gravity the groom already hangs under taken out because the rest pull holds the groom in its rest shape. Points
 * whose rest lies inside a shoulder capsule get no rest pull ('skip'), so nothing held them, and the relative gravity left
 * them with none on a level head and with a push of 2 g sin(15°) = 5.1 m/s², partly upward in the head frame, on a head
 * rolled 30°. At radius 0.055 such a point (s77 k18) drifted up by about 3.5 mm into the lower edge of the head surface's
 * data (head-local about (30, 41, −10) mm, where radialRadius goes from 0 to 102 mm across one cell), was 13 mm inside it
 * and thrown 14 mm out along the ray, and the Verlet step kept that as velocity: the 6-frame cycle. Friction 0 and 'last'
 * did not change it; without the hood or without the shoulders it settled. At radius 0.075 two such points (s51 k15–k16)
 * crept up the neck capsule under the same push while friction held them, faster each frame, and then slid (with
 * frictionDepth 'normal' or frictionContact 'last' that case settled). With the whole of gravity they lie on the
 * shoulder or hang from it. A point gets it where its rest pull is skipped in the substep and its rest target (carried
 * by the frame's head frame) is inside the frame's own body capsules too: a substep turns the head frame by rotation
 * and moves the capsule endpoints in straight lines, so in a fast turn a rest target can test inside the capsules of a
 * substep only. In the 60° one-frame jolt with the shoulders carried 348 rest targets did so halfway through the turn
 * (none in either frame's pose); a first draft that gave them the whole of gravity raised the jolt's worst segment error
 * in the cranium hood from 13.4 % to 55.9 % at 100 guides and from 11.4 % (2 frames over 3 %) to 52.4 % (30 frames) at
 * 400; with the pose test the jolt is bit for bit the same as with 'relative'. The rule reads the pose of the frame being
 * stepped and the skip test the rest pull already makes, so it adds no state and nothing that depends on the order of
 * frames; the key covers it through the parameters. Measured, 1.6.0 (session branch) / round R (1.7.0 without this) /
 * 1.7.0, 100 guides: the round R verifier's matrix (7 styles × {no item, helmet, hood} × 9 tilts, body-aware hood,
 * shoulders carried; 189 cases) 6 / 3 / 3 not at rest (the three braid cases below, unchanged), every other case at
 * most 1.2 / 1.6 / 2.4 µm a frame from frame 1; the test-fixture variant search (222 cases: long, braid, ponytail, bob,
 * afro × shoulder radius 0.04–0.075 × groom grown with or without the shoulders × pitch/roll −30° … 30°) 54 / 31 / 26
 * not at rest, all 26 a braid rolled 30° or pitched −20° / −30° (43.7 / 69.3 / 30.5 µm a frame, as in 1.6.0); hood
 * without `body`, shoulders still (42 cases) 8 / 5 / 4: long hair pitched −20° now at rest (0.26 mm a frame flip in
 * round R), a braid pitched −20° 1.03 / 0.13 / 0.39 mm a frame and a ponytail pitched −20° 0.99 / 0.006 / 0.90 mm a
 * frame (one tip point in a 3-frame cycle where that hood's wall passes through the still shoulder; round R stepped
 * 0.99 mm into frame 0 instead) are worse than round R. CLI head-turn (e2e-01 long, 400 guides), frames 26–35 / 36–49 /
 * 40–49 / 45–49 / 49: 164.5 / 100.7 / 29.5 / 13.9 / 7.4 mm a frame (round R 173.6 / 143.9 / 58.7 / 31.9 / 24.5, also
 * with this collision version): the hair whose rest is inside a still shoulder after the turn falls onto it. Hood jolt
 * (cranium and surface hood, helmet; 100 and 400 guides): the same as round R. Not fixed: the braid cases above (100
 * guides: one point between two wall contacts beside the face opening creeps; 400 guides pitched −10° or rolled 30°:
 * 0.9–1 mm a frame, not traced), the ponytail and braid in the hood without `body` (the braid's −30° and 30° cases as
 * in the body-aware hood), the CLI hood on a still head, the CLI head-turn (still not at rest), and a regression of the
 * opt-in ftlVelocity 0.8: with 'full' the CLI head-turn moves 145.7 / 26.9 / 6.9 mm a frame in frames 36–49 / 40–49 /
 * 49 (58.1 / 16.4 / 1.9 with 'relative', as before) and the test fixture's neck turn 72.4 mm at most in frames 28–47
 * instead of 18.1 (at rest by frame 89); ftlVelocity 0.8 together with gravityInBody 'relative' gives the old result
 * (docs/character-detail/VISUAL_VALIDATION.md, round R2).
 *
 * Round T (1.7.0 defaults on collision 1.5.0; the version stays 1.7.0, unreleased): `frictionDepth` 'normal' is the
 * default again and 'push' is opt-in; `gravityInBody` 'full' stays the default; every value stays selectable, both
 * presets are unchanged (bit for bit), and the content key covers both parameters. Chosen by a rule fixed before
 * measuring (docs/character-detail/VISUAL_VALIDATION.md, round T): among {push, full} (round R2), {push, relative}
 * (round R), {normal, relative} (1.6.0 with the share cap) and {normal, full}, a candidate must bring every non-braid
 * static case measured to rest (below 0.01 mm a frame from frame 1; the round R verifier's 189-case matrix, the 42-case
 * hood without `body` over still shoulders, 324 test-fixture variants, the CLI's e2e-01 still hood with long hair at
 * most 0.025 mm a frame); only {normal, full} does. {push, full} and {normal, relative} leave a ponytail pitched −20° in
 * the hood without `body` moving 0.90 / 0.99 mm a frame ({normal, relative} also −30°: 5.8 mm), {push, relative} long
 * hair there pitched −20° (0.26 mm) and long hair rolled −30° over 0.075 m shoulders in the body-aware hood (4.1 mm);
 * both 'relative' candidates also long hair grown against the neck and tilted 25° about (1, −1, 0)/√2 over 0.085 m
 * shoulders in the body-aware hood (21.2 mm a frame with {normal, relative}, 28.0 mm with {push, relative}).
 * With collision 1.5.0 the long-hair case 'push' was made for (pitched −20° in the body-aware hood) rests with 'normal'
 * too. The trade, against dynamics 1.6.0 on collision 1.4.1 (9c524f5): 21 of 58 dynamic metrics are more than 10 % and
 * 0.5 (mm a frame or percentage points) worse with the defaults ({normal, relative}: 3), all from 'full' or from
 * collision 1.5.0: after neck motions of 40° with the shoulders still (e2e-01 long, 400 guides) pitch +40° f36–49 65.3
 * instead of 16.8 mm a frame, pitch −40° f49 58.1 instead of 22.2, roll +40° f36–49 119.6 instead of 70.6 (roll −40°
 * f49 12.2 instead of 53.0 and the yaw head-turn f49 7.4 instead of 24.5 are better); the opt-in ftlVelocity 0.8
 * regression above; the 60° jolt in the surface hood at 100 guides 2.66 % (0.32 %, collision 1.5.0) and with the groom
 * grown against the neck and the shoulders carried 3.9 % (0.5 %). The 60° jolt in the cranium hood is 1.6.0's again
 * (6.4 % at 100 guides, 63.4 % for 30 frames at 400; 'push' gives 13.4 % / 11.4 % on two frames), the surface hood
 * 0.12 % at 400 guides, the helmet 2.83 % / 0.14 %. CLI head-turn (e2e-01 long, 400 guides) frames 26–35 / 36–49 /
 * 40–49 / 45–49 / 49: 164.5 / 100.8 / 29.4 / 13.9 / 7.4 mm a frame. The CLI hood-up sequence equals the one with
 * dynamics 1.6.0 on collision 1.5.0 (per-frame guide maxima, places and length errors equal). Corrections to the text
 * above: the round R / R2 jolt, still-hood and hood-up numbers are collision 1.4.1 (with 1.5.0 and round R2's
 * defaults the surface-hood jolt is 2.18 % at 100 guides and 0.15 % at 400); with collision 1.5.0 long hair rolled
 * ±30° in the body-aware hood rests with 1.6.0's dynamics too, so 'full' was needed there only against 'push' at
 * 0.075 m rolled −30° (and, with either friction depth, for the compound tilt above); the largest move of a case at rest in the 189-case matrix is 3.0 µm (2.99 µm with the defaults).
 *
 * 1.8.0 (on collision 1.6.0, groom 1.4.2) gives the hair a torso to lie on, and mends the rest, the way out between two
 * contacts, the whip and the release of an item at their causes. What it changes is a parameter in the content key with the
 * old value in both presets, which give the results they gave before, bit for bit, on the same collision version (compared
 * with the state before the torso: 7 sequences each, without an item, with a hood, a helmet, and a hood going on and off).
 * IN_BODY and REST.slows are not parameters: with `bendingInBody` 'skip' or `rest` 'hold' 1.8.0 is not 1.7.0. Collision 1.6.0
 * is not a parameter either: where a point gets into a head or a torso below the lowest row of its surface, as in a
 * one-frame jolt, a preset gives other positions than it did on collision 1.5.1.
 *
 * - Torso (BodyCollider; pipeline.ts sequenceBody, torso.ts trunkSurface). Up to 1.7.0 the hair of a moving head knew the
 *   shoulder capsules alone: long hair of a head turned 70° or pitched back lay in the chest and the back, and a lock that
 *   slipped off a capsule fell through the body. `body` takes radial surfaces as well: the measured upper body of the
 *   character, carried by the chest, the upper arms (torso.ts armCapsules) and the foot of the neck beside it. A surface is a rigid frame between two frames of
 *   a sequence; a capsule's ends go on straight lines as before. A head pitched back 40° and more puts the roots of its
 *   nape into the foot of the neck (up to 22 mm, e2e-02 at 45°), where no point is both outside it and at its segment
 *   length from such a root: 125 % segment error (e2e-01, an afro in the hood). For the strand of such a root a capsule of
 *   the body reaches no farther than the root (upToRoot).
 * - Hem of a hood (collision.ts hemHeight, hemOn). A hood that lies on such a body keeps its hem there when the head
 *   turns. Its open bottom turned with the head before: a head pitched back 40° swept it through the back and pulled long
 *   hair 378 to 391 mm in a frame on the three e2e heads (24 fps; 41 to 45 mm now).
 * - A quiet head (IN_BODY). `bendingInBody` 'skip' (1.5.0) dropped the pull towards a rest target the moment that was in
 *   the body, and hair that lies on the body has its targets just there: a head that nods by 1° in 4 s switched the pull
 *   on and off, and 81 of 100 tips moved more than 1 mm a frame (at most 4.6; 1.7.0: 1.2). The pull now goes over 20 mm
 *   of depth, and gravity (`gravityInBody`) with it: at most 0.25, 0.47 and 0.30 mm a frame on e2e-01, e2e-02 and e2e-03
 *   (100 guides, 24 fps, the head upright), a braid 0.46, 0.73 and 0.30 mm. With 5 and 10 mm of depth the nod moved up to
 *   1.6 and 0.7 mm a frame, with 40 mm one lock did not come to rest after a head pitched back 36°.
 * - Rest (`rest` 'hold'; REST). The state of a strand pressed against a wall is held by corrections made in every
 *   substep, and what is left of them kept some strands going for ever: an afro strand in the helmet of e2e-01 crept
 *   0.3 µm a frame down the wall until it slipped out under the edge, 4.0 mm in frame 104 of a still head; a braid in
 *   the test fixture's hood (400 guides, pitched −10°) went round a cycle of 3 frames, up to 0.97 mm a frame. A strand
 *   none of whose points left a ball of 1 mm for 15 frames is at rest, as real hair held by static friction is. It is held
 *   in the head frame while what drives it (the apparent gravity in the head frame, the body around the head) stays
 *   within REST.acceleration and REST.contact of what it came to rest under, with no wind and no item going on or off: a
 *   head that is only nearly still (0.2 mm and 0.3° of sway) wakes nothing. A load beyond that steps every strand again.
 *   The solve alone does not bring every strand there: two points of a strand between a hood and the neck, or a lock
 *   crumpled where the walls leave it no room, go on for ever (up to 16 mm a frame, 4 of 100 strands, e2e-02 pitched −40°
 *   in the hood). So the hold also slows time: from REST.slows (1 s) after what drives the hair last changed, every move
 *   of a substep relative to the head is scaled down, to nothing at REST.stands (2 s), where every strand is held. A strand
 *   that finds no way on at its lengths in that time stays where it was before the substep: with the place of the smallest
 *   error it was squeezed between its contacts, by up to 4.8 % of a segment (e2e-02 pitched −40°, 400 guides). It is a
 *   rule, not physics: a lock that would slip later than that does not, and one can stop in the middle of its fall (up to
 *   398 mm from where the solve alone takes it, e2e-02 pitched −34° and turned 33°, 2 of 100 strands). The pre-roll applies the
 *   same from its frame 60 on; SettleReport.held is above 0 where the solve alone did not bring every strand to rest.
 * - Pace (PACE, SLOWED_SPEED). A figure is never quite still: it breathes and looks about, and its hair must neither jump under
 *   that nor go on falling at full speed the moment a still head moves again. So the share of its own moves the hair makes is
 *   not all or nothing: it is the largest that what drove the hair in the last REST.stands seconds gives it, by how fast that
 *   changed, faded with its age as above. Hair that has less than its full pace is also not thrown by its contacts: what
 *   they and its lengths move it relative to the head is limited in speed. With the clock alone, which any change beyond REST
 *   started again, long hair under a breathing figure jumped for ever (15 to 36 mm in a frame, 2 to 12 s after the stop),
 *   and a head that moved by 1° after a still time set locks going by up to 59 mm a frame; now both stay under 3 mm.
 * - Way out (`grooves` 'solve'; GROOVE, WAYS). The alternations of comment 4 restore a segment length inside one contact
 *   plane and apply the colliders again. Between two contacts (the hood's wall and the neck, the neck and a shoulder) each
 *   projection undoes the other, and the walk towards the point both allow, on the line where the two planes meet, is
 *   cut off after 12 rounds: 2.83 % segment error after a 60° jolt. More substeps do not help (3 to 8 of them: 2.95 %
 *   at 60°, 6.5 % at 75°). A point left more than GROOVE.tolerance off its length is now put on that line, at the
 *   segment length, at the end nearer to where it was: taking the end with the smaller error, which are both rounding
 *   errors, let a lock jump from one end to the other for ever (98–170 mm a frame, e2e-01, head pitched −35°, shoulders
 *   still). At the open edge of a hood the wall is not the contact but the plane of the opening is (planesAt): a strand
 *   between the neck and a collar that turns with the head was put back on the wall and left through the opening again,
 *   10.8 mm a frame for ever (test fixture, pitched −33° and turned −39°, no torso). Where that end is no place either,
 *   the walls close in front of the point, and it stays where it was before the substep. Only where that is no way out
 *   (the point before it went elsewhere) and more than GROOVE.astray of the length is missing does it start from the
 *   direction its segment has in the groom, then from WAYS. That is a jump: the strand makes it at the speed of falling
 *   hair (Whip), and from REST.slows on not at all.
 *   Without these bounds hair wedged in a hood that leaves it no room went on jumping (hood from the cranium, pitched 90°
 *   in one frame, 60 guides: 187 to 195 mm a frame in frames 40–79 and 7.9 % of a segment; now 11.9 mm and 0.5 %, with
 *   100 guides 40.2 mm).
 *   Worst segment error over jolts of 30° … 90° about all three axes, with 10 cm, in one frame, long hair, 100 and 400
 *   guides: 0.09 % without an item and in the hood from the head surface, 0.50 % in the hood from the cranium (1.7.0,
 *   100 guides: 67, 35 and 129 %).
 * - Whip (`fallSpeed`, AIR_DRAG; `pullSpeed`, PULL_SPEED; `ftlVelocity` 0.8). Three things gave energy to a lock that slips
 *   off a shoulder after the head has turned, and nothing took it out: the Verlet step damped the velocity by a fraction
 *   per frame at every speed, where the drag of the air grows with its square; the pull towards the rest grew with the
 *   distance from it without end (10 g for a lock lying 26 cm from its rest); and the length correction went to the child
 *   alone (comment 7, b). Now the drag balances a lock's weight at 1 m/s, the pull speeds a point up to 1 m/s at most, and
 *   0.8 of the correction goes back to the parent. Head turned 70° or tilted 35–40° on the neck in half a second, the
 *   shoulders still (e2e-01, e2e-02, e2e-03, long hair, 400 guides, 8 motions each), largest move a frame over the 24
 *   motions in frames 26–35 / 36–49 / 60–69 / 85–109 with 1.7.0: 231 / 209 / 108 / 21.7 mm (means 106 / 95 / 22 / 1.7);
 *   what 1.8.0 does there and in 120 random motions is in docs/character-detail/VISUAL_VALIDATION.md (close-out).
 *   What is left is a single lock that lies on the shoulder, held by friction, and slips off it late. The limit is one
 *   of the pull, not of the point: a lock drawn over the shoulder along itself unrolls at its end faster, through its
 *   segment lengths. So what the contacts and the lengths make of a move has the same bound (step 7 of the solve): relative to the head no
 *   point goes faster than hair falls, 1 m/s, and what the body does there relative to the head. Without it a strand that
 *   found its way out of a groove somewhere else (Way out) was there in one substep, and the step after took the jump for a velocity:
 *   82 mm in a sixtieth of a second under a nod of 22° (e2e-02, long hair in the hood), 79 mm in a thirtieth under one of
 *   6.5°; now 14 and 14 mm. The drag, the damping and the limits act on the velocity
 *   relative to the head, so a head carried along by a walking body feels no wind of its own. Tried and not used:
 *   pullSpeed 2 m/s (with the torso the late locks went back at 67 mm a frame), the pull limited to an acceleration of 1
 *   g (locks went back at 19 mm a frame in frames 80–109), `ftlVelocity` 0.6 and 0.4 (locks whip 30 to 50 mm a frame
 *   again), handing back only the correction of the point's own flight (long hair did not come to rest in 8 of 12 cases).
 *   `ftlVelocity` 0.8 used to keep an afro moving in a hood that went up over it (comment 7); with the drag it settles
 *   there: e2e-01, 100 guides, hood up at frame 10 and kept on, it moves 0.01 mm in frames 85–99 (1.7.0: 3.3 mm). What
 *   the correction hands back stays whole while the donning scales the velocity (HairDonning): a point at rest has it
 *   too, and scaled along it moved the rest of long hair in a hood by up to 0.13 mm a frame after the hood was up. The
 *   price is a larger single step of some afros while an item goes on (VISUAL_VALIDATION.md); long hair takes smaller
 *   ones.
 * - Friction 0.4 (CONTACT_FRICTION; 0.3 before). At pullSpeed 1 m/s an afro pressed into a helmet did not come to rest by
 *   the solve alone with 0.3. Mean of the largest moves after the stop over 12 motions of long hair: 25.3, 22.9 and 23.5 mm
 *   a frame with 0.3, 0.4 and 0.5.
 * - Hair at an open side while an item goes on (HairDonning, TAKE_IN). The wall of a hood ends at its face opening and at its
 *   hem, and hair in front of them is free. The tail of an afro strand at the front hairline stayed there, farther out than
 *   the wall, until the closing wall had pressed the strand so far down that a segment no longer reached the opening: then
 *   it went on the wall, right through the front of the hood, in one substep, mostly of the last frames (35.0 mm in one
 *   frame, e2e-03, 100 guides; 36.9 with 1.7.0). Now a point that stood in front of an opening goes back through it however
 *   near the wall is, or as far towards it as its segment reaches, until the hair has its own dynamics again (2 containFrames
 *   frames), and hair farther out than the wall comes to it within 4 frames: 14.4 mm. Every point is inside from the end
 *   of frame on + containFrames − 1, as before. The way through the opening alone left 29.7 mm, the slower wall alone 32.5,
 *   and slower walls that differ by more than a segment between neighbours pulled a folded strand 46 % off its length.
 * - Taking an item off (`release` 'eased'; HairRelease). 1.7.0 restarted the hair from the released item's contained
 *   rest in the frame it came off: every point that hung elsewhere jumped there (e2e-01, a hood worn 30 frames, 400
 *   guides: long hair 52.7 mm, an afro 36.2 mm in one frame). The hair now stays where it is, the wall moves out over
 *   containFrames frames, the way it moved in, and the strands go back to the groom at the same pace, quasi-statically:
 *   at most 0.6 mm (long hair) and 4.1 mm (the afro) a frame, less than going up (0.9 and 14.8 mm).
 *   Where another item goes on while the hair is let go, the wall is the new item's and the pace stays, so the hair does
 *   not spring out between the two (it did, 20–31 mm in the frame of the change; now 0.5 to 0.6 mm for an afro).
 *
 * Correction to the 1.7.0 text: the case it says needs 'full' (long hair rolled −30°, shoulder radius 0.075 m, 'push')
 * was moved by the jump of the head surface at its lowest row; with collision 1.6.0 it rests with 'relative' as well.
 *
 * Equipment (EquipmentEvent timeline): when a helmet or hood goes on, the container takes the hair in over
 * `containFrames` frames (HairDonning; 1.4.0 'eased': a shrinking wall and quasi-static hair, then the velocity let
 * back in over as many frames) and is hard from then on: every constrained point is inside the container at the end of
 * frame on + containFrames − 1 ("contained"). An item worn from frame 0 starts contained. When it comes off, its wall
 * moves out of the hair's way over `containFrames` frames, from the hair as it is (HairRelease 'eased', 1.8.0), and the
 * hair settles back towards the groom.
 *
 * A sequence is taken to continue the motion of its first two frames: frame 0 is stepped from a virtual frame −1
 * (frameBefore: the head and body motion from frame 0 to 1 taken backwards) and the initial state moves rigidly with
 * the head, so a shot that starts with the head already moving starts without a jolt (1.1.0 started every sequence
 * from rest, at frame 1).
 *
 * Each giving of an item (initial or by an event) is its own container: a later event that gives the same id again
 * (hood down, another rimDrop) does not change the container of earlier frames (1.1.0 used the item as last given).
 *
 * The frame-to-frame evaluation runs on timeline.ts: the state of frame f is always the result of frames 0 … f in
 * order; random access, repeated evaluation and resets give bit-identical results (same JavaScript engine). Camera
 * and level of detail are not inputs: changing them cannot change the guides.
 */
import { APPROXIMATION_LABEL, type Collider, type EquipmentEvent, type RigidFrame, type V3, type WornItem } from '../contracts.js';
import { CheckpointedSimulation, digest, inputsDigest, type SequenceDefinition, type TimelineOptions } from '../timeline.js';
import {
  COLLISION_MARGIN,
  COLLISION_VERSION,
  containerRadius,
  closestOnSegment,
  colliderKey,
  colliderToLocal,
  hemHeight,
  hemOn,
  openBottom,
  containerHolds,
  penetration,
  projectInPlace,
  projectOut,
  radialAxes,
  radialSurfaceKey,
  surfaceNormal,
  radialRadius,
  type EquipmentContainer,
  type HairCollider,
  type RadialSurface,
} from './collision.js';
import { stream, type Groom } from './groom.js';

export const HAIR_DYNAMICS_VERSION = '1.8.0';
export const HAIR_DYNAMICS_KIND = 'hair-guides';

export type Capsule = Extract<Collider, { kind: 'capsule' }>;
/** What the body gives the hair to lie on, in the world: the shoulder capsules of the rig, and the torso (the surface of
 * the upper body and what is worn on it, torso.ts) carried by the chest (colliderToWorld). */
export type BodyCollider = Capsule | RadialSurface;

/** Order of the constraints in a pass: per point root to tip, length and colliders alternated (1.3.0), or every length
 * of the strand first and every collider after (1.2.0). */
export type ConstraintOrder = 'interleaved' | 'lengths-then-collisions';
/** Initial state: settled at the frame-0 pose by a pre-roll (1.3.0), or the groomed (contained) rest (1.2.0). */
export type HairStart = 'settled' | 'groomed';
/**
 * How a container that comes on during the sequence (a hood pulled up, a helmet put on) takes the hair in over
 * `containFrames` frames. 'eased' (1.4.0): the container starts as large as the hair outside it needs and shrinks to its
 * own size on a smoothstep (each frame from the hair's farthest point outside, so the wall never jumps; since 1.8.0 hair in
 * front of the face opening or below the hem goes in through it, TAKE_IN), and the hair moves quasi-statically meanwhile: at the end of every substep of those frames its velocity relative to the head is
 * set to zero, so the projection gives it no velocity (a kinematic approximation of the hands guiding the hair, not a
 * simulation of them); over the next `containFrames` frames that velocity is let back in on a smoothstep (the fraction
 * kept after every substep goes from 0 to 1), so the hair takes up its own dynamics without a jolt (without it, long
 * hair in the e2e-01 hood swung by 1–4.9 mm a frame for 6 frames after the wall had reached the hood).
 * 'ramp' (1.2.0, 1.3.0): every projection is applied by the fraction (frames since on + 1) /
 * containFrames, and the Verlet step turns the projection into velocity: long hair in the e2e-01 hood moved up to 283 mm
 * in the frame the hood went up and kept swinging by 74–278 mm a frame.
 */
export type HairDonning = 'eased' | 'ramp';

/**
 * When a containing item comes off (a hood goes down, a helmet is taken off): 'eased' (1.8.0, default) is the way out
 * of the 'eased' donning: the hair goes on from where it is, the container's wall moves out from the hair to where the
 * groomed rest lies inside it over `containFrames` frames on a smoothstep with the velocity relative to the head zeroed
 * after every substep, and over the next `containFrames` frames that velocity is let back in. 'restart' (≤ 1.7.0): the
 * strands start again from the released item's contained rest in the frame it comes off, moving with the head.
 */
export type HairRelease = 'eased' | 'restart';

export interface WindParams {
  /** world direction (normalised here) */
  direction: V3;
  /** mean acceleration at the tip (m/s²) */
  acceleration: number;
  /** relative gust amplitude 0..1 */
  gust: number;
  seed: number;
}

export interface HairDynamicsParams {
  substeps: number;
  /** clearance kept from solids and inside containers (m) */
  margin: number;
  /** bending beyond BENDING_PROFILE.freeLength from the root = stiffness × (1 − tipFreedom) */
  tipFreedom: number;
  /** frames over which a container goes from no effect to hard containment (HairDonning) */
  containFrames: number;
  /** how a container that comes on during the sequence takes the hair in over `containFrames` (HairDonning) */
  donning: HairDonning;
  /** gravity (m/s²), scaled by the spec's gravity */
  gravity: number;
  /** orientation of the head frame the groom rests in (default: the head frame's z = world up) */
  restOrientation: Pick<RigidFrame, 'x' | 'y' | 'z'> | null;
  wind: WindParams | null;
  /** iterations of the contained-rest relaxation */
  containIterations: number;
  /** constraint passes (lengths and colliders, the colliders last) per substep */
  iterations: number;
  /** order of the constraints in a pass (ConstraintOrder) */
  constraints: ConstraintOrder;
  /** interleaved order: length/collider alternations per point at most (the colliders last; they stop as soon as no
   * collider moves the point) */
  alternations: number;
  /** Coulomb-like friction coefficient at every contact (head surface, head-frame solids, helmet/hood walls, the
   * body; 0 = none; interleaved order only): a point pushed out by depth d in a substep stays where the surface
   * carried it when its solved position is within friction × d of there, else it moves by all but friction × d
   * (CONTACT_FRICTION; module comment 6) */
  friction: number;
  /** which contact the friction step works at (1.5.0 'first'): the collider whose first projection gave the budget
   * (friction × depth) also carries the point and gives the plane it is restored in; 'last' (1.3.0, 1.4.0): the budget
   * from the first projection, the carry and the plane from the collider that moved the point last in the alternations
   * (a body collider and a head-frame collider touching one point could give one and the other) */
  frictionContact: 'first' | 'last';
  /** the contact depth the friction budget (friction × depth) is measured with: 'normal' (default; ≤ 1.6.0 and the
   * 1.7.0 default since round T) the first projection's correction along the wall normal at the solved position, or
   * 'push' (opt-in, round R) the length of that correction. They agree on a smooth wall; where the projection turns a
   * corner of the container wall (the stepped lower wall of collision ≤ 1.4.1's hood, a cell edge of the radial
   * surface) the solved normal is not the direction the point was pushed and 'normal' takes a fraction of the push as
   * the depth: with collision 1.4.1 the budget fell short of the slip and long hair in a body-aware hood, head pitched
   * −20°, cycled stick/slip without settling (0.52 mm a frame); 'push' settled it. With collision 1.5.0 (continuous
   * lower wall) 'normal' settles that case too, and the round T rule chose 'normal' (module comment, 1.7.0) */
  frictionDepth: 'push' | 'normal';
  /** a point whose rest target (carried by the head frame) lies inside the body (with the margin) is not pulled towards it
   * ('skip', 1.5.0; since 1.8.0 the pull fades out over IN_BODY.depth instead of ending at the surface), or is ('pull',
   * ≤ 1.4.0: the body pushes the pulled point back out, which turns the pull into a slide over it: after a head turn on the
   * neck with the shoulders still, long hair was drawn over the shoulder and released, module comment 7) */
  bendingInBody: 'skip' | 'pull';
  /** the gravity on a point whose rest pull `bendingInBody` 'skip' leaves out: 'full' (1.7.0, default) the whole of
   * gravity, or 'relative' (1.5.0, 1.6.0) gravity relative to the rest like every other point. Gravity relative to the rest
   * (module comment 2) leaves out the gravity the groom already hangs under because the rest pull holds the groom in its
   * rest shape; where that pull is skipped nothing holds the point there, and 'relative' left it with no gravity on a
   * level head and with a push partly upward in the head frame on a tilted one (2 g sin(tilt / 2)): long hair grown
   * against the neck, head rolled 30° in a body-aware hood, drifted up into the edge of the head surface's data, was
   * thrown out and cycled with a period of 6 frames at up to 14.7 mm a frame (module comment, 1.7.0). 'full' applies
   * where the rest target is inside the body in the frame's own pose too, not only in a substep's interpolated one, and
   * comes in as the rest pull goes out (IN_BODY) */
  gravityInBody: 'full' | 'relative';
  /** interleaved order: the share of each point's follow-the-leader correction given back to the point before it as
   * velocity (Q of point k − 1 moved by s × the correction of point k; "dynamic follow-the-leader", Müller, Kim and
   * Chentanez 2012). 0.8 (1.8.0, default) or 0 (≤ 1.7.0): the whole correction goes to the child, so a point pulled along
   * drags every point after it at its own speed (module comment 7). With 1.6.0 the settled start holds with it (0.8 or
   * 0.5: all 36 settled-start cases at rest; 1 is at the edge of stability, an afro in a helmet or hood with a pitched head
   * never came to rest; 0.9 left long hair in a helmet, head rolled 30°, at 3.7 µm a frame) */
  ftlVelocity: number;
  /** how a point outside a container is put back on its wall: along the wall's normal onto its tangent plane at the
   * radial projection, then radially for the rest (1.4.0), or radially from the container's centre (1.3.0) */
  containProjection: 'normal' | 'radial';
  /** interleaved order: a point outside a container just above its open bottom (openBelowZ) leaves through the bottom
   * where that is nearer than the wall, as through a hood's face opening (1.4.0; false: the 1.3.0 wall projection) */
  collarExit: boolean;
  /** the speed (m/s) at which loose hair falls through still air, the drag of the air balancing its weight (AIR_DRAG);
   * the drag grows with the square of the speed, here relative to the head as the groom's damping is. null: no drag
   * (≤ 1.7.0: a strand end slipping off a shoulder reached 5–6 m/s and long hair swung on for a second and more). It is also
   * the speed at which the contacts and the segment lengths move a strand at most, relative to the head and beside what the
   * body does there (TAKE_IN.speed while an item goes on, no bound while it goes off: the hair follows its wall) */
  fallSpeed: number | null;
  /** the speed (m/s, relative to the head) up to which the rest pull (the stiffness towards the groomed shape) speeds a
   * point up on its way back to the rest (PULL_SPEED). null: no limit (≤ 1.7.0): the pull grows with the distance from the
   * rest without end, and a lock lying 26 cm from it on a shoulder was thrown off with 10 g, at 86–126 mm a frame */
  pullSpeed: number | null;
  /** a strand none of whose points left a ball of REST.within (head frame) for REST.frames frames is held as it is, carried
   * by the head ('hold', 1.8.0, default) while what drives it stays what it was within REST.acceleration and REST.contact
   * and no wind blows and no item goes on or off, in the pre-roll of a settled start from frame REST.settle on; from
   * REST.slows after what drives the hair last changed every strand is slowed down, and held from REST.stands on; under a
   * head or a body that moves only a little the hair keeps that share of its pace (PACE). 'creep'
   * (≤ 1.7.0) steps it on. The per-point solve holds a strand against a wall by corrections in every substep, and what is
   * left of them kept some strands going: an afro strand crept down a helmet's wall at 0.3 µm a frame until it slipped out
   * under its edge, 4 mm in one frame after 104 still ones, and a braid in a hood went round a cycle of 3 frames, up to
   * 0.97 mm a frame, for ever */
  rest: 'hold' | 'creep';
  /** a point the length/collider alternation leaves off its segment length (more than GROOVE.tolerance): 'solve' (1.8.0,
   * default) puts it on the line where the tangent planes of two of the colliders it touches meet, at its segment length
   * from the point before it, and where that fails back where it was before the substep; 'leave' (≤ 1.7.0) leaves it where
   * the alternation ended (module comment, 1.8.0) */
  grooves: 'solve' | 'leave';
  /** when a containing item comes off (HairRelease) */
  release: HairRelease;
  /** initial state (HairStart) */
  start: HairStart;
  /** settled start: pre-roll at most this many frames at the frame-0 pose … */
  settleFrames: number;
  /** … or until no point moves more than this over a pre-roll frame and over its last substep (m) */
  settleTolerance: number;
  /** damping of the pre-roll (fraction per 1/30 s). It sets how fast the rest is reached, and where contacts and friction
   * hold the hair also which rest (module comment, settled start: 0.1, 0.6 or 1 instead of 0.3 moved the settled guides
   * by up to 3.7 mm with no item, 3.9 mm in a helmet and 12.1 mm in a hood) */
  settleDamping: number;
}

/**
 * The friction default and what it is: an estimate, not a measured hair-on-skin or hair-on-fabric coefficient. 0.3 up to
 * 1.7.0. 0.4 since 1.8.0: the lowest of 0.3, 0.4 and 0.5 with which, at PULL_SPEED, an afro pressed into a helmet (head
 * pitched 15°, test fixture) comes to rest by the solve alone; at 0.3 the last two points of one strand went round each
 * other on the wall, 2.6 mm a frame, for ever.
 */
export const CONTACT_FRICTION = {
  value: 0.4,
  source: 'estimate (not measured, no friction data read for it): one coefficient for skin, the neck, the shoulders and the inside of a helmet or hood',
} as const;

/** Standard gravity (m/s²), what a terminal fall speed is defined against. */
const STANDARD_GRAVITY = 9.81;

/**
 * The fall speed of loose hair in still air and what it is: an estimate from the drag of a cylinder in cross flow,
 * v = √(2 m g / (ρ Cd D)) with m its mass per length. One hair (70 µm, 1.3 g/cm³, Cd ≈ 4 at Re ≈ 2): 0.5 m/s. A lock as
 * wide as the presets' clumps (16 mm) of 250 hairs, the air going round it (Cd ≈ 1.1): 1.1 m/s. A guide stands for a
 * lock, so the value is near the upper end.
 */
export const AIR_DRAG = { fallSpeed: 1, source: 'estimate (drag of a cylinder in cross flow: one hair 0.5 m/s, a 16 mm lock of 250 hairs 1.1 m/s), not measured' } as const;

/**
 * The limit of the rest pull and what it is: an estimate. The pull stands for the shape a groom keeps, not for a spring
 * that throws a lock. The tip of a 30 cm lock that swings down through a quarter turn reaches √(2 g L) = 2.4 m/s without
 * the air, and falls at 1 m/s in it (AIR_DRAG): the pull does not make hair faster than the air lets it fall. At rest the
 * pull is what it was: what it holds up there (at most 2 g after any tilt of the head) is far below the limit.
 */
export const PULL_SPEED = { value: 1, source: 'estimate (a 30 cm lock swinging down through a quarter turn reaches 2.4 m/s without the air), not measured' } as const;

export const HAIR_DYNAMICS_DEFAULTS: HairDynamicsParams = {
  substeps: 2,
  margin: COLLISION_MARGIN,
  tipFreedom: 0.5,
  containFrames: 15,
  donning: 'eased',
  gravity: 9.81,
  restOrientation: null,
  wind: null,
  containIterations: 40,
  iterations: 1,
  constraints: 'interleaved',
  alternations: 12,
  friction: CONTACT_FRICTION.value,
  frictionContact: 'first',
  frictionDepth: 'normal',
  bendingInBody: 'skip',
  gravityInBody: 'full',
  ftlVelocity: 0.8,
  collarExit: true,
  containProjection: 'normal',
  fallSpeed: AIR_DRAG.fallSpeed,
  pullSpeed: PULL_SPEED.value,
  rest: 'hold',
  grooves: 'solve',
  release: 'eased',
  start: 'settled',
  settleFrames: 600,
  settleTolerance: 1e-6,
  settleDamping: 0.3,
};

/**
 * When a strand is at rest (`rest`): with what drives it unchanged, none of its points was farther than `within` (m) from
 * where it was (head frame) for `frames` frames; in the pre-roll of a settled start from frame `settle` on (every case
 * that comes to rest by itself does so sooner). What drives it is unchanged while the apparent gravity in the head frame
 * (gravity less the head's own acceleration, at its origin and `reach` (m) from it along each axis) differs from the one
 * the strands came to rest under by at most `acceleration` (m/s²) and no body collider moved by more than `contact` (m)
 * relative to the head. Estimates: 1 mm is three pixels of a head that fills a 1080 px wide picture; 0.1 m/s² (a tilt of
 * 0.6°) moves the rest of a free tip by 0.3 mm (0.1 m/s² × dt² / the stiffness of long hair at the tip).
 *
 * A strand that the solve does not bring to rest (two contacts that push it back and forth, a lock that hangs on a
 * shoulder) is brought there: `slows` seconds after what drives the hair last changed its moves relative to the head begin
 * to shrink, and `stands` seconds after it every strand is held, wherever it is then. Estimates: of 100 strands of long
 * hair 1 to 3 still move 1 mm a frame a second after the head has stopped (four of five neck motions; 19 after the fifth).
 * (With `within`, `frames`, `acceleration` and `contact` it decides who is held; how fast the others go is PACE.)
 */
export const REST = { within: 1e-3, frames: 15, settle: 60, acceleration: 0.1, contact: 0.25e-3, reach: 0.4, slows: 1, stands: 2 } as const;

/**
 * How far what drives the hair has to change within `over` seconds for the hair to go its own way at its full pace: the
 * apparent gravity by `acceleration` (m/s²) or the body relative to the head by `contact` (m) (REST measures both). A smaller
 * change gives it that share of its pace, so under a head that is never quite still (a figure that breathes and looks
 * about) the hair follows about as fast as the head goes, and a lock that has not come to rest creeps on and does not jump. Estimates:
 * 30° a second on a shoulder 0.4 m from the head joint are 0.2 m/s, and turn gravity by 1 m/s² in 0.2 s; a figure that stands
 * and breathes reaches a tenth of it.
 */
export const PACE = { over: 0.2, acceleration: 1, contact: 0.04 } as const;

/**
 * The rest pull of a point whose rest target is inside the body is left out in the measure the target is in it
 * (`bendingInBody` 'skip'): all of it from `depth` (m) under the surface on.
 */
export const IN_BODY = { depth: 0.02 } as const;

/** The groove solve (`grooves`): a point farther off its segment length than `tolerance` (share of it) gets it, with the
 * colliders within `reach` (m) of the point, in at most `rounds` rounds. A point that finds none there nor where it was
 * before the substep is put somewhere else only when it is more than `astray` (share of the length) off, and not any more
 * once the strands are brought to rest (REST.slows): that is a jump (made at `fallSpeed` at most), and hair wedged where the
 * walls leave it no room would go on jumping. */
export const GROOVE = { tolerance: 1e-3, reach: 0.002, rounds: 8, astray: 5e-3 } as const;

/** The directions a segment without a way out starts again from (head frame, unit): to the faces, edges and corners of a
 * cube. */
const WAYS: readonly V3[] = [-1, 0, 1].flatMap((x) =>
  [-1, 0, 1].flatMap((y) =>
    [-1, 0, 1].flatMap((z): V3[] => {
      const l = Math.hypot(x, y, z);
      return l > 0 ? [[x / l, y / l, z / l]] : [];
    }),
  ),
);

/** How far in front of a hood's face-opening plane a point leaves through the opening (m): just enough to be in it. */
const RIM_STEP = 1e-9;

/**
 * Hair in front of an open side of an item that goes on ('eased', HairDonning), and so farther out than the closing wall by
 * more than `tolerance` (m), comes to that wall within the share `edge` of the containFrames frames, slower the nearer it is.
 * An estimate: 4 of 15 frames. While an item goes on the contacts and the lengths move the hair by `speed` (m/s, relative to
 * the head) at most, in place of `fallSpeed`: the wall moves an afro by 4 to 7 mm a frame at 24 fps (0.1 to 0.17 m/s), and a
 * strand that it folds went over at once (14.2 mm in one frame). An estimate.
 */
const TAKE_IN = { edge: 4 / 15, tolerance: 1e-6, speed: 0.2 } as const;

/**
 * How fast (m/s, relative to the head) a contact or the length of a segment moves hair that has none of its own pace left
 * (PACE); with a share s of it, 1 / (1 − s) times that. Where a segment meets a surface head-on, a push of δ out of it turns
 * the segment through √(2 L δ): 13 mm for a push of 5 mm (e2e-02, under a head that breathes), at once in the frame a strand
 * found its way out. An estimate: 2 mm a frame at 24 fps, and a body that breathes under a head moves 1 mm a frame.
 */
const SLOWED_SPEED = 0.05;

/** How far inside a container's opening planes a point is taken to decide whether it leaves there or meets the wall (m). */
const RIM_INSIDE = 1e-4;

/** A container's face opening with a unit normal (the plane dot(n, p) = offset unchanged). */
function unitOpening(o: { normal: V3; offset: number }): { n: V3; offset: number } {
  const l = Math.hypot(o.normal[0], o.normal[1], o.normal[2]);
  return { n: [o.normal[0] / l, o.normal[1] / l, o.normal[2] / l], offset: o.offset / l };
}

/** 3x² − 2x³ on 0 … 1 (0 below, 1 above). */
const smoothstep = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** The parameters that select the 1.3.0 behaviour (no collar exit, the radial container projection, the linear
 * containment ramp over 4 frames, friction 0.3 at the last contact with the depth along the normal). */
export const HAIR_DYNAMICS_1_3_BEHAVIOUR: Readonly<
  Pick<
    HairDynamicsParams,
    | 'collarExit'
    | 'containProjection'
    | 'donning'
    | 'containFrames'
    | 'friction'
    | 'frictionContact'
    | 'frictionDepth'
    | 'bendingInBody'
    | 'gravityInBody'
    | 'ftlVelocity'
    | 'fallSpeed'
    | 'pullSpeed'
    | 'rest'
    | 'grooves'
    | 'release'
  >
> = {
  friction: 0.3,
  frictionContact: 'last',
  frictionDepth: 'normal',
  bendingInBody: 'pull',
  gravityInBody: 'relative',
  ftlVelocity: 0,
  collarExit: false,
  containProjection: 'radial',
  donning: 'ramp',
  containFrames: 4,
  fallSpeed: null,
  pullSpeed: null,
  rest: 'creep',
  grooves: 'leave',
  release: 'restart',
};

/** The parameters that select the 1.2.0 behaviour (groomed start, lengths then collisions, three passes, no friction, and
 * HAIR_DYNAMICS_1_3_BEHAVIOUR). */
export const HAIR_DYNAMICS_1_2_BEHAVIOUR: Readonly<
  Pick<
    HairDynamicsParams,
    | 'start'
    | 'constraints'
    | 'iterations'
    | 'friction'
    | 'frictionContact'
    | 'frictionDepth'
    | 'bendingInBody'
    | 'gravityInBody'
    | 'ftlVelocity'
    | 'collarExit'
    | 'containProjection'
    | 'donning'
    | 'containFrames'
    | 'fallSpeed'
    | 'pullSpeed'
    | 'rest'
    | 'grooves'
    | 'release'
  >
> = {
  start: 'groomed',
  constraints: 'lengths-then-collisions',
  iterations: 3,
  ...HAIR_DYNAMICS_1_3_BEHAVIOUR,
  friction: 0,
};

// ---------------------------------------------------------------------------------------------------------------
// Rigid frames

type Q4 = [number, number, number, number];

/** Rotation of a frame as a unit quaternion (w, x, y, z); the axes are the matrix columns. */
export function quatFromFrame(f: Pick<RigidFrame, 'x' | 'y' | 'z'>): Q4 {
  const m00 = f.x[0],
    m10 = f.x[1],
    m20 = f.x[2],
    m01 = f.y[0],
    m11 = f.y[1],
    m21 = f.y[2],
    m02 = f.z[0],
    m12 = f.z[1],
    m22 = f.z[2];
  const tr = m00 + m11 + m22;
  let q: Q4;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [0.25 * s, (m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    q = [(m21 - m12) / s, 0.25 * s, (m01 + m10) / s, (m02 + m20) / s];
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    q = [(m02 - m20) / s, (m01 + m10) / s, 0.25 * s, (m12 + m21) / s];
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    q = [(m10 - m01) / s, (m02 + m20) / s, (m12 + m21) / s, 0.25 * s];
  }
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function frameFromQuat(q: Q4, origin: V3): RigidFrame {
  const [w, x, y, z] = q;
  return {
    origin: [origin[0], origin[1], origin[2]],
    x: [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
    y: [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
    z: [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
  };
}

/**
 * The frame with axes of length 1 at right angles: itself when they are, to 1e-9, else the rotation of its quaternion. The axes
 * of an exported head are rounded to 1e-4, and with those as they are every carry of a point from one frame to the next
 * stretched it a little: a strand that is held back from the solve (step 7 of the substep) grew by 0.1 % in 6 frames.
 */
function properFrame(f: RigidFrame): RigidFrame {
  const dot = (u: V3, v: V3): number => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const off = Math.max(Math.abs(dot(f.x, f.x) - 1), Math.abs(dot(f.y, f.y) - 1), Math.abs(dot(f.z, f.z) - 1), Math.abs(dot(f.x, f.y)), Math.abs(dot(f.x, f.z)), Math.abs(dot(f.y, f.z)));
  return off <= 1e-9 ? f : frameFromQuat(quatFromFrame(f), f.origin);
}

/** Frame between a and b (t = 0 … 1): origin linear, rotation normalised-lerp of the quaternions (shortest arc). */
export function interpolateFrame(a: RigidFrame, b: RigidFrame, t: number): RigidFrame {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const qa = quatFromFrame(a),
    qb = quatFromFrame(b);
  const s = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3] < 0 ? -1 : 1;
  const q: Q4 = [qa[0] + t * (s * qb[0] - qa[0]), qa[1] + t * (s * qb[1] - qa[1]), qa[2] + t * (s * qb[2] - qa[2]), qa[3] + t * (s * qb[3] - qa[3])];
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return frameFromQuat(
    [q[0] / l, q[1] / l, q[2] / l, q[3] / l],
    [a.origin[0] + t * (b.origin[0] - a.origin[0]), a.origin[1] + t * (b.origin[1] - a.origin[1]), a.origin[2] + t * (b.origin[2] - a.origin[2])],
  );
}

/**
 * The frame one step before `a` when the motion from `a` to `b` is uniform: origin 2a − b, rotation R_a R_bᵀ R_a
 * (the same rotation step taken backwards). The virtual frame −1 of a sequence that starts in motion.
 */
export function frameBefore(a: RigidFrame, b: RigidFrame): RigidFrame {
  const m = (v: V3): V3 => {
    const u0 = b.x[0] * v[0] + b.x[1] * v[1] + b.x[2] * v[2],
      u1 = b.y[0] * v[0] + b.y[1] * v[1] + b.y[2] * v[2],
      u2 = b.z[0] * v[0] + b.z[1] * v[1] + b.z[2] * v[2];
    return [a.x[0] * u0 + a.y[0] * u1 + a.z[0] * u2, a.x[1] * u0 + a.y[1] * u1 + a.z[1] * u2, a.x[2] * u0 + a.y[2] * u1 + a.z[2] * u2];
  };
  return { origin: [2 * a.origin[0] - b.origin[0], 2 * a.origin[1] - b.origin[1], 2 * a.origin[2] - b.origin[2]], x: m(a.x), y: m(a.y), z: m(a.z) };
}

/** Flat xyz positions from a frame's local coordinates to the world. */
export function localToWorld(local: ArrayLike<number>, f: RigidFrame): Float64Array {
  const out = new Float64Array(local.length);
  for (let i = 0; i < local.length; i += 3) {
    const a = local[i],
      b = local[i + 1],
      c = local[i + 2];
    out[i] = f.origin[0] + f.x[0] * a + f.y[0] * b + f.z[0] * c;
    out[i + 1] = f.origin[1] + f.x[1] * a + f.y[1] * b + f.z[1] * c;
    out[i + 2] = f.origin[2] + f.x[2] * a + f.y[2] * b + f.z[2] * c;
  }
  return out;
}

/** Flat xyz world positions into a frame's local coordinates. */
export function worldToLocal(world: ArrayLike<number>, f: RigidFrame): Float64Array {
  const out = new Float64Array(world.length);
  for (let i = 0; i < world.length; i += 3) {
    const a = world[i] - f.origin[0],
      b = world[i + 1] - f.origin[1],
      c = world[i + 2] - f.origin[2];
    out[i] = a * f.x[0] + b * f.x[1] + c * f.x[2];
    out[i + 1] = a * f.y[0] + b * f.y[1] + c * f.y[2];
    out[i + 2] = a * f.z[0] + b * f.z[1] + c * f.z[2];
  }
  return out;
}

/** Collider c a fraction t of the way from c0 to c: a capsule's end points on straight lines, a surface as a rigid frame. */
function betweenColliders(c0: BodyCollider, c: BodyCollider, t: number): BodyCollider {
  if (c0.kind === 'capsule' && c.kind === 'capsule') {
    const lerp = (a: V3, b: V3): V3 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
    return { kind: 'capsule', id: c.id, a: lerp(c0.a, c.a), b: lerp(c0.b, c.b), radius: c.radius };
  }
  if (c0.kind !== 'radial' || c.kind !== 'radial') throw new Error(`hair dynamics: body collider ${c.id} is a ${c0.kind} in one frame and a ${c.kind} in the next`);
  return withFrame(c, interpolateFrame(frameOf(c0), frameOf(c), t));
}

/** A radial surface's own frame (its centre and the axes of its grid), and the surface with another. */
const frameOf = (s: RadialSurface): RigidFrame => ({ origin: s.center, ...radialAxes(s) });
const withFrame = (s: RadialSurface, f: RigidFrame): RadialSurface => ({ ...s, center: f.origin, axes: { x: f.x, y: f.y, z: f.z } });

// ---------------------------------------------------------------------------------------------------------------
// Equipment timeline

export interface EquipmentFrame {
  /** id of the worn item whose container constrains the hair (null: none) */
  active: string | null;
  /** the giving of that item (`id#n`, n = how many times the id was given before): the key of its container */
  activeKey: string | null;
  kind: 'helmet' | 'hood' | null;
  /** frames since the container became active (0 on that frame); Infinity when worn from the sequence start */
  sinceOn: number;
  /** id of the item whose container stopped at this frame (the strands restart from its contained rest); never at frame 0 */
  release: string | null;
  /** the giving of the released item (key of its contained rest) */
  releaseKey: string | null;
  /** the giving whose container was released last (null: none so far) … */
  offKey: string | null;
  /** … and the frames since (0 on the frame of its release; Infinity when none was), another item on or not */
  sinceOff: number;
}

interface Given {
  item: WornItem;
  key: string;
}

/** The containing item of a worn set: a helmet first, then a hood that is up. */
function containing(worn: ReadonlyMap<string, Given>): Given | null {
  for (const g of worn.values()) if (g.item.kind === 'helmet') return g;
  for (const g of worn.values()) if (g.item.kind === 'hood' && g.item.up !== false) return g;
  return null;
}

/**
 * Worn items and the active container per frame, from the initial items and the events (in frame order). `items` holds
 * every giving of an item by its key (`id#n`): the item as it was given then, so a later event never changes an
 * earlier frame. A change of the containing item at frame 0 starts contained (no release: nothing was released).
 */
export function equipmentTimeline(frames: number, events: readonly EquipmentEvent[] = [], initial: readonly WornItem[] = []): { frames: EquipmentFrame[]; items: Map<string, WornItem> } {
  const given = new Map<string, number>();
  const give = (item: WornItem): Given => {
    const n = given.get(item.id) ?? 0;
    given.set(item.id, n + 1);
    return { item, key: `${item.id}#${n}` };
  };
  const worn = new Map<string, Given>(initial.map((i) => [i.id, give(i)]));
  const items = new Map<string, WornItem>([...worn.values()].map((g) => [g.key, g.item]));
  const sorted = events.map((e, k) => ({ e, k })).sort((a, b) => a.e.frame - b.e.frame || a.k - b.k);
  for (const { e } of sorted) if (!Number.isInteger(e.frame) || e.frame < 0) throw new Error(`hair dynamics: equipment event at frame ${e.frame} (frames are integers ≥ 0)`);
  const out: EquipmentFrame[] = [];
  let prev: Given | null = containing(worn);
  let since = Infinity;
  let off: Given | null = null;
  let sinceOff = Infinity;
  let q = 0;
  for (let f = 0; f < frames; f++) {
    while (q < sorted.length && sorted[q].e.frame === f) {
      const { e } = sorted[q++];
      worn.delete(e.id);
      if (e.item) {
        const g = give(e.item);
        worn.set(e.item.id, g);
        items.set(g.key, g.item);
      }
    }
    const cur = containing(worn);
    let release: Given | null = null;
    if ((cur?.key ?? null) !== (prev?.key ?? null)) {
      // at frame 0 the sequence starts from the frame-0 equipment: nothing was worn before it to release
      if (prev && f > 0) release = prev;
      since = f === 0 ? Infinity : 0;
    } else if (cur) since = since + 1;
    sinceOff = release ? 0 : sinceOff + 1;
    off = release ?? off;
    out.push({
      active: cur?.item.id ?? null,
      activeKey: cur?.key ?? null,
      kind: cur ? (cur.item.kind as 'helmet' | 'hood') : null,
      sinceOn: cur ? since : 0,
      release: release?.item.id ?? null,
      releaseKey: release?.key ?? null,
      offKey: off?.key ?? null,
      sinceOff,
    });
    prev = cur;
  }
  return { frames: out, items };
}

/** The container of a worn item: the measured helmet/hood container, with the item's rimDrop as its open bottom. */
export function containerForItem(item: WornItem, containers: Partial<Record<'helmet' | 'hood', EquipmentContainer>>): EquipmentContainer {
  const kind = item.kind === 'helmet' || item.kind === 'hood' ? item.kind : null;
  if (!kind) throw new Error(`hair dynamics: ${item.kind} ${item.id} does not contain hair`);
  const c = containers[kind];
  if (!c) throw new Error(`hair dynamics: no ${kind} container geometry for ${item.id} (give equipment.containers.${kind})`);
  return item.rimDrop !== undefined ? { ...c, id: item.id, openBelowZ: -item.rimDrop } : { ...c, id: item.id };
}

// ---------------------------------------------------------------------------------------------------------------
// Sequence definition

export interface HairSequence {
  sequenceId: string;
  fps: number;
  groom: Groom;
  /** hair head frame in the world, one per frame (the number of frames) */
  head: readonly RigidFrame[];
  /** head surface in the head frame (the groom's head) */
  headSurface: RadialSurface;
  /** further solids rigid with the head (head frame), e.g. the neck capsule */
  headSolids?: readonly HairCollider[];
  /** body colliders in the world per frame (the shoulders, the torso); the same ones in the same order every frame.
   * Without the torso long hair falls behind the shoulders into the chest */
  body?: readonly (readonly BodyCollider[])[];
  equipment?: {
    events?: readonly EquipmentEvent[];
    initial?: readonly WornItem[];
    containers?: Partial<Record<'helmet' | 'hood', EquipmentContainer>>;
  };
  params?: Partial<HairDynamicsParams>;
}

export interface HairState {
  /** guide points (world), count × points × 3 */
  P: Float64Array;
  /** positions one substep earlier (Verlet) */
  Q: Float64Array;
  /** per strand: where it was in the head frame when it last moved more than REST.within there … */
  anchor: Float64Array;
  /** … and the frames since, at most REST.frames; a strand there is held as it is */
  still: Uint8Array;
  /** the frame whose load (REST) the strands come to rest under; −1: the still pose of the settled start */
  under: number;
  /** how far outside its container's wall the eased wall of an item that goes on stands (m); 0 when none does */
  wall: number;
}

export interface HairFrameInputs {
  head: RigidFrame;
  prevHead: RigidFrame;
  body: readonly BodyCollider[];
  prevBody: readonly BodyCollider[];
  equipment: EquipmentFrame;
}

export interface HairDefinition extends SequenceDefinition<HairState, HairFrameInputs> {
  params: { dynamics: HairDynamicsParams; groom: string; spec: Record<string, number>; fps: number; collision: string };
  /** rest guides in the head frame */
  restLocal: Float64Array;
  /** contained rest of each giving of a containing item (head frame), by its key (EquipmentFrame.activeKey) */
  containedRest: ReadonlyMap<string, Float64Array>;
  /** container of each giving of a containing item, by its key */
  containers: ReadonlyMap<string, EquipmentContainer>;
  /** the container of a giving as it is in frame f (head frame): its hem where the body is (EquipmentContainer.hem) */
  containerAt: (key: string, f: number) => EquipmentContainer;
  equipment: EquipmentFrame[];
  /** the sequence as given, with the definition's own copies of its head frames, body colliders, head surface and head
   * solids */
  sequence: HairSequence;
  /** the settled start (head frame of frame 0) and what the pre-roll cost (the pre-roll runs once per definition, shared
   * with initial()) */
  settle: () => SettleReport;
}

export interface SettleReport {
  /** guide points of the initial state in the frame-0 head frame */
  local: Float64Array;
  /** pre-roll frames run (0 for a groomed start) */
  frames: number;
  /** largest point movement in the last pre-roll frame, over the frame or over its last substep (m; 0 for a groomed
   * start) */
  lastMovement: number;
  /** whether the pre-roll came to rest: every strand moved within the tolerance or is `held` (false: it ran into
   * settleFrames) */
  converged: boolean;
  /** strands held by the rule of REST when the pre-roll ended (`rest` 'hold', from pre-roll frame REST.settle on): where
   * the pre-roll ran that long, some strand did not come to rest within the tolerance by the solve alone */
  held: number;
  /** with `ftlVelocity` > 0 (1.6.0): the velocity of the settled state (P − Q, one substep, frame-0 head frame) that dynamic
   * follow-the-leader keeps at rest (each point's share of its child's length correction), carried into the initial
   * state; all zero with ftlVelocity 0 */
  velocity: Float64Array;
  /** per strand: 1 where the pre-roll left it at rest: every strand when it converged, else the ones held (REST). The
   * sequence starts with those strands at rest; all 0 without a pre-roll and with `rest` 'creep' */
  still: Uint8Array;
  /** the pre-roll's dynamic follow-the-leader share per substep (0 with ftlVelocity 0 or without a pre-roll; at most 1
   * from 1.7.0) */
  ftlShare: number;
  /** the pre-roll's damping (fraction per 1/30 s): settleDamping, or lower with `ftlVelocity` > 0 where the share would
   * otherwise exceed 1 (1.7.0); 0 without a pre-roll (start 'groomed' or settleFrames 0) */
  damping: number;
}

/**
 * The groom relaxed into a container (head frame): container projection, segment lengths and the head and solids
 * alternated; in the last pass the container first and the head and solids after it (the solids win where the container
 * does not enclose the body).
 */
export function containedRest(
  groom: Groom,
  container: EquipmentContainer,
  headSurface: RadialSurface,
  solids: readonly HairCollider[] = [],
  opts: { margin?: number; iterations?: number } = {},
): Float64Array {
  const margin = opts.margin ?? HAIR_DYNAMICS_DEFAULTS.margin;
  const iterations = opts.iterations ?? HAIR_DYNAMICS_DEFAULTS.containIterations;
  const { count, points: np, segment } = groom.strands;
  const P = Float64Array.from(groom.strands.positions);
  for (let it = 0; it < iterations; it++) {
    for (let s = 0; s < count; s++) {
      const base = s * np;
      for (let k = 1; k < np; k++) projectInPlace(P, base + k, container, margin);
      followTheLeader(P, base, np, segment, s * (np - 1));
      for (let k = 1; k < np; k++) {
        projectInPlace(P, base + k, headSurface, margin);
        for (const c of solids) projectInPlace(P, base + k, c, margin);
      }
    }
  }
  // last pass: container, then the head and the solids (the body wins where the container does not enclose it)
  for (let i = 0; i < count * np; i++) {
    if (!(i % np)) continue;
    projectInPlace(P, i, container, margin);
    projectInPlace(P, i, headSurface, margin);
    for (const c of solids) projectInPlace(P, i, c, margin);
  }
  return P;
}

/**
 * Shape-matching stiffness along a strand (fraction per 1/30 s) by arc length s from the root: rigid at the root, the
 * spec's stiffness at `rootZone`, falling linearly to stiffness × (1 − tipFreedom) at rootZone + freeLength. Short
 * strands (a buzz cut) are therefore nearly rigid and long strands swing at the tips. Both lengths are estimates.
 */
export const BENDING_PROFILE = { rootZone: 0.01, freeLength: 0.3, source: 'estimates (a strand is held rigidly by its follicle over ~1 cm; long hair swings freely beyond ~30 cm)' } as const;

export function bendingAt(stiffness: number, arc: number, tipFreedom: number): number {
  const { rootZone, freeLength } = BENDING_PROFILE;
  if (arc <= rootZone) return 1 - (1 - stiffness) * (arc / rootZone);
  return stiffness * (1 - tipFreedom * Math.min(1, (arc - rootZone) / freeLength));
}

/** A bounding sphere (squared radius incl. the margin) around a solid: points outside it cannot touch the solid. */
interface Bound {
  collider: HairCollider;
  c: V3;
  r2: number;
}

function boundOf(c: HairCollider, margin: number): Bound {
  let centre: V3, r: number;
  switch (c.kind) {
    case 'sphere':
      centre = c.center;
      r = c.radius;
      break;
    case 'capsule':
      centre = [(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2, (c.a[2] + c.b[2]) / 2];
      r = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]) / 2 + c.radius;
      break;
    case 'ellipsoid':
    case 'container':
      centre = c.center;
      r = Math.max(...c.radii);
      break;
    case 'radial': {
      centre = c.center;
      r = 0;
      for (const x of c.radius) r = Math.max(r, x);
      break;
    }
  }
  return { collider: c, c: centre, r2: (r + margin) ** 2 * (1 + 1e-9) + 1e-12 };
}

const near = (b: Pick<Bound, 'c' | 'r2'>, x: number, y: number, z: number): boolean => (x - b.c[0]) ** 2 + (y - b.c[1]) ** 2 + (z - b.c[2]) ** 2 <= b.r2;
const insideBound = (b: Pick<Bound, 'c' | 'r2'>, x: number, y: number, z: number): boolean => (x - b.c[0]) ** 2 + (y - b.c[1]) ** 2 + (z - b.c[2]) ** 2 < b.r2;

/**
 * Where a point on capsule c (now) was on the capsule c0 (before) when the capsule moved rigidly: the axis point at the
 * same parameter carries it, turned by the shortest rotation from c's axis direction to c0's. A twist about the
 * capsule's own axis is not seen (the endpoints do not carry it).
 */
export function capsulePointBefore(c: Capsule, c0: Capsule, x: number, y: number, z: number): V3 {
  const ux = c.b[0] - c.a[0],
    uy = c.b[1] - c.a[1],
    uz = c.b[2] - c.a[2];
  const l2 = ux * ux + uy * uy + uz * uz;
  const s = l2 > 0 ? Math.min(1, Math.max(0, ((x - c.a[0]) * ux + (y - c.a[1]) * uy + (z - c.a[2]) * uz) / l2)) : 0;
  // axis points at s, now and before
  const m1x = c.a[0] + s * ux,
    m1y = c.a[1] + s * uy,
    m1z = c.a[2] + s * uz;
  const m0x = c0.a[0] + s * (c0.b[0] - c0.a[0]),
    m0y = c0.a[1] + s * (c0.b[1] - c0.a[1]),
    m0z = c0.a[2] + s * (c0.b[2] - c0.a[2]);
  let rx = x - m1x,
    ry = y - m1y,
    rz = z - m1z;
  const l1 = Math.sqrt(l2),
    l0 = Math.hypot(c0.b[0] - c0.a[0], c0.b[1] - c0.a[1], c0.b[2] - c0.a[2]);
  if (l1 > 1e-12 && l0 > 1e-12) {
    // shortest rotation taking u1 (now) to u0 (before): Rodrigues with v = u1 × u0, cos = u1 · u0
    const ax = ux / l1,
      ay = uy / l1,
      az = uz / l1;
    const bx = (c0.b[0] - c0.a[0]) / l0,
      by = (c0.b[1] - c0.a[1]) / l0,
      bz = (c0.b[2] - c0.a[2]) / l0;
    const vx = ay * bz - az * by,
      vy = az * bx - ax * bz,
      vz = ax * by - ay * bx;
    const co = ax * bx + ay * by + az * bz;
    if (co > -1 + 1e-9) {
      const k = (vx * rx + vy * ry + vz * rz) / (1 + co);
      const cx = vy * rz - vz * ry,
        cy = vz * rx - vx * rz,
        cz = vx * ry - vy * rx;
      rx = rx * co + cx + vx * k;
      ry = ry * co + cy + vy * k;
      rz = rz * co + cz + vz * k;
    }
  }
  return [m0x + rx, m0y + ry, m0z + rz];
}

/**
 * A point that projectInPlace put on the wall of a container or of a radial surface along the ray from its centre (point i
 * of P, from b), put there along the wall's normal instead: onto the tangent plane at the radial projection, then radially
 * for what the curvature leaves (a few µm).
 */
function alongNormal(P: V3 | Float64Array, i: number, c: EquipmentContainer | RadialSurface, margin: number, bx: number, by: number, bz: number): void {
  const o = 3 * i;
  const n = surfaceNormal(c, [P[o], P[o + 1], P[o + 2]]);
  if (!n) return;
  // how far the point is on the wrong side of that plane: outside a container, inside a solid
  const dn = (bx - P[o]) * n[0] + (by - P[o + 1]) * n[1] + (bz - P[o + 2]) * n[2];
  if (!(c.kind === 'container' ? dn > 0 : dn < 0)) return;
  P[o] = bx - n[0] * dn;
  P[o + 1] = by - n[1] * dn;
  P[o + 2] = bz - n[2] * dn;
  projectInPlace(P, i, c, margin);
}

/**
 * The body as the strand of a root (world) meets it: a capsule that the root is in reaches as far as the root and no
 * farther. The foot of the neck on the chest is one, under the nape of a head pitched back; from inside it no point is
 * both outside and at its segment length. The same array where the root is in none.
 */
function upToRoot(bounds: readonly Bound[], margin: number, root: V3): readonly Bound[] {
  let out: Bound[] | null = null;
  bounds.forEach((b, i) => {
    const c = b.collider;
    if (c.kind !== 'capsule' || !near(b, root[0], root[1], root[2])) return;
    const q = closestOnSegment(c.a, c.b, root);
    const radius = Math.max(0, Math.hypot(root[0] - q[0], root[1] - q[1], root[2] - q[2]) - margin);
    if (radius < c.radius) (out ??= [...bounds])[i] = { ...b, collider: { ...c, radius } };
  });
  return out ?? bounds;
}

/** How deep a point (world) is inside the body colliders, their margin included (m; 0 outside). */
function depthInBody(bounds: readonly Bound[], margin: number, x: number, y: number, z: number): number {
  let depth = 0;
  for (const b of bounds) {
    if (!near(b, x, y, z)) continue;
    const c = b.collider as BodyCollider;
    if (c.kind === 'radial') {
      // (its depth from one look at the surface; a direction without a surface has none)
      const d: V3 = [x - c.center[0], y - c.center[1], z - c.center[2]];
      const r = Math.hypot(d[0], d[1], d[2]);
      const R = radialRadius(c, r < 1e-12 ? [0, 0, 1] : d);
      if (R > 0) depth = Math.max(depth, R - r + margin);
    } else depth = Math.max(depth, penetration(c, [x, y, z]) + margin);
  }
  return depth;
}

/** How far the farthest guide point (roots left out) stands outside a container (m) plus the margin; 0 when none does. */
function farthestOutside(local: ArrayLike<number>, np: number, c: EquipmentContainer, margin: number): number {
  let far = 0;
  for (let i = 0; i < local.length; i += 3) if ((i / 3) % np !== 0) far = Math.max(far, penetration(c, [local[i], local[i + 1], local[i + 2]]));
  return far > 0 ? far + margin : 0;
}

/** Segment lengths restored from the root (point base) to the tip. */
function followTheLeader(P: Float64Array, base: number, np: number, segment: Float64Array, segBase: number): void {
  for (let k = 1; k < np; k++) {
    const i = 3 * (base + k),
      j = i - 3;
    const dx = P[i] - P[j],
      dy = P[i + 1] - P[j + 1],
      dz = P[i + 2] - P[j + 2];
    const d = Math.hypot(dx, dy, dz);
    const L = segment[segBase + k - 1];
    if (d > 1e-12) {
      const s = L / d;
      P[i] = P[j] + dx * s;
      P[i + 1] = P[j + 1] + dy * s;
      P[i + 2] = P[j + 2] + dz * s;
    }
  }
}

/** Per-strand wind phases and the three gust components (seeded). */
function windTable(w: WindParams | null, count: number): { dir: V3; f: number[]; phi: number[]; psi: Float64Array } | null {
  if (!w || w.acceleration === 0) return null;
  const r = stream(w.seed, 'wind');
  const l = Math.hypot(w.direction[0], w.direction[1], w.direction[2]);
  if (!(l > 0)) throw new Error('hair dynamics: wind direction must not be zero');
  const f = [0.3 + 1.7 * r(), 0.3 + 1.7 * r(), 0.3 + 1.7 * r()];
  const phi = [2 * Math.PI * r(), 2 * Math.PI * r(), 2 * Math.PI * r()];
  const psi = new Float64Array(count);
  for (let i = 0; i < count; i++) psi[i] = 2 * Math.PI * r();
  return { dir: [w.direction[0] / l, w.direction[1] / l, w.direction[2] / l], f, phi, psi };
}

/** The checkpointable definition of a hair sequence (see the module comment). */
export function hairSequenceDefinition(seq: HairSequence): HairDefinition {
  const frames = seq.head.length;
  if (frames < 1) throw new Error('hair dynamics: a sequence needs at least one head frame');
  if (!(seq.fps > 0)) throw new Error(`hair dynamics: fps must be > 0 (got ${seq.fps})`);
  if (seq.body && seq.body.length !== frames) throw new Error(`hair dynamics: body colliders for ${seq.body.length} frames, head frames for ${frames}`);
  // the definition's own copies (structuredClone) of what the steps, the pre-roll, collidersAt and childCollidersAt read
  // of the caller's sequence after the content key is made, as of the head frames and body colliders below: the
  // parameters (the wind), the segment lengths, the head surface, the head solids, the equipment containers, the fps
  const p: HairDynamicsParams = structuredClone({ ...HAIR_DYNAMICS_DEFAULTS, ...(seq.params ?? {}) });
  if (!Number.isInteger(p.substeps) || p.substeps < 1 || p.substeps > 16) throw new Error(`hair dynamics: substeps must be an integer 1 … 16 (got ${p.substeps})`);
  if (!Number.isInteger(p.containFrames) || p.containFrames < 1) throw new Error(`hair dynamics: containFrames must be an integer ≥ 1 (got ${p.containFrames})`);
  if (!Number.isInteger(p.iterations) || p.iterations < 1 || p.iterations > 8) throw new Error(`hair dynamics: iterations must be an integer 1 … 8 (got ${p.iterations})`);
  if (!(p.tipFreedom >= 0 && p.tipFreedom <= 1)) throw new Error(`hair dynamics: tipFreedom must be 0 … 1 (got ${p.tipFreedom})`);
  if (p.constraints !== 'interleaved' && p.constraints !== 'lengths-then-collisions')
    throw new Error(`hair dynamics: constraints must be interleaved or lengths-then-collisions (got ${String(p.constraints)})`);
  if (!Number.isInteger(p.alternations) || p.alternations < 1 || p.alternations > 16) throw new Error(`hair dynamics: alternations must be an integer 1 … 16 (got ${p.alternations})`);
  if (!(p.friction >= 0 && p.friction <= 2)) throw new Error(`hair dynamics: friction must be 0 … 2 (got ${p.friction})`);
  // contact friction is part of the interleaved solve; the 1.2.0 order has none (an earlier 1.3.0 draft applied it
  // there too, which is not reproduced): refuse instead of ignoring it
  if (p.friction > 0 && p.constraints !== 'interleaved')
    throw new Error(`hair dynamics: friction needs constraints 'interleaved' (got friction ${p.friction} with ${p.constraints}; set friction 0, as HAIR_DYNAMICS_1_2_BEHAVIOUR does)`);
  if (p.frictionContact !== 'first' && p.frictionContact !== 'last') throw new Error(`hair dynamics: frictionContact must be first or last (got ${String(p.frictionContact)})`);
  if (p.frictionDepth !== 'push' && p.frictionDepth !== 'normal') throw new Error(`hair dynamics: frictionDepth must be push or normal (got ${String(p.frictionDepth)})`);
  if (p.bendingInBody !== 'skip' && p.bendingInBody !== 'pull') throw new Error(`hair dynamics: bendingInBody must be skip or pull (got ${String(p.bendingInBody)})`);
  if (p.gravityInBody !== 'full' && p.gravityInBody !== 'relative') throw new Error(`hair dynamics: gravityInBody must be full or relative (got ${String(p.gravityInBody)})`);
  if (!(p.ftlVelocity >= 0 && p.ftlVelocity <= 1)) throw new Error(`hair dynamics: ftlVelocity must be 0 … 1 (got ${p.ftlVelocity})`);
  if (p.donning !== 'eased' && p.donning !== 'ramp') throw new Error(`hair dynamics: donning must be eased or ramp (got ${String(p.donning)})`);
  if (p.containProjection !== 'normal' && p.containProjection !== 'radial') throw new Error(`hair dynamics: containProjection must be normal or radial (got ${String(p.containProjection)})`);
  if (typeof p.collarExit !== 'boolean') throw new Error(`hair dynamics: collarExit must be true or false (got ${String(p.collarExit)})`);
  if (p.fallSpeed !== null && !(p.fallSpeed > 0)) throw new Error(`hair dynamics: fallSpeed must be null or > 0 m/s (got ${p.fallSpeed})`);
  if (p.pullSpeed !== null && !(p.pullSpeed > 0)) throw new Error(`hair dynamics: pullSpeed must be null or > 0 m/s (got ${p.pullSpeed})`);
  if (p.rest !== 'hold' && p.rest !== 'creep') throw new Error(`hair dynamics: rest must be hold or creep (got ${String(p.rest)})`);
  if (p.grooves !== 'solve' && p.grooves !== 'leave') throw new Error(`hair dynamics: grooves must be solve or leave (got ${String(p.grooves)})`);
  if (p.release !== 'eased' && p.release !== 'restart') throw new Error(`hair dynamics: release must be eased or restart (got ${String(p.release)})`);
  if (p.start !== 'settled' && p.start !== 'groomed') throw new Error(`hair dynamics: start must be settled or groomed (got ${String(p.start)})`);
  if (!Number.isInteger(p.settleFrames) || p.settleFrames < 0 || p.settleFrames > 5000) throw new Error(`hair dynamics: settleFrames must be an integer 0 … 5000 (got ${p.settleFrames})`);
  if (!(p.settleTolerance > 0)) throw new Error(`hair dynamics: settleTolerance must be > 0 (got ${p.settleTolerance})`);
  if (!(p.settleDamping >= 0 && p.settleDamping <= 1)) throw new Error(`hair dynamics: settleDamping must be 0 … 1 (got ${p.settleDamping})`);
  // the pre-roll carries the velocity dynamic follow-the-leader keeps at rest; a pre-roll damping of 1 removes it
  if (p.ftlVelocity > 0 && p.constraints === 'interleaved' && p.start === 'settled' && p.settleDamping >= 1)
    throw new Error(`hair dynamics: settleDamping must be < 1 with ftlVelocity > 0 (got ${p.settleDamping}; the pre-roll must keep the velocity of the rest)`);
  const { groom } = seq;
  const spec = groom.spec;
  const { count, points: np } = groom.strands;
  const segment = structuredClone(groom.strands.segment);
  const restLocal = Float64Array.from(groom.strands.positions);
  const headSurface = structuredClone(seq.headSurface);
  const solids = structuredClone(seq.headSolids ?? []);
  const eq = equipmentTimeline(frames, seq.equipment?.events ?? [], seq.equipment?.initial ?? []);
  const containers = new Map<string, EquipmentContainer>();
  const contained = new Map<string, Float64Array>();
  // a container for every giving of an item that contains the hair in some frame (the item as given then)
  const activeKeys = [...new Set(eq.frames.flatMap((e) => (e.activeKey ? [e.activeKey] : [])))].sort();
  for (const key of activeKeys) {
    const c = structuredClone(containerForItem(eq.items.get(key)!, seq.equipment?.containers ?? {}));
    containers.set(key, c);
    contained.set(key, containedRest(groom, c, headSurface, solids, { margin: p.margin, iterations: p.containIterations }));
  }
  const S = p.substeps;
  const fps = seq.fps;
  const expo = 30 / (seq.fps * S);
  const dampingSub = (perFrame: number): number => (perFrame >= 1 ? 1 : 1 - Math.pow(1 - perFrame, expo));
  const dSub = dampingSub(spec.damping);
  const dSettle = dampingSub(p.settleDamping);
  const dt = 1 / (seq.fps * S);
  const g = p.gravity * spec.gravity;
  // gravity direction in the head frame at rest
  const ro = p.restOrientation ?? { x: [1, 0, 0] as V3, y: [0, 1, 0] as V3, z: [0, 0, 1] as V3 };
  const lRest: V3 = [-ro.x[2], -ro.y[2], -ro.z[2]];
  const wind = windTable(p.wind, count);
  // per point (strand s, point k) stiffness per substep from the arc length along the rest strand (BENDING_PROFILE)
  const stiffAt = new Float64Array(count * np);
  for (let st = 0; st < count; st++) {
    let arc = 0;
    for (let k = 1; k < np; k++) {
      arc += segment[st * (np - 1) + k - 1];
      const perFrame = bendingAt(spec.stiffness, arc, p.tipFreedom);
      stiffAt[st * np + k] = perFrame >= 1 ? 1 : 1 - Math.pow(1 - perFrame, expo);
    }
  }
  // release 'eased': how far out of each container the groomed rest stands (m, plus the collision margin; the wall that
  // far outside the container holds nothing back any more)
  const reach = new Map<string, number>();
  for (const [key, c] of containers) reach.set(key, farthestOutside(restLocal, np, c, p.margin));
  const noBody: BodyCollider[] = [];
  const localBounds = [headSurface, ...solids].map((c) => boundOf(c, p.margin));
  // the definition's own copies of the per-frame inputs. The content key is made from them once (inputsHash, below),
  // and inputs(f) must depend on f only: read from the caller's arrays, a frame the caller changed afterwards was
  // simulated under the key of the unchanged one. structuredClone keeps every value, so the key is what it was.
  const head = (structuredClone(seq.head) as RigidFrame[]).map(properFrame);
  const body = seq.body ? (structuredClone(seq.body) as BodyCollider[][]) : undefined;
  // virtual frame −1: the motion from frame 0 to 1 taken backwards (a still start gives frame 0 itself)
  const before = frames > 1 ? frameBefore(head[0], head[1]) : head[0];
  const back = (a: V3, b: V3): V3 => [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
  const bodyBefore: readonly BodyCollider[] =
    body && frames > 1
      ? body[0].map((c, i): BodyCollider => {
          const next = body[1][i];
          if (c.kind === 'capsule' && next.kind === 'capsule') return { ...c, a: back(c.a, next.a), b: back(c.b, next.b) };
          if (c.kind !== 'radial' || next.kind !== 'radial') throw new Error(`hair dynamics: body collider ${c.id} is a ${c.kind} in frame 0 and a ${next.kind} in frame 1`);
          return withFrame(c, frameBefore(frameOf(c), frameOf(next)));
        })
      : (body?.[0] ?? noBody);
  const inputs = (f: number): HairFrameInputs => ({
    head: head[f],
    prevHead: f > 0 ? head[f - 1] : before,
    body: body?.[f] ?? noBody,
    prevBody: f > 0 ? (body?.[f - 1] ?? noBody) : bodyBefore,
    equipment: eq.frames[f],
  });
  const startLocal = (): Float64Array => {
    const e0 = eq.frames[0];
    return e0.activeKey ? contained.get(e0.activeKey)! : restLocal;
  };
  // a state at `from` moving rigidly with the head from `from` towards `to`: the previous substep is the rigid motion
  // of one substep taken backwards (Q = 2P − T(P))
  const moving = (local: Float64Array, from: RigidFrame, to: RigidFrame): Pick<HairState, 'P' | 'Q'> => {
    const P = localToWorld(local, from);
    const ahead = localToWorld(local, interpolateFrame(from, to, 1 / S));
    const Q = new Float64Array(P.length);
    for (let i = 0; i < P.length; i++) Q[i] = 2 * P[i] - ahead[i];
    return { P, Q };
  };
  const mu = p.friction;
  const interleaved = p.constraints === 'interleaved';
  const skipInBody = p.bendingInBody === 'skip';
  const fullGravityInBody = skipInBody && p.gravityInBody === 'full';
  // per point of the strand in hand: the share of its rest pull that is left out in this substep (bendingInBody 'skip',
  // IN_BODY), and the share of the whole of gravity it gets for it (gravityInBody 'full': as far as the rest target is
  // inside the body in the frame's own pose too)
  const leftOut = new Float64Array(np),
    unheld = new Float64Array(np);
  // per point of the strand in hand: where the head's rigid motion alone would have it after this substep (xyz)
  const rigid = new Float64Array(3 * np);
  // per guide point: the velocity dynamic follow-the-leader handed back to it in this substep (xyz, taken from Q)
  const handed = new Float64Array(3 * count * np);
  const pushDepth = p.frictionDepth === 'push';
  const ftlBack = interleaved ? p.ftlVelocity : 0;
  // the pre-roll's share (1.6.0): the velocity a point keeps from dynamic follow-the-leader is damped in the next substep
  // like any velocity, so at rest it moves the point by share × (1 − damping) × its child's correction per substep. The
  // pre-roll runs at settleDamping, the sequence at the groom's damping: the pre-roll's share is scaled so that both
  // give the same (1 − damping) × share, and the settled start is then a fixed point of the sequence's step (with the
  // groom's damping 1 no velocity is kept, so neither has the term). 1.7.0: the share is at most 1, as `ftlVelocity` is
  // (1.6.0 scaled it past 1 where the groom's damping is below settleDamping: long hair, damping 0.12, at ftlVelocity 1
  // got 1.12). Where the scaled share would exceed 1, the pre-roll keeps share 1 and runs at the lower damping
  // 1 − (1 − d) × ftlVelocity per substep (d: the sequence's), which gives the same product, so the settled start stays
  // a fixed point of the sequence's step
  const ftlNeed = ftlBack > 0 && dSub < 1 ? (ftlBack * (1 - dSub)) / (1 - dSettle) : 0;
  const ftlSettle = Math.min(1, ftlNeed);
  const dPre = ftlNeed > 1 ? 1 - (1 - dSub) * ftlBack : dSettle;
  // the same per 1/30 s (settleDamping itself unless lowered)
  const preRollDamping = dPre === dSettle ? p.settleDamping : 1 - Math.pow(1 - dPre, 1 / expo);

  /** Whether the hem of a hood lies on one of the body colliders of the sequence. */
  const restsOnBody = (c: EquipmentContainer, colliders: readonly BodyCollider[]): boolean => !!c.hem && !!c.surface && colliders.some((b) => b.kind === 'radial' && b.id === c.hem!.on);
  // hemHeight for the head and the body of a frame (the arrays and frames of the sequence, which do not change)
  const hemHeights = new Map<EquipmentContainer, WeakMap<object, WeakMap<object, number>>>();
  const hemOver = (c: EquipmentContainer, F: RigidFrame, colliders: readonly BodyCollider[]): number => {
    const ofItem = hemHeights.get(c) ?? new WeakMap<object, WeakMap<object, number>>();
    hemHeights.set(c, ofItem);
    const ofBody = ofItem.get(colliders) ?? new WeakMap<object, number>();
    ofItem.set(colliders, ofBody);
    let h = ofBody.get(F);
    if (h === undefined) {
      const local = colliders.map((b) => colliderToLocal(b, F));
      h = hemHeight(c, local);
      ofBody.set(F, h);
    }
    return h;
  };
  const containerAt = (key: string, f: number): EquipmentContainer => {
    const c = containers.get(key)!;
    const here = body?.[f];
    if (!here || !restsOnBody(c, here)) return c;
    const on = here.find((b): b is RadialSurface => b.kind === 'radial' && b.id === c.hem!.on)!;
    return hemOn(c, colliderToLocal(on, head[f]), hemOver(c, head[f], here));
  };

  /**
   * The substeps of one frame on a copy of P and Q (pure). `settling`: a pre-roll frame (no wind, the pre-roll damping).
   * `held`: the strands at rest (1), which stay as they are.
   */
  const advance = (
    P: Float64Array,
    Q: Float64Array,
    frame: number,
    inp: HairFrameInputs,
    settling: boolean,
    lastStart?: Float64Array,
    held?: Uint8Array,
    slowed = 1,
    lastWall = 0,
  ): Pick<HairState, 'P' | 'Q' | 'wall'> => {
    const damp = settling ? dPre : dSub;
    // per metre of a substep's move (|v| dt): g / fallSpeed². A strand at rest has no velocity, so the pre-roll needs none
    // (its rest stays 1.7.0's), except for the velocity ftlVelocity keeps at rest: the pre-roll's is (1 − dSub) / (1 − dPre)
    // of the sequence's, and scaled by its inverse the drag takes the same share of both
    const drag = p.fallSpeed === null ? 0 : STANDARD_GRAVITY / p.fallSpeed ** 2;
    const dragAt = !settling ? drag : ftlSettle > 0 ? (drag * (1 - dPre)) / (1 - dSub) : 0;
    const ftl = settling ? ftlSettle : ftlBack;
    const windOn = wind !== null && !settling;
    const eqp = inp.equipment;
    // release 'eased' (HairRelease): frames 0 … containFrames − 1 after an item came off its wall is still there, moving out
    const freeing = p.release === 'eased' && !settling && eqp.offKey !== null && eqp.sinceOff < p.containFrames;
    const letting = freeing && !eqp.activeKey;
    const given = eqp.activeKey ? containers.get(eqp.activeKey)! : letting ? containers.get(eqp.offKey!)! : null;
    // … and as it is in the substep in hand: its hem stays on the body (hemOn)
    let container = given;
    const hems = given && restsOnBody(given, inp.body) ? [hemOver(given, inp.prevHead, inp.prevBody), hemOver(given, inp.head, inp.body)] : null;
    // points nearer the centre than this are inside the container whatever their direction
    const containerInner = container ? { c: container.center, r2: (Math.min(...container.radii) - p.margin) ** 2 } : null;
    const local: V3 = [0, 0, 0];
    // contact normal of the last collide() that moved a point (xyz, then 1 when set), project's code of that collider,
    // and the head-frame collider that moved a point last
    const normal = new Float64Array(4);
    let contact = 0;
    // the contact of a point's first projection in a substep (the one its friction budget comes from) and its normal
    const firstNormal = new Float64Array(4);
    let firstContact = 0;
    let touched: HairCollider | null = null;
    // interleaved order: the container moved the point last out through one of its openings (rim), which one
    // (rimPlane), and the openings' unit normals (head frame): the face opening of a hood and, with `collarExit`, the
    // open bottom below openBelowZ (normal −z)
    let rim = false;
    let rimPlane: { n: V3; offset: number } | null = null;
    const opening = interleaved && container?.opening ? unitOpening(container.opening) : null;
    const bottomOf = (c: EquipmentContainer | null): { n: V3; offset: number } | null => {
      const o = interleaved && c && p.collarExit ? openBottom(c) : null;
      return o && { n: o.normal, offset: o.offset };
    };
    let collar = bottomOf(container);
    const rimPoint: V3 = [0, 0, 0];
    const exitPoint: V3 = [0, 0, 0];
    // donning 'eased' (HairDonning): on the frames a container comes on, its wall stands `slack` outside its surface,
    // from the hair's farthest point outside it at the start of the frame (head frame of the previous frame) down to 0
    // at the end of frame on + containFrames − 1 on a smoothstep, and the velocity relative to the head is zeroed after
    // every substep
    const easing = container !== null && !letting && !settling && p.donning === 'eased' && inp.equipment.sinceOn < p.containFrames;
    // … and over the next containFrames frames the velocity relative to the head is let back in on a smoothstep (the
    // fraction kept after every substep goes from 0 to 1), so the hair takes up its own dynamics without a jolt
    const since = eqp.activeKey ? eqp.sinceOn : eqp.sinceOff;
    const calming = !settling && !letting && (eqp.activeKey ? p.donning === 'eased' : p.release === 'eased') && since >= p.containFrames && since < 2 * p.containFrames;
    let slackFrom = 0;
    const e0 = easing ? smoothstep(inp.equipment.sinceOn / p.containFrames) : 0;
    if (easing || letting) {
      const c = container!;
      const Fp = inp.prevHead;
      for (let s = 0; s < count; s++)
        for (let k = 1; k < np; k++) {
          const o = 3 * (s * np + k);
          const lx = P[o] - Fp.origin[0],
            ly = P[o + 1] - Fp.origin[1],
            lz = P[o + 2] - Fp.origin[2];
          local[0] = lx * Fp.x[0] + ly * Fp.x[1] + lz * Fp.x[2];
          local[1] = lx * Fp.y[0] + ly * Fp.y[1] + lz * Fp.y[2];
          local[2] = lx * Fp.z[0] + ly * Fp.z[1] + lz * Fp.z[2];
          const out = penetration(c, local);
          if (out > 0 && out + p.margin > slackFrom) slackFrom = out + p.margin;
        }
      // (hair farther out than the wall came in through an open side and is taken in on its own: takeIn)
      if (easing && inp.equipment.sinceOn > 0) slackFrom = Math.min(slackFrom, lastWall);
    }
    let wall = slackFrom;
    // body colliders at a fraction of the frame, between the previous and the current one
    const capsAt = (alpha: number): BodyCollider[] => inp.body.map((c, i) => betweenColliders(inp.prevBody[i] ?? c, c, alpha));
    // the frame's own pose (its head frame and body), where gravityInBody 'full' confirms a skip: a substep
    // interpolates the head frame by rotation and the capsule endpoints linearly, so in a fast turn a rest target can
    // test inside the body of a substep only (the 60° one-frame jolt: 348 such points, none in either frame's pose)
    const poseBounds = fullGravityInBody ? capsAt(1).map((c) => boundOf(c, p.margin)) : [];
    const poseHead = inp.head;
    // the speed the contacts and the lengths of a strand move it at, at most (step 7; fallSpeed, TAKE_IN.speed while an item
    // goes on). None while it goes off: the wall sets the pace then
    const limit = settling || letting || p.fallSpeed === null ? null : easing ? TAKE_IN.speed : p.fallSpeed;
    let Fa = inp.prevHead;
    let capsBefore: BodyCollider[] = mu > 0 || limit !== null ? capsAt(0) : noBody;
    for (let sub = 1; sub <= S; sub++) {
      if (lastStart && sub === S) lastStart.set(P);
      const alpha = sub / S;
      const Fb = interpolateFrame(inp.prevHead, inp.head, alpha);
      const t = (frame - 1 + alpha) / fps;
      // gravity relative to the rest: g (down − R lRest)
      const gx = -g * (Fb.x[0] * lRest[0] + Fb.y[0] * lRest[1] + Fb.z[0] * lRest[2]),
        gy = -g * (Fb.x[1] * lRest[0] + Fb.y[1] * lRest[1] + Fb.z[1] * lRest[2]),
        gz = -g - g * (Fb.x[2] * lRest[0] + Fb.y[2] * lRest[1] + Fb.z[2] * lRest[2]);
      const bodyNow = capsAt(alpha);
      const bodyBounds = bodyNow.map((c) => boundOf(c, p.margin));
      // … as the strand in hand meets them (upToRoot)
      let caps: readonly BodyCollider[] = bodyNow,
        capBounds: readonly Bound[] = bodyBounds;
      if (given && hems) {
        const on = bodyNow.find((c): c is RadialSurface => c.id === given.hem!.on && c.kind === 'radial')!;
        container = hemOn(given, colliderToLocal(on, Fb), hems[0] + alpha * (hems[1] - hems[0]));
        collar = bottomOf(container);
      }
      const w = !container ? 0 : letting || p.donning === 'eased' ? 1 : Math.min(1, (inp.equipment.sinceOn + alpha) / p.containFrames);
      // the container's margin in this substep: the eased wall `slack` outside the container (a negative margin)
      const slack = easing
        ? (slackFrom * (1 - smoothstep((inp.equipment.sinceOn + alpha) / p.containFrames))) / (1 - e0)
        : letting
          ? Math.max(slackFrom, reach.get(eqp.offKey!)! * smoothstep((eqp.sinceOff + alpha) / p.containFrames))
          : 0;
      // … and for each point of the strand in hand: farther out where the point stood farther out than the wall at the start
      // of the substep (hair in front of an open side; TAKE_IN)
      const wallBefore = wall;
      wall = easing || letting ? slack : 0;
      const slackOf = new Float64Array(np).fill(slack);
      // the open side the point stood in front of at the start of the substep: until hair in an item that has gone on has its
      // own dynamics again (`calming`), it goes back through that side (project)
      const front: ({ n: V3; offset: number } | null)[] = new Array(np).fill(null);
      const takeIn = (base: number, segBase: number): void => {
        if (!container || !(easing || (calming && eqp.activeKey))) return;
        const share = 1 / Math.min(S * TAKE_IN.edge * p.containFrames, S * (p.containFrames - inp.equipment.sinceOn) - (sub - 1));
        for (let k = 1; k < np; k++) {
          const o = 3 * (base + k);
          const l = worldToLocal(Q.subarray(o, o + 3), Fa);
          slackOf[k] = slack;
          front[k] = [opening, collar].find((side) => side && side.n[0] * l[0] + side.n[1] * l[1] + side.n[2] * l[2] > side.offset) ?? null;
          if (!easing || insideBound(containerInner!, l[0], l[1], l[2])) continue;
          const d: V3 = [l[0] - container.center[0], l[1] - container.center[1], l[2] - container.center[2]];
          const R = containerRadius(container, d);
          const out = R > 0 ? Math.hypot(d[0], d[1], d[2]) - R + p.margin : 0;
          if (out > wallBefore + TAKE_IN.tolerance) slackOf[k] = Math.max(slack, out * (1 - share));
        }
        // the walls of two neighbours differ by no more than the segment between them (unless one is past an open side, where
        // no wall holds it): a strand folded over itself would be pulled off its length
        for (let k = 2; k < np; k++) if (!front[k - 1]) slackOf[k] = Math.max(slackOf[k], slackOf[k - 1] - segment[segBase + k - 1]);
        for (let k = np - 2; k > 0; k--) if (!front[k + 1]) slackOf[k] = Math.max(slackOf[k], slackOf[k + 1] - segment[segBase + k]);
      };
      // release 'eased': the hair goes back to the groom at the pace of the wall, whether another item is on or not: the
      // share of its way back a point goes in this substep (all of it over containFrames frames, on a smoothstep)
      const from = freeing ? smoothstep((eqp.sinceOff + (sub - 1) / S) / p.containFrames) : 0;
      const pace = freeing ? (smoothstep((eqp.sinceOff + alpha) / p.containFrames) - from) / (1 - from) : 1;

      /**
       * The way out of the container through an opening (`plane`: the face opening, or the open bottom) for point i at
       * (bx, by, bz) (head frame): the point just in front of the opening's plane at point i's segment length from
       * point i − 1 nearest to it, in `rimPoint`, and its distance; −1 when there is none (the plane farther than the
       * segment length from point i − 1, or point i − 1 right above the point's foot on the plane).
       */
      const rimExit = (i: number, bx: number, by: number, bz: number, plane: { n: V3; offset: number }): number => {
        const st = Math.floor(i / np),
          k = i - st * np;
        if (k === 0) return -1;
        const L = segment[st * (np - 1) + k - 1];
        const o = 3 * (i - 1);
        const lx = P[o] - Fb.origin[0],
          ly = P[o + 1] - Fb.origin[1],
          lz = P[o + 2] - Fb.origin[2];
        const ax = lx * Fb.x[0] + ly * Fb.x[1] + lz * Fb.x[2],
          ay = lx * Fb.y[0] + ly * Fb.y[1] + lz * Fb.y[2],
          az = lx * Fb.z[0] + ly * Fb.z[1] + lz * Fb.z[2];
        const [nx, ny, nz] = plane.n;
        const off = plane.offset + RIM_STEP;
        // the circle where the sphere of radius L around point i − 1 meets the plane: centre a + n h, radius r
        const h = off - (nx * ax + ny * ay + nz * az);
        if (!(Math.abs(h) < L)) return -1;
        const r = Math.sqrt(L * L - h * h);
        const cx = ax + nx * h,
          cy = ay + ny * h,
          cz = az + nz * h;
        // the point's foot on the plane, and from the circle's centre towards it
        const t = off - (nx * bx + ny * by + nz * bz);
        const ux = bx + nx * t - cx,
          uy = by + ny * t - cy,
          uz = bz + nz * t - cz;
        const ul = Math.hypot(ux, uy, uz);
        if (!(ul > 1e-12)) return -1;
        rimPoint[0] = cx + (ux / ul) * r;
        rimPoint[1] = cy + (uy / ul) * r;
        rimPoint[2] = cz + (uz / ul) * r;
        return Math.hypot(rimPoint[0] - bx, rimPoint[1] - by, rimPoint[2] - bz);
      };

      /**
       * Where rimExit has no way out: point i in `local` as far towards the opening as its segment from point i − 1
       * reaches inside the wall (straight at the plane, then to the wall and back to the segment length in turn).
       */
      const towardsRim = (i: number, plane: { n: V3; offset: number }, margin: number): void => {
        const o = 3 * (i - 1);
        const a = worldToLocal(P.subarray(o, o + 3), Fb);
        const L = segment[Math.floor(i / np) * (np - 1) + (i % np) - 1];
        for (let c = 0; c < 3; c++) local[c] = a[c] + L * plane.n[c];
        for (let round = 0; projectInPlace(local, 0, container!, margin) && round < 3; round++) {
          const dx = local[0] - a[0],
            dy = local[1] - a[1],
            dz = local[2] - a[2];
          const f = L / Math.max(1e-12, Math.hypot(dx, dy, dz));
          local[0] = a[0] + f * dx;
          local[1] = a[1] + f * dy;
          local[2] = a[2] + f * dz;
        }
      };

      /**
       * Point i through the colliders: the container (head frame, ramped) first, the head-frame solids after it (where
       * the container does not enclose the body, cheeks and jaw stand out of a hood ellipsoid, the solids must win or
       * hair is pulled into the face), the body (world) last. Returns 0 when it did not move, 1 when a
       * head-frame collider moved it last, 2 + c when body collider c did.
       */
      const project = (i: number): number => {
        const o = 3 * i;
        const lx = P[o] - Fb.origin[0],
          ly = P[o + 1] - Fb.origin[1],
          lz = P[o + 2] - Fb.origin[2];
        local[0] = lx * Fb.x[0] + ly * Fb.x[1] + lz * Fb.x[2];
        local[1] = lx * Fb.y[0] + ly * Fb.y[1] + lz * Fb.y[2];
        local[2] = lx * Fb.z[0] + ly * Fb.z[1] + lz * Fb.z[2];
        let moved = false;
        let hit = 0;
        touched = null;
        rim = false;
        rimPlane = null;
        if (container && w > 0 && !insideBound(containerInner!, local[0], local[1], local[2])) {
          const bx = local[0],
            by = local[1],
            bz = local[2];
          const containMargin = p.margin - slackOf[i % np];
          if (projectInPlace(local, 0, container, containMargin)) {
            moved = true;
            touched = container;
            if (p.containProjection === 'normal') {
              // 1.4.0: along the wall's normal onto its tangent plane at the radial projection, then radially for what the
              // curvature leaves (a few µm). The radial projection alone moved a point on the hood's straight-down wall
              // below the head centre up as well as in (at 100 mm below the centre and 110 mm out, 0.6 mm up per mm in):
              // bending and gravity pushed long hair out at the collar every substep and the projection pumped it up into
              // the hood (e2e-01 hood, 400 guides: strands crumpled inside it, tips moving 58 mm a frame 3–13 frames
              // after the hood was up)
              alongNormal(local, 0, container, containMargin, bx, by, bz);
            }
            if (opening || collar) {
              // 1.3.0: a hood's face opening is open. A point behind its plane leaves through the opening where that is
              // nearer than the wall: to the nearest point just in front of the plane at its segment length from the
              // point before it (none when the plane is farther than that). The radial projection alone moved a point
              // just behind the plane at the rim onto the wall, a millimetre into the hood, and a point just in front
              // of it not at all: strands at the rim flipped between the two every substep (an afro in a hood, head
              // pitched 15°, 400 guides: 1.9 mm per substep, which the frame rate does not show). 1.4.0
              // (`collarExit`): the same through the open bottom. A hood from the head surface falls straight down to
              // its collar, and long hair leaves it there: a point just above the collar plane outside the wall was
              // pulled up the wall, one just below it not at all, and strands at the collar flipped between the two
              // (long hair in the e2e-01 hood, 400 guides: up to 57 mm a frame after 120 frames)
              let best = Math.hypot(local[0] - bx, local[1] - by, local[2] - bz);
              for (const plane of [opening, collar]) {
                if (!plane) continue;
                const exit = rimExit(i, bx, by, bz, plane);
                // hair that stood in front of the opening while an item goes on goes back through it, however near the
                // wall is. Put on that wall instead, a tail in front of the hood went through it in one frame
                const drawn = plane === front[i % np];
                if (exit < 0 && drawn) towardsRim(i, plane, containMargin);
                if (exit >= 0 && (exit < best || drawn)) {
                  best = exit;
                  exitPoint[0] = rimPoint[0];
                  exitPoint[1] = rimPoint[1];
                  exitPoint[2] = rimPoint[2];
                  rimPlane = plane;
                }
              }
              if (rimPlane) {
                local[0] = exitPoint[0];
                local[1] = exitPoint[1];
                local[2] = exitPoint[2];
                rim = true;
              }
            }
            local[0] = bx + w * (local[0] - bx);
            local[1] = by + w * (local[1] - by);
            local[2] = bz + w * (local[2] - bz);
          }
        }
        for (const b of localBounds)
          if (near(b, local[0], local[1], local[2]) && projectInPlace(local, 0, b.collider, p.margin)) {
            moved = true;
            touched = b.collider;
          }
        if (moved) {
          hit = 1;
          P[o] = Fb.origin[0] + Fb.x[0] * local[0] + Fb.y[0] * local[1] + Fb.z[0] * local[2];
          P[o + 1] = Fb.origin[1] + Fb.x[1] * local[0] + Fb.y[1] * local[1] + Fb.z[1] * local[2];
          P[o + 2] = Fb.origin[2] + Fb.x[2] * local[0] + Fb.y[2] * local[1] + Fb.z[2] * local[2];
        }
        for (let c = 0; c < capBounds.length; c++) {
          const b = capBounds[c];
          if (!near(b, P[o], P[o + 1], P[o + 2])) continue;
          const bx = P[o],
            by = P[o + 1],
            bz = P[o + 2];
          if (!projectInPlace(P, i, b.collider, p.margin)) continue;
          hit = 2 + c;
          if (b.collider.kind === 'radial') alongNormal(P, i, b.collider, p.margin, bx, by, bz);
        }
        return hit;
      };

      /**
       * project(i) and the contact normal: the surface normal of the collider that moved the point last (the
       * projections of radial surfaces and ellipsoids run along the ray from their centre, not along the normal; the
       * opening's plane when the point left a hood through its face opening), else the push direction. Sets `normal`
       * (normal[3] = 0 when it is not defined) and `contact` (project's code of that collider). Returns whether the
       * point moved.
       */
      const collide = (i: number): boolean => {
        const o = 3 * i;
        const x0 = P[o],
          y0 = P[o + 1],
          z0 = P[o + 2];
        const hit = project(i);
        if (!hit) return false;
        contact = hit;
        let nx: number, ny: number, nz: number;
        if (hit === 1) {
          const nl = rim && touched === container ? rimPlane!.n : surfaceNormal(touched!, local);
          if (nl) {
            nx = Fb.x[0] * nl[0] + Fb.y[0] * nl[1] + Fb.z[0] * nl[2];
            ny = Fb.x[1] * nl[0] + Fb.y[1] * nl[1] + Fb.z[1] * nl[2];
            nz = Fb.x[2] * nl[0] + Fb.y[2] * nl[1] + Fb.z[2] * nl[2];
          } else {
            nx = P[o] - x0;
            ny = P[o + 1] - y0;
            nz = P[o + 2] - z0;
          }
        } else {
          const c = caps[hit - 2];
          const s = c.kind === 'radial' ? surfaceNormal(c, [P[o], P[o + 1], P[o + 2]]) : null;
          const q = c.kind === 'capsule' ? closestOnSegment(c.a, c.b, [P[o], P[o + 1], P[o + 2]]) : c.center;
          nx = s ? s[0] : P[o] - q[0];
          ny = s ? s[1] : P[o + 1] - q[1];
          nz = s ? s[2] : P[o + 2] - q[2];
        }
        const nl = Math.hypot(nx, ny, nz);
        if (!(nl > 1e-12)) {
          normal[3] = 0;
          return true;
        }
        normal[0] = nx / nl;
        normal[1] = ny / nl;
        normal[2] = nz / nl;
        normal[3] = 1;
        return true;
      };

      /**
       * Point i put back at distance L from point i − 1 inside the tangent plane of its contact (plane through the point,
       * normal `normal`): the nearest such point, or the point of the sphere nearest the plane when the plane is farther
       * than L. On a convex solid the plane lies outside it. A strand meeting the plane head-on slides in its rest
       * direction (carried by the head frame), or in a fixed perpendicular when that is head-on too.
       */
      const restoreInPlane = (i: number, L: number): void => {
        const o = 3 * i,
          j = o - 3;
        const nx = normal[0],
          ny = normal[1],
          nz = normal[2];
        const h = (P[j] - P[o]) * nx + (P[j + 1] - P[o + 1]) * ny + (P[j + 2] - P[o + 2]) * nz;
        if (Math.abs(h) >= L) {
          const sgn = h > 0 ? 1 : -1;
          P[o] = P[j] - sgn * L * nx;
          P[o + 1] = P[j + 1] - sgn * L * ny;
          P[o + 2] = P[j + 2] - sgn * L * nz;
          return;
        }
        // foot of point i − 1 on the plane, and the in-plane direction towards point i
        const fx = P[j] - h * nx,
          fy = P[j + 1] - h * ny,
          fz = P[j + 2] - h * nz;
        let ux = P[o] - fx,
          uy = P[o + 1] - fy,
          uz = P[o + 2] - fz;
        let ul = Math.hypot(ux, uy, uz);
        if (!(ul > 1e-9)) {
          // head-on: the rest direction of the segment in the world, in the plane
          const a = restLocal[o] - restLocal[j],
            b = restLocal[o + 1] - restLocal[j + 1],
            c = restLocal[o + 2] - restLocal[j + 2];
          ux = Fb.x[0] * a + Fb.y[0] * b + Fb.z[0] * c;
          uy = Fb.x[1] * a + Fb.y[1] * b + Fb.z[1] * c;
          uz = Fb.x[2] * a + Fb.y[2] * b + Fb.z[2] * c;
          const un = ux * nx + uy * ny + uz * nz;
          ux -= un * nx;
          uy -= un * ny;
          uz -= un * nz;
          ul = Math.hypot(ux, uy, uz);
          if (!(ul > 1e-9)) {
            // n × x̂, or n × ŷ when n is along x
            if (Math.abs(nx) < 0.9) {
              ux = 0;
              uy = nz;
              uz = -ny;
            } else {
              ux = -nz;
              uy = 0;
              uz = nx;
            }
            ul = Math.hypot(ux, uy, uz);
          }
        }
        const r = Math.sqrt(L * L - h * h) / ul;
        P[o] = fx + ux * r;
        P[o + 1] = fy + uy * r;
        P[o + 2] = fz + uz * r;
      };

      /**
       * The length/collider alternation of point i after a collider pushed it (`hit`): the length restored inside the
       * tangent plane of the contact, then the colliders again, at most `alternations` times, the colliders last; then
       * into the groove (`grooves` 'solve'; `far`: to its far end too). Returns whether the point is at its segment length
       * (GROOVE.tolerance).
       */
      const wayOut = (i: number, L: number, hit: boolean, far: boolean): boolean => {
        for (let a = 0; hit && a < p.alternations; a++) {
          if (normal[3]) restoreInPlane(i, L);
          hit = collide(i);
        }
        if (!hit || p.grooves !== 'solve' || lengthOff(i, L) <= GROOVE.tolerance * L) return true;
        intoGroove(i, L, far);
        return lengthOff(i, L) <= GROOVE.tolerance * L;
      };

      /**
       * wayOut of point i from where a collider pushed it (`hit`). Where there is none the walls close in front of the
       * point, and it stays where it was before the substep (carried by the head), at its segment length. Where that is no
       * way out either (the point before it went elsewhere) and the point is far off its length (GROOVE.astray), it starts
       * from the direction the segment has in the groom (carried by the head), then from WAYS, the nearest to that direction
       * first, until one keeps the length. Where none does, the place with the smallest length error is kept.
       */
      const alternate = (i: number, L: number, hit: boolean): void => {
        if (wayOut(i, L, hit, false)) return;
        const o = 3 * i,
          r = 3 * (i % np);
        let off = lengthOff(i, L);
        let best: V3 = [P[o], P[o + 1], P[o + 2]];
        const startFrom = (dx: number, dy: number, dz: number, far: boolean): boolean => {
          const l = Math.hypot(dx, dy, dz);
          if (!(l > 1e-12)) return false;
          P[o] = P[o - 3] + (dx * L) / l;
          P[o + 1] = P[o - 2] + (dy * L) / l;
          P[o + 2] = P[o - 1] + (dz * L) / l;
          const out = wayOut(i, L, collide(i), far);
          const miss = lengthOff(i, L);
          if (out || miss < off) {
            off = miss;
            best = [P[o], P[o + 1], P[o + 2]];
          }
          return out;
        };
        if (startFrom(rigid[r] - P[o - 3], rigid[r + 1] - P[o - 2], rigid[r + 2] - P[o - 1], false)) return;
        // (no longer once the strand is brought to rest: a lock crumpled in the mouth of a hood came free at once)
        if (off > GROOVE.astray * L && slowed === 1) {
          const g: V3 = [restLocal[o] - restLocal[o - 3], restLocal[o + 1] - restLocal[o - 2], restLocal[o + 2] - restLocal[o - 1]];
          const along = (d: V3): number => d[0] * g[0] + d[1] * g[1] + d[2] * g[2];
          for (const [a, b, c] of [g, ...[...WAYS].sort((u, v) => along(v) - along(u))])
            if (startFrom(Fb.x[0] * a + Fb.y[0] * b + Fb.z[0] * c, Fb.x[1] * a + Fb.y[1] * b + Fb.z[1] * c, Fb.x[2] * a + Fb.y[2] * b + Fb.z[2] * c, true)) return;
        }
        P[o] = best[0];
        P[o + 1] = best[1];
        P[o + 2] = best[2];
      };

      /** How far point i is from its segment length L off point i − 1 (m). */
      const lengthOff = (i: number, L: number): number => {
        const o = 3 * i;
        return Math.abs(Math.hypot(P[o] - P[o - 3], P[o + 1] - P[o - 2], P[o + 2] - P[o - 1]) - L);
      };

      /** The largest share of its length by which a segment of the strand from point `base` on is off it. */
      const farthestOff = (base: number, segBase: number): number => {
        let off = 0;
        for (let k = 1; k < np; k++) off = Math.max(off, lengthOff(base + k, segment[segBase + k - 1]) / segment[segBase + k - 1]);
        return off;
      };

      /**
       * The way out of the container (its face opening or its open bottom) that is nearer than its wall for a point at l
       * (head frame) on, or within GROOVE.reach before, that way's plane, as `project` decides it; null when the wall is.
       */
      const openWay = (i: number, l: V3): { n: V3; offset: number } | null => {
        for (const plane of [opening, collar]) {
          if (!plane) continue;
          const [nx, ny, nz] = plane.n;
          const beyond = nx * l[0] + ny * l[1] + nz * l[2] - plane.offset;
          if (!(beyond <= GROOVE.reach)) continue;
          // where the point would be just inside the container
          const back = Math.max(0, beyond + RIM_INSIDE);
          const b: V3 = [l[0] - back * nx, l[1] - back * ny, l[2] - back * nz];
          const q = projectOut(b, container!, p.margin - slackOf[i % np]);
          const toWall = Math.hypot(q[0] - b[0], q[1] - b[1], q[2] - b[2]);
          const exit = rimExit(i, b[0], b[1], b[2], plane);
          if (toWall > 0 && exit >= 0 && (exit < toWall || plane === front[i % np])) return plane;
        }
        return null;
      };

      /** The tangent planes (world: unit normal, offset) of the colliders point i is in or within GROOVE.reach of. Where a
       * way out of the container is nearer than its wall, the plane of that way: it is what holds the point there. */
      const planesAt = (i: number): { n: V3; offset: number }[] => {
        const o = 3 * i;
        const planes: { n: V3; offset: number }[] = [];
        const l = [...worldToLocal([P[o], P[o + 1], P[o + 2]], Fb)] as V3;
        const inHead: [HairCollider, number][] = localBounds.map((b) => [b.collider, p.margin]);
        if (container && w > 0) inHead.push([container, p.margin - slackOf[i % np]]);
        for (const [c, margin] of inHead) {
          const way = c === container && w >= 1 ? openWay(i, l) : null;
          if (way) {
            const [a, b, d] = way.n;
            const nw: V3 = [Fb.x[0] * a + Fb.y[0] * b + Fb.z[0] * d, Fb.x[1] * a + Fb.y[1] * b + Fb.z[1] * d, Fb.x[2] * a + Fb.y[2] * b + Fb.z[2] * d];
            planes.push({ n: nw, offset: way.offset + RIM_STEP + nw[0] * Fb.origin[0] + nw[1] * Fb.origin[1] + nw[2] * Fb.origin[2] });
            continue;
          }
          const q = projectOut(l, c, margin + GROOVE.reach);
          if (q[0] === l[0] && q[1] === l[1] && q[2] === l[2]) continue;
          const n = surfaceNormal(c, q);
          if (!n) continue;
          const x = Fb.origin[0] + Fb.x[0] * q[0] + Fb.y[0] * q[1] + Fb.z[0] * q[2],
            y = Fb.origin[1] + Fb.x[1] * q[0] + Fb.y[1] * q[1] + Fb.z[1] * q[2],
            z = Fb.origin[2] + Fb.x[2] * q[0] + Fb.y[2] * q[1] + Fb.z[2] * q[2];
          const nw: V3 = [Fb.x[0] * n[0] + Fb.y[0] * n[1] + Fb.z[0] * n[2], Fb.x[1] * n[0] + Fb.y[1] * n[1] + Fb.z[1] * n[2], Fb.x[2] * n[0] + Fb.y[2] * n[1] + Fb.z[2] * n[2]];
          // the wall is GROOVE.reach behind the surface the point was projected to (the normal points out of a container)
          planes.push({ n: nw, offset: nw[0] * x + nw[1] * y + nw[2] * z + (c === container ? 1 : -1) * GROOVE.reach });
        }
        for (const c of caps) {
          if (c.kind === 'radial') {
            const x: V3 = [P[o], P[o + 1], P[o + 2]];
            const q = projectOut(x, c, p.margin + GROOVE.reach);
            const n = q[0] === x[0] && q[1] === x[1] && q[2] === x[2] ? null : surfaceNormal(c, q);
            if (n) planes.push({ n, offset: n[0] * q[0] + n[1] * q[1] + n[2] * q[2] - GROOVE.reach });
            continue;
          }
          const q = closestOnSegment(c.a, c.b, [P[o], P[o + 1], P[o + 2]]);
          const d: V3 = [P[o] - q[0], P[o + 1] - q[1], P[o + 2] - q[2]];
          const r = Math.hypot(d[0], d[1], d[2]);
          if (!(r > 1e-12) || r > c.radius + p.margin + GROOVE.reach) continue;
          const n: V3 = [d[0] / r, d[1] / r, d[2] / r];
          planes.push({ n, offset: n[0] * q[0] + n[1] * q[1] + n[2] * q[2] + c.radius + p.margin });
        }
        return planes;
      };

      /**
       * Point i in the groove between two colliders (the neck and a shoulder), where the alternation runs from one
       * tangent plane to the other and stops short: at length L from point i − 1 on the line where two of the tangent
       * planes meet (the end nearer to the point, with `far` also the other one; the point of the sphere nearest the line
       * when that is farther than L), then through the colliders, whose planes there give the next line, at most
       * GROOVE.rounds times. Of the places that keep the length (GROOVE.tolerance) the one nearest to where the
       * alternation left the point is taken. Where none keeps it, the one with the smallest length error, the
       * alternation's own among them.
       */
      const intoGroove = (i: number, L: number, far: boolean): void => {
        const o = 3 * i;
        let best: V3 = [P[o], P[o + 1], P[o + 2]];
        let off = lengthOff(i, L);
        const start = best;
        const a: V3 = [P[o - 3], P[o - 2], P[o - 1]];
        for (let round = 0; round < GROOVE.rounds && off > GROOVE.tolerance * L; round++) {
          const planes = planesAt(i);
          const from: V3 = [P[o], P[o + 1], P[o + 2]];
          let next: V3 | null = null;
          let nextOff = Infinity;
          let nextWay = Infinity;
          for (let u = 0; u < planes.length; u++)
            for (let v = u + 1; v < planes.length; v++) {
              const { n: m, offset: om } = planes[u],
                { n, offset: on } = planes[v];
              const c = m[0] * n[0] + m[1] * n[1] + m[2] * n[2];
              const det = 1 - c * c;
              if (det < 1e-6) continue;
              const hm = om - (m[0] * a[0] + m[1] * a[1] + m[2] * a[2]),
                hn = on - (n[0] * a[0] + n[1] * a[1] + n[2] * a[2]);
              const x = (hm - c * hn) / det,
                y = (hn - c * hm) / det;
              // from point i − 1 to the nearest point of the line, and along the line from there
              const e: V3 = [x * m[0] + y * n[0], x * m[1] + y * n[1], x * m[2] + y * n[2]];
              const el = Math.hypot(e[0], e[1], e[2]);
              const t: V3 = [m[1] * n[2] - m[2] * n[1], m[2] * n[0] - m[0] * n[2], m[0] * n[1] - m[1] * n[0]];
              const tl = Math.hypot(t[0], t[1], t[2]);
              const ends: V3[] = [];
              if (el >= L) ends.push([a[0] + (e[0] * L) / el, a[1] + (e[1] * L) / el, a[2] + (e[2] * L) / el]);
              else {
                const r = Math.sqrt(L * L - el * el) / tl;
                const near = (from[0] - a[0]) * t[0] + (from[1] - a[1]) * t[1] + (from[2] - a[2]) * t[2] >= 0 ? 1 : -1;
                for (const side of far ? [near, -near] : [near]) ends.push([a[0] + e[0] + side * r * t[0], a[1] + e[1] + side * r * t[1], a[2] + e[2] + side * r * t[2]]);
              }
              for (const q of ends) {
                P[o] = q[0];
                P[o + 1] = q[1];
                P[o + 2] = q[2];
                collide(i);
                const miss = lengthOff(i, L);
                const way = Math.hypot(P[o] - start[0], P[o + 1] - start[1], P[o + 2] - start[2]);
                const good = miss <= GROOVE.tolerance * L;
                if (good && nextOff <= GROOVE.tolerance * L ? way < nextWay : miss < nextOff) {
                  nextOff = miss;
                  nextWay = way;
                  next = [P[o], P[o + 1], P[o + 2]];
                }
              }
            }
          if (!next) break;
          P[o] = next[0];
          P[o + 1] = next[1];
          P[o + 2] = next[2];
          if (nextOff < off) {
            off = nextOff;
            best = next;
          }
        }
        P[o] = best[0];
        P[o + 1] = best[1];
        P[o + 2] = best[2];
      };

      /** Where body collider c has carried a point (world, at the start of the substep) by the end of it. */
      const carriedBy = (c: number, x: number, y: number, z: number): ArrayLike<number> => {
        const [now, was] = [caps[c], capsBefore[c] ?? caps[c]];
        return now.kind === 'radial' || was.kind === 'radial'
          ? localToWorld(worldToLocal([x, y, z], frameOf(was as RadialSurface)), frameOf(now as RadialSurface))
          : capsulePointBefore(was, now, x, y, z);
      };

      /**
       * Contact friction (`friction`, 1.3.0; module comment 6): where the surface that pushed point i last carried its
       * position at the start of the substep (the head frame's rigid motion for the head surface, the head-frame solids
       * and the container; the body collider's own motion for the body) is put back at the segment length and through
       * the colliders; when the point's solved position is within friction × depth of it, the point stays there
       * (sticks), else it moves from there towards the solved position by all but friction × depth, and the length and
       * the colliders are restored again. Pure: it reads the state (Q) and the colliders only.
       */
      const friction = (i: number, L: number, depth: number): void => {
        const o = 3 * i;
        if (p.frictionContact === 'first') {
          // 1.5.0: the contact whose first projection gave the budget carries the point and gives its plane
          contact = firstContact;
          normal[0] = firstNormal[0];
          normal[1] = firstNormal[1];
          normal[2] = firstNormal[2];
          normal[3] = firstNormal[3];
        }
        if (!contact || !normal[3]) return;
        const xx = P[o],
          xy = P[o + 1],
          xz = P[o + 2];
        if (contact === 1) {
          // head frame: Fb(Fa⁻¹ Q)
          const lx = Q[o] - Fa.origin[0],
            ly = Q[o + 1] - Fa.origin[1],
            lz = Q[o + 2] - Fa.origin[2];
          const bx = lx * Fa.x[0] + ly * Fa.x[1] + lz * Fa.x[2],
            by = lx * Fa.y[0] + ly * Fa.y[1] + lz * Fa.y[2],
            bz = lx * Fa.z[0] + ly * Fa.z[1] + lz * Fa.z[2];
          P[o] = Fb.origin[0] + Fb.x[0] * bx + Fb.y[0] * by + Fb.z[0] * bz;
          P[o + 1] = Fb.origin[1] + Fb.x[1] * bx + Fb.y[1] * by + Fb.z[1] * bz;
          P[o + 2] = Fb.origin[2] + Fb.x[2] * bx + Fb.y[2] * by + Fb.z[2] * bz;
        } else {
          const q = carriedBy(contact - 2, Q[o], Q[o + 1], Q[o + 2]);
          P[o] = q[0];
          P[o + 1] = q[1];
          P[o + 2] = q[2];
        }
        restoreInPlane(i, L);
        alternate(i, L, collide(i));
        const dx = xx - P[o],
          dy = xy - P[o + 1],
          dz = xz - P[o + 2];
        const dist = Math.hypot(dx, dy, dz);
        const budget = mu * depth;
        if (dist <= budget) return;
        const q = 1 - budget / dist;
        P[o] += q * dx;
        P[o + 1] += q * dy;
        P[o + 2] += q * dz;
        // the point between the two is nearer point i − 1 than L: restore it in the plane of the last contact
        restoreInPlane(i, L);
        alternate(i, L, collide(i));
      };

      for (let s = 0; s < count; s++) {
        if (held?.[s]) continue;
        const base = s * np;
        const segBase = s * (np - 1);
        // the strand before this substep (below: 7.)
        const before = slowed < 1 || limit !== null ? { P: P.slice(3 * base, 3 * (base + np)), off: slowed < 1 ? farthestOff(base, segBase) : 0 } : null;
        // 1. root pinned
        {
          const o = 3 * base;
          const a = restLocal[o],
            b = restLocal[o + 1],
            c = restLocal[o + 2];
          P[o] = Fb.origin[0] + Fb.x[0] * a + Fb.y[0] * b + Fb.z[0] * c;
          P[o + 1] = Fb.origin[1] + Fb.x[1] * a + Fb.y[1] * b + Fb.z[1] * c;
          P[o + 2] = Fb.origin[2] + Fb.x[2] * a + Fb.y[2] * b + Fb.z[2] * c;
          Q[o] = P[o];
          Q[o + 1] = P[o + 1];
          Q[o + 2] = P[o + 2];
          capBounds = upToRoot(bodyBounds, p.margin, [P[o], P[o + 1], P[o + 2]]);
          caps = capBounds === bodyBounds ? bodyNow : capBounds.map((q) => q.collider as BodyCollider);
        }
        let windK = 0;
        if (windOn) {
          const n =
            (Math.sin(2 * Math.PI * wind.f[0] * t + wind.phi[0] + wind.psi[s]) +
              Math.sin(2 * Math.PI * wind.f[1] * t + wind.phi[1] + 1.7 * wind.psi[s]) +
              Math.sin(2 * Math.PI * wind.f[2] * t + wind.phi[2])) /
            3;
          windK = p.wind!.acceleration * (1 + p.wind!.gust * n);
        }
        // how far the points' rest targets (carried by the head frame) lie inside the body: their rest pull is left out
        // in that measure (bendingInBody 'skip', IN_BODY) and, with gravityInBody 'full' (1.7.0), they get the whole of
        // gravity as far as the rest target is inside the body in the frame's own pose too
        if (skipInBody)
          for (let k = 1; k < np; k++) {
            const o = 3 * (base + k);
            const ax = restLocal[o],
              ay = restLocal[o + 1],
              az = restLocal[o + 2];
            const tx = Fb.origin[0] + Fb.x[0] * ax + Fb.y[0] * ay + Fb.z[0] * az,
              ty = Fb.origin[1] + Fb.x[1] * ax + Fb.y[1] * ay + Fb.z[1] * az,
              tz = Fb.origin[2] + Fb.x[2] * ax + Fb.y[2] * ay + Fb.z[2] * az;
            leftOut[k] = smoothstep(depthInBody(capBounds, p.margin, tx, ty, tz) / IN_BODY.depth);
            unheld[k] = 0;
            if (leftOut[k] > 0 && fullGravityInBody && stiffAt[base + k] > 0) {
              const H = poseHead;
              const hx = H.origin[0] + H.x[0] * ax + H.y[0] * ay + H.z[0] * az,
                hy = H.origin[1] + H.x[1] * ax + H.y[1] * ay + H.z[1] * az,
                hz = H.origin[2] + H.x[2] * ax + H.y[2] * ay + H.z[2] * az;
              unheld[k] = Math.min(leftOut[k], smoothstep(depthInBody(poseBounds, p.margin, hx, hy, hz) / IN_BODY.depth));
            }
          }
        // 2. Verlet with damping of the velocity relative to the head's rigid motion over this substep
        for (let k = 1; k < np; k++) {
          const o = 3 * (base + k);
          const x = P[o],
            y = P[o + 1],
            z = P[o + 2];
          // rigid displacement of the point: Fb(Fa⁻¹(x)) − x
          const lx = x - Fa.origin[0],
            ly = y - Fa.origin[1],
            lz = z - Fa.origin[2];
          const ax = lx * Fa.x[0] + ly * Fa.x[1] + lz * Fa.x[2],
            ay = lx * Fa.y[0] + ly * Fa.y[1] + lz * Fa.y[2],
            az = lx * Fa.z[0] + ly * Fa.z[1] + lz * Fa.z[2];
          const rx = Fb.origin[0] + Fb.x[0] * ax + Fb.y[0] * ay + Fb.z[0] * az - x,
            ry = Fb.origin[1] + Fb.x[1] * ax + Fb.y[1] * ay + Fb.z[1] * az - y,
            rz = Fb.origin[2] + Fb.x[2] * ax + Fb.y[2] * ay + Fb.z[2] * az - z;
          rigid[3 * k] = x + rx;
          rigid[3 * k + 1] = y + ry;
          rigid[3 * k + 2] = z + rz;
          // the share of the velocity relative to the head that is kept: the groom's damping, and the drag of the air
          // (fallSpeed, 1.8.0; quadratic: v / (1 + |v| dt g / fallSpeed²))
          // (none while the hair is let go: the walls that balanced the velocity ftlVelocity keeps at rest are leaving)
          const kept = freeing ? 0 : (slowed * (1 - damp)) / (1 + dragAt * Math.hypot(x - Q[o] - rx, y - Q[o + 1] - ry, z - Q[o + 2] - rz));
          const vx = rx + (x - Q[o] - rx) * kept,
            vy = ry + (y - Q[o + 1] - ry) * kept,
            vz = rz + (z - Q[o + 2] - rz) * kept;
          const u = k / (np - 1);
          // gravity relative to the rest, or the whole of it where the rest pull is skipped (gravityInBody 'full'): the
          // rest pull stands in for what holds the groom up against the gravity it hangs under, and it is not there
          const full = unheld[k];
          // … in the measure the rest pull acts (`pace`), or the hair would sag while it is let go
          const c = stiffAt[base + k];
          const rel = (1 - full) * (c > pace ? pace / c : 1);
          Q[o] = x;
          Q[o + 1] = y;
          Q[o + 2] = z;
          P[o] = x + vx + (rel * gx + (windOn ? wind.dir[0] * windK * u : 0)) * slowed * dt * dt;
          P[o + 1] = y + vy + (rel * gy + (windOn ? wind.dir[1] * windK * u : 0)) * slowed * dt * dt;
          P[o + 2] = z + vz + (rel * gz - full * g + (windOn ? wind.dir[2] * windK * u : 0)) * slowed * dt * dt;
        }
        takeIn(base, segBase);
        // 3. bending towards the rest shape carried by the head frame
        for (let k = 1; k < np; k++) {
          // 1.5.0: no pull towards a rest target inside the body (unreachable while the body is there; IN_BODY)
          const stiff = Math.min(stiffAt[base + k], pace) * (1 - leftOut[k]);
          if (stiff <= 0) continue;
          const o = 3 * (base + k);
          const ax = restLocal[o],
            ay = restLocal[o + 1],
            az = restLocal[o + 2];
          const tx = Fb.origin[0] + Fb.x[0] * ax + Fb.y[0] * ay + Fb.z[0] * az,
            ty = Fb.origin[1] + Fb.x[1] * ax + Fb.y[1] * ay + Fb.z[1] * az,
            tz = Fb.origin[2] + Fb.x[2] * ax + Fb.y[2] * ay + Fb.z[2] * az;
          let c = stiff;
          if (p.pullSpeed !== null) {
            // the point's way in this substep relative to the head (m) and the way to the rest (d): the largest share c of the
            // pull with |m + c d| at most pullSpeed (or |m|, where the point is faster than that without it)
            const dx = tx - P[o],
              dy = ty - P[o + 1],
              dz = tz - P[o + 2];
            const mx = P[o] - rigid[3 * k],
              my = P[o + 1] - rigid[3 * k + 1],
              mz = P[o + 2] - rigid[3 * k + 2];
            const dd = dx * dx + dy * dy + dz * dz,
              md = mx * dx + my * dy + mz * dz;
            const room = Math.max(0, (p.pullSpeed * dt) ** 2 - (mx * mx + my * my + mz * mz));
            if (dd > 0) c = Math.min(c, Math.max(0, Math.sqrt(md * md + dd * room) - md) / dd);
          }
          c *= slowed;
          P[o] += c * (tx - P[o]);
          P[o + 1] += c * (ty - P[o + 1]);
          P[o + 2] += c * (tz - P[o + 2]);
        }
        // 4.–6. lengths and colliders, `iterations` passes; friction (interleaved order) in the first pass only (once
        // per substep)
        for (let it = 0; it < p.iterations; it++) {
          const fr = it === 0;
          if (!interleaved) {
            // 1.2.0: every length of the strand, then every point through the colliders (a collider push after the
            // length pass is not corrected: up to 15 % segment error in the walk)
            followTheLeader(P, base, np, segment, segBase);
            for (let k = 1; k < np; k++) collide(base + k);
            continue;
          }
          // 1.3.0: per point, root to tip: its segment length from the (final) point before it, then the colliders;
          // where a collider pushed the point, the length is restored again inside the contact's tangent plane (the
          // point slides over the surface to the right distance; a radial restore would pull it straight back in, and
          // alternating the two stalls where the strand meets the surface head-on: 15 % segment error in the walk), and
          // the colliders run again, at most `alternations` times; the colliders last
          for (let k = 1; k < np; k++) {
            const i = 3 * (base + k),
              j = i - 3;
            const L = segment[segBase + k - 1];
            {
              const dx = P[i] - P[j],
                dy = P[i + 1] - P[j + 1],
                dz = P[i + 2] - P[j + 2];
              const d = Math.hypot(dx, dy, dz);
              if (d > 1e-12) {
                const q = L / d;
                const nx = P[j] + dx * q,
                  ny = P[j + 1] + dy * q,
                  nz = P[j + 2] + dz * q;
                // dynamic follow-the-leader (1.5.0, `ftlVelocity`): the point before (not the root) takes back a share of
                // this correction as velocity, once per substep
                if (fr && ftl > 0 && k > 1) {
                  handed[j] = ftl * (nx - P[i]);
                  handed[j + 1] = ftl * (ny - P[i + 1]);
                  handed[j + 2] = ftl * (nz - P[i + 2]);
                  Q[j] += handed[j];
                  Q[j + 1] += handed[j + 1];
                  Q[j + 2] += handed[j + 2];
                }
                P[i] = nx;
                P[i + 1] = ny;
                P[i + 2] = nz;
              }
            }
            const x0 = P[i],
              y0 = P[i + 1],
              z0 = P[i + 2];
            let hit = collide(base + k);
            // depth of the contact: how far the first projection pushed the point ('push', 1.7.0), or that push along the
            // normal at the solved position ('normal', ≤ 1.6.0; a fraction of the push where the projection turned a corner)
            const ox = P[i] - x0,
              oy = P[i + 1] - y0,
              oz = P[i + 2] - z0;
            const depth = hit && normal[3] ? (pushDepth ? Math.hypot(ox, oy, oz) : Math.abs(ox * normal[0] + oy * normal[1] + oz * normal[2])) : 0;
            if (hit) {
              firstContact = contact;
              firstNormal[0] = normal[0];
              firstNormal[1] = normal[1];
              firstNormal[2] = normal[2];
              firstNormal[3] = normal[3];
            }
            alternate(base + k, L, hit);
            if (fr && depth > 0 && mu > 0) friction(base + k, L, depth);
          }
        }
        // 7. a strand that is being brought to rest (REST.slows) and finds no way on at its lengths stays where it was
        // before the substep, carried by the head
        if (before) {
          const off = slowed < 1 ? farthestOff(base, segBase) : 0;
          if (off > GROOVE.astray && off > before.off) {
            P.set(rigid.subarray(3, 3 * np), 3 * base + 3);
            Q.set(before.P.subarray(3), 3 * base + 3);
            handed.fill(0, 3 * base, 3 * (base + np));
          }
          // … and what the contacts and the lengths move goes, relative to the head, no faster than hair falls (`limit`, and what
          // the body does there), and no faster than SLOWED_SPEED at the end of it, the faster the more of its own pace the hair
          // has: the strand goes the first part of the way, each segment turned that part of its way, at its length and out of
          // what stands in between where that length has a way out (a head thrown round by 90° in one frame left hair 14 mm
          // inside the neck), and the rest of it in the substeps that follow
          const room = new Float64Array(np);
          let part = 1;
          for (let k = 1; k < np; k++) {
            const i = 3 * k,
              o = 3 * (base + k);
            const way = Math.hypot(P[o] - rigid[i], P[o + 1] - rigid[i + 1], P[o + 2] - rigid[i + 2]);
            room[k] = limit === null ? Infinity : limit * dt;
            if (way > room[k]) {
              let body = 0;
              for (let c = 0; c < caps.length; c++) {
                if (!near(capBounds[c], P[o], P[o + 1], P[o + 2])) continue;
                const q = carriedBy(c, before.P[i], before.P[i + 1], before.P[i + 2]);
                body = Math.max(body, Math.hypot(q[0] - rigid[i], q[1] - rigid[i + 1], q[2] - rigid[i + 2]));
              }
              room[k] += body;
            }
            if (slowed < 1) room[k] = Math.min(room[k], (SLOWED_SPEED * dt) / (1 - slowed));
            if (way > room[k]) part = Math.min(part, room[k] / way);
          }
          if (part < 1) {
            const goal = P.slice(3 * base, 3 * (base + np));
            rigid.set(goal.subarray(0, 3));
            // a segment that turns at its length takes a point a little farther than its part of the way: once more with less
            for (let over = Infinity, tries = 0; over > 1.001 && tries < 8; tries++) {
              over = 1;
              for (let k = 1; k < np; k++) {
                const i = 3 * k,
                  o = 3 * (base + k);
                const L = segment[segBase + k - 1];
                const d = [0, 1, 2].map((j) => rigid[i + j] - rigid[i - 3 + j] + part * (goal[i + j] - goal[i - 3 + j] - rigid[i + j] + rigid[i - 3 + j]));
                const l = Math.hypot(d[0], d[1], d[2]);
                for (let j = 0; j < 3; j++) P[o + j] = l > 1e-12 ? P[o - 3 + j] + (L / l) * d[j] : rigid[i + j];
                if (slowed === 1) {
                  const at: V3 = [P[o], P[o + 1], P[o + 2]];
                  const hit = collide(base + k);
                  if (hit && wayOut(base + k, L, hit, false)) continue;
                  P.set(at, o);
                }
                over = Math.max(over, Math.hypot(P[o] - rigid[i], P[o + 1] - rigid[i + 1], P[o + 2] - rigid[i + 2]) / room[k]);
              }
              part /= over;
            }
          }
        }
      }
      const keep = easing || letting ? 0 : calming ? smoothstep((since - p.containFrames + alpha) / p.containFrames) : 1;
      if (keep < 1) {
        // quasi-static donning: the velocity relative to the head into the next substep scaled by `keep` (0: Q = Fa(Fb⁻¹ P)).
        // While an item is on, what dynamic follow-the-leader handed back stays whole: a point at rest has it too, so
        // scaled along it would move the rest itself (long hair in a hood: up to 0.13 mm a frame while `keep` grew to 1)
        const share = eqp.activeKey ? 1 - keep : 0;
        for (let i = 0; i < P.length; i += 3) {
          if ((i / 3) % np === 0) continue;
          const lx = P[i] - Fb.origin[0],
            ly = P[i + 1] - Fb.origin[1],
            lz = P[i + 2] - Fb.origin[2];
          const ax = lx * Fb.x[0] + ly * Fb.x[1] + lz * Fb.x[2],
            ay = lx * Fb.y[0] + ly * Fb.y[1] + lz * Fb.y[2],
            az = lx * Fb.z[0] + ly * Fb.z[1] + lz * Fb.z[2];
          const qx = Fa.origin[0] + Fa.x[0] * ax + Fa.y[0] * ay + Fa.z[0] * az,
            qy = Fa.origin[1] + Fa.x[1] * ax + Fa.y[1] * ay + Fa.z[1] * az,
            qz = Fa.origin[2] + Fa.x[2] * ax + Fa.y[2] * ay + Fa.z[2] * az;
          Q[i] = qx + keep * (Q[i] - qx) + share * handed[i];
          Q[i + 1] = qy + keep * (Q[i + 1] - qy) + share * handed[i + 1];
          Q[i + 2] = qz + keep * (Q[i + 2] - qz) + share * handed[i + 2];
        }
      }
      Fa = Fb;
      capsBefore = bodyNow;
    }
    return { P, Q, wall };
  };

  /** One frame more at P (head frame, or a still head's world): the frames in a row each strand has stayed within
   * REST.within of its anchor (the positions it was at when it last left that). */
  const countStill = (P: Float64Array, anchor: Float64Array, still: Uint8Array): void => {
    for (let s = 0; s < count; s++) {
      const from = 3 * s * np,
        to = from + 3 * np;
      let left = false;
      for (let i = from; i < to && !left; i += 3) left = Math.hypot(P[i] - anchor[i], P[i + 1] - anchor[i + 1], P[i + 2] - anchor[i + 2]) > REST.within;
      if (left) {
        anchor.set(P.subarray(from, to), from);
        still[s] = 0;
      } else if (still[s] < REST.frames) still[s]++;
    }
  };
  /** The strands at rest, `calm` seconds after what drives them last changed (REST). */
  const atRest = (still: Uint8Array, calm: number): Uint8Array => still.map((n) => (n >= REST.frames || calm >= REST.stands ? 1 : 0));
  /** The share of its own moves the hair still makes then. */
  const slowedAt = (calm: number): number => 1 - smoothstep((calm - REST.slows) / (REST.stands - REST.slows));

  // settled start: the frame-0 pose held (head and body still, the frame-0 equipment worn and hard, no wind) from the
  // groomed (contained) rest until no point moves more than settleTolerance in a frame, at most settleFrames frames.
  // With ftlVelocity > 0 (1.6.0) a point at rest keeps a velocity (P ≠ Q: its share of its child's length correction,
  // ftlSettle), so the move over the last substep is measured from the position at the start of that substep (with
  // ftlVelocity 0 that is Q, as before), and that velocity, scaled to the sequence's damping, is carried into the
  // initial state: the settled start is a fixed point of the sequence's own step
  const settle = (): SettleReport => {
    const start = startLocal();
    if (p.start === 'groomed' || p.settleFrames === 0)
      return { local: start, frames: 0, lastMovement: 0, converged: true, held: 0, velocity: new Float64Array(start.length), still: new Uint8Array(count), ftlShare: 0, damping: 0 };
    const i0 = inputs(0);
    const pose: HairFrameInputs = {
      head: i0.head,
      prevHead: i0.head,
      body: i0.body,
      prevBody: i0.body,
      equipment: { ...i0.equipment, sinceOn: i0.equipment.activeKey ? Infinity : 0, release: null, releaseKey: null, offKey: null, sinceOff: Infinity },
    };
    let P: Float64Array = localToWorld(start, i0.head);
    let Q: Float64Array = Float64Array.from(P);
    const lastStart = ftlSettle > 0 ? new Float64Array(P.length) : undefined;
    let n = 0,
      last = Infinity;
    const still = new Uint8Array(count);
    const anchor = Float64Array.from(P);
    let held: Uint8Array | undefined;
    while (n < p.settleFrames) {
      const prevP = P;
      const calm = (n - REST.settle) / fps;
      held = p.rest === 'hold' && calm >= 0 ? atRest(still, calm) : undefined;
      ({ P, Q } = advance(Float64Array.from(P), Float64Array.from(Q), 0, pose, true, lastStart, held, held ? slowedAt(calm) : 1));
      n++;
      const R = lastStart ?? Q;
      // the move over the frame and over its last substep (a cycle of two substeps does not move over a frame)
      last = 0;
      for (let i = 0; i < P.length; i += 3) {
        if (held?.[Math.floor(i / 3 / np)]) continue;
        const m = Math.max(Math.hypot(P[i] - prevP[i], P[i + 1] - prevP[i + 1], P[i + 2] - prevP[i + 2]), Math.hypot(P[i] - R[i], P[i + 1] - R[i + 1], P[i + 2] - R[i + 2]));
        // a non-finite state is not at rest: Math.max(NaN, x) is NaN and NaN > last is false, so before 1.5.0 a state
        // that became NaN reported converged
        if (!Number.isFinite(m)) throw new Error(`hair dynamics: the settled-start pre-roll of ${seq.sequenceId} produced a non-finite position (pre-roll frame ${n}, guide point ${i / 3})`);
        if (m > last) last = m;
      }
      if (last <= p.settleTolerance) break;
      countStill(P, anchor, still);
    }
    const converged = last <= p.settleTolerance;
    // the velocity kept at rest (P − Q per substep), at the sequence's damping, in the frame-0 head frame (a direction)
    const velocity = new Float64Array(P.length);
    if (ftlSettle > 0) {
      const F = i0.head;
      const scale = (1 - dPre) / (1 - dSub);
      for (let i = 0; i < P.length; i += 3) {
        const vx = (P[i] - Q[i]) * scale,
          vy = (P[i + 1] - Q[i + 1]) * scale,
          vz = (P[i + 2] - Q[i + 2]) * scale;
        velocity[i] = vx * F.x[0] + vy * F.x[1] + vz * F.x[2];
        velocity[i + 1] = vx * F.y[0] + vy * F.y[1] + vz * F.y[2];
        velocity[i + 2] = vx * F.z[0] + vy * F.z[1] + vz * F.z[2];
      }
    }
    return {
      local: worldToLocal(P, i0.head),
      frames: n,
      lastMovement: last,
      converged,
      held: held ? held.reduce((a, b) => a + b, 0) : 0,
      velocity,
      still: p.rest === 'creep' ? new Uint8Array(count) : converged ? new Uint8Array(count).fill(1) : atRest(still, 0),
      ftlShare: ftlSettle,
      damping: preRollDamping,
    };
  };
  // the pre-roll runs once per definition (it is pure); callers get copies
  let settled: SettleReport | null = null;
  const settledOnce = (): SettleReport => (settled ??= settle());
  const settleReport = (): SettleReport => {
    const r = settledOnce();
    return { ...r, local: Float64Array.from(r.local), velocity: Float64Array.from(r.velocity), still: Uint8Array.from(r.still) };
  };
  // the state before frame 0: the settled (or groomed) start at the virtual frame −1, moving with the head towards
  // frame 0 (no start-from-rest jolt), with the velocity dynamic follow-the-leader keeps at rest (ftlVelocity > 0)
  const initial = (): HairState => {
    const r = settledOnce();
    const m = moving(r.local, before, head[0]);
    const s: HairState = { ...m, anchor: Float64Array.from(r.local), still: r.still.map((q) => q * REST.frames), under: -1, wall: 0 };
    if (ftlSettle > 0) {
      const v = r.velocity;
      for (let i = 0; i < v.length; i += 3) {
        s.Q[i] -= before.x[0] * v[i] + before.y[0] * v[i + 1] + before.z[0] * v[i + 2];
        s.Q[i + 1] -= before.x[1] * v[i] + before.y[1] * v[i + 1] + before.z[1] * v[i + 2];
        s.Q[i + 2] -= before.x[2] * v[i] + before.y[2] * v[i + 1] + before.z[2] * v[i + 2];
      }
    }
    return s;
  };

  // what drives the hair in frame f, in the head frame: the apparent gravity (gravity less the acceleration of the head
  // frame over frames f − 2 … f) at the head's origin and REST.reach from it along each axis, and the body.
  // f = −1: the still pose of the settled start
  const loads = new Map<number, { g: number[]; body: BodyCollider[] }>();
  const loadAt = (f: number): { g: number[]; body: BodyCollider[] } => {
    let l = loads.get(f);
    if (l) return l;
    const F = head[Math.max(0, f)];
    const pts = [0, 0, 0, REST.reach, 0, 0, 0, REST.reach, 0, 0, 0, REST.reach];
    // frame 0 goes on with the motion into it (frameBefore), so it has no acceleration
    const acc = pts.map(() => 0);
    if (f > 0) {
      const [w2, w1, w0] = [f - 2, f - 1, f].map((q) => localToWorld(pts, q < 0 ? before : head[q]));
      for (let i = 0; i < acc.length; i++) acc[i] = (w0[i] - 2 * w1[i] + w2[i]) * fps * fps;
    }
    const load: number[] = [];
    for (let i = 0; i < pts.length; i += 3) {
      const v: V3 = [-acc[i], -acc[i + 1], -g - acc[i + 2]];
      load.push(v[0] * F.x[0] + v[1] * F.x[1] + v[2] * F.x[2], v[0] * F.y[0] + v[1] * F.y[1] + v[2] * F.y[2], v[0] * F.z[0] + v[1] * F.z[1] + v[2] * F.z[2]);
    }
    l = { g: load, body: (body?.[Math.max(0, f)] ?? noBody).map((c) => colliderToLocal(c, F)) };
    loads.set(f, l);
    return l;
  };
  /** How much what drives the hair in frame f differs from what it was in frame g: the largest change of the apparent
   * gravity (m/s²), and of the body relative to the head (m; without end where it is another body). */
  const changeSince = (g: number, f: number): { acceleration: number; contact: number } => {
    const a = loadAt(f),
      b = loadAt(g);
    let acceleration = 0,
      contact = 0;
    for (let i = 0; i < a.g.length; i += 3) acceleration = Math.max(acceleration, Math.hypot(a.g[i] - b.g[i], a.g[i + 1] - b.g[i + 1], a.g[i + 2] - b.g[i + 2]));
    // a surface: its centre, and the points REST.reach from there along its axes
    const ends = (c: BodyCollider): V3[] => {
      if (c.kind === 'capsule') return [c.a, c.b];
      const axes = Object.values(radialAxes(c)) as V3[];
      return [c.center, ...axes.map((v): V3 => [c.center[0] + REST.reach * v[0], c.center[1] + REST.reach * v[1], c.center[2] + REST.reach * v[2]])];
    };
    if (a.body.length !== b.body.length) return { acceleration, contact: Infinity };
    a.body.forEach((c, i) => {
      const d = b.body[i];
      if (c.kind !== d.kind || (c.kind === 'capsule' && c.radius !== (d as Capsule).radius)) contact = Infinity;
      else {
        const v = ends(d);
        ends(c).forEach((q, k) => (contact = Math.max(contact, Math.hypot(q[0] - v[k][0], q[1] - v[k][1], q[2] - v[k][2]))));
      }
    });
    return { acceleration, contact };
  };
  /** Whether wind drives the hair in frame f, or an item that goes on or off. */
  const stirred = (f: number): boolean => !!wind || Math.min(eq.frames[f].activeKey ? eq.frames[f].sinceOn : Infinity, eq.frames[f].sinceOff) < 2 * p.containFrames;
  /** Whether what drives the hair in frame f is what it was in frame `under` (REST), with no wind and no item going on or off. */
  const unchanged = (f: number, under: number): boolean => {
    if (stirred(f)) return false;
    const c = changeSince(under, f);
    return c.acceleration <= REST.acceleration && c.contact <= REST.contact;
  };
  const drives = new Map<number, number>();
  /** The pace that what drives the hair in frame f gives it (PACE). */
  const driveAt = (f: number): number => {
    let d = drives.get(f);
    if (d !== undefined) return d;
    d = stirred(f) ? 1 : 0;
    for (let g = Math.max(-1, f - Math.round(PACE.over * fps)); g < f && d < 1; g++) {
      const c = changeSince(g, f);
      d = Math.min(1, Math.max(d, c.acceleration / PACE.acceleration, c.contact / PACE.contact));
    }
    drives.set(f, d);
    return d;
  };
  /** The share of its own moves the hair makes in frame f (PACE): what the frames of the last REST.stands seconds gave it,
   * each for REST.slows seconds and then less. */
  const paceAt = (f: number): number => {
    let pace = 0;
    for (let g = f; g >= 0 && f - g < REST.stands * fps && pace < 1; g--) pace = Math.max(pace, driveAt(g) * slowedAt((f - g) / fps));
    return pace;
  };
  const beforeThat = frames > 1 ? frameBefore(before, head[0]) : before;
  /** The head frame at the end of frame f, and one substep before that. */
  const lastFrames = (f: number): [RigidFrame, RigidFrame] => {
    const to = f < 0 ? before : head[f];
    return [to, interpolateFrame(f < 0 ? beforeThat : f < 1 ? before : head[f - 1], to, (S - 1) / S)];
  };
  /**
   * The held strands carried with the head from frame f − 1 to f: they stay as they are in the head frame, and exactly
   * where they are while it stands still (each point is moved by the difference of its two places, so axes that are not
   * exactly orthonormal, as an export rounds them, add nothing from frame to frame).
   */
  const carry = (P: Float64Array, Q: Float64Array, f: number, held: Uint8Array): void => {
    const [F0, G0] = lastFrames(f - 1),
      [F1, G1] = lastFrames(f);
    const move = (X: Float64Array, from: RigidFrame, to: RigidFrame): void => {
      const l = worldToLocal(X, from);
      const x0 = localToWorld(l, from),
        x1 = localToWorld(l, to);
      for (let i = 0; i < X.length; i++) X[i] += x1[i] - x0[i];
    };
    for (let s = 0; s < count; s++) {
      if (!held[s]) continue;
      const part: [number, number] = [3 * s * np, 3 * (s + 1) * np];
      move(P.subarray(...part), F0, F1);
      move(Q.subarray(...part), G0, G1);
    }
  };
  const step = (state: Readonly<HairState>, frame: number, inp: HairFrameInputs): HairState => {
    // restart from the released item's contained rest, carried by the previous head frame, moving with the head
    if (inp.equipment.releaseKey && p.release === 'restart') {
      const r = moving(contained.get(inp.equipment.releaseKey)!, inp.prevHead, inp.head);
      const next = advance(r.P, r.Q, frame, inp, false);
      return { ...next, anchor: worldToLocal(next.P, inp.head), still: new Uint8Array(count), under: frame };
    }
    const quiet = p.rest === 'hold' && unchanged(frame, state.under);
    const held = quiet ? atRest(state.still, (frame - state.under) / fps) : undefined;
    const next = advance(Float64Array.from(state.P), Float64Array.from(state.Q), frame, inp, false, undefined, held, p.rest === 'hold' ? paceAt(frame) : 1, state.wall);
    if (held) carry(next.P, next.Q, frame, held);
    const local = worldToLocal(next.P, inp.head);
    if (!quiet) return { ...next, anchor: local, still: new Uint8Array(count), under: frame };
    const anchor = Float64Array.from(state.anchor),
      still = Uint8Array.from(state.still);
    countStill(local, anchor, still);
    return { ...next, anchor, still, under: state.under };
  };

  const specNumbers: Record<string, number> = { stiffness: spec.stiffness, damping: spec.damping, gravity: spec.gravity, points: np, guides: count };
  // the collision code's version: projectInPlace and surfaceNormal act in every substep (1.3.0 left it out of the key)
  const params = { dynamics: p, groom: groom.key, spec: specNumbers, fps: seq.fps, collision: COLLISION_VERSION };
  const extra = {
    // every field radialRadius reads (1.1.0 left out elMax, and the grid of radial solids)
    headSurface: radialSurfaceKey(headSurface),
    solids: solids.map(colliderKey),
    // every field the container projection reads, its radial surface included (1.3.0 left out the surface: two hoods
    // that differ only in it shared checkpoints and simulated differently)
    containers: [...containers.entries()].map(([key, c]) => ({ key, ...colliderKey(c) })),
    // the strands the dynamics reads: groom.key is a key of the groom's inputs, not of these arrays (1.3.0 trusted it)
    strands: { count, points: np, positions: groom.strands.positions, segment },
    // the grid of a body surface (the same in every frame)
    ...(body?.[0]?.some((c) => c.kind === 'radial') ? { bodySurfaces: body[0].flatMap((c) => (c.kind === 'radial' ? [radialSurfaceKey(c)] : [])) } : {}),
  };
  const finite = (n: number): number => (Number.isFinite(n) ? n : -1);
  const inputsHash = inputsDigest(
    frames,
    (f) => {
      const i = inputs(f);
      return {
        head: i.head,
        body: i.body.map((c) => (c.kind === 'capsule' ? [c.a, c.b, c.radius] : [c.center, c.axes ?? null])),
        eq: { ...i.equipment, sinceOn: finite(i.equipment.sinceOn), sinceOff: finite(i.equipment.sinceOff) },
      };
    },
    extra,
  );
  return {
    sequenceId: seq.sequenceId,
    kind: HAIR_DYNAMICS_KIND,
    version: HAIR_DYNAMICS_VERSION,
    params,
    inputsHash,
    frames,
    initial,
    inputs,
    step,
    clone: (s) => ({ P: Float64Array.from(s.P), Q: Float64Array.from(s.Q), anchor: Float64Array.from(s.anchor), still: Uint8Array.from(s.still), under: s.under, wall: s.wall }),
    bytes: (s) => s.P.byteLength + s.Q.byteLength + s.anchor.byteLength + s.still.byteLength + 16,
    restLocal,
    containedRest: contained,
    containerAt,
    containers,
    equipment: eq.frames,
    sequence: { ...seq, head, headSurface, ...(seq.headSolids ? { headSolids: solids } : {}), ...(body ? { body } : {}) },
    settle: settleReport,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Runner

export interface HairFrameResult {
  frame: number;
  /** guide points in the world (count × points × 3) */
  positions: Float64Array;
  /** the same points in the frame's hair head frame */
  local: Float64Array;
  equipment: EquipmentFrame;
  label: typeof APPROXIMATION_LABEL;
}

/** Guide dynamics of one sequence on a checkpointed timeline. */
export class HairDynamics {
  readonly definition: HairDefinition;
  readonly simulation: CheckpointedSimulation<HairState, HairFrameInputs>;
  readonly label = APPROXIMATION_LABEL;

  constructor(seq: HairSequence | HairDefinition, opts: TimelineOptions<HairState> = {}) {
    this.definition = 'step' in seq ? seq : hairSequenceDefinition(seq);
    this.simulation = new CheckpointedSimulation(this.definition, opts);
  }

  get frames(): number {
    return this.definition.frames;
  }

  frame(f: number): HairFrameResult {
    const st = this.simulation.evaluate(f);
    const head = this.definition.sequence.head[f];
    return { frame: f, positions: st.P, local: worldToLocal(st.P, head), equipment: this.definition.equipment[f], label: APPROXIMATION_LABEL };
  }

  reset(): void {
    this.simulation.reset();
  }

  stats(): ReturnType<CheckpointedSimulation<HairState, HairFrameInputs>['stats']> {
    return this.simulation.stats();
  }

  /** Every collider of frame f in that frame's hair head frame (head surface, head solids, body, container). */
  collidersAt(f: number, withContainer = true): HairCollider[] {
    const d = this.definition;
    const head = d.sequence.head[f];
    const out: HairCollider[] = [d.sequence.headSurface, ...(d.sequence.headSolids ?? []), ...(d.sequence.body?.[f] ?? []).map((c) => colliderToLocal(c, head))];
    const a = d.equipment[f].activeKey;
    if (withContainer && a) out.push(d.containerAt(a, f));
    return out;
  }

  /**
   * The colliders for the children of a representation of frame f (head frame), for buildRepresentation: those of
   * collidersAt(f), the container with `openExits` when the guides leave through its open bottom (`collarExit`), and while
   * an 'eased' donning is under way (HairDonning) the container widened to that frame's guides (its wall through the
   * guide point farthest outside it), so the children follow their guides into it. With the whole container from the
   * first frame (collidersAt) the children were put into it at once: long hair in the e2e-01 hood, 34 245 child points
   * moved up to 46 mm in the frame the hood went up while the guides moved less than 1 mm. With 'ramp' and without
   * `collarExit` (HAIR_DYNAMICS_1_3_BEHAVIOUR) the same as collidersAt(f).
   */
  childCollidersAt(f: number): HairCollider[] {
    const d = this.definition;
    const e = d.equipment[f];
    const out = this.collidersAt(f, false);
    const p = d.params.dynamics;
    const letting = p.release === 'eased' && !e.activeKey && e.offKey !== null && e.sinceOff < p.containFrames;
    if (!e.activeKey && !letting) return out;
    const c = d.containerAt(e.activeKey ?? e.offKey!, f);
    let slack = 0;
    if (letting || (p.donning === 'eased' && e.sinceOn < p.containFrames)) {
      const L = this.frame(f).local;
      // the point count the key covers (params.spec), not the caller's groom: it may have changed since
      const np = d.params.spec.points;
      for (let i = 0; i < L.length; i += 3) if ((i / 3) % np !== 0) slack = Math.max(slack, penetration(c, [L[i], L[i + 1], L[i + 2]]));
      // (a guide farther out than the wall is being taken in on its own: HairDonning)
      slack = Math.min(slack, Math.max(0, this.simulation.evaluate(f).wall - p.margin));
    }
    if (!(slack > 0) && !p.collarExit) {
      out.push(c);
      return out;
    }
    const wide: EquipmentContainer = { ...c, openExits: p.collarExit };
    if (slack > 0) {
      wide.radii = [c.radii[0] + slack, c.radii[1] + slack, c.radii[2] + slack];
      if (c.surface) wide.surface = { ...c.surface, radius: c.surface.radius.map((r) => (r > 0 ? r + slack : 0)) };
    }
    out.push(wide);
    return out;
  }

  /** Whether every constrained point of frame f is inside the active container (tolerance in m); true without one. */
  contained(f: number, tolerance = 1e-9): boolean {
    const a = this.definition.equipment[f].activeKey;
    if (!a) return true;
    const c = this.definition.containerAt(a, f);
    const L = this.frame(f).local;
    for (let i = 0; i < L.length; i += 3) if (!containerHolds(c, [L[i], L[i + 1], L[i + 2]], tolerance)) return false;
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Measures

export interface StrandDeviation {
  /** largest and mean distance of non-root points from the reference (m) */
  max: number;
  mean: number;
  /** largest distance of a tip (m) */
  tipMax: number;
}

/** Distance of guide points (head frame) from a reference (head frame), roots skipped. */
export function strandDeviation(local: ArrayLike<number>, reference: ArrayLike<number>, points: number): StrandDeviation {
  let max = 0,
    sum = 0,
    n = 0,
    tip = 0;
  const count = local.length / 3 / points;
  for (let s = 0; s < count; s++)
    for (let k = 1; k < points; k++) {
      const o = 3 * (s * points + k);
      const d = Math.hypot(local[o] - reference[o], local[o + 1] - reference[o + 1], local[o + 2] - reference[o + 2]);
      max = Math.max(max, d);
      sum += d;
      n++;
      if (k === points - 1) tip = Math.max(tip, d);
    }
  return { max, mean: n ? sum / n : 0, tipMax: tip };
}

/** Largest relative segment-length error of guide points against the rest lengths. */
export function lengthError(P: ArrayLike<number>, segment: ArrayLike<number>, points: number): number {
  let worst = 0;
  const count = P.length / 3 / points;
  for (let s = 0; s < count; s++)
    for (let k = 1; k < points; k++) {
      const o = 3 * (s * points + k);
      const d = Math.hypot(P[o] - P[o - 3], P[o + 1] - P[o - 2], P[o + 2] - P[o - 1]);
      const L = segment[s * (points - 1) + k - 1];
      if (L > 0) worst = Math.max(worst, Math.abs(d - L) / L);
    }
  return worst;
}

/** First frame from which the deviation stays below `limit` to the end of the run (null when it never does). */
export function settleFrame(deviations: readonly number[], limit: number, from = 0): number | null {
  let last: number | null = null;
  for (let f = deviations.length - 1; f >= from; f--) {
    if (deviations[f] < limit) last = f;
    else break;
  }
  return last;
}

/** Digest of the guide positions of a frame (for equality checks across runs). */
export const positionsDigest = (P: Float64Array): string => digest(P);
