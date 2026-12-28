# Known limitations (all engines; open items with where they are measured)

The living list of open limitations of the production pipeline and of every engine, each with where it is measured.
Items marked **approval** need a decision by the owner because they change delivered films. Record a limitation here
(or in the section of the engine it belongs to) when you find it; the older per-part lists of the character system
are history ([README.md](README.md#plans-and-status)).

## Production pipeline

- **CPU-only rendering.** About 3 s per frame at final quality on SwiftShader. A 38 s film is ~1150 frames, so
  roughly 20–25 min with 3 workers on 4 vCPU. A GPU would make it 20–50× faster with no code change.
- **Character fidelity.** Characters are procedural and stylised; close-ups show it.
- **Narration lines** are rule-based. No LLM is installed or connected (a candidate is only in the download cache).
- **Kokoro** is a synthetic voice: production tier, but it must be disclosed where platforms require it.
- **The story engine** can only stage what the sets and stage tables support. A topic that needs another place
  falls back to the closest world.

## Production orchestration (Stage III Part VI, global stage 4)

Runs, records, versions and deliveries ([production/adr/](production/adr/), ADR-035 to ADR-044). Evidence words as
in the records: PASS, PARTIAL, FAIL, NOT TESTED, SKIPPED, BLOCKED.

- **Records and scratch trees.**
  - One projects tree per output directory: `output/<id>/.origin` binds it to the tree that first used it, and a run
    of the same id from another tree is refused. A scratch copy (`FAE_PROJECTS_DIR`) needs its own `FAE_OUTPUT_DIR`.
  - The record lock is `.fae-record-lock-<uid>` beside the production's `production.json` (git-ignored; it stays,
    empty, between writes). The lock directory of earlier versions, `<tmpdir>/fae-records-<uid>`, is no longer read
    and is never removed.
  - Locks tell machines apart by host name, and every cloud container is named `vm`: machines that share a
    production directory (a network share) need different host names.
  - `updateRecords` must not be nested: its mutator is synchronous and holds the lock for one synchronous step.
  - `retitle --rename` refuses a production whose catalogue has versions (their recorded paths name the old id), and one
    with a run in progress: rename before the first film is registered. A run with another `FAE_OUTPUT_DIR` is told by
    its entry in `production.json` and its process, so one on another machine that shares the project directory, or in
    another PID namespace, is not refused.
- **Versions (ADR-040).**
  - A version directory is made read-only (`chmod a-w`), which does not stop root, and cloud containers run as root.
    `catalogue verify` reports a writable file; it cannot prevent the change.
  - Version directories live in `output/` and are lost with the container. A version whose film is not present
    cannot be approved or delivered until it is made again; the catalogue keeps its hashes.
  - Two machines can register the same version number in copies of one catalogue. `catalogue check` reports the
    duplicate; renumbering one is done by hand.
  - Windows is not supported (hard links, POSIX locks and `/proc` are assumed).
- **Kept frames (ADR-037).**
  - Three.js frames are kept by default since 2026-12-21: `frames.persist` is `png` at every tier. The WP11 activation
    check, second attempt (render 2.6.1: both Three.js encodes use the same x264 arguments), gave the streamed
    intermediate's sha256 at draft, preview, high and final on one shot each of ARCHIVE 001, 002 and 003 (ADR-037,
    amendment 2026-12-21). That is one machine (AVX-512 CPU, ffmpeg 6.1.1-3ubuntu5, x264 164 r3108, SwiftShader);
    byte identity of the two encodes holds per ffmpeg build and was not measured on another CPU or build.
  - Kept frames cost disk while a shot renders: the activation's 102-frame sets took 28 to 51 MB at draft, 61 to 111 MB
    at preview, 128 to 243 MB at high and 218 to 420 MB at final, freed once the shot verified (`retain:
    until-shot-verified`). Each Three.js job is admitted against the free disk at the bound (about 508 MB for a
    102-frame final shot) plus `reserveMB` (2048), one set per shot in flight, so a run on a nearly full disk can stop
    as interrupted (disk) where a streamed run would have gone on. `--frames none` streams for one run.
  - The overhead of keeping frames was measured with few runs under varying load: draft +3.7 % and preview -3.9 %
    (ARCHIVE 001, median of three runs per mode), final -4.0 % to +6.2 % and high +3.3 % to +12.0 % (one or two runs
    per mode per archive; the +12.0 % with the kept-frame run at higher load).
- **Resources and clean-up (ADR-043).**
  - The peak memory figure of the render report is the sum of VmRSS over the process tree, an upper bound (shared
    pages count once per process). Child CPU time counts reaped child processes only.
  - No record holds transfer seconds. The render report leaves them to the delivery receipts, but a delivery records
    only when it was staged (`createdAt`) and when its retrieval was recorded (`retrieval.at`).
  - Disk admission reads the free space as the filesystem reports it, so other writers on the same disk count
    against it; streaming jobs (frames piped, none kept) get no disk admission.
  - ENOSPC is recognised by its error code and message, so a full `/dev/shm` counts as a full disk.
  - A temporary file named only by its writer's pid (no boot id) stays while any process has that pid, so one left
    from a previous boot stays while another process holds the same pid; a file with an unknown tag is never removed.
  - `clean` refuses a bare `--frames` (write `frames` or `--frames=all`). Finished packages in `delivery/` stay until
    they are removed by hand.
- **Encoding and metadata (ADR-039, ADR-042).**
  - The `fae_downgrades` tag is written at encode time, so it cannot include a `master-skipped` decided after it.
  - Sampling and denoising are set per quality tier only (the Three.js tiers, the Cycles profiles); no spec field
    overrides them, and the spec has no motion-blur value of its own. Motion blur exists only in Cycles: it is off in
    every Cycles profile and on only when a look's camera profile has a shutter.
  - The `fae-tags@1.0.0` tags carry no `fae_version` tag.
- **Delivery (ADR-041).**
  - `local` is NOT TESTED (refused on a cloud container and in CI). `outbox` → `claude-artifact` is NOT TESTED.
  - The `claude-file` card size limit is unknown: a final film of 2,259,547 bytes was accepted, so it is above that.
  - The CI `delivery` job records its delivery in the runner's catalogue, which ends with the runner; a final-tier
    CI delivery would need the speech models on the runner (CI has none). T-github-artifact proves the transport
    only; on this public repository it carries no film: BLOCKED (public repository) until the owner decides.
  - The `draft-film` CI job uploads its QC report only, so a draft film made there cannot be watched: it ends with the
    runner ([security/PUBLIC_REPOSITORY_SECURITY.md](security/PUBLIC_REPOSITORY_SECURITY.md), O5).
  - A crash between staging and the catalogue record leaves an outbox directory that no send records:
    `fae clean <id> outbox --yes` removes it (it asks because its files may have been sent by hand). What a crash leaves
    of a package or an outbox still being built goes with the next run or `fae clean`.
  - Batch 1's package (productions without catalogue versions) is still rewritten when delivered again.
  - Scenario H is PASS for one transport only, `claude-file` (a final-tier testbed film, `user-confirmed` on
    2026-12-21). `local` and `claude-artifact` are NOT TESTED, and `github-artifact` cannot carry the film from a
    public repository ([production/SCENARIO_H.md](production/SCENARIO_H.md)).

## Colour and delivery

- **Approval — delivery colour matrix.** Delivery MP4s are tagged BT.709 but converted with swscale's default BT.601
  matrix: saturated colours shift on players that honour the tag (ΔE*ab 10.4 on a green test patch; greys are not
  affected). Part 3 adds the fix as the opt-in pipeline `delivery.color: "bt709@1.0.0"` (measured: saturated patches
  from up to 18.7 to ≤ 2.5 ΔE). It is not the default and the validator refuses it in ARCHIVE 001–003; making it the
  default for new productions is the owner's decision ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md)).
- Legacy Three.js (ACES Filmic) and legacy Cycles (AgX Medium High Contrast) keep different view transforms and
  legacy Cycles frames carry no grade. Only look shots use one curve and one grade in both.
- A `post.flash` also raises the bloom in Three.js; the Glare of a Cycles frame keeps its strength
  ([COLOR_MANAGEMENT.md](COLOR_MANAGEMENT.md), finding 7).

## Lighting

- The Three.js ambient is unoccluded; a rig's `threejsOcclusion` is a single number, while the measured visibility of
  the world light is 0.05–0.31 in the interiors and 0.8 outside. Calibration is opt-in (`look.ambientOcclusion`, table
  `set@1.0.0`); without it rigs behave as published. Visibility also varies inside one set (lab 0.05–0.31), so the
  per-set default is a median ([LIGHTING.md](LIGHTING.md#ambient-calibration-part-3)).
- The sets' own lights fall off non-physically in Three.js (`decay` 1.3–1.8 and a range) and physically in Cycles.
  Since Part 4 the contract carries `decay` (1.4.0) and the Cycles report lists the lights it cannot reproduce.
  `look.falloff: "physical@1.0.0"` (opt-in, experimental) makes both renderers compute 1/d² without range: S03/S06
  set solo 0.49/0.51 → 0.86/0.89. Without it (every existing production), the S03/S06 set-light gap remains
  (Cycles 0.5×). One intensity scale per light matches at one distance only (residual 7–14 %)
  ([LIGHTING.md](LIGHTING.md#light-falloff-contract-part-4)).
- The environment probe saturates its 0.6 cap only on the bright exterior. In the legacy cap mode, Cycles then gets
  1 / occlusion more probe light (S10). `look.probeCap: "unoccluded"` removes this (opt-in;
  [LIGHTING.md](LIGHTING.md#environment-probe-cap-part-4)).
- The S10 exterior sky dome is not exported to Cycles. That causes most of the S10 set gap. Exporting it changes
  Cycles exterior frames and is not done.
- Production Cycles runs on Blender 5.0.1 since 2026-12-06; its volumetrics were checked only through the 12
  reference scenes ([BLENDER_ENVIRONMENT.md](BLENDER_ENVIRONMENT.md)). New 5.0 volume features are not used.
- No bounce light in Three.js; GTAO only at the high and final tiers.
- The sets' additive haze cones and glow sprites are Three.js only (the whole set-light gap of S04).
- Looks 1.0.0 keep UnrealBloom in Three.js, several times stronger than the Cycles Glare; use 1.1.0 (`excess`).
- Remaining scene-specific gaps: steam in-scattering in front of the figure (S08, 3.2× on the frame with both rims
  inside the room), S05's amber rim (Cycles 1.65×), bounce light in shadow (S09, S10)
  ([REFERENCE_SCENES.md](REFERENCE_SCENES.md), [ATMOSPHERE.md](ATMOSPHERE.md)).
- Set walls, ceilings and doors cast shadows in Cycles only, so a rig light outside the room reaches the subject in
  Three.js alone. The newest rigs stay inside the lowest and narrowest room (`tests/look-rooms.test.ts`) and
  `fae validate` warns about a rig light outside the listed room of the subject, but it cannot tell when the subject or
  the camera is an anchor, or for furniture and partitions inside a room ([LIGHTING.md](LIGHTING.md#rigs-and-rooms)).
  The 1.0.0 rigs (`emergency`, `industrial`, `laboratory`, `high-contrast`, `low-key`, `warm-interior`,
  `backlight-rim`) and the 1.1.0 looks that name them stay published as they were.
- Rect lights cannot shadow in Three.js.

## Materials and atmosphere

- Three.js glass has no refraction of objects behind other glass and no caustics.
- No subsurface scattering in either path (glTF has none): organic materials use sheen.
- The default visor (`glass-visor@1.0.0`) lets 4 % of the light on a face through. `glass-visor@1.1.0` lets 81 % through and
  is opt-in; making it the default changes every helmeted film and is the owner's look decision
  ([MATERIALS.md](MATERIALS.md)).
- Particles are Three.js only; light shafts are additive, unshadowed cones in Three.js whose brightness in profiles
  1.0.0 does not depend on the light's intensity.
- Three.js has no in-scattering: the fog colour is a constant. Dense media differ most between the renderers (S08
  steam: Cycles 2.15×, 3.21× once both rims stand inside the room; 0.85× and 0.99× in clear air). A lamp inside the
  picture glows in a dense medium in Cycles only. The Cycles fog domain does not shadow light (`visible_shadow` off), so a
  medium never absorbs light on its way to a surface in either renderer.

## Camera

- No motion blur in Three.js; Cycles uses the camera profile's shutter.
- Composition presets place a camera for a standing figure; seated or crouched subjects need the shot's own values.

## Characters and animation

- **Films of ARCHIVE 001–003 that were rendered before 2026-12-23 show the old walk.** Their specs are drawn with locomotion 2.0.0
  now, and every shot has a new key, but a film changes only when it is rendered again: until then a planted foot drifts 94–180 mm in
  its walks and 236–386 mm in their recoil shots ([FOOT_CONTACT.md](FOOT_CONTACT.md#legacy-locomotion-100)).
- **Steps are walked one foot on each, straight on, at the pace of the steps:** about 0.6 s for each tread, whatever the speed
  of the walk. The validator refuses, with its reason: a riser above 200 mm, a tread that does not hold the ball of the foot
  and 60 % of the sole, steps crossed at more than 15°, a walk that starts, turns, stops or acts on them, less than about
  0.45 m of level floor before and behind them, and up and down again without a place to stand. The largest boots (343 mm)
  need treads of 0.27 m or more. Nobody holds a railing: the arms swing as on a level floor.
- **On steps an ankle bends as far as people's, not less:** at 1 m/s up to 26° going up and 35° going down (people at their own
  speed: 18.5 ± 3.8° and 30.6 ± 7.3°, Lewis et al. 2015). At other speeds and for other figures up to 31° going up and 37° going
  down (39° on a single riser of 192 mm).
- **Down a step a leg is lifted somewhat more than the average person's:** the thigh swings to 44° from the vertical on a step of
  120 mm, 47° on steps of 175 mm and 51° on steps of 200 mm, the knee to 79°, 96° and 101°, in a walk of 1 m/s; between 0.5 and
  1.5 m/s and over all figures to 50°, 54° and 55°, and the knee to 85°, 99° and 103°. People: hip flexion 39.2 ± 6.9° and
  knee 93.7 ± 6.1° on steps of 200 mm (Lewis et al. 2015); on steps of 162 mm the thigh reaches 31° (95 % of the strides 22 to 41°)
  and the knee 91° (78 to 101°) (Reznick et al. 2021). The stiff sole of a boot, 285 to 343 mm, has to clear the edge of a tread of
  300 mm, and with a flatter foot the ankle of the foot left behind would bend by more than 35°. Up a step the leg is lifted as
  people lift it: 52° and 86° on one step of 120 mm, 63° and 107° on steps of 200 mm (55° and 65° at most at other speeds)
  ([FOOT_CONTACT.md](FOOT_CONTACT.md#steps)).
- **Up a step the rear knee snaps straight as its foot leaves the floor.** The body rises around the landing of the front foot, so
  the rear knee is still bent by about 40° when that foot lands; it opens to 6° and bends again within 0.2 s, by up to 755°/s on the
  steps of the sets (645°/s before the leg was lifted as people lift it; walkers on a level floor up to 704). In a share of the
  stride that is 9° per percent straightening and 8 to 9° per percent bending. People's rear knee is nearly straight before the
  other foot lands; it straightens by at most 4° per percent on a steady flight and bends by at most 7° (Reznick et al. 2021). A body
  that rises 0.15 of a step earlier would lower the rate to 645°/s, but bends the ankle in the air by up to 30° and lowers the hips by
  4 % of the body height on steps of 200 mm; one that only sets off 0.1 of a step earlier lowers it to 661°/s on the steps of the sets
  and raises it elsewhere (from 538 to 726°/s for a person of 1.9 m on risers of 162 mm). Neither is taken.
- **A run** (`gait: "run"`) needs a level floor, at least 2.5 m, and a start and a stop as a walk; the validator refuses it on
  steps, on open ground and above 3 m/s. It comes to rest 1.3 to 1.6 s after path length / speed. A running corner is a wide arc
  (it cuts a right angle by 0.4 to 0.8 m; the validator warns). One style of running for everyone: heel first, upright, arms at the
  side, open hands; no sprint, and what a hand holds is carried as in a walk. Its numbers are fitted to people on level ground, not
  to a recording of the characters of the library.
- **Slopes: open ground up to 8 degrees.** The dunes of the station exterior carry a character: each footprint lies in the
  plane of the drawn ground under it. Steeper ground, and an edge between two triangles that a stiff sole cannot follow
  within 1.5 mm into the ground and 2.5 mm over it, is refused (`steep`, `uneven-floor`). Up to 90 m from the station the
  dunes are at most 6 degrees steep; the ridges beyond them (12 to 23 degrees) are not walkable. The gait is that of a level
  floor: the body neither leans into the hill nor changes its speed or step length. No set has a ramp.
- The ground of the station exterior is drawn from the seed of the scene: the shots of one scene show the same dunes, two
  scenes (other `params`) and two films do not, and a character at the same place stands at another height there (at `ridge`
  up to 0.35 m between seeds). Its anchors keep the height 0, and the story composer stages its characters on the pad.
- The stools of the control room follow the cast of the shot, not of the scene: where someone stands in the place of a stool,
  it is 65 cm further along, and in a shot without them it is back at its desk. The continuity check lists it
  ([CONTINUITY.md](production/CONTINUITY.md#the-set-across-a-cut)).
- No action may turn the body toward a target that moves (the dish of the array exterior, the probe of the research platform); looking
  at it is allowed.
- A tight corner slows a walk down around itself, to at most 30° of turn in a step. Between two short stretches there is no
  room to be fast again: 2 m + 2 m with a 90° corner at 1.42 m/s reaches 0.99 m/s and arrives 1.5 s later; with 3 m on one
  side it reaches its speed. The validator reports the shift and the speed at the corner. A slow walk loses time there too: with
  2 m before a corner of 45 to 90° and 0.6 to 1.3 m behind it, it arrives 0.8 s late on average at 0.45 to 0.65 m/s, and up to
  3.0 s where the corner has room for no arc and is a stop and a turn on the spot. Leave a corner 1.3 m or more on both sides. A speed
  of `pace` that has no room between two corners, or between one and an end of the walk, is walked slower there, and the validator
  warns with the speed that is left.
- **The walk against 42 recorded walkers.** Fifteen figures (ten built by code, the measured legs of five identity models)
  were compared at 14 speeds from 0.31 to 1.80 m/s, each with the walkers within 0.12 m/s of it: 3810 comparisons, 3 outside:
  at 0.65 m/s three figures take steps of 0.449 m, and the shortest recorded there is 0.459. The count holds for these speeds
  and windows. At eight speeds more, from 0.59 to 0.80 m/s, 21 of 2280 are outside: the step (17, up to 13 mm too short at
  0.59 to 0.67 m/s, and one 1 mm too long at 0.74) and the cadence (4, at 0.59 m/s). The walk of the comparison is 4 m long
  and takes a whole number of steps, so its step cannot be the wanted one to the millimetre, and few people were recorded
  there: at 0.59 m/s they are six, and only a step of 0.459 to 0.473 m has both a length and a cadence of theirs. Inside the
  range, but off its middle 90 % (569 of 3810): the straightest supporting knee from 1.3 m/s on (10 to 20°, 95 % of the
  walkers under 9 to 12°), the knee as the foot lands from 1.3 m/s on (10 to 14°), and the pitch of the foot at its landing
  (13 to 15° at usual speeds, 95 % of the walkers over 15). The sole of a drawn boot is round at the heel: landing steeper,
  its tread slides. Between those moments the supporting knee opens later than in any recorded walk: at 41 to 42 % of the
  cycle it is up to 2.4° softer than the softest walker at 1.3 m/s and 4.6° at the fastest walk. Nobody recorded a walk slower
  than 0.36 m/s; the slowest here, 0.31, is compared with walks up to 0.5.
- **Starts, stops, corners, turns, seats and kneels have no recordings.** Against straight walkers: a knee turns by up to 675°/s
  in one or two fast steps from standing, 725 at a corner taken at full speed (walkers up to 704) and 930 in a step over a kerb of
  60 mm and 1000 over the corner of a plinth of 120; at a corner the rear knee is bent by up to 22° at the usual speed, 28° at a
  fast one and 32° at full speed as the other foot lands (walkers up to 19.6 and 21.6; before the legs were straight: 47 and 59°).
  In the first or last step of a short walk (1 to 2.5 m) the rear ankle bends by up to 32° before its heel rises and the hips dip
  by up to 7.1 cm (at 1 to 1.4 m/s; up to 0.8 m/s 28° and 6 cm, up to 0.9 m/s 6.4 cm, and in the stop of a walk of five footprints or more 3.4 cm at up to
  0.7 m/s, 4.6 cm, at up to 0.28 m/s, at 0.7 to 0.9 m/s, and 4.9 cm, at up to 0.3 m/s, where the walk got faster to 0.7 to
  0.9 m/s on its way): a whole number of steps makes them up to a fifth longer than wanted.
- **How suddenly a knee turns outside a steady walk** (largest change of its turn from one frame to the next, 30 fps; recorded walks
  up to 24°): a turn on the spot 6°, a crouch 7°, a kneel 10°, the step that brings the foot back after a recoil 17 to 21°.
- **A low swing steps over a raised floor at some places only.** A strip 60 mm deep and 30 or 60 mm high is refused by the validator
  (`uneven-floor`) at 66 and 73 of 96 places of the footfall.
- **Hands reach 6 to 11 mm less far down than before the legs were straight.** A standing figure is 11 to 13 mm taller, and a character
  does not bend into a target. Where the arm was already too short, it is by that much shorter: the operator at the 0.84 m desk of
  `testbed-hybrid-control` S01, 0.6 m in front of it, keeps its fingertips up to 76 mm from the panel in Three.js. The validator says
  so (press, reach, type and `operate`).
- A walk too short to absorb its acceleration arrives later than path length / speed + 0.25 s, up to 0.27 s in the committed testbeds; the
  validator reports it.
- A walk that starts more than 110° off the body's heading (98° at 0.6 m/s, 86° at 0.4) turns on the spot for 1.9 to 2.9 s first.
- Two characters that reach for each other's hands come within 68 mm of where each hand should be, half of them within
  48 mm (a pointing arm within 1.7°; 160 casts of two or three characters). The two hands have no fixed meeting place, only
  each other, so six passes do not end exactly; more passes come closer but make the hands jerk when the reach begins.
  Hands that are out of each other's reach stop where the arms end. For a handshake give both a fixed point.
- In Cycles an arm goes around the trunk, the thighs and the helmet to its target, but a target can leave no way. A character
  that kneels bows forward: a key straight in front of the face, 0.45 to 0.65 m ahead at the height of the helmet, has the
  helmet in the way however the elbow turns (the hand 0.1 m to the side of the middle is clear, three identities), and a target
  between the knees of a crouch or inside the helmet is reached through them. Nothing warns of it: look at the frame. Standing
  and seated, none of 600 and 72 targets 0.3 to 0.6 m ahead is reached through the body (five bodies and one).
- A target behind the body: the arm of the procedural Three.js figure lets go of it until the body has turned (`GIVE_UP` in
  `src/engines/character/runtime/ik.ts`), as fast as the body turns, up to 198 mm of the wrist in 1/30 s over 480 scenes. Straight
  behind it is reached about 1.7 s after the action begins, so a shorter `point` never gets there; nothing warns of it. The arms of the
  shared identity model (`threejs.cinematicIdentities`, `runtime/skinned.ts`) and of Cycles do not let go: the hand stays on a target
  behind the back, through the body. No committed shot has such a target.
- An arm that points is aimed along the line from shoulder to wrist. Its elbow keeps a small bend, so the forearm alone is
  2 to 5° off that line, also for a target that stands still.
- A pointing arm is stretched, in both renderers: the finger ends about 0.7 m from the shoulder, past a target that is nearer.
  Use `press` or `reach` for something within the arm's length.
- The two renderers can use different hands: Three.js points, presses and reaches with the right hand always, Cycles with the
  hand on the side of the target (the right one for a target straight ahead). A shot that changes its renderer changes the hand
  for a target on the character's left.
- **Three.js: the knee guard stands clear of a knee that is bent far.** In a kneel or a deep crouch the guard of the shared identity
  models is 14 to 23 mm in front of the suit, 0.5 to 2.3 mm when standing: the part hangs on the shin bone alone, and linear skinning
  takes volume from the bent knee. In a walk and a run the gap is not seen; on a leg that swings over a step (knee 82 to 107°) a close
  picture shows it. In Cycles the guard lies on the knee.
- **Three.js: the thumb of an empty hand sticks out in walks and runs,** straight and about as long as the hand; in a run it points
  up. The relaxed hand of Cycles is closed.
- The foot-contact check does not look at arms. From one action to the next an arm goes by their weights, without a jump
  (`tests/character-takeover.test.ts`): over every shot of the 14 committed productions no wrist goes more than 37 mm in 1/240 s, and
  that in the recoil of ARCHIVE 001 S09.
- Bodies are not checked against the set by the validator: legs can pass through a chair or the riser of a higher floor
  ([FOOT_CONTACT.md](FOOT_CONTACT.md#known-limits)). Its furniture warning (`src/engines/story/furniture.ts`) knows the set and
  the feet. Legs against furniture, the props of a shot and two characters too close to each other are looked at only by
  `tests/cast-clear-of-set.test.ts`, for committed productions. Nothing looks at a torso, an arm or a held prop against the
  set.
- A foot on a loose cable of the laboratory (1 to 6 cm thick), on the red strip at the observatory's wall or in the thin
  film of water on the deck of the research platform (4 mm, transparent) is not held against it: they are dressing and
  water, not floor, and the validator does not warn about them. No committed production puts a foot on a cable.
- Nobody can press a key of the control room's desks while standing: with the thighs clear of the desk top the hand ends
  6 cm short. Seat the operator on the stool (testbed-production-film S03).
- **Two staged shots of ARCHIVE have two people in each other's way**, in the films rendered before and now alike. In 002 S03 and
  003 S03 the elbow of the lead sweeps through the tablet of the second operator in the first 0.4 s, and in 003 S03 the board stays
  13 mm in his sleeve. `tests/cast-clear-of-set.test.ts` names both; every other pair of characters keeps 10 cm.
- An operator's stool that nobody sits on stands 65 cm further aside in a shot in which a character starts within 10 cm of its rim. A
  character that only walks through its place does not move it, and the validator warns about it.
- **Trousers come through the hem of a jacket, a parka or a lab coat.** In a walk at 1.3 m/s the front thigh shows in most
  frames as a dark patch at the hem, by 14 to 25 mm and up to about 125 cm²; a seated, kneeling or crouching thigh shows at the
  hip. The cloth of a procedural figure follows its joints and does not know the leg under it
  (`src/engines/character/runtime/garment.ts`). For the same reason two corners of a parka's hem stand 5 to 31 mm above the
  thighs of a person who sits or crouches, with the end of the zip loose between them; the two front corners of a lab coat's
  skirt stand up over the lap of a seated person, and its sides reach over hands that hang beside it, whose fingers show
  through. A scarf worn with a parka has its tail below the hood and its ring on top of it, apart from each other. From
  behind, the two ends of a parka's hood read as separate lumps behind the neck.
- Nothing is drawn behind the entrance door of the biotech laboratory, where characters wait out of the picture; the floor table gives
  the height of the room there.
- **The committed measurements follow the character builder by hand.** A change of an identity source, also by a merge,
  makes them stale; a run with a cinematic body is then refused until `npm run fae -- characters measure` has run in Blender
  and the file is committed. This is on purpose: CI and every machine must plan on the same feet.
- **A Cycles shot finished under older foot-contact metrics is measured again only from its kept report.** When
  `<shot>.report.json` was removed, the shot is rendered again.
- A selected-frame re-render (`render --shot S --frames a-b`) that draws a frame differently leaves a QC warning
  (`frames-deterministic`) on the film. It is the sign of an effect that depends on the frames before it.
- Cycles production acting (`acting.py`, `locomotion.walk_upper`) draws the upper body with its own acting library.
  The root, the pelvis, the legs and the time an action takes effect (`actionWeight`) follow the shared locomotion
  plan (scene contract 2.1.0, `legs.py`), also for a seated character. Only parity renders draw the whole Three.js pose.
- Heel-off at the toe bend: the plan pitches the foot about the MTP joint, 53–58 mm above the sole plane, so the tread
  just behind the toe line still travels backwards while it lifts: at most 0.8 mm in Blender while within 0.5 mm of the
  floor and 2.6 mm while within 2 mm (three identities, evaluated mesh; 9.7 and 15.4 mm before the tread was given to the
  toes), at most 1.43 mm in Three.js. Every P0 metric stays within limits
  ([engines/cycles.md](engines/cycles.md#locomotion)).
- Tablet grips: in Three.js, explicit grips are fitted to the drawn hand (Part 3): all fingers touch, nothing
  penetrates, the carry thumb is on the front face. The legacy Three.js grip (no `grip`, ARCHIVE 001–003) is unchanged
  and lets fingers into the board by up to 6 mm. In Cycles both grips touch the board with the drawn glove
  ([TABLET_GRIP.md](TABLET_GRIP.md)).

## Quality profiles, QC and the reference library (Part 4)

- The `high` tier in Three.js measured 2.4–4.1 s per frame, with a 1.84 GB peak for the whole process tree. The
  Cycles `high` profile has not been rendered itself; the temporal benchmark brackets it
  ([QUALITY_PROFILES.md](QUALITY_PROFILES.md)).
- **Open visual defect (Three.js, glossy highlight under a moving camera).** In `testbed-temporal-reference` S02 at
  the high tier (`rim-silhouette@1.1.0`: steam, two rims, orbit), the frame's mean brightness oscillates between 16.5
  and 19.2 (8-bit luma), with 7 reversals larger than 0.5 in 54 frames. It stays under the 0.3-stop jump limit;
  shot QC reports popping at the helmet's glint. A tile analysis of the decoded frames locates it: the alternating
  (second-difference) energy is 8–13 in the tiles holding the rim glint on the helmet and its bloom halo, against a
  median of 0.18 elsewhere. **Cause measured (internal Stage 2 Part I):**
  - the frame-level flicker is the bloom: without bloom the frame mean varies by 0.03;
  - its source is specular aliasing of a sub-pixel highlight on the brim edge: 2×2 supersampling cuts it 8× before
    bloom;
  - bloom amplifies what remains: with supersampling the bloomed flicker falls only 2.3×.

  **Remedy available, opt-in (internal Stage 1 decision D3, global stage 1):** `look.bloomClamp: "glint-clamp@1.0.0"`
  limits what one pixel feeds into the bloom. On S02 it removes the frame-mean reversals (7 → 0) and cuts the glint's
  alternating energy from 493 to 2.4. It is off by default, so a look without it still flickers, and it changes the
  halo's look (faint and steady). No supersampling or TAA was added
  ([engine-evaluation/STAGE1_DECISIONS.md](engine-evaluation/STAGE1_DECISIONS.md#d3-bloom-input-clamp)).
  ARCHIVE films do not use this look. ([SHOT_QC.md](SHOT_QC.md)) The same flare is seen at the preview tier: a
  preview run of the testbed (Stage III Part VI, global stage 4, rehearsal Q1) had shot QC report popping at S02
  frames 44–46 and 50–52, the helmet's rim glint and its bloom halo flaring for single frames (non-blocking).
- Shot QC blocks production readiness only on hard failures (decision D2). Anomalies and artistic findings are listed
  for review. Intersections, missing shadows, reflection and material correctness, and texture stretching are not
  automated; the report lists them for human review ([SHOT_QC.md](SHOT_QC.md)).
- The reference library has no dedicated spaceship or industrial set. The control centre and the corridor plant
  room stand in ([REFERENCE_LIBRARY.md](REFERENCE_LIBRARY.md)).

## Performance

- Cycles preview frames of the reference scenes take 22–75 s to render plus 2–85 s of scene build each on 4 vCPU (CPU
  only), 1.05–2.57 GB peak RSS; a per-light diagnostic run of one shot is 5–7 Cycles renders
  ([REFERENCE_SCENES.md](REFERENCE_SCENES.md)). `lookref --reuse-cycles` skips Cycles when only Three.js changed.

## Physics: garment–body contact (Stage III Part II, opt-in)

The physics engine and its garment engine (global stage 4) are opt-in and disabled by default. No production render,
approved project or ARCHIVE 001–003 uses them, so none of the items below affects a delivered film. Internal Stage 2
(global stage 3) is not accepted; C5 and C10 remain technical failures; C7, C11 and C15 are not accepted.
Measurements: [physics/benchmarks/garment-regressions.json](physics/benchmarks/garment-regressions.json) and
[physics/benchmarks/garment.json](physics/benchmarks/garment.json).

- **The skinned garments still fail C5; the fitted ones do not reach a film.** On five characters in seven poses 27 of
  91 checks fail as exported, none after the fit (engine 0.3.0; the unchanged internal Stage 2 measurement, 2 mm and
  2 % of the covered vertices). Between those poses one that is fitted alone can still fail: with the joints turned, 4 of
  316 poses of two characters do (G12, 20 to 65 crossing pairs, limit 0: the left hand of e2e-03 on its way through the
  loose hem); as frames of a motion they pass, on the way there and back. Where the vertices of two poses are mixed in
  a straight line, 3 of 465 blends fail (the two layers of e2e-02: G05 at most 2.17 %, limit 2 %, with up to 10
  crossing pairs): an arm on its way is a fifth of its length there, which is no pose of a figure. G05 and G12 report
  both. No production path uses the fitted garments: what is drawn is skinned. What stays inside the limit: the collar
  of e2e-03 in `walk` 1.12 % (two vertices), the inner layer of e2e-02 in `sit` 0.71 % (12 of 1691 vertices, 33.54 mm
  deepest), where the folded thigh leaves less room than the two layers need (13 confined particles, G04, experimental)
  ([physics/BODY_GARMENT_COLLISION.md](physics/BODY_GARMENT_COLLISION.md)).
- **Patches of an inner layer can show between folds of the outer one, and no check reports them.** C5 judges the
  vertices of the inner layer; a face of it can lie across a crease of the outer layer with its three corners inside
  and its middle in front. On e2e-02, from the worst of 62 directions, in mm² as exported → after the fit: `sit` 373 →
  466 (one patch at the folded left hip), `stand` 69 → 194 and `present` 105 → 169 (rear of the armpit), against
  `overhead` 4797 → 230, `reach` 811 → 186 and `walk` 130 → 56. In the frames of the motions measured they are at most
  429 mm². Four other rules of the last step were measured, none removes the patches of `sit` and `stand`; it needs a
  dynamic garment solve. The share that C5 counts has no margin in motions either: frames of the seated benchmarks g8
  and g9 have up to 1.95 and 1.89 % (limit 2 %), and the last ones had up to 2.54 and 2.25 % when the faces of the
  outer suit were listed in another order ([physics/BODY_GARMENT_COLLISION.md](physics/BODY_GARMENT_COLLISION.md)).
- **Quasi-static fit.** The fit has no time integration: cloth has no inertia and does not swing. A frame of a motion
  is placed from the frame before it (`runDressed` with `sequence`), so a held pose holds the cloth, also on a figure
  that travels or turns. Largest step of a garment particle from its skinned position in one frame, in any direction
  (`stepM`), as a motion against each frame alone: 3.45 against 14.76 mm on e2e-01 (g6, 9 frames), 7.10 against
  22.79 mm on e2e-03 (g7, 17 frames; a fingertip goes through the hem), 6.38 against 58.62 mm on the two layers of e2e-02
  going from `stand` to `sit` in 9 frames (g8), 6.78 against 54.71 mm for the same in one second at 24 frames per
  second (g9). Other blends of reference poses reach 8.80 mm, with the joints turned 12.21 mm, and one particle in the
  crumpled crease of a hip that no figure has 18.38 mm. A particle can also go there and back: two such steps against
  each other, both over 2 mm (`back`), are counted 0, 21, 8 and 9 times in g6 to g9. Both are experimental metrics with
  no threshold. The two layers have about 50 mm to go; the limit of 4 mm a frame (more only for a particle that is too
  deep in the skin, and near a place where a check fails otherwise) turns the jump into a slide that can still be seen,
  and a smaller step needs a dynamic garment solve. No check fails in any frame of the four, nor on the cup track of
  the motion engine (e2e-01, e2e-02, e2e-03, 1346 frames); but where the thighs of e2e-02 pass each other in its walk,
  single particles of the crotch come out of the skin by up to 22.69 mm in one frame, and particles go there and back
  226 times in 61 frames. Those tracks are of the motion engine up to 0.3.0; engine 0.4.0 walks differently, and the
  clothes are not measured on its tracks yet. The limits count frames, so the same movement at another frame rate holds
  the cloth a little differently: solve a motion at the frame rate it is rendered at.
  ([physics/adr/ADR-010-garment-fit.md](physics/adr/ADR-010-garment-fit.md)).
- **Self-collision** is handled only between sheets over two facing body parts and in folds that make C5 count a
  defect. A fold over a fold of the same sheet is not simulated: DEFERRED; it needs a dynamic garment solve, which no
  Part schedules yet ([physics/ROADMAP.md](physics/ROADMAP.md)).
- **No renderer consumes the result.** The garment result is positions in the rig's space, converted for Three.js,
  Blender and Cycles by `src/engines/physics/garment/convert.ts`. No production renderer reads it; writing a posed
  correction back into a skinned Blender mesh needs the inverse of its skinning. DEFERRED to Part VI; NOT VERIFIED in
  a renderer. `production-opt-in` is refused until then ([physics/FEATURE_FLAGS.md](physics/FEATURE_FLAGS.md)).
- **Skin behind an opening.** The fit does not move skin: the wrist stays behind the hem of its cuff, and more skin
  lies behind raised sleeves and collars of some garments than before the fit (`contactInside`, for information; G08
  reports the rise in 18 of the 35 poses). No triangle of visible skin that a garment does not cover at all three
  corners crosses the cloth in any of the 35 poses (G12, `skinCrossing`: 1363 pairs as exported, 0 after). Skin that is
  covered at all three corners still does, under the garment: 946 pairs as exported, 457 after, on e2e-03 more than as
  exported in `stand`, `sit` and `reach`; G12 prints the count (`skinCrossing.covered`), no limit is accepted for it.
  At most 17 mm² of it show from the worst single view in these poses, 40 mm² in the frames of the motions measured.
- **Cost.** One solve of a pose with its measurements takes 386 to 1284 ms of CPU time, 1.3 to 6.8 times that of fit
  1.0.0. A frame of a motion also needs every frame before it and the three after it; peak RSS 433–553 MB
  ([physics/BENCHMARKS.md](physics/BENCHMARKS.md)).
- **Foot anchoring** was measured on standing pose-holding ragdolls (four generated bodies), on a synthetic step and on
  a 1.2 m walk of the motion engine on three bodies: F01, F02 (at most 3.62 mm of 10) and F03 (at most 1.23 mm of 10)
  pass, a 0.25 kg part on the belt stays within 0.003 mm. In that walk the pelvis and legs are driven, so the feet do
  not carry the body's weight; a balancing walk and a run on a ragdoll: NOT VERIFIED
  ([motion/README.md](motion/README.md#the-walk-on-the-ragdoll)). Anchors end where the foot track says the foot is no
  longer planted ([physics/FOOT_ANCHORING.md](physics/FOOT_ANCHORING.md)).
- **Equipment.** A hand-held part is an interface: the grasp belongs to the interaction engine
  ([motion/INTERACTION.md](motion/INTERACTION.md)), the physics engine has none. `kinematic` and `transform-driven`
  parts are not simulated ([physics/EQUIPMENT_ATTACHMENT.md](physics/EQUIPMENT_ATTACHMENT.md)).
- **Determinism.** A rigid run, a cloth run and a garment solve end in recorded state hashes
  (`tests/physics-sim.test.ts`, `tests/physics-garment.test.ts`), so CI compares its machine with the one that
  recorded them. Both are x64 Linux. Equality on another CPU architecture: NOT VERIFIED.
- **Results do not survive the container.** Garment results and dressed exports live under `output/`; a new container
  solves again, and the re-run tests on real exports are SKIPPED without them (as in CI).

## Deformation engine (Stage III Parts III–IV, opt-in)

**Part IV update.** Several items below are the Part III record. Since Part IV (engine 0.2.0): the default correctives
have no yes-or-no decisions and change much less on the 12 interpolated sequences (largest change per frame
21.98 → 9.95 mm, 0.80 mm at 1/64 of a frame on the worst step), but on motion-engine tracks they are still not
continuous: up to 25.9 mm per frame while walking, rough at 1/256 of a frame (H1 FAIL for animation;
[deformation/TEMPORAL.md](deformation/TEMPORAL.md) §8.9); finger-to-finger contacts are no
longer corrected at all; C10 in the mirror 379 of 384 (one new fold on bench-05 `reach` at `neck01`) and in Blender 71 of 72 (e2e-03 `P0`
fails by one finger pair; Part III passed all 72); C5 with garment fit 1.0.0: e2e-02 `sit`
layer 2.42 % (failing), e2e-03 `reach` passes ([deformation/PART2_INTEGRATION.md](deformation/PART2_INTEGRATION.md);
since skinning 2.0.0 in Part VI: 2.31 %, and `reach` fails again at 2.25 %, 89 of 91: it is one vertex from the limit and
turns on a micrometre); with garment fit 1.1.0 no C5 check fails on the corrected body either (default stack of engine
0.7.0: 91 of 91, at most 1.38 %, limit 2 %);
`skin-contact` takes 0.54–0.72 s per pose; rigs with other bone names and invalid hierarchies are refused, and bodies
outside the measured range are reported NOT VERIFIED ([deformation/MORPHOLOGY.md](deformation/MORPHOLOGY.md) §5); foot
anchoring re-run, bit-identical. Still open: the elbow, wrist, fingers and knee have no volume correction, the hip
volume lost to contact flattening, cross-machine determinism beyond the CI evidence in TEMPORAL.md §8.4 and the pin of
the default stack in `tests/deformation-temporal.test.ts`.

**Part VI update (engine 0.7.0).** The default stack also corrects the shoulder and the thumb and never moves the head
([deformation/CORRECTIVES.md](deformation/CORRECTIVES.md), "The default stack of engine 0.6.0" and "Engine 0.7.0").
C10: 381 of 384 in Blender and in the mirror on sixteen bodies, 72 of 72 on the three e2e bodies, no check lost; 81 of
the 192 counts of folds and pairs equal their limit (25 with 0.6.0), so the margin there is small. **H1 passes for the
default on the three tracks of its rule** (the cup scenario on e2e-01, e2e-02 and e2e-03): on a track the correction
changes only within a budget of the motion of the skin near each vertex, at most 8 mm from frame to frame (12.96,
25.85 and 17.48 mm before), with no more contact pairs, depth or folds
([deformation/TEMPORAL.md](deformation/TEMPORAL.md) §12). Large steps are smaller, hardly fewer (§12.9), contact
between two frames is not solved (§12.6), and on one motion outside the rule, on one body, the mean contact depth is
0.006 % above the stack of 0.5.0 while every other clause holds (§12.10). The three tracks are those of the motion
engine up to 0.3.0; engine 0.4.0 walks differently and makes other tracks, on which H1 is not measured yet. With
garment fit 1.1.0 the Part II gate passes on the corrected body: C5 91 of 91 on five dressed exports. Where the
paragraphs around this one speak of the default stack they mean the one of their time.

**Part III record:**

The deformation engine is opt-in and disabled by default. No production render, approved project, ARCHIVE 001–003 or
character-generation workflow calls it, so none of the items below affects a delivered film. Production skinning is
unchanged; DQS is not enabled globally. Internal Stage 2 is not accepted; C10 is not accepted (its gate, rule and
thresholds are unchanged). Documentation: [deformation/README.md](deformation/README.md).

- **The correction is not continuous in the pose.** On interpolated sequences the default stack's correction changes
  by up to 21.98 mm per frame, and by 22.05 mm between two poses an eighth of a frame apart at a vertex whose skin moves
  0.57 mm (22.18 mm with `tension-relax` alone). Causes: the yes-or-no guard rounds of `tension-relax` and the per-pose pair search of `skin-contact`.
  Acceptance criterion H1: FAIL. Fix DEFERRED to Part IV ([deformation/TEMPORAL.md](deformation/TEMPORAL.md)).
- **C5 was not resolved by the correction.** With the corrected body and garment fit 1.0.0 the Part II gate kept 89 of
  91 checks; e2e-03 `reach` collar was unchanged (2.25 %) and e2e-02 `sit` layer worse (2.07 % → 2.90 %)
  ([deformation/PART2_INTEGRATION.md](deformation/PART2_INTEGRATION.md)). Both pass with garment fit 1.1.0 (Part IV
  update, above).
- **The generator's own C10 verdict is unchanged.** C10 passes 24 of 24 on the three e2e bodies only when Blender
  measures the engine's positions; no production path uses those positions until renderer integration (Part VI).
- **Joints corrected in part.** The raised shoulder loses 13.7–24.5 % of its patch volume with the default stack of
  engine 0.7.0 (27.9–42.6 % with that of 0.5.0); elbow, wrist, fingers and knee have no volume correction
  ([deformation/CORRECTIVES.md](deformation/CORRECTIVES.md)). Three of 384 C10 checks still fail, in Blender and in
  the mirror, by one edge and two polygons on synthetic bench bodies (bench-02 `walk` edgeMin, bench-05 and bench-06
  `reach` folded); all three failed before. They are accepted as named exceptions: no film and no test bed uses these
  bodies, and a body made for a film is measured by C10 before it is used.
- **Finger contacts remain.** `skin-contact` never reports `resolved`: finger-on-finger pairs remain in every pose.
- **Cost.** `skin-contact` takes 2.1–7.3 s per pose on 13,380 vertices on 4 vCPU (single thread); not real-time
  ([deformation/PERFORMANCE.md](deformation/PERFORMANCE.md)).
- **Pose-space model** (`--psd`, experimental): one model per body, no hand region, 22 of 24 C10 checks on e2e-02
  against the solvers' 24 ([deformation/POSE_SPACE.md](deformation/POSE_SPACE.md)).
- **Not detected:** a rig with other bone names (`tension-relax` then silently does nothing); a body outside the
  measured ranges ([deformation/MORPHOLOGY.md](deformation/MORPHOLOGY.md)).
- **Determinism** is tested on one machine; across machines NOT VERIFIED. Foot anchoring was not re-run on the
  corrected body (the correction is 0.00 mm on both feet in every pose).
- **Results do not survive the container.** Rig exports and results live under `output/`; the tests on real rig
  exports are SKIPPED without them (as in CI).

## Character detail (Stage III Part V, validation only)

The `character-detail` engine is opt-in, validation only and disabled by default; no production stage, approved
project or ARCHIVE 001–003 uses it ([character-detail/README.md](character-detail/README.md); open items with evidence
in [character-detail/CARRYOVER.md](character-detail/CARRYOVER.md)).

- **Approximate hair and secondary dynamics.** Position-based (hair dynamics 1.8.0), labelled `APPROXIMATION_LABEL`:
  no hair–hair contact; friction is a position-level rule with one estimated coefficient (0.4); the drag of the air
  and the limit of the pull towards the rest are estimates (hair falls and goes back at 1 m/s at most, `AIR_DRAG`,
  `PULL_SPEED`). The hair lies on the shoulders, the neck, the upper arms and the measured torso of its character
  (clothing and worn equipment included, as rigid surfaces carried by their bones; a body export made before
  `body_export.py` 1.1.0 holds only the lid of a pack and has to be made again). An upper arm is two capsules, so a
  lock over the shoulder can still stand up to 10 mm deep in the sleeve. Hair can stand between the collar of a
  garment and the neck, in either of them: the foot of the neck is one round capsule and the collar stands in the neck
  hole that the torso surface closes. On e2e-02 the groom puts 10 of 100 strands up to 9.5 mm into the shirt, and
  after a turn of the head by 44° with 33° of pitch and 17° of roll 47 of them end up to 28.5 mm deep in the shirt and
  34 up to 16 mm deep in the skin of the neck (strands deeper than 5 mm); it needs the collar as a surface of its own.
  Rest is a rule and not physics: a strand that stayed within 1 mm for 15 frames is held, two seconds after the head
  and the body last moved more than `REST` allows every strand is, and under a figure that only breathes and looks
  about the hair makes a tenth of its moves (`PACE`). So a slower creep and a later slip are not simulated, and a
  strand can be stopped in the middle of its fall (up to 398 mm short of where it was going, 2 of 100 strands in the
  worst of six motions). Until then single locks that lie on a shoulder still slip off late, at the speed of a fall
  (42 mm a frame at 24 frames a second, 33 mm at 30). Once the head has stopped nothing is faster than that relative
  to it, except hair led out of a body, which went 46 mm in one of 30 hard cases and 49 mm in the worst of 120 random
  ones; while the head turns, the shoulders take along what lies on them (at most 67 mm a frame in the 30 cases, 81 mm
  in the 120). Under a small nod a lock can still go over from one side of a hood to the other, in some frames. After
  the 70° `head-turn` long hair on the three e2e heads still moves 25, 30 and 33 mm a frame at frame 49, 24 frames
  after the stop: the criterion of 5 mm is missed. Under a head that nods by ±1° hair slides (100 guides, three
  heads): on the body by at most 1.5 mm a frame and in the hood by at most 2.0 mm (with 1.7.0 40 and 111 mm). An afro
  on the nape of a head pitched back by 23° and more moves on the collar by up to 6 mm a frame until it is held. A
  jolt of 30° to 90° and 10 cm in one frame leaves at most 0.1 % segment error, 0.5 % in a hood that presses into the
  head; in such a hood, which no command builds, a lock can still come free by up to 15 mm in a frame later than a
  second after the jolt. A strand that finds no way on at its length stays where it was for a frame instead of being
  stretched; every sequence measured keeps its segment lengths to 0.5 %. Secondary spring constants are estimates.
  Numbers and commits:
  [character-detail/VISUAL_VALIDATION.md](character-detail/VISUAL_VALIDATION.md#close-out-hair-dynamics-180).
- **Hood.** The hood is a container made from the head surface, not a garment: rigid, no cloth, no folds, no reaction
  to the hair. Its wall turns with the head and its hem stays on the body (a head pitched back 40° in it with the
  shoulders still moves long hair at most 41 to 45 mm a frame; 378 to 391 mm with a hem that turned with the head).
  Hood-up and hood-down are eased transitions (e2e-01, 400 guides: long hair at most 0.9 mm a frame going up and
  0.6 mm going down, an afro 11.1 and 4.1 mm; with 1.7.0 the release moved them 52.7 and 36.2 mm in one frame). The
  largest step of an afro while the hood goes up is 8.0 to 13.0 mm (three heads, 60 to 150 guides, 24 frames a second;
  15.3 to 35.0 before the hair in front of the opening went in through it, at 0.2 m/s where it can). Still open:
  children move more than their guides during the transition (100 guides × 64 at 24 frames a second: long hair at most
  4.7 mm a frame going up and 2.3 going down, once 6.2 when the hood is gone; an afro 19.9 and 11.6), and the exit
  jumps where the nearer open side switches between collar and face opening (not reached on e2e-01). Because the wall
  turns with the head and the hem does not, hair near the hem slides past it once in each period of a nod (at most
  2.0 mm a frame under ±1°); a hem that gives way, a garment, would remove it. `HOOD_CLEARANCE` is a radial clearance; the
  nearest wall distance is smaller (26.6 mm on e2e-01).
- **Few animated hair renders.** Frames of eight sequences on e2e-01 were rendered at 320 px and looked at by an
  agent: long hair in four of a hood going up (rounds G, M and S), long hair and an afro in the same motion in Part VI
  (`docs/production/character-hood-sequence.jpg`) and, at the close-out, long hair in a head turn and in a hood going
  up and down with dynamics 1.7.0 and 1.8.0 (`docs/character-detail/hair-closeout-turn.jpg`,
  `docs/character-detail/hair-closeout-hood.jpg`). Everything else is static renders, and no person has accepted the
  animated look.
- **Static head export.** Face, eye and oral checks run on a fixed set of jaw and gaze states exported from Blender
  (since `head_export.py` 1.4.0 with the four diagonal gazes), not on an animated face.
- **Production hair is still the catalogue cards.** The hair system is not used by any production workflow. Its
  reduced levels: 8 of 28 style/level pairs stay above ΔE 3 of L0, the afro L3 reads as a dome with a hard forehead
  edge (silhouette IoU about 0.73–0.82 against L0, target 0.9), L2 cards read as shingles.
- **Face corrections are opt-in only.** The eyeball, lid, bite, tongue, mouth-pocket, hair-jaw-weight, brown-iris and
  lash faults stay in every character built without a `face-eye-oral` profile (1.1.0–1.4.0). With a profile the 65°
  side close-ups still show a recess nasal of the iris: 1.3.0 removes e2e-01's red colour and 1.4.0 makes the recess
  shallower, but it is not closed; side lookDown is still narrow; the dark line along the lifted lid in front lookUp
  (the lash proxy's roots) is not fixed; e2e-03 keeps a narrow eye aperture (21.33 mm, provisional 22–38 mm; in
  proportion to its small head) also when rebuilt with 1.4.0. A diagonal gaze (20° to a side with 15° up or down)
  brings up to 26 skin triangles into the eye at the lids on the three rebuilt e2e heads (PARTIAL; at most two pixels
  of it visible): the profile keeps the lids clear for yaw and pitch alone. No human verdict on the close-ups.
- **H1.** The engine reads no corrected body positions, so its output does not depend on the corrective stack. H1
  itself passes for the default deformation stack since engine 0.7.0, on the three tracks of its rule (Deformation
  engine section).

## Motion engine (Stage III Part IV, validation only)

The motion engine is validation only and disabled by default; no production stage, approved project or ARCHIVE
001–003 uses it ([motion/README.md](motion/README.md)).

- **Procedural motion only.** Gaits and timings are procedural. Since engine 0.4.0 the walk is held against 42 recorded
  walkers, the run against 31 recorded runners, and the thresholds of motion QC were compared with free motion capture
  of one person walking and running (100STYLE, CC-BY-4.0). None was relaxed; foot slide, foot drift, pose pop and the
  ankle limit are stricter than the captured motion. A comparison is not a calibration, so all but two thresholds stay
  provisional (`MOTION_QC_PROVISIONAL`; [motion/README.md](motion/README.md#thresholds-against-motion-capture)).
- **The walk lies inside the range of people, not in its middle.** Its knees, its feet and the path of its hips stay
  within the range of the 42 walkers (the knee at most 15.1° as a foot lands and 18.7° on the planted leg as the other
  foot lands; walkers at most 15.8° and 19.6°, half of them under 0.6° and 8.1°), so the knees are softer than most
  people's ([motion/README.md](motion/README.md#locomotion)). A walk may end with one foot up to 8° off the goal's
  heading, a turn that is not worth two more steps; a walk of three or more steps that comes in at less than 41° ends
  exact.
- **No dynamics.** Balance is a static support-polygon check; grip forces are a friction estimate. Nothing in the
  reference scenario is physically simulated.
- **Primitives.** Pick, place and carry run end to end in the reference scenario; pass, push, pull, support, door,
  drawer, button and lean are foundations without a scenario.
- **The run of this engine is a validation gait.** Its `GAITS.run` is tested on three bodies. On a straight 10 m its
  cadence, flight, landing place, pelvis range, stance knee and the change of its hips and knees in a frame lie inside
  those of 31 runners at 2.5 m/s. A run that leaves the body's heading by more than 20° turns on the spot first; at 20°
  the inner edge of the sole of e2e-03 is up to 5.0 mm in the floor (4.96 mm measured, bound 5 mm), 4.3 mm straight
  ahead. It has no change between walk and run, and no scenario uses it
  ([motion/README.md](motion/README.md#the-run)). The run that productions draw is another one
  ([FOOT_CONTACT.md](FOOT_CONTACT.md), "Runs").
- **Three bodies, three specs.** The reference, moved and left cup specs complete 16 of 16 stages on e2e-01, e2e-02
  (knee bend) and e2e-03 (`large-diameter` grasp, raised approach), nine runs without one QC finding and without any
  part of the body in a surface or, outside the grip, in the cup. A higher counter completes up to 1.1 m on all three,
  also one right beside the table (e2e-01 apart from the table up to 1.15 m, e2e-02 up to 1.4 m); on e2e-01, beside the
  table at 1.1 m, the cup stands 0.8° off upright. Above that `carry-walk` and `place-transfer` fail: over a counter as
  high as the shoulder the wrist leaves the 5° within which the cup stays upright (e2e-03 at 1.15 m 9.2°, e2e-01 at
  1.2 m 7.2° and at 1.3 m 23.3°). Even the best position of the arm at the place is 3.3° (e2e-03 at 1.15 m) and 4.2° off
  (e2e-01 at 1.2 m), and the walk adds to that. Other surfaces and bodies are not tested; e2e-02 builds take 24–43 s
  because of the knee-bend search ([motion/README.md](motion/README.md#reference-scenario)).
- **The cup scenario measures the skeleton, not the skin.** Digits are capsules, the soles points, the rest of the arms,
  the legs and the trunk lines between their joints. With the skin on it nothing is more than 1 mm in a surface on the
  nine runs and at a counter of 1.1 m, but in the grip the skin is not pressed in: the ball of the thumb is 8 to 16 mm
  and the fingers up to 6 mm inside the cup while their capsules touch it.
- **Two things the cup scenario does not notice by itself.** `carry-walk` measures the carried cup against the place it goes
  to, not against the table it was taken from: with a table of 0.9 m or higher under e2e-03 the cup went 16 to 52 mm
  through its edge, and the stages said `done` or named the hand alone. Each of those runs failed as a whole, in
  `approach` or `lift`; none is known that passes with the cup in a table. And the way back of the emptied hand is judged at
  the frames of the scenario: at 30 a second it went 4 and 6 mm through the cup between two frames in two layouts with
  another counter, which the same scenario at 240 a second refuses. The nine runs above do not have it.
- **Deformation on motion was not stable (until engine 0.7.0).** Deforming every frame of the reference track with the
  default correctives of Part IV gave up to 25.9 mm of correction change per frame and changes far larger than the
  skin's motion at 1/16 and 1/256 of a frame (inner thighs while walking, a forearm in `recover`): H1 was not solved
  for animation ([deformation/TEMPORAL.md](deformation/TEMPORAL.md) §8.9). Part V measured the cause (the default
  contact corrective is continuous there but its iterated pair search amplifies the skin's motion) and added the
  experimental `skin-contact` 3.0.0, continuous but far less effective (C10 mirror 337 of 384; §9). Round A wrote an
  H1 criterion and measured experimental stacks (`skin-contact` 4.0.0, `tension-relax` 3.0.0): none passes it; the
  closest fails one step at the hip crease but leaves more intersections than the default
  ([deformation/TEMPORAL.md](deformation/TEMPORAL.md) §10). A bounded Round C attempt (§10.11) passed the criterion
  with a smoothed partner normal but left more intersections than the default and added C10 folds; Round F committed
  it as the EXPERIMENTAL, opt-in `skin-contact` 4.1.0 (never the default;
  `--correctives tension-relax@3.0.0,skin-contact@4.1.0`), which passes H1 and stays less effective than the default. A
  bounded Round F attempt found no stack that passes H1 and is as effective as the default: a larger mobile clearance
  beats the default on two tracks but fails H1 and effectiveness on e2e-01 (groin and elbow crease; §10.12). H1 stayed
  FAIL for every default stack up to engine 0.6.0.
  **Solved for the default in Part VI (engine 0.7.0)** on the three tracks of its rule: a path envelope keeps the
  change of the correction inside a budget of the motion of the skin near each vertex, and H1 passes there
  ([deformation/TEMPORAL.md](deformation/TEMPORAL.md) §12; what it does not cover: Part VI update of the section
  "Deformation engine"). Solved for every pose on its own (`--temporal per-pose`) it is as unstable as described above.
- **No stage of the default skin correction moves the head** (since engine 0.6.0: `skin-contact` 2.1.0 pins it,
  `joint-volume` 1.1.0 fades out before it, `tension-relax` has no head bone in its list; 0 mm on all 96 C10 poses and
  on every frame of the three motion tracks). The price: where a limb is pressed into the head only the limb gives
  way, so more pairs stay there than when both sides could move. `skin-contact` 1.0.0 and 2.0.0, still selectable,
  have no head rule ([deformation/TEMPORAL.md](deformation/TEMPORAL.md) §10.13).
- **Skeleton only.** The tracks and contact sheets are skeletons; skinned, deformed and dressed bodies driven by a
  track are renderer integration (Part VI).
- **Determinism.** Bit-identical on one machine; across machines see
  [deformation/TEMPORAL.md](deformation/TEMPORAL.md) §8.4 (CI evidence for the reference track only).

## Characters, scenes and renderers in production (Stage III Part VI, global stage 4)

Open items of the packages that brought characters, scenes, continuity and the renderer record into the production
path. The cross-stage list with owners is
[architecture/CROSS_STAGE_WEAKNESSES.md](architecture/CROSS_STAGE_WEAKNESSES.md).

- **Blender processes.** On Linux `runBlender`, the one place that starts Blender for work, starts it through util-linux
  `setpriv --pdeathsig KILL` and a shell line that ends when the starting process is already gone, so the kernel kills it
  with the process that started it, also when that dies in the instant of the start (with the production Blender on a
  draft contract, killed later: 1346 ms and one unrecorded frame before, at most 5 ms and none after). Without `setpriv`
  (another system) Blender is started directly, and after a `kill -9` of the runner it runs on until its next write to
  the closed output pipe (X19 run R2: 7–10 s, one unrecorded frame that the resume discarded). CI has no Blender and no
  GPU. The Blender-dependent validation is PARTIAL at its last full run (66 pass, 3 fail, 8 not run;
  [production/BLENDER_VALIDATION.md](production/BLENDER_VALIDATION.md)). The three failures were the dressing defect
  fixed by 7079ba7, after which V1 and V6 passed; V3, V4 and V5 were not run again (NOT TESTED). Six gated files
  (the Cycles abort, the character production, the character sequence, the shoe vertices, the locomotion and the acting in
  Blender) joined its list after that run.
- **Scenes and shots** ([production/SCENES_AND_SHOTS.md](production/SCENES_AND_SHOTS.md#limitations-stated)): no HDRI
  lighting and no per-object light linking; scenes are grouped by exact equality of the environment's params, and
  sequences only across cuts; the camera floor fact tests fixed cameras only (their end points and the way between them): track and
  POV cameras, ways to a runtime target and places outside the walkable area are named as untested.
- **Level of detail.** Neither renderer has one (`lod-none`): every character is drawn at full detail. The visibility
  plan is computed but not used; the Cycles plan poses a standing proxy; the set and the other characters are not
  occluders; with a level camera, a steep high or low angle gives a farther fitted camera; unfitted samples are listed
  in `frames.unfitted`; hair styles are mapped approximately
  ([production/CHARACTER_PIPELINE.md](production/CHARACTER_PIPELINE.md#limitations)).
- **Continuity** ([production/CONTINUITY.md](production/CONTINUITY.md)): review items never warn; consecutive shots of a
  scene show one set but for what the spec changes in it (in the control room a stool that the cast pushes aside or the open
  entrance), and `sets` lists such a cut; the set-input claim was measured on one testbed;
  state is read on the last editorial frame of a shot and frame 0 of the next; a pose that is not finite is
  reported as not measured; `--resolve` is Three.js only; a track on one side of a cut lists the other value as
  `null`. In production QC, without a resolved `continuity.json` for the same spec and runtime bundle, the environment
  invariant and `sets` are reported as not tested. A generated-body member drawn procedurally by Three.js and built by
  Cycles fails `continuity`.
- **Report-only QC.** `cameraContinuity` (camera jumps) and `alphaStats` (the transparent share of kept RGBA frames)
  give no verdict until their activation gate is met; an `easeInExpo` dolly gives one rotation-jump finding.
  Gate G-B3 is reported, not enforced.
- **Characters in production.**
  - A generated body, and every frame drawn with it, is made again after any change of the bytes of its generator's
    sources (also a comment) or of a MakeHuman file it reads, whether or not the geometry changes. The key of the sources
    covers the Cycles modules `body_gen.py` imports, `builder.py` among them.
  - The hood of the character detail is a container, not a garment, and the hair of the e2e-01 helmet and hood
    characters is at rest by a rule, not by physics. Since hair dynamics 1.8.0 the braid and the afro rest there (the
    afro moved up to 4.02 and 3.66 mm a frame), the release of the hood has no step, and the `elMin` jump is gone
    ([production/CHARACTER_CARRYOVER.md](production/CHARACTER_CARRYOVER.md)).
  - `src/pipeline/character-plan.ts` reads the test fixture `tests/fixtures/motion/makehuman-rig.json` (declared in
    `TEST_DATA_READS`).
  - At high quality the procedural suit and the body pass through each other on the S01 walk of
    `testbed-temporal-reference` (X19 run R0, Three.js): jagged trouser patches above both boot tops and wisps at the
    knee and elbow rings ([production/SCENARIOS.md](production/SCENARIOS.md) §12; evidence V003, `defect`). Owner:
    character runtime, with owner review.
- **Renderers** ([production/RENDERERS.md](production/RENDERERS.md)):
  - The head of a single preview frame in Cycles is uncertain by up to a quarter on a helmet with a glossy visor: 16 samples
    hit or miss its small reflections. Blender 4.5.17 and 5.0.1 agree within 2 % on one noise pattern; the one darker frame
    of 2026-12-18 was not repeated with its seed (§4.1).
  - SwiftShader offers only 4× multisampling for the half-float target, so the preview tier's MSAA 2 is drawn as 4.
  - Every backend gets its scene from the Three.js runtime (one Chromium slot per job); a backend's `settings()` is not
    read by the configuration record; the preflight backend summary reports every shot not drawn by Three.js as Cycles.
  - The Cycles draft cost that `fae estimate` uses (`config/render-benchmarks.json`) is X19's shared-machine figure
    on Blender 5.0.1 (7.86 s per frame, build 254.2 s for two characters, 1-minute load 3.38 to 8.80), not an isolated
    benchmark. The Cycles frame and MP4 sizes (the only fields the preflight's disk plan reads) are still those of
    Blender 4.5.17: the row records it (`blender.sizes`) and the estimate says so. The Three.js costs are the
    2026-12-04 figures (W33).
- **Story and data.**
  - The validator accepts `@<prop>` targets that the runtime resolves only for `unit7` and note props; use
    coordinates (W26).
  - The lenient canonical encodings (`sortedJson`, `stableJson`) hash NaN, ±Infinity and `null` alike, and in
    `stableJson` `[]` and `[undefined]` alike; new keys use `hashOf('stable-strict', …)` (ADR-049).
  - `FAE_TTS_APPROVED` is registered, but no code reads it: every external TTS provider refuses to run.
